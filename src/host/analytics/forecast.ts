// Usage Analytics, Honest Subscription ROI Audit, Balance Ledger & Role-Normalized 5-Dim Model Fitness.
import fs from 'node:fs';
import path from 'node:path';
import { devteamDir, roleGuardrails } from '../../shared/config';
import { loadProbeSnapshot } from '../../shared/state';
import { inferModelPrice, scanSessions } from './scanner';
import type {
  DevTeamConfig,
  ModelRoleFitness,
  ProbeSnapshot,
  ScannedSession,
  SessionModelSegment,
  SubscriptionRoi,
} from '../../types/model';

const RANGES: Record<string, { pastBuckets: number; futureBuckets: number; bucketMs: number; fmt: string }> = {
  '24h': { pastBuckets: 24, futureBuckets: 12, bucketMs: 3600_000, fmt: 'HH:00' },
  '7d':  { pastBuckets: 7,  futureBuckets: 4,  bucketMs: 86400_000, fmt: 'MM-DD' },
  '14d': { pastBuckets: 14, futureBuckets: 5,  bucketMs: 86400_000, fmt: 'MM-DD' },
  '30d': { pastBuckets: 30, futureBuckets: 7,  bucketMs: 86400_000, fmt: 'MM-DD' },
};

const pad = (n: number) => String(n).padStart(2, '0');

function formatBucketLabel(ms: number, fmt: string): string {
  const d = new Date(ms);
  return fmt === 'HH:00' ? `${pad(d.getHours())}:00` : `${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;
}

function percentile(values: number[], p = 0.5): number {
  const arr = values.filter((v) => Number.isFinite(v)).sort((a, b) => a - b);
  if (!arr.length) return 0;
  const idx = Math.min(arr.length - 1, Math.max(0, Math.floor((arr.length - 1) * p)));
  return arr[idx];
}

function median(values: number[]): number {
  const arr = values.filter((v) => Number.isFinite(v) && v > 0).sort((a, b) => a - b);
  if (!arr.length) return 0;
  const mid = Math.floor(arr.length / 2);
  return arr.length % 2 ? arr[mid] : (arr[mid - 1] + arr[mid]) / 2;
}

/** Flatten a session into its exact per-(provider, model, pool) segments (backwards compatible with mock sessions). */
export function sessionSegments(s: ScannedSession): Array<SessionModelSegment & { session: ScannedSession }> {
  if (Array.isArray(s.segments) && s.segments.length > 0) {
    return s.segments.map((seg) => ({ ...seg, session: s }));
  }
  return [{
    provider: s.provider || 'unknown',
    model: s.model || 'unknown',
    channel: s.channel || null,
    pool: s.pool || 'unknown',
    steps: Number(s.steps) || 0,
    turns: Math.max(1, Number(s.turns) || 1),
    toolSteps: Number(s.toolSteps) || 0,
    toolCalls: Number(s.toolCalls) || 0,
    retries: Number(s.retries) || 0,
    uncachedInput: Number(s.uncachedInput) || 0,
    cacheRead: Number(s.cacheRead) || 0,
    cacheWrite: Number(s.cacheWrite) || 0,
    output: Number(s.output) || 0,
    totalTokens: Number(s.totalTokens) || 0,
    weightedTokens: Number(s.weightedTokens) || 0,
    equivalentCost: Number(s.equivalentCost) || 0,
    avgPromptPerStep: Number(s.avgPromptPerStep) || 0,
    peakPromptTokens: Number(s.lastPromptTokens) || 0,
    cacheHitPct: Number(s.cacheHitPct) || 0,
    firstTsMs: s.timestampMs,
    lastTsMs: s.timestampMs,
    session: s,
  }];
}

function metricValue(seg: { totalTokens: number; weightedTokens: number; equivalentCost: number; output: number }, metric: string): number {
  if (metric === 'cost') return seg.equivalentCost;
  if (metric === 'total') return seg.totalTokens;
  if (metric === 'output') return seg.output;
  return seg.weightedTokens;
}

// ============================================================================
// Balance Ledger: track real metered balance drops across probes
// ============================================================================
interface BalancePoint {
  ts: number;
  amount: number;
  currency: string;
}

function balanceLedgerPath(home?: string): string {
  return path.join(devteamDir(home), 'balance-ledger.json');
}

function loadBalanceLedger(home?: string): Record<string, BalancePoint[]> {
  try {
    const parsed = JSON.parse(fs.readFileSync(balanceLedgerPath(home), 'utf8'));
    return parsed && typeof parsed === 'object' ? parsed : {};
  } catch {
    return {};
  }
}

export function recordBalanceSnapshots(snapshot: ProbeSnapshot | null | undefined, home?: string, now = new Date()): void {
  if (!snapshot?.pools) return;
  const ledger = loadBalanceLedger(home);
  const nowMs = now.getTime();
  const cutoff = nowMs - 45 * 86400_000;
  let dirty = false;

  for (const [poolId, entry] of Object.entries(snapshot.pools)) {
    const bal = entry?.balance;
    if (!bal || typeof bal.amount !== 'number' || !Number.isFinite(bal.amount)) continue;
    const list = (ledger[poolId] || []).filter((pt) => pt.ts >= cutoff);
    const last = list[list.length - 1];
    // Record when balance changed (>= 0.01) or > 6 hours since last snapshot
    if (!last || Math.abs(last.amount - bal.amount) >= 0.01 || (nowMs - last.ts) >= 6 * 3600_000) {
      list.push({ ts: nowMs, amount: Math.round(bal.amount * 100) / 100, currency: bal.currency || 'CNY' });
      ledger[poolId] = list.slice(-500);
      dirty = true;
    }
  }

  if (dirty) {
    try {
      const file = balanceLedgerPath(home);
      fs.mkdirSync(path.dirname(file), { recursive: true });
      const tmp = `${file}.tmp-${process.pid}-${Date.now()}`;
      fs.writeFileSync(tmp, JSON.stringify(ledger, null, 2) + '\n', 'utf8');
      fs.renameSync(tmp, file);
    } catch { /* non-fatal */ }
  }
}

/**
 * Sum positive balance drops (net real spend, ignoring top-ups) for a metered pool within [sinceMs, nowMs].
 * Returns `null` when fewer than 2 snapshots exist in the window.
 */
export function computeObservedBalanceSpend(poolId: string, sinceMs: number, home?: string): number | null {
  const list = (loadBalanceLedger(home)[poolId] || []).filter((p) => p.ts >= sinceMs).sort((a, b) => a.ts - b.ts);
  if (list.length < 2) return null;
  let spent = 0;
  for (let i = 1; i < list.length; i++) {
    const drop = list[i - 1].amount - list[i].amount;
    if (drop > 0) spent += drop;
  }
  return Math.round(spent * 100) / 100;
}

/**
 * Compute today's and this month's metered pay-as-you-go spend for cash budget redlines.
 * Prefers exact per-segment metered totals (and observed balance delta when tracked).
 */
export function computeCashSpend(
  cfg: DevTeamConfig,
  sessions: ScannedSession[],
  now = new Date(),
  home?: string,
): { todayMeteredCost: number; monthMeteredCost: number } {
  const todayStart = new Date(now.getFullYear(), now.getMonth(), now.getDate()).getTime();
  const monthStart = new Date(now.getFullYear(), now.getMonth(), 1).getTime();

  const estTodayByPool = new Map<string, number>();
  const estMonthByPool = new Map<string, number>();

  for (const s of sessions) {
    for (const seg of sessionSegments(s)) {
      if (cfg.pools?.[seg.pool]?.metered !== true) continue;
      const ts = seg.lastTsMs || s.timestampMs;
      if (ts >= monthStart) estMonthByPool.set(seg.pool, (estMonthByPool.get(seg.pool) || 0) + seg.equivalentCost);
      if (ts >= todayStart) estTodayByPool.set(seg.pool, (estTodayByPool.get(seg.pool) || 0) + seg.equivalentCost);
    }
  }

  let todayMeteredCost = 0;
  let monthMeteredCost = 0;
  for (const [poolId, meta] of Object.entries(cfg.pools || {})) {
    if (!meta.metered) continue;
    const obsToday = computeObservedBalanceSpend(poolId, todayStart, home);
    const obsMonth = computeObservedBalanceSpend(poolId, monthStart, home);
    todayMeteredCost += obsToday !== null ? obsToday : (estTodayByPool.get(poolId) || 0);
    monthMeteredCost += obsMonth !== null ? obsMonth : (estMonthByPool.get(poolId) || 0);
  }

  return {
    todayMeteredCost: Math.round(todayMeteredCost * 100) / 100,
    monthMeteredCost: Math.round(monthMeteredCost * 100) / 100,
  };
}

// ============================================================================
// Honest Subscription ROI Audit (30d Real Cumulative + Live Probe Utilization)
// ============================================================================
export function computeSubscriptionRoi(
  cfg: DevTeamConfig,
  sessions: ScannedSession[],
  now = new Date(),
  { probeSnapshot, home }: { probeSnapshot?: ProbeSnapshot | null; home?: string } = {},
): SubscriptionRoi[] {
  const snap = probeSnapshot !== undefined ? probeSnapshot : loadProbeSnapshot(home);
  const thirtyDaysAgo = now.getTime() - 30 * 86400_000;

  // Group exact per-model segments from the last 30 days by pool
  const byPool = new Map<string, {
    sessionIds: Set<string>;
    totalTokens: number;
    weightedTokens: number;
    estCost30d: number;
    models: Set<string>;
  }>();

  for (const s of sessions) {
    for (const seg of sessionSegments(s)) {
      const ts = seg.lastTsMs || s.timestampMs;
      if (ts < thirtyDaysAgo) continue;
      const cur = byPool.get(seg.pool) || {
        sessionIds: new Set<string>(),
        totalTokens: 0,
        weightedTokens: 0,
        estCost30d: 0,
        models: new Set<string>(),
      };
      cur.sessionIds.add(s.sessionId);
      cur.totalTokens += Number(seg.totalTokens) || 0;
      cur.weightedTokens += Number(seg.weightedTokens) || 0;
      // Use segment's tier-aware cost (or recompute defensively if mock omitted equivalentCost)
      const segCost = Number.isFinite(seg.equivalentCost) && seg.equivalentCost > 0
        ? seg.equivalentCost
        : (() => {
            const p = inferModelPrice(seg.model, cfg.pools?.[seg.pool]);
            return ((Number(seg.uncachedInput) || 0) * p.input + (Number(seg.cacheRead) || 0) * p.cacheRead + (Number(seg.output) || 0) * p.output) / 1e6;
          })();
      cur.estCost30d += segCost;
      if (seg.model && seg.model !== 'unknown') cur.models.add(seg.model);
      byPool.set(seg.pool, cur);
    }
  }

  const out: SubscriptionRoi[] = [];
  for (const [poolId, meta] of Object.entries(cfg.pools || {})) {
    const stat = byPool.get(poolId) || {
      sessionIds: new Set<string>(),
      totalTokens: 0,
      weightedTokens: 0,
      estCost30d: 0,
      models: new Set<string>(),
    };
    const est30d = Math.round(stat.estCost30d * 100) / 100;
    const probe = snap?.pools?.[poolId];

    // Pick longest-horizon probe window (monthly > weekly > 5h) to reflect real account-level consumption
    let probeUsedPct: number | null = null;
    let probeWindowLabel: string | null = null;
    if (probe?.windows?.length) {
      const pick =
        probe.windows.find((w) => /month|月/i.test(`${w.key} ${w.label}`)) ||
        probe.windows.find((w) => /week|周/i.test(`${w.key} ${w.label}`)) ||
        probe.windows[probe.windows.length - 1];
      if (pick && typeof pick.remaining === 'number') {
        probeUsedPct = Math.max(0, Math.min(100, Math.round((1 - pick.remaining) * 100)));
        probeWindowLabel = pick.label || pick.key;
      }
    }

    const firstModel = [...stat.models][0] || null;
    const priceInfo = inferModelPrice(firstModel, meta);
    const priceNote = `${priceInfo.label}（输入 ¥${priceInfo.input} / 缓存 ¥${priceInfo.cacheRead} / 输出 ¥${priceInfo.output} /M）`;

    if (meta.metered) {
      const obsDelta = computeObservedBalanceSpend(poolId, thirtyDaysAgo, home);
      const balanceAmount = probe?.balance ? Math.round(probe.balance.amount * 100) / 100 : null;
      const balanceCurrency = probe?.balance?.currency || 'CNY';
      const costSource: SubscriptionRoi['costSource'] = obsDelta !== null ? 'balance_delta' : 'estimate';
      const displaySpend = obsDelta !== null ? obsDelta : est30d;
      const advice = obsDelta !== null
        ? `近 30 天余额实测扣款 ¥${obsDelta.toFixed(2)}${balanceAmount !== null ? `（当前余额 ${balanceCurrency === 'CNY' ? '¥' : '$'}${balanceAmount.toFixed(2)}）` : ''}`
        : `参考估算 ¥${est30d.toFixed(2)}（按 ${priceInfo.label}，非官方实付账单${balanceAmount !== null ? `；当前 API 余额 ${balanceCurrency === 'CNY' ? '¥' : '$'}${balanceAmount.toFixed(2)}` : ''}）`;

      out.push({
        pool: poolId,
        label: meta.label || poolId,
        brandColor: meta.brandColor || '#0ea5e9',
        monthlyFee: 0,
        periodFee: 0,
        equivalentValue: displaySpend,
        leverage: 1,
        utilizationPct: 0,
        probeUsedPct,
        probeWindowLabel,
        balanceAmount,
        balanceCurrency,
        balanceDeltaSpent: obsDelta,
        costSource,
        priceNote,
        sessions: stat.sessionIds.size,
        totalTokens: stat.totalTokens,
        verdict: 'metered',
        advice,
      });
      continue;
    }

    const fee = Number(meta.monthlyFee) || 0;
    const cap = Number(meta.monthlyTokens) || 50_000_000;
    const tokenUtilPct = Math.min(100, Math.round((stat.weightedTokens / cap) * 100));
    const effectiveUtilPct = probeUsedPct !== null ? Math.max(tokenUtilPct, probeUsedPct) : tokenUtilPct;
    // Honest leverage: actual 30d cumulative equivalent value / monthlyFee (NO 30/7 burst inflation!)
    const leverage = fee > 0 ? Math.round((est30d / fee) * 100) / 100 : 0;

    let verdict: SubscriptionRoi['verdict'] = 'ok';
    let advice = '30 天实际消耗均衡，性价比健康';
    if (leverage >= 1.5) {
      verdict = 'great';
      advice = `近 30 天实耗等值 ¥${est30d.toFixed(0)}（${leverage.toFixed(1)}x 月费），远超订阅费，值得保留`;
    } else if (probeUsedPct !== null && probeUsedPct >= 35 && leverage < 0.8) {
      verdict = 'ok';
      advice = `DSH 实录等值 ¥${est30d.toFixed(0)}，但探针显示「${probeWindowLabel}」已用 ${probeUsedPct}%（含 DSH 之外的共享消耗）`;
    } else if (effectiveUtilPct < 15 && stat.sessionIds.size <= 3) {
      verdict = 'underused';
      advice = `近 30 天几乎闲置（已用 ${effectiveUtilPct}%），建议把部分角色切入此池或考虑降档`;
    } else if (leverage > 0 && leverage < 0.7 && (probeUsedPct === null || probeUsedPct < 35)) {
      verdict = 'underused';
      advice = `近 30 天等值仅 ¥${est30d.toFixed(0)}（${leverage.toFixed(1)}x 月费），建议提高使用率或下月降档`;
    }

    out.push({
      pool: poolId,
      label: meta.label || poolId,
      brandColor: meta.brandColor || '#64748b',
      monthlyFee: fee,
      periodFee: fee,
      equivalentValue: est30d,
      leverage,
      utilizationPct: effectiveUtilPct,
      probeUsedPct,
      probeWindowLabel,
      balanceAmount: null,
      balanceCurrency: null,
      balanceDeltaSpent: null,
      costSource: 'estimate',
      priceNote,
      sessions: stat.sessionIds.size,
      totalTokens: stat.totalTokens,
      verdict,
      advice,
    });
  }

  return out.sort((a, b) => (a.verdict === 'metered' ? 1 : 0) - (b.verdict === 'metered' ? 1 : 0) || b.leverage - a.leverage);
}

// ============================================================================
// Role-Normalized 5-Dimension Model Fitness Audit (0..100 Score)
// ============================================================================
export interface RoleBaseline {
  steps: number;
  hardSteps: number;
  stepUnit: 'steps' | 'steps/turn';
  prompt: number;
  hardPrompt: number;
  toolsPerStep: number;
  tokensPerOutput: number;
}

export function getRoleBaseline(role: string, cfg?: DevTeamConfig): RoleBaseline {
  const g = cfg ? roleGuardrails(cfg, role) : null;
  const r = role.toLowerCase();

  if (r === 'lead') {
    return {
      steps: 8, // per turn!
      hardSteps: 22,
      stepUnit: 'steps/turn',
      prompt: g?.softContextTokens || 120_000,
      hardPrompt: g?.hardContextTokens || 180_000,
      toolsPerStep: 1.3,
      tokensPerOutput: 1000,
    };
  }
  if (r === 'scout' || r === 'verifier') {
    return {
      steps: Math.min(20, g?.softSteps || 20),
      hardSteps: g?.hardSteps || 45,
      stepUnit: 'steps',
      prompt: Math.min(90_000, g?.softContextTokens || 90_000),
      hardPrompt: g?.hardContextTokens || 160_000,
      toolsPerStep: 2.0,
      tokensPerOutput: 1200,
    };
  }
  if (r === 'review' || r === 'architect') {
    return {
      steps: g?.softSteps || 25,
      hardSteps: g?.hardSteps || 50,
      stepUnit: 'steps',
      prompt: g?.softContextTokens || 110_000,
      hardPrompt: g?.hardContextTokens || 180_000,
      toolsPerStep: 1.6,
      tokensPerOutput: 1100,
    };
  }
  if (r === 'frontend_quick') {
    return {
      steps: g?.softSteps || 25,
      hardSteps: g?.hardSteps || 50,
      stepUnit: 'steps',
      prompt: g?.softContextTokens || 100_000,
      hardPrompt: g?.hardContextTokens || 180_000,
      toolsPerStep: 1.4,
      tokensPerOutput: 700,
    };
  }
  if (r === 'backend_senior') {
    return {
      steps: g?.softSteps || 55,
      hardSteps: g?.hardSteps || 100,
      stepUnit: 'steps',
      prompt: g?.softContextTokens || 140_000,
      hardPrompt: g?.hardContextTokens || 240_000,
      toolsPerStep: 1.5,
      tokensPerOutput: 750,
    };
  }
  // backend / frontend default
  return {
    steps: g?.softSteps || 42,
    hardSteps: g?.hardSteps || 80,
    stepUnit: 'steps',
    prompt: g?.softContextTokens || 125_000,
    hardPrompt: g?.hardContextTokens || 220_000,
    toolsPerStep: 1.5,
    tokensPerOutput: 700,
  };
}

function clamp(v: number, lo: number, hi: number): number {
  return Math.max(lo, Math.min(hi, v));
}

/**
 * Role-Normalized 5-Dimension Model Fitness Audit:
 * Evaluates each `(provider, model, role)` against THAT role's own baseline using P50 (median)
 * metrics across exact per-model session segments (avoiding single-outlier distortion & cross-role bias).
 */
export function computeModelRoleFitness(sessions: ScannedSession[], cfg?: DevTeamConfig): ModelRoleFitness[] {
  interface Sample {
    stepMetric: number;
    rawSteps: number;
    prompt: number;
    peakPrompt: number;
    totalTokens: number;
    weightedTokens: number;
    output: number;
    cacheHitPct: number;
    toolSteps: number;
    toolCalls: number;
    retries: number;
    hadAnomaly: boolean;
  }

  const groups = new Map<string, { model: string; provider: string; role: string; samples: Sample[] }>();

  for (const s of sessions) {
    if (!s.role) continue;
    const base = getRoleBaseline(s.role, cfg);
    for (const seg of sessionSegments(s)) {
      if (!seg.model || seg.model === 'unknown' || seg.steps < 2) continue;
      const key = `${seg.provider || ''}|${seg.model}|${s.role}`;
      const cur = groups.get(key) || { model: seg.model, provider: seg.provider || '', role: s.role, samples: [] };
      const stepMetric = base.stepUnit === 'steps/turn'
        ? Math.round((seg.steps / Math.max(1, seg.turns)) * 10) / 10
        : seg.steps;
      cur.samples.push({
        stepMetric,
        rawSteps: seg.steps,
        prompt: seg.avgPromptPerStep,
        peakPrompt: seg.peakPromptTokens || seg.avgPromptPerStep,
        totalTokens: seg.totalTokens,
        weightedTokens: seg.weightedTokens,
        output: seg.output,
        cacheHitPct: seg.cacheHitPct,
        toolSteps: seg.toolSteps,
        toolCalls: seg.toolCalls,
        retries: seg.retries,
        hadAnomaly: s.anomalies.length > 0,
      });
      groups.set(key, cur);
    }
  }

  const out: ModelRoleFitness[] = [];
  for (const g of groups.values()) {
    const n = g.samples.length;
    const base = getRoleBaseline(g.role, cfg);

    const p50Steps = Math.round(percentile(g.samples.map((x) => x.stepMetric), 0.5) * 10) / 10;
    const avgSteps = Math.round(g.samples.reduce((a, x) => a + x.rawSteps, 0) / n);
    const p50Prompt = Math.round(percentile(g.samples.map((x) => x.prompt), 0.5));
    const avgPrompt = Math.round(g.samples.reduce((a, x) => a + x.prompt, 0) / n);
    const avgTokens = Math.round(g.samples.reduce((a, x) => a + x.totalTokens, 0) / n);

    const sumToolSteps = g.samples.reduce((a, x) => a + x.toolSteps, 0);
    const sumToolCalls = g.samples.reduce((a, x) => a + x.toolCalls, 0);
    const avgToolsPerStep = sumToolSteps >= 5 ? Math.round((sumToolCalls / sumToolSteps) * 100) / 100 : null;

    const avgCacheHitPct = Math.round(g.samples.reduce((a, x) => a + x.cacheHitPct, 0) / n);
    const sumWeighted = g.samples.reduce((a, x) => a + x.weightedTokens, 0);
    const sumOutput = g.samples.reduce((a, x) => a + x.output, 0);
    const tokensPerOutput = sumOutput >= 200 ? Math.round(sumWeighted / sumOutput) : null;

    const unstableCount = g.samples.filter((x) =>
      x.stepMetric > base.hardSteps || x.peakPrompt > base.hardPrompt || x.retries >= 5,
    ).length;
    const stableRatePct = Math.round(((n - unstableCount) / n) * 100);
    const anomalyRatePct = Math.round((g.samples.filter((x) => x.hadAnomaly).length / n) * 100);

    // 1. Convergence Efficiency (0..30): ratio <= 1.0 -> 30pts; decays linearly to 0pts at 2.4x baseline
    const stepRatio = p50Steps / Math.max(1, base.steps);
    const convergence = Math.round(clamp(1 - Math.max(0, stepRatio - 0.9) / 1.5, 0, 1) * 30);

    // 2. Parallel Tool Efficiency (0..20): neutral 12pts if no tool-call telemetry available
    const parallelism = avgToolsPerStep !== null
      ? Math.round(clamp((avgToolsPerStep - 0.85) / Math.max(0.4, base.toolsPerStep - 0.85), 0, 1) * 20)
      : 12;

    // 3. Context Discipline (0..12) + Cache Hit Health (0..8) = 0..20
    const promptRatio = p50Prompt / Math.max(1, base.prompt);
    const ctxPts = clamp(1 - Math.max(0, promptRatio - 0.85) / 1.15, 0, 1) * 12;
    const cachePts = clamp((avgCacheHitPct - 35) / 55, 0, 1) * 8;
    const context = Math.round(ctxPts + cachePts);

    // 4. Output Efficiency (0..15): weighted tokens burned per 1 output token vs role baseline
    const outputEff = tokensPerOutput !== null
      ? Math.round(clamp(1 - Math.max(0, (tokensPerOutput / base.tokensPerOutput) - 0.9) / 2.2, 0, 1) * 15)
      : 9;

    // 5. Stability (0..15): staying inside hard guardrails without retry storms
    const stability = Math.round((stableRatePct / 100) * 15);

    const score = clamp(convergence + parallelism + context + outputEff + stability, 0, 100);
    const confidence: ModelRoleFitness['confidence'] = n >= 3 ? 'high' : 'low';

    let verdict: ModelRoleFitness['verdict'];
    if (confidence === 'low') verdict = 'insufficient';
    else if (score >= 76 && stableRatePct >= 60) verdict = 'recommended';
    else if (score >= 54) verdict = 'normal';
    else verdict = 'caution';

    // Generate concise, actionable root-cause diagnosis pointing at the weakest dimension
    const issues: string[] = [];
    if (stepRatio > 1.35) {
      issues.push(`P50 ${p50Steps}${base.stepUnit === 'steps/turn' ? '步/轮' : '步'} 超基线(${base.steps}) ${(stepRatio).toFixed(1)}x`);
    }
    if (avgToolsPerStep !== null && avgToolsPerStep < Math.min(1.25, base.toolsPerStep * 0.75)) {
      issues.push(`并行度仅 ${avgToolsPerStep}x，偏爱串行调工具`);
    }
    if (promptRatio > 1.25) {
      issues.push(`上下文 P50 ${Math.round(p50Prompt / 1000)}K 超基线(${Math.round(base.prompt / 1000)}K)`);
    }
    if (tokensPerOutput !== null && tokensPerOutput > base.tokensPerOutput * 1.8) {
      issues.push(`单位产出耗能高（${tokensPerOutput} 有效Token/输出）`);
    }
    if (stableRatePct < 75) {
      issues.push(`稳定率仅 ${stableRatePct}%（易触熔断或重试）`);
    }

    let note: string;
    if (confidence === 'low') {
      note = `样本不足（仅 ${n} 次），当前参考分 ${score}${issues.length ? ` · ${issues[0]}` : ''}`;
    } else if (verdict === 'recommended') {
      note = `角色契合度高（${score} 分）：P50 ${p50Steps}${base.stepUnit === 'steps/turn' ? '步/轮' : '步'}${avgToolsPerStep ? ` · 并行 ${avgToolsPerStep}x` : ''} · 稳定 ${stableRatePct}%`;
    } else if (issues.length) {
      note = issues.slice(0, 2).join('；');
    } else {
      note = `表现均衡（${score} 分），可作为该角色常规备选`;
    }

    out.push({
      model: g.model,
      provider: g.provider,
      role: g.role,
      sessions: n,
      confidence,
      score,
      p50Steps,
      baselineSteps: base.steps,
      stepUnit: base.stepUnit,
      avgSteps,
      avgToolsPerStep,
      baselineToolsPerStep: base.toolsPerStep,
      p50Prompt,
      baselinePrompt: base.prompt,
      avgPrompt,
      cacheHitPct: avgCacheHitPct,
      tokensPerOutput,
      stableRatePct,
      avgTokens,
      anomalyRatePct,
      verdict,
      note,
      breakdown: { convergence, parallelism, context, outputEff, stability },
    });
  }

  return out.sort((a, b) => (b.confidence === 'high' ? 1 : 0) - (a.confidence === 'high' ? 1 : 0) || b.score - a.score || b.sessions - a.sessions);
}

// ============================================================================
// Usage Analytics Curves & KPI Aggregation (Segment-Exact!)
// ============================================================================
export function buildUsageAnalytics(
  cfg: DevTeamConfig,
  {
    home,
    range = '7d',
    dimension = 'all',
    target = '',
    project = '',
    metric = 'weighted',
    now = new Date(),
    sessions: injectedSessions,
    probeSnapshot,
  }: {
    home?: string;
    range?: string;
    dimension?: string;
    target?: string;
    project?: string;
    metric?: string;
    now?: Date;
    sessions?: ScannedSession[];
    probeSnapshot?: ProbeSnapshot | null;
  } = {},
) {
  const all = injectedSessions || scanSessions(cfg, { home });
  const rSpec = RANGES[range] || RANGES['7d'];
  const nowMs = now.getTime();
  const bucketMs = rSpec.bucketMs;
  const currentBucketEnd = Math.ceil(nowMs / bucketMs) * bucketMs;
  const startMs = currentBucketEnd - rSpec.pastBuckets * bucketMs;

  // Flatten to exact model segments so multi-model sessions attribute every pool cleanly!
  const allSegs = all.flatMap((s) => sessionSegments(s));
  const filteredSegs = allSegs.filter((seg) => {
    if (project && seg.session.project !== project) return false;
    if (dimension === 'pool' && target) return seg.pool === target;
    if (dimension === 'project' && target) return seg.session.project === target;
    if (dimension === 'role' && target) return seg.session.role === target;
    return true;
  });

  const past = Array.from({ length: rSpec.pastBuckets }, (_, i) => {
    const t0 = startMs + i * bucketMs;
    return {
      index: i,
      startMs: t0,
      endMs: t0 + bucketMs,
      label: formatBucketLabel(t0, rSpec.fmt),
      isFuture: false,
      value: 0,
      totalTokens: 0,
      weightedTokens: 0,
      equivalentCost: 0,
      uncachedInput: 0,
      cacheRead: 0,
      output: 0,
      sessions: 0,
    };
  });

  let recentCount = 0;
  const recentValues: number[] = [];
  const sevenDaysAgo = nowMs - 7 * 86400_000;

  for (const seg of filteredSegs) {
    const ts = seg.lastTsMs || seg.session.timestampMs;
    if (ts >= sevenDaysAgo && ts <= nowMs) {
      recentCount++;
      recentValues.push(metricValue(seg, metric));
    }
    if (ts < startMs || ts > currentBucketEnd) continue;
    const idx = Math.min(rSpec.pastBuckets - 1, Math.max(0, Math.floor((ts - startMs) / bucketMs)));
    const b = past[idx];
    b.value += metricValue(seg, metric);
    b.totalTokens += seg.totalTokens;
    b.weightedTokens += seg.weightedTokens;
    b.equivalentCost = Math.round((b.equivalentCost + seg.equivalentCost) * 1000) / 1000;
    b.uncachedInput += seg.uncachedInput;
    b.cacheRead += seg.cacheRead;
    b.output += seg.output;
    b.sessions += 1;
  }

  const activeSpanBuckets = Math.max(1, (7 * 86400_000) / bucketMs);
  const forecastPerBucket = (recentCount / activeSpanBuckets) * median(recentValues);
  const confidence = recentCount >= 5 ? 'normal' : (recentCount > 0 ? 'low' : 'none');

  const future = Array.from({ length: rSpec.futureBuckets }, (_, i) => {
    const t0 = currentBucketEnd + i * bucketMs;
    const val = metric === 'cost' ? Math.round(forecastPerBucket * 1000) / 1000 : Math.round(forecastPerBucket);
    return {
      index: rSpec.pastBuckets + i,
      startMs: t0,
      endMs: t0 + bucketMs,
      label: formatBucketLabel(t0, rSpec.fmt),
      isFuture: true,
      value: val,
      predicted: true,
    };
  });

  const inRangeSegs = filteredSegs.filter((seg) => (seg.lastTsMs || seg.session.timestampMs) >= startMs);
  const inRangeSessionIds = new Set(inRangeSegs.map((seg) => seg.session.sessionId));
  const inRangeSessions = all.filter((s) => inRangeSessionIds.has(s.sessionId));

  const sumTot = inRangeSegs.reduce((acc, s) => acc + s.totalTokens, 0);
  const sumWeighted = inRangeSegs.reduce((acc, s) => acc + s.weightedTokens, 0);
  const sumCost = Math.round(inRangeSegs.reduce((acc, s) => acc + s.equivalentCost, 0) * 100) / 100;
  const sumInput = inRangeSegs.reduce((acc, s) => acc + s.uncachedInput + s.cacheRead + s.cacheWrite, 0);
  const sumCacheRead = inRangeSegs.reduce((acc, s) => acc + s.cacheRead, 0);
  const sumSteps = inRangeSegs.reduce((acc, s) => acc + s.steps, 0);
  const avgPrompt = sumSteps > 0 ? Math.round(sumInput / sumSteps) : 0;
  const cacheHitPct = sumInput > 0 ? Math.round((sumCacheRead / sumInput) * 100) : 0;
  const anomalySessions = inRangeSessions.filter((s) => s.anomalies.length > 0);
  const cashSpend = computeCashSpend(cfg, all, now, home);

  const groupBy = (key: 'pool' | 'project' | 'role') => {
    const map = new Map<string, { key: string; totalTokens: number; weightedTokens: number; equivalentCost: number; output: number; steps: number; sessionIds: Set<string> }>();
    for (const seg of inRangeSegs) {
      const k = key === 'pool' ? seg.pool : (key === 'project' ? seg.session.project : seg.session.role);
      const safeK = k || 'unknown';
      const cur = map.get(safeK) || { key: safeK, totalTokens: 0, weightedTokens: 0, equivalentCost: 0, output: 0, steps: 0, sessionIds: new Set<string>() };
      cur.totalTokens += seg.totalTokens;
      cur.weightedTokens += seg.weightedTokens;
      cur.equivalentCost = Math.round((cur.equivalentCost + seg.equivalentCost) * 100) / 100;
      cur.output += seg.output;
      cur.steps += seg.steps;
      cur.sessionIds.add(seg.session.sessionId);
      map.set(safeK, cur);
    }
    return [...map.values()]
      .map(({ sessionIds, ...rest }) => ({ ...rest, sessions: sessionIds.size }))
      .sort((a, b) => b.totalTokens - a.totalTokens);
  };

  const breakdowns = {
    byPool: groupBy('pool'),
    byProject: groupBy('project'),
    byRole: groupBy('role'),
  };
  const contextHealth = avgPrompt >= 180_000 ? 'danger' : avgPrompt >= 120_000 ? 'warn' : 'ok';
  const roundedForecast = metric === 'cost' ? Math.round(forecastPerBucket * 100) / 100 : Math.round(forecastPerBucket);

  return {
    generatedAt: now.toISOString(),
    range,
    dimension,
    target,
    project,
    metric,
    policy: {
      spendMode: cfg.policy.spendMode,
      workflowMode: cfg.policy.workflowMode,
      cashBudget: cfg.policy.cashBudget,
      nightly: cfg.policy.nightly,
    },
    cashSpend,
    kpi: {
      sessions: inRangeSessions.length,
      sessionCount: inRangeSessions.length,
      totalTokens: sumTot,
      weightedTokens: sumWeighted,
      equivalentCost: sumCost,
      cacheHitPct,
      avgPromptPerStep: avgPrompt,
      contextHealth,
      steps: sumSteps,
      totalSteps: sumSteps,
      anomalyCount: anomalySessions.length,
      forecastPerBucket: roundedForecast,
      confidence,
    },
    forecastMeta: {
      confidence,
      perBucket: roundedForecast,
      recentCount,
    },
    series: { past, future },
    breakdown: breakdowns,
    breakdowns,
    dimensions: {
      pools: [...new Set(allSegs.map((s) => s.pool))].sort(),
      projects: [...new Set(all.map((s) => s.project))].sort(),
      roles: [...new Set(all.map((s) => s.role))].sort(),
    },
    subscriptionRoi: computeSubscriptionRoi(cfg, all, now, { probeSnapshot, home }),
    modelFitness: computeModelRoleFitness(all, cfg),
    projects: [...new Set(all.map((s) => s.project))].sort(),
    anomalies: anomalySessions.slice(0, 12).map((s) => ({
      sessionId: s.sessionId,
      title: s.title,
      project: s.project,
      task: s.task,
      role: s.role,
      pool: s.pool,
      steps: s.steps,
      totalTokens: s.totalTokens,
      lastPromptTokens: s.lastPromptTokens,
      avgPromptPerStep: s.avgPromptPerStep,
      cacheHitPct: s.cacheHitPct,
      anomalies: s.anomalies,
      updatedAt: s.updatedAt,
    })),
    recentSessions: inRangeSessions.slice(0, 25),
  };
}

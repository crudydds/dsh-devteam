// Exact Multi-Model Session & Event-Stream Scanner (Zero External Dependencies).
//
// Why we read `session.v4.jsonl.zstd` (with incremental mtime+size disk cache) instead of relying
// solely on `session_projcache`:
//   1. `session_projcache` only stores `modelSelection.lastUsed`, so any session that switched models
//      (e.g. GLM -> MiniMax -> DeepSeek) falsely attributed 100% of its tokens to the LAST model!
//   2. Raw `session.v4.jsonl.zstd` frames contain `request/header` (exact provider+model per turn),
//      `assistant/message` (exact usage + tool-call parallelism per step), and `llm/retry` counts.
//   3. Incremental disk cache (`~/.dsh/devteam/session-ledger-cache.json`) keeps warm scans < 10ms.
//   4. Gracefully falls back to `session_projcache` when `.zstd` is absent (e.g. synthetic unit tests).
import fs from 'node:fs';
import path from 'node:path';
import zlib from 'node:zlib';
import { channelOf, devteamDir, dshHome, poolForProvider, poolOf } from '../../shared/config';
import { projectNameOf, taskOf } from '../../shared/repo';
import { loadAttributionMap } from '../runtime/identity';
import type { DevTeamConfig, ScannedSession, SessionModelSegment } from '../../types/model';

const LEDGER_CACHE_VERSION = 1;

interface RawModelBucket {
  provider: string;
  model: string;
  steps: number;
  turns: number;
  toolSteps: number;
  toolCalls: number;
  retries: number;
  uncachedInput: number;
  cacheRead: number;
  cacheWrite: number;
  output: number;
  peakPromptTokens: number;
  firstTsMs: number;
  lastTsMs: number;
}

interface CachedZstdSummary {
  mtimeMs: number;
  size: number;
  sessionId: string;
  parentSession: string | null;
  isSubagent: boolean;
  cwd: string;
  createdAtMs: number;
  lastTsMs: number;
  lastPromptTokens: number;
  buckets: RawModelBucket[];
}

interface LedgerCacheFile {
  version: number;
  entries: Record<string, CachedZstdSummary>;
}

export interface TierPrice {
  input: number;
  cacheRead: number;
  output: number;
  label: string;
}

/**
 * Tier-aware API market benchmark prices (CNY per 1M tokens) when a pool has no explicit
 * per-model price. Distinguishes Flash / Standard / Flagship so cheap flash models are never
 * inflated to flagship prices.
 */
export function inferModelPrice(model: string | null | undefined, pool?: DevTeamConfig['pools'][string]): TierPrice {
  const m = String(model || '').toLowerCase();
  const isFlash = /\b(flash|mini|lite|fast|haiku|small|nano)\b/.test(m) || m.includes('-flash');
  const isFlagship = /(5\.4|m4\b|pro\b|max\b|opus|gpt-6|gemini-4|r1\b|reasoner)/.test(m);

  // If pool defines explicit pricePer1M AND it's not a flash model overriding a standard metered table
  if (pool?.pricePer1M && !isFlash) {
    const p = pool.pricePer1M;
    return {
      input: Number(p.input) || 2.0,
      cacheRead: Number(p.cacheRead) || 0.2,
      output: Number(p.output) || 6.0,
      label: '配置单价',
    };
  }
  if (isFlash) {
    // Realistic flash-tier pricing (e.g. deepseek-flash / glm-5.3-flash / MiniMax-M3.1-Flash)
    return { input: 0.5, cacheRead: 0.05, output: 1.5, label: 'Flash 档参考价' };
  }
  if (isFlagship) {
    return { input: 4.0, cacheRead: 0.4, output: 12.0, label: '旗舰档参考价' };
  }
  return { input: 2.0, cacheRead: 0.2, output: 6.0, label: '标准档参考价' };
}

export function computeCostMetrics(
  cfg: DevTeamConfig,
  poolId: string,
  chName: string | null,
  { uncachedInput, cacheRead, output, model }: { uncachedInput: number; cacheRead: number; output: number; model?: string | null },
): { weightedTokens: number; equivalentCost: number } {
  const chWeight = (chName ? Number(cfg?.channels?.[chName]?.weight) : 1.0) || 1.0;
  const effectiveUnits = (uncachedInput * 1.0 + cacheRead * 0.1 + output * 3.0) * chWeight;
  const pool = cfg?.pools?.[poolId];
  const price = inferModelPrice(model || (chName ? cfg?.channels?.[chName]?.model : null), pool);

  // Use consistent market-equivalent / metered cost calculation
  const cost = (
    uncachedInput * price.input +
    cacheRead * price.cacheRead +
    output * price.output
  ) / 1e6;

  return {
    weightedTokens: Math.round(effectiveUnits),
    equivalentCost: Math.round(cost * 1000) / 1000,
  };
}

function inferRoleFromMeta(title: string, label: string, isSubagent: boolean): string {
  if (!isSubagent) return 'lead';
  const text = `${title || ''} ${label || ''}`.toLowerCase();
  if (text.includes('评审') || text.includes('review') || text.includes('复核')) return 'review';
  if (text.includes('侦察') || text.includes('scout')) return 'scout';
  if (text.includes('验收') || text.includes('verify') || text.includes('verifier')) return 'verifier';
  if (text.includes('架构') || text.includes('architect')) return 'architect';
  if (text.includes('前端') || text.includes('ui') || text.includes('面板') || text.includes('frontend')) return 'frontend';
  if (text.includes('资深') || text.includes('senior')) return 'backend_senior';
  return 'backend';
}

function inferTaskFromText(text: string): string | null {
  const m = /\b(T-[A-Za-z]?\d{2,4})\b/i.exec(String(text || ''));
  return m ? m[1].toUpperCase() : null;
}

function resolvePool(cfg: DevTeamConfig, provider: string | null, model: string | null, attrChannel?: string | null, attrPool?: string | null): { channel: string | null; pool: string } {
  const channel = (provider && model ? channelOf(cfg, { provider, model }) : null) || attrChannel || null;
  const pool = (channel ? poolOf(cfg, channel) : null)
    || poolForProvider(cfg, provider)
    || attrPool
    || provider
    || 'unknown';
  return { channel, pool };
}

function walkZstdSessions(root: string): Map<string, string> {
  const out = new Map<string, string>();
  if (!fs.existsSync(root)) return out;
  const stack = [root];
  while (stack.length) {
    const cur = stack.pop()!;
    let entries: fs.Dirent[];
    try { entries = fs.readdirSync(cur, { withFileTypes: true }); } catch { continue; }
    for (const ent of entries) {
      const full = path.join(cur, ent.name);
      if (ent.isDirectory()) {
        const zfile = path.join(full, 'session.v4.jsonl.zstd');
        if (fs.existsSync(zfile)) {
          out.set(ent.name, zfile);
        } else {
          stack.push(full);
        }
      }
    }
  }
  return out;
}

function loadLedgerCache(home?: string): LedgerCacheFile {
  const file = path.join(devteamDir(home), 'session-ledger-cache.json');
  try {
    const parsed = JSON.parse(fs.readFileSync(file, 'utf8'));
    if (parsed?.version === LEDGER_CACHE_VERSION && parsed.entries && typeof parsed.entries === 'object') {
      return parsed as LedgerCacheFile;
    }
  } catch { /* cold cache */ }
  return { version: LEDGER_CACHE_VERSION, entries: {} };
}

function saveLedgerCache(cache: LedgerCacheFile, home?: string): void {
  const file = path.join(devteamDir(home), 'session-ledger-cache.json');
  try {
    fs.mkdirSync(path.dirname(file), { recursive: true });
    const tmp = `${file}.tmp-${process.pid}-${Date.now()}`;
    fs.writeFileSync(tmp, JSON.stringify(cache), 'utf8');
    fs.renameSync(tmp, file);
  } catch { /* non-fatal cache write */ }
}

/**
 * Parse a concatenated multi-frame `session.v4.jsonl.zstd` file using native Node `zlib.zstdDecompressSync`.
 * Extracts exact per-(provider, model) token usage, tool-call parallelism, retries, and timestamps.
 */
export function parseZstdSessionFile(file: string, fallbackSessionId: string, stat?: fs.Stats): CachedZstdSummary | null {
  const st = stat || fs.statSync(file);
  const buf = fs.readFileSync(file);
  const offsets: number[] = [];
  for (let i = 0; i <= buf.length - 4; i++) {
    if (buf[i] === 0x28 && buf[i + 1] === 0xb5 && buf[i + 2] === 0x2f && buf[i + 3] === 0xfd) {
      offsets.push(i);
    }
  }
  if (!offsets.length) return null;
  offsets.push(buf.length);

  let sessionId = fallbackSessionId;
  let parentSession: string | null = null;
  let isSubagent = false;
  let cwd = '';
  let createdAtMs = st.birthtimeMs || st.mtimeMs;
  let lastTsMs = st.mtimeMs;
  let lastPromptTokens = 0;

  let curProvider = 'unknown';
  let curModel = 'unknown';
  const bucketMap = new Map<string, RawModelBucket>();
  const bucketTurns = new Map<string, Set<number>>();

  const getBucket = (prov: string, mod: string, ts: number): RawModelBucket => {
    const key = `${prov}\0${mod}`;
    let b = bucketMap.get(key);
    if (!b) {
      b = {
        provider: prov,
        model: mod,
        steps: 0,
        turns: 0,
        toolSteps: 0,
        toolCalls: 0,
        retries: 0,
        uncachedInput: 0,
        cacheRead: 0,
        cacheWrite: 0,
        output: 0,
        peakPromptTokens: 0,
        firstTsMs: ts,
        lastTsMs: ts,
      };
      bucketMap.set(key, b);
      bucketTurns.set(key, new Set());
    }
    if (ts > 0) {
      if (!b.firstTsMs || ts < b.firstTsMs) b.firstTsMs = ts;
      if (ts > b.lastTsMs) b.lastTsMs = ts;
    }
    return b;
  };

  for (let k = 0; k < offsets.length - 1; k++) {
    let chunk: string;
    try {
      chunk = zlib.zstdDecompressSync(buf.subarray(offsets[k], offsets[k + 1])).toString('utf8');
    } catch { continue; }

    for (const line of chunk.split(/\r?\n/)) {
      if (!line.trim()) continue;
      let ev: any;
      try { ev = JSON.parse(line); } catch { continue; }
      const ts = Number(ev.time) || 0;
      if (ts > 0 && ts > lastTsMs) lastTsMs = ts;

      if (ev.type === 'session') {
        if (ev.id) sessionId = String(ev.id);
        if (ev.parentSession) parentSession = String(ev.parentSession);
        if (ev.origin === 'subagent' || Boolean(ev.parentSession)) isSubagent = true;
        if (ev.cwd) cwd = String(ev.cwd);
        if (Number(ev.createdAt) > 0) createdAtMs = Number(ev.createdAt);
      } else if (ev.type === 'request/header' && ev.data?.header?.config) {
        if (ev.data.header.config.provider) curProvider = String(ev.data.header.config.provider);
        if (ev.data.header.config.model) curModel = String(ev.data.header.config.model);
      } else if (ev.type === 'model/selection') {
        if (ev.data?.provider) curProvider = String(ev.data.provider);
        if (ev.data?.model) curModel = String(ev.data.model);
      } else if (ev.type === 'llm/retry') {
        const b = getBucket(curProvider, curModel, ts || lastTsMs);
        b.retries += 1;
      } else if (ev.type === 'assistant/message') {
        const d = ev.data || {};
        const u = d.usage;
        if (!u || typeof u !== 'object') continue;
        const b = getBucket(curProvider, curModel, ts || lastTsMs);
        b.steps += 1;
        if (typeof d.turn === 'number') {
          bucketTurns.get(`${curProvider}\0${curModel}`)?.add(d.turn);
        }

        const cr = Number(u.cacheReadTokens) || 0;
        const cw = Number(u.cacheWriteTokens) || 0;
        // Verified DSH schema: when cacheReadTokens is separate, `inputTokens + outputTokens + cacheReadTokens === totalTokens`
        // so `inputTokens` is ALREADY uncached input! Guard against formats where inputTokens includes cacheRead.
        let uncached = 0;
        if (u.uncachedInputTokens !== undefined) {
          uncached = Number(u.uncachedInputTokens) || 0;
        } else {
          const inp = Number(u.inputTokens) || 0;
          const out = Number(u.outputTokens) || 0;
          const tot = Number(u.totalTokens) || 0;
          if (tot > 0 && Math.abs((inp + cr + cw + out) - tot) <= 8) {
            uncached = inp;
          } else {
            uncached = Math.max(0, inp - cr - cw);
          }
        }
        const out = Number(u.outputTokens) || 0;
        const promptThisStep = uncached + cr + cw;

        b.uncachedInput += uncached;
        b.cacheRead += cr;
        b.cacheWrite += cw;
        b.output += out;
        if (promptThisStep > b.peakPromptTokens) b.peakPromptTokens = promptThisStep;
        lastPromptTokens = promptThisStep;

        // Measure real parallel tool-call density on this step!
        const content = d.message?.content;
        if (Array.isArray(content)) {
          let tc = 0;
          for (const part of content) {
            if (part?.type === 'tool-call' || part?.type === 'tool_use') tc += 1;
          }
          if (tc > 0) {
            b.toolSteps += 1;
            b.toolCalls += tc;
          }
        }
      }
    }
  }

  const buckets: RawModelBucket[] = [];
  for (const [key, b] of bucketMap.entries()) {
    const turnSet = bucketTurns.get(key);
    b.turns = turnSet && turnSet.size > 0 ? turnSet.size : Math.max(1, b.steps > 0 ? 1 : 0);
    buckets.push(b);
  }

  return {
    mtimeMs: st.mtimeMs,
    size: st.size,
    sessionId,
    parentSession,
    isSubagent,
    cwd,
    createdAtMs,
    lastTsMs,
    lastPromptTokens,
    buckets,
  };
}

export function scanSessions(cfg: DevTeamConfig, { home }: { home?: string } = {}): ScannedSession[] {
  const projDir = path.join(dshHome(home), 'storages', 'session_projcache', 'sessions');
  const zstdRoot = path.join(dshHome(home), 'sessions');
  const attrMap = loadAttributionMap(home);

  // Build map of available projcache metadata by sessionId
  const projMap = new Map<string, { stat: fs.Stats; parsed: any }>();
  try {
    for (const file of fs.readdirSync(projDir)) {
      if (!file.endsWith('.json')) continue;
      const full = path.join(projDir, file);
      try {
        projMap.set(file.replace(/\.json$/i, ''), {
          stat: fs.statSync(full),
          parsed: JSON.parse(fs.readFileSync(full, 'utf8')),
        });
      } catch { /* skip unreadable */ }
    }
  } catch { /* no projcache */ }

  // Discover all raw zstd session logs and incrementally parse changed ones
  const zstdMap = walkZstdSessions(zstdRoot);
  const cache = zstdMap.size > 0 ? loadLedgerCache(home) : { version: LEDGER_CACHE_VERSION, entries: {} };
  let cacheDirty = false;

  const allIds = new Set<string>([...projMap.keys(), ...zstdMap.keys()]);
  const sessions: ScannedSession[] = [];

  for (const sessionId of allIds) {
    const attr = attrMap.get(sessionId) || null;
    const proj = projMap.get(sessionId);
    const rows = proj?.parsed?.record?.rows || {};
    const identity = proj?.parsed?.record?.identity || {};
    const title = typeof rows.title?.val === 'string' ? rows.title.val : '';
    const label = String(rows.subagent?.val?.identity?.label || '');

    // Try exact zstd frame summary first (incrementally cached by mtimeMs + size)
    let zsum: CachedZstdSummary | null = null;
    const zfile = zstdMap.get(sessionId);
    if (zfile) {
      try {
        const st = fs.statSync(zfile);
        const hit = cache.entries[sessionId];
        if (hit && hit.mtimeMs === st.mtimeMs && hit.size === st.size) {
          zsum = hit;
        } else {
          zsum = parseZstdSessionFile(zfile, sessionId, st);
          if (zsum) {
            cache.entries[sessionId] = zsum;
            cacheDirty = true;
          }
        }
      } catch { /* fall back to projcache */ }
    }

    if (zsum && zsum.buckets.length > 0) {
      const cwd = attr?.cwd || rows.workingDirectory?.val || zsum.cwd || identity.cwd || '';
      const isSubagent = Boolean(attr?.parent || zsum.isSubagent || rows.subagent?.val?.identity);
      const project = attr?.project || projectNameOf(cwd);
      const task = attr?.task || taskOf(cwd) || inferTaskFromText(`${label} ${title}`);
      const role = attr?.role || inferRoleFromMeta(title, label, isSubagent);

      // Build exact per-(provider, model, pool) segments
      const segments: SessionModelSegment[] = zsum.buckets.map((b) => {
        const { channel, pool } = resolvePool(cfg, b.provider, b.model, null, null);
        const totalInput = b.uncachedInput + b.cacheRead + b.cacheWrite;
        const totalTokens = totalInput + b.output;
        const { weightedTokens, equivalentCost } = computeCostMetrics(cfg, pool, channel, {
          uncachedInput: b.uncachedInput,
          cacheRead: b.cacheRead,
          output: b.output,
          model: b.model,
        });
        return {
          provider: b.provider,
          model: b.model,
          channel,
          pool,
          steps: b.steps,
          turns: b.turns,
          toolSteps: b.toolSteps,
          toolCalls: b.toolCalls,
          retries: b.retries,
          uncachedInput: b.uncachedInput,
          cacheRead: b.cacheRead,
          cacheWrite: b.cacheWrite,
          output: b.output,
          totalTokens,
          weightedTokens,
          equivalentCost,
          avgPromptPerStep: b.steps > 0 ? Math.round(totalInput / b.steps) : 0,
          peakPromptTokens: b.peakPromptTokens,
          cacheHitPct: totalInput > 0 ? Math.round((b.cacheRead / totalInput) * 100) : 0,
          firstTsMs: b.firstTsMs || zsum!.createdAtMs,
          lastTsMs: b.lastTsMs || zsum!.lastTsMs,
        };
      });

      // Primary segment = the one with the largest token volume in this session
      const primary = [...segments].sort((a, b) => b.totalTokens - a.totalTokens)[0];
      const uncachedInput = segments.reduce((a, s) => a + s.uncachedInput, 0);
      const cacheRead = segments.reduce((a, s) => a + s.cacheRead, 0);
      const cacheWrite = segments.reduce((a, s) => a + s.cacheWrite, 0);
      const output = segments.reduce((a, s) => a + s.output, 0);
      const totalTokens = uncachedInput + cacheRead + cacheWrite + output;
      const weightedTokens = segments.reduce((a, s) => a + s.weightedTokens, 0);
      const equivalentCost = Math.round(segments.reduce((a, s) => a + s.equivalentCost, 0) * 1000) / 1000;
      const steps = segments.reduce((a, s) => a + s.steps, 0);
      const turns = Math.max(Number(rows.sessionStats?.val?.turns) || 0, segments.reduce((a, s) => a + s.turns, 0));
      const toolSteps = segments.reduce((a, s) => a + s.toolSteps, 0);
      const toolCalls = segments.reduce((a, s) => a + s.toolCalls, 0);
      const retries = segments.reduce((a, s) => a + s.retries, 0);
      const totalInput = uncachedInput + cacheRead + cacheWrite;
      const avgPromptPerStep = steps > 0 ? Math.round(totalInput / steps) : zsum.lastPromptTokens;
      const cacheHitPct = totalInput > 0 ? Math.round((cacheRead / totalInput) * 100) : 0;

      const anomalies: string[] = [];
      if (zsum.lastPromptTokens >= 180_000 || avgPromptPerStep >= 180_000) anomalies.push('上下文严重膨胀');
      else if (zsum.lastPromptTokens >= 120_000) anomalies.push('上下文偏高');
      if (isSubagent && steps >= 80) anomalies.push(`子代理失控 (${steps} 步)`);
      if (totalInput >= 200_000 && cacheHitPct < 60) anomalies.push('缓存命中偏低');
      if (retries >= 5) anomalies.push(`重试风暴 (${retries} 次)`);

      sessions.push({
        sessionId,
        parentId: attr?.parent || zsum.parentSession || null,
        isSubagent,
        source: 'zstd',
        title: label || title || sessionId.slice(0, 8),
        project,
        task,
        role,
        pool: primary.pool,
        channel: primary.channel,
        provider: primary.provider,
        model: primary.model,
        createdAt: new Date(zsum.createdAtMs).toISOString(),
        updatedAt: new Date(zsum.lastTsMs).toISOString(),
        timestampMs: zsum.lastTsMs,
        steps,
        turns,
        toolSteps,
        toolCalls,
        retries,
        uncachedInput,
        cacheRead,
        cacheWrite,
        output,
        totalTokens,
        weightedTokens,
        equivalentCost,
        lastPromptTokens: zsum.lastPromptTokens,
        avgPromptPerStep,
        cacheHitPct,
        anomalies,
        segments,
      });
      continue;
    }

    // Fallback: projcache-only session (e.g. unit tests or older DSH sessions without zstd)
    if (!proj) continue;
    const totals = rows.tokenUsage?.val?.totals;
    const stats = rows.sessionStats?.val;
    if (!totals && !stats) continue;

    const cwd: string = attr?.cwd || rows.workingDirectory?.val || identity.cwd || '';
    const isSubagent = Boolean(attr?.parent || rows.subagent?.val?.identity);
    const lastModel = rows.modelSelection?.val?.lastUsed || null;
    const provider: string | null = lastModel?.provider || attr?.provider || null;
    const model: string | null = lastModel?.model || attr?.model || null;
    const { channel, pool } = resolvePool(cfg, provider, model, attr?.channel, attr?.pool);

    const uncachedInput = Number(totals?.uncachedInputTokens) || 0;
    const cacheRead = Number(totals?.cacheReadTokens) || 0;
    const cacheWrite = Number(totals?.cacheWriteTokens) || 0;
    const output = Number(totals?.outputTokens ?? stats?.decodeTokens) || 0;
    const totalTokens = uncachedInput + cacheRead + cacheWrite + output;
    const steps = Number(stats?.steps) || 0;
    const turns = Number(stats?.turns) || 0;
    if (totalTokens === 0 && steps === 0) continue;

    const lastBuckets = rows.tokenUsage?.val?.last?.buckets || {};
    const lastPromptTokens = (Number(lastBuckets.uncachedInputTokens) || 0)
      + (Number(lastBuckets.cacheReadTokens) || 0)
      + (Number(lastBuckets.cacheWriteTokens) || 0);
    const totalInput = uncachedInput + cacheRead + cacheWrite;
    const avgPromptPerStep = steps > 0 ? Math.round(totalInput / steps) : lastPromptTokens;
    const cacheHitPct = totalInput > 0 ? Math.round((cacheRead / totalInput) * 100) : 0;

    const project = attr?.project || projectNameOf(cwd);
    const task = attr?.task || taskOf(cwd) || inferTaskFromText(`${label} ${title}`);
    const role = attr?.role || inferRoleFromMeta(title, label, isSubagent);
    const createdAtMs = Number(identity.createdAt) || proj.stat.birthtimeMs || proj.stat.mtimeMs;
    const updatedAtMs = proj.stat.mtimeMs || createdAtMs;

    const { weightedTokens, equivalentCost } = computeCostMetrics(cfg, pool, channel, {
      uncachedInput, cacheRead, output, model,
    });

    const anomalies: string[] = [];
    if (lastPromptTokens >= 180_000 || avgPromptPerStep >= 180_000) anomalies.push('上下文严重膨胀');
    else if (lastPromptTokens >= 120_000) anomalies.push('上下文偏高');
    if (isSubagent && steps >= 80) anomalies.push(`子代理失控 (${steps} 步)`);
    if (totalInput >= 200_000 && cacheHitPct < 60) anomalies.push('缓存命中偏低');

    const seg: SessionModelSegment = {
      provider: provider || 'unknown',
      model: model || 'unknown',
      channel,
      pool,
      steps,
      turns: Math.max(1, turns),
      toolSteps: 0,
      toolCalls: 0,
      retries: 0,
      uncachedInput,
      cacheRead,
      cacheWrite,
      output,
      totalTokens,
      weightedTokens,
      equivalentCost,
      avgPromptPerStep,
      peakPromptTokens: lastPromptTokens,
      cacheHitPct,
      firstTsMs: createdAtMs,
      lastTsMs: updatedAtMs,
    };

    sessions.push({
      sessionId,
      parentId: attr?.parent || null,
      isSubagent,
      source: 'projcache',
      title: label || title || sessionId.slice(0, 8),
      project,
      task,
      role,
      pool,
      channel,
      provider,
      model,
      createdAt: new Date(createdAtMs).toISOString(),
      updatedAt: new Date(updatedAtMs).toISOString(),
      timestampMs: updatedAtMs,
      steps,
      turns,
      uncachedInput,
      cacheRead,
      cacheWrite,
      output,
      totalTokens,
      weightedTokens,
      equivalentCost,
      lastPromptTokens,
      avgPromptPerStep,
      cacheHitPct,
      anomalies,
      segments: [seg],
    });
  }

  if (cacheDirty) saveLedgerCache(cache, home);
  sessions.sort((a, b) => b.totalTokens - a.totalTokens);
  return sessions;
}

// Clean, Deterministic, Cache-Friendly & Use-It-Or-Lose-It Channel Router.
//
// Solo-dev upgrades:
//   1. Decay Urgency Scoring: urgency = remaining / max(0.5, hoursUntilReset).
//      A rolling 5h pool with 60% left expiring in 40m beats a weekly pool expiring in 5 days!
//   2. Spend Mode (`saver` | `balanced` | `sprint`):
//      - `saver`: NEVER uses pay-as-you-go metered fallback (waits for subscription reset)
//      - `balanced`: uses metered ONLY as last resort AND only while under daily/monthly cash redline
//      - `sprint`: allows metered fallback even when tight, prioritizes strongest configured chain order
//   3. Cash Budget Redline: blocks metered fallback once today's or this month's metered spend hits limit.
import { poolOf } from '../../shared/config';
import { activePark, bindingWindow, clearPool, getStickiness, loadProbeSnapshot, recordStickiness } from '../../shared/state';
import type { DevTeamConfig, ProbeSnapshot, QuotaWindow, SpendMode } from '../../types/model';

export interface ChannelEval {
  ok: boolean;
  reason: string;
  remaining: number | null;
  urgency: number;
  hoursUntilReset: number | null;
  metered: boolean;
}

export interface CashSpendSnapshot {
  todayMeteredCost: number;
  monthMeteredCost: number;
}

export interface PickResult {
  channel: string | null;
  metered: boolean;
  blockedByBudget?: boolean;
  skipped: Array<{ channel: string; reason: string }>;
  remaining?: number | null;
  urgency?: number;
  reason: string;
}

export function isMetered(cfg: DevTeamConfig, chName: string): boolean {
  const pool = poolOf(cfg, chName);
  return cfg?.pools?.[pool]?.metered === true;
}

/**
 * Compute "Use-It-Or-Lose-It" urgency score across a pool's windows.
 * Uses the binding window's remaining ratio, paired with the soonest resetting active window
 * so a 5h rolling allowance about to expire is prioritized over a 7-day weekly pool.
 */
export function computeWindowUrgency(windows?: QuotaWindow[] | null, now = new Date()): { urgency: number; hoursUntilReset: number | null } {
  const binding = bindingWindow(windows);
  if (!binding || binding.remaining <= 0) return { urgency: 0, hoursUntilReset: null };
  let soonestHrs: number | null = null;
  for (const w of windows || []) {
    if (!w?.resetsAt) continue;
    const ms = new Date(w.resetsAt).getTime() - now.getTime();
    if (!Number.isFinite(ms) || ms <= 0) continue;
    const hrs = ms / 3600_000;
    if (soonestHrs === null || hrs < soonestHrs) soonestHrs = hrs;
  }
  if (soonestHrs === null) return { urgency: binding.remaining * 0.05, hoursUntilReset: null };
  return {
    urgency: binding.remaining / Math.max(0.5, soonestHrs),
    hoursUntilReset: Math.round(soonestHrs * 10) / 10,
  };
}

export function evaluateChannel(
  cfg: DevTeamConfig,
  chName: string,
  role: string,
  {
    home,
    probeSnapshot,
    writeTask = false,
    strictProbe = false,
    spendMode,
    cashSpend,
    now = new Date(),
  }: {
    home?: string;
    probeSnapshot?: ProbeSnapshot;
    writeTask?: boolean;
    strictProbe?: boolean;
    spendMode?: SpendMode;
    cashSpend?: CashSpendSnapshot;
    now?: Date;
  } = {},
): ChannelEval {
  const ch = cfg?.channels?.[chName];
  if (!ch) return { ok: false, reason: `未知通道 ${chName}`, remaining: null, urgency: 0, hoursUntilReset: null, metered: false };

  const mode: SpendMode = spendMode || cfg?.policy?.spendMode || 'balanced';
  const pool = poolOf(cfg, chName);
  const poolSpec = cfg?.pools?.[pool] || {};
  const metered = poolSpec.metered === true;
  const snap = probeSnapshot || loadProbeSnapshot(home);
  const probe = snap?.pools?.[pool];
  const binding = bindingWindow(probe?.windows);
  const rem = binding ? binding.remaining : null;
  const { urgency, hoursUntilReset } = computeWindowUrgency(probe?.windows, now);
  const minFloor = cfg?.policy?.preflightMinRemaining ?? 0.1;

  const park = activePark(pool, { home, now });
  if (park) {
    if (park.manual) return { ok: false, reason: `额度池 ${pool} 已手动停用`, remaining: rem, urgency: 0, hoursUntilReset, metered };
    if (rem !== null && rem >= minFloor) {
      try { clearPool(pool, { home }); } catch { /* ignore */ }
    } else {
      return { ok: false, reason: `额度池 ${pool} 等重置至 ${park.untilText}`, remaining: rem, urgency: 0, hoursUntilReset, metered };
    }
  }

  if (metered) {
    if (mode === 'saver') {
      return { ok: false, reason: '省钱模式：禁用按量兜底，等待订阅池重置', remaining: null, urgency: 0, hoursUntilReset: null, metered: true };
    }
    if (mode === 'balanced' && cashSpend) {
      const limits = cfg?.policy?.cashBudget || { dailyLimit: 15, monthlyLimit: 150 };
      if (cashSpend.todayMeteredCost >= limits.dailyLimit) {
        return {
          ok: false,
          reason: `已达每日按量现金红线（¥${cashSpend.todayMeteredCost.toFixed(2)} / ¥${limits.dailyLimit}）`,
          remaining: 0,
          urgency: 0,
          hoursUntilReset: null,
          metered: true,
        };
      }
      if (cashSpend.monthMeteredCost >= limits.monthlyLimit) {
        return {
          ok: false,
          reason: `已达每月按量现金红线（¥${cashSpend.monthMeteredCost.toFixed(2)} / ¥${limits.monthlyLimit}）`,
          remaining: 0,
          urgency: 0,
          hoursUntilReset: null,
          metered: true,
        };
      }
    }
    if (probe?.balance && probe.balance.available === false) {
      return { ok: false, reason: `按量池 ${pool} 余额不足`, remaining: 0, urgency: 0, hoursUntilReset: null, metered: true };
    }
    return { ok: true, reason: '按量兜底', remaining: null, urgency: 0, hoursUntilReset: null, metered: true };
  }

  if (strictProbe && probe?.hasProbe && probe?.error) {
    return { ok: false, reason: `额度池 ${pool} 探测失败：${probe.error}`, remaining: null, urgency: 0, hoursUntilReset: null, metered: false };
  }

  if (rem !== null && rem <= 0) {
    return { ok: false, reason: `额度池 ${pool} 的「${binding?.label || '窗口'}」额度已用尽`, remaining: 0, urgency: 0, hoursUntilReset, metered: false };
  }

  const budget = poolSpec.budget || {};
  if (rem !== null && typeof budget.tierMin === 'number' && budget.tierMin > 0 && rem < budget.tierMin) {
    const reserved = Array.isArray(budget.reservedRoles) ? budget.reservedRoles : [];
    if (!reserved.includes(role)) {
      return {
        ok: false,
        reason: `额度池 ${pool} 余量 ${Math.round(rem * 100)}% < ${Math.round(budget.tierMin * 100)}%，保留给高规格角色`,
        remaining: rem,
        urgency: 0,
        hoursUntilReset,
        metered: false,
      };
    }
  }

  if (writeTask && rem !== null && rem < minFloor) {
    return {
      ok: false,
      reason: `额度池 ${pool} 余量 ${Math.round(rem * 100)}% 低于写任务阈值 ${Math.round(minFloor * 100)}%`,
      remaining: rem,
      urgency: 0,
      hoursUntilReset,
      metered: false,
    };
  }

  return { ok: true, reason: '', remaining: rem, urgency, hoursUntilReset, metered: false };
}

export function candidateChannels(cfg: DevTeamConfig, role: string): string[] {
  const roleSpec = cfg?.roles?.[role];
  if (!roleSpec) return [];
  const raw = [...(roleSpec.chain || [])];
  const aTierRoles = cfg?.policy?.aTierRoles || [];

  if (aTierRoles.includes(role)) {
    for (const poolSpec of Object.values(cfg.pools || {})) {
      const ch = poolSpec?.budget?.aTierChannel;
      if (ch && cfg.channels?.[ch] && !raw.includes(ch)) raw.push(ch);
    }
  }

  const dedup = [...new Set(raw)].filter((c) => Boolean(cfg.channels?.[c]));
  const subs = dedup.filter((c) => !isMetered(cfg, c));
  const metered = dedup.filter((c) => isMetered(cfg, c));
  return [...subs, ...metered];
}

export function pickChannel(
  cfg: DevTeamConfig,
  role: string,
  {
    currentChannel = null,
    excludeChannel = null,
    excludeVendor = null,
    home,
    probeSnapshot,
    writeTask = false,
    strictProbe = false,
    respectStickiness = true,
    spendMode,
    cashSpend,
    now = new Date(),
  }: {
    currentChannel?: string | null;
    excludeChannel?: string | null;
    excludeVendor?: string | null;
    home?: string;
    probeSnapshot?: ProbeSnapshot;
    writeTask?: boolean;
    strictProbe?: boolean;
    respectStickiness?: boolean;
    spendMode?: SpendMode;
    cashSpend?: CashSpendSnapshot;
    now?: Date;
  } = {},
): PickResult {
  const mode: SpendMode = spendMode || cfg?.policy?.spendMode || 'balanced';
  const candidates = candidateChannels(cfg, role).filter((ch) => {
    if (excludeChannel && ch === excludeChannel) return false;
    if (excludeVendor && cfg.channels?.[ch]?.vendor === excludeVendor) return false;
    return true;
  });

  if (!candidates.length) {
    return { channel: null, metered: false, skipped: [], reason: '无可用候选通道' };
  }

  const snap = probeSnapshot || loadProbeSnapshot(home);
  const skipped: Array<{ channel: string; reason: string }> = [];

  if (respectStickiness && !excludeChannel) {
    const sticky = currentChannel || getStickiness(role, {
      home,
      ttlMinutes: cfg?.policy?.stickinessMinutes ?? 15,
      now,
    });
    if (sticky && candidates.includes(sticky) && !isMetered(cfg, sticky)) {
      const ev = evaluateChannel(cfg, sticky, role, { home, probeSnapshot: snap, writeTask, strictProbe, spendMode: mode, cashSpend, now });
      if (ev.ok) {
        return { channel: sticky, metered: false, skipped: [], reason: '粘性命中（保护 KV Cache）', remaining: ev.remaining, urgency: ev.urgency };
      }
    }
  }

  const healthySubs: Array<{ channel: string; ev: ChannelEval; chainIdx: number }> = [];
  let meteredFallback: { channel: string; ev: ChannelEval } | null = null;
  let blockedByBudget = false;

  for (const ch of candidates) {
    const ev = evaluateChannel(cfg, ch, role, { home, probeSnapshot: snap, writeTask, strictProbe, spendMode: mode, cashSpend, now });
    if (!ev.ok) {
      if (ev.metered && (ev.reason.includes('省钱模式') || ev.reason.includes('现金红线'))) blockedByBudget = true;
      skipped.push({ channel: ch, reason: ev.reason });
      continue;
    }
    if (ev.metered) {
      if (!meteredFallback) meteredFallback = { channel: ch, ev };
    } else {
      healthySubs.push({ channel: ch, ev, chainIdx: candidates.indexOf(ch) });
    }
  }

  if (healthySubs.length > 0) {
    // In `sprint` mode: strictly follow configured chain quality order.
    // In `saver` / `balanced` mode for A-tier roles: prioritize Use-It-Or-Lose-It urgency
    // when a healthy pool is resetting soon (urgency difference >= 0.08)!
    const isATier = (cfg.policy?.aTierRoles || []).includes(role);
    healthySubs.sort((a, b) => {
      const aLow = a.ev.remaining !== null && a.ev.remaining < 0.2 ? 1 : 0;
      const bLow = b.ev.remaining !== null && b.ev.remaining < 0.2 ? 1 : 0;
      if (aLow !== bLow) return aLow - bLow;
      if (mode !== 'sprint' && isATier && Math.abs(b.ev.urgency - a.ev.urgency) >= 0.08) {
        return b.ev.urgency - a.ev.urgency;
      }
      return a.chainIdx - b.chainIdx;
    });

    const best = healthySubs[0];
    if (home) {
      try { recordStickiness(role, best.channel, { home, now }); } catch { /* ignore */ }
    }
    const urgencyNote = best.ev.hoursUntilReset !== null && best.ev.hoursUntilReset <= 5
      ? `优先消耗快重置窗口（${best.ev.hoursUntilReset}h 后重置）`
      : (skipped.length ? `已跳过 ${skipped.length} 个不可用通道` : '首选可用');
    return {
      channel: best.channel,
      metered: false,
      skipped,
      remaining: best.ev.remaining,
      urgency: best.ev.urgency,
      reason: urgencyNote,
    };
  }

  if (meteredFallback) {
    return {
      channel: meteredFallback.channel,
      metered: true,
      skipped,
      remaining: null,
      reason: '全部订阅池不可用，回落至按量兜底',
    };
  }

  return {
    channel: null,
    metered: false,
    blockedByBudget,
    skipped,
    reason: blockedByBudget ? '订阅池暂不可用，且按量兜底已被省钱模式/现金红线拦截' : '所有候选通道均不可用',
  };
}

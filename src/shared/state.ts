// Single-source-of-truth quota state (parked pools) and live probe snapshot cache.
import fs from 'node:fs';
import path from 'node:path';
import { devteamDir, dshHome, isObject } from './config';
import type { ProbeSnapshot, QuotaWindow } from '../types/model';

const pad = (n: number) => String(n).padStart(2, '0');
export const FOREVER_UNTIL = '9999-12-31T23:59:59';
const META_KEYS = new Set(['ledger', 'feedback', 'scores', 'stickiness']);

export interface ParkRecord {
  until: string;
  kind: string;
  reason: string;
  strikes?: number;
  since?: string;
  forever?: boolean;
}

export interface ActivePark {
  pool: string;
  until: Date;
  untilText: string;
  kind: string;
  reason: string;
  indefinite: boolean;
  manual: boolean;
}

export function fmtLocal(date: Date | string | number = new Date()): string {
  const d = date instanceof Date ? date : new Date(date);
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`
    + `T${pad(d.getHours())}:${pad(d.getMinutes())}:${pad(d.getSeconds())}`;
}

export function parseLocal(str: unknown): Date | null {
  if (typeof str !== 'string' || !str) return null;
  const d = new Date(str);
  return Number.isNaN(d.getTime()) ? null : d;
}

export const quotaStatePath = (home?: string) => path.join(dshHome(home), 'quota-state.json');
export const probeCachePath = (home?: string) => path.join(devteamDir(home), 'probe-cache.json');

function readJsonSafe<T>(file: string, fallback: T): T {
  try {
    const parsed = JSON.parse(fs.readFileSync(file, 'utf8'));
    return isObject(parsed) ? (parsed as T) : fallback;
  } catch {
    return fallback;
  }
}

function writeJsonAtomic(file: string, data: unknown): void {
  fs.mkdirSync(path.dirname(file), { recursive: true });
  const tmp = `${file}.tmp-${process.pid}-${Date.now()}`;
  fs.writeFileSync(tmp, JSON.stringify(data, null, 2) + '\n', 'utf8');
  fs.renameSync(tmp, file);
}

export function loadQuotaState(home?: string): Record<string, any> {
  return readJsonSafe(quotaStatePath(home), {});
}

export function saveQuotaState(state: Record<string, any>, home?: string): void {
  writeJsonAtomic(quotaStatePath(home), state);
}

export function parkRecords(state: Record<string, any>): Record<string, ParkRecord> {
  const out: Record<string, ParkRecord> = {};
  for (const [key, rec] of Object.entries(state || {})) {
    if (META_KEYS.has(key)) continue;
    if (isObject(rec) && typeof rec.until === 'string' && rec.until) {
      out[key] = rec as ParkRecord;
    }
  }
  return out;
}

export function activePark(pool: string, { home, now = new Date() }: { home?: string; now?: Date } = {}): ActivePark | null {
  const rec = parkRecords(loadQuotaState(home))[pool];
  if (!rec) return null;
  const until = parseLocal(rec.until);
  if (!until || until <= now) return null;
  const indefinite = rec.forever === true || (rec.kind === 'manual' && until.getFullYear() >= 9000);
  return {
    pool,
    until,
    untilText: rec.until,
    kind: rec.kind || 'wall',
    reason: String(rec.reason || ''),
    indefinite,
    manual: indefinite || rec.kind === 'manual' || String(rec.reason || '').includes('手动'),
  };
}

export function parkedUntil(pool: string, opts?: { home?: string; now?: Date }): Date | null {
  return activePark(pool, opts)?.until || null;
}

export function parkPool(
  pool: string,
  { until, hours, reason = '', kind = 'wall', home, now = new Date() }: {
    until?: Date; hours?: number; reason?: string; kind?: string; home?: string; now?: Date;
  } = {},
): ParkRecord {
  const state = loadQuotaState(home);
  if (hours === 0) {
    state[pool] = {
      until: FOREVER_UNTIL,
      kind: 'manual',
      forever: true,
      reason: reason || '手动停用',
      strikes: 0,
      since: fmtLocal(now),
    };
  } else {
    const target = until instanceof Date
      ? until
      : new Date(now.getTime() + (Number(hours) || 5) * 36e5);
    state[pool] = {
      until: fmtLocal(target),
      kind,
      reason: String(reason).slice(0, 200),
      strikes: 0,
      since: fmtLocal(now),
    };
  }
  saveQuotaState(state, home);
  return state[pool] as ParkRecord;
}

export function clearPool(pool?: string | null, { home }: { home?: string } = {}): boolean {
  const state = loadQuotaState(home);
  let changed = false;
  if (pool) {
    if (parkRecords(state)[pool]) {
      delete state[pool];
      changed = true;
    }
  } else {
    for (const key of Object.keys(parkRecords(state))) {
      delete state[key];
      changed = true;
    }
  }
  if (changed) saveQuotaState(state, home);
  return changed;
}

export function recordStickiness(role: string, channel: string, { home, now = new Date() }: { home?: string; now?: Date } = {}): void {
  const state = loadQuotaState(home);
  if (!isObject(state.stickiness)) state.stickiness = {};
  state.stickiness[role] = { channel, at: now.toISOString() };
  saveQuotaState(state, home);
}

export function getStickiness(
  role: string,
  { home, ttlMinutes = 15, now = new Date() }: { home?: string; ttlMinutes?: number; now?: Date } = {},
): string | null {
  const state = loadQuotaState(home);
  const rec = state?.stickiness?.[role];
  if (!isObject(rec) || !rec.channel || !rec.at) return null;
  const ageMs = now.getTime() - new Date(rec.at).getTime();
  if (!Number.isFinite(ageMs) || ageMs < 0 || ageMs > ttlMinutes * 60_000) return null;
  return String(rec.channel);
}

/** Tightest (minimum remaining) quota window — NEVER sums nested windows. */
export function bindingWindow(windows?: QuotaWindow[] | null): QuotaWindow | null {
  if (!Array.isArray(windows) || !windows.length) return null;
  let tightest: QuotaWindow | null = null;
  for (const w of windows) {
    if (!isObject(w) || typeof w.remaining !== 'number' || Number.isNaN(w.remaining)) continue;
    if (!tightest || w.remaining < tightest.remaining) tightest = w;
  }
  return tightest;
}

export function loadProbeSnapshot(home?: string): ProbeSnapshot {
  return readJsonSafe<ProbeSnapshot>(probeCachePath(home), { checkedAt: null, pools: {} });
}

export function saveProbeSnapshot(snapshot: ProbeSnapshot, home?: string): void {
  writeJsonAtomic(probeCachePath(home), snapshot);
}

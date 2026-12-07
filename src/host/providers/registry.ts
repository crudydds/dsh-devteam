// Pluggable Provider Adapter Registry & Concurrent Quota Poller.
// Hot-discovers BOTH `.ts` (Node 22.18+/24 native type-stripping!) and `.js`/`.mjs` custom user adapters.
import fs from 'node:fs';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import { devteamDir, poolOf, readProfileProviders } from '../../shared/config';
import type { ProfileProviderSpec } from '../../shared/config';
import { bindingWindow, fmtLocal, saveProbeSnapshot } from '../../shared/state';
import { recordBalanceSnapshots } from '../analytics/forecast';
import { maskSecret, resolveSecret } from './env';
import type { DevTeamConfig, DiscoveredModel, PoolConfig, PoolProbeEntry, ProbeSnapshot, ProviderAdapter } from '../../types/model';

import zhipuGlm from './adapters/zhipu-glm';
import minimax from './adapters/minimax';
import opencodeGo from './adapters/opencode-go';
import deepseek from './adapters/deepseek';
import openrouter from './adapters/openrouter';
import moonshotKimi from './adapters/moonshot-kimi';
import siliconflow from './adapters/siliconflow';
import newApi from './adapters/new-api';
import openaiCompat from './adapters/openai-compat';
import genericHttp from './adapters/generic-http';
import commandAdapter from './adapters/command';

const BUILTINS: ProviderAdapter[] = [
  zhipuGlm,
  minimax,
  opencodeGo,
  deepseek,
  openrouter,
  moonshotKimi,
  siliconflow,
  newApi,
  openaiCompat,
  genericHttp,
  commandAdapter,
];

export function userProvidersDir(home?: string): string {
  return path.join(devteamDir(home), 'providers');
}

export async function loadAdapters({ home }: { home?: string } = {}): Promise<Map<string, ProviderAdapter>> {
  const map = new Map<string, ProviderAdapter>();
  for (const a of BUILTINS) map.set(a.id, { ...a, builtin: true });

  const dir = userProvidersDir(home);
  if (fs.existsSync(dir)) {
    let entries: string[] = [];
    try { entries = fs.readdirSync(dir); } catch { entries = []; }
    for (const file of entries) {
      if (!/\.(?:js|mjs|ts|mts)$/.test(file) || file.endsWith('.d.ts')) continue;
      const full = path.join(dir, file);
      try {
        const stat = fs.statSync(full);
        const mod = await import(`${pathToFileURL(full).href}?t=${Math.trunc(stat.mtimeMs)}`);
        const adapter = (mod?.default || mod) as ProviderAdapter;
        if (adapter && typeof adapter.id === 'string' && typeof adapter.probeQuota === 'function') {
          map.set(adapter.id, { ...adapter, builtin: false, sourceFile: full });
        }
      } catch { /* isolate faulty user adapter */ }
    }
  }
  return map;
}

export function listAdapterMeta(adapters: Map<string, ProviderAdapter>) {
  return [...adapters.values()].map((a) => ({
    id: a.id,
    name: a.name || a.id,
    vendor: a.vendor || 'custom',
    brandColor: a.brandColor || '#64748b',
    defaultAuthEnv: a.defaultAuthEnv || '',
    metered: Boolean(a.metered),
    builtin: Boolean(a.builtin),
    description: a.description || '',
  }));
}

export function collectWallPatterns(adapters: Map<string, ProviderAdapter>, cfg?: DevTeamConfig): string[] {
  const out = [...(cfg?.errors?.wall || [])];
  for (const a of adapters.values()) {
    if (Array.isArray(a.wallPatterns)) out.push(...a.wallPatterns);
  }
  for (const pool of Object.values(cfg?.pools || {})) {
    if (Array.isArray(pool?.wallPatterns)) out.push(...pool.wallPatterns);
  }
  return [...new Set(out)];
}

export async function probeOnePool(
  poolId: string,
  poolConfig: PoolConfig,
  { adapters, home, fetchImpl, now = new Date() }: {
    adapters?: Map<string, ProviderAdapter>;
    home?: string;
    fetchImpl?: typeof globalThis.fetch;
    now?: Date;
  } = {},
): Promise<PoolProbeEntry> {
  const all = adapters || await loadAdapters({ home });
  const adapterId = poolConfig?.adapter || (poolConfig?.probeCommand ? 'command' : null);
  const adapter = adapterId ? all.get(adapterId) : null;
  const authEnv = poolConfig?.authEnv || adapter?.defaultAuthEnv || '';
  const secret = authEnv ? resolveSecret(authEnv, { home }) : null;

  if (!adapter) {
    return {
      pool: poolId,
      adapter: adapterId,
      hasProbe: false,
      authConfigured: Boolean(secret),
      authHint: maskSecret(secret),
      windows: [],
      binding: null,
      balance: null,
      models: [],
      error: null,
      checkedAt: fmtLocal(now),
    };
  }

  let windows = [] as PoolProbeEntry['windows'];
  let balance = null as PoolProbeEntry['balance'];
  let note: string | null = null;
  let error: string | null = null;
  let discoveredModels: DiscoveredModel[] = [];

  try {
    const res = await adapter.probeQuota({ secret, poolConfig, home, fetchImpl, now });
    windows = Array.isArray(res?.windows) ? res.windows : [];
    balance = res?.balance ?? null;
    note = res?.note ?? null;
  } catch (e: any) {
    error = String(e?.message || e);
  }

  if (typeof adapter.listModels === 'function') {
    try {
      discoveredModels = await adapter.listModels({ secret, poolConfig, home, fetchImpl, now });
    } catch { discoveredModels = []; }
  }

  return {
    pool: poolId,
    adapter: adapter.id,
    hasProbe: true,
    authConfigured: Boolean(secret),
    authHint: maskSecret(secret),
    windows,
    binding: bindingWindow(windows),
    balance,
    note,
    models: discoveredModels,
    error,
    checkedAt: fmtLocal(now),
  };
}

function collectPoolModels(
  cfg: DevTeamConfig,
  poolId: string,
  profileProviders: Record<string, ProfileProviderSpec>,
  discoveredModels: DiscoveredModel[],
): DiscoveredModel[] {
  const configuredKeys = new Set<string>();
  const poolProviderNames = new Set<string>();

  for (const [chName, ch] of Object.entries(cfg.channels || {})) {
    if (poolOf(cfg, chName) !== poolId) continue;
    const prov = String(ch.provider || '');
    if (prov) poolProviderNames.add(prov);
    const bare = ch.model?.startsWith(prov + '/') ? ch.model.slice(prov.length + 1) : ch.model;
    configuredKeys.add(`${prov}|${bare}`);
  }

  const out: DiscoveredModel[] = [];
  const seen = new Set<string>();
  const push = (m: { id: string; name?: string; provider: string; vendor?: string }) => {
    const bare = m.id.startsWith(m.provider + '/') ? m.id.slice(m.provider.length + 1) : m.id;
    const key = `${m.provider}|${bare}`;
    if (seen.has(key)) return;
    seen.add(key);
    out.push({
      id: bare,
      name: m.name || bare,
      provider: m.provider,
      vendor: m.vendor || 'unknown',
      configured: configuredKeys.has(key),
    });
  };

  for (const m of discoveredModels || []) push(m);
  for (const prov of poolProviderNames) {
    for (const m of profileProviders?.[prov]?.models || []) {
      if (m?.id) push({ id: m.id, name: m.name || m.id, provider: prov, vendor: m.vendor || cfg.pools?.[poolId]?.vendor });
    }
  }
  for (const [chName, ch] of Object.entries(cfg.channels || {})) {
    if (poolOf(cfg, chName) !== poolId) continue;
    push({ id: ch.model, name: ch.model, provider: ch.provider, vendor: ch.vendor });
  }
  return out;
}

export async function probeAllPools(
  cfg: DevTeamConfig,
  { home, fetchImpl, persist = true, now = new Date() }: {
    home?: string;
    fetchImpl?: typeof globalThis.fetch;
    persist?: boolean;
    now?: Date;
  } = {},
): Promise<ProbeSnapshot> {
  const adapters = await loadAdapters({ home });
  const profileProviders = readProfileProviders(cfg, home);
  const declared = Object.keys(cfg.pools || {});
  const extra = [...new Set(Object.keys(cfg.channels || {}).map((c) => poolOf(cfg, c)))].filter((p) => !declared.includes(p));
  const poolIds = [...declared, ...extra];

  const settled = await Promise.allSettled(
    poolIds.map((pid) => probeOnePool(pid, cfg.pools?.[pid] || {}, { adapters, home, fetchImpl, now })),
  );

  const pools: Record<string, PoolProbeEntry> = {};
  for (let i = 0; i < poolIds.length; i++) {
    const pid = poolIds[i];
    const r = settled[i];
    const entry: PoolProbeEntry = r.status === 'fulfilled'
      ? r.value
      : { pool: pid, hasProbe: true, windows: [], binding: null, balance: null, models: [], error: String(r.reason), checkedAt: fmtLocal(now) };
    entry.models = collectPoolModels(cfg, pid, profileProviders, entry.models);
    pools[pid] = entry;
  }

  const snapshot: ProbeSnapshot = { checkedAt: fmtLocal(now), pools };
  if (persist) {
    try { saveProbeSnapshot(snapshot, home); } catch { /* non-fatal */ }
    try { recordBalanceSnapshots(snapshot, home, now); } catch { /* non-fatal */ }
  }
  return snapshot;
}

export interface QuotaPoller {
  refresh(opts?: { force?: boolean; allowStale?: boolean }): Promise<ProbeSnapshot | null>;
  start(): void;
  stop(): void;
  latest(): ProbeSnapshot | null;
}

export function createPoller(getConfig: () => DevTeamConfig, { home, fetchImpl }: { home?: string; fetchImpl?: typeof globalThis.fetch } = {}): QuotaPoller {
  let cache: { at: number; data: ProbeSnapshot | null; pending: Promise<ProbeSnapshot | null> | null } = {
    at: 0, data: null, pending: null,
  };
  let timer: NodeJS.Timeout | null = null;

  async function refresh({ force = false, allowStale = false } = {}): Promise<ProbeSnapshot | null> {
    const cfg = getConfig();
    const ttlMs = (cfg?.policy?.probeIntervalSeconds || 60) * 1000;
    const now = Date.now();
    if (!force && cache.data && (allowStale || now - cache.at < ttlMs)) return cache.data;
    if (cache.pending) return cache.pending;
    cache.pending = probeAllPools(cfg, { home, fetchImpl, persist: true })
      .then((data) => {
        cache = { at: Date.now(), data, pending: null };
        return data;
      })
      .catch(() => {
        cache.pending = null;
        return cache.data;
      });
    return cache.pending;
  }

  function start() {
    if (timer) return;
    void refresh({ force: true });
    const intervalMs = Math.max(15_000, (getConfig()?.policy?.probeIntervalSeconds || 60) * 1000);
    timer = setInterval(() => { void refresh({ force: true }); }, intervalMs);
    if (typeof timer.unref === 'function') timer.unref();
  }

  function stop() {
    if (timer) { clearInterval(timer); timer = null; }
  }

  return { refresh, start, stop, latest: () => cache.data };
}

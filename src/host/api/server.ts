import type { IncomingMessage, ServerResponse } from 'node:http';
import { channelCapabilities, isObject, poolForProvider, poolOf, readProfileProviders, saveConfig } from '../../shared/config';
import { activePark, bindingWindow, clearPool, parkPool } from '../../shared/state';
import { listAdapterMeta, loadAdapters, probeOnePool } from '../providers/registry';
import { mergeDshIntoConfig } from '../providers/discover';
import type { QuotaPoller } from '../providers/registry';
import { buildUsageAnalytics, computeModelRoleFitness } from '../analytics/forecast';
import { scanSessions } from '../analytics/scanner';
import { scanBoard } from '../analytics/board';
import { buildCleanRelayPack, createTaskSheet, generateHandoffSnapshot, inspectTaskDetail, mergeTaskBranch } from '../runtime/handoff';
import { enqueueNightlyJob, loadNightlyQueue, removeNightlyJob } from '../runtime/nightly';
import { killLiveRun, loadLiveRuns } from '../runtime/live-runs';
import { getSkillStatuses, installSkill, uninstallSkill, type SkillTargetId } from '../runtime/skill-installer';
import { runSetup } from '../../cli/setup';
import type { DshHostContext } from '../../types/dsh';
import type { DevTeamConfig, ProbeSnapshot, ProviderAdapter } from '../../types/model';

const PREFIX = '/devteam';
const MAX_BODY = 128 * 1024;
const ALLOWED_ORIGINS = /^(?:dsh-app:\/\/|https?:\/\/(?:localhost|127\.0\.0\.1|\[::1\])(?::\d+)?$)/i;

function sendJson(res: ServerResponse, status: number, body: unknown): void {
  res.statusCode = status;
  res.setHeader('content-type', 'application/json; charset=utf-8');
  res.setHeader('cache-control', 'no-store');
  res.end(JSON.stringify(body));
}

function readJsonBody(req: IncomingMessage): Promise<Record<string, any>> {
  return new Promise((resolve, reject) => {
    const chunks: Buffer[] = [];
    let size = 0;
    req.on('data', (c: Buffer | string) => {
      const buf = typeof c === 'string' ? Buffer.from(c, 'utf8') : c;
      size += buf.length;
      if (size > MAX_BODY) { reject(new Error('请求体过大')); req.destroy(); return; }
      chunks.push(buf);
    });
    req.on('end', () => {
      const raw = Buffer.concat(chunks).toString('utf8').trim();
      if (!raw) return resolve({});
      try {
        const parsed = JSON.parse(raw);
        if (!isObject(parsed)) throw new Error('请求体必须是 JSON 对象');
        resolve(parsed);
      } catch (e: any) { reject(new Error(`非法 JSON：${e.message}`)); }
    });
    req.on('error', reject);
  });
}

export function checkRequestSecurity(req: IncomingMessage, ctx?: Partial<DshHostContext>): string | null {
  // Use Cordis `ctx.get('connection')` safely so we never throw "cannot get property 'connection' without inject"
  let conn: DshHostContext['connection'] | undefined;
  try {
    conn = (typeof ctx?.get === 'function' ? ctx.get('connection') : ctx?.connection) as DshHostContext['connection'] | undefined;
  } catch {
    conn = undefined;
  }
  const rejection = conn?.requestRejection?.(req);
  if (rejection) return String(rejection.message || rejection.code || 'Unauthorized');
  const origin = req.headers?.origin;
  if (origin && origin !== 'null' && !ALLOWED_ORIGINS.test(origin)) return `Forbidden origin: ${origin}`;
  const host = String(req.headers?.host || '');
  if (host && !/^(?:localhost|127\.0\.0\.1|\[::1\]|dsh\.local)(?::\d+)?$/i.test(host)) {
    return `Forbidden host: ${host}`;
  }
  return null;
}

function buildPoolsPayload(cfg: DevTeamConfig, snapshot: ProbeSnapshot | null, adapters: Map<string, ProviderAdapter>, home?: string) {
  const caps = channelCapabilities(cfg, home);
  const declared = Object.keys(cfg.pools || {});
  const extra = [...new Set(Object.keys(cfg.channels || {}).map((c) => poolOf(cfg, c)))].filter((p) => !declared.includes(p));
  const poolIds = [...declared, ...extra];

  const pools = poolIds.map((pid) => {
    const meta = cfg.pools?.[pid] || {};
    const probe = snapshot?.pools?.[pid];
    const park = activePark(pid, { home });
    const windows = Array.isArray(probe?.windows) ? probe!.windows : [];
    const binding = bindingWindow(windows);
    const channels = Object.entries(cfg.channels || {})
      .filter(([name]) => poolOf(cfg, name) === pid)
      .map(([name, ch]) => ({
        name,
        provider: ch.provider,
        model: ch.model,
        vendor: ch.vendor || 'unknown',
        weight: ch.weight ?? 1.0,
        caps: caps[name] || null,
        roles: Object.entries(cfg.roles || {})
          .filter(([, r]) => Array.isArray(r.chain) && r.chain.includes(name))
          .map(([r]) => r),
      }));

    let status: 'ok' | 'waiting' | 'disabled' | 'error' = 'ok';
    if (park?.manual) status = 'disabled';
    else if (park || (binding && binding.remaining <= 0)) status = 'waiting';
    else if (probe?.error && !meta.metered) status = 'error';

    return {
      pool: pid,
      label: meta.label || pid,
      note: meta.note || '',
      adapter: meta.adapter || null,
      authEnv: meta.authEnv || '',
      authConfigured: Boolean(probe?.authConfigured),
      authHint: probe?.authHint || null,
      brandColor: meta.brandColor || (meta.adapter ? adapters.get(meta.adapter)?.brandColor : undefined) || '#64748b',
      metered: meta.metered === true,
      monthlyFee: meta.monthlyFee ?? null,
      monthlyTokens: meta.monthlyTokens ?? null,
      budget: meta.budget || null,
      status,
      parked: park ? { until: park.untilText, kind: park.kind, reason: park.reason, manual: park.manual, indefinite: park.indefinite } : null,
      windows,
      binding,
      balance: probe?.balance || null,
      error: probe?.error || null,
      models: probe?.models || [],
      channels,
    };
  });

  return {
    checkedAt: snapshot?.checkedAt || null,
    generatedAt: new Date().toISOString(),
    adapters: listAdapterMeta(adapters),
    pools,
  };
}

function buildRolesPayload(cfg: DevTeamConfig, snapshot: ProbeSnapshot | null, home?: string) {
  const caps = channelCapabilities(cfg, home);
  const roleKeys = Object.keys(cfg.roles || {});
  const ordered = roleKeys.includes('lead') ? ['lead', ...roleKeys.filter((r) => r !== 'lead')] : roleKeys;
  const defaults = cfg.policy?.defaultGuardrails;

  const roles = ordered.map((name) => {
    const r = cfg.roles[name];
    return {
      name,
      label: r.label || name,
      tool: r.tool || null,
      enabled: r.enabled !== false,
      readonly: Boolean(r.readonly),
      effort: r.effort || null,
      escalate: r.escalate || null,
      chain: Array.isArray(r.chain) ? r.chain : [],
      guardrails: { ...defaults, ...(r.guardrails || {}) },
    };
  });

  const channels = Object.entries(cfg.channels || {}).map(([name, ch]) => ({
    name,
    provider: ch.provider,
    model: ch.model,
    vendor: ch.vendor || 'unknown',
    pool: poolOf(cfg, name),
    metered: cfg.pools?.[poolOf(cfg, name)]?.metered === true,
    efforts: caps[name]?.efforts || [],
  }));

  // Merge live probe-discovered models + DSH profile models and compute `configured` fresh against cfg.channels
  const configuredRoutes = new Set<string>();
  for (const ch of Object.values(cfg.channels || {})) {
    const bare = ch.model.startsWith(ch.provider + '/') ? ch.model.slice(ch.provider.length + 1) : ch.model;
    configuredRoutes.add(`${ch.provider}|${bare}`);
  }
  const poolModelsMap = new Map<string, { pool: string; label: string; models: Array<{ id: string; name: string; provider: string; vendor: string; configured: boolean }>; seen: Set<string> }>();
  const pushPoolModel = (pool: string, m: { id: string; name?: string; provider: string; vendor?: string }) => {
    const entry = poolModelsMap.get(pool) || {
      pool,
      label: cfg.pools?.[pool]?.label || pool,
      models: [],
      seen: new Set<string>(),
    };
    const bare = m.id.startsWith(m.provider + '/') ? m.id.slice(m.provider.length + 1) : m.id;
    const key = `${m.provider}|${bare}`;
    if (entry.seen.has(key)) return;
    entry.seen.add(key);
    entry.models.push({
      id: bare,
      name: m.name || bare,
      provider: m.provider,
      vendor: m.vendor || cfg.pools?.[pool]?.vendor || 'unknown',
      configured: configuredRoutes.has(key),
    });
    poolModelsMap.set(pool, entry);
  };

  for (const [pool, info] of Object.entries(snapshot?.pools || {})) {
    for (const m of info.models || []) {
      if (m?.id && m?.provider) pushPoolModel(pool, m);
    }
  }
  const profileProviders = readProfileProviders(cfg, home);
  for (const [prov, spec] of Object.entries(profileProviders)) {
    const pool = poolForProvider(cfg, prov) || prov;
    for (const m of spec.models || []) {
      if (m?.id) pushPoolModel(pool, { id: m.id, name: m.name || m.id, provider: prov, vendor: m.vendor });
    }
  }
  const poolModels = [...poolModelsMap.values()].map(({ seen: _s, ...rest }) => rest);

  const modelFitness = computeModelRoleFitness(scanSessions(cfg, { home }), cfg);
  return { roles, channels, poolModels, modelFitness, policy: cfg.policy };
}

export function createApiHandler({
  ctx, getConfig, poller, nightlyScheduler, home, configFile,
}: {
  ctx?: Partial<DshHostContext>;
  getConfig: () => DevTeamConfig;
  poller: Pick<QuotaPoller, 'refresh'>;
  nightlyScheduler?: { runNext(opts?: { force?: boolean }): Promise<any>; isRunning(): boolean };
  home?: string;
  configFile?: string;
}) {
  let boardCache: { at: number; data: any } = { at: 0, data: null };
  const invalidateBoard = () => { boardCache = { at: 0, data: null }; };

  return async function handleApi(req: IncomingMessage, res: ServerResponse) {
    try {
      const denied = checkRequestSecurity(req, ctx);
      if (denied) return sendJson(res, 403, { ok: false, error: denied });
      const url = new URL(req.url || '/', 'http://localhost');
      const rest = url.pathname.startsWith(PREFIX)
        ? (url.pathname.slice(PREFIX.length).replace(/\/+$/, '') || '/')
        : url.pathname;
      const cfg = getConfig();

      if (rest === '/overview' && req.method === 'GET') {
        const snap = await poller.refresh({ allowStale: true });
        const analytics = buildUsageAnalytics(cfg, {
          home,
          range: url.searchParams.get('range') || '7d',
          dimension: url.searchParams.get('dimension') || 'all',
          target: url.searchParams.get('target') || '',
          project: url.searchParams.get('project') || '',
          metric: url.searchParams.get('metric') || 'weighted',
          probeSnapshot: snap,
        });
        const adapters = await loadAdapters({ home });
        const poolSummary = buildPoolsPayload(cfg, snap, adapters, home).pools.map((p) => ({
          pool: p.pool, label: p.label, status: p.status, brandColor: p.brandColor,
          remaining: p.binding?.remaining ?? null, balance: p.balance, metered: p.metered,
        }));
        return sendJson(res, 200, { ok: true, ...analytics, poolSummary });
      }

      if (rest === '/pools' && req.method === 'GET') {
        const force = url.searchParams.get('refresh') === '1';
        const snap = await poller.refresh({ force, allowStale: !force });
        const adapters = await loadAdapters({ home });
        return sendJson(res, 200, { ok: true, ...buildPoolsPayload(cfg, snap, adapters, home) });
      }

      if (rest === '/pools/park' && req.method === 'POST') {
        const body = await readJsonBody(req);
        const pool = String(body.pool || '').trim();
        const hours = Number(body.hours);
        if (!pool || !cfg.pools?.[pool]) return sendJson(res, 400, { ok: false, error: `未知额度池：${pool}` });
        if (![0, 1, 5, 24].includes(hours)) return sendJson(res, 400, { ok: false, error: 'hours 必须为 0/1/5/24' });
        const rec = parkPool(pool, { hours, reason: '手动停用（面板）', home });
        return sendJson(res, 200, { ok: true, record: rec });
      }

      if (rest === '/pools/clear' && req.method === 'POST') {
        const body = await readJsonBody(req);
        const pool = String(body.pool || '').trim();
        if (!pool) return sendJson(res, 400, { ok: false, error: '缺少 pool' });
        clearPool(pool, { home });
        return sendJson(res, 200, { ok: true });
      }

      if (rest === '/pools/test' && req.method === 'POST') {
        const body = await readJsonBody(req);
        const adapters = await loadAdapters({ home });
        const result = await probeOnePool(body.poolId || 'test', body.poolConfig || body, { adapters, home });
        return sendJson(res, 200, { ok: !result.error, result });
      }

      if (rest === '/pools/save' && req.method === 'POST') {
        const body = await readJsonBody(req);
        const poolId = String(body.poolId || '').trim();
        if (!/^[a-zA-Z0-9_-]{2,40}$/.test(poolId)) {
          return sendJson(res, 400, { ok: false, error: '池 ID 仅支持 2-40 位字母、数字、-、_' });
        }
        const next = structuredClone(cfg);
        next.pools[poolId] = {
          label: String(body.label || poolId).trim(),
          adapter: body.adapter || 'generic-http',
          authEnv: String(body.authEnv || '').trim(),
          brandColor: body.brandColor || '#f59e0b',
          note: String(body.note || '').trim(),
          metered: Boolean(body.metered),
          ...(body.monthlyFee ? { monthlyFee: Number(body.monthlyFee) } : {}),
          ...(body.monthlyTokens ? { monthlyTokens: Number(body.monthlyTokens) } : {}),
          ...(body.probeUrl ? { probeUrl: String(body.probeUrl).trim() } : {}),
          ...(body.authHeader ? { authHeader: String(body.authHeader).trim() } : {}),
          ...(body.authPrefix !== undefined ? { authPrefix: String(body.authPrefix) } : {}),
          ...(Array.isArray(body.windows) && body.windows.length ? { windows: body.windows } : {}),
          ...(body.balancePath ? { balancePath: String(body.balancePath).trim(), balanceCurrency: body.balanceCurrency || 'USD' } : {}),
          ...(body.probeCommand ? { probeCommand: String(body.probeCommand).trim() } : {}),
        };
        if (body.channel && body.channel.name && body.channel.provider && body.channel.model) {
          next.channels[body.channel.name] = {
            provider: String(body.channel.provider).trim(),
            model: String(body.channel.model).trim(),
            vendor: String(body.channel.vendor || 'custom').trim(),
            pool: poolId,
            weight: Number(body.channel.weight) || 1.0,
          };
        }
        saveConfig(next, { file: configFile, home });
        void poller.refresh({ force: true });
        return sendJson(res, 200, { ok: true, poolId });
      }

      if (rest === '/pools/sync-dsh' && req.method === 'POST') {
        const body = await readJsonBody(req);
        const profile = body.profile ? String(body.profile).trim() : undefined;
        const merged = mergeDshIntoConfig(cfg, { home, profile });
        saveConfig(merged.config, { file: configFile, home });
        void poller.refresh({ force: true });
        return sendJson(res, 200, {
          ok: true,
          addedPools: merged.addedPools,
          addedChannels: merged.addedChannels,
          discoveredProviders: merged.discoveredProviders,
        });
      }

      if (rest === '/pools/delete' && req.method === 'POST') {
        const body = await readJsonBody(req);
        const poolId = String(body.poolId || '').trim();
        if (!poolId || !cfg.pools?.[poolId]) return sendJson(res, 404, { ok: false, error: '额度池不存在' });
        const inUse = Object.entries(cfg.channels || {}).filter(([, c]) => c.pool === poolId).map(([n]) => n);
        if (inUse.length) return sendJson(res, 409, { ok: false, error: `以下通道仍引用此池：${inUse.join(', ')}` });
        const next = structuredClone(cfg);
        delete next.pools[poolId];
        saveConfig(next, { file: configFile, home });
        return sendJson(res, 200, { ok: true });
      }

      if (rest === '/roles' && req.method === 'GET') {
        const snap = await poller.refresh({ allowStale: true });
        return sendJson(res, 200, { ok: true, ...buildRolesPayload(cfg, snap, home) });
      }

      if (rest === '/roles/save' && req.method === 'POST') {
        const body = await readJsonBody(req);
        const role = String(body.role || '').trim();
        if (!role || !cfg.roles?.[role]) return sendJson(res, 400, { ok: false, error: `未知角色：${role}` });
        const next = structuredClone(cfg);
        if (Array.isArray(body.chain)) {
          if (!body.chain.length) return sendJson(res, 400, { ok: false, error: '备选链不能为空' });
          for (const ch of body.chain) {
            if (!next.channels[ch]) return sendJson(res, 400, { ok: false, error: `未知通道：${ch}` });
          }
          next.roles[role].chain = body.chain;
        }
        if (isObject(body.guardrails)) {
          const g: Record<string, any> = { ...(next.roles[role].guardrails || {}) };
          for (const k of ['softSteps', 'hardSteps', 'softContextTokens', 'hardContextTokens', 'serialNudgeStreak']) {
            if (body.guardrails[k] !== undefined) {
              const v = Number(body.guardrails[k]);
              if (Number.isFinite(v) && v > 0) g[k] = Math.round(v);
            }
          }
          next.roles[role].guardrails = g;
        }
        if (body.effort !== undefined) {
          if (body.effort) next.roles[role].effort = String(body.effort);
          else delete next.roles[role].effort;
        }
        if (typeof body.enabled === 'boolean') {
          if (role === 'lead' && !body.enabled) {
            return sendJson(res, 400, { ok: false, error: '总管角色（lead）不可停用' });
          }
          next.roles[role].enabled = body.enabled;
        }
        saveConfig(next, { file: configFile, home });
        return sendJson(res, 200, { ok: true, role: next.roles[role] });
      }

      if (rest === '/roles/add-model' && req.method === 'POST') {
        const body = await readJsonBody(req);
        const pool = String(body.pool || '').trim();
        const provider = String(body.provider || '').trim();
        const model = String(body.model || '').trim();
        if (!pool || !provider || !model) return sendJson(res, 400, { ok: false, error: '需要 pool、provider 和 model' });
        const slug = `${pool.slice(0, 6)}-${model.replace(/[^a-zA-Z0-9]+/g, '-').toLowerCase()}`.replace(/^-|-$/g, '').slice(0, 32);
        const next = structuredClone(cfg);
        const chName = next.channels[slug] ? `${slug}-${Date.now().toString(36).slice(-3)}` : slug;
        const fullModel = provider === 'opencode-go' && !model.startsWith('opencode-go/') ? `opencode-go/${model}` : model;
        next.channels[chName] = {
          provider,
          model: fullModel,
          vendor: String(body.vendor || 'custom'),
          pool,
          weight: Number(body.weight) || 1.0,
        };
        saveConfig(next, { file: configFile, home });
        return sendJson(res, 200, { ok: true, channel: chName });
      }

      if (rest === '/policy/save' && req.method === 'POST') {
        const body = await readJsonBody(req);
        const next = structuredClone(cfg);
        if (['saver', 'balanced', 'sprint'].includes(body.spendMode)) next.policy.spendMode = body.spendMode;
        if (['fast', 'standard', 'strict'].includes(body.workflowMode)) next.policy.workflowMode = body.workflowMode;
        if (isObject(body.cashBudget)) {
          const d = Number(body.cashBudget.dailyLimit);
          const m = Number(body.cashBudget.monthlyLimit);
          if (Number.isFinite(d) && d > 0) next.policy.cashBudget.dailyLimit = d;
          if (Number.isFinite(m) && m > 0) next.policy.cashBudget.monthlyLimit = m;
        }
        if (isObject(body.nightly)) {
          if (typeof body.nightly.enabled === 'boolean') next.policy.nightly.enabled = body.nightly.enabled;
          if (typeof body.nightly.startHour === 'number') next.policy.nightly.startHour = Math.max(0, Math.min(23, Math.round(body.nightly.startHour)));
          if (typeof body.nightly.endHour === 'number') next.policy.nightly.endHour = Math.max(0, Math.min(23, Math.round(body.nightly.endHour)));
          if (typeof body.nightly.minPoolRemaining === 'number') next.policy.nightly.minPoolRemaining = Math.max(0.05, Math.min(0.95, body.nightly.minPoolRemaining));
        }
        saveConfig(next, { file: configFile, home });
        invalidateBoard();
        return sendJson(res, 200, { ok: true, policy: next.policy });
      }

      if (rest === '/board' && req.method === 'GET') {
        const force = url.searchParams.get('refresh') === '1';
        const now = Date.now();
        // Fast 3s cache for near real-time Cockpit freshness
        if (!force && boardCache.data && now - boardCache.at < 3_000) {
          return sendJson(res, 200, { ok: true, ...boardCache.data });
        }
        const data = scanBoard(cfg, { home });
        boardCache = { at: now, data };
        return sendJson(res, 200, { ok: true, ...data });
      }

      if (rest === '/board/task' && req.method === 'GET') {
        const workspace = url.searchParams.get('workspace') || '';
        const id = url.searchParams.get('id') || '';
        if (!workspace || !id) return sendJson(res, 400, { ok: false, error: '需要 workspace 和 id' });
        return sendJson(res, 200, { ok: true, detail: inspectTaskDetail({ workspacePath: workspace, taskId: id }) });
      }

      if (rest === '/board/relay' && req.method === 'GET') {
        const workspace = url.searchParams.get('workspace') || '';
        const id = url.searchParams.get('id') || '';
        if (!workspace || !id) return sendJson(res, 400, { ok: false, error: '需要 workspace 和 id' });
        return sendJson(res, 200, { ok: true, relay: buildCleanRelayPack({ workspacePath: workspace, taskId: id }) });
      }

      if (rest === '/board/create' && req.method === 'POST') {
        const body = await readJsonBody(req);
        if (!body.workspacePath || !body.title) return sendJson(res, 400, { ok: false, error: '需要 workspacePath 和 title' });
        const created = createTaskSheet({
          workspacePath: String(body.workspacePath),
          taskId: body.taskId ? String(body.taskId) : undefined,
          title: String(body.title).trim(),
          role: String(body.role || 'backend'),
          risk: String(body.risk || 'low'),
          workflowMode: String(body.workflowMode || cfg.policy.workflowMode),
          allow: Array.isArray(body.allow) && body.allow.length ? body.allow : ['src/**', 'test/**'],
          verify: Array.isArray(body.verify) && body.verify.length ? body.verify : ['make verify-fast'],
          goal: String(body.goal || ''),
        });
        if (body.enqueueNightly) {
          enqueueNightlyJob({
            workspacePath: String(body.workspacePath),
            workspaceTitle: String(body.workspaceTitle || created.id),
            taskId: created.id,
            title: created.title,
            role: created.role,
            home,
          });
        }
        invalidateBoard();
        return sendJson(res, 200, { ok: true, task: created });
      }

      if (rest === '/board/merge' && req.method === 'POST') {
        const body = await readJsonBody(req);
        if (!body.workspacePath || !body.taskId) return sendJson(res, 400, { ok: false, error: '需要 workspacePath 和 taskId' });
        const merged = mergeTaskBranch({ workspacePath: String(body.workspacePath), taskId: String(body.taskId) });
        invalidateBoard();
        return sendJson(res, 200, merged);
      }

      if (rest === '/board/handoff' && req.method === 'POST') {
        const body = await readJsonBody(req);
        if (!body.workspacePath) return sendJson(res, 400, { ok: false, error: '需要 workspacePath' });
        const snap = generateHandoffSnapshot({
          cwd: String(body.workspacePath),
          note: String(body.note || ''),
          nextSteps: Array.isArray(body.nextSteps) ? body.nextSteps : [],
        });
        invalidateBoard();
        return sendJson(res, 200, { ok: true, file: snap.file, content: snap.content });
      }

      if (rest === '/nightly' && req.method === 'GET') {
        return sendJson(res, 200, {
          ok: true,
          jobs: loadNightlyQueue(home),
          running: nightlyScheduler?.isRunning?.() || false,
          policy: cfg.policy.nightly,
        });
      }

      if (rest === '/nightly/enqueue' && req.method === 'POST') {
        const body = await readJsonBody(req);
        if (!body.workspacePath || !body.taskId) return sendJson(res, 400, { ok: false, error: '需要 workspacePath 和 taskId' });
        const job = enqueueNightlyJob({
          workspacePath: String(body.workspacePath),
          workspaceTitle: String(body.workspaceTitle || ''),
          taskId: String(body.taskId),
          title: String(body.title || body.taskId),
          role: String(body.role || 'backend'),
          priority: Number(body.priority) || 10,
          home,
        });
        invalidateBoard();
        return sendJson(res, 200, { ok: true, job });
      }

      if (rest === '/nightly/remove' && req.method === 'POST') {
        const body = await readJsonBody(req);
        removeNightlyJob(String(body.id || body.taskId || ''), { workspacePath: body.workspacePath, home });
        invalidateBoard();
        return sendJson(res, 200, { ok: true });
      }

      if (rest === '/nightly/run' && req.method === 'POST') {
        if (!nightlyScheduler) return sendJson(res, 400, { ok: false, error: '夜间调度器未挂载' });
        const resRun = await nightlyScheduler.runNext({ force: true });
        invalidateBoard();
        return sendJson(res, 200, { ok: resRun.started, ...resRun });
      }

      if (rest === '/runs' && req.method === 'GET') {
        return sendJson(res, 200, { ok: true, runs: loadLiveRuns(home) });
      }

      if (rest === '/runs/kill' && req.method === 'POST') {
        const body = await readJsonBody(req);
        const id = String(body.id || '').trim();
        if (!id) return sendJson(res, 400, { ok: false, error: '需要 id' });
        const result = killLiveRun(id, home);
        invalidateBoard();
        return sendJson(res, result.ok ? 200 : 400, result);
      }

      if (rest === '/skills' && req.method === 'GET') {
        return sendJson(res, 200, { ok: true, ...getSkillStatuses() });
      }

      if (rest === '/skills/install' && req.method === 'POST') {
        const body = await readJsonBody(req);
        const raw = String(body.target || '').trim();
        const validIds: SkillTargetId[] = ['antigravity', 'claude-code', 'codex'];
        let targets: SkillTargetId[] = [];
        if (raw === 'all') {
          targets = validIds;
        } else if (raw === 'detected') {
          const st = getSkillStatuses();
          targets = st.targets.filter((t) => t.detected).map((t) => t.id);
          if (!targets.length) targets = validIds;
        } else if (validIds.includes(raw as SkillTargetId)) {
          targets = [raw as SkillTargetId];
        } else {
          return sendJson(res, 400, { ok: false, error: `未知目标客户端：${raw}` });
        }
        const results = targets.map((t) => installSkill(t));
        return sendJson(res, 200, { ok: true, results, ...getSkillStatuses() });
      }

      if (rest === '/skills/uninstall' && req.method === 'POST') {
        const body = await readJsonBody(req);
        const raw = String(body.target || '').trim() as SkillTargetId;
        if (!['antigravity', 'claude-code', 'codex'].includes(raw)) {
          return sendJson(res, 400, { ok: false, error: `未知目标客户端：${raw}` });
        }
        const result = uninstallSkill(raw);
        return sendJson(res, 200, { ...result, ...getSkillStatuses() });
      }

      if (rest === '/setup/sync' && req.method === 'POST') {
        const body = await readJsonBody(req);
        const profile = String(body.profile || cfg.dsh?.providersFromProfile || 'desktop').trim();
        const result = await runSetup({ profile, probe: true, home, configFile });
        return sendJson(res, 200, {
          ok: true,
          profile: result.profile,
          patchFile: result.patchFile,
          count: result.decisions.length,
          decisions: result.decisions.map((d) => ({ role: d.role, tool: d.tool, channel: d.channel, model: d.model })),
        });
      }

      return sendJson(res, 404, { ok: false, error: `未知路由：${rest}` });
    } catch (e: any) {
      return sendJson(res, 500, { ok: false, error: String(e?.message || e) });
    }
  };
}

export function registerApiServer(ctx: DshHostContext, deps: {
  getConfig: () => DevTeamConfig;
  poller: QuotaPoller;
  nightlyScheduler?: { runNext(opts?: { force?: boolean }): Promise<any>; isRunning(): boolean };
  home?: string;
  configFile?: string;
}): boolean {
  if (!ctx?.webServer?.register) return false;
  const handler = createApiHandler({ ctx, ...deps });
  ctx.effect?.(() => ctx.webServer!.register({ kind: 'prefix', path: PREFIX, handler }), 'devteam: /devteam API');
  return true;
}

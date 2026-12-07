// dsh-devteam — Unified DSH Host Plugin Entry Point (TypeScript, macOS & Windows).
import fs from 'node:fs';
import path from 'node:path';
import { randomUUID } from 'node:crypto';
import { channelCapabilities, channelOf, dshHome, loadConfig, poolOf } from '../shared/config';
import { classifyFailure, parseResetTime } from '../shared/classify';
import { fmtLocal, parkPool } from '../shared/state';
import { collectWallPatterns, createPoller, loadAdapters } from './providers/registry';
import { ensureDefaultConfig } from './providers/discover';
import { registerModeProjection, resolveTeamMode } from './runtime/mode';
import { evaluateCircuitBreaker, readBudgetState, registerBudgetProjection } from './runtime/budget';
import { createIdentityTracker, isChildAgent } from './runtime/identity';
import { pickChannel } from './runtime/router';
import { checkWriteFence } from './runtime/fence';
import { evaluateGate, formatGateFeedback, recordGateInReceipt } from './runtime/gate';
import { registerPromptSection } from './runtime/prompt';
import { handleTeamCommand } from './runtime/commands';
import { createNightlyScheduler } from './runtime/nightly';
import { computeCashSpend } from './analytics/forecast';
import { scanSessions } from './analytics/scanner';
import { registerApiServer } from './api/server';
import type { DshAgent, DshHostContext, DshModelSelection, DshProjectionHandle } from '../types/dsh';
import type { BudgetState } from '../types/model';

export const name = 'devteam';
export const inject = {
  workingDirectory: { required: false },
  sessionProjections: { required: false },
  systemPrompt: { required: false },
  agents: { required: false },
};

export interface HostPluginConfig {
  dshHome?: string;
  configFile?: string;
  logFile?: string;
  rootRole?: string;
  teamMode?: boolean;
  failover?: boolean;
  fence?: boolean;
  gate?: boolean;
}

const isOff = (feature: 'failover' | 'fence' | 'gate', config: HostPluginConfig) =>
  config?.[feature] === false || String(process.env[`TEAM_${feature.toUpperCase()}`] || '').toLowerCase() === 'off';

const userMessage = (text: string) => Object.freeze({
  id: randomUUID(),
  role: 'user',
  content: Object.freeze([Object.freeze({ type: 'text', text })]),
  source: Object.freeze({ kind: 'user' }),
});

function createLogger(home?: string, customFile?: string) {
  const file = customFile || path.join(dshHome(home), 'devteam', 'runtime.log');
  return (event: string, data: Record<string, unknown> = {}) => {
    try {
      fs.mkdirSync(path.dirname(file), { recursive: true });
      fs.appendFileSync(file, JSON.stringify({ t: new Date().toISOString(), event, ...data }) + '\n', 'utf8');
    } catch { /* ignore */ }
  };
}

export async function apply(ctx: DshHostContext, config: HostPluginConfig = {}): Promise<void> {
  const home = config.dshHome || undefined;
  const configFile = config.configFile || undefined;
  const log = createLogger(home, config.logFile);
  // First-boot zero-config bootstrap: auto-discover user's DSH providers & models into ~/.dsh/devteam/config.json
  try {
    const boot = ensureDefaultConfig({ home, file: configFile });
    if (boot.created) {
      log('bootstrap-config', { file: boot.file, discoveredProviders: boot.discoveredProviders });
    }
  } catch (e: any) {
    log('error', { where: 'bootstrap-config', message: String(e?.message || e) });
  }
  const getConfig = () => loadConfig({ file: configFile, home });

  const cwdOf = (agent?: DshAgent) => {
    try { return ctx.workingDirectory?.get?.(agent?.session) || agent?.session?.header?.cwd || process.cwd(); }
    catch { return agent?.session?.header?.cwd || process.cwd(); }
  };

  const findParent = (agent: DshAgent): DshAgent | undefined => {
    const pid = agent?.session?.header?.parentSession;
    if (!pid) return undefined;
    try {
      const list = ctx.get?.('agents')?.list?.() || ctx.agents?.list?.() || [];
      return list.find((a) => a.id === pid || a.session?.id === pid);
    } catch { return undefined; }
  };

  const modeDefault = config.teamMode !== false;
  let modeHandle: DshProjectionHandle<{ on?: boolean }> | undefined;
  let budgetHandle: DshProjectionHandle<BudgetState> | undefined;
  try { modeHandle = await registerModeProjection(ctx, { defaultOn: modeDefault }); }
  catch (e: any) { log('error', { where: 'mode-projection', message: String(e?.message || e) }); }

  try { budgetHandle = await registerBudgetProjection(ctx, getConfig); }
  catch (e: any) { log('error', { where: 'budget-projection', message: String(e?.message || e) }); }

  const isTeamOn = (agent?: DshAgent) => resolveTeamMode({
    agent, handle: modeHandle, defaultOn: modeDefault, findParent, home,
  });

  const identity = createIdentityTracker({ getConfig, home });
  const getRole = (agent?: DshAgent) => identity.roleFor(agent, {
    rootRole: config.rootRole || 'lead',
    teamOn: isTeamOn(agent),
  });

  const poller = createPoller(getConfig, { home });
  let cachedWallPatterns: string[] = [];
  loadAdapters({ home })
    .then((adapters) => { cachedWallPatterns = collectWallPatterns(adapters, getConfig()); })
    .catch(() => {});

  const nightlyScheduler = createNightlyScheduler({ getConfig, poller, home, log });
  ctx.effect?.(() => {
    poller.start();
    nightlyScheduler.start();
    return () => { poller.stop(); nightlyScheduler.stop(); };
  }, 'devteam: provider poller & nightly scheduler');

  ctx.inject?.(['webServer'], (c) => {
    const ok = registerApiServer(c as unknown as DshHostContext, { getConfig, poller, nightlyScheduler, home, configFile });
    log('api-registered', { ok });
  });

  registerPromptSection(ctx, {
    getConfig,
    isTeamOn,
    getRole,
    isChild: isChildAgent,
    getBudgetState: (agent) => readBudgetState(budgetHandle, agent?.session),
    getCwd: (agent) => cwdOf(agent),
    log,
  });

  const getCashSpend = () => computeCashSpend(getConfig(), scanSessions(getConfig(), { home }));

  const selectChannel = (agent: DshAgent, chName: string, role: string) => {
    const cfg = getConfig();
    const ch = cfg.channels?.[chName];
    if (!ch || !agent.model) return;
    const caps = channelCapabilities(cfg, home)[chName];
    const effort = cfg.roles?.[role]?.effort;
    const pick = effort && caps?.efforts?.includes(effort) ? { reasoningEffort: effort } : {};
    agent.model.select({ provider: ch.provider, model: ch.model, ...pick });
  };

  ctx.on('tools/pre-execute', async (exec: any, next: () => any) => {
    try {
      if (exec?.agent && exec?.name) {
        const cfg = getConfig();
        const disabledHit = Object.entries(cfg.roles || {}).find(
          ([r, spec]) => r !== 'lead' && spec.tool === exec.name && spec.enabled === false,
        );
        if (disabledHit) {
          const [rName, rSpec] = disabledHit;
          const reason = `委派被拦截：角色「${rSpec.label || rName}」(${exec.name}) 已停用，请改派其他已启用角色或自行处理。`;
          log('role-disabled', { role: rName, tool: exec.name });
          return { kind: 'deny', reason };
        }
        identity.enqueueDelegation(exec.agent, exec.name);
      }
    } catch (e: any) { log('error', { where: 'identity-enqueue', message: String(e?.message || e) }); }
    return next();
  }, true);

  const stepModel = new WeakMap<DshAgent, DshModelSelection | undefined>();
  const switchedNotice = new WeakMap<DshAgent, string>();
  const breakerFired = new WeakMap<DshAgent, Set<string>>();

  const runPreflight = (agent: DshAgent, why: string) => {
    if (isOff('failover', config) || !(isTeamOn(agent) || isChildAgent(agent))) return;
    try {
      const cfg = getConfig();
      const role = getRole(agent);
      const cur = channelOf(cfg, agent.model?.current?.());
      if (!role || !cur) return;
      const decision = pickChannel(cfg, role, {
        currentChannel: cur,
        home,
        probeSnapshot: poller.latest() || undefined,
        cashSpend: getCashSpend(),
        respectStickiness: true,
      });
      if (decision.channel && decision.channel !== cur) {
        log('preflight', { role, from: cur, to: decision.channel, why, reason: decision.reason });
        selectChannel(agent, decision.channel, role);
      }
    } catch (e: any) { log('error', { where: 'preflight', message: String(e?.message || e) }); }
  };

  ctx.on('agent/created', ({ agent }: { agent: DshAgent }) => {
    try {
      const rec = identity.onAgentCreated(agent, { cwd: cwdOf(agent) });
      log('created', { session: rec.session, role: rec.role, project: rec.project, task: rec.task, channel: rec.channel });
      runPreflight(agent, 'created');
    } catch (e: any) { log('error', { where: 'agent-created', message: String(e?.message || e) }); }
  });

  ctx.on('agent/status', ({ agent, status }: { agent: DshAgent; status: string }) => {
    if (status === 'running') runPreflight(agent, 'turn');
  });

  ctx.on('agent/pre-step', async (p: { agent: DshAgent; modelSelection?: DshModelSelection }, next: () => any) => {
    stepModel.set(p.agent, p.modelSelection);
    if (isTeamOn(p.agent) && isChildAgent(p.agent)) {
      try {
        let fired = breakerFired.get(p.agent);
        if (!fired) { fired = new Set(); breakerFired.set(p.agent, fired); }
        const verdict = evaluateCircuitBreaker({
          cfg: getConfig(),
          role: getRole(p.agent),
          isChild: true,
          state: readBudgetState(budgetHandle, p.agent?.session),
          firedSet: fired,
        });
        if (verdict.action !== 'none' && verdict.message) {
          log('circuit-breaker', { action: verdict.action, role: getRole(p.agent), reason: verdict.reason });
          p.agent.steer?.(userMessage(verdict.message));
        }
      } catch (e: any) { log('error', { where: 'circuit-breaker', message: String(e?.message || e) }); }
    }
    return next();
  });

  ctx.on('agent/request-error', async (p: { agent: DshAgent; failure?: any }, next: () => any) => {
    if (isOff('failover', config) || !(isTeamOn(p.agent) || isChildAgent(p.agent))) return next();
    try {
      const cfg = getConfig();
      const role = getRole(p.agent);
      if (!role) return next();
      const kind = classifyFailure(p.failure, cfg.errors, cachedWallPatterns);
      if (kind !== 'wall') {
        if (p.failure?.status === 429 || kind === 'config') {
          log('failure', { role, kind, code: p.failure?.code, status: p.failure?.status, msg: String(p.failure?.message || '').slice(0, 160) });
        }
        return next();
      }
      const cur = channelOf(cfg, stepModel.get(p.agent) || p.agent.model?.current?.());
      const until = parseResetTime(p.failure) || new Date(Date.now() + (cfg.policy?.wallDefaultCooldownHours ?? 5) * 36e5);
      if (cur) parkPool(poolOf(cfg, cur), { until, reason: `${p.failure?.code || 'WALL'}: ${p.failure?.message || ''}`, home });

      const pick = pickChannel(cfg, role, {
        excludeChannel: cur || null,
        home,
        probeSnapshot: poller.latest() || undefined,
        cashSpend: getCashSpend(),
        respectStickiness: false,
      });
      log('wall', { role, from: cur || null, to: pick.channel || null, until: fmtLocal(until), reason: pick.reason });
      if (!pick.channel) return next();

      selectChannel(p.agent, pick.channel, role);
      const fromModel = cur ? (cfg.channels?.[cur]?.model || '原模型') : '原模型';
      const toModel = cfg.channels?.[pick.channel]?.model || pick.channel;
      switchedNotice.set(p.agent, `【额度切换】${fromModel} 额度已用尽，已切换到 ${toModel}。请从中断处继续，勿重复已完成步骤。`);
      return undefined;
    } catch (e: any) {
      log('error', { where: 'request-error', message: String(e?.message || e) });
      return next();
    }
  }, true);

  ctx.on('agent/error', ({ agent }: { agent: DshAgent }) => {
    const notice = switchedNotice.get(agent);
    if (!notice) return;
    switchedNotice.delete(agent);
    agent.whenIdle?.().then(() => {
      agent.followup?.(userMessage(notice));
      log('resume', { agent: agent.id });
    }, (e: any) => log('error', { where: 'resume', message: String(e?.message || e) }));
  });

  ctx.on('tools/pre-execute', async (exec: any, next: () => any) => {
    if (isOff('fence', config) || !exec?.agent || !isTeamOn(exec.agent)) return next();
    try {
      const role = getRole(exec.agent);
      const reason = checkWriteFence({
        cfg: getConfig(),
        role,
        cwd: cwdOf(exec.agent),
        toolName: exec.name,
        args: exec.arguments,
      });
      if (reason) {
        log('fence', { role, tool: exec.name, target: exec.arguments?.file_path || exec.arguments?.path, reason });
        return { kind: 'deny', reason };
      }
    } catch (e: any) { log('error', { where: 'fence', message: String(e?.message || e) }); }
    return next();
  });

  const gateRounds = new Map<string, number>();
  ctx.on('agent/turn-stopping', async ({ agent, signal }: { agent?: DshAgent; signal?: AbortSignal }) => {
    if (isOff('gate', config) || !agent || !isTeamOn(agent)) return;
    try {
      const cfg = getConfig();
      const role = getRole(agent);
      const res = await evaluateGate({ cfg, role, cwd: cwdOf(agent), signal });
      if (!res || res.skipped) return;
      const max = cfg.gate?.maxRounds ?? 2;
      const key = `${agent.id}:${res.task}`;
      const round = (gateRounds.get(key) || 0) + (res.ok ? 0 : 1);
      gateRounds.set(key, round);
      log('gate', { role, task: res.task, ok: res.ok, round });
      if (res.ok || round > max) {
        recordGateInReceipt(res, Math.min(round, max), max);
        return;
      }
      agent.steer?.(userMessage(formatGateFeedback(res, round, max)));
    } catch (e: any) { log('error', { where: 'gate', message: String(e?.message || e) }); }
  });

  ctx.inject?.(['commands'], (c) => {
    c.effect(() => c.commands.register({
      name: 'team',
      description: 'DevTeam v2：团队开关、会话预算水位、额度池、角色护栏、任务单与 worktree',
      handler: async ({ agent, rawInput }) => {
        try {
          const text = handleTeamCommand({
            rawInput,
            agent,
            cfg: getConfig(),
            home,
            cwd: cwdOf(agent),
            isTeamOn: isTeamOn(agent),
            budgetState: readBudgetState(budgetHandle, agent?.session),
            hasModeHandle: Boolean(modeHandle),
          });
          return { kind: 'success', text };
        } catch (e: any) {
          return { kind: 'error', text: String(e?.message || e) };
        }
      },
    }));
  });

  log('loaded', { version: '2.0.0', rootRole: config.rootRole || 'lead', teamModeDefault: modeDefault });
}

import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { execFileSync } from 'node:child_process';
import { Readable } from 'node:stream';
import { normalizeConfig, saveConfig } from '../dist/lib/shared/config.js';
import { computeWindowUrgency, pickChannel } from '../dist/lib/host/runtime/router.js';
import { checkWriteFence } from '../dist/lib/host/runtime/fence.js';
import { buildCleanRelayPack, createTaskSheet, generateHandoffSnapshot } from '../dist/lib/host/runtime/handoff.js';
import { createNdjsonEventTracker, formatToolAction, loadLiveRuns } from '../dist/lib/host/runtime/live-runs.js';
import {
  SKILL_VERSION,
  getSkillStatuses,
  installSkill,
  uninstallSkill,
} from '../dist/lib/host/runtime/skill-installer.js';
import {
  enqueueNightlyJob,
  hasIdleSubscriptionQuota,
  isWithinNightlyWindow,
  loadNightlyQueue,
  removeNightlyJob,
} from '../dist/lib/host/runtime/nightly.js';
import {
  computeCashSpend,
  computeModelRoleFitness,
  computeObservedBalanceSpend,
  computeSubscriptionRoi,
  recordBalanceSnapshots,
} from '../dist/lib/host/analytics/forecast.js';
import { scanBoard } from '../dist/lib/host/analytics/board.js';
import { createApiHandler } from '../dist/lib/host/api/server.js';

function tmpDir(prefix) {
  return fs.mkdtempSync(path.join(os.tmpdir(), prefix));
}

function makeRes() {
  const out = { statusCode: 200, headers: {}, body: '' };
  return {
    set statusCode(v) { out.statusCode = v; },
    get statusCode() { return out.statusCode; },
    setHeader(k, v) { out.headers[k.toLowerCase()] = v; },
    end(chunk) { out.body = String(chunk || ''); },
    json() { return JSON.parse(out.body); },
  };
}

function makeReq(method, url, body, headers = {}) {
  const s = Readable.from(body ? [JSON.stringify(body)] : []);
  s.method = method;
  s.url = url;
  s.headers = { host: 'localhost:3000', ...headers };
  return s;
}

function initGitRepo(dir) {
  execFileSync('git', ['init', '-b', 'main'], { cwd: dir, stdio: 'ignore', windowsHide: true });
  execFileSync('git', ['config', 'user.email', 'dev@example.com'], { cwd: dir, stdio: 'ignore', windowsHide: true });
  execFileSync('git', ['config', 'user.name', 'Solo Dev'], { cwd: dir, stdio: 'ignore', windowsHide: true });
  fs.writeFileSync(path.join(dir, 'README.md'), '# Demo Project\n', 'utf8');
  execFileSync('git', ['add', '.'], { cwd: dir, stdio: 'ignore', windowsHide: true });
  execFileSync('git', ['commit', '-m', 'init'], { cwd: dir, stdio: 'ignore', windowsHide: true });
}

test('Use-It-Or-Lose-It urgency prioritizes soon-expiring 5h pool over 5-day weekly pool in balanced mode', () => {
  const home = tmpDir('devteam-urgency-');
  const now = new Date('2026-12-06T12:00:00Z');
  const cfg = normalizeConfig({
    policy: { spendMode: 'balanced', preflightMinRemaining: 0.1 },
    pools: {
      weeklyPool: { label: 'Weekly Pool', budget: { tierMin: 0, aTierChannel: 'ch-weekly' } },
      rolling5h: { label: '5h Rolling', budget: { tierMin: 0, aTierChannel: 'ch-5h' } },
    },
    channels: {
      'ch-weekly': { provider: 'p1', model: 'm1', vendor: 'v1', pool: 'weeklyPool' },
      'ch-5h': { provider: 'p2', model: 'm2', vendor: 'v2', pool: 'rolling5h' },
    },
    roles: {
      backend: { chain: ['ch-weekly', 'ch-5h'] },
    },
  });

  const snap = {
    checkedAt: now.toISOString(),
    pools: {
      weeklyPool: {
        windows: [{ name: 'weekly', remaining: 0.7, resetsAt: new Date(now.getTime() + 120 * 3600_000).toISOString() }],
      },
      rolling5h: {
        windows: [{ name: '5h', remaining: 0.6, resetsAt: new Date(now.getTime() + 0.8 * 3600_000).toISOString() }],
      },
    },
  };

  const uWeekly = computeWindowUrgency(snap.pools.weeklyPool.windows, now);
  const u5h = computeWindowUrgency(snap.pools.rolling5h.windows, now);
  assert.ok(u5h.urgency > uWeekly.urgency * 10);

  // In balanced mode, urgency picks ch-5h first to burn expiring 5h quota!
  const balancedPick = pickChannel(cfg, 'backend', { home, probeSnapshot: snap, now });
  assert.equal(balancedPick.channel, 'ch-5h');

  // In sprint mode (without prior stickiness), pure configured quality chain order wins (ch-weekly)
  const sprintCfg = normalizeConfig({ ...cfg, policy: { ...cfg.policy, spendMode: 'sprint' } });
  const sprintPick = pickChannel(sprintCfg, 'backend', { home, probeSnapshot: snap, respectStickiness: false, now });
  assert.equal(sprintPick.channel, 'ch-weekly');

  fs.rmSync(home, { recursive: true, force: true });
});

test('spendMode saver and balanced cashBudget redline block pay-as-you-go metered fallback', () => {
  const home = tmpDir('devteam-budget-');
  const now = new Date('2026-12-06T12:00:00Z');
  const baseCfg = {
    pools: {
      sub: { label: 'Sub', budget: { tierMin: 0, aTierChannel: 'ch-sub' } },
      payg: { label: 'PayG', metered: true },
    },
    channels: {
      'ch-sub': { provider: 'p1', model: 'm1', vendor: 'v1', pool: 'sub' },
      'ch-payg': { provider: 'p2', model: 'm2', vendor: 'v2', pool: 'payg' },
    },
    roles: {
      backend: { chain: ['ch-sub', 'ch-payg'] },
    },
  };
  const exhaustedSub = {
    checkedAt: now.toISOString(),
    pools: { sub: { windows: [{ name: '5h', remaining: 0.02, resetsAt: new Date(now.getTime() + 3600_000).toISOString() }] } },
  };

  // 1. Saver mode (writeTask + low 2% sub): NEVER falls back to metered
  const saverCfg = normalizeConfig({ ...baseCfg, policy: { spendMode: 'saver' } });
  const saverPick = pickChannel(saverCfg, 'backend', { home, probeSnapshot: exhaustedSub, writeTask: true, now });
  assert.equal(saverPick.channel, null);
  assert.equal(saverPick.blockedByBudget, true);

  // 2. Balanced mode under daily limit: allows metered fallback
  const balCfg = normalizeConfig({ ...baseCfg, policy: { spendMode: 'balanced', cashBudget: { dailyLimit: 15, monthlyLimit: 150 } } });
  const okPick = pickChannel(balCfg, 'backend', {
    home, probeSnapshot: exhaustedSub, writeTask: true, now, cashSpend: { todayMeteredCost: 5, monthMeteredCost: 20 },
  });
  assert.equal(okPick.channel, 'ch-payg');
  assert.equal(okPick.metered, true);

  // 3. Balanced mode hitting daily limit: blocks metered fallback
  const blockedPick = pickChannel(balCfg, 'backend', {
    home, probeSnapshot: exhaustedSub, writeTask: true, now, cashSpend: { todayMeteredCost: 15.5, monthMeteredCost: 20 },
  });
  assert.equal(blockedPick.channel, null);
  assert.equal(blockedPick.blockedByBudget, true);

  fs.rmSync(home, { recursive: true, force: true });
});

test('workflowMode fast lets lead edit business code directly, while standard blocks lead edits', () => {
  const repo = tmpDir('devteam-wf-');
  initGitRepo(repo);
  const target = path.join(repo, 'src', 'app.ts');

  const stdCfg = normalizeConfig({ policy: { workflowMode: 'standard' }, roles: { lead: { label: '总管', chain: [] } } });
  const stdBlock = checkWriteFence({ cfg: stdCfg, role: 'lead', cwd: repo, toolName: 'write', args: { file_path: target } });
  assert.ok(typeof stdBlock === 'string' && stdBlock.includes('standard'));

  const fastCfg = normalizeConfig({ policy: { workflowMode: 'fast' }, roles: { lead: { label: '总管', chain: [] } } });
  const fastBlock = checkWriteFence({ cfg: fastCfg, role: 'lead', cwd: repo, toolName: 'write', args: { file_path: target } });
  assert.equal(fastBlock, undefined);

  fs.rmSync(repo, { recursive: true, force: true });
});

test('honest 30d subscription ROI, balance ledger delta, and role-normalized 5-dim fitness work accurately', () => {
  const home = tmpDir('devteam-roi-');
  const now = new Date('2026-12-06T12:00:00Z');
  const cfg = normalizeConfig({
    pools: {
      subGreat: { label: 'Great Sub', monthlyFee: 80, monthlyTokens: 50_000_000 },
      subShared: { label: 'Shared Sub', monthlyFee: 140, monthlyTokens: 80_000_000 },
      subIdle: { label: 'Idle Sub', monthlyFee: 200, monthlyTokens: 50_000_000 },
      payg: { label: 'DeepSeek PayG', metered: true },
    },
    channels: {},
    roles: {
      scout: { label: '侦察员', chain: [], guardrails: { softSteps: 20, hardSteps: 40, softContextTokens: 90_000, hardContextTokens: 160_000 } },
      backend: { label: '后端', chain: [], guardrails: { softSteps: 40, hardSteps: 80, softContextTokens: 120_000, hardContextTokens: 220_000 } },
    },
  });

  // Record 3 balance snapshots for payg: ¥220 -> ¥215.50 (spent ¥4.50) -> top-up to ¥300 -> ¥297 (spent ¥3.00) => net ¥7.50
  recordBalanceSnapshots({ checkedAt: '', pools: { payg: { balance: { amount: 220, currency: 'CNY', available: true } } } }, home, new Date(now.getTime() - 7200_000));
  recordBalanceSnapshots({ checkedAt: '', pools: { payg: { balance: { amount: 215.5, currency: 'CNY', available: true } } } }, home, new Date(now.getTime() - 5400_000));
  recordBalanceSnapshots({ checkedAt: '', pools: { payg: { balance: { amount: 300, currency: 'CNY', available: true } } } }, home, new Date(now.getTime() - 3600_000));
  recordBalanceSnapshots({ checkedAt: '', pools: { payg: { balance: { amount: 297, currency: 'CNY', available: true } } } }, home, new Date(now.getTime() - 1800_000));

  const obsSpend = computeObservedBalanceSpend('payg', now.getTime() - 86400_000, home);
  assert.equal(obsSpend, 7.5);

  const makeSess = (id, overrides) => ({
    sessionId: id, timestampMs: now.getTime() - 3600_000, pool: 'subGreat', provider: 'zhipu', model: 'glm-5.3',
    role: 'backend', project: 'app', task: 'T-001', steps: 28, turns: 1, toolSteps: 20, toolCalls: 42, retries: 0,
    uncachedInput: 5_000_000, cacheRead: 20_000_000, cacheWrite: 0, output: 1_500_000,
    totalTokens: 26_500_000, weightedTokens: 11_500_000, avgPromptPerStep: 55_000, lastPromptTokens: 60_000,
    cacheHitPct: 90, equivalentCost: 45, anomalies: [], ...overrides,
  });

  const sessions = [
    // 3 healthy, parallel backend runs on glm-5.3 => total ¥135 >= 1.5x ¥80 fee => great!
    makeSess('s1', {}),
    makeSess('s2', {}),
    makeSess('s3', {}),
    // 3 slow, serial scout runs on bad-model (55 steps vs 20-step scout baseline!) => caution!
    makeSess('s4', { pool: 'payg', provider: 'ds', model: 'slow-scout', role: 'scout', steps: 55, toolSteps: 50, toolCalls: 52, avgPromptPerStep: 170_000, lastPromptTokens: 185_000, output: 1000, weightedTokens: 8_000_000, equivalentCost: 2, anomalies: ['上下文严重膨胀'] }),
    makeSess('s5', { pool: 'payg', provider: 'ds', model: 'slow-scout', role: 'scout', steps: 60, toolSteps: 55, toolCalls: 56, avgPromptPerStep: 175_000, lastPromptTokens: 190_000, output: 1000, weightedTokens: 8_000_000, equivalentCost: 2, anomalies: ['上下文严重膨胀'] }),
    makeSess('s6', { pool: 'payg', provider: 'ds', model: 'slow-scout', role: 'scout', steps: 52, toolSteps: 48, toolCalls: 50, avgPromptPerStep: 165_000, lastPromptTokens: 180_000, output: 1000, weightedTokens: 8_000_000, equivalentCost: 2, anomalies: ['上下文严重膨胀'] }),
    // Only 1 run for rare-model => insufficient sample confidence!
    makeSess('s7', { pool: 'subShared', provider: 'oc', model: 'rare-model', role: 'backend', steps: 10, equivalentCost: 4 }),
  ];

  // Cash spend uses observed balance delta (¥7.50) instead of raw token estimate (¥6.00)
  const cash = computeCashSpend(cfg, sessions, now, home);
  assert.equal(cash.todayMeteredCost, 7.5);
  assert.equal(cash.monthMeteredCost, 7.5);

  const probeSnap = {
    checkedAt: now.toISOString(),
    pools: {
      subShared: { windows: [{ key: 'monthly', label: '每月', remaining: 0.5, resetsAt: null }] },
      payg: { windows: [], balance: { amount: 297, currency: 'CNY', available: true } },
    },
  };
  const roi = computeSubscriptionRoi(cfg, sessions, now, { probeSnapshot: probeSnap, home });
  const great = roi.find((r) => r.pool === 'subGreat');
  const shared = roi.find((r) => r.pool === 'subShared');
  const idle = roi.find((r) => r.pool === 'subIdle');
  const payg = roi.find((r) => r.pool === 'payg');

  assert.equal(great.verdict, 'great');
  assert.equal(great.equivalentValue, 135); // actual 30d sum, NO 30/7 inflation!
  assert.equal(shared.verdict, 'ok');       // probe says 50% monthly used -> NOT falsely underused!
  assert.equal(shared.probeUsedPct, 50);
  assert.equal(idle.verdict, 'underused');
  assert.equal(payg.costSource, 'balance_delta');
  assert.equal(payg.equivalentValue, 7.5);

  const fitness = computeModelRoleFitness(sessions, cfg);
  const glm = fitness.find((f) => f.model === 'glm-5.3' && f.role === 'backend');
  const slow = fitness.find((f) => f.model === 'slow-scout' && f.role === 'scout');
  const rare = fitness.find((f) => f.model === 'rare-model');

  assert.equal(glm.verdict, 'recommended');
  assert.ok(glm.score >= 80);
  assert.equal(slow.verdict, 'caution');
  assert.ok(slow.score < 54);
  assert.equal(slow.baselineSteps, 20); // scout baseline, NOT 40!
  assert.equal(rare.verdict, 'insufficient');

  fs.rmSync(home, { recursive: true, force: true });
});

test('handoff snapshot, task creation, clean relay pack, nightly queue, and Cockpit board scanner work end-to-end', async () => {
  const home = tmpDir('devteam-cockpit-home-');
  const codeRoot = tmpDir('devteam-cockpit-code-');
  const repo = path.join(codeRoot, 'demo-cockpit');
  fs.mkdirSync(repo, { recursive: true });
  initGitRepo(repo);

  // 1. Create task sheet via Cockpit helper
  const created = createTaskSheet({
    workspacePath: repo,
    title: '实现支付回调幂等校验',
    role: 'backend',
    goal: '确保重复 webhook 不重复入账',
  });
  assert.equal(created.id, 'T-001');
  assert.ok(fs.existsSync(created.file));

  // Add a blocked receipt so Needs Me inbox surfaces it!
  fs.writeFileSync(
    path.join(repo, 'tasks', 'T-001.receipt.md'),
    '状态: 受阻\n阻塞原因: 缺少沙箱签名密钥\n',
    'utf8',
  );

  // 2. Generate Handoff Snapshot (docs/STATUS.md)
  const snap = generateHandoffSnapshot({
    cwd: repo,
    note: '等待配置沙箱密钥后继续 T-001',
    budgetState: { lastPromptTokens: 165_000, steps: 38 },
  });
  assert.ok(fs.existsSync(snap.file));
  assert.match(snap.content, /等待配置沙箱密钥后继续 T-001/);

  // 3. Build Clean Relay Pack
  const relay = buildCleanRelayPack({ workspacePath: repo, taskId: 'T-001' });
  assert.match(relay.prompt, /干净接力/);
  assert.match(relay.prompt, /实现支付回调幂等校验/);
  assert.match(relay.prompt, /缺少沙箱签名密钥/);

  // 4. Nightly queue CRUD + window/quota checks
  const job = enqueueNightlyJob({
    workspacePath: repo,
    workspaceTitle: 'demo-cockpit',
    taskId: 'T-001',
    title: '实现支付回调幂等校验',
    role: 'backend',
    home,
  });
  assert.equal(loadNightlyQueue(home).length, 1);

  const cfgFile = path.join(home, 'devteam.json');
  const cfg = normalizeConfig({
    dsh: { workspaceRoots: [codeRoot] },
    policy: {
      spendMode: 'balanced',
      workflowMode: 'standard',
      nightly: { enabled: true, startHour: 23, endHour: 7, minPoolRemaining: 0.35, maxConcurrent: 1 },
    },
    pools: { p1: { label: 'Sub1' } },
    channels: { c1: { provider: 'prov', model: 'm1', vendor: 'v1', pool: 'p1' } },
    roles: { lead: { chain: ['c1'] }, backend: { chain: ['c1'] } },
  });
  saveConfig(cfg, { file: cfgFile, home });

  // Overnight wrap-around window check (23:00 -> 07:00)
  assert.equal(isWithinNightlyWindow(cfg, new Date(2026, 11, 6, 23, 30)), true);
  assert.equal(isWithinNightlyWindow(cfg, new Date(2026, 11, 6, 3, 15)), true);
  assert.equal(isWithinNightlyWindow(cfg, new Date(2026, 11, 6, 14, 0)), false);
  assert.equal(hasIdleSubscriptionQuota(cfg, { checkedAt: '', pools: { p1: { windows: [{ name: '5h', remaining: 0.6 }] } } }), true);
  assert.equal(hasIdleSubscriptionQuota(cfg, { checkedAt: '', pools: { p1: { windows: [{ name: '5h', remaining: 0.2 }] } } }), false);

  // 5. Scan Cockpit Board
  const board = scanBoard(cfg, { home });
  assert.equal(board.projectPulses.length, 1);
  assert.equal(board.projectPulses[0].title, 'demo-cockpit');
  assert.ok(board.projectPulses[0].statusDoc.nextActions.some((a) => a.includes('等待配置沙箱密钥')));
  assert.equal(board.totalTasks, 1);
  const blockedCol = board.columns.find((c) => c.key === 'blocked');
  assert.equal(blockedCol.tasks.length, 1);
  assert.equal(blockedCol.tasks[0].id, 'T-001');
  assert.equal(blockedCol.tasks[0].nightly.status, 'queued');
  assert.ok(board.needsMe.some((n) => n.kind === 'blocked' && n.taskId === 'T-001'));

  // 6. Test new HTTP API routes (policy save, nightly remove, handoff, task create)
  const poller = { refresh: async () => ({ checkedAt: '', pools: {} }) };
  const handler = createApiHandler({
    ctx: {},
    getConfig: () => normalizeConfig(JSON.parse(fs.readFileSync(cfgFile, 'utf8'))),
    poller,
    home,
    configFile: cfgFile,
  });

  const resPolicy = makeRes();
  await handler(makeReq('POST', '/devteam/policy/save', {
    spendMode: 'saver',
    workflowMode: 'fast',
    cashBudget: { dailyLimit: 10, monthlyLimit: 80 },
  }), resPolicy);
  assert.equal(resPolicy.statusCode, 200);
  const savedCfg = JSON.parse(fs.readFileSync(cfgFile, 'utf8'));
  assert.equal(savedCfg.policy.spendMode, 'saver');
  assert.equal(savedCfg.policy.workflowMode, 'fast');
  assert.equal(savedCfg.policy.cashBudget.dailyLimit, 10);

  const resCreate = makeRes();
  await handler(makeReq('POST', '/devteam/board/create', {
    workspacePath: repo,
    title: '补充监控告警',
    role: 'backend',
  }), resCreate);
  assert.equal(resCreate.statusCode, 200);
  assert.equal(resCreate.json().task.id, 'T-002');

  const resRemove = makeRes();
  await handler(makeReq('POST', '/devteam/nightly/remove', { id: job.id }), resRemove);
  assert.equal(resRemove.statusCode, 200);
  assert.equal(removeNightlyJob('nonexistent', { home }), false);
  assert.equal(loadNightlyQueue(home).length, 0);

  fs.rmSync(home, { recursive: true, force: true });
  fs.rmSync(codeRoot, { recursive: true, force: true });
});

test('NDJSON live-runs tracker streams tool calls, updates live-runs.json, and finishes cleanly', () => {
  const home = tmpDir('devteam-liverun-');
  const lines = [];
  const tracker = createNdjsonEventTracker({
    id: 'run-demo',
    source: 'antigravity',
    pid: process.pid,
    workspacePath: '/tmp/demo-app',
    workspaceTitle: 'demo-app',
    taskId: 'T-008',
    role: 'backend',
    home,
    onProgress: (l) => lines.push(l),
  });

  assert.equal(formatToolAction('read', { file_path: 'src/app.ts' }), 'read src/app.ts');
  assert.equal(formatToolAction('bash', { command: 'npm test' }), 'bash: npm test');

  tracker.feed('{"type":"session","sessionId":"sess-1"}\n');
  tracker.feed('{"type":"status","phase":"step_start","turn":1,"step":1}\n');
  tracker.feed('{"type":"tool_call","tool":"read","input":{"file_path":"package.json"}}\n');
  tracker.feed('{"type":"status","phase":"step_end","turn":1,"step":1,"usage":{"inputTokens":6000,"cacheReadTokens":12000,"outputTokens":100,"totalTokens":18100}}\n');
  tracker.feed('{"type":"final","text":"2.5.5"}\n');

  const mid = loadLiveRuns(home);
  assert.equal(mid.length, 1);
  assert.equal(mid[0].status, 'running');
  assert.equal(mid[0].step, 1);
  assert.equal(mid[0].promptTokens, 18000);
  assert.match(mid[0].currentAction, /read package\.json/);
  assert.ok(lines.some((l) => l.includes('read package.json')));

  const done = tracker.finish(0);
  assert.equal(done.finalText, '2.5.5');
  assert.equal(done.run.status, 'done');

  fs.rmSync(home, { recursive: true, force: true });
});

test('skill-installer installs, runs wrapper, and uninstalls orchestrator Skill for Antigravity / Claude Code / Codex', () => {
  const userHome = tmpDir('devteam-skill-home-');
  const cliPath = path.resolve(process.cwd(), 'dist', 'bin', 'devteam.mjs');

  // Simulate Antigravity installed locally
  fs.mkdirSync(path.join(userHome, '.gemini'), { recursive: true });

  const before = getSkillStatuses({ userHome });
  assert.equal(before.skillVersion, SKILL_VERSION);
  assert.equal(before.targets.length, 3);
  assert.equal(before.targets.find((s) => s.id === 'antigravity').detected, true);
  assert.equal(before.targets.find((s) => s.id === 'antigravity').installed, false);
  assert.equal(before.targets.find((s) => s.id === 'claude-code').detected, false);
  assert.equal(before.targets.find((s) => s.id === 'codex').detected, false);

  for (const id of ['antigravity', 'claude-code', 'codex']) {
    const res = installSkill(id, { userHome, cliPath });
    assert.equal(res.ok, true);
    assert.equal(res.version, SKILL_VERSION);
    assert.ok(fs.existsSync(path.join(res.skillDir, 'SKILL.md')));
    assert.ok(fs.existsSync(path.join(res.skillDir, 'scripts', 'dispatch-dsh.mjs')));
    assert.ok(fs.existsSync(path.join(res.skillDir, 'references', 'task-template.md')));
  }

  // Execute the generated cross-platform wrapper with --help
  const agyScript = path.join(userHome, '.gemini', 'config', 'skills', 'dsh-devteam', 'scripts', 'dispatch-dsh.mjs');
  const helpOut = execFileSync(process.execPath, [agyScript, '--help'], { encoding: 'utf8' });
  assert.match(helpOut, /dsh-devteam/);
  assert.match(helpOut, /install-skill/);
  assert.match(helpOut, /dispatch/);

  // Uninstall codex cleanly without affecting antigravity or claude-code
  const removed = uninstallSkill('codex', { userHome });
  assert.equal(removed.ok, true);
  assert.equal(removed.removed, true);

  const after = getSkillStatuses({ userHome });
  assert.equal(after.targets.find((s) => s.id === 'antigravity').installed, true);
  assert.equal(after.targets.find((s) => s.id === 'antigravity').version, SKILL_VERSION);
  assert.equal(after.targets.find((s) => s.id === 'claude-code').installed, true);
  assert.equal(after.targets.find((s) => s.id === 'codex').installed, false);

  fs.rmSync(userHome, { recursive: true, force: true });
});

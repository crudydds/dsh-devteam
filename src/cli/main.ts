import fs from 'node:fs';
import path from 'node:path';
import { execFileSync, spawn } from 'node:child_process';
import { defaultConfigPath, dshHome, KIT_ROOT, loadConfig, saveConfig, validateConfig } from '../shared/config';
import { crossPlatformEnv, resolveDshSpawn } from '../shared/platform';
import { activePark, bindingWindow } from '../shared/state';
import { loadAdapters, probeAllPools, userProvidersDir } from '../host/providers/registry';
import { buildDefaultConfigFromDsh, mergeDshIntoConfig } from '../host/providers/discover';
import { maskSecret, resolveSecret } from '../host/providers/env';
import { buildUsageAnalytics } from '../host/analytics/forecast';
import { handleTeamCommand } from '../host/runtime/commands';
import { buildCleanRelayPack, createTaskSheet, generateHandoffSnapshot, mergeTaskBranch } from '../host/runtime/handoff';
import { createNdjsonEventTracker, killLiveRun, loadLiveRuns } from '../host/runtime/live-runs';
import { enqueueNightlyJob } from '../host/runtime/nightly';
import { getSkillStatuses, installSkill, uninstallSkill, type SkillTargetId } from '../host/runtime/skill-installer';
import { runSetup } from './setup';

const args = process.argv.slice(2);
const cmd = (args[0] || 'help').toLowerCase();
const hasFlag = (f: string) => args.includes(f);
const flagVal = (f: string, fallback = '') => {
  for (let i = 1; i < args.length; i++) {
    if (args[i] === f && args[i + 1] && !args[i + 1].startsWith('--')) return args[i + 1];
    if (args[i].startsWith(`${f}=`)) return args[i].slice(f.length + 1);
  }
  return fallback;
};

const fmtK = (n: number) =>
  n >= 1e9 ? `${(n / 1e9).toFixed(2)}B` : n >= 1e6 ? `${(n / 1e6).toFixed(2)}M` : n >= 1e3 ? `${(n / 1e3).toFixed(1)}K` : String(Math.round(n || 0));

const HELP = `dsh-devteam CLI (macOS & Windows · Zero-Dependency Node ESM)

Core & Setup:
  dsh-devteam discover [--profile desktop] [--force]
                                    自动扫描 DSH 已配置的供应商与模型，生成/同步默认配置
  dsh-devteam check                 校验配置与角色工具唯一性
  dsh-devteam quota [--json]        并发探测所有订阅池额度与余额
  dsh-devteam usage [--range 7d] [--json]
                                    分析全量会话 Token 消耗、成本与异常诊断
  dsh-devteam setup [--profile desktop] [--dry-run] [--no-probe]
                                    安全生成/更新 DSH Profile 委派路由
  dsh-devteam sync-routes           同时更新 headless 与 desktop 委派路由
  dsh-devteam doctor                全面自检环境、凭据、探针与自定义适配器
  dsh-devteam init                  在当前目录初始化项目模板
  dsh-devteam scaffold-provider <id> 在 ~/.dsh/devteam/providers/<id>.ts 生成供应商模板

Orchestration (used by Antigravity / Claude Code / Codex skills):
  dsh-devteam create-task --cwd <dir> --title <t> [--role backend] [--allow a,b] [--verify cmd] [--goal g]
  dsh-devteam dispatch --cwd <dir> [--task T-NNN] [--role backend] [--worktree] [--readonly] [--prompt p] [--dry-run]
  dsh-devteam runs                  查看所有运行中与近期 DSH Subagent 实时轨迹
  dsh-devteam kill --id <runId>     停止失控的 DSH Subagent
  dsh-devteam relay --cwd <dir> --task T-NNN
  dsh-devteam merge --cwd <dir> --task T-NNN
  dsh-devteam handoff --cwd <dir> [--note "..."]
  dsh-devteam enqueue-nightly --cwd <dir> --task T-NNN [--role backend]
  dsh-devteam install-skill [antigravity|claude-code|codex|all]
  dsh-devteam uninstall-skill <antigravity|claude-code|codex>
`;

function gitCmd(cwd: string, gArgs: string[], { allowFail = false } = {}): string {
  try {
    return execFileSync('git', gArgs, {
      cwd,
      encoding: 'utf8',
      windowsHide: true,
      env: crossPlatformEnv(),
      stdio: ['ignore', 'pipe', 'pipe'],
    }).trim();
  } catch (err: any) {
    if (allowFail) return '';
    throw new Error(`git ${gArgs.join(' ')} failed: ${err.stderr || err.message}`);
  }
}

function ensureWorktree(repoRoot: string, taskId: string) {
  const branch = `task/${taskId}`;
  const wtDir = path.join(repoRoot, '.agents', 'worktrees', taskId);
  if (fs.existsSync(wtDir)) return { wtDir, branch, created: false };
  fs.mkdirSync(path.dirname(wtDir), { recursive: true });
  const branchExists = Boolean(gitCmd(repoRoot, ['rev-parse', '--verify', '-q', `refs/heads/${branch}`], { allowFail: true }));
  if (branchExists) gitCmd(repoRoot, ['worktree', 'add', wtDir, branch]);
  else gitCmd(repoRoot, ['worktree', 'add', '-b', branch, wtDir]);

  const srcTask = path.join(repoRoot, 'tasks', `${taskId}.md`);
  const dstTask = path.join(wtDir, 'tasks', `${taskId}.md`);
  if (fs.existsSync(srcTask) && !fs.existsSync(dstTask)) {
    fs.mkdirSync(path.dirname(dstTask), { recursive: true });
    fs.copyFileSync(srcTask, dstTask);
  }
  return { wtDir, branch, created: true };
}

async function runDispatch(): Promise<number> {
  const cwd = path.resolve(flagVal('--cwd', process.cwd()));
  if (!fs.existsSync(cwd)) throw new Error(`工作目录不存在：${cwd}`);

  const role = flagVal('--role', 'backend');
  const taskId = flagVal('--task', '').trim() || null;
  const readonly = hasFlag('--readonly') || ['review', 'scout', 'verifier', 'architect'].includes(role);
  const useWorktree = hasFlag('--worktree') && Boolean(taskId) && !readonly;
  const dryRun = hasFlag('--dry-run');
  const timeoutSec = Number(flagVal('--timeout', '900')) || 900;

  let runCwd = cwd;
  let branch: string | null = null;
  let repoRoot = cwd;
  const gitTop = gitCmd(cwd, ['rev-parse', '--show-toplevel'], { allowFail: true });
  if (gitTop) repoRoot = path.resolve(gitTop);

  if (useWorktree && taskId) {
    if (!gitTop) throw new Error(`--worktree 需要 git 仓库：${cwd}`);
    if (dryRun) {
      runCwd = path.join(repoRoot, '.agents', 'worktrees', taskId);
      branch = `task/${taskId}`;
    } else {
      const wt = ensureWorktree(repoRoot, taskId);
      runCwd = wt.wtDir;
      branch = wt.branch;
    }
  }

  let prompt = flagVal('--prompt', '');
  if (!prompt && taskId) {
    prompt = buildCleanRelayPack({ workspacePath: repoRoot, taskId }).prompt;
  }
  if (!prompt) throw new Error('必须提供 --task T-NNN 或 --prompt "<任务指令>"');
  const extra = flagVal('--extra', '');
  if (extra) prompt += `\n\n## 补充要求\n${extra}`;

  const permissionMode = readonly ? 'read-only' : flagVal('--permission-mode', 'workspace-write');
  const dshArgs = [
    '--profile', flagVal('--profile', 'headless'),
    '--permission-mode', permissionMode,
    '--approval-policy', 'never',
    '--json',
  ];
  if (!readonly && gitTop && useWorktree) {
    dshArgs.push('--add-dir', path.join(repoRoot, '.git'));
  }
  dshArgs.push('-');

  if (dryRun) {
    console.log(JSON.stringify({
      dryRun: true,
      role,
      taskId,
      readonly,
      repoRoot,
      runCwd,
      branch,
      command: `dsh ${dshArgs.join(' ')}`,
      promptChars: prompt.length,
      promptPreview: prompt.slice(0, 600),
    }, null, 2));
    return 0;
  }

  const dsh = resolveDshSpawn();
  const child = spawn(dsh.command, dshArgs, {
    cwd: runCwd,
    shell: dsh.shell,
    windowsHide: true,
    stdio: ['pipe', 'pipe', 'pipe'],
    env: crossPlatformEnv({
      TEAM_MODE: 'on',
      TEAM_ROLE: role,
      ...(taskId ? { TEAM_TASK: taskId } : {}),
    }),
  });

  const tracker = createNdjsonEventTracker({
    source: 'antigravity',
    pid: child.pid || 0,
    workspacePath: repoRoot,
    workspaceTitle: path.basename(repoRoot),
    taskId,
    role,
    onProgress: (line) => console.error(line),
  });
  console.error(`[dsh-devteam] Run ${tracker.id} started (pid=${child.pid || '?'}, role=${role}${taskId ? `, task=${taskId}` : ''}) — live in DSH Cockpit!`);

  let stderrTail = '';
  const rawJson = hasFlag('--json');
  child.stdout?.on('data', (chunk: Buffer | string) => {
    if (rawJson) process.stdout.write(chunk);
    tracker.feed(chunk);
  });
  child.stderr?.on('data', (chunk: Buffer | string) => {
    const s = String(chunk);
    stderrTail = (stderrTail + s).slice(-1200);
    if (/error|warn|fail/i.test(s)) process.stderr.write(s);
  });

  const timer = setTimeout(() => {
    console.error(`[dsh-devteam] Timeout after ${timeoutSec}s, terminating child...`);
    try { child.kill('SIGTERM'); } catch { /* ignore */ }
  }, timeoutSec * 1000);

  child.stdin?.write(prompt);
  child.stdin?.end();

  const exitCode = await new Promise<number>((resolve) => {
    child.on('close', (code) => resolve(typeof code === 'number' ? code : 1));
    child.on('error', (err) => {
      console.error(`[dsh-devteam] Failed to launch dsh: ${err.message}`);
      resolve(1);
    });
  });
  clearTimeout(timer);

  const done = tracker.finish(exitCode, stderrTail);
  if (!rawJson && done.finalText) console.log(done.finalText);

  if (gitTop && !readonly) {
    const stat = branch
      ? gitCmd(repoRoot, ['diff', '--stat', `main...${branch}`], { allowFail: true }) || gitCmd(runCwd, ['status', '--short'], { allowFail: true })
      : gitCmd(runCwd, ['status', '--short'], { allowFail: true });
    console.error(`\n[dsh-devteam] Finished (exit=${exitCode}). Workspace changes:\n${stat || '(clean)'}`);
  }
  return exitCode;
}

async function main(): Promise<number> {
  if (cmd === 'help' || cmd === '-h' || cmd === '--help') {
    console.log(HELP);
    return 0;
  }

  if (cmd === 'discover') {
    const profile = flagVal('--profile', 'desktop');
    const force = hasFlag('--force');
    const target = defaultConfigPath();
    if (force || !fs.existsSync(target)) {
      const { config, discovered } = buildDefaultConfigFromDsh({ profile });
      saveConfig(config, { file: target });
      console.log(`已从 DSH (${profile}) 自动发现 ${discovered.length} 个供应商、${Object.keys(config.channels).length} 个模型通道，写入默认配置：${target}`);
    } else {
      const merged = mergeDshIntoConfig(loadConfig({ file: target }), { profile });
      saveConfig(merged.config, { file: target });
      console.log(`已将 DSH (${profile}) 资源非破坏性同步至 ${target}（新增池 ${merged.addedPools.length} 个，新增通道 ${merged.addedChannels.length} 个）。`);
    }
    return 0;
  }

  if (cmd === 'check') {
    const cfg = loadConfig();
    const errs = validateConfig(cfg);
    if (errs.length) {
      console.error('配置校验失败：');
      for (const e of errs) console.error(`  - ${e}`);
      return 1;
    }
    console.log(`配置校验通过：${Object.keys(cfg.pools).length} 个额度池，${Object.keys(cfg.channels).length} 条通道，${Object.keys(cfg.roles).length} 个角色。`);
    return 0;
  }

  if (cmd === 'quota') {
    const cfg = loadConfig();
    const t0 = Date.now();
    const snap = await probeAllPools(cfg, { persist: true });
    if (hasFlag('--json')) { console.log(JSON.stringify(snap, null, 2)); return 0; }
    console.log(`额度探测完成（${Date.now() - t0} ms，时间 ${snap.checkedAt}）：`);
    for (const [pid, info] of Object.entries(snap.pools)) {
      const label = (cfg.pools[pid]?.label || pid).padEnd(16);
      const park = activePark(pid);
      const status = park ? (park.manual ? '已停用' : `等重置 ${park.untilText}`) : (info.error ? `异常: ${info.error}` : '可用');
      const wins = (info.windows || []).map((w) => `${w.label} ${Math.round(w.remaining * 100)}%`).join(' | ');
      const bal = info.balance ? `余额 ${info.balance.amount} ${info.balance.currency}` : '';
      const b = bindingWindow(info.windows);
      const tail = [wins, bal, info.note].filter(Boolean).join(' · ') || (b ? `${Math.round(b.remaining * 100)}%` : '—');
      console.log(`  ${label} [${status}]  ${tail}`);
    }
    return 0;
  }

  if (cmd === 'usage') {
    const cfg = loadConfig();
    const range = flagVal('--range', '7d');
    const metric = flagVal('--metric', 'weighted');
    const data = buildUsageAnalytics(cfg, { range, metric });
    if (hasFlag('--json')) { console.log(JSON.stringify(data, null, 2)); return 0; }
    const k = data.kpi;
    console.log(`DevTeam 用量报告（最近 ${range}）：`);
    console.log(`  会话数：${k.sessionCount} | 总步数：${k.totalSteps} | 缓存命中率：${k.cacheHitPct}%`);
    console.log(`  总消耗：${fmtK(k.totalTokens)} | 加权：${fmtK(k.weightedTokens)} | 等效费用：¥${k.equivalentCost}`);
    console.log(`  均步上下文：${fmtK(k.avgPromptPerStep)} [${k.contextHealth}] | 异常会话：${k.anomalyCount} 个`);
    return 0;
  }

  if (cmd === 'setup') {
    const profile = flagVal('--profile', 'desktop');
    const dryRun = hasFlag('--dry-run');
    const probe = !hasFlag('--no-probe');
    const res = await runSetup({ profile, dryRun, probe });
    console.log(`\n${dryRun ? '[DRY-RUN] ' : ''}Profile "${profile}" 委派路由决策：`);
    for (const d of res.decisions) {
      console.log(`  ${d.role.padEnd(15)} (${d.tool.padEnd(18)}) -> ${d.channel} (${d.provider}/${d.model})${d.effort ? ` [effort=${d.effort}]` : ''}  // ${d.reason}`);
    }
    if (!dryRun) console.log(`\n已写入受管块至：${res.patchFile}`);
    return 0;
  }

  if (cmd === 'sync-routes') {
    await runSetup({ profile: 'headless', probe: true });
    if (!hasFlag('--headless-only')) await runSetup({ profile: 'desktop', probe: true });
    console.log('已同步 headless 与 desktop 委派路由。');
    return 0;
  }

  if (cmd === 'dispatch') return runDispatch();

  if (cmd === 'runs') {
    const runs = loadLiveRuns();
    if (hasFlag('--json')) { console.log(JSON.stringify(runs, null, 2)); return 0; }
    if (!runs.length) { console.log('当前无运行中或近期 DSH Subagent。'); return 0; }
    for (const r of runs) {
      console.log(`[${r.status.toUpperCase()}] ${r.id} | ${r.workspaceTitle} ${r.taskId || ''} (${r.role}) | Step #${r.step} · ${Math.round((r.promptTokens || 0) / 1000)}K | ▸ ${r.currentAction}`);
      for (const ev of (r.recentEvents || []).slice(-5)) {
        console.log(`    ${ev.at.slice(11, 19)} #${ev.step} ${ev.text}`);
      }
    }
    return 0;
  }

  if (cmd === 'kill') {
    const id = flagVal('--id', args[1] || '');
    if (!id) { console.error('用法：dsh-devteam kill --id <runId>'); return 1; }
    const res = killLiveRun(id);
    console.log(JSON.stringify(res, null, 2));
    return res.ok ? 0 : 1;
  }

  if (cmd === 'create-task') {
    const cwd = path.resolve(flagVal('--cwd', process.cwd()));
    const title = flagVal('--title', '');
    if (!title) { console.error('需要 --title'); return 1; }
    const allowRaw = flagVal('--allow', '');
    const verifyRaw = flagVal('--verify', '');
    const res = createTaskSheet({
      workspacePath: cwd,
      taskId: flagVal('--task', '') || undefined,
      title,
      role: flagVal('--role', 'backend'),
      risk: flagVal('--risk', 'low'),
      workflowMode: flagVal('--workflow', 'standard'),
      allow: allowRaw ? allowRaw.split(',').map((s) => s.trim()).filter(Boolean) : ['src/**', 'test/**'],
      verify: verifyRaw ? verifyRaw.split(',').map((s) => s.trim()).filter(Boolean) : ['npm test'],
      goal: flagVal('--goal', title),
    });
    console.log(JSON.stringify({ ok: true, ...res }, null, 2));
    return 0;
  }

  if (cmd === 'relay') {
    const cwd = path.resolve(flagVal('--cwd', process.cwd()));
    const taskId = flagVal('--task', args[1] || '');
    if (!taskId) { console.error('需要 --task T-NNN'); return 1; }
    console.log(buildCleanRelayPack({ workspacePath: cwd, taskId }).prompt);
    return 0;
  }

  if (cmd === 'merge') {
    const cwd = path.resolve(flagVal('--cwd', process.cwd()));
    const taskId = flagVal('--task', args[1] || '');
    if (!taskId) { console.error('需要 --task T-NNN'); return 1; }
    const res = mergeTaskBranch({ workspacePath: cwd, taskId });
    console.log(JSON.stringify(res, null, 2));
    return res.ok ? 0 : 1;
  }

  if (cmd === 'handoff') {
    const cwd = path.resolve(flagVal('--cwd', process.cwd()));
    const nextRaw = flagVal('--next', '');
    const res = generateHandoffSnapshot({
      cwd,
      note: flagVal('--note', ''),
      nextSteps: nextRaw ? nextRaw.split(';').map((s) => s.trim()).filter(Boolean) : [],
    });
    console.log(JSON.stringify({ ok: true, file: res.file }, null, 2));
    return 0;
  }

  if (cmd === 'enqueue-nightly') {
    const cwd = path.resolve(flagVal('--cwd', process.cwd()));
    const taskId = flagVal('--task', '');
    if (!taskId) { console.error('需要 --task T-NNN'); return 1; }
    const job = enqueueNightlyJob({
      workspacePath: cwd,
      workspaceTitle: path.basename(cwd),
      taskId,
      title: flagVal('--title', taskId),
      role: flagVal('--role', 'backend'),
    });
    console.log(JSON.stringify({ ok: true, job }, null, 2));
    return 0;
  }

  if (cmd === 'install-skill') {
    const raw = (args[1] || 'all').toLowerCase();
    const list: SkillTargetId[] = raw === 'all'
      ? ['antigravity', 'claude-code', 'codex']
      : (['antigravity', 'claude-code', 'codex'].includes(raw) ? [raw as SkillTargetId] : []);
    if (!list.length) {
      console.error('用法：dsh-devteam install-skill [antigravity|claude-code|codex|all]');
      return 1;
    }
    for (const id of list) {
      const r = installSkill(id);
      console.log(r.message);
    }
    return 0;
  }

  if (cmd === 'uninstall-skill') {
    const raw = (args[1] || '').toLowerCase();
    if (!['antigravity', 'claude-code', 'codex'].includes(raw)) {
      console.error('用法：dsh-devteam uninstall-skill <antigravity|claude-code|codex>');
      return 1;
    }
    console.log(uninstallSkill(raw as SkillTargetId).message);
    return 0;
  }

  if (cmd === 'doctor') {
    const home = dshHome();
    const cfg = loadConfig({ home });
    const adapters = await loadAdapters({ home });
    const skills = getSkillStatuses();
    console.log('dsh-devteam Doctor：');
    console.log(`  Node.js:       ${process.version}`);
    console.log(`  Package Root:  ${KIT_ROOT}`);
    console.log(`  DSH_HOME:      ${home}`);
    console.log(`  Adapters:      ${[...adapters.keys()].join(', ')}`);
    const errs = validateConfig(cfg);
    console.log(`  Config Check:  ${errs.length ? `FAIL (${errs.length} errors)` : 'OK'}`);
    console.log('\n已安装指挥 Skill：');
    for (const s of skills.targets) {
      console.log(`  ${s.name.padEnd(15)} ${s.installed ? `已安装 (v${s.version})` : '未安装'}  ${s.skillDir}`);
    }
    console.log('\n凭据检查（env / .env / .credentials.yaml）：');
    for (const [pid, spec] of Object.entries(cfg.pools)) {
      const envName = spec.authEnv || (spec.adapter ? adapters.get(spec.adapter)?.defaultAuthEnv : undefined);
      if (!envName) { console.log(`  ${pid.padEnd(15)} 无需密钥`); continue; }
      const val = resolveSecret(envName, { home });
      console.log(`  ${pid.padEnd(15)} ${envName.padEnd(26)} ${val ? `OK (${maskSecret(val)})` : 'MISSING'}`);
    }
    return errs.length ? 1 : 0;
  }

  if (cmd === 'init') {
    console.log(handleTeamCommand({ rawInput: 'init', cfg: loadConfig(), cwd: process.cwd(), isTeamOn: true }));
    return 0;
  }

  if (cmd === 'scaffold-provider') {
    const id = args[1];
    if (!id || !/^[a-z0-9-]+$/.test(id)) {
      console.error('用法：dsh-devteam scaffold-provider <adapter-id>');
      return 1;
    }
    const dir = userProvidersDir();
    fs.mkdirSync(dir, { recursive: true });
    const dst = path.join(dir, `${id}.ts`);
    if (fs.existsSync(dst)) { console.error(`已存在：${dst}`); return 1; }
    fs.writeFileSync(dst, `// Custom DevTeam Provider Adapter: ${id}
// Auto-loaded natively by DSH Node 24+ from ~/.dsh/devteam/providers/${id}.ts
export default {
  id: '${id}',
  name: '${id} Subscription',
  vendor: '${id}',
  brandColor: '#ec4899',
  defaultAuthEnv: '${id.toUpperCase().replace(/-/g, '_')}_API_KEY',
  description: '自定义供应商订阅探针',
  wallPatterns: ['(?i)quota.?exceeded'],

  async probeQuota({ secret, poolConfig }: { secret: string | null; poolConfig?: { probeUrl?: string } }) {
    if (!secret) throw new Error('缺少密钥');
    const url = poolConfig?.probeUrl || 'https://api.example.com/v1/quota';
    const res = await fetch(url, { headers: { Authorization: \`Bearer \${secret}\` } });
    if (!res.ok) throw new Error(\`HTTP \${res.status}\`);
    const data: any = await res.json();
    return {
      windows: [
        { key: 'daily', label: '每日', remaining: Math.max(0, Math.min(1, 1 - (data.usedPercent || 0) / 100)), resetsAt: data.resetsAt || null },
      ],
    };
  },
};
`, 'utf8');
    console.log(`已生成 TypeScript 自定义供应商适配器模板：${dst}`);
    return 0;
  }

  console.error(`未知命令：${cmd}\n`);
  console.log(HELP);
  return 1;
}

main()
  .then((code) => process.exit(code))
  .catch((err) => {
    console.error(`[dsh-devteam] Error: ${err?.message || err}`);
    process.exit(1);
  });

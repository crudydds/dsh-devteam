import fs from 'node:fs';
import path from 'node:path';
import { execFile } from 'node:child_process';
import { crossPlatformEnv } from '../../shared/platform';
import { checkoutRoot, loadProjectConfig, mainRepoRoot, matches, parseTask, taskOf } from '../../shared/repo';
import type { DevTeamConfig } from '../../types/model';

const PWSH7_CANDIDATES = [
  process.env.ProgramFiles && path.join(process.env.ProgramFiles, 'PowerShell', '7', 'pwsh.exe'),
  process.env.LOCALAPPDATA && path.join(process.env.LOCALAPPDATA, 'Programs', 'PowerShell', '7', 'pwsh.exe'),
].filter((p): p is string => Boolean(p));

export function shellRunner(): { file: string; args: (cmd: string) => string[] } {
  if (process.platform !== 'win32') {
    const defaultPosix = process.platform === 'darwin' && fs.existsSync('/bin/zsh') ? '/bin/zsh' : 'bash';
    return { file: process.env.TEAM_SHELL || defaultPosix, args: (cmd) => ['-lc', cmd] };
  }
  const script = (cmd: string) => [
    '[Console]::OutputEncoding=[Text.Encoding]::UTF8',
    cmd,
    'if (-not $? -or $null -eq $LASTEXITCODE) { exit 1 }',
    'exit $LASTEXITCODE',
  ].join('\n');
  const file = process.env.TEAM_SHELL || PWSH7_CANDIDATES.find((p) => fs.existsSync(p)) || 'powershell.exe';
  return { file, args: (cmd) => ['-NoProfile', '-NonInteractive', '-Command', script(cmd)] };
}

export interface GateCommandResult {
  cmd: string;
  code: number;
  out: string;
}

export interface GateResult {
  root: string;
  task: string;
  ok: boolean;
  skipped?: string;
  problems: string[];
  results: GateCommandResult[];
}

function runCmd(cmd: string, cwd: string, timeoutMs: number, signal?: AbortSignal): Promise<GateCommandResult> {
  const sh = shellRunner();
  return new Promise((resolve) => {
    execFile(sh.file, sh.args(cmd), {
      cwd, timeout: timeoutMs, maxBuffer: 8 << 20, windowsHide: true, signal, env: crossPlatformEnv(),
    }, (err: any, stdout, stderr) => {
      const code = err ? (typeof err.code === 'number' ? err.code : 1) : 0;
      const hint = err?.code === 'ENOENT' ? `\n[devteam] 找不到 ${sh.file}，验收命令未运行。\n` : '';
      resolve({ cmd, code, out: `${stdout || ''}${stderr || ''}${hint}` });
    });
  });
}

const git = (root: string, args: string[]): Promise<string> => new Promise((resolve) => {
  execFile('git', ['-C', root, ...args], { maxBuffer: 8 << 20, windowsHide: true, env: crossPlatformEnv() }, (err, stdout) => resolve(err ? '' : String(stdout)));
});

const tail = (s: string, n = 1800) => (s.length <= n ? s : '…\n' + s.slice(-n)).trim();

export function receiptStatus(root: string, task: string): 'missing' | 'unfilled' | 'blocked' | 'done' {
  let text: string;
  try { text = fs.readFileSync(path.join(root, 'tasks', `${task}.receipt.md`), 'utf8'); } catch { return 'missing'; }
  for (const line of text.split(/\r?\n/)) {
    const s = line.trim().replace('：', ':');
    if (s.startsWith('状态:')) {
      const v = s.slice(3).trim();
      if (!v || v.includes('|')) return 'unfilled';
      return v.includes('受阻') ? 'blocked' : 'done';
    }
  }
  return 'unfilled';
}

async function changedFiles(root: string, base: string): Promise<string[]> {
  const mb = (await git(root, ['merge-base', base, 'HEAD'])).trim() || base;
  const tracked = (await git(root, ['diff', '--name-only', mb])).split(/\r?\n/);
  const untracked = (await git(root, ['ls-files', '--others', '--exclude-standard'])).split(/\r?\n/);
  return [...new Set([...tracked, ...untracked].filter(Boolean))];
}

export async function evaluateGate({
  cfg, role, cwd, signal,
}: {
  cfg: DevTeamConfig;
  role?: string;
  cwd: string;
  signal?: AbortSignal;
}): Promise<GateResult | undefined> {
  const spec = role ? cfg?.roles?.[role] : undefined;
  if (!spec || spec.readonly || role === 'lead') return undefined;
  const root = checkoutRoot(cwd);
  const task = taskOf(root);
  if (!root || !task) return undefined;

  const status = receiptStatus(root, task);
  if (status === 'blocked') return { root, task, ok: true, skipped: 'blocked', problems: [], results: [] };

  const meta = parseTask(path.join(root, 'tasks', `${task}.md`)) || {};
  const projectCfg = loadProjectConfig(mainRepoRoot(root));
  const gate = cfg?.gate;
  const cmds = meta.verify?.length
    ? meta.verify
    : (Array.isArray(projectCfg.verify) && projectCfg.verify.length ? projectCfg.verify : (gate?.defaultVerify || ['make verify-fast']));

  const problems: string[] = [];
  if (status !== 'done') problems.push(`缺少 tasks/${task}.receipt.md，或“状态:”一行未填写明确值。`);

  const results: GateCommandResult[] = [];
  for (const c of cmds) {
    const r = await runCmd(c, root, (gate?.timeoutSeconds || 900) * 1000, signal);
    results.push(r);
    if (r.code !== 0) {
      problems.push(`验收命令失败：\n$ ${c}（退出码 ${r.code}）\n${tail(r.out)}`);
      break;
    }
  }

  const files = await changedFiles(root, gate?.baseBranch || 'main');
  const own = new Set([`tasks/${task}.receipt.md`, `tasks/${task}.review.md`]);
  const bad = files.filter((f) => !own.has(f) && (matches(f, meta.deny) || (meta.allow?.length && !matches(f, meta.allow))));
  if (bad.length) problems.push(`以下文件超出任务单范围，请撤回：\n${bad.join('\n')}`);
  return { root, task, ok: problems.length === 0, problems, results };
}

export function recordGateInReceipt(res: GateResult, round: number, maxRounds: number): void {
  const file = path.join(res.root, 'tasks', `${res.task}.receipt.md`);
  let text = '';
  try { text = fs.readFileSync(file, 'utf8'); } catch { text = `# ${res.task} 回执\n\n状态: 部分完成\n`; }
  const mark = '\n## 验收门禁（自动生成）\n';
  const i = text.indexOf(mark);
  if (i >= 0) text = text.slice(0, i);
  const lines = [
    mark,
    res.ok ? '结果：通过' : `结果：未通过（已打回 ${round}/${maxRounds} 次）`,
    '',
    ...res.results.map((r) => `- \`${r.cmd}\`：退出码 ${r.code}`),
  ];
  if (!res.ok) lines.push('', ...res.problems.map((p) => `> ${p.split('\n')[0]}`));
  fs.writeFileSync(file, text.trimEnd() + '\n' + lines.join('\n') + '\n', 'utf8');
}

export function formatGateFeedback(res: GateResult, round: number, maxRounds: number): string {
  return [
    `【验收门禁】自动检查未通过（第 ${round}/${maxRounds} 次）。请修正后再结束：`,
    '',
    ...res.problems,
  ].join('\n');
}

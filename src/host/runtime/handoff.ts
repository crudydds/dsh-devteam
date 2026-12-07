// Zero-loss Handoff Snapshot (docs/STATUS.md), Clean Relay Pack (post-breaker / high-context rework),
// Safe Task Creation, and One-Click Merge for the DevTeam Project Cockpit.
import fs from 'node:fs';
import path from 'node:path';
import { execFileSync } from 'node:child_process';
import { crossPlatformEnv } from '../../shared/platform';
import { mainRepoRoot, parseTaskText } from '../../shared/repo';
import { fmtLocal } from '../../shared/state';
import type { BudgetState } from '../../types/model';

function gitOut(cwd: string, args: string[], maxChars = 4000): string {
  try {
    const out = execFileSync('git', args, { cwd, encoding: 'utf8', timeout: 5000, windowsHide: true, env: crossPlatformEnv(), stdio: ['ignore', 'pipe', 'ignore'] });
    return out.trim().slice(0, maxChars);
  } catch {
    return '';
  }
}

function readSmall(file: string, maxChars = 3000): string {
  try {
    const raw = fs.readFileSync(file, 'utf8').trim();
    return raw.length > maxChars ? raw.slice(0, maxChars) + '\n…（已截断）' : raw;
  } catch {
    return '';
  }
}

/**
 * Write a crisp <=30-line `docs/STATUS.md` so the user can open a brand-new 0K session
 * with zero loss of project state (auto-injected by prompt.ts on fresh Team sessions).
 */
export function generateHandoffSnapshot({
  cwd,
  note = '',
  nextSteps = [],
  budgetState,
  now = new Date(),
}: {
  cwd: string;
  note?: string;
  nextSteps?: string[];
  budgetState?: Partial<BudgetState>;
  now?: Date;
}): { file: string; content: string; repoRoot: string } {
  const repoRoot = mainRepoRoot(cwd) || path.resolve(cwd);
  const branch = gitOut(repoRoot, ['rev-parse', '--abbrev-ref', 'HEAD']) || 'unknown';
  const commits = gitOut(repoRoot, ['log', '-n', '4', '--format=- `%h` %s (%cr)']);
  const dirtyRaw = gitOut(repoRoot, ['status', '--short']);
  const dirtyLines = dirtyRaw ? dirtyRaw.split(/\r?\n/).slice(0, 8) : [];

  // Scan open tasks quickly
  const tasksDir = path.join(repoRoot, 'tasks');
  const openTasks: string[] = [];
  try {
    for (const f of fs.readdirSync(tasksDir)) {
      if (!/^T-[A-Za-z0-9_-]+\.md$/i.test(f) || f.toUpperCase().includes('TEMPLATE')) continue;
      const id = f.replace(/\.md$/i, '');
      const meta = parseTaskText(readSmall(path.join(tasksDir, f), 2000));
      const merged = Boolean(gitOut(repoRoot, ['merge-base', '--is-ancestor', `task/${id}`, 'main']) || false);
      if (!merged) openTasks.push(`- **${id}**: ${meta.title || id} (${meta.role || 'backend'})`);
    }
  } catch { /* no tasks dir */ }

  const lines = [
    `# 项目进度快照（${path.basename(repoRoot)}）`,
    '',
    `> 更新时间：${fmtLocal(now)} ｜ 当前分支：\`${branch}\`${budgetState?.lastPromptTokens ? ` ｜ 上一会话水位：${Math.round(budgetState.lastPromptTokens / 1000)}K（${budgetState.steps || 0} 步）` : ''}`,
    '',
    '## 最近进展',
    commits || '- 暂无提交记录',
    '',
    '## 工作区未提交改动',
    dirtyLines.length ? dirtyLines.map((l) => `- \`${l.trim()}\``).join('\n') : '- 工作区干净',
  ];

  if (openTasks.length) {
    lines.push('', '## 进行中 / 待办任务', ...openTasks.slice(0, 8));
  }

  lines.push('', '## 下一步（Next Actions）');
  if (note.trim()) lines.push(`- ${note.trim()}`);
  if (nextSteps.length) lines.push(...nextSteps.map((s) => `- [ ] ${s}`));
  if (!note.trim() && !nextSteps.length) lines.push('- [ ] 在新会话中继续当前最高优先级任务');

  const content = lines.join('\n') + '\n';
  const file = path.join(repoRoot, 'docs', 'STATUS.md');
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, content, 'utf8');
  return { file, content, repoRoot };
}

/**
 * Build a compact (~3–5K) Clean Relay Prompt for spawning a fresh subagent when a prior subagent
 * hit the circuit breaker or got rejected with >=120K context — avoids burning 50M+ in dirty context!
 */
export function buildCleanRelayPack({ workspacePath, taskId }: { workspacePath: string; taskId: string }) {
  const repoRoot = mainRepoRoot(workspacePath) || path.resolve(workspacePath);
  const wt = path.join(repoRoot, '.agents', 'worktrees', taskId);
  const targetDir = fs.existsSync(wt) ? wt : repoRoot;
  const branch = `task/${taskId}`;

  const taskText = readSmall(path.join(targetDir, 'tasks', `${taskId}.md`), 2600)
    || readSmall(path.join(repoRoot, 'tasks', `${taskId}.md`), 2600);
  const receiptText = readSmall(path.join(targetDir, 'tasks', `${taskId}.receipt.md`), 1500)
    || readSmall(path.join(repoRoot, 'tasks', `${taskId}.receipt.md`), 1500);
  const reviewText = readSmall(path.join(targetDir, 'tasks', `${taskId}.review.md`), 1800)
    || readSmall(path.join(repoRoot, 'tasks', `${taskId}.review.md`), 1800);

  const ref = gitOut(repoRoot, ['rev-parse', '--verify', '-q', `refs/heads/${branch}`]) ? branch : 'HEAD';
  const diffStat = gitOut(repoRoot, ['diff', '--stat', `main...${ref}`], 1500)
    || gitOut(targetDir, ['status', '--short'], 1200);
  const meta = parseTaskText(taskText);

  const prompt = [
    `角色：${meta.role === 'frontend' ? '前端工程师' : '后端工程师'}（干净接力，勿重复已完成改动）`,
    `工作目录：\`${targetDir}\`（分支 \`${branch}\`）`,
    '',
    '## 1. 任务目标与范围',
    taskText || `读取 tasks/${taskId}.md`,
    '',
    '## 2. 当前分支已完成改动（git diff --stat main...HEAD）',
    '```',
    diffStat || '（尚无相对 main 的提交）',
    '```',
    ...(reviewText ? ['', '## 3. 评审退回问题（优先逐条修复）', reviewText] : []),
    ...(receiptText ? ['', '## 4. 上一轮回执摘要', receiptText] : []),
    '',
    '## 执行要求',
    '- 并行读取需要修改的文件，精准补齐剩余问题后跑通验收命令，更新精简回执并提交。',
  ].join('\n');

  return {
    taskId,
    workspacePath: repoRoot,
    worktreePath: targetDir,
    branch,
    diffStat,
    estimatedTokens: Math.round(prompt.length / 3),
    prompt,
  };
}

/** Create a new numbered task sheet (`tasks/T-NNN.md`) directly from Board UI or CLI. */
export function createTaskSheet({
  workspacePath,
  taskId,
  title,
  role = 'backend',
  risk = 'low',
  workflowMode = 'standard',
  allow = ['src/**', 'test/**'],
  verify = ['make verify-fast'],
  goal = '',
}: {
  workspacePath: string;
  taskId?: string;
  title: string;
  role?: string;
  risk?: string;
  workflowMode?: string;
  allow?: string[];
  verify?: string[];
  goal?: string;
}) {
  const repoRoot = mainRepoRoot(workspacePath) || path.resolve(workspacePath);
  const dir = path.join(repoRoot, 'tasks');
  fs.mkdirSync(dir, { recursive: true });

  let id = taskId?.trim();
  if (!id) {
    let maxNum = 0;
    for (const f of fs.readdirSync(dir)) {
      const m = /^T-(\d+)\.md$/i.exec(f);
      if (m) maxNum = Math.max(maxNum, Number(m[1]));
    }
    id = `T-${String(maxNum + 1).padStart(3, '0')}`;
  }
  const file = path.join(dir, `${id}.md`);
  if (fs.existsSync(file)) throw new Error(`任务单已存在：tasks/${id}.md`);

  const content = [
    '---',
    `id: ${id}`,
    `title: "${title.replace(/"/g, '\\"')}"`,
    `role: ${role}`,
    `risk: ${risk}`,
    `workflow: ${workflowMode}`,
    `allow: [${allow.map((a) => `"${a}"`).join(', ')}]`,
    'deny: []',
    `verify: [${verify.map((v) => `"${v}"`).join(', ')}]`,
    '---',
    '',
    `# ${id} ${title}`,
    '',
    '## 目标',
    goal.trim() || title,
    '',
    '## 验收标准',
    '- [ ] 核心实现完成并覆盖边界情况',
    '- [ ] 验收命令全部通过',
    '',
  ].join('\n');

  fs.writeFileSync(file, content, 'utf8');
  return { id, file, title, role };
}

/** Safely merge a ready task branch (`task/T-NNN`) into `main` from the Cockpit. */
export function mergeTaskBranch({ workspacePath, taskId }: { workspacePath: string; taskId: string }) {
  const repoRoot = mainRepoRoot(workspacePath) || path.resolve(workspacePath);
  const branch = `task/${taskId}`;
  const dirty = gitOut(repoRoot, ['status', '--porcelain']);
  if (dirty) {
    throw new Error('主仓库存在未提交改动，请先提交或暂存后再合并。');
  }
  const exists = gitOut(repoRoot, ['rev-parse', '--verify', '-q', `refs/heads/${branch}`]);
  if (!exists) {
    throw new Error(`找不到分支 ${branch}`);
  }
  execFileSync('git', ['-C', repoRoot, 'merge', '--no-ff', branch, '-m', `合并 ${taskId}`], {
    encoding: 'utf8', timeout: 15_000, windowsHide: true, env: crossPlatformEnv(),
  });
  const head = gitOut(repoRoot, ['rev-parse', '--short', 'HEAD']);
  return { ok: true, branch, commit: head, message: `已将 ${branch} 合并至当前主分支（${head}）` };
}

/** Read git diff summary & full task detail for the Board slide-over drawer. */
export function inspectTaskDetail({ workspacePath, taskId }: { workspacePath: string; taskId: string }) {
  const repoRoot = mainRepoRoot(workspacePath) || path.resolve(workspacePath);
  const wt = path.join(repoRoot, '.agents', 'worktrees', taskId);
  const dir = fs.existsSync(wt) ? wt : repoRoot;
  const branch = `task/${taskId}`;
  const hasBranch = Boolean(gitOut(repoRoot, ['rev-parse', '--verify', '-q', `refs/heads/${branch}`]));
  const diffStat = hasBranch ? gitOut(repoRoot, ['diff', '--stat', `main...${branch}`], 2500) : '';
  const commits = hasBranch ? gitOut(repoRoot, ['log', '--oneline', `main..${branch}`, '-n', '8'], 1500) : '';

  return {
    taskId,
    workspacePath: repoRoot,
    worktreePath: fs.existsSync(wt) ? wt : null,
    branch: hasBranch ? branch : null,
    taskMarkdown: readSmall(path.join(dir, 'tasks', `${taskId}.md`), 4000) || readSmall(path.join(repoRoot, 'tasks', `${taskId}.md`), 4000),
    receiptMarkdown: readSmall(path.join(dir, 'tasks', `${taskId}.receipt.md`), 2500) || readSmall(path.join(repoRoot, 'tasks', `${taskId}.receipt.md`), 2500),
    reviewMarkdown: readSmall(path.join(dir, 'tasks', `${taskId}.review.md`), 2500) || readSmall(path.join(repoRoot, 'tasks', `${taskId}.review.md`), 2500),
    diffStat,
    commits,
  };
}

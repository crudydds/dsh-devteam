import path from 'node:path';
import { checkoutRoot, inside, loadProjectConfig, mainRepoRoot, matches, parseTask, resolveTarget, taskOf } from '../../shared/repo';
import type { DevTeamConfig } from '../../types/model';

export const WRITE_TOOLS: Record<string, string | null> = {
  write: 'file_path',
  edit: 'file_path',
  str_replace_editor: 'path',
  apply_patch: null,
};

export function checkWriteFence({
  cfg, role, cwd, toolName, args,
}: {
  cfg: DevTeamConfig;
  role?: string;
  cwd: string;
  toolName: string;
  args?: Record<string, unknown>;
}): string | undefined {
  if (!(toolName in WRITE_TOOLS) || !role) return undefined;
  const spec = cfg?.roles?.[role];
  if (!spec) return undefined;

  if (spec.readonly) {
    return `写入被拦截：你是只读角色（${spec.label || role}），不能修改文件，请把结论写入最终回答。`;
  }

  const argKey = WRITE_TOOLS[toolName];
  if (!argKey) return `团队规矩不允许使用 ${toolName}，请改用 write 或 edit。`;

  const target = args?.[argKey];
  if (typeof target !== 'string' || !target) return undefined;

  const root = checkoutRoot(cwd);
  if (!root) return undefined;
  const abs = resolveTarget(cwd, target);

  if (!inside(root, abs)) {
    return `写入被拦截：${abs} 不在当前工作区 ${root} 内。请只修改当前工作区内的文件。`;
  }

  const rel = path.relative(root, abs).split(path.sep).join('/');
  const projectCfg = loadProjectConfig(mainRepoRoot(root));
  const workflowMode = projectCfg.workflowMode || cfg?.policy?.workflowMode || 'standard';

  if (role === 'lead') {
    // In `fast` mode (solo-dev prototype/quick-fix), allow lead direct edits without heavy ceremony
    if (workflowMode === 'fast') return undefined;
    const baseAllowed = cfg?.fence?.leadWritable || ['docs/**', 'tasks/**', 'AGENTS.md', 'HANDOFF.md', '.devteam.yml'];
    const extraAllowed = Array.isArray(projectCfg.leadWritable) ? projectCfg.leadWritable : [];
    const allowed = [...baseAllowed, ...extraAllowed, '.agents/worktrees/*/tasks/**'];
    if (!matches(rel, allowed)) {
      return `写入被拦截：当前处于 ${workflowMode} 模式，总管只修改 ${baseAllowed.join('、')}。小改可切到 Fast 模式，大改请委派工程师。`;
    }
    return undefined;
  }

  const task = taskOf(root);
  if (!task) {
    if (workflowMode === 'strict' || cfg?.fence?.requireTaskWorktree) {
      return '写入被拦截：Strict 模式下工程师必须在任务 worktree（目录名 T-NNN）内修改代码。';
    }
    return undefined;
  }

  if (rel === `tasks/${task}.receipt.md` || rel === `tasks/${task}.review.md`) return undefined;

  const meta = parseTask(path.join(root, 'tasks', `${task}.md`));
  if (!meta) return undefined;
  if (matches(rel, meta.deny)) {
    return `写入被拦截：${rel} 在任务单 ${task} 的禁止范围（deny）内。如需修改请在回执写明原因并将状态标为“受阻”。`;
  }
  if (meta.allow?.length && !matches(rel, meta.allow)) {
    return `写入被拦截：${rel} 不在任务单 ${task} 允许范围（allow：${meta.allow.join('、')}）内。如需扩范围请在回执标“受阻”。`;
  }
  return undefined;
}

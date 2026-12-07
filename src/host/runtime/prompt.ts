// Tiered, Workflow-Aware Role Prompt Injector + Automatic docs/STATUS.md Continuity Injection.
import fs from 'node:fs';
import path from 'node:path';
import { KIT_ROOT } from '../../shared/config';
import { loadProjectConfig, mainRepoRoot } from '../../shared/repo';
import { dynamicBudgetPrompt } from './budget';
import type { DshAgent, DshHostContext } from '../../types/dsh';
import type { BudgetState, DevTeamConfig, WorkflowMode } from '../../types/model';

const PERSONAS_DIR = path.join(KIT_ROOT, 'templates', 'personas');
const fileCache = new Map<string, { mtimeMs: number; text: string }>();

function readCached(file: string, maxChars = 4000): string {
  let st: fs.Stats;
  try { st = fs.statSync(file); } catch { fileCache.delete(file); return ''; }
  const hit = fileCache.get(file);
  if (hit && hit.mtimeMs === st.mtimeMs) return hit.text;
  try {
    const raw = fs.readFileSync(file, 'utf8').trim();
    const text = raw.length > maxChars ? raw.slice(0, maxChars) + '\n…（已截断，完整内容见文件）' : raw;
    fileCache.set(file, { mtimeMs: st.mtimeMs, text });
    return text;
  } catch {
    return '';
  }
}

const CORE_EFFICIENCY = [
  '## DevTeam 效率与质量铁律',
  '1. **合并并行调用**：同一步尽量并行发起多个独立的 `read`/`grep`/`glob`，严禁单步碎步重复读同一文件。',
  '2. **先对齐再编码**：Standard/Strict 任务开工前先输出 ≤20 行微规格（改动文件 + 接口契约 + 3 条可机测验收）确认后再动手，消灭返工。',
  '3. **证据精简**：只贴验收命令结论行与关键 diff，严禁把整屏日志拉进上下文。',
  '4. **环境隔离**：测试一律使用临时目录，严禁写入或污染真实 `$DSH_HOME`。',
].join('\n');

const WORKFLOW_HINTS: Record<WorkflowMode, string> = {
  fast: '【当前工作流：⚡ Fast 极速模式】适合原型探索与 ≤100 行小修：免任务单、免 worktree、免异厂评审；直接精准修改并跑通本地验证即可交付。',
  standard: '【当前工作流：🛠️ Standard 标准模式】写 15 行内精简任务单并先给 20 行微规格确认；自动验收门禁；仅在改动 >200 行或碰核心模块时做 1 轮异厂评审。',
  strict: '【当前工作流：🛡️ Strict 严格模式】核心架构/发布前：必须完整任务单 + 独立 worktree + 强制门禁 + 强制异厂评审 + 人工终审合并。',
};

export function composeRolePrompt({
  cfg, role, isChild, budgetState, cwd,
}: {
  cfg: DevTeamConfig;
  role?: string;
  isChild: boolean;
  budgetState?: BudgetState;
  cwd?: string;
}): string {
  if (cfg?.prompt?.enabled === false) return '';
  const spec = role ? cfg?.roles?.[role] : null;
  if (!spec) return '';

  const repoRoot = cwd ? mainRepoRoot(cwd) : null;
  const projectCfg = loadProjectConfig(repoRoot);
  const wfMode: WorkflowMode = (['fast', 'standard', 'strict'].includes(projectCfg.workflowMode)
    ? projectCfg.workflowMode
    : cfg.policy?.workflowMode) || 'standard';

  const parts = [CORE_EFFICIENCY, WORKFLOW_HINTS[wfMode]];

  if (cfg?.prompt?.tieredPersona !== false && spec.persona) {
    const pText = readCached(path.join(PERSONAS_DIR, `${spec.persona}.md`));
    if (pText) parts.push(pText);
  }
  if (typeof spec.prompt === 'string' && spec.prompt.trim()) parts.push(spec.prompt.trim());

  // Inform Lead if any subagent roles were manually disabled so it never wastes a step calling them
  if (!isChild) {
    const disabled = Object.entries(cfg.roles || {})
      .filter(([r, s]) => r !== 'lead' && s.enabled === false)
      .map(([r, s]) => `${s.label || r}${s.tool ? `(${s.tool})` : ''}`);
    if (disabled.length > 0) {
      parts.push(`【已停用角色（严禁委派）】：${disabled.join('、')}`);
    }
  }

  // For fresh Lead sessions (steps <= 3), automatically inject concise project docs/STATUS.md so
  // starting a new session after `/team handoff` never loses memory!
  if (!isChild && repoRoot && (budgetState?.steps || 0) <= 3) {
    const statusText = readCached(path.join(repoRoot, 'docs', 'STATUS.md'), 2200);
    if (statusText) {
      parts.push(`## 项目最新进度快照（docs/STATUS.md）\n${statusText}`);
    }
  }

  const budgetNote = dynamicBudgetPrompt({ cfg, role, isChild, state: budgetState });
  if (budgetNote) parts.push(budgetNote);
  return parts.join('\n\n');
}

export function registerPromptSection(
  ctx: DshHostContext,
  { getConfig, isTeamOn, getRole, isChild, getBudgetState, getCwd, log }: {
    getConfig: () => DevTeamConfig;
    isTeamOn: (agent: DshAgent) => boolean;
    getRole: (agent: DshAgent) => string | undefined;
    isChild: (agent: DshAgent) => boolean;
    getBudgetState: (agent: DshAgent) => BudgetState;
    getCwd: (agent: DshAgent) => string;
    log?: (event: string, data?: Record<string, unknown>) => void;
  },
): boolean {
  if (typeof ctx?.systemPrompt?.section !== 'function') return false;
  ctx.systemPrompt.section({
    name: 'devteam:prompt',
    order: 9500,
    interpolate: false,
    text: (context) => {
      try {
        const agent = context?.agent;
        if (!agent || !isTeamOn(agent)) return '';
        return composeRolePrompt({
          cfg: getConfig(),
          role: getRole(agent),
          isChild: isChild(agent),
          budgetState: getBudgetState(agent),
          cwd: getCwd(agent),
        });
      } catch (e: any) {
        log?.('error', { where: 'prompt', message: String(e?.message || e) });
        return '';
      }
    },
  });
  return true;
}

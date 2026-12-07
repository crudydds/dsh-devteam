// Real-time Token Budget & Step Circuit Breaker via DSH sessionProjections.
import { roleGuardrails } from '../../shared/config';
import { budgetStateSchema, budgetViewSchema } from '../../shared/schema';
import type { DshHostContext, DshProjectionHandle, DshSession, DshSessionEvent } from '../../types/dsh';
import type { BudgetState, BudgetView, DevTeamConfig } from '../../types/model';

export function initialBudgetState(): BudgetState {
  return {
    steps: 0,
    turns: 0,
    lastPromptTokens: 0,
    peakPromptTokens: 0,
    totalInput: 0,
    totalCacheRead: 0,
    totalOutput: 0,
    stepToolCount: 0,
    serialStreak: 0,
    compactions: 0,
  };
}

export function applyBudgetEvent(prev: BudgetState | undefined, event: DshSessionEvent): BudgetState {
  const s = prev || initialBudgetState();
  const t = event?.type;
  const d: Record<string, any> = event?.data || {};

  if (t === 'turn/start') {
    return { ...s, turns: Math.max(s.turns, Number(d.turn) || s.turns + 1) };
  }
  if (t === 'step/start') return { ...s, stepToolCount: 0 };
  if (t === 'tool/call') return { ...s, stepToolCount: (s.stepToolCount || 0) + 1 };
  if (t === 'step/end') {
    const streak = s.stepToolCount === 1 ? (s.serialStreak || 0) + 1 : 0;
    return { ...s, serialStreak: streak, stepToolCount: 0 };
  }
  if (t === 'compaction/summary') {
    return { ...s, compactions: (s.compactions || 0) + 1, lastPromptTokens: Math.round((s.lastPromptTokens || 0) * 0.25) };
  }
  if (t === 'assistant/message') {
    const u = d.usage || {};
    const inp = Number(u.inputTokens) || 0;
    const cr = Number(u.cacheReadTokens) || 0;
    const cw = Number(u.cacheWriteTokens) || 0;
    const out = Number(u.outputTokens) || 0;
    const prompt = inp + cr + cw;
    return {
      ...s,
      steps: (s.steps || 0) + 1,
      lastPromptTokens: prompt || s.lastPromptTokens,
      peakPromptTokens: Math.max(s.peakPromptTokens || 0, prompt),
      totalInput: (s.totalInput || 0) + inp,
      totalCacheRead: (s.totalCacheRead || 0) + cr,
      totalOutput: (s.totalOutput || 0) + out,
    };
  }
  return s;
}

export function budgetViewOf(
  state?: Partial<BudgetState>,
  { softContext = 120_000, hardContext = 180_000 }: { softContext?: number; hardContext?: number } = {},
): BudgetView {
  const s = { ...initialBudgetState(), ...(state || {}) };
  const promptTokens = s.lastPromptTokens || 0;
  const totalIn = (s.totalInput || 0) + (s.totalCacheRead || 0);
  const cacheHitPct = totalIn > 0 ? Math.round(((s.totalCacheRead || 0) / totalIn) * 100) : 0;
  let level: BudgetView['level'] = 'ok';
  let hint = '';
  if (promptTokens >= hardContext) {
    level = 'danger';
    hint = '上下文过高，建议先写进度快照再 /compact 或开新会话';
  } else if (promptTokens >= softContext) {
    level = 'warn';
    hint = '上下文偏高，建议适时 /compact 保持低成本';
  }
  return {
    promptTokens,
    peakPromptTokens: s.peakPromptTokens || 0,
    steps: s.steps || 0,
    turns: s.turns || 0,
    totalTokens: totalIn + (s.totalOutput || 0),
    cacheHitPct,
    serialStreak: s.serialStreak || 0,
    compactions: s.compactions || 0,
    level,
    hint,
  };
}

export async function registerBudgetProjection(
  ctx: DshHostContext,
  getConfig: () => DevTeamConfig,
): Promise<DshProjectionHandle<BudgetState> | undefined> {
  if (!ctx?.sessionProjections?.register) return undefined;
  return ctx.sessionProjections.register<BudgetState, BudgetView>({
    key: 'team-budget',
    stateVersion: 1,
    stateSchema: budgetStateSchema(),
    init: initialBudgetState,
    apply: (state, event) => applyBudgetEvent(state, event),
    wire: {
      viewSchema: budgetViewSchema(),
      view: (state) => {
        const leadG = roleGuardrails(getConfig(), 'lead');
        return budgetViewOf(state, {
          softContext: leadG.softContextTokens || 120_000,
          hardContext: leadG.hardContextTokens || 180_000,
        });
      },
    },
  });
}

export function readBudgetState(handle?: DshProjectionHandle<BudgetState>, session?: DshSession): BudgetState {
  if (!handle || !session) return initialBudgetState();
  try {
    return handle.stateOf(session) || initialBudgetState();
  } catch {
    return initialBudgetState();
  }
}

export function dynamicBudgetPrompt({
  cfg, role, isChild, state,
}: {
  cfg: DevTeamConfig;
  role?: string;
  isChild: boolean;
  state?: Partial<BudgetState>;
}): string {
  const g = roleGuardrails(cfg, role);
  if (g.enabled === false) return '';
  const s = { ...initialBudgetState(), ...(state || {}) };
  const prompt = s.lastPromptTokens || 0;
  const steps = s.steps || 0;
  const lines: string[] = [];

  if (!isChild) {
    if (prompt >= (g.hardContextTokens || 180_000)) {
      lines.push(`【上下文硬警报】当前上下文已达 ${Math.round(prompt / 1000)}K（阈值 ${Math.round((g.hardContextTokens || 180_000) / 1000)}K）。请勿在此会话继续直接写代码或频繁切模型（会击穿缓存）；请立刻将当前进度写入 docs/STATUS.md 或 HANDOFF.md 并提醒用户 /compact 或开新会话。`);
    } else if (prompt >= (g.softContextTokens || 120_000)) {
      lines.push(`【上下文提醒】当前上下文 ${Math.round(prompt / 1000)}K。保持输出精简，实现类工作一律委派子代理，适时提醒用户压缩上下文。`);
    }
    return lines.join('\n');
  }

  if (s.serialStreak >= (g.serialNudgeStreak || 8)) {
    lines.push(`【并行效率提醒】你已连续 ${s.serialStreak} 步每次只调用 1 个工具，会成倍放大上下文开销。请在同一轮合并多个独立的只读 read/grep 调用，减少碎步试错。`);
  }
  if (steps >= (g.hardSteps || 80) || prompt >= (g.hardContextTokens || 220_000)) {
    lines.push(`【预算熔断】当前已执行 ${steps} 步、上下文 ${Math.round(prompt / 1000)}K，已达上限。请立刻停止继续试错，把已完成进度、未解决阻塞与验收结果精简写入回执后结束本轮，由总管决定是否新开干净会话接力。`);
  } else if (steps >= (g.softSteps || 40) || prompt >= (g.softContextTokens || 140_000)) {
    lines.push(`【预算收敛提醒】当前已执行 ${steps} 步、上下文 ${Math.round(prompt / 1000)}K。请停止发散探索，尽快完成剩余修改、运行验收命令并提交精简回执。`);
  }
  return lines.join('\n');
}

export interface CircuitBreakerVerdict {
  action: 'none' | 'soft' | 'hard';
  reason?: string;
  message?: string;
}

export function evaluateCircuitBreaker({
  cfg, role, isChild, state, firedSet,
}: {
  cfg: DevTeamConfig;
  role?: string;
  isChild: boolean;
  state?: Partial<BudgetState>;
  firedSet: Set<string>;
}): CircuitBreakerVerdict {
  if (!isChild) return { action: 'none' };
  const g = roleGuardrails(cfg, role);
  if (g.enabled === false) return { action: 'none' };

  const s = { ...initialBudgetState(), ...(state || {}) };
  const steps = s.steps || 0;
  const prompt = s.lastPromptTokens || 0;
  const hardSteps = g.hardSteps || 80;
  const softSteps = g.softSteps || 40;
  const hardCtx = g.hardContextTokens || 220_000;
  const softCtx = g.softContextTokens || 140_000;

  if ((steps >= hardSteps || prompt >= hardCtx) && !firedSet.has('hard')) {
    firedSet.add('hard');
    return {
      action: 'hard',
      reason: `steps=${steps}/${hardSteps}, prompt=${Math.round(prompt / 1000)}K/${Math.round(hardCtx / 1000)}K`,
      message: `【DevTeam 预算熔断】本子代理已达到硬上限（${steps} 步，上下文 ${Math.round(prompt / 1000)}K）。请停止继续修改或重试，立刻用精简格式把当前状态（已完成/未完成/阻塞点）写入回执并结束，交由总管决策。`,
    };
  }
  if ((steps >= softSteps || prompt >= softCtx) && !firedSet.has('soft')) {
    firedSet.add('soft');
    return {
      action: 'soft',
      reason: `steps=${steps}/${softSteps}, prompt=${Math.round(prompt / 1000)}K/${Math.round(softCtx / 1000)}K`,
      message: `【DevTeam 预算提醒】已使用 ${steps} 步、上下文 ${Math.round(prompt / 1000)}K。请收拢改动、合并并行工具调用，尽快跑验收命令并收尾。`,
    };
  }
  return { action: 'none' };
}

// Zero-dependency Zod-compatible `.parse()` schemas for DSH sessionProjections.
import type { DshSchema } from '../types/dsh';
import type { BudgetState, BudgetView } from '../types/model';

const fail = (scope: string, expected: string, value: unknown): never => {
  const got = value === null ? 'null' : Array.isArray(value) ? 'array' : typeof value;
  throw new TypeError(`${scope} schema: expected ${expected}, got ${got}`);
};

const isObj = (v: unknown): v is Record<string, any> => typeof v === 'object' && v !== null && !Array.isArray(v);
const isNum = (v: unknown): v is number => typeof v === 'number' && Number.isFinite(v);

export function modeStateSchema(): DshSchema<{ on?: boolean }> {
  return {
    parse(value: unknown) {
      if (!isObj(value)) fail('team-mode state', 'object', value);
      const obj = value as Record<string, any>;
      if (obj.on !== undefined && typeof obj.on !== 'boolean') fail('team-mode state', 'boolean on', obj.on);
      return obj as { on?: boolean };
    },
  };
}

export function modeViewSchema(): DshSchema<{ on: boolean }> {
  return {
    parse(value: unknown) {
      if (!isObj(value)) fail('team-mode view', 'object', value);
      const obj = value as Record<string, any>;
      if (typeof obj.on !== 'boolean') fail('team-mode view', 'boolean on', obj.on);
      return obj as { on: boolean };
    },
  };
}

export function budgetStateSchema(): DshSchema<BudgetState> {
  return {
    parse(value: unknown) {
      if (!isObj(value)) fail('team-budget state', 'object', value);
      const obj = value as Record<string, any>;
      for (const k of ['steps', 'turns', 'lastPromptTokens', 'peakPromptTokens', 'totalInput', 'totalCacheRead', 'totalOutput', 'serialStreak', 'compactions']) {
        if (obj[k] !== undefined && !isNum(obj[k])) fail(`team-budget state.${k}`, 'number', obj[k]);
      }
      return obj as BudgetState;
    },
  };
}

export function budgetViewSchema(): DshSchema<BudgetView> {
  return {
    parse(value: unknown) {
      if (!isObj(value)) fail('team-budget view', 'object', value);
      const obj = value as Record<string, any>;
      if (!isNum(obj.promptTokens)) fail('team-budget view.promptTokens', 'number', obj.promptTokens);
      if (!isNum(obj.steps)) fail('team-budget view.steps', 'number', obj.steps);
      if (!['ok', 'warn', 'danger'].includes(obj.level)) fail('team-budget view.level', 'ok|warn|danger', obj.level);
      return obj as BudgetView;
    },
  };
}

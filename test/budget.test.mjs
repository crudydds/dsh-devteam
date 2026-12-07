import test from 'node:test';
import assert from 'node:assert/strict';
import {
  applyBudgetEvent,
  budgetViewOf,
  dynamicBudgetPrompt,
  evaluateCircuitBreaker,
  initialBudgetState,
} from '../dist/lib/host/runtime/budget.js';
import { budgetStateSchema, budgetViewSchema, modeStateSchema, modeViewSchema } from '../dist/lib/shared/schema.js';
import { normalizeConfig } from '../dist/lib/shared/config.js';

const cfg = normalizeConfig({
  roles: {
    lead: { chain: ['a'], guardrails: { softContextTokens: 120_000, hardContextTokens: 180_000 } },
    backend: { chain: ['a'], guardrails: { softSteps: 40, hardSteps: 80, softContextTokens: 140_000, hardContextTokens: 220_000, serialNudgeStreak: 8 } },
  },
});

test('budget projection folds assistant/message, tool/call serial streak, and compaction', () => {
  let s = initialBudgetState();
  s = applyBudgetEvent(s, { type: 'turn/start', data: { turn: 1 } });
  for (let i = 0; i < 9; i++) {
    s = applyBudgetEvent(s, { type: 'step/start' });
    s = applyBudgetEvent(s, { type: 'tool/call' });
    s = applyBudgetEvent(s, {
      type: 'assistant/message',
      data: { usage: { inputTokens: 2000, cacheReadTokens: 130_000, outputTokens: 500 } },
    });
    s = applyBudgetEvent(s, { type: 'step/end' });
  }
  assert.equal(s.steps, 9);
  assert.equal(s.serialStreak, 9);
  assert.equal(s.lastPromptTokens, 132_000);

  // Parallel step (2 tools) resets serialStreak
  s = applyBudgetEvent(s, { type: 'step/start' });
  s = applyBudgetEvent(s, { type: 'tool/call' });
  s = applyBudgetEvent(s, { type: 'tool/call' });
  s = applyBudgetEvent(s, { type: 'step/end' });
  assert.equal(s.serialStreak, 0);

  const view = budgetViewOf(s);
  assert.equal(view.level, 'warn');
  assert.ok(view.cacheHitPct >= 95);
  assert.doesNotThrow(() => budgetStateSchema().parse(s));
  assert.doesNotThrow(() => budgetViewSchema().parse(view));
  assert.doesNotThrow(() => modeStateSchema().parse({ on: true }));
  assert.doesNotThrow(() => modeViewSchema().parse({ on: false }));

  // Compaction drops prompt watermark
  s = applyBudgetEvent(s, { type: 'compaction/summary' });
  assert.equal(s.compactions, 1);
  assert.equal(budgetViewOf(s).level, 'ok');
});

test('subagent circuit breaker fires soft once and hard once, never looping', () => {
  const fired = new Set();
  let v = evaluateCircuitBreaker({
    cfg, role: 'backend', isChild: true,
    state: { steps: 10, lastPromptTokens: 50_000 }, firedSet: fired,
  });
  assert.equal(v.action, 'none');

  // Hit soft threshold
  v = evaluateCircuitBreaker({
    cfg, role: 'backend', isChild: true,
    state: { steps: 40, lastPromptTokens: 90_000 }, firedSet: fired,
  });
  assert.equal(v.action, 'soft');

  // Calling again at step 45 does NOT re-fire soft
  v = evaluateCircuitBreaker({
    cfg, role: 'backend', isChild: true,
    state: { steps: 45, lastPromptTokens: 100_000 }, firedSet: fired,
  });
  assert.equal(v.action, 'none');

  // Hit hard threshold
  v = evaluateCircuitBreaker({
    cfg, role: 'backend', isChild: true,
    state: { steps: 80, lastPromptTokens: 230_000 }, firedSet: fired,
  });
  assert.equal(v.action, 'hard');
  assert.match(v.message, /熔断/);

  // Hard does not re-fire endlessly
  v = evaluateCircuitBreaker({
    cfg, role: 'backend', isChild: true,
    state: { steps: 82, lastPromptTokens: 240_000 }, firedSet: fired,
  });
  assert.equal(v.action, 'none');
});

test('dynamicBudgetPrompt injects 0 tokens when healthy and concise alert when bloated', () => {
  assert.equal(dynamicBudgetPrompt({
    cfg, role: 'lead', isChild: false,
    state: { steps: 5, lastPromptTokens: 45_000, serialStreak: 0 },
  }), '');

  const leadWarn = dynamicBudgetPrompt({
    cfg, role: 'lead', isChild: false,
    state: { steps: 30, lastPromptTokens: 195_000, serialStreak: 0 },
  });
  assert.match(leadWarn, /上下文硬警报/);

  const childSerial = dynamicBudgetPrompt({
    cfg, role: 'backend', isChild: true,
    state: { steps: 12, lastPromptTokens: 60_000, serialStreak: 9 },
  });
  assert.match(childSerial, /并行效率提醒/);
});


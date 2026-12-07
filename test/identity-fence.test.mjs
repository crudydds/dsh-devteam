import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createIdentityTracker } from '../dist/lib/host/runtime/identity.js';
import { checkWriteFence } from '../dist/lib/host/runtime/fence.js';
import { normalizeConfig } from '../dist/lib/shared/config.js';

function makeTmpDir() {
  return fs.mkdtempSync(path.join(os.tmpdir(), 'devteam-v2-test-'));
}

const baseCfg = normalizeConfig({
  channels: {
    shared: { provider: 'p', model: 'm', vendor: 'v', pool: 'pool1' },
  },
  roles: {
    lead: { chain: ['shared'] },
    backend: { tool: 'backend_engineer', chain: ['shared'] },
    review: { tool: 'reviewer', readonly: true, chain: ['shared'] },
    scout: { tool: 'scout', readonly: true, chain: ['shared'] },
  },
});

test('FIFO identity queue handles parallel delegations without cross-contamination AND survives restart', () => {
  const home = makeTmpDir();
  const repoDir = path.join(home, 'demo-repo');
  fs.mkdirSync(path.join(repoDir, '.git'), { recursive: true });

  const tracker = createIdentityTracker({ getConfig: () => baseCfg, home });
  const parent = { id: 'agent-root', session: { id: 'sess-root', header: { cwd: repoDir } } };

  // Parallel tool calls in the same step: backend_engineer THEN reviewer (both share same model!)
  tracker.enqueueDelegation(parent, 'backend_engineer');
  tracker.enqueueDelegation(parent, 'reviewer');

  const child1 = {
    id: 'c1',
    session: { id: 'sess-c1', header: { parentSession: 'sess-root', cwd: repoDir } },
    options: { provider: 'p', model: 'm' },
  };
  const child2 = {
    id: 'c2',
    session: { id: 'sess-c2', header: { parentSession: 'sess-root', cwd: repoDir } },
    options: { provider: 'p', model: 'm' },
  };

  tracker.onAgentCreated(child1, { cwd: repoDir });
  tracker.onAgentCreated(child2, { cwd: repoDir });

  assert.equal(tracker.roleFor(child1, { teamOn: true }), 'backend');
  assert.equal(tracker.roleFor(child2, { teamOn: true }), 'review');

  // Simulate full DSH restart: brand-new tracker instance with empty in-memory WeakMap!
  const restarted = createIdentityTracker({ getConfig: () => baseCfg, home });
  assert.equal(restarted.roleFor(child1, { teamOn: true }), 'backend');
  assert.equal(restarted.roleFor(child2, { teamOn: true }), 'review');

  fs.rmSync(home, { recursive: true, force: true });
});

test('project-isolated write fence protects business repos, honors .devteam.yml, and allows lead worktree addenda', () => {
  const tmp = makeTmpDir();
  const repo = path.join(tmp, 'my-app');
  const wt = path.join(repo, '.agents', 'worktrees', 'T-001');
  fs.mkdirSync(path.join(repo, '.git'), { recursive: true });
  fs.mkdirSync(path.join(wt, '.git'), { recursive: true });
  fs.mkdirSync(path.join(wt, 'tasks'), { recursive: true });
  fs.writeFileSync(path.join(wt, 'tasks', 'T-001.md'), '---\nid: T-001\nallow: ["src/**"]\ndeny: ["src/secret.js"]\n---\n');

  // 1. Lead blocked from writing business code by default
  const denyLead = checkWriteFence({
    cfg: baseCfg, role: 'lead', cwd: repo, toolName: 'edit', args: { file_path: 'src/app.js' },
  });
  assert.match(denyLead, /写入被拦截/);

  // 2. Lead CAN write tasks/T-001.addendum.md inside worktree (fixes v1 bug!)
  const allowAddendum = checkWriteFence({
    cfg: baseCfg, role: 'lead', cwd: repo, toolName: 'write', args: { file_path: '.agents/worktrees/T-001/tasks/T-001.addendum.md' },
  });
  assert.equal(allowAddendum, undefined);

  // 3. Project-local .devteam.yml extends leadWritable ONLY for this repo
  fs.writeFileSync(path.join(repo, '.devteam.yml'), 'leadWritable:\n  - "config/**"\n');
  assert.equal(
    checkWriteFence({ cfg: baseCfg, role: 'lead', cwd: repo, toolName: 'write', args: { file_path: 'config/a.json' } }),
    undefined,
  );

  // 4. Readonly reviewer always blocked
  assert.match(
    checkWriteFence({ cfg: baseCfg, role: 'review', cwd: wt, toolName: 'write', args: { file_path: '_probe.py' } }),
    /只读角色/,
  );

  // 5. Engineer allowed in allow, blocked in deny or outside allow
  assert.equal(
    checkWriteFence({ cfg: baseCfg, role: 'backend', cwd: wt, toolName: 'edit', args: { file_path: 'src/ok.js' } }),
    undefined,
  );
  assert.match(
    checkWriteFence({ cfg: baseCfg, role: 'backend', cwd: wt, toolName: 'edit', args: { file_path: 'src/secret.js' } }),
    /禁止范围/,
  );
  assert.match(
    checkWriteFence({ cfg: baseCfg, role: 'backend', cwd: wt, toolName: 'edit', args: { file_path: 'README.md' } }),
    /允许范围/,
  );

  fs.rmSync(tmp, { recursive: true, force: true });
});


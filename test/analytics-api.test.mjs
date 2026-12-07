import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { Readable } from 'node:stream';
import { normalizeConfig, saveConfig } from '../dist/lib/shared/config.js';
import { buildUsageAnalytics } from '../dist/lib/host/analytics/forecast.js';
import { scanSessions } from '../dist/lib/host/analytics/scanner.js';
import { checkRequestSecurity, createApiHandler } from '../dist/lib/host/api/server.js';

function tmpHome() {
  return fs.mkdtempSync(path.join(os.tmpdir(), 'devteam-v2-api-'));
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

test('analytics scanner & forecast compute real totals, weighted cost, curves, and flag runaway anomalies', () => {
  const home = tmpHome();
  const projDir = path.join(home, 'storages', 'session_projcache', 'sessions');
  fs.mkdirSync(projDir, { recursive: true });
  const now = new Date('2026-12-06T20:00:00Z');

  // Seed one bloated runaway subagent session
  fs.writeFileSync(path.join(projDir, 'sub-runaway.json'), JSON.stringify({
    record: {
      identity: { createdAt: now.getTime() - 3600_000, cwd: 'C:\\Code\\demo-app' },
      rows: {
        workingDirectory: { val: 'C:\\Code\\demo-app\\.agents\\worktrees\\T-007' },
        subagent: { val: { identity: { label: 'Implement T-007' } } },
        modelSelection: { val: { lastUsed: { provider: 'minimax-cn', model: 'MiniMax-M3' } } },
        sessionStats: { val: { turns: 4, steps: 200, decodeTokens: 150_000 } },
        tokenUsage: {
          val: {
            totals: { uncachedInputTokens: 300_000, cacheReadTokens: 60_000_000, cacheWriteTokens: 0, outputTokens: 150_000 },
            last: { buckets: { uncachedInputTokens: 1000, cacheReadTokens: 310_000, cacheWriteTokens: 0, outputTokens: 500 } },
          },
        },
      },
    },
  }));

  const cfg = normalizeConfig({
    pools: { 'minimax-plan': { label: 'MiniMax', monthlyFee: 80, monthlyTokens: 50_000_000 } },
    channels: { 'mm-m3': { provider: 'minimax-cn', model: 'MiniMax-M3', vendor: 'minimax', pool: 'minimax-plan', weight: 1.0 } },
    roles: { backend: { chain: ['mm-m3'] } },
  });

  const sessions = scanSessions(cfg, { home });
  assert.equal(sessions.length, 1);
  assert.equal(sessions[0].project, 'demo-app');
  assert.equal(sessions[0].task, 'T-007');
  assert.ok(sessions[0].anomalies.some((a) => a.includes('上下文严重膨胀')));
  assert.ok(sessions[0].anomalies.some((a) => a.includes('子代理失控')));

  const analytics = buildUsageAnalytics(cfg, { home, range: '24h', metric: 'total', now, sessions });
  assert.equal(analytics.kpi.anomalyCount, 1);
  assert.equal(analytics.series.past.length, 24);
  assert.equal(analytics.series.future.length, 12);
  assert.ok(analytics.kpi.totalTokens > 60_000_000);

  fs.rmSync(home, { recursive: true, force: true });
});

test('HTTP API security guard blocks evil origins/hosts and serves pools/roles CRUD cleanly', async () => {
  assert.ok(checkRequestSecurity({ headers: { origin: 'https://evil.com', host: 'localhost:3000' } }, {}));
  assert.ok(checkRequestSecurity({ headers: { host: 'evil.com' } }, {}));
  assert.equal(checkRequestSecurity({ headers: { origin: 'dsh-app://app', host: 'localhost:3000' } }, {}), null);
  assert.equal(checkRequestSecurity({ headers: { origin: 'http://127.0.0.1:4123', host: '127.0.0.1:4123' } }, {}), null);

  // Simulate Cordis strict proxy that throws when accessing uninjected `connection` directly
  const strictCordisCtx = { get: () => undefined };
  Object.defineProperty(strictCordisCtx, 'connection', {
    get() { throw new Error('cannot get property "connection" without inject'); },
  });
  assert.equal(checkRequestSecurity({ headers: { origin: 'dsh-app://app', host: '127.0.0.1:4123' } }, strictCordisCtx), null);

  const home = tmpHome();
  const cfgFile = path.join(home, 'devteam.json');
  const initCfg = normalizeConfig({
    pools: { p1: { label: 'Pool 1', adapter: 'generic-http' } },
    channels: { c1: { provider: 'prov1', model: 'm1', vendor: 'v1', pool: 'p1' } },
    roles: {
      lead: { label: '总管', chain: ['c1'] },
      backend: { label: '后端', tool: 'backend_engineer', chain: ['c1'] },
    },
  });
  saveConfig(initCfg, { file: cfgFile, home });

  let current = initCfg;
  const poller = { refresh: async () => ({ checkedAt: '2026-12-06T20:00:00', pools: { p1: { windows: [], models: [] } } }) };
  const handler = createApiHandler({
    ctx: {},
    getConfig: () => { current = JSON.parse(fs.readFileSync(cfgFile, 'utf8')); return normalizeConfig(current); },
    poller,
    home,
    configFile: cfgFile,
  });

  // Save a brand new custom provider pool + channel via HTTP API
  const resSave = makeRes();
  await handler(makeReq('POST', '/devteam/pools/save', {
    poolId: 'my-relay',
    label: 'My Relay',
    adapter: 'generic-http',
    probeUrl: 'https://relay.example.com/quota',
    channel: { name: 'relay-sonnet', provider: 'relay', model: 'sonnet', vendor: 'anthropic' },
  }), resSave);
  assert.equal(resSave.statusCode, 200);

  // Update role chain, guardrails & enabled toggle via HTTP API
  const resRole = makeRes();
  await handler(makeReq('POST', '/devteam/roles/save', {
    role: 'backend',
    chain: ['relay-sonnet', 'c1'],
    guardrails: { softSteps: 30, hardSteps: 60 },
    enabled: false,
  }), resRole);
  assert.equal(resRole.statusCode, 200);
  const updated = JSON.parse(fs.readFileSync(cfgFile, 'utf8'));
  assert.deepEqual(updated.roles.backend.chain, ['relay-sonnet', 'c1']);
  assert.equal(updated.roles.backend.guardrails.hardSteps, 60);
  assert.equal(updated.roles.backend.enabled, false);

  // Disabling lead role must be rejected with 400
  const resLeadOff = makeRes();
  await handler(makeReq('POST', '/devteam/roles/save', { role: 'lead', enabled: false }), resLeadOff);
  assert.equal(resLeadOff.statusCode, 400);

  // Park & clear pool
  const resPark = makeRes();
  await handler(makeReq('POST', '/devteam/pools/park', { pool: 'my-relay', hours: 0 }), resPark);
  assert.equal(resPark.statusCode, 200);

  const resPools = makeRes();
  await handler(makeReq('GET', '/devteam/pools'), resPools);
  assert.equal(resPools.statusCode, 200);
  const myPool = resPools.json().pools.find((p) => p.pool === 'my-relay');
  assert.equal(myPool.status, 'disabled');

  fs.rmSync(home, { recursive: true, force: true });
});


import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { normalizeConfig } from '../dist/lib/shared/config.js';
import { bindingWindow, parkPool } from '../dist/lib/shared/state.js';
import { classifyFailure, parseResetTime } from '../dist/lib/shared/classify.js';
import { pickChannel } from '../dist/lib/host/runtime/router.js';
import { loadAdapters, probeOnePool, userProvidersDir } from '../dist/lib/host/providers/registry.js';
import { readDshCredentialsYaml, resolveSecret } from '../dist/lib/host/providers/env.js';
import genericHttp from '../dist/lib/host/providers/adapters/generic-http.js';
import minimax from '../dist/lib/host/providers/adapters/minimax.js';
import zhipu from '../dist/lib/host/providers/adapters/zhipu-glm.js';

function tmpHome() {
  return fs.mkdtempSync(path.join(os.tmpdir(), 'devteam-v2-router-'));
}

const mockCfg = normalizeConfig({
  pools: {
    'opencode-go': { label: 'OC', budget: { tierMin: 0, aTierChannel: 'oc-ds' } },
    'glm-plan': { label: 'GLM', budget: { tierMin: 0.35, reservedRoles: ['review', 'lead'], aTierChannel: 'glm-flash' } },
    'minimax-plan': { label: 'MM', budget: { tierMin: 0, aTierChannel: 'mm-m3' } },
    'ds-metered': { label: 'DS', metered: true },
  },
  channels: {
    'oc-ds': { provider: 'opencode-go', model: 'opencode-go/ds', vendor: 'deepseek', pool: 'opencode-go' },
    'glm-flash': { provider: 'zai', model: 'glm-5.3-flash', vendor: 'zhipu', pool: 'glm-plan' },
    'glm-53': { provider: 'zai', model: 'glm-5.3', vendor: 'zhipu', pool: 'glm-plan' },
    'mm-m3': { provider: 'mm', model: 'MiniMax-M3', vendor: 'minimax', pool: 'minimax-plan' },
    'ds-api': { provider: 'ds', model: 'deepseek-flash', vendor: 'deepseek', pool: 'ds-metered' },
  },
  roles: {
    lead: { chain: ['glm-53', 'oc-ds', 'ds-api'] },
    backend: { tool: 'backend_engineer', chain: ['oc-ds', 'glm-flash', 'ds-api'] },
    review: { tool: 'reviewer', readonly: true, chain: ['glm-53', 'oc-ds', 'ds-api'] },
  },
});

test('bindingWindow strictly takes min across nested windows (never sums 5h + weekly)', () => {
  const b = bindingWindow([
    { key: '5h', label: '5 小时', remaining: 0.85 },
    { key: 'weekly', label: '每周', remaining: 0.0 },
  ]);
  assert.equal(b.key, 'weekly');
  assert.equal(b.remaining, 0);
});

test('router skips exhausted pool, respects reserve tierMin, keeps metered last, and honors cross-vendor', () => {
  const home = tmpHome();
  const snap = {
    pools: {
      'opencode-go': { windows: [{ key: 'weekly', label: '每周', remaining: 0.0 }] },
      'glm-plan': { windows: [{ key: '5h', label: '5 小时', remaining: 0.25 }] }, // < 0.35 tierMin!
      'minimax-plan': { windows: [{ key: '5h', label: '5 小时', remaining: 0.80 }] },
      'ds-metered': { windows: [], balance: { amount: 50, currency: 'CNY', available: true } },
    },
  };

  // Backend is A-tier: oc-ds is 0%, glm-flash blocked by 35% reserve gate -> borrows healthy mm-m3 instead of metered ds-api!
  const pBackend = pickChannel(mockCfg, 'backend', { home, probeSnapshot: snap, respectStickiness: false });
  assert.equal(pBackend.channel, 'mm-m3');
  assert.equal(pBackend.metered, false);

  // Review IS in reservedRoles: can still use glm-53 even at 25% remaining!
  const pReview = pickChannel(mockCfg, 'review', { home, probeSnapshot: snap, respectStickiness: false });
  assert.equal(pReview.channel, 'glm-53');

  // If minimax is also parked, backend finally falls back to metered ds-api
  parkPool('minimax-plan', { hours: 0, home });
  const pFallback = pickChannel(mockCfg, 'backend', { home, probeSnapshot: snap, respectStickiness: false });
  assert.equal(pFallback.channel, 'ds-api');
  assert.equal(pFallback.metered, true);

  fs.rmSync(home, { recursive: true, force: true });
});

test('provider adapters (zhipu, minimax, zero-code generic-http, and user custom hot-load)', async () => {
  const mockFetch = async (url) => {
    const body = url.includes('bigmodel')
      ? { data: { limits: [{ unit: 3, percentage: 20, nextResetTime: Date.now() + 3600_000 }, { unit: 6, percentage: 60 }] } }
      : url.includes('minimax')
        ? { model_remains: [{ current_interval_remaining_percent: 70, remains_time: 1800_000, current_weekly_remaining_percent: 40, weekly_remains_time: 86400_000 }] }
        : { data: { rolling: { used_pct: 35, resets: '2026-12-07T00:00:00Z' }, balance: 42.5 } };
    return { ok: true, status: 200, text: async () => JSON.stringify(body) };
  };

  const rZhipu = await zhipu.probeQuota({ secret: 'k', fetchImpl: mockFetch });
  assert.equal(rZhipu.windows.length, 2);
  assert.equal(rZhipu.windows[0].remaining, 0.8);

  const rMm = await minimax.probeQuota({ secret: 'k', fetchImpl: mockFetch });
  assert.equal(rMm.windows[0].remaining, 0.7);
  assert.equal(rMm.windows[1].remaining, 0.4);

  const rGen = await genericHttp.probeQuota({
    secret: 'k',
    fetchImpl: mockFetch,
    poolConfig: {
      probeUrl: 'https://relay.example.com/v1/quota',
      windows: [{ key: 'roll', label: '滚动', usedPercentPath: 'data.rolling.used_pct', resetPath: 'data.rolling.resets' }],
      balancePath: 'data.balance',
      balanceCurrency: 'USD',
    },
  });
  assert.equal(rGen.windows[0].remaining, 0.65);
  assert.equal(rGen.balance.amount, 42.5);

  // Hot-load custom user adapter from $DSH_HOME/devteam/providers/
  const home = tmpHome();
  const dir = userProvidersDir(home);
  fs.mkdirSync(dir, { recursive: true });
  fs.writeFileSync(path.join(dir, 'my-relay.js'), `
    export default {
      id: 'my-relay', name: 'My Relay', vendor: 'custom',
      async probeQuota() { return { windows: [{ key: 'd', label: '每日', remaining: 0.91, resetsAt: null }] }; }
    };
  `);
  const adapters = await loadAdapters({ home });
  assert.ok(adapters.has('my-relay'));
  const customRes = await probeOnePool('p-custom', { adapter: 'my-relay' }, { adapters, home });
  assert.equal(customRes.windows[0].remaining, 0.91);

  fs.rmSync(home, { recursive: true, force: true });
});

test('classifyFailure & parseResetTime recognize GLM 1308/1310, MiniMax 2056, and relative durations', () => {
  const now = new Date('2026-12-06T12:00:00Z');
  assert.equal(classifyFailure({ status: 429, message: '429: {"code":"1308","message":"已达到 5 小时的使用上限"}' }, mockCfg.errors, zhipu.wallPatterns), 'wall');
  assert.equal(classifyFailure({ status: 429, message: '已达到 Token Plan 用量上限 (2056)' }, mockCfg.errors, minimax.wallPatterns), 'wall');
  const t = parseResetTime('OpenCode Go usage limit reached (weekly, resets in 1d 19h)', now);
  assert.ok(t);
  assert.equal(Math.round((t.getTime() - now.getTime()) / 3600_000), 43);
});

test('extended built-in adapters (OpenRouter, Moonshot Kimi, SiliconFlow, New-API, OpenAI-compat) probe cleanly', async () => {
  const home = tmpHome();
  const adapters = await loadAdapters({ home });
  for (const id of ['openrouter', 'moonshot-kimi', 'siliconflow', 'new-api', 'openai-compat']) {
    assert.ok(adapters.has(id), `missing built-in adapter: ${id}`);
  }

  const mkResp = (body, headers = {}) => ({
    ok: true,
    status: 200,
    headers: { get: (k) => headers[k.toLowerCase()] ?? null },
    text: async () => JSON.stringify(body),
    json: async () => body,
  });

  // 1. OpenRouter (standard key with spending cap + 403 on /credits)
  const orRes = await adapters.get('openrouter').probeQuota({
    secret: 'sk-or-test',
    fetchImpl: async (url) => {
      if (String(url).includes('/credits')) return { ok: false, status: 403, text: async () => 'Forbidden' };
      return mkResp({ data: { usage: 12.5, limit: 50, is_free_tier: false } });
    },
  });
  assert.equal(orRes.windows[0].remaining, 0.75);
  assert.equal(orRes.balance.amount, 37.5);
  assert.equal(orRes.balance.currency, 'USD');

  // 2. Moonshot / Kimi
  const kimiRes = await adapters.get('moonshot-kimi').probeQuota({
    secret: 'sk-kimi-test',
    fetchImpl: async () => mkResp({ code: 0, data: { available_balance: 49.59, voucher_balance: 46.59, cash_balance: 3.0 } }),
  });
  assert.equal(kimiRes.balance.amount, 49.59);
  assert.equal(kimiRes.balance.currency, 'CNY');
  assert.equal(kimiRes.balance.available, true);

  // 3. SiliconFlow
  const sfRes = await adapters.get('siliconflow').probeQuota({
    secret: 'sk-sf-test',
    fetchImpl: async () => mkResp({ code: 20000, data: { totalBalance: '88.88', balance: '0.88', chargeBalance: '88.00', status: 'normal' } }),
  });
  assert.equal(sfRes.balance.amount, 88.88);
  assert.equal(sfRes.balance.currency, 'CNY');

  // 4. One-API / New-API relay
  const relayRes = await adapters.get('new-api').probeQuota({
    secret: 'sk-relay-test',
    poolConfig: { probeUrl: 'https://relay.example.com/v1' },
    fetchImpl: async (url) => {
      if (String(url).includes('subscription')) return mkResp({ hard_limit_usd: 100 });
      return mkResp({ total_usage: 2500 }); // 2500 cents = $25
    },
  });
  assert.equal(relayRes.windows[0].remaining, 0.75);
  assert.equal(relayRes.balance.amount, 75);

  // 5. OpenAI-compat (with x-ratelimit headers)
  const oaiRes = await adapters.get('openai-compat').probeQuota({
    secret: 'sk-oai-test',
    poolConfig: { probeUrl: 'https://dashscope.aliyuncs.com/compatible-mode/v1' },
    fetchImpl: async () => mkResp(
      { data: [{ id: 'qwen-max' }, { id: 'qwen-coder-plus' }] },
      { 'x-ratelimit-remaining-requests': '45', 'x-ratelimit-limit-requests': '60' },
    ),
  });
  assert.equal(oaiRes.windows[0].remaining, 0.75);
  assert.match(oaiRes.note, /2 个模型/);

  fs.rmSync(home, { recursive: true, force: true });
});

test('resolveSecret reads DSH native .credentials.yaml refs (plain, quoted, nested) and inline profile apiKey', () => {
  const home = tmpHome();
  fs.writeFileSync(path.join(home, '.credentials.yaml'), [
    'version: 1',
    'records:',
    '  client-connection/browser-session:',
    '    kind: token',
    '  llm-deepseek-api-key/default:',
    '    kind: api-key',
    '    payload:',
    '      apiKey: sk-deepseek-record-7777',
    'refs:',
    '  ZAI_CODING_CN_API_KEY: zai-plain-secret-1234',
    '  MINIMAX_CN_API_KEY: "mm-quoted-secret-5678"',
    '  OPENCODE_CONSOLE_TOKEN:',
    '    value: oc-nested-secret-9012',
  ].join('\n'), 'utf8');

  const patchDir = path.join(home, 'profiles', 'desktop');
  fs.mkdirSync(patchDir, { recursive: true });
  fs.writeFileSync(path.join(patchDir, 'cordis.patch.yml'), [
    '- id: llm-pi-ai',
    '  name: "@deepseek-ai/dsh-llm-pi-ai"',
    '  config:',
    '    providers:',
    '      { "custom-relay": { "apiKeyEnv": "CUSTOM_RELAY_KEY", "apiKey": "lit-inline-key-99", "models": [{ "id": "m1" }] } }',
  ].join('\n'), 'utf8');

  const refs = readDshCredentialsYaml(home);
  assert.equal(refs.ZAI_CODING_CN_API_KEY, 'zai-plain-secret-1234');
  assert.equal(refs.MINIMAX_CN_API_KEY, 'mm-quoted-secret-5678');
  assert.equal(refs.OPENCODE_CONSOLE_TOKEN, 'oc-nested-secret-9012');

  assert.equal(resolveSecret('ZAI_CODING_CN_API_KEY', { home, env: {} }), 'zai-plain-secret-1234');
  assert.equal(resolveSecret('MINIMAX_CN_API_KEY', { home, env: {} }), 'mm-quoted-secret-5678');
  assert.equal(resolveSecret('OPENCODE_CONSOLE_TOKEN', { home, env: {} }), 'oc-nested-secret-9012');
  assert.equal(resolveSecret('DEEPSEEK_API_KEY', { home, env: {} }), 'sk-deepseek-record-7777');
  assert.equal(resolveSecret('CUSTOM_RELAY_KEY', { home, env: {} }), 'lit-inline-key-99');

  fs.rmSync(home, { recursive: true, force: true });
});


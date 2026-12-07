import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import vm from 'node:vm';
import { KIT_ROOT, defaultConfigPath, normalizeConfig, parseProvidersFromPatch, validateConfig } from '../dist/lib/shared/config.js';
import { crossPlatformEnv, defaultWorkspaceRoots, isInstalledInNodeModules, resolveDshSpawn } from '../dist/lib/shared/platform.js';
import { buildDefaultConfigFromDsh, ensureDefaultConfig, mergeDshIntoConfig } from '../dist/lib/host/providers/discover.js';
import { applyManagedBlock, planProfilePatch } from '../dist/lib/cli/setup.js';
import os from 'node:os';

function createMockReact() {
  return {
    Fragment: Symbol('Fragment'),
    Component: class { constructor(props) { this.props = props; } },
    createElement(type, props, ...children) {
      return { type, props: props || {}, children: children.flat() };
    },
    useState(init) { return [typeof init === 'function' ? init() : init, () => {}]; },
    useEffect() {},
    useCallback(fn) { return fn; },
    useRef(v) { return { current: v }; },
  };
}

function collectText(node) {
  if (node === null || node === undefined || typeof node === 'boolean') return '';
  if (typeof node === 'string' || typeof node === 'number') return String(node);
  if (Array.isArray(node)) return node.map(collectText).join(' ');
  return collectText(node.children);
}

test('dist/client.js loads cleanly via DSH __ModuleLoader__ and registers Console + Composer TeamBar', () => {
  const bundleCode = fs.readFileSync(path.join(KIT_ROOT, 'dist', 'client.js'), 'utf8');
  const React = createMockReact();
  let loaded = null;
  const sandbox = {
    window: {
      __ModuleLoader__: {
        load(def) { loaded = def; },
      },
    },
    URLSearchParams,
    Date,
    Math,
    Number,
    String,
    Array,
    Object,
    Map,
    Set,
    JSON,
    console,
  };
  vm.runInNewContext(bundleCode, sandbox);
  assert.equal(loaded.id, 'dsh-devteam');

  const plugin = loaded.factory((name) => {
    assert.equal(name, 'react');
    return React;
  });

  const registered = [];
  const ctx = {
    sessions: { binding: () => ({ session: { command: async () => ({ ok: true }) } }) },
    slots: {
      inject(_name, fn) { fn(); },
      register(meta, Comp) { registered.push({ meta, Comp }); },
    },
  };
  plugin.apply(ctx);

  assert.equal(registered.length, 3);
  const slotNames = registered.map((r) => r.meta.name).sort();
  assert.deepEqual(slotNames, ['conversation.input.left', 'main', 'sidebar.panellist']);

  // Render Composer TeamBar with danger context watermark + handoff button
  const teamBarComp = registered.find((r) => r.meta.name === 'conversation.input.left').Comp;
  const tree = teamBarComp({
    useProjection: (key) => (key === 'team-mode'
      ? { on: true }
      : { promptTokens: 205_000, peakPromptTokens: 210_000, steps: 42, cacheHitPct: 91, level: 'danger', hint: '过高' }),
    toggle: async () => true,
    handoff: async () => true,
    locked: false,
  });
  const text = collectText(tree);
  assert.match(text, /团队 开/);
  assert.match(text, /205K/);
  assert.match(text, /建议压缩/);
  assert.match(text, /交接快照/);

  // Render DevTeam Console top shell (v2.5 Solo-Dev Cockpit)
  const consoleComp = registered.find((r) => r.meta.name === 'main').Comp;
  const consoleTree = consoleComp({});
  const consoleText = collectText(consoleTree);
  assert.match(consoleText, /项目驾驶舱/);
  assert.match(consoleText, /用量与 ROI/);
  assert.match(consoleText, /资源池与供应商/);
  assert.match(consoleText, /角色与体检/);
  assert.match(consoleText, /指挥 Skill/);
});

test('setup planProfilePatch skips exhausted pools and applyManagedBlock updates idempotently', async () => {
  const cfg = normalizeConfig({
    pools: {
      pEmpty: { label: 'Empty', budget: { tierMin: 0, aTierChannel: 'cEmpty' } },
      pGood: { label: 'Good', budget: { tierMin: 0, aTierChannel: 'cGood' } },
    },
    channels: {
      cEmpty: { provider: 'p1', model: 'm1', vendor: 'v1', pool: 'pEmpty' },
      cGood: { provider: 'p2', model: 'm2', vendor: 'v2', pool: 'pGood' },
    },
    roles: {
      lead: { chain: ['cEmpty', 'cGood'] },
      backend: { tool: 'backend_engineer', chain: ['cEmpty', 'cGood'] },
      scout: { tool: 'scout', enabled: false, chain: ['cEmpty', 'cGood'] },
    },
  });
  const plan = await planProfilePatch(cfg, { probe: false });
  assert.equal(plan.decisions.length, 1);
  assert.equal(plan.decisions[0].tool, 'backend_engineer'); // disabled `scout` skipped!

  const first = applyManagedBlock('# existing\n- id: foo\n', plan.yamlBlock);
  const second = applyManagedBlock(first, plan.yamlBlock);
  assert.equal(first, second); // idempotent!
  assert.match(second, /DEVTEAM-V2-MANAGED-START/);
  assert.match(second, /# existing/);

  // Brand-new DSH profile with bare `[]` placeholder must produce valid YAML (no leading `[]`)
  const fromEmptyArr = applyManagedBlock('# fresh profile\n[]\n', plan.yamlBlock);
  assert.doesNotMatch(fromEmptyArr, /^\s*\[\]\s*$/m);
  assert.match(fromEmptyArr, /- insert:/);
});

test('cross-platform macOS & Windows helpers resolve node_modules config, PATH, and DSH spawn cleanly', () => {
  // Installed inside node_modules (macOS & Windows paths) -> always persist under ~/.dsh/devteam/config.json
  assert.equal(isInstalledInNodeModules('/Users/alice/.dsh/profiles/desktop/node_modules/dsh-devteam'), true);
  assert.equal(isInstalledInNodeModules('C:\\Users\\alice\\.dsh\\profiles\\desktop\\node_modules\\dsh-devteam'), true);
  assert.equal(isInstalledInNodeModules('/Users/alice/Projects/devteam-dsh'), false);

  const cfgPathMac = defaultConfigPath('/tmp/fake-dsh', '/Users/alice/.dsh/profiles/desktop/node_modules/dsh-devteam');
  assert.match(cfgPathMac.replace(/\\/g, '/'), /devteam\/config\.json$/);

  // macOS GUI PATH augmentation includes Homebrew & /usr/local/bin
  const macEnv = crossPlatformEnv({ TEAM_MODE: 'on' }, { platform: 'darwin', baseEnv: { PATH: '/usr/bin:/bin' } });
  assert.match(macEnv.PATH, /\/opt\/homebrew\/bin/);
  assert.match(macEnv.PATH, /\/usr\/local\/bin/);
  assert.equal(macEnv.TEAM_MODE, 'on');

  // Spawn command & shell behavior per OS
  const winDsh = resolveDshSpawn('win32');
  assert.equal(winDsh.command, 'dsh.cmd');
  assert.equal(winDsh.shell, true);

  const macDsh = resolveDshSpawn('darwin');
  assert.equal(macDsh.shell, false);
  assert.match(macDsh.command, /dsh$/);

  assert.ok(defaultWorkspaceRoots('darwin').includes('~/Projects'));
  assert.ok(defaultWorkspaceRoots('win32').includes('~/Documents/Code'));
});

test('auto-discovery parses multi-line JSON DSH cordis.patch.yml, generates valid default DevTeam config, and merges non-destructively', () => {
  const home = fs.mkdtempSync(path.join(os.tmpdir(), 'devteam-discover-'));
  const patchDir = path.join(home, 'profiles', 'desktop');
  fs.mkdirSync(patchDir, { recursive: true });

  // Simulate real DSH Desktop multi-line JSON `providers:` block with diverse third-party providers
  const samplePatch = [
    '- id: llm-pi-ai',
    '  name: "@deepseek-ai/dsh-llm-pi-ai"',
    '  config:',
    '    providers:',
    '      {',
    '        "zai-coding-cn": {',
    '          "apiKeyEnv": "ZAI_CODING_CN_API_KEY",',
    '          "models": [',
    '            { "id": "glm-5.4", "name": "GLM-5.4", "contextWindow": 1000000 },',
    '            { "id": "glm-5.3-flash", "name": "GLM-5.3-Flash", "contextWindow": 1000000 }',
    '          ]',
    '        },',
    '        "openrouter": {',
    '          "baseURL": "https://openrouter.ai/api/v1",',
    '          "apiKeyEnv": "OPENROUTER_API_KEY",',
    '          "models": [',
    '            { "id": "anthropic/claude-sonnet-4", "name": "Claude Sonnet 4" }',
    '          ]',
    '        }',
    '      }',
    '- id: other-plugin',
    '  name: "@deepseek-ai/other"',
  ].join('\n');

  fs.writeFileSync(path.join(patchDir, 'cordis.patch.yml'), samplePatch, 'utf8');

  // 1. Multi-line JSON parser extracts both providers cleanly
  const parsed = parseProvidersFromPatch(samplePatch);
  assert.equal(Object.keys(parsed).length, 2);
  assert.equal(parsed['zai-coding-cn'].apiKeyEnv, 'ZAI_CODING_CN_API_KEY');
  assert.equal(parsed.openrouter.models[0].id, 'anthropic/claude-sonnet-4');

  // 2. First-boot ensureDefaultConfig creates valid ~/.dsh/devteam/config.json tailored to user's DSH resources
  const targetFile = path.join(home, 'devteam', 'config.json');
  const boot = ensureDefaultConfig({ home, file: targetFile });
  assert.equal(boot.created, true);
  assert.equal(boot.discoveredProviders, 2);
  assert.ok(fs.existsSync(targetFile));
  assert.deepEqual(validateConfig(boot.config), []);
  assert.ok(boot.config.pools['glm-plan']);
  assert.equal(boot.config.pools['glm-plan'].adapter, 'zhipu-glm');
  assert.ok(boot.config.pools.openrouter);
  assert.equal(boot.config.pools.openrouter.authEnv, 'OPENROUTER_API_KEY');
  // Every role has a valid chain pointing ONLY to user's real discovered channels!
  assert.ok(boot.config.roles.lead.chain.length > 0);
  assert.ok(boot.config.roles.architect.chain[0].includes('5-4') || boot.config.roles.architect.chain[0].includes('sonnet'));
  assert.ok(boot.config.roles.backend.chain[0].includes('flash'));

  // 3. Second call does NOT overwrite existing user config
  const boot2 = ensureDefaultConfig({ home, file: targetFile });
  assert.equal(boot2.created, false);

  // 4. Non-destructive merge adds a newly configured Kimi provider without touching existing pool labels/chains
  const updatedPatch = samplePatch.replace(
    '        "openrouter": {',
    '        "moonshot-cn": { "apiKeyEnv": "MOONSHOT_API_KEY", "models": [{ "id": "kimi-k3", "name": "Kimi K3" }] },\n        "openrouter": {',
  );
  fs.writeFileSync(path.join(patchDir, 'cordis.patch.yml'), updatedPatch, 'utf8');
  boot.config.pools['glm-plan'].label = 'My Custom GLM';
  const merged = mergeDshIntoConfig(boot.config, { home });
  assert.ok(merged.addedPools.includes('moonshot-cn'));
  assert.equal(merged.addedChannels.length, 1);
  assert.equal(merged.config.pools['glm-plan'].label, 'My Custom GLM'); // preserved!

  // 5. Brand-new empty DSH install (no cordis.patch.yml at all) still generates a valid fallback config!
  const emptyHome = fs.mkdtempSync(path.join(os.tmpdir(), 'devteam-empty-'));
  const { config: fallbackCfg } = buildDefaultConfigFromDsh({ home: emptyHome });
  assert.deepEqual(validateConfig(fallbackCfg), []);
  assert.ok(fallbackCfg.pools['deepseek-api']);
  assert.ok(fallbackCfg.roles.lead.chain.length > 0);

  fs.rmSync(home, { recursive: true, force: true });
  fs.rmSync(emptyHome, { recursive: true, force: true });
});


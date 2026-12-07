// Unified DevTeam configuration loader, validator, atomic saver, and DSH profile provider reader.
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { defaultWorkspaceRoots, isInstalledInNodeModules } from './platform';
import type { ChannelCaps, DevTeamConfig, RoleGuardrails } from '../types/model';

function findPackageRoot(startDir: string): string {
  let dir = path.resolve(startDir);
  while (true) {
    if (fs.existsSync(path.join(dir, 'package.json'))) return dir;
    const parent = path.dirname(dir);
    if (parent === dir) return path.resolve(startDir, '..', '..');
    dir = parent;
  }
}

export const KIT_ROOT = findPackageRoot(path.dirname(fileURLToPath(import.meta.url)));

export const isObject = (v: unknown): v is Record<string, any> =>
  v !== null && typeof v === 'object' && !Array.isArray(v);

export function expandHome(p: string): string {
  if (typeof p !== 'string') return '';
  if (p === '~') return os.homedir();
  if (p.startsWith('~/') || p.startsWith('~\\')) return path.join(os.homedir(), p.slice(2));
  return p;
}

export function dshHome(override?: string): string {
  return path.resolve(expandHome(override || process.env.DSH_HOME || path.join(os.homedir(), '.dsh')));
}

export function devteamDir(home?: string): string {
  return path.join(dshHome(home), 'devteam');
}

export function defaultConfigPath(home?: string, pkgRoot: string = KIT_ROOT): string {
  const envFile = process.env.DEVTEAM_CONFIG;
  if (envFile) return path.resolve(expandHome(envFile));
  const inHome = path.join(devteamDir(home), 'config.json');
  // When installed inside node_modules (npm / GitHub install on macOS/Windows),
  // ALWAYS persist user config under ~/.dsh/devteam/config.json so plugin upgrades never wipe it!
  if (isInstalledInNodeModules(pkgRoot)) return inHome;
  const localRepo = path.join(pkgRoot, 'devteam.json');
  if (fs.existsSync(localRepo)) return localRepo;
  if (fs.existsSync(inHome)) return inHome;
  return inHome;
}

let cached: { file: string | null; mtimeMs: number; data: DevTeamConfig | null } = {
  file: null, mtimeMs: 0, data: null,
};

export function clearConfigCache(): void {
  cached = { file: null, mtimeMs: 0, data: null };
}

export function loadConfig({ file, home }: { file?: string; home?: string } = {}): DevTeamConfig {
  const target = file ? path.resolve(expandHome(file)) : defaultConfigPath(home);
  let resolved = target;
  if (!fs.existsSync(resolved)) {
    const example = path.join(KIT_ROOT, 'devteam.example.json');
    if (fs.existsSync(example)) resolved = example;
    else throw new Error(`DevTeam config not found: ${target}`);
  }
  const st = fs.statSync(resolved);
  if (cached.file === resolved && cached.mtimeMs === st.mtimeMs && cached.data) {
    return cached.data;
  }
  const raw = JSON.parse(fs.readFileSync(resolved, 'utf8'));
  const normalized = normalizeConfig(raw);
  cached = { file: resolved, mtimeMs: st.mtimeMs, data: normalized };
  return normalized;
}

export function saveConfig(cfg: DevTeamConfig, { file, home }: { file?: string; home?: string } = {}): string {
  const errors = validateConfig(cfg);
  if (errors.length > 0) {
    throw new Error(`Invalid DevTeam config:\n- ${errors.join('\n- ')}`);
  }
  const target = file ? path.resolve(expandHome(file)) : defaultConfigPath(home);
  fs.mkdirSync(path.dirname(target), { recursive: true });
  const tmp = `${target}.tmp-${process.pid}-${Date.now()}`;
  fs.writeFileSync(tmp, JSON.stringify(cfg, null, 2) + '\n', 'utf8');
  fs.renameSync(tmp, target);
  clearConfigCache();
  return target;
}

export function normalizeConfig(raw: unknown): DevTeamConfig {
  const cfg = isObject(raw) ? raw : {};
  const policy = isObject(cfg.policy) ? cfg.policy : {};
  const dg = isObject(policy.defaultGuardrails) ? policy.defaultGuardrails : {};
  return {
    version: Number(cfg.version) || 2,
    dsh: {
      providersFromProfile: cfg.dsh?.providersFromProfile ?? 'desktop',
      leadProfile: cfg.dsh?.leadProfile ?? 'lead',
      subagentBackend: cfg.dsh?.subagentBackend ?? 'spawn',
      workspaceRoots: Array.isArray(cfg.dsh?.workspaceRoots) ? cfg.dsh.workspaceRoots : defaultWorkspaceRoots(),
    },
    pools: isObject(cfg.pools) ? cfg.pools : {},
    channels: isObject(cfg.channels) ? cfg.channels : {},
    roles: isObject(cfg.roles) ? cfg.roles : {},
    policy: {
      probeIntervalSeconds: Number(policy.probeIntervalSeconds) || 60,
      wallDefaultCooldownHours: Number(policy.wallDefaultCooldownHours) || 5,
      preflightMinRemaining: typeof policy.preflightMinRemaining === 'number' ? policy.preflightMinRemaining : 0.1,
      stickinessMinutes: Number(policy.stickinessMinutes) || 15,
      reworkFreshContextThreshold: Number(policy.reworkFreshContextThreshold) || 120000,
      spendMode: (['saver', 'balanced', 'sprint'].includes(policy.spendMode) ? policy.spendMode : 'balanced'),
      workflowMode: (['fast', 'standard', 'strict'].includes(policy.workflowMode) ? policy.workflowMode : 'standard'),
      cashBudget: {
        dailyLimit: Number(policy.cashBudget?.dailyLimit) || 15,
        monthlyLimit: Number(policy.cashBudget?.monthlyLimit) || 150,
      },
      nightly: {
        enabled: policy.nightly?.enabled === true,
        startHour: typeof policy.nightly?.startHour === 'number' ? policy.nightly.startHour : 0,
        endHour: typeof policy.nightly?.endHour === 'number' ? policy.nightly.endHour : 8,
        minPoolRemaining: typeof policy.nightly?.minPoolRemaining === 'number' ? policy.nightly.minPoolRemaining : 0.35,
        maxConcurrent: Number(policy.nightly?.maxConcurrent) || 1,
      },
      aTierRoles: Array.isArray(policy.aTierRoles) ? policy.aTierRoles : ['backend', 'frontend', 'frontend_quick', 'verifier', 'scout'],
      defaultGuardrails: {
        enabled: dg.enabled !== false,
        softSteps: Number(dg.softSteps) || 40,
        hardSteps: Number(dg.hardSteps) || 80,
        softContextTokens: Number(dg.softContextTokens) || 140000,
        hardContextTokens: Number(dg.hardContextTokens) || 220000,
        serialNudgeStreak: Number(dg.serialNudgeStreak) || 8,
      },
    },
    fence: {
      enabled: cfg.fence?.enabled !== false,
      leadWritable: Array.isArray(cfg.fence?.leadWritable)
        ? cfg.fence.leadWritable
        : ['docs/**', 'tasks/**', 'AGENTS.md', 'HANDOFF.md', '.devteam.yml'],
      requireTaskWorktree: cfg.fence?.requireTaskWorktree === true,
    },
    gate: {
      enabled: cfg.gate?.enabled !== false,
      maxRounds: Number(cfg.gate?.maxRounds) || 2,
      baseBranch: cfg.gate?.baseBranch || 'main',
      timeoutSeconds: Number(cfg.gate?.timeoutSeconds) || 900,
      defaultVerify: Array.isArray(cfg.gate?.defaultVerify) && cfg.gate.defaultVerify.length
        ? cfg.gate.defaultVerify
        : ['make verify-fast'],
    },
    prompt: {
      enabled: cfg.prompt?.enabled !== false,
      tieredPersona: cfg.prompt?.tieredPersona !== false,
    },
    errors: {
      config: Array.isArray(cfg.errors?.config) ? cfg.errors.config : [],
      wall: Array.isArray(cfg.errors?.wall) ? cfg.errors.wall : [],
      blip: Array.isArray(cfg.errors?.blip) ? cfg.errors.blip : [],
    },
  };
}

export function validateConfig(cfg: unknown): string[] {
  const errs: string[] = [];
  if (!isObject(cfg)) return ['Root config must be a JSON object'];
  const channels = isObject(cfg.channels) ? cfg.channels : {};
  const pools = isObject(cfg.pools) ? cfg.pools : {};
  const roles = isObject(cfg.roles) ? cfg.roles : {};

  if (!Object.keys(channels).length) errs.push('At least one channel must be configured');
  if (!Object.keys(roles).length) errs.push('At least one role must be configured');

  for (const [name, ch] of Object.entries(channels)) {
    if (!isObject(ch)) { errs.push(`Channel ${name} must be an object`); continue; }
    if (!ch.provider || !ch.model) errs.push(`Channel ${name} requires provider and model`);
    if (ch.pool && !pools[ch.pool]) errs.push(`Channel ${name} references unknown pool "${ch.pool}"`);
  }

  const toolsSeen = new Map<string, string>();
  for (const [role, spec] of Object.entries(roles)) {
    if (!isObject(spec)) { errs.push(`Role ${role} must be an object`); continue; }
    const chain = Array.isArray(spec.chain) ? spec.chain : [];
    if (!chain.length) errs.push(`Role ${role} must have a non-empty chain`);
    for (const ch of chain) {
      if (!channels[ch]) errs.push(`Role ${role} references unknown channel "${ch}"`);
    }
    if (role !== 'lead' && spec.tool) {
      if (toolsSeen.has(spec.tool)) {
        errs.push(`Delegation tool "${spec.tool}" is shared by "${toolsSeen.get(spec.tool)}" and "${role}" — tool names must be unique`);
      }
      toolsSeen.set(spec.tool, role);
    }
  }
  return errs;
}

export const poolOf = (cfg: DevTeamConfig | undefined, chName: string): string =>
  cfg?.channels?.[chName]?.pool || chName;

export function channelOf(cfg: DevTeamConfig | undefined, selection?: { provider?: string; model?: string } | null): string | undefined {
  if (!selection?.provider || !selection?.model || !cfg?.channels) return undefined;
  const prov = String(selection.provider);
  const mod = String(selection.model);
  const stripped = mod.startsWith(prov + '/') ? mod.slice(prov.length + 1) : mod;
  for (const [name, ch] of Object.entries(cfg.channels)) {
    if (ch.provider !== prov) continue;
    const chMod = String(ch.model || '');
    const chStripped = chMod.startsWith(prov + '/') ? chMod.slice(prov.length + 1) : chMod;
    if (chMod === mod || chStripped === stripped) return name;
  }
  return undefined;
}

/**
 * Resolve pool ID for any (provider, model) pair, even when a newly added or legacy model
 * under the same subscription provider (e.g. minimax-cn/MiniMax-M4, opencode-go/glm-5.3-flash)
 * isn't explicitly listed in `cfg.channels`.
 */
export function poolForProvider(cfg: DevTeamConfig | undefined, provider?: string | null): string | undefined {
  if (!provider || !cfg) return undefined;
  const prov = String(provider);
  if (cfg.pools?.[prov]) return prov;
  for (const ch of Object.values(cfg.channels || {})) {
    if (ch.provider === prov && ch.pool && cfg.pools?.[ch.pool]) return ch.pool;
  }
  return undefined;
}

export function roleGuardrails(cfg: DevTeamConfig | undefined, role?: string): Required<RoleGuardrails> {
  const base: Required<RoleGuardrails> = cfg?.policy?.defaultGuardrails || {
    enabled: true, softSteps: 40, hardSteps: 80, softContextTokens: 140000, hardContextTokens: 220000, serialNudgeStreak: 8,
  };
  const own = role ? (cfg?.roles?.[role]?.guardrails || {}) : {};
  return { ...base, ...own };
}

export interface ProfileProviderModel {
  id?: string;
  name?: string;
  vendor?: string;
  contextWindow?: number;
  maxTokens?: number;
  input: string[];
  reasoningEfforts: Record<string, unknown>;
}

export interface ProfileProviderSpec {
  apiKeyEnv?: string;
  baseURL?: string;
  baseUrl?: string;
  api?: string;
  models: ProfileProviderModel[];
  [key: string]: unknown;
}

/** Extract a balanced JSON object `{ ... }` starting at `startIdx` (respecting strings & escapes). */
function extractBalancedJsonObject(text: string, startIdx: number): string | null {
  if (text[startIdx] !== '{') return null;
  let depth = 0;
  let inStr = false;
  let escaped = false;
  for (let i = startIdx; i < text.length; i++) {
    const ch = text[i];
    if (inStr) {
      if (escaped) { escaped = false; continue; }
      if (ch === '\\') { escaped = true; continue; }
      if (ch === '"') inStr = false;
      continue;
    }
    if (ch === '"') { inStr = true; continue; }
    if (ch === '{') depth++;
    else if (ch === '}') {
      depth--;
      if (depth === 0) return text.slice(startIdx, i + 1);
    }
  }
  return null;
}

/** Parse the `providers:` section under `id: llm-pi-ai` whether encoded as inline JSON, multi-line JSON, or YAML. */
export function parseProvidersFromPatch(text: string): Record<string, ProfileProviderSpec> {
  // Locate the `llm-pi-ai` entry first so we don't accidentally match another plugin's `providers:` block
  const piAiMatch = /^- id:\s*['"]?llm-pi-ai['"]?\s*$/m.exec(text);
  const scope = piAiMatch ? text.slice(piAiMatch.index) : text;
  // Cut at the next top-level `- id:` entry if present
  const nextEntry = /\r?\n- id:/m.exec(scope.slice(10));
  const block = nextEntry ? scope.slice(0, nextEntry.index + 10) : scope;

  const provMatch = /^\s*providers:\s*/m.exec(block);
  if (provMatch) {
    const afterIdx = provMatch.index + provMatch[0].length;
    const rest = block.slice(afterIdx);
    const firstNonWs = rest.search(/\S/);
    if (firstNonWs !== -1 && rest[firstNonWs] === '{') {
      const jsonStr = extractBalancedJsonObject(rest, firstNonWs);
      if (jsonStr) {
        try {
          const parsed = JSON.parse(jsonStr);
          if (isObject(parsed)) return parsed as Record<string, ProfileProviderSpec>;
        } catch { /* fall through to YAML parser */ }
      }
    }
  }
  return parseProvidersFromYaml(text);
}

/** Read `llm-pi-ai` providers from a DSH profile (`desktop` -> `web` -> `headless` fallback when unspecified). */
export function readProfileProviders(cfg: DevTeamConfig | undefined, home?: string, profileOverride?: string): Record<string, ProfileProviderSpec> {
  const candidates = profileOverride
    ? [profileOverride]
    : [...new Set([cfg?.dsh?.providersFromProfile, 'desktop', 'web', 'headless'].filter((x): x is string => Boolean(x)))];

  for (const profileName of candidates) {
    const file = path.join(dshHome(home), 'profiles', String(profileName), 'cordis.patch.yml');
    let text: string;
    try { text = fs.readFileSync(file, 'utf8'); } catch { continue; }
    const parsed = parseProvidersFromPatch(text);
    if (Object.keys(parsed).length > 0) return parsed;
  }
  return {};
}

/** Read `allowedModels` pairs (e.g. `{ provider: 'deepseek-official', model: 'deepseek-flash' }`) from a DSH profile patch. */
export function readProfileAllowedModels(home?: string, profile = 'desktop'): Array<{ provider: string; model: string }> {
  const file = path.join(dshHome(home), 'profiles', profile, 'cordis.patch.yml');
  let text: string;
  try { text = fs.readFileSync(file, 'utf8'); } catch { return []; }
  const out: Array<{ provider: string; model: string }> = [];
  const rx = /-\s*provider:\s*['"]?([^\s'"]+)['"]?\s*\r?\n\s*model:\s*['"]?([^\s'"]+)['"]?/g;
  let m: RegExpExecArray | null;
  while ((m = rx.exec(text))) {
    out.push({ provider: m[1], model: m[2] });
  }
  return out;
}

export function parseProvidersFromYaml(text: string): Record<string, ProfileProviderSpec> {
  const lines = text.split(/\r?\n/);
  const providers: Record<string, ProfileProviderSpec> = {};
  let inPiAi = false;
  let providersIndent = -1;
  let curProvider: ProfileProviderSpec | null = null;
  let curProvIndent = -1;
  let inModels = false;
  let modelsIndent = -1;
  let curModel: ProfileProviderModel | null = null;
  let curSubKey: 'input' | 'reasoningEfforts' | null = null;

  const stripQuotes = (s: string) => {
    const t = s.trim();
    return ((t.startsWith('"') && t.endsWith('"')) || (t.startsWith("'") && t.endsWith("'"))) ? t.slice(1, -1) : t;
  };

  for (const raw of lines) {
    const trimmed = raw.trim();
    if (!trimmed || trimmed.startsWith('#')) continue;
    const indent = raw.search(/\S/);

    if (indent === 0 && trimmed.startsWith('- ')) {
      inPiAi = trimmed.includes('id: llm-pi-ai') || trimmed.includes('id: "llm-pi-ai"') || trimmed.includes("id: 'llm-pi-ai'");
      providersIndent = -1;
      curProvider = null;
      inModels = false;
      curModel = null;
      curSubKey = null;
      continue;
    }
    if (!inPiAi) continue;
    if (providersIndent === -1) {
      if (trimmed === 'providers:') providersIndent = indent;
      continue;
    }
    if (indent <= providersIndent) break;

    if ((curProvIndent === -1 || indent === curProvIndent) && !trimmed.startsWith('- ') && trimmed.endsWith(':')) {
      curProvIndent = indent;
      const pName = stripQuotes(trimmed.slice(0, -1));
      curProvider = { models: [] };
      providers[pName] = curProvider;
      inModels = false;
      curModel = null;
      curSubKey = null;
      continue;
    }
    if (!curProvider) continue;

    if (indent > curProvIndent && trimmed === 'models:') {
      inModels = true;
      modelsIndent = indent;
      curModel = null;
      curSubKey = null;
      continue;
    }
    if (inModels && indent <= modelsIndent && !trimmed.startsWith('- ')) {
      inModels = false;
      curModel = null;
      curSubKey = null;
    }
    if (!inModels) {
      const m = /^([a-zA-Z0-9_-]+):\s*(.+)$/.exec(trimmed);
      if (m) curProvider[m[1]] = stripQuotes(m[2]);
      continue;
    }

    if (trimmed.startsWith('- ')) {
      if (curSubKey === 'input' && curModel) {
        curModel.input.push(stripQuotes(trimmed.slice(2)));
        continue;
      }
      curModel = { input: [], reasoningEfforts: {} };
      curProvider.models.push(curModel);
      curSubKey = null;
      const kv = /^([a-zA-Z0-9_-]+):\s*(.*)$/.exec(trimmed.slice(2).trim());
      if (kv) applyModelField(curModel, kv[1], kv[2], stripQuotes);
      continue;
    }
    if (!curModel) continue;

    if (curSubKey === 'reasoningEfforts' && indent > modelsIndent + 4) {
      const ek = /^([a-zA-Z0-9_-]+):/.exec(trimmed);
      if (ek && !['thinking', 'budgetTokens', 'maxTokens', 'type'].includes(ek[1])) {
        curModel.reasoningEfforts[ek[1]] = true;
      }
      continue;
    }

    const kv = /^([a-zA-Z0-9_-]+):\s*(.*)$/.exec(trimmed);
    if (kv) {
      const [, k, v] = kv;
      if (k === 'input' && !v) {
        curSubKey = 'input';
      } else if (k === 'reasoningEfforts') {
        curSubKey = 'reasoningEfforts';
        if (v.startsWith('{') && v.endsWith('}')) {
          try { curModel.reasoningEfforts = JSON.parse(v); curSubKey = null; } catch { /* keep parsing */ }
        }
      } else {
        curSubKey = null;
        applyModelField(curModel, k, v, stripQuotes);
      }
    }
  }
  return providers;
}

function applyModelField(model: ProfileProviderModel, key: string, rawVal: string, stripQuotes: (s: string) => string): void {
  const val = rawVal.trim();
  if (key === 'id' || key === 'name') {
    model[key] = stripQuotes(val);
  } else if (key === 'contextWindow' || key === 'maxTokens') {
    const n = Number(val);
    if (Number.isFinite(n) && n > 0) model[key] = n;
  } else if (key === 'input' && val.startsWith('[') && val.endsWith(']')) {
    model.input = val.slice(1, -1).split(',').map(stripQuotes).filter(Boolean);
  }
}

export function channelCapabilities(cfg: DevTeamConfig, home?: string): Record<string, ChannelCaps> {
  const providers = readProfileProviders(cfg, home);
  const byRoute = new Map<string, ProfileProviderModel>();
  for (const [provName, spec] of Object.entries(providers)) {
    for (const m of spec.models || []) {
      if (!m.id) continue;
      byRoute.set(`${provName}|${m.id}`, m);
      if (m.id.startsWith(provName + '/')) {
        byRoute.set(`${provName}|${m.id.slice(provName.length + 1)}`, m);
      }
    }
  }
  const out: Record<string, ChannelCaps> = {};
  for (const [name, ch] of Object.entries(cfg.channels || {})) {
    const stripped = ch.model?.startsWith(ch.provider + '/') ? ch.model.slice(ch.provider.length + 1) : ch.model;
    const m = byRoute.get(`${ch.provider}|${ch.model}`) || byRoute.get(`${ch.provider}|${stripped}`);
    if (!m) continue;
    const efforts = Object.keys(m.reasoningEfforts || {});
    out[name] = {
      ...(m.contextWindow ? { contextWindow: m.contextWindow } : {}),
      ...(m.maxTokens ? { maxTokens: m.maxTokens } : {}),
      vision: Array.isArray(m.input) && m.input.includes('image'),
      ...(efforts.length ? { efforts } : {}),
    };
  }
  return out;
}

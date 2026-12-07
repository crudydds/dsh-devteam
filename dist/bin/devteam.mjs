#!/usr/bin/env node

// src/cli/main.ts
import fs16 from "node:fs";
import path16 from "node:path";
import { execFileSync as execFileSync3, spawn } from "node:child_process";

// src/shared/config.ts
import fs2 from "node:fs";
import os2 from "node:os";
import path2 from "node:path";
import { fileURLToPath } from "node:url";

// src/shared/platform.ts
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
function isInstalledInNodeModules(pkgRoot) {
  const norm = pkgRoot.replace(/\\/g, "/").toLowerCase();
  return norm.includes("/node_modules/");
}
function defaultWorkspaceRoots(platform = process.platform) {
  if (platform === "darwin") {
    return ["~/Projects", "~/Code", "~/Developer", "~/Documents/Code"];
  }
  if (platform === "win32") {
    return ["~/Documents/Code", "~/Code", "~/Projects"];
  }
  return ["~/Code", "~/Projects", "~/workspace", "~/Documents/Code"];
}
function crossPlatformEnv(extra = {}, { platform = process.platform, baseEnv = process.env } = {}) {
  const env = { ...baseEnv, ...extra };
  if (platform !== "win32") {
    const home = os.homedir();
    const curPath = env.PATH || "";
    const parts = curPath.split(":").filter(Boolean);
    const candidates = [
      path.dirname(process.execPath),
      "/opt/homebrew/bin",
      "/opt/homebrew/sbin",
      "/usr/local/bin",
      path.join(home, ".local", "bin"),
      path.join(home, ".dsh", "bin"),
      "/usr/bin",
      "/bin"
    ];
    for (const dir of candidates) {
      if (dir && !parts.includes(dir)) parts.push(dir);
    }
    env.PATH = parts.join(":");
  }
  return env;
}
function resolveDshSpawn(platform = process.platform) {
  if (platform === "win32") {
    return { command: "dsh.cmd", shell: true };
  }
  const macCandidates = [
    "/opt/homebrew/bin/dsh",
    "/usr/local/bin/dsh",
    path.join(os.homedir(), ".local", "bin", "dsh")
  ];
  for (const c of macCandidates) {
    if (fs.existsSync(c)) return { command: c, shell: false };
  }
  return { command: "dsh", shell: false };
}

// src/shared/config.ts
function findPackageRoot(startDir) {
  let dir = path2.resolve(startDir);
  while (true) {
    if (fs2.existsSync(path2.join(dir, "package.json"))) return dir;
    const parent = path2.dirname(dir);
    if (parent === dir) return path2.resolve(startDir, "..", "..");
    dir = parent;
  }
}
var KIT_ROOT = findPackageRoot(path2.dirname(fileURLToPath(import.meta.url)));
var isObject = (v) => v !== null && typeof v === "object" && !Array.isArray(v);
function expandHome(p) {
  if (typeof p !== "string") return "";
  if (p === "~") return os2.homedir();
  if (p.startsWith("~/") || p.startsWith("~\\")) return path2.join(os2.homedir(), p.slice(2));
  return p;
}
function dshHome(override) {
  return path2.resolve(expandHome(override || process.env.DSH_HOME || path2.join(os2.homedir(), ".dsh")));
}
function devteamDir(home) {
  return path2.join(dshHome(home), "devteam");
}
function defaultConfigPath(home, pkgRoot = KIT_ROOT) {
  const envFile = process.env.DEVTEAM_CONFIG;
  if (envFile) return path2.resolve(expandHome(envFile));
  const inHome = path2.join(devteamDir(home), "config.json");
  if (isInstalledInNodeModules(pkgRoot)) return inHome;
  const localRepo = path2.join(pkgRoot, "devteam.json");
  if (fs2.existsSync(localRepo)) return localRepo;
  if (fs2.existsSync(inHome)) return inHome;
  return inHome;
}
var cached = {
  file: null,
  mtimeMs: 0,
  data: null
};
function clearConfigCache() {
  cached = { file: null, mtimeMs: 0, data: null };
}
function loadConfig({ file, home } = {}) {
  const target = file ? path2.resolve(expandHome(file)) : defaultConfigPath(home);
  let resolved = target;
  if (!fs2.existsSync(resolved)) {
    const example = path2.join(KIT_ROOT, "devteam.example.json");
    if (fs2.existsSync(example)) resolved = example;
    else throw new Error(`DevTeam config not found: ${target}`);
  }
  const st = fs2.statSync(resolved);
  if (cached.file === resolved && cached.mtimeMs === st.mtimeMs && cached.data) {
    return cached.data;
  }
  const raw = JSON.parse(fs2.readFileSync(resolved, "utf8"));
  const normalized = normalizeConfig(raw);
  cached = { file: resolved, mtimeMs: st.mtimeMs, data: normalized };
  return normalized;
}
function saveConfig(cfg, { file, home } = {}) {
  const errors = validateConfig(cfg);
  if (errors.length > 0) {
    throw new Error(`Invalid DevTeam config:
- ${errors.join("\n- ")}`);
  }
  const target = file ? path2.resolve(expandHome(file)) : defaultConfigPath(home);
  fs2.mkdirSync(path2.dirname(target), { recursive: true });
  const tmp = `${target}.tmp-${process.pid}-${Date.now()}`;
  fs2.writeFileSync(tmp, JSON.stringify(cfg, null, 2) + "\n", "utf8");
  fs2.renameSync(tmp, target);
  clearConfigCache();
  return target;
}
function normalizeConfig(raw) {
  const cfg = isObject(raw) ? raw : {};
  const policy = isObject(cfg.policy) ? cfg.policy : {};
  const dg = isObject(policy.defaultGuardrails) ? policy.defaultGuardrails : {};
  return {
    version: Number(cfg.version) || 2,
    dsh: {
      providersFromProfile: cfg.dsh?.providersFromProfile ?? "desktop",
      leadProfile: cfg.dsh?.leadProfile ?? "lead",
      subagentBackend: cfg.dsh?.subagentBackend ?? "spawn",
      workspaceRoots: Array.isArray(cfg.dsh?.workspaceRoots) ? cfg.dsh.workspaceRoots : defaultWorkspaceRoots()
    },
    pools: isObject(cfg.pools) ? cfg.pools : {},
    channels: isObject(cfg.channels) ? cfg.channels : {},
    roles: isObject(cfg.roles) ? cfg.roles : {},
    policy: {
      probeIntervalSeconds: Number(policy.probeIntervalSeconds) || 60,
      wallDefaultCooldownHours: Number(policy.wallDefaultCooldownHours) || 5,
      preflightMinRemaining: typeof policy.preflightMinRemaining === "number" ? policy.preflightMinRemaining : 0.1,
      stickinessMinutes: Number(policy.stickinessMinutes) || 15,
      reworkFreshContextThreshold: Number(policy.reworkFreshContextThreshold) || 12e4,
      spendMode: ["saver", "balanced", "sprint"].includes(policy.spendMode) ? policy.spendMode : "balanced",
      workflowMode: ["fast", "standard", "strict"].includes(policy.workflowMode) ? policy.workflowMode : "standard",
      cashBudget: {
        dailyLimit: Number(policy.cashBudget?.dailyLimit) || 15,
        monthlyLimit: Number(policy.cashBudget?.monthlyLimit) || 150
      },
      nightly: {
        enabled: policy.nightly?.enabled === true,
        startHour: typeof policy.nightly?.startHour === "number" ? policy.nightly.startHour : 0,
        endHour: typeof policy.nightly?.endHour === "number" ? policy.nightly.endHour : 8,
        minPoolRemaining: typeof policy.nightly?.minPoolRemaining === "number" ? policy.nightly.minPoolRemaining : 0.35,
        maxConcurrent: Number(policy.nightly?.maxConcurrent) || 1
      },
      aTierRoles: Array.isArray(policy.aTierRoles) ? policy.aTierRoles : ["backend", "frontend", "frontend_quick", "verifier", "scout"],
      defaultGuardrails: {
        enabled: dg.enabled !== false,
        softSteps: Number(dg.softSteps) || 40,
        hardSteps: Number(dg.hardSteps) || 80,
        softContextTokens: Number(dg.softContextTokens) || 14e4,
        hardContextTokens: Number(dg.hardContextTokens) || 22e4,
        serialNudgeStreak: Number(dg.serialNudgeStreak) || 8
      }
    },
    fence: {
      enabled: cfg.fence?.enabled !== false,
      leadWritable: Array.isArray(cfg.fence?.leadWritable) ? cfg.fence.leadWritable : ["docs/**", "tasks/**", "AGENTS.md", "HANDOFF.md", ".devteam.yml"],
      requireTaskWorktree: cfg.fence?.requireTaskWorktree === true
    },
    gate: {
      enabled: cfg.gate?.enabled !== false,
      maxRounds: Number(cfg.gate?.maxRounds) || 2,
      baseBranch: cfg.gate?.baseBranch || "main",
      timeoutSeconds: Number(cfg.gate?.timeoutSeconds) || 900,
      defaultVerify: Array.isArray(cfg.gate?.defaultVerify) && cfg.gate.defaultVerify.length ? cfg.gate.defaultVerify : ["make verify-fast"]
    },
    prompt: {
      enabled: cfg.prompt?.enabled !== false,
      tieredPersona: cfg.prompt?.tieredPersona !== false
    },
    errors: {
      config: Array.isArray(cfg.errors?.config) ? cfg.errors.config : [],
      wall: Array.isArray(cfg.errors?.wall) ? cfg.errors.wall : [],
      blip: Array.isArray(cfg.errors?.blip) ? cfg.errors.blip : []
    }
  };
}
function validateConfig(cfg) {
  const errs = [];
  if (!isObject(cfg)) return ["Root config must be a JSON object"];
  const channels = isObject(cfg.channels) ? cfg.channels : {};
  const pools = isObject(cfg.pools) ? cfg.pools : {};
  const roles = isObject(cfg.roles) ? cfg.roles : {};
  if (!Object.keys(channels).length) errs.push("At least one channel must be configured");
  if (!Object.keys(roles).length) errs.push("At least one role must be configured");
  for (const [name, ch] of Object.entries(channels)) {
    if (!isObject(ch)) {
      errs.push(`Channel ${name} must be an object`);
      continue;
    }
    if (!ch.provider || !ch.model) errs.push(`Channel ${name} requires provider and model`);
    if (ch.pool && !pools[ch.pool]) errs.push(`Channel ${name} references unknown pool "${ch.pool}"`);
  }
  const toolsSeen = /* @__PURE__ */ new Map();
  for (const [role, spec] of Object.entries(roles)) {
    if (!isObject(spec)) {
      errs.push(`Role ${role} must be an object`);
      continue;
    }
    const chain = Array.isArray(spec.chain) ? spec.chain : [];
    if (!chain.length) errs.push(`Role ${role} must have a non-empty chain`);
    for (const ch of chain) {
      if (!channels[ch]) errs.push(`Role ${role} references unknown channel "${ch}"`);
    }
    if (role !== "lead" && spec.tool) {
      if (toolsSeen.has(spec.tool)) {
        errs.push(`Delegation tool "${spec.tool}" is shared by "${toolsSeen.get(spec.tool)}" and "${role}" \u2014 tool names must be unique`);
      }
      toolsSeen.set(spec.tool, role);
    }
  }
  return errs;
}
var poolOf = (cfg, chName) => cfg?.channels?.[chName]?.pool || chName;
function channelOf(cfg, selection) {
  if (!selection?.provider || !selection?.model || !cfg?.channels) return void 0;
  const prov = String(selection.provider);
  const mod = String(selection.model);
  const stripped = mod.startsWith(prov + "/") ? mod.slice(prov.length + 1) : mod;
  for (const [name, ch] of Object.entries(cfg.channels)) {
    if (ch.provider !== prov) continue;
    const chMod = String(ch.model || "");
    const chStripped = chMod.startsWith(prov + "/") ? chMod.slice(prov.length + 1) : chMod;
    if (chMod === mod || chStripped === stripped) return name;
  }
  return void 0;
}
function poolForProvider(cfg, provider) {
  if (!provider || !cfg) return void 0;
  const prov = String(provider);
  if (cfg.pools?.[prov]) return prov;
  for (const ch of Object.values(cfg.channels || {})) {
    if (ch.provider === prov && ch.pool && cfg.pools?.[ch.pool]) return ch.pool;
  }
  return void 0;
}
function roleGuardrails(cfg, role) {
  const base = cfg?.policy?.defaultGuardrails || {
    enabled: true,
    softSteps: 40,
    hardSteps: 80,
    softContextTokens: 14e4,
    hardContextTokens: 22e4,
    serialNudgeStreak: 8
  };
  const own = role ? cfg?.roles?.[role]?.guardrails || {} : {};
  return { ...base, ...own };
}
function extractBalancedJsonObject(text, startIdx) {
  if (text[startIdx] !== "{") return null;
  let depth = 0;
  let inStr = false;
  let escaped = false;
  for (let i = startIdx; i < text.length; i++) {
    const ch = text[i];
    if (inStr) {
      if (escaped) {
        escaped = false;
        continue;
      }
      if (ch === "\\") {
        escaped = true;
        continue;
      }
      if (ch === '"') inStr = false;
      continue;
    }
    if (ch === '"') {
      inStr = true;
      continue;
    }
    if (ch === "{") depth++;
    else if (ch === "}") {
      depth--;
      if (depth === 0) return text.slice(startIdx, i + 1);
    }
  }
  return null;
}
function parseProvidersFromPatch(text) {
  const piAiMatch = /^- id:\s*['"]?llm-pi-ai['"]?\s*$/m.exec(text);
  const scope = piAiMatch ? text.slice(piAiMatch.index) : text;
  const nextEntry = /\r?\n- id:/m.exec(scope.slice(10));
  const block = nextEntry ? scope.slice(0, nextEntry.index + 10) : scope;
  const provMatch = /^\s*providers:\s*/m.exec(block);
  if (provMatch) {
    const afterIdx = provMatch.index + provMatch[0].length;
    const rest = block.slice(afterIdx);
    const firstNonWs = rest.search(/\S/);
    if (firstNonWs !== -1 && rest[firstNonWs] === "{") {
      const jsonStr = extractBalancedJsonObject(rest, firstNonWs);
      if (jsonStr) {
        try {
          const parsed = JSON.parse(jsonStr);
          if (isObject(parsed)) return parsed;
        } catch {
        }
      }
    }
  }
  return parseProvidersFromYaml(text);
}
function readProfileProviders(cfg, home, profileOverride) {
  const candidates = profileOverride ? [profileOverride] : [...new Set([cfg?.dsh?.providersFromProfile, "desktop", "web", "headless"].filter((x) => Boolean(x)))];
  for (const profileName of candidates) {
    const file = path2.join(dshHome(home), "profiles", String(profileName), "cordis.patch.yml");
    let text;
    try {
      text = fs2.readFileSync(file, "utf8");
    } catch {
      continue;
    }
    const parsed = parseProvidersFromPatch(text);
    if (Object.keys(parsed).length > 0) return parsed;
  }
  return {};
}
function readProfileAllowedModels(home, profile = "desktop") {
  const file = path2.join(dshHome(home), "profiles", profile, "cordis.patch.yml");
  let text;
  try {
    text = fs2.readFileSync(file, "utf8");
  } catch {
    return [];
  }
  const out = [];
  const rx = /-\s*provider:\s*['"]?([^\s'"]+)['"]?\s*\r?\n\s*model:\s*['"]?([^\s'"]+)['"]?/g;
  let m;
  while (m = rx.exec(text)) {
    out.push({ provider: m[1], model: m[2] });
  }
  return out;
}
function parseProvidersFromYaml(text) {
  const lines = text.split(/\r?\n/);
  const providers = {};
  let inPiAi = false;
  let providersIndent = -1;
  let curProvider = null;
  let curProvIndent = -1;
  let inModels = false;
  let modelsIndent = -1;
  let curModel = null;
  let curSubKey = null;
  const stripQuotes2 = (s) => {
    const t = s.trim();
    return t.startsWith('"') && t.endsWith('"') || t.startsWith("'") && t.endsWith("'") ? t.slice(1, -1) : t;
  };
  for (const raw of lines) {
    const trimmed = raw.trim();
    if (!trimmed || trimmed.startsWith("#")) continue;
    const indent = raw.search(/\S/);
    if (indent === 0 && trimmed.startsWith("- ")) {
      inPiAi = trimmed.includes("id: llm-pi-ai") || trimmed.includes('id: "llm-pi-ai"') || trimmed.includes("id: 'llm-pi-ai'");
      providersIndent = -1;
      curProvider = null;
      inModels = false;
      curModel = null;
      curSubKey = null;
      continue;
    }
    if (!inPiAi) continue;
    if (providersIndent === -1) {
      if (trimmed === "providers:") providersIndent = indent;
      continue;
    }
    if (indent <= providersIndent) break;
    if ((curProvIndent === -1 || indent === curProvIndent) && !trimmed.startsWith("- ") && trimmed.endsWith(":")) {
      curProvIndent = indent;
      const pName = stripQuotes2(trimmed.slice(0, -1));
      curProvider = { models: [] };
      providers[pName] = curProvider;
      inModels = false;
      curModel = null;
      curSubKey = null;
      continue;
    }
    if (!curProvider) continue;
    if (indent > curProvIndent && trimmed === "models:") {
      inModels = true;
      modelsIndent = indent;
      curModel = null;
      curSubKey = null;
      continue;
    }
    if (inModels && indent <= modelsIndent && !trimmed.startsWith("- ")) {
      inModels = false;
      curModel = null;
      curSubKey = null;
    }
    if (!inModels) {
      const m = /^([a-zA-Z0-9_-]+):\s*(.+)$/.exec(trimmed);
      if (m) curProvider[m[1]] = stripQuotes2(m[2]);
      continue;
    }
    if (trimmed.startsWith("- ")) {
      if (curSubKey === "input" && curModel) {
        curModel.input.push(stripQuotes2(trimmed.slice(2)));
        continue;
      }
      curModel = { input: [], reasoningEfforts: {} };
      curProvider.models.push(curModel);
      curSubKey = null;
      const kv2 = /^([a-zA-Z0-9_-]+):\s*(.*)$/.exec(trimmed.slice(2).trim());
      if (kv2) applyModelField(curModel, kv2[1], kv2[2], stripQuotes2);
      continue;
    }
    if (!curModel) continue;
    if (curSubKey === "reasoningEfforts" && indent > modelsIndent + 4) {
      const ek = /^([a-zA-Z0-9_-]+):/.exec(trimmed);
      if (ek && !["thinking", "budgetTokens", "maxTokens", "type"].includes(ek[1])) {
        curModel.reasoningEfforts[ek[1]] = true;
      }
      continue;
    }
    const kv = /^([a-zA-Z0-9_-]+):\s*(.*)$/.exec(trimmed);
    if (kv) {
      const [, k, v] = kv;
      if (k === "input" && !v) {
        curSubKey = "input";
      } else if (k === "reasoningEfforts") {
        curSubKey = "reasoningEfforts";
        if (v.startsWith("{") && v.endsWith("}")) {
          try {
            curModel.reasoningEfforts = JSON.parse(v);
            curSubKey = null;
          } catch {
          }
        }
      } else {
        curSubKey = null;
        applyModelField(curModel, k, v, stripQuotes2);
      }
    }
  }
  return providers;
}
function applyModelField(model, key, rawVal, stripQuotes2) {
  const val = rawVal.trim();
  if (key === "id" || key === "name") {
    model[key] = stripQuotes2(val);
  } else if (key === "contextWindow" || key === "maxTokens") {
    const n = Number(val);
    if (Number.isFinite(n) && n > 0) model[key] = n;
  } else if (key === "input" && val.startsWith("[") && val.endsWith("]")) {
    model.input = val.slice(1, -1).split(",").map(stripQuotes2).filter(Boolean);
  }
}
function channelCapabilities(cfg, home) {
  const providers = readProfileProviders(cfg, home);
  const byRoute = /* @__PURE__ */ new Map();
  for (const [provName, spec] of Object.entries(providers)) {
    for (const m of spec.models || []) {
      if (!m.id) continue;
      byRoute.set(`${provName}|${m.id}`, m);
      if (m.id.startsWith(provName + "/")) {
        byRoute.set(`${provName}|${m.id.slice(provName.length + 1)}`, m);
      }
    }
  }
  const out = {};
  for (const [name, ch] of Object.entries(cfg.channels || {})) {
    const stripped = ch.model?.startsWith(ch.provider + "/") ? ch.model.slice(ch.provider.length + 1) : ch.model;
    const m = byRoute.get(`${ch.provider}|${ch.model}`) || byRoute.get(`${ch.provider}|${stripped}`);
    if (!m) continue;
    const efforts = Object.keys(m.reasoningEfforts || {});
    out[name] = {
      ...m.contextWindow ? { contextWindow: m.contextWindow } : {},
      ...m.maxTokens ? { maxTokens: m.maxTokens } : {},
      vision: Array.isArray(m.input) && m.input.includes("image"),
      ...efforts.length ? { efforts } : {}
    };
  }
  return out;
}

// src/shared/state.ts
import fs3 from "node:fs";
import path3 from "node:path";
var pad = (n) => String(n).padStart(2, "0");
var FOREVER_UNTIL = "9999-12-31T23:59:59";
var META_KEYS = /* @__PURE__ */ new Set(["ledger", "feedback", "scores", "stickiness"]);
function fmtLocal(date = /* @__PURE__ */ new Date()) {
  const d = date instanceof Date ? date : new Date(date);
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}T${pad(d.getHours())}:${pad(d.getMinutes())}:${pad(d.getSeconds())}`;
}
function parseLocal(str) {
  if (typeof str !== "string" || !str) return null;
  const d = new Date(str);
  return Number.isNaN(d.getTime()) ? null : d;
}
var quotaStatePath = (home) => path3.join(dshHome(home), "quota-state.json");
var probeCachePath = (home) => path3.join(devteamDir(home), "probe-cache.json");
function readJsonSafe(file, fallback) {
  try {
    const parsed = JSON.parse(fs3.readFileSync(file, "utf8"));
    return isObject(parsed) ? parsed : fallback;
  } catch {
    return fallback;
  }
}
function writeJsonAtomic(file, data) {
  fs3.mkdirSync(path3.dirname(file), { recursive: true });
  const tmp = `${file}.tmp-${process.pid}-${Date.now()}`;
  fs3.writeFileSync(tmp, JSON.stringify(data, null, 2) + "\n", "utf8");
  fs3.renameSync(tmp, file);
}
function loadQuotaState(home) {
  return readJsonSafe(quotaStatePath(home), {});
}
function saveQuotaState(state, home) {
  writeJsonAtomic(quotaStatePath(home), state);
}
function parkRecords(state) {
  const out = {};
  for (const [key, rec] of Object.entries(state || {})) {
    if (META_KEYS.has(key)) continue;
    if (isObject(rec) && typeof rec.until === "string" && rec.until) {
      out[key] = rec;
    }
  }
  return out;
}
function activePark(pool, { home, now = /* @__PURE__ */ new Date() } = {}) {
  const rec = parkRecords(loadQuotaState(home))[pool];
  if (!rec) return null;
  const until = parseLocal(rec.until);
  if (!until || until <= now) return null;
  const indefinite = rec.forever === true || rec.kind === "manual" && until.getFullYear() >= 9e3;
  return {
    pool,
    until,
    untilText: rec.until,
    kind: rec.kind || "wall",
    reason: String(rec.reason || ""),
    indefinite,
    manual: indefinite || rec.kind === "manual" || String(rec.reason || "").includes("\u624B\u52A8")
  };
}
function parkPool(pool, { until, hours, reason = "", kind = "wall", home, now = /* @__PURE__ */ new Date() } = {}) {
  const state = loadQuotaState(home);
  if (hours === 0) {
    state[pool] = {
      until: FOREVER_UNTIL,
      kind: "manual",
      forever: true,
      reason: reason || "\u624B\u52A8\u505C\u7528",
      strikes: 0,
      since: fmtLocal(now)
    };
  } else {
    const target = until instanceof Date ? until : new Date(now.getTime() + (Number(hours) || 5) * 36e5);
    state[pool] = {
      until: fmtLocal(target),
      kind,
      reason: String(reason).slice(0, 200),
      strikes: 0,
      since: fmtLocal(now)
    };
  }
  saveQuotaState(state, home);
  return state[pool];
}
function clearPool(pool, { home } = {}) {
  const state = loadQuotaState(home);
  let changed = false;
  if (pool) {
    if (parkRecords(state)[pool]) {
      delete state[pool];
      changed = true;
    }
  } else {
    for (const key of Object.keys(parkRecords(state))) {
      delete state[key];
      changed = true;
    }
  }
  if (changed) saveQuotaState(state, home);
  return changed;
}
function recordStickiness(role, channel, { home, now = /* @__PURE__ */ new Date() } = {}) {
  const state = loadQuotaState(home);
  if (!isObject(state.stickiness)) state.stickiness = {};
  state.stickiness[role] = { channel, at: now.toISOString() };
  saveQuotaState(state, home);
}
function getStickiness(role, { home, ttlMinutes = 15, now = /* @__PURE__ */ new Date() } = {}) {
  const state = loadQuotaState(home);
  const rec = state?.stickiness?.[role];
  if (!isObject(rec) || !rec.channel || !rec.at) return null;
  const ageMs = now.getTime() - new Date(rec.at).getTime();
  if (!Number.isFinite(ageMs) || ageMs < 0 || ageMs > ttlMinutes * 6e4) return null;
  return String(rec.channel);
}
function bindingWindow(windows) {
  if (!Array.isArray(windows) || !windows.length) return null;
  let tightest = null;
  for (const w of windows) {
    if (!isObject(w) || typeof w.remaining !== "number" || Number.isNaN(w.remaining)) continue;
    if (!tightest || w.remaining < tightest.remaining) tightest = w;
  }
  return tightest;
}
function loadProbeSnapshot(home) {
  return readJsonSafe(probeCachePath(home), { checkedAt: null, pools: {} });
}
function saveProbeSnapshot(snapshot, home) {
  writeJsonAtomic(probeCachePath(home), snapshot);
}

// src/host/providers/registry.ts
import fs9 from "node:fs";
import path9 from "node:path";
import { pathToFileURL } from "node:url";

// src/host/analytics/forecast.ts
import fs7 from "node:fs";
import path7 from "node:path";

// src/host/analytics/scanner.ts
import fs6 from "node:fs";
import path6 from "node:path";
import zlib from "node:zlib";

// src/shared/repo.ts
import fs4 from "node:fs";
import path4 from "node:path";
function checkoutRoot(cwd) {
  if (!cwd) return null;
  let dir = path4.resolve(cwd);
  while (true) {
    if (fs4.existsSync(path4.join(dir, ".git"))) return dir;
    const parent = path4.dirname(dir);
    if (parent === dir) return null;
    dir = parent;
  }
}
function mainRepoRoot(cwd) {
  if (!cwd) return null;
  const resolved = path4.resolve(cwd);
  const rawNorm = resolved.replace(/\\/g, "/");
  const wtDirect = /^(.*)\/\.agents\/worktrees\/[^/]+(?:\/.*)?$/i.exec(rawNorm);
  if (wtDirect) return path4.resolve(wtDirect[1]);
  const root = checkoutRoot(resolved);
  if (!root) return resolved;
  const gitDot = path4.join(root, ".git");
  try {
    const stat = fs4.statSync(gitDot);
    if (stat.isFile()) {
      const text = fs4.readFileSync(gitDot, "utf8");
      const gm = /^gitdir:\s*(.+)$/m.exec(text);
      if (gm) {
        const gitDir = path4.resolve(root, gm[1].trim()).replace(/\\/g, "/");
        const wm = /^(.*)\/\.git\/worktrees\/[^/]+$/i.exec(gitDir);
        if (wm) return path4.resolve(wm[1]);
      }
    }
  } catch {
  }
  return root;
}
function projectNameOf(cwd) {
  const main2 = mainRepoRoot(cwd);
  return main2 ? path4.basename(main2) : "unknown";
}
function taskOf(dir) {
  if (!dir) return null;
  const base = path4.basename(path4.resolve(dir));
  if (/^T-[A-Za-z0-9_-]+$/i.test(base)) return base;
  const m = /[\\/]\.agents[\\/]worktrees[\\/](T-[A-Za-z0-9_-]+)(?:[\\/]|$)/i.exec(dir);
  return m ? m[1] : null;
}
function unquote(val) {
  const s = val.trim();
  if (s.length >= 2 && (s[0] === '"' && s.at(-1) === '"' || s[0] === "'" && s.at(-1) === "'")) {
    return s.slice(1, -1);
  }
  return s;
}
function parseTaskText(text) {
  if (typeof text !== "string") return {};
  const m = /^---\r?\n([\s\S]*?)\r?\n---/.exec(text);
  if (!m) return {};
  const meta = {};
  let listKey = null;
  for (const line of m[1].split(/\r?\n/)) {
    const trimmed = line.trim();
    if (!trimmed || trimmed.startsWith("#")) continue;
    if (trimmed.startsWith("- ") && listKey) {
      meta[listKey].push(unquote(trimmed.slice(2)));
      continue;
    }
    const kv = /^([a-zA-Z0-9_-]+):\s*(.*)$/.exec(trimmed);
    if (!kv) continue;
    const [, key, raw] = kv;
    const val = raw.trim();
    if (!val) {
      meta[key] = [];
      listKey = key;
    } else if (val.startsWith("[") && val.endsWith("]")) {
      meta[key] = val.slice(1, -1).split(",").map(unquote).filter(Boolean);
      listKey = null;
    } else {
      meta[key] = unquote(val);
      listKey = null;
    }
  }
  return meta;
}

// src/host/runtime/identity.ts
import fs5 from "node:fs";
import path5 from "node:path";
function attributionFile(home) {
  return path5.join(devteamDir(home), "attribution.jsonl");
}
function loadAttributionMap(home) {
  const file = attributionFile(home);
  const map = /* @__PURE__ */ new Map();
  let text;
  try {
    text = fs5.readFileSync(file, "utf8");
  } catch {
    return map;
  }
  for (const line of text.split(/\r?\n/)) {
    if (!line.trim()) continue;
    try {
      const rec = JSON.parse(line);
      if (rec?.session) map.set(rec.session, rec);
    } catch {
    }
  }
  return map;
}

// src/host/analytics/scanner.ts
var LEDGER_CACHE_VERSION = 1;
function inferModelPrice(model, pool) {
  const m = String(model || "").toLowerCase();
  const isFlash = /\b(flash|mini|lite|fast|haiku|small|nano)\b/.test(m) || m.includes("-flash");
  const isFlagship = /(5\.4|m4\b|pro\b|max\b|opus|gpt-6|gemini-4|r1\b|reasoner)/.test(m);
  if (pool?.pricePer1M && !isFlash) {
    const p = pool.pricePer1M;
    return {
      input: Number(p.input) || 2,
      cacheRead: Number(p.cacheRead) || 0.2,
      output: Number(p.output) || 6,
      label: "\u914D\u7F6E\u5355\u4EF7"
    };
  }
  if (isFlash) {
    return { input: 0.5, cacheRead: 0.05, output: 1.5, label: "Flash \u6863\u53C2\u8003\u4EF7" };
  }
  if (isFlagship) {
    return { input: 4, cacheRead: 0.4, output: 12, label: "\u65D7\u8230\u6863\u53C2\u8003\u4EF7" };
  }
  return { input: 2, cacheRead: 0.2, output: 6, label: "\u6807\u51C6\u6863\u53C2\u8003\u4EF7" };
}
function computeCostMetrics(cfg, poolId, chName, { uncachedInput, cacheRead, output, model }) {
  const chWeight = (chName ? Number(cfg?.channels?.[chName]?.weight) : 1) || 1;
  const effectiveUnits = (uncachedInput * 1 + cacheRead * 0.1 + output * 3) * chWeight;
  const pool = cfg?.pools?.[poolId];
  const price = inferModelPrice(model || (chName ? cfg?.channels?.[chName]?.model : null), pool);
  const cost = (uncachedInput * price.input + cacheRead * price.cacheRead + output * price.output) / 1e6;
  return {
    weightedTokens: Math.round(effectiveUnits),
    equivalentCost: Math.round(cost * 1e3) / 1e3
  };
}
function inferRoleFromMeta(title, label, isSubagent) {
  if (!isSubagent) return "lead";
  const text = `${title || ""} ${label || ""}`.toLowerCase();
  if (text.includes("\u8BC4\u5BA1") || text.includes("review") || text.includes("\u590D\u6838")) return "review";
  if (text.includes("\u4FA6\u5BDF") || text.includes("scout")) return "scout";
  if (text.includes("\u9A8C\u6536") || text.includes("verify") || text.includes("verifier")) return "verifier";
  if (text.includes("\u67B6\u6784") || text.includes("architect")) return "architect";
  if (text.includes("\u524D\u7AEF") || text.includes("ui") || text.includes("\u9762\u677F") || text.includes("frontend")) return "frontend";
  if (text.includes("\u8D44\u6DF1") || text.includes("senior")) return "backend_senior";
  return "backend";
}
function inferTaskFromText(text) {
  const m = /\b(T-[A-Za-z]?\d{2,4})\b/i.exec(String(text || ""));
  return m ? m[1].toUpperCase() : null;
}
function resolvePool(cfg, provider, model, attrChannel, attrPool) {
  const channel = (provider && model ? channelOf(cfg, { provider, model }) : null) || attrChannel || null;
  const pool = (channel ? poolOf(cfg, channel) : null) || poolForProvider(cfg, provider) || attrPool || provider || "unknown";
  return { channel, pool };
}
function walkZstdSessions(root) {
  const out = /* @__PURE__ */ new Map();
  if (!fs6.existsSync(root)) return out;
  const stack = [root];
  while (stack.length) {
    const cur = stack.pop();
    let entries;
    try {
      entries = fs6.readdirSync(cur, { withFileTypes: true });
    } catch {
      continue;
    }
    for (const ent of entries) {
      const full = path6.join(cur, ent.name);
      if (ent.isDirectory()) {
        const zfile = path6.join(full, "session.v4.jsonl.zstd");
        if (fs6.existsSync(zfile)) {
          out.set(ent.name, zfile);
        } else {
          stack.push(full);
        }
      }
    }
  }
  return out;
}
function loadLedgerCache(home) {
  const file = path6.join(devteamDir(home), "session-ledger-cache.json");
  try {
    const parsed = JSON.parse(fs6.readFileSync(file, "utf8"));
    if (parsed?.version === LEDGER_CACHE_VERSION && parsed.entries && typeof parsed.entries === "object") {
      return parsed;
    }
  } catch {
  }
  return { version: LEDGER_CACHE_VERSION, entries: {} };
}
function saveLedgerCache(cache, home) {
  const file = path6.join(devteamDir(home), "session-ledger-cache.json");
  try {
    fs6.mkdirSync(path6.dirname(file), { recursive: true });
    const tmp = `${file}.tmp-${process.pid}-${Date.now()}`;
    fs6.writeFileSync(tmp, JSON.stringify(cache), "utf8");
    fs6.renameSync(tmp, file);
  } catch {
  }
}
function parseZstdSessionFile(file, fallbackSessionId, stat) {
  const st = stat || fs6.statSync(file);
  const buf = fs6.readFileSync(file);
  const offsets = [];
  for (let i = 0; i <= buf.length - 4; i++) {
    if (buf[i] === 40 && buf[i + 1] === 181 && buf[i + 2] === 47 && buf[i + 3] === 253) {
      offsets.push(i);
    }
  }
  if (!offsets.length) return null;
  offsets.push(buf.length);
  let sessionId = fallbackSessionId;
  let parentSession = null;
  let isSubagent = false;
  let cwd = "";
  let createdAtMs = st.birthtimeMs || st.mtimeMs;
  let lastTsMs = st.mtimeMs;
  let lastPromptTokens = 0;
  let curProvider = "unknown";
  let curModel = "unknown";
  const bucketMap = /* @__PURE__ */ new Map();
  const bucketTurns = /* @__PURE__ */ new Map();
  const getBucket = (prov, mod, ts) => {
    const key = `${prov}\0${mod}`;
    let b = bucketMap.get(key);
    if (!b) {
      b = {
        provider: prov,
        model: mod,
        steps: 0,
        turns: 0,
        toolSteps: 0,
        toolCalls: 0,
        retries: 0,
        uncachedInput: 0,
        cacheRead: 0,
        cacheWrite: 0,
        output: 0,
        peakPromptTokens: 0,
        firstTsMs: ts,
        lastTsMs: ts
      };
      bucketMap.set(key, b);
      bucketTurns.set(key, /* @__PURE__ */ new Set());
    }
    if (ts > 0) {
      if (!b.firstTsMs || ts < b.firstTsMs) b.firstTsMs = ts;
      if (ts > b.lastTsMs) b.lastTsMs = ts;
    }
    return b;
  };
  for (let k = 0; k < offsets.length - 1; k++) {
    let chunk;
    try {
      chunk = zlib.zstdDecompressSync(buf.subarray(offsets[k], offsets[k + 1])).toString("utf8");
    } catch {
      continue;
    }
    for (const line of chunk.split(/\r?\n/)) {
      if (!line.trim()) continue;
      let ev;
      try {
        ev = JSON.parse(line);
      } catch {
        continue;
      }
      const ts = Number(ev.time) || 0;
      if (ts > 0 && ts > lastTsMs) lastTsMs = ts;
      if (ev.type === "session") {
        if (ev.id) sessionId = String(ev.id);
        if (ev.parentSession) parentSession = String(ev.parentSession);
        if (ev.origin === "subagent" || Boolean(ev.parentSession)) isSubagent = true;
        if (ev.cwd) cwd = String(ev.cwd);
        if (Number(ev.createdAt) > 0) createdAtMs = Number(ev.createdAt);
      } else if (ev.type === "request/header" && ev.data?.header?.config) {
        if (ev.data.header.config.provider) curProvider = String(ev.data.header.config.provider);
        if (ev.data.header.config.model) curModel = String(ev.data.header.config.model);
      } else if (ev.type === "model/selection") {
        if (ev.data?.provider) curProvider = String(ev.data.provider);
        if (ev.data?.model) curModel = String(ev.data.model);
      } else if (ev.type === "llm/retry") {
        const b = getBucket(curProvider, curModel, ts || lastTsMs);
        b.retries += 1;
      } else if (ev.type === "assistant/message") {
        const d = ev.data || {};
        const u = d.usage;
        if (!u || typeof u !== "object") continue;
        const b = getBucket(curProvider, curModel, ts || lastTsMs);
        b.steps += 1;
        if (typeof d.turn === "number") {
          bucketTurns.get(`${curProvider}\0${curModel}`)?.add(d.turn);
        }
        const cr = Number(u.cacheReadTokens) || 0;
        const cw = Number(u.cacheWriteTokens) || 0;
        let uncached = 0;
        if (u.uncachedInputTokens !== void 0) {
          uncached = Number(u.uncachedInputTokens) || 0;
        } else {
          const inp = Number(u.inputTokens) || 0;
          const out2 = Number(u.outputTokens) || 0;
          const tot = Number(u.totalTokens) || 0;
          if (tot > 0 && Math.abs(inp + cr + cw + out2 - tot) <= 8) {
            uncached = inp;
          } else {
            uncached = Math.max(0, inp - cr - cw);
          }
        }
        const out = Number(u.outputTokens) || 0;
        const promptThisStep = uncached + cr + cw;
        b.uncachedInput += uncached;
        b.cacheRead += cr;
        b.cacheWrite += cw;
        b.output += out;
        if (promptThisStep > b.peakPromptTokens) b.peakPromptTokens = promptThisStep;
        lastPromptTokens = promptThisStep;
        const content = d.message?.content;
        if (Array.isArray(content)) {
          let tc = 0;
          for (const part of content) {
            if (part?.type === "tool-call" || part?.type === "tool_use") tc += 1;
          }
          if (tc > 0) {
            b.toolSteps += 1;
            b.toolCalls += tc;
          }
        }
      }
    }
  }
  const buckets = [];
  for (const [key, b] of bucketMap.entries()) {
    const turnSet = bucketTurns.get(key);
    b.turns = turnSet && turnSet.size > 0 ? turnSet.size : Math.max(1, b.steps > 0 ? 1 : 0);
    buckets.push(b);
  }
  return {
    mtimeMs: st.mtimeMs,
    size: st.size,
    sessionId,
    parentSession,
    isSubagent,
    cwd,
    createdAtMs,
    lastTsMs,
    lastPromptTokens,
    buckets
  };
}
function scanSessions(cfg, { home } = {}) {
  const projDir = path6.join(dshHome(home), "storages", "session_projcache", "sessions");
  const zstdRoot = path6.join(dshHome(home), "sessions");
  const attrMap = loadAttributionMap(home);
  const projMap = /* @__PURE__ */ new Map();
  try {
    for (const file of fs6.readdirSync(projDir)) {
      if (!file.endsWith(".json")) continue;
      const full = path6.join(projDir, file);
      try {
        projMap.set(file.replace(/\.json$/i, ""), {
          stat: fs6.statSync(full),
          parsed: JSON.parse(fs6.readFileSync(full, "utf8"))
        });
      } catch {
      }
    }
  } catch {
  }
  const zstdMap = walkZstdSessions(zstdRoot);
  const cache = zstdMap.size > 0 ? loadLedgerCache(home) : { version: LEDGER_CACHE_VERSION, entries: {} };
  let cacheDirty = false;
  const allIds = /* @__PURE__ */ new Set([...projMap.keys(), ...zstdMap.keys()]);
  const sessions = [];
  for (const sessionId of allIds) {
    const attr = attrMap.get(sessionId) || null;
    const proj = projMap.get(sessionId);
    const rows = proj?.parsed?.record?.rows || {};
    const identity = proj?.parsed?.record?.identity || {};
    const title = typeof rows.title?.val === "string" ? rows.title.val : "";
    const label = String(rows.subagent?.val?.identity?.label || "");
    let zsum = null;
    const zfile = zstdMap.get(sessionId);
    if (zfile) {
      try {
        const st = fs6.statSync(zfile);
        const hit = cache.entries[sessionId];
        if (hit && hit.mtimeMs === st.mtimeMs && hit.size === st.size) {
          zsum = hit;
        } else {
          zsum = parseZstdSessionFile(zfile, sessionId, st);
          if (zsum) {
            cache.entries[sessionId] = zsum;
            cacheDirty = true;
          }
        }
      } catch {
      }
    }
    if (zsum && zsum.buckets.length > 0) {
      const cwd2 = attr?.cwd || rows.workingDirectory?.val || zsum.cwd || identity.cwd || "";
      const isSubagent2 = Boolean(attr?.parent || zsum.isSubagent || rows.subagent?.val?.identity);
      const project2 = attr?.project || projectNameOf(cwd2);
      const task2 = attr?.task || taskOf(cwd2) || inferTaskFromText(`${label} ${title}`);
      const role2 = attr?.role || inferRoleFromMeta(title, label, isSubagent2);
      const segments = zsum.buckets.map((b) => {
        const { channel: channel2, pool: pool2 } = resolvePool(cfg, b.provider, b.model, null, null);
        const totalInput3 = b.uncachedInput + b.cacheRead + b.cacheWrite;
        const totalTokens3 = totalInput3 + b.output;
        const { weightedTokens: weightedTokens3, equivalentCost: equivalentCost3 } = computeCostMetrics(cfg, pool2, channel2, {
          uncachedInput: b.uncachedInput,
          cacheRead: b.cacheRead,
          output: b.output,
          model: b.model
        });
        return {
          provider: b.provider,
          model: b.model,
          channel: channel2,
          pool: pool2,
          steps: b.steps,
          turns: b.turns,
          toolSteps: b.toolSteps,
          toolCalls: b.toolCalls,
          retries: b.retries,
          uncachedInput: b.uncachedInput,
          cacheRead: b.cacheRead,
          cacheWrite: b.cacheWrite,
          output: b.output,
          totalTokens: totalTokens3,
          weightedTokens: weightedTokens3,
          equivalentCost: equivalentCost3,
          avgPromptPerStep: b.steps > 0 ? Math.round(totalInput3 / b.steps) : 0,
          peakPromptTokens: b.peakPromptTokens,
          cacheHitPct: totalInput3 > 0 ? Math.round(b.cacheRead / totalInput3 * 100) : 0,
          firstTsMs: b.firstTsMs || zsum.createdAtMs,
          lastTsMs: b.lastTsMs || zsum.lastTsMs
        };
      });
      const primary = [...segments].sort((a, b) => b.totalTokens - a.totalTokens)[0];
      const uncachedInput2 = segments.reduce((a, s) => a + s.uncachedInput, 0);
      const cacheRead2 = segments.reduce((a, s) => a + s.cacheRead, 0);
      const cacheWrite2 = segments.reduce((a, s) => a + s.cacheWrite, 0);
      const output2 = segments.reduce((a, s) => a + s.output, 0);
      const totalTokens2 = uncachedInput2 + cacheRead2 + cacheWrite2 + output2;
      const weightedTokens2 = segments.reduce((a, s) => a + s.weightedTokens, 0);
      const equivalentCost2 = Math.round(segments.reduce((a, s) => a + s.equivalentCost, 0) * 1e3) / 1e3;
      const steps2 = segments.reduce((a, s) => a + s.steps, 0);
      const turns2 = Math.max(Number(rows.sessionStats?.val?.turns) || 0, segments.reduce((a, s) => a + s.turns, 0));
      const toolSteps = segments.reduce((a, s) => a + s.toolSteps, 0);
      const toolCalls = segments.reduce((a, s) => a + s.toolCalls, 0);
      const retries = segments.reduce((a, s) => a + s.retries, 0);
      const totalInput2 = uncachedInput2 + cacheRead2 + cacheWrite2;
      const avgPromptPerStep2 = steps2 > 0 ? Math.round(totalInput2 / steps2) : zsum.lastPromptTokens;
      const cacheHitPct2 = totalInput2 > 0 ? Math.round(cacheRead2 / totalInput2 * 100) : 0;
      const anomalies2 = [];
      if (zsum.lastPromptTokens >= 18e4 || avgPromptPerStep2 >= 18e4) anomalies2.push("\u4E0A\u4E0B\u6587\u4E25\u91CD\u81A8\u80C0");
      else if (zsum.lastPromptTokens >= 12e4) anomalies2.push("\u4E0A\u4E0B\u6587\u504F\u9AD8");
      if (isSubagent2 && steps2 >= 80) anomalies2.push(`\u5B50\u4EE3\u7406\u5931\u63A7 (${steps2} \u6B65)`);
      if (totalInput2 >= 2e5 && cacheHitPct2 < 60) anomalies2.push("\u7F13\u5B58\u547D\u4E2D\u504F\u4F4E");
      if (retries >= 5) anomalies2.push(`\u91CD\u8BD5\u98CE\u66B4 (${retries} \u6B21)`);
      sessions.push({
        sessionId,
        parentId: attr?.parent || zsum.parentSession || null,
        isSubagent: isSubagent2,
        source: "zstd",
        title: label || title || sessionId.slice(0, 8),
        project: project2,
        task: task2,
        role: role2,
        pool: primary.pool,
        channel: primary.channel,
        provider: primary.provider,
        model: primary.model,
        createdAt: new Date(zsum.createdAtMs).toISOString(),
        updatedAt: new Date(zsum.lastTsMs).toISOString(),
        timestampMs: zsum.lastTsMs,
        steps: steps2,
        turns: turns2,
        toolSteps,
        toolCalls,
        retries,
        uncachedInput: uncachedInput2,
        cacheRead: cacheRead2,
        cacheWrite: cacheWrite2,
        output: output2,
        totalTokens: totalTokens2,
        weightedTokens: weightedTokens2,
        equivalentCost: equivalentCost2,
        lastPromptTokens: zsum.lastPromptTokens,
        avgPromptPerStep: avgPromptPerStep2,
        cacheHitPct: cacheHitPct2,
        anomalies: anomalies2,
        segments
      });
      continue;
    }
    if (!proj) continue;
    const totals = rows.tokenUsage?.val?.totals;
    const stats = rows.sessionStats?.val;
    if (!totals && !stats) continue;
    const cwd = attr?.cwd || rows.workingDirectory?.val || identity.cwd || "";
    const isSubagent = Boolean(attr?.parent || rows.subagent?.val?.identity);
    const lastModel = rows.modelSelection?.val?.lastUsed || null;
    const provider = lastModel?.provider || attr?.provider || null;
    const model = lastModel?.model || attr?.model || null;
    const { channel, pool } = resolvePool(cfg, provider, model, attr?.channel, attr?.pool);
    const uncachedInput = Number(totals?.uncachedInputTokens) || 0;
    const cacheRead = Number(totals?.cacheReadTokens) || 0;
    const cacheWrite = Number(totals?.cacheWriteTokens) || 0;
    const output = Number(totals?.outputTokens ?? stats?.decodeTokens) || 0;
    const totalTokens = uncachedInput + cacheRead + cacheWrite + output;
    const steps = Number(stats?.steps) || 0;
    const turns = Number(stats?.turns) || 0;
    if (totalTokens === 0 && steps === 0) continue;
    const lastBuckets = rows.tokenUsage?.val?.last?.buckets || {};
    const lastPromptTokens = (Number(lastBuckets.uncachedInputTokens) || 0) + (Number(lastBuckets.cacheReadTokens) || 0) + (Number(lastBuckets.cacheWriteTokens) || 0);
    const totalInput = uncachedInput + cacheRead + cacheWrite;
    const avgPromptPerStep = steps > 0 ? Math.round(totalInput / steps) : lastPromptTokens;
    const cacheHitPct = totalInput > 0 ? Math.round(cacheRead / totalInput * 100) : 0;
    const project = attr?.project || projectNameOf(cwd);
    const task = attr?.task || taskOf(cwd) || inferTaskFromText(`${label} ${title}`);
    const role = attr?.role || inferRoleFromMeta(title, label, isSubagent);
    const createdAtMs = Number(identity.createdAt) || proj.stat.birthtimeMs || proj.stat.mtimeMs;
    const updatedAtMs = proj.stat.mtimeMs || createdAtMs;
    const { weightedTokens, equivalentCost } = computeCostMetrics(cfg, pool, channel, {
      uncachedInput,
      cacheRead,
      output,
      model
    });
    const anomalies = [];
    if (lastPromptTokens >= 18e4 || avgPromptPerStep >= 18e4) anomalies.push("\u4E0A\u4E0B\u6587\u4E25\u91CD\u81A8\u80C0");
    else if (lastPromptTokens >= 12e4) anomalies.push("\u4E0A\u4E0B\u6587\u504F\u9AD8");
    if (isSubagent && steps >= 80) anomalies.push(`\u5B50\u4EE3\u7406\u5931\u63A7 (${steps} \u6B65)`);
    if (totalInput >= 2e5 && cacheHitPct < 60) anomalies.push("\u7F13\u5B58\u547D\u4E2D\u504F\u4F4E");
    const seg = {
      provider: provider || "unknown",
      model: model || "unknown",
      channel,
      pool,
      steps,
      turns: Math.max(1, turns),
      toolSteps: 0,
      toolCalls: 0,
      retries: 0,
      uncachedInput,
      cacheRead,
      cacheWrite,
      output,
      totalTokens,
      weightedTokens,
      equivalentCost,
      avgPromptPerStep,
      peakPromptTokens: lastPromptTokens,
      cacheHitPct,
      firstTsMs: createdAtMs,
      lastTsMs: updatedAtMs
    };
    sessions.push({
      sessionId,
      parentId: attr?.parent || null,
      isSubagent,
      source: "projcache",
      title: label || title || sessionId.slice(0, 8),
      project,
      task,
      role,
      pool,
      channel,
      provider,
      model,
      createdAt: new Date(createdAtMs).toISOString(),
      updatedAt: new Date(updatedAtMs).toISOString(),
      timestampMs: updatedAtMs,
      steps,
      turns,
      uncachedInput,
      cacheRead,
      cacheWrite,
      output,
      totalTokens,
      weightedTokens,
      equivalentCost,
      lastPromptTokens,
      avgPromptPerStep,
      cacheHitPct,
      anomalies,
      segments: [seg]
    });
  }
  if (cacheDirty) saveLedgerCache(cache, home);
  sessions.sort((a, b) => b.totalTokens - a.totalTokens);
  return sessions;
}

// src/host/analytics/forecast.ts
var RANGES = {
  "24h": { pastBuckets: 24, futureBuckets: 12, bucketMs: 36e5, fmt: "HH:00" },
  "7d": { pastBuckets: 7, futureBuckets: 4, bucketMs: 864e5, fmt: "MM-DD" },
  "14d": { pastBuckets: 14, futureBuckets: 5, bucketMs: 864e5, fmt: "MM-DD" },
  "30d": { pastBuckets: 30, futureBuckets: 7, bucketMs: 864e5, fmt: "MM-DD" }
};
var pad2 = (n) => String(n).padStart(2, "0");
function formatBucketLabel(ms, fmt) {
  const d = new Date(ms);
  return fmt === "HH:00" ? `${pad2(d.getHours())}:00` : `${pad2(d.getMonth() + 1)}-${pad2(d.getDate())}`;
}
function percentile(values, p = 0.5) {
  const arr = values.filter((v) => Number.isFinite(v)).sort((a, b) => a - b);
  if (!arr.length) return 0;
  const idx = Math.min(arr.length - 1, Math.max(0, Math.floor((arr.length - 1) * p)));
  return arr[idx];
}
function median(values) {
  const arr = values.filter((v) => Number.isFinite(v) && v > 0).sort((a, b) => a - b);
  if (!arr.length) return 0;
  const mid = Math.floor(arr.length / 2);
  return arr.length % 2 ? arr[mid] : (arr[mid - 1] + arr[mid]) / 2;
}
function sessionSegments(s) {
  if (Array.isArray(s.segments) && s.segments.length > 0) {
    return s.segments.map((seg) => ({ ...seg, session: s }));
  }
  return [{
    provider: s.provider || "unknown",
    model: s.model || "unknown",
    channel: s.channel || null,
    pool: s.pool || "unknown",
    steps: Number(s.steps) || 0,
    turns: Math.max(1, Number(s.turns) || 1),
    toolSteps: Number(s.toolSteps) || 0,
    toolCalls: Number(s.toolCalls) || 0,
    retries: Number(s.retries) || 0,
    uncachedInput: Number(s.uncachedInput) || 0,
    cacheRead: Number(s.cacheRead) || 0,
    cacheWrite: Number(s.cacheWrite) || 0,
    output: Number(s.output) || 0,
    totalTokens: Number(s.totalTokens) || 0,
    weightedTokens: Number(s.weightedTokens) || 0,
    equivalentCost: Number(s.equivalentCost) || 0,
    avgPromptPerStep: Number(s.avgPromptPerStep) || 0,
    peakPromptTokens: Number(s.lastPromptTokens) || 0,
    cacheHitPct: Number(s.cacheHitPct) || 0,
    firstTsMs: s.timestampMs,
    lastTsMs: s.timestampMs,
    session: s
  }];
}
function metricValue(seg, metric) {
  if (metric === "cost") return seg.equivalentCost;
  if (metric === "total") return seg.totalTokens;
  if (metric === "output") return seg.output;
  return seg.weightedTokens;
}
function balanceLedgerPath(home) {
  return path7.join(devteamDir(home), "balance-ledger.json");
}
function loadBalanceLedger(home) {
  try {
    const parsed = JSON.parse(fs7.readFileSync(balanceLedgerPath(home), "utf8"));
    return parsed && typeof parsed === "object" ? parsed : {};
  } catch {
    return {};
  }
}
function recordBalanceSnapshots(snapshot, home, now = /* @__PURE__ */ new Date()) {
  if (!snapshot?.pools) return;
  const ledger = loadBalanceLedger(home);
  const nowMs = now.getTime();
  const cutoff = nowMs - 45 * 864e5;
  let dirty = false;
  for (const [poolId, entry] of Object.entries(snapshot.pools)) {
    const bal = entry?.balance;
    if (!bal || typeof bal.amount !== "number" || !Number.isFinite(bal.amount)) continue;
    const list = (ledger[poolId] || []).filter((pt) => pt.ts >= cutoff);
    const last = list[list.length - 1];
    if (!last || Math.abs(last.amount - bal.amount) >= 0.01 || nowMs - last.ts >= 6 * 36e5) {
      list.push({ ts: nowMs, amount: Math.round(bal.amount * 100) / 100, currency: bal.currency || "CNY" });
      ledger[poolId] = list.slice(-500);
      dirty = true;
    }
  }
  if (dirty) {
    try {
      const file = balanceLedgerPath(home);
      fs7.mkdirSync(path7.dirname(file), { recursive: true });
      const tmp = `${file}.tmp-${process.pid}-${Date.now()}`;
      fs7.writeFileSync(tmp, JSON.stringify(ledger, null, 2) + "\n", "utf8");
      fs7.renameSync(tmp, file);
    } catch {
    }
  }
}
function computeObservedBalanceSpend(poolId, sinceMs, home) {
  const list = (loadBalanceLedger(home)[poolId] || []).filter((p) => p.ts >= sinceMs).sort((a, b) => a.ts - b.ts);
  if (list.length < 2) return null;
  let spent = 0;
  for (let i = 1; i < list.length; i++) {
    const drop = list[i - 1].amount - list[i].amount;
    if (drop > 0) spent += drop;
  }
  return Math.round(spent * 100) / 100;
}
function computeCashSpend(cfg, sessions, now = /* @__PURE__ */ new Date(), home) {
  const todayStart = new Date(now.getFullYear(), now.getMonth(), now.getDate()).getTime();
  const monthStart = new Date(now.getFullYear(), now.getMonth(), 1).getTime();
  const estTodayByPool = /* @__PURE__ */ new Map();
  const estMonthByPool = /* @__PURE__ */ new Map();
  for (const s of sessions) {
    for (const seg of sessionSegments(s)) {
      if (cfg.pools?.[seg.pool]?.metered !== true) continue;
      const ts = seg.lastTsMs || s.timestampMs;
      if (ts >= monthStart) estMonthByPool.set(seg.pool, (estMonthByPool.get(seg.pool) || 0) + seg.equivalentCost);
      if (ts >= todayStart) estTodayByPool.set(seg.pool, (estTodayByPool.get(seg.pool) || 0) + seg.equivalentCost);
    }
  }
  let todayMeteredCost = 0;
  let monthMeteredCost = 0;
  for (const [poolId, meta] of Object.entries(cfg.pools || {})) {
    if (!meta.metered) continue;
    const obsToday = computeObservedBalanceSpend(poolId, todayStart, home);
    const obsMonth = computeObservedBalanceSpend(poolId, monthStart, home);
    todayMeteredCost += obsToday !== null ? obsToday : estTodayByPool.get(poolId) || 0;
    monthMeteredCost += obsMonth !== null ? obsMonth : estMonthByPool.get(poolId) || 0;
  }
  return {
    todayMeteredCost: Math.round(todayMeteredCost * 100) / 100,
    monthMeteredCost: Math.round(monthMeteredCost * 100) / 100
  };
}
function computeSubscriptionRoi(cfg, sessions, now = /* @__PURE__ */ new Date(), { probeSnapshot, home } = {}) {
  const snap = probeSnapshot !== void 0 ? probeSnapshot : loadProbeSnapshot(home);
  const thirtyDaysAgo = now.getTime() - 30 * 864e5;
  const byPool = /* @__PURE__ */ new Map();
  for (const s of sessions) {
    for (const seg of sessionSegments(s)) {
      const ts = seg.lastTsMs || s.timestampMs;
      if (ts < thirtyDaysAgo) continue;
      const cur = byPool.get(seg.pool) || {
        sessionIds: /* @__PURE__ */ new Set(),
        totalTokens: 0,
        weightedTokens: 0,
        estCost30d: 0,
        models: /* @__PURE__ */ new Set()
      };
      cur.sessionIds.add(s.sessionId);
      cur.totalTokens += Number(seg.totalTokens) || 0;
      cur.weightedTokens += Number(seg.weightedTokens) || 0;
      const segCost = Number.isFinite(seg.equivalentCost) && seg.equivalentCost > 0 ? seg.equivalentCost : (() => {
        const p = inferModelPrice(seg.model, cfg.pools?.[seg.pool]);
        return ((Number(seg.uncachedInput) || 0) * p.input + (Number(seg.cacheRead) || 0) * p.cacheRead + (Number(seg.output) || 0) * p.output) / 1e6;
      })();
      cur.estCost30d += segCost;
      if (seg.model && seg.model !== "unknown") cur.models.add(seg.model);
      byPool.set(seg.pool, cur);
    }
  }
  const out = [];
  for (const [poolId, meta] of Object.entries(cfg.pools || {})) {
    const stat = byPool.get(poolId) || {
      sessionIds: /* @__PURE__ */ new Set(),
      totalTokens: 0,
      weightedTokens: 0,
      estCost30d: 0,
      models: /* @__PURE__ */ new Set()
    };
    const est30d = Math.round(stat.estCost30d * 100) / 100;
    const probe = snap?.pools?.[poolId];
    let probeUsedPct = null;
    let probeWindowLabel = null;
    if (probe?.windows?.length) {
      const pick = probe.windows.find((w) => /month|月/i.test(`${w.key} ${w.label}`)) || probe.windows.find((w) => /week|周/i.test(`${w.key} ${w.label}`)) || probe.windows[probe.windows.length - 1];
      if (pick && typeof pick.remaining === "number") {
        probeUsedPct = Math.max(0, Math.min(100, Math.round((1 - pick.remaining) * 100)));
        probeWindowLabel = pick.label || pick.key;
      }
    }
    const firstModel = [...stat.models][0] || null;
    const priceInfo = inferModelPrice(firstModel, meta);
    const priceNote = `${priceInfo.label}\uFF08\u8F93\u5165 \xA5${priceInfo.input} / \u7F13\u5B58 \xA5${priceInfo.cacheRead} / \u8F93\u51FA \xA5${priceInfo.output} /M\uFF09`;
    if (meta.metered) {
      const obsDelta = computeObservedBalanceSpend(poolId, thirtyDaysAgo, home);
      const balanceAmount = probe?.balance ? Math.round(probe.balance.amount * 100) / 100 : null;
      const balanceCurrency = probe?.balance?.currency || "CNY";
      const costSource = obsDelta !== null ? "balance_delta" : "estimate";
      const displaySpend = obsDelta !== null ? obsDelta : est30d;
      const advice2 = obsDelta !== null ? `\u8FD1 30 \u5929\u4F59\u989D\u5B9E\u6D4B\u6263\u6B3E \xA5${obsDelta.toFixed(2)}${balanceAmount !== null ? `\uFF08\u5F53\u524D\u4F59\u989D ${balanceCurrency === "CNY" ? "\xA5" : "$"}${balanceAmount.toFixed(2)}\uFF09` : ""}` : `\u53C2\u8003\u4F30\u7B97 \xA5${est30d.toFixed(2)}\uFF08\u6309 ${priceInfo.label}\uFF0C\u975E\u5B98\u65B9\u5B9E\u4ED8\u8D26\u5355${balanceAmount !== null ? `\uFF1B\u5F53\u524D API \u4F59\u989D ${balanceCurrency === "CNY" ? "\xA5" : "$"}${balanceAmount.toFixed(2)}` : ""}\uFF09`;
      out.push({
        pool: poolId,
        label: meta.label || poolId,
        brandColor: meta.brandColor || "#0ea5e9",
        monthlyFee: 0,
        periodFee: 0,
        equivalentValue: displaySpend,
        leverage: 1,
        utilizationPct: 0,
        probeUsedPct,
        probeWindowLabel,
        balanceAmount,
        balanceCurrency,
        balanceDeltaSpent: obsDelta,
        costSource,
        priceNote,
        sessions: stat.sessionIds.size,
        totalTokens: stat.totalTokens,
        verdict: "metered",
        advice: advice2
      });
      continue;
    }
    const fee = Number(meta.monthlyFee) || 0;
    const cap = Number(meta.monthlyTokens) || 5e7;
    const tokenUtilPct = Math.min(100, Math.round(stat.weightedTokens / cap * 100));
    const effectiveUtilPct = probeUsedPct !== null ? Math.max(tokenUtilPct, probeUsedPct) : tokenUtilPct;
    const leverage = fee > 0 ? Math.round(est30d / fee * 100) / 100 : 0;
    let verdict = "ok";
    let advice = "30 \u5929\u5B9E\u9645\u6D88\u8017\u5747\u8861\uFF0C\u6027\u4EF7\u6BD4\u5065\u5EB7";
    if (leverage >= 1.5) {
      verdict = "great";
      advice = `\u8FD1 30 \u5929\u5B9E\u8017\u7B49\u503C \xA5${est30d.toFixed(0)}\uFF08${leverage.toFixed(1)}x \u6708\u8D39\uFF09\uFF0C\u8FDC\u8D85\u8BA2\u9605\u8D39\uFF0C\u503C\u5F97\u4FDD\u7559`;
    } else if (probeUsedPct !== null && probeUsedPct >= 35 && leverage < 0.8) {
      verdict = "ok";
      advice = `DSH \u5B9E\u5F55\u7B49\u503C \xA5${est30d.toFixed(0)}\uFF0C\u4F46\u63A2\u9488\u663E\u793A\u300C${probeWindowLabel}\u300D\u5DF2\u7528 ${probeUsedPct}%\uFF08\u542B DSH \u4E4B\u5916\u7684\u5171\u4EAB\u6D88\u8017\uFF09`;
    } else if (effectiveUtilPct < 15 && stat.sessionIds.size <= 3) {
      verdict = "underused";
      advice = `\u8FD1 30 \u5929\u51E0\u4E4E\u95F2\u7F6E\uFF08\u5DF2\u7528 ${effectiveUtilPct}%\uFF09\uFF0C\u5EFA\u8BAE\u628A\u90E8\u5206\u89D2\u8272\u5207\u5165\u6B64\u6C60\u6216\u8003\u8651\u964D\u6863`;
    } else if (leverage > 0 && leverage < 0.7 && (probeUsedPct === null || probeUsedPct < 35)) {
      verdict = "underused";
      advice = `\u8FD1 30 \u5929\u7B49\u503C\u4EC5 \xA5${est30d.toFixed(0)}\uFF08${leverage.toFixed(1)}x \u6708\u8D39\uFF09\uFF0C\u5EFA\u8BAE\u63D0\u9AD8\u4F7F\u7528\u7387\u6216\u4E0B\u6708\u964D\u6863`;
    }
    out.push({
      pool: poolId,
      label: meta.label || poolId,
      brandColor: meta.brandColor || "#64748b",
      monthlyFee: fee,
      periodFee: fee,
      equivalentValue: est30d,
      leverage,
      utilizationPct: effectiveUtilPct,
      probeUsedPct,
      probeWindowLabel,
      balanceAmount: null,
      balanceCurrency: null,
      balanceDeltaSpent: null,
      costSource: "estimate",
      priceNote,
      sessions: stat.sessionIds.size,
      totalTokens: stat.totalTokens,
      verdict,
      advice
    });
  }
  return out.sort((a, b) => (a.verdict === "metered" ? 1 : 0) - (b.verdict === "metered" ? 1 : 0) || b.leverage - a.leverage);
}
function getRoleBaseline(role, cfg) {
  const g = cfg ? roleGuardrails(cfg, role) : null;
  const r = role.toLowerCase();
  if (r === "lead") {
    return {
      steps: 8,
      // per turn!
      hardSteps: 22,
      stepUnit: "steps/turn",
      prompt: g?.softContextTokens || 12e4,
      hardPrompt: g?.hardContextTokens || 18e4,
      toolsPerStep: 1.3,
      tokensPerOutput: 1e3
    };
  }
  if (r === "scout" || r === "verifier") {
    return {
      steps: Math.min(20, g?.softSteps || 20),
      hardSteps: g?.hardSteps || 45,
      stepUnit: "steps",
      prompt: Math.min(9e4, g?.softContextTokens || 9e4),
      hardPrompt: g?.hardContextTokens || 16e4,
      toolsPerStep: 2,
      tokensPerOutput: 1200
    };
  }
  if (r === "review" || r === "architect") {
    return {
      steps: g?.softSteps || 25,
      hardSteps: g?.hardSteps || 50,
      stepUnit: "steps",
      prompt: g?.softContextTokens || 11e4,
      hardPrompt: g?.hardContextTokens || 18e4,
      toolsPerStep: 1.6,
      tokensPerOutput: 1100
    };
  }
  if (r === "frontend_quick") {
    return {
      steps: g?.softSteps || 25,
      hardSteps: g?.hardSteps || 50,
      stepUnit: "steps",
      prompt: g?.softContextTokens || 1e5,
      hardPrompt: g?.hardContextTokens || 18e4,
      toolsPerStep: 1.4,
      tokensPerOutput: 700
    };
  }
  if (r === "backend_senior") {
    return {
      steps: g?.softSteps || 55,
      hardSteps: g?.hardSteps || 100,
      stepUnit: "steps",
      prompt: g?.softContextTokens || 14e4,
      hardPrompt: g?.hardContextTokens || 24e4,
      toolsPerStep: 1.5,
      tokensPerOutput: 750
    };
  }
  return {
    steps: g?.softSteps || 42,
    hardSteps: g?.hardSteps || 80,
    stepUnit: "steps",
    prompt: g?.softContextTokens || 125e3,
    hardPrompt: g?.hardContextTokens || 22e4,
    toolsPerStep: 1.5,
    tokensPerOutput: 700
  };
}
function clamp(v, lo, hi) {
  return Math.max(lo, Math.min(hi, v));
}
function computeModelRoleFitness(sessions, cfg) {
  const groups = /* @__PURE__ */ new Map();
  for (const s of sessions) {
    if (!s.role) continue;
    const base = getRoleBaseline(s.role, cfg);
    for (const seg of sessionSegments(s)) {
      if (!seg.model || seg.model === "unknown" || seg.steps < 2) continue;
      const key = `${seg.provider || ""}|${seg.model}|${s.role}`;
      const cur = groups.get(key) || { model: seg.model, provider: seg.provider || "", role: s.role, samples: [] };
      const stepMetric = base.stepUnit === "steps/turn" ? Math.round(seg.steps / Math.max(1, seg.turns) * 10) / 10 : seg.steps;
      cur.samples.push({
        stepMetric,
        rawSteps: seg.steps,
        prompt: seg.avgPromptPerStep,
        peakPrompt: seg.peakPromptTokens || seg.avgPromptPerStep,
        totalTokens: seg.totalTokens,
        weightedTokens: seg.weightedTokens,
        output: seg.output,
        cacheHitPct: seg.cacheHitPct,
        toolSteps: seg.toolSteps,
        toolCalls: seg.toolCalls,
        retries: seg.retries,
        hadAnomaly: s.anomalies.length > 0
      });
      groups.set(key, cur);
    }
  }
  const out = [];
  for (const g of groups.values()) {
    const n = g.samples.length;
    const base = getRoleBaseline(g.role, cfg);
    const p50Steps = Math.round(percentile(g.samples.map((x) => x.stepMetric), 0.5) * 10) / 10;
    const avgSteps = Math.round(g.samples.reduce((a, x) => a + x.rawSteps, 0) / n);
    const p50Prompt = Math.round(percentile(g.samples.map((x) => x.prompt), 0.5));
    const avgPrompt = Math.round(g.samples.reduce((a, x) => a + x.prompt, 0) / n);
    const avgTokens = Math.round(g.samples.reduce((a, x) => a + x.totalTokens, 0) / n);
    const sumToolSteps = g.samples.reduce((a, x) => a + x.toolSteps, 0);
    const sumToolCalls = g.samples.reduce((a, x) => a + x.toolCalls, 0);
    const avgToolsPerStep = sumToolSteps >= 5 ? Math.round(sumToolCalls / sumToolSteps * 100) / 100 : null;
    const avgCacheHitPct = Math.round(g.samples.reduce((a, x) => a + x.cacheHitPct, 0) / n);
    const sumWeighted = g.samples.reduce((a, x) => a + x.weightedTokens, 0);
    const sumOutput = g.samples.reduce((a, x) => a + x.output, 0);
    const tokensPerOutput = sumOutput >= 200 ? Math.round(sumWeighted / sumOutput) : null;
    const unstableCount = g.samples.filter(
      (x) => x.stepMetric > base.hardSteps || x.peakPrompt > base.hardPrompt || x.retries >= 5
    ).length;
    const stableRatePct = Math.round((n - unstableCount) / n * 100);
    const anomalyRatePct = Math.round(g.samples.filter((x) => x.hadAnomaly).length / n * 100);
    const stepRatio = p50Steps / Math.max(1, base.steps);
    const convergence = Math.round(clamp(1 - Math.max(0, stepRatio - 0.9) / 1.5, 0, 1) * 30);
    const parallelism = avgToolsPerStep !== null ? Math.round(clamp((avgToolsPerStep - 0.85) / Math.max(0.4, base.toolsPerStep - 0.85), 0, 1) * 20) : 12;
    const promptRatio = p50Prompt / Math.max(1, base.prompt);
    const ctxPts = clamp(1 - Math.max(0, promptRatio - 0.85) / 1.15, 0, 1) * 12;
    const cachePts = clamp((avgCacheHitPct - 35) / 55, 0, 1) * 8;
    const context = Math.round(ctxPts + cachePts);
    const outputEff = tokensPerOutput !== null ? Math.round(clamp(1 - Math.max(0, tokensPerOutput / base.tokensPerOutput - 0.9) / 2.2, 0, 1) * 15) : 9;
    const stability = Math.round(stableRatePct / 100 * 15);
    const score = clamp(convergence + parallelism + context + outputEff + stability, 0, 100);
    const confidence = n >= 3 ? "high" : "low";
    let verdict;
    if (confidence === "low") verdict = "insufficient";
    else if (score >= 76 && stableRatePct >= 60) verdict = "recommended";
    else if (score >= 54) verdict = "normal";
    else verdict = "caution";
    const issues = [];
    if (stepRatio > 1.35) {
      issues.push(`P50 ${p50Steps}${base.stepUnit === "steps/turn" ? "\u6B65/\u8F6E" : "\u6B65"} \u8D85\u57FA\u7EBF(${base.steps}) ${stepRatio.toFixed(1)}x`);
    }
    if (avgToolsPerStep !== null && avgToolsPerStep < Math.min(1.25, base.toolsPerStep * 0.75)) {
      issues.push(`\u5E76\u884C\u5EA6\u4EC5 ${avgToolsPerStep}x\uFF0C\u504F\u7231\u4E32\u884C\u8C03\u5DE5\u5177`);
    }
    if (promptRatio > 1.25) {
      issues.push(`\u4E0A\u4E0B\u6587 P50 ${Math.round(p50Prompt / 1e3)}K \u8D85\u57FA\u7EBF(${Math.round(base.prompt / 1e3)}K)`);
    }
    if (tokensPerOutput !== null && tokensPerOutput > base.tokensPerOutput * 1.8) {
      issues.push(`\u5355\u4F4D\u4EA7\u51FA\u8017\u80FD\u9AD8\uFF08${tokensPerOutput} \u6709\u6548Token/\u8F93\u51FA\uFF09`);
    }
    if (stableRatePct < 75) {
      issues.push(`\u7A33\u5B9A\u7387\u4EC5 ${stableRatePct}%\uFF08\u6613\u89E6\u7194\u65AD\u6216\u91CD\u8BD5\uFF09`);
    }
    let note;
    if (confidence === "low") {
      note = `\u6837\u672C\u4E0D\u8DB3\uFF08\u4EC5 ${n} \u6B21\uFF09\uFF0C\u5F53\u524D\u53C2\u8003\u5206 ${score}${issues.length ? ` \xB7 ${issues[0]}` : ""}`;
    } else if (verdict === "recommended") {
      note = `\u89D2\u8272\u5951\u5408\u5EA6\u9AD8\uFF08${score} \u5206\uFF09\uFF1AP50 ${p50Steps}${base.stepUnit === "steps/turn" ? "\u6B65/\u8F6E" : "\u6B65"}${avgToolsPerStep ? ` \xB7 \u5E76\u884C ${avgToolsPerStep}x` : ""} \xB7 \u7A33\u5B9A ${stableRatePct}%`;
    } else if (issues.length) {
      note = issues.slice(0, 2).join("\uFF1B");
    } else {
      note = `\u8868\u73B0\u5747\u8861\uFF08${score} \u5206\uFF09\uFF0C\u53EF\u4F5C\u4E3A\u8BE5\u89D2\u8272\u5E38\u89C4\u5907\u9009`;
    }
    out.push({
      model: g.model,
      provider: g.provider,
      role: g.role,
      sessions: n,
      confidence,
      score,
      p50Steps,
      baselineSteps: base.steps,
      stepUnit: base.stepUnit,
      avgSteps,
      avgToolsPerStep,
      baselineToolsPerStep: base.toolsPerStep,
      p50Prompt,
      baselinePrompt: base.prompt,
      avgPrompt,
      cacheHitPct: avgCacheHitPct,
      tokensPerOutput,
      stableRatePct,
      avgTokens,
      anomalyRatePct,
      verdict,
      note,
      breakdown: { convergence, parallelism, context, outputEff, stability }
    });
  }
  return out.sort((a, b) => (b.confidence === "high" ? 1 : 0) - (a.confidence === "high" ? 1 : 0) || b.score - a.score || b.sessions - a.sessions);
}
function buildUsageAnalytics(cfg, {
  home,
  range = "7d",
  dimension = "all",
  target = "",
  project = "",
  metric = "weighted",
  now = /* @__PURE__ */ new Date(),
  sessions: injectedSessions,
  probeSnapshot
} = {}) {
  const all = injectedSessions || scanSessions(cfg, { home });
  const rSpec = RANGES[range] || RANGES["7d"];
  const nowMs = now.getTime();
  const bucketMs = rSpec.bucketMs;
  const currentBucketEnd = Math.ceil(nowMs / bucketMs) * bucketMs;
  const startMs = currentBucketEnd - rSpec.pastBuckets * bucketMs;
  const allSegs = all.flatMap((s) => sessionSegments(s));
  const filteredSegs = allSegs.filter((seg) => {
    if (project && seg.session.project !== project) return false;
    if (dimension === "pool" && target) return seg.pool === target;
    if (dimension === "project" && target) return seg.session.project === target;
    if (dimension === "role" && target) return seg.session.role === target;
    return true;
  });
  const past = Array.from({ length: rSpec.pastBuckets }, (_, i) => {
    const t0 = startMs + i * bucketMs;
    return {
      index: i,
      startMs: t0,
      endMs: t0 + bucketMs,
      label: formatBucketLabel(t0, rSpec.fmt),
      isFuture: false,
      value: 0,
      totalTokens: 0,
      weightedTokens: 0,
      equivalentCost: 0,
      uncachedInput: 0,
      cacheRead: 0,
      output: 0,
      sessions: 0
    };
  });
  let recentCount = 0;
  const recentValues = [];
  const sevenDaysAgo = nowMs - 7 * 864e5;
  for (const seg of filteredSegs) {
    const ts = seg.lastTsMs || seg.session.timestampMs;
    if (ts >= sevenDaysAgo && ts <= nowMs) {
      recentCount++;
      recentValues.push(metricValue(seg, metric));
    }
    if (ts < startMs || ts > currentBucketEnd) continue;
    const idx = Math.min(rSpec.pastBuckets - 1, Math.max(0, Math.floor((ts - startMs) / bucketMs)));
    const b = past[idx];
    b.value += metricValue(seg, metric);
    b.totalTokens += seg.totalTokens;
    b.weightedTokens += seg.weightedTokens;
    b.equivalentCost = Math.round((b.equivalentCost + seg.equivalentCost) * 1e3) / 1e3;
    b.uncachedInput += seg.uncachedInput;
    b.cacheRead += seg.cacheRead;
    b.output += seg.output;
    b.sessions += 1;
  }
  const activeSpanBuckets = Math.max(1, 7 * 864e5 / bucketMs);
  const forecastPerBucket = recentCount / activeSpanBuckets * median(recentValues);
  const confidence = recentCount >= 5 ? "normal" : recentCount > 0 ? "low" : "none";
  const future = Array.from({ length: rSpec.futureBuckets }, (_, i) => {
    const t0 = currentBucketEnd + i * bucketMs;
    const val = metric === "cost" ? Math.round(forecastPerBucket * 1e3) / 1e3 : Math.round(forecastPerBucket);
    return {
      index: rSpec.pastBuckets + i,
      startMs: t0,
      endMs: t0 + bucketMs,
      label: formatBucketLabel(t0, rSpec.fmt),
      isFuture: true,
      value: val,
      predicted: true
    };
  });
  const inRangeSegs = filteredSegs.filter((seg) => (seg.lastTsMs || seg.session.timestampMs) >= startMs);
  const inRangeSessionIds = new Set(inRangeSegs.map((seg) => seg.session.sessionId));
  const inRangeSessions = all.filter((s) => inRangeSessionIds.has(s.sessionId));
  const sumTot = inRangeSegs.reduce((acc, s) => acc + s.totalTokens, 0);
  const sumWeighted = inRangeSegs.reduce((acc, s) => acc + s.weightedTokens, 0);
  const sumCost = Math.round(inRangeSegs.reduce((acc, s) => acc + s.equivalentCost, 0) * 100) / 100;
  const sumInput = inRangeSegs.reduce((acc, s) => acc + s.uncachedInput + s.cacheRead + s.cacheWrite, 0);
  const sumCacheRead = inRangeSegs.reduce((acc, s) => acc + s.cacheRead, 0);
  const sumSteps = inRangeSegs.reduce((acc, s) => acc + s.steps, 0);
  const avgPrompt = sumSteps > 0 ? Math.round(sumInput / sumSteps) : 0;
  const cacheHitPct = sumInput > 0 ? Math.round(sumCacheRead / sumInput * 100) : 0;
  const anomalySessions = inRangeSessions.filter((s) => s.anomalies.length > 0);
  const cashSpend = computeCashSpend(cfg, all, now, home);
  const groupBy = (key) => {
    const map = /* @__PURE__ */ new Map();
    for (const seg of inRangeSegs) {
      const k = key === "pool" ? seg.pool : key === "project" ? seg.session.project : seg.session.role;
      const safeK = k || "unknown";
      const cur = map.get(safeK) || { key: safeK, totalTokens: 0, weightedTokens: 0, equivalentCost: 0, output: 0, steps: 0, sessionIds: /* @__PURE__ */ new Set() };
      cur.totalTokens += seg.totalTokens;
      cur.weightedTokens += seg.weightedTokens;
      cur.equivalentCost = Math.round((cur.equivalentCost + seg.equivalentCost) * 100) / 100;
      cur.output += seg.output;
      cur.steps += seg.steps;
      cur.sessionIds.add(seg.session.sessionId);
      map.set(safeK, cur);
    }
    return [...map.values()].map(({ sessionIds, ...rest }) => ({ ...rest, sessions: sessionIds.size })).sort((a, b) => b.totalTokens - a.totalTokens);
  };
  const breakdowns = {
    byPool: groupBy("pool"),
    byProject: groupBy("project"),
    byRole: groupBy("role")
  };
  const contextHealth = avgPrompt >= 18e4 ? "danger" : avgPrompt >= 12e4 ? "warn" : "ok";
  const roundedForecast = metric === "cost" ? Math.round(forecastPerBucket * 100) / 100 : Math.round(forecastPerBucket);
  return {
    generatedAt: now.toISOString(),
    range,
    dimension,
    target,
    project,
    metric,
    policy: {
      spendMode: cfg.policy.spendMode,
      workflowMode: cfg.policy.workflowMode,
      cashBudget: cfg.policy.cashBudget,
      nightly: cfg.policy.nightly
    },
    cashSpend,
    kpi: {
      sessions: inRangeSessions.length,
      sessionCount: inRangeSessions.length,
      totalTokens: sumTot,
      weightedTokens: sumWeighted,
      equivalentCost: sumCost,
      cacheHitPct,
      avgPromptPerStep: avgPrompt,
      contextHealth,
      steps: sumSteps,
      totalSteps: sumSteps,
      anomalyCount: anomalySessions.length,
      forecastPerBucket: roundedForecast,
      confidence
    },
    forecastMeta: {
      confidence,
      perBucket: roundedForecast,
      recentCount
    },
    series: { past, future },
    breakdown: breakdowns,
    breakdowns,
    dimensions: {
      pools: [...new Set(allSegs.map((s) => s.pool))].sort(),
      projects: [...new Set(all.map((s) => s.project))].sort(),
      roles: [...new Set(all.map((s) => s.role))].sort()
    },
    subscriptionRoi: computeSubscriptionRoi(cfg, all, now, { probeSnapshot, home }),
    modelFitness: computeModelRoleFitness(all, cfg),
    projects: [...new Set(all.map((s) => s.project))].sort(),
    anomalies: anomalySessions.slice(0, 12).map((s) => ({
      sessionId: s.sessionId,
      title: s.title,
      project: s.project,
      task: s.task,
      role: s.role,
      pool: s.pool,
      steps: s.steps,
      totalTokens: s.totalTokens,
      lastPromptTokens: s.lastPromptTokens,
      avgPromptPerStep: s.avgPromptPerStep,
      cacheHitPct: s.cacheHitPct,
      anomalies: s.anomalies,
      updatedAt: s.updatedAt
    })),
    recentSessions: inRangeSessions.slice(0, 25)
  };
}

// src/host/providers/env.ts
import fs8 from "node:fs";
import path8 from "node:path";
function stripQuotes(s) {
  const t = s.trim();
  if (t.length >= 2 && (t[0] === '"' && t.at(-1) === '"' || t[0] === "'" && t.at(-1) === "'")) {
    return t.slice(1, -1);
  }
  return t;
}
function readEnvFile(home) {
  const base = dshHome(home);
  const candidates = [
    path8.join(base, ".env"),
    path8.join(base, "profiles", "desktop", ".env"),
    path8.join(base, "profiles", "web", ".env")
  ];
  const map = {};
  for (const file of candidates) {
    let text;
    try {
      text = fs8.readFileSync(file, "utf8");
    } catch {
      continue;
    }
    for (const raw of text.split(/\r?\n/)) {
      const line = raw.trim();
      if (!line || line.startsWith("#") || !line.includes("=")) continue;
      const idx = line.indexOf("=");
      const key = line.slice(0, idx).trim();
      const val = stripQuotes(line.slice(idx + 1));
      if (key && val && !map[key]) map[key] = val;
    }
  }
  return map;
}
function readDshCredentialsYaml(home) {
  const file = path8.join(dshHome(home), ".credentials.yaml");
  const map = {};
  let text;
  try {
    text = fs8.readFileSync(file, "utf8");
  } catch {
    return map;
  }
  const lines = text.split(/\r?\n/);
  let section = "none";
  let refsIndent = -1;
  let pendingKey = null;
  let recIndent = -1;
  let curRecordName = "";
  for (const raw of lines) {
    const trimmed = raw.trim();
    if (!trimmed || trimmed.startsWith("#")) continue;
    const indent = raw.search(/\S/);
    if (indent === 0) {
      pendingKey = null;
      curRecordName = "";
      if (/^refs:\s*(\{.*\})?$/.test(trimmed)) {
        section = "refs";
        refsIndent = -1;
        const inline = trimmed.slice(5).trim();
        if (inline.startsWith("{") && inline.endsWith("}")) {
          try {
            const obj = JSON.parse(inline);
            for (const [k, v] of Object.entries(obj)) {
              if (typeof v === "string" && v.trim()) map[k] = v.trim();
            }
          } catch {
          }
          section = "none";
        }
        continue;
      }
      if (/^records:\s*$/.test(trimmed)) {
        section = "records";
        recIndent = -1;
        continue;
      }
      section = "none";
      continue;
    }
    if (section === "refs") {
      if (refsIndent === -1) refsIndent = indent;
      if (indent === refsIndent) {
        pendingKey = null;
        const idx = trimmed.indexOf(":");
        if (idx <= 0) continue;
        const k = stripQuotes(trimmed.slice(0, idx));
        const rest = trimmed.slice(idx + 1).trim();
        if (!rest) {
          pendingKey = k;
        } else if (rest.startsWith("{") && rest.endsWith("}")) {
          try {
            const obj = JSON.parse(rest);
            const v = obj?.value ?? obj?.secret ?? obj?.apiKey;
            if (typeof v === "string" && v.trim()) map[k] = v.trim();
          } catch {
          }
        } else {
          const val = stripQuotes(rest);
          if (k && val) map[k] = val;
        }
      } else if (pendingKey && indent > refsIndent) {
        const m = /^(?:value|secret|apiKey|token):\s*(.+)$/.exec(trimmed);
        if (m) {
          const val = stripQuotes(m[1]);
          if (val) map[pendingKey] = val;
          pendingKey = null;
        }
      }
      continue;
    }
    if (section === "records") {
      if (recIndent === -1) recIndent = indent;
      if (indent === recIndent) {
        const idx = trimmed.indexOf(":");
        curRecordName = idx > 0 ? stripQuotes(trimmed.slice(0, idx)) : "";
      } else if (curRecordName && /deepseek/i.test(curRecordName) && !/account|session|oauth/i.test(curRecordName)) {
        const m = /^(?:apiKey|api_key|key|secret|token):\s*(.+)$/.exec(trimmed);
        if (m && !map.DEEPSEEK_API_KEY) {
          const val = stripQuotes(m[1]);
          if (val && val.length >= 8) map.DEEPSEEK_API_KEY = val;
        }
      }
    }
  }
  return map;
}
function readInlineProfileApiKeys(home) {
  const out = {};
  try {
    const providers = readProfileProviders(void 0, home);
    for (const [provName, spec] of Object.entries(providers)) {
      const lit = typeof spec?.apiKey === "string" ? spec.apiKey.trim() : "";
      if (!lit) continue;
      if (typeof spec?.apiKeyEnv === "string" && spec.apiKeyEnv.trim()) {
        out[spec.apiKeyEnv.trim()] = lit;
      }
      out[provName] = lit;
    }
  } catch {
  }
  return out;
}
function resolveSecret(envName, { home, env = process.env } = {}) {
  if (!envName) return null;
  const direct = (env[envName] || "").trim();
  if (direct) return direct;
  const envFileMap = readEnvFile(home);
  if (envFileMap[envName]) return envFileMap[envName];
  const credMap = readDshCredentialsYaml(home);
  if (credMap[envName]) return credMap[envName];
  const inlineMap = readInlineProfileApiKeys(home);
  if (inlineMap[envName]) return inlineMap[envName];
  return null;
}
function maskSecret(value) {
  if (!value) return null;
  if (value.length <= 8) return "****";
  return `${value.slice(0, 4)}\u2026${value.slice(-4)}`;
}
async function fetchJson(url, { headers = {}, method = "GET", body, timeoutMs = 12e3, fetchImpl = globalThis.fetch } = {}) {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  try {
    const res = await fetchImpl(url, {
      method,
      headers: { Accept: "application/json", ...headers },
      ...body !== void 0 ? { body: typeof body === "string" ? body : JSON.stringify(body) } : {},
      signal: controller.signal
    });
    const text = await res.text();
    if (!res.ok) throw new Error(`HTTP ${res.status}: ${text.slice(0, 160)}`);
    try {
      return JSON.parse(text);
    } catch {
      throw new Error(`Invalid JSON response (${text.slice(0, 120)})`);
    }
  } finally {
    clearTimeout(timer);
  }
}

// src/host/providers/adapters/zhipu-glm.ts
var URL = "https://open.bigmodel.cn/api/monitor/usage/quota/limit";
var LABELS = { 3: "5 \u5C0F\u65F6", 6: "\u6BCF\u5468", 5: "\u6BCF\u6708" };
var adapter = {
  id: "zhipu-glm",
  name: "\u667A\u8C31 GLM Coding Plan",
  vendor: "zhipu",
  brandColor: "#3b82f6",
  defaultAuthEnv: "ZAI_CODING_CN_API_KEY",
  description: "\u67E5\u8BE2\u667A\u8C31 GLM Coding Plan 5 \u5C0F\u65F6\u4E0E\u6BCF\u5468\u989D\u5EA6\u7A97\u53E3",
  wallPatterns: ["(?i)(code|error)\\D{0,12}\\b(1308|1310)\\b"],
  async probeQuota({ secret, poolConfig, fetchImpl }) {
    if (!secret) throw new Error(`\u7F3A\u5C11\u5BC6\u94A5\uFF08${poolConfig?.authEnv || this.defaultAuthEnv}\uFF09`);
    const payload = await fetchJson(poolConfig?.probeUrl || URL, {
      headers: { Authorization: `Bearer ${secret}` },
      fetchImpl
    });
    const limits = payload?.data?.limits;
    if (!Array.isArray(limits) || !limits.length) throw new Error("\u54CD\u5E94\u7F3A\u5C11 data.limits");
    const windows = [];
    for (const item of limits) {
      if (!item || typeof item !== "object") continue;
      const used = item.percentage;
      if (typeof used !== "number" || Number.isNaN(used)) continue;
      const unit = Number(item.unit);
      const resetsAt = typeof item.nextResetTime === "number" && Number.isFinite(item.nextResetTime) ? new Date(item.nextResetTime).toISOString() : null;
      windows.push({
        key: String(item.unit ?? windows.length),
        label: LABELS[unit] || `\u7A97\u53E3 ${item.unit}`,
        remaining: Math.max(0, Math.min(1, 1 - used / 100)),
        resetsAt
      });
    }
    if (!windows.length) throw new Error("limits \u4E2D\u65E0\u53EF\u7528\u7A97\u53E3");
    return { windows };
  }
};
var zhipu_glm_default = adapter;

// src/host/providers/adapters/minimax.ts
var URL2 = "https://api.minimax.cn/v1/api/openplatform/coding_plan/remains";
var adapter2 = {
  id: "minimax",
  name: "MiniMax \u8BA2\u9605\u5957\u9910",
  vendor: "minimax",
  brandColor: "#8b5cf6",
  defaultAuthEnv: "MINIMAX_CN_API_KEY",
  description: "\u67E5\u8BE2 MiniMax Coding / Token Plan 5 \u5C0F\u65F6\u4E0E\u6BCF\u5468\u5269\u4F59\u989D\u5EA6",
  wallPatterns: [
    "\u7528\u91CF\u4E0A\u9650",
    "(?i)token\\s?plan.{0,30}(\u4E0A\u9650|limit|exceeded|\u7528\u5C3D)",
    "(?i)\\(2056\\)",
    "\u8D2D\u4E70\u79EF\u5206"
  ],
  async probeQuota({ secret, poolConfig, fetchImpl, now = /* @__PURE__ */ new Date() }) {
    if (!secret) throw new Error(`\u7F3A\u5C11\u5BC6\u94A5\uFF08${poolConfig?.authEnv || this.defaultAuthEnv}\uFF09`);
    const payload = await fetchJson(poolConfig?.probeUrl || URL2, {
      headers: { Authorization: `Bearer ${secret}` },
      fetchImpl
    });
    const rows = payload?.model_remains;
    if (!Array.isArray(rows) || !rows.length) throw new Error("\u54CD\u5E94\u7F3A\u5C11 model_remains");
    const specs = [
      ["interval", "5 \u5C0F\u65F6", "current_interval_remaining_percent", "remains_time"],
      ["weekly", "\u6BCF\u5468", "current_weekly_remaining_percent", "weekly_remains_time"]
    ];
    const windows = [];
    for (const [key, label, pctField, resetField] of specs) {
      const vals = [];
      const resetMs = [];
      for (const row of rows) {
        if (!row || typeof row !== "object") continue;
        const pct = row[pctField];
        if (typeof pct === "number" && Number.isFinite(pct)) vals.push(Math.max(0, Math.min(1, pct / 100)));
        const rem = row[resetField];
        if (typeof rem === "number" && Number.isFinite(rem) && rem > 0) resetMs.push(rem);
      }
      if (!vals.length) continue;
      const resetsAt = resetMs.length ? new Date(now.getTime() + Math.min(...resetMs)).toISOString() : null;
      windows.push({ key, label, remaining: Math.min(...vals), resetsAt });
    }
    if (!windows.length) throw new Error("model_remains \u4E2D\u65E0\u53EF\u7528\u7A97\u53E3");
    return { windows };
  }
};
var minimax_default = adapter2;

// src/host/providers/adapters/opencode-go.ts
var USAGE_URL = "https://opencode.ai/inference/go/v1/usage";
var MODELS_URL = "https://opencode.ai/inference/go/v1/models";
var HEADERS = {
  "x-opencode-plugin": "opencode-console/0.1.16",
  "x-opencode-session": "dsh-opencode-0001",
  "user-agent": "dsh-opencode/1.0"
};
var VENDOR_HINTS = [
  ["deepseek", "deepseek"],
  ["glm", "zhipu"],
  ["minimax", "minimax"],
  ["gpt", "openai"],
  ["claude", "anthropic"],
  ["gemini", "google"],
  ["kimi", "moonshot"],
  ["qwen", "alibaba"],
  ["grok", "xai"]
];
function guessVendor(id) {
  const lower = String(id || "").toLowerCase();
  for (const [hint, vendor] of VENDOR_HINTS) {
    if (lower.includes(hint)) return vendor;
  }
  return "unknown";
}
var adapter3 = {
  id: "opencode-go",
  name: "OpenCode Go",
  vendor: "opencode",
  brandColor: "#10b981",
  defaultAuthEnv: "OPENCODE_CONSOLE_TOKEN",
  description: "\u67E5\u8BE2 OpenCode Go \u8D26\u53F7\u7EA7 5h / \u5468 / \u6708\u9650\u989D\u5E76\u81EA\u52A8\u53D1\u73B0\u53EF\u7528\u6A21\u578B",
  wallPatterns: ["(?i)GoUsageLimitError", "(?i)OpenCode Go usage limit reached"],
  async probeQuota({ secret, poolConfig, fetchImpl }) {
    if (!secret) throw new Error(`\u7F3A\u5C11\u5BC6\u94A5\uFF08${poolConfig?.authEnv || this.defaultAuthEnv}\uFF09`);
    const payload = await fetchJson(poolConfig?.probeUrl || USAGE_URL, {
      headers: { ...HEADERS, Authorization: `Bearer ${secret}` },
      fetchImpl
    });
    const usage = payload?.usage;
    if (!usage || typeof usage !== "object") throw new Error("\u54CD\u5E94\u7F3A\u5C11 usage \u5BF9\u8C61");
    const order = [["rolling", "5 \u5C0F\u65F6"], ["weekly", "\u6BCF\u5468"], ["monthly", "\u6BCF\u6708"]];
    const windows = [];
    for (const [key, label] of order) {
      const w = usage[key];
      if (!w || typeof w !== "object" || typeof w.percent !== "number" || Number.isNaN(w.percent)) continue;
      windows.push({
        key,
        label,
        remaining: Math.max(0, Math.min(1, 1 - w.percent / 100)),
        resetsAt: typeof w.resetsAt === "string" ? w.resetsAt : null
      });
    }
    if (!windows.length) throw new Error("usage \u4E2D\u65E0\u53EF\u7528\u7A97\u53E3");
    return { windows };
  },
  async listModels({ secret, fetchImpl }) {
    if (!secret) return [];
    try {
      const payload = await fetchJson(MODELS_URL, {
        headers: { ...HEADERS, Authorization: `Bearer ${secret}` },
        fetchImpl
      });
      const list = Array.isArray(payload?.data) ? payload.data : [];
      return list.filter((m) => m && typeof m.id === "string").map((m) => ({
        id: m.id,
        name: m.name || m.id,
        provider: "opencode-go",
        vendor: guessVendor(m.id)
      }));
    } catch {
      return [];
    }
  }
};
var opencode_go_default = adapter3;

// src/host/providers/adapters/deepseek.ts
var BALANCE_URL = "https://api.deepseek.com/user/balance";
var adapter4 = {
  id: "deepseek",
  name: "DeepSeek \u5B98\u65B9 API",
  vendor: "deepseek",
  brandColor: "#0ea5e9",
  defaultAuthEnv: "DEEPSEEK_API_KEY",
  metered: true,
  description: "\u67E5\u8BE2 DeepSeek \u5B98\u65B9\u8D26\u6237\u4F59\u989D\uFF08\u6309\u91CF\u515C\u5E95\u6C60\uFF09",
  wallPatterns: ["(?i)insufficient.?balance", "(?i)balance.{0,12}(not enough|insufficient)"],
  async probeQuota({ secret, poolConfig, fetchImpl }) {
    if (!secret) return { windows: [], balance: null, note: "\u672A\u914D\u7F6E\u4F59\u989D\u67E5\u8BE2\u5BC6\u94A5\uFF08\u6309\u91CF\u6C60\u4ECD\u53EF\u76F4\u63A5\u8C03\u7528\uFF09" };
    const payload = await fetchJson(poolConfig?.probeUrl || BALANCE_URL, {
      headers: { Authorization: `Bearer ${secret}` },
      fetchImpl
    });
    const infos = Array.isArray(payload?.balance_infos) ? payload.balance_infos : [];
    const primary = infos.find((b) => b.currency === "CNY") || infos[0];
    const total = primary ? Number(primary.total_balance) : NaN;
    const currency = primary?.currency || "CNY";
    return {
      windows: [],
      balance: Number.isFinite(total) ? { amount: total, currency, available: payload?.is_available !== false } : null
    };
  }
};
var deepseek_default = adapter4;

// src/host/providers/adapters/openrouter.ts
var KEY_URL = "https://openrouter.ai/api/v1/auth/key";
var CREDITS_URL = "https://openrouter.ai/api/v1/credits";
var MODELS_URL2 = "https://openrouter.ai/api/v1/models";
var adapter5 = {
  id: "openrouter",
  name: "OpenRouter",
  vendor: "openrouter",
  brandColor: "#ec4899",
  defaultAuthEnv: "OPENROUTER_API_KEY",
  metered: true,
  description: "\u67E5\u8BE2 OpenRouter Key \u989D\u5EA6/\u5DF2\u7528\u91D1\u989D\uFF08\u517C\u5BB9\u666E\u901A Key \u4E0E\u7BA1\u7406 Key \u4F59\u989D\uFF09\u5E76\u81EA\u52A8\u53D1\u73B0\u6A21\u578B",
  wallPatterns: [
    "(?i)insufficient.?credits?",
    "(?i)key.?limit.?exceeded",
    "(?i)more credits|add credits"
  ],
  async probeQuota({ secret, fetchImpl }) {
    if (!secret) throw new Error("\u7F3A\u5C11 OPENROUTER_API_KEY");
    const headers = { Authorization: `Bearer ${secret}` };
    const keyRes = await fetchJson(KEY_URL, { headers, fetchImpl });
    const d = keyRes?.data || {};
    const usage = Number(d.usage ?? 0);
    const limit = typeof d.limit === "number" && Number.isFinite(d.limit) && d.limit > 0 ? d.limit : null;
    const remainingFromKey = typeof d.limit_remaining === "number" ? d.limit_remaining : limit !== null ? Math.max(0, limit - usage) : null;
    let accountBalance = null;
    try {
      const credRes = await fetchJson(CREDITS_URL, { headers, fetchImpl, timeoutMs: 6e3 });
      const tc = Number(credRes?.data?.total_credits);
      const tu = Number(credRes?.data?.total_usage ?? 0);
      if (Number.isFinite(tc)) accountBalance = Math.max(0, tc - tu);
    } catch {
    }
    const windows = [];
    if (limit !== null && remainingFromKey !== null) {
      windows.push({
        key: "key_limit",
        label: "Key \u989D\u5EA6\u4E0A\u9650",
        remaining: Math.max(0, Math.min(1, remainingFromKey / limit)),
        resetsAt: null
      });
    }
    const effectiveBal = accountBalance !== null ? accountBalance : remainingFromKey;
    const balance = effectiveBal !== null ? { amount: Math.round(effectiveBal * 100) / 100, currency: "USD", available: effectiveBal > 0 } : { amount: Math.round(usage * 100) / 100, currency: "USD", available: true };
    const noteParts = [
      d.is_free_tier ? "Free Tier" : null,
      `\u5DF2\u7528 $${usage.toFixed(2)}`,
      limit !== null ? `Key \u4E0A\u9650 $${limit.toFixed(2)}` : "\u4E0D\u9650 Key \u4E0A\u9650"
    ].filter(Boolean);
    return { windows, balance, note: noteParts.join(" \xB7 ") };
  },
  async listModels({ secret, fetchImpl }) {
    if (!secret) return [];
    try {
      const res = await fetchJson(MODELS_URL2, {
        headers: { Authorization: `Bearer ${secret}` },
        fetchImpl,
        timeoutMs: 8e3
      });
      const list = Array.isArray(res?.data) ? res.data : [];
      const out = [];
      for (const m of list.slice(0, 60)) {
        if (!m?.id) continue;
        const id = String(m.id);
        const vendor = id.includes("/") ? id.split("/")[0] : "openrouter";
        out.push({ id, name: String(m.name || id), provider: "openrouter", vendor });
      }
      return out;
    } catch {
      return [];
    }
  }
};
var openrouter_default = adapter5;

// src/host/providers/adapters/moonshot-kimi.ts
function baseOf(probeUrl) {
  const raw = (probeUrl || "https://api.moonshot.cn/v1").trim().replace(/\/+$/, "");
  return raw.endsWith("/v1") ? raw : `${raw}/v1`;
}
var adapter6 = {
  id: "moonshot-kimi",
  name: "Moonshot / Kimi",
  vendor: "moonshot",
  brandColor: "#6366f1",
  defaultAuthEnv: "MOONSHOT_API_KEY",
  metered: true,
  description: "\u67E5\u8BE2 Moonshot / Kimi \u5B98\u65B9\u8D26\u6237\u4F59\u989D\uFF08\u53EF\u7528/\u73B0\u91D1/\u4EE3\u91D1\u5238\uFF09\u5E76\u81EA\u52A8\u53D1\u73B0\u6A21\u578B",
  wallPatterns: [
    "(?i)exceeded_current_quota_error",
    "(?i)account.?is.?suspended",
    "\u4F59\u989D\u4E0D\u8DB3|\u6B20\u8D39"
  ],
  async probeQuota({ secret, poolConfig, fetchImpl }) {
    if (!secret) throw new Error("\u7F3A\u5C11 MOONSHOT_API_KEY");
    const url = poolConfig?.probeUrl && poolConfig.probeUrl.includes("/balance") ? poolConfig.probeUrl : `${baseOf(poolConfig?.probeUrl)}/users/me/balance`;
    const res = await fetchJson(url, {
      headers: { Authorization: `Bearer ${secret}` },
      fetchImpl
    });
    const d = res?.data || {};
    const avail = Number(d.available_balance ?? 0);
    const cash = Number(d.cash_balance ?? 0);
    const voucher = Number(d.voucher_balance ?? 0);
    const currency = url.includes(".ai/") ? "USD" : "CNY";
    return {
      windows: [],
      balance: {
        amount: Math.round(avail * 100) / 100,
        currency,
        available: avail > 0
      },
      note: `\u53EF\u7528 ${avail.toFixed(2)}\uFF08\u73B0\u91D1 ${cash.toFixed(2)} + \u4EE3\u91D1\u5238 ${voucher.toFixed(2)} ${currency}\uFF09`
    };
  },
  async listModels({ secret, poolConfig, fetchImpl }) {
    if (!secret) return [];
    try {
      const res = await fetchJson(`${baseOf(poolConfig?.probeUrl)}/models`, {
        headers: { Authorization: `Bearer ${secret}` },
        fetchImpl,
        timeoutMs: 8e3
      });
      const list = Array.isArray(res?.data) ? res.data : [];
      const out = [];
      for (const m of list) {
        if (!m?.id) continue;
        out.push({ id: String(m.id), name: String(m.id), provider: "moonshot", vendor: "moonshot" });
      }
      return out;
    } catch {
      return [];
    }
  }
};
var moonshot_kimi_default = adapter6;

// src/host/providers/adapters/siliconflow.ts
var USER_INFO_URL = "https://api.siliconflow.cn/v1/user/info";
var MODELS_URL3 = "https://api.siliconflow.cn/v1/models?type=text&sub_type=chat";
var adapter7 = {
  id: "siliconflow",
  name: "SiliconFlow \u7845\u57FA\u6D41\u52A8",
  vendor: "siliconflow",
  brandColor: "#7c3aed",
  defaultAuthEnv: "SILICONFLOW_API_KEY",
  metered: true,
  description: "\u67E5\u8BE2\u7845\u57FA\u6D41\u52A8\u5B98\u65B9\u8D26\u6237\u603B\u4F59\u989D\uFF08\u8D60\u9001 + \u5145\u503C\uFF09\u5E76\u81EA\u52A8\u53D1\u73B0\u5BF9\u8BDD\u6A21\u578B",
  wallPatterns: [
    "(?i)insufficient.?balance",
    "\u8D26\u6237\u4F59\u989D\u4E0D\u8DB3|\u4F59\u989D\u4E0D\u8DB3"
  ],
  async probeQuota({ secret, poolConfig, fetchImpl }) {
    if (!secret) throw new Error("\u7F3A\u5C11 SILICONFLOW_API_KEY");
    const url = poolConfig?.probeUrl || USER_INFO_URL;
    const res = await fetchJson(url, {
      headers: { Authorization: `Bearer ${secret}` },
      fetchImpl
    });
    const d = res?.data || {};
    const total = Number(d.totalBalance ?? d.balance ?? 0);
    const charge = Number(d.chargeBalance ?? 0);
    const gift = Number(d.balance ?? 0);
    const active = d.status ? String(d.status).toLowerCase() === "normal" : true;
    return {
      windows: [],
      balance: {
        amount: Math.round(total * 100) / 100,
        currency: "CNY",
        available: active && total > 0
      },
      note: `\u603B\u4F59\u989D \xA5${total.toFixed(2)}\uFF08\u5145\u503C \xA5${charge.toFixed(2)} + \u8D60\u9001 \xA5${gift.toFixed(2)}\uFF09`
    };
  },
  async listModels({ secret, fetchImpl }) {
    if (!secret) return [];
    try {
      const res = await fetchJson(MODELS_URL3, {
        headers: { Authorization: `Bearer ${secret}` },
        fetchImpl,
        timeoutMs: 8e3
      });
      const list = Array.isArray(res?.data) ? res.data : [];
      const out = [];
      for (const m of list.slice(0, 60)) {
        if (!m?.id) continue;
        const id = String(m.id);
        const vendor = id.includes("/") ? id.split("/")[0].toLowerCase() : "siliconflow";
        out.push({ id, name: id, provider: "siliconflow", vendor });
      }
      return out;
    } catch {
      return [];
    }
  }
};
var siliconflow_default = adapter7;

// src/host/providers/adapters/new-api.ts
function rootOf(probeUrl) {
  const raw = String(probeUrl || "").trim().replace(/\/+$/, "");
  if (!raw) throw new Error("\u8BF7\u5728\u8D44\u6E90\u6C60\u914D\u7F6E\u4E2D\u586B\u5199\u4E2D\u8F6C\u7AD9\u57FA\u7840\u5730\u5740\uFF08probeUrl\uFF0C\u5982 https://relay.example.com\uFF09");
  return raw.replace(/\/v1(?:\/.*)?$/i, "");
}
var adapter8 = {
  id: "new-api",
  name: "One-API / New-API \u4E2D\u8F6C\u7AD9",
  vendor: "relay",
  brandColor: "#f59e0b",
  defaultAuthEnv: "RELAY_API_KEY",
  metered: true,
  description: "\u9002\u914D\u4EFB\u610F One-API / New-API \u4E2D\u8F6C\u7AD9\uFF1A\u81EA\u52A8\u67E5\u603B\u989D\u5EA6/\u5DF2\u7528\u4F59\u989D\u4E0E /v1/models \u5217\u8868",
  wallPatterns: [
    "(?i)insufficient_user_quota",
    "(?i)quota.?is.?not.?enough",
    "\u4EE4\u724C\u989D\u5EA6\u4E0D\u8DB3|\u7528\u6237\u989D\u5EA6\u4E0D\u8DB3|\u989D\u5EA6\u5DF2\u7528\u5C3D"
  ],
  async probeQuota({ secret, poolConfig, fetchImpl, now = /* @__PURE__ */ new Date() }) {
    if (!secret) throw new Error(`\u7F3A\u5C11 ${poolConfig?.authEnv || "RELAY_API_KEY"}`);
    const origin = rootOf(poolConfig?.probeUrl);
    const headers = { Authorization: `Bearer ${secret}` };
    const sub = await fetchJson(`${origin}/v1/dashboard/billing/subscription`, { headers, fetchImpl });
    const hardLimit = Number(sub?.hard_limit_usd ?? sub?.system_hard_limit_usd ?? 0);
    const endDate = new Date(now.getTime() + 864e5).toISOString().slice(0, 10);
    const startDate = new Date(now.getTime() - 99 * 864e5).toISOString().slice(0, 10);
    let usedUsd = 0;
    try {
      const usage = await fetchJson(
        `${origin}/v1/dashboard/billing/usage?start_date=${startDate}&end_date=${endDate}`,
        { headers, fetchImpl }
      );
      usedUsd = Number(usage?.total_usage ?? 0) / 100;
    } catch {
    }
    const remUsd = Math.max(0, hardLimit - usedUsd);
    const windows = hardLimit > 0 ? [{
      key: "quota",
      label: "\u4E2D\u8F6C\u603B\u989D\u5EA6",
      remaining: Math.max(0, Math.min(1, remUsd / hardLimit)),
      resetsAt: null
    }] : [];
    const currency = poolConfig?.balanceCurrency || "USD";
    return {
      windows,
      balance: {
        amount: Math.round(remUsd * 100) / 100,
        currency,
        available: hardLimit <= 0 || remUsd > 0
      },
      note: hardLimit > 0 ? `\u5269\u4F59 $${remUsd.toFixed(2)} / \u603B\u989D $${hardLimit.toFixed(2)}\uFF08\u5DF2\u7528 $${usedUsd.toFixed(2)}\uFF09` : "\u4E2D\u8F6C\u7AD9\u8FDE\u901A\u6B63\u5E38"
    };
  },
  async listModels({ secret, poolConfig, fetchImpl }) {
    if (!secret || !poolConfig?.probeUrl) return [];
    try {
      const origin = rootOf(poolConfig.probeUrl);
      const res = await fetchJson(`${origin}/v1/models`, {
        headers: { Authorization: `Bearer ${secret}` },
        fetchImpl,
        timeoutMs: 8e3
      });
      const list = Array.isArray(res?.data) ? res.data : [];
      const out = [];
      for (const m of list.slice(0, 60)) {
        if (!m?.id) continue;
        const id = String(m.id);
        out.push({ id, name: id, provider: poolConfig.vendor || "relay", vendor: poolConfig.vendor || "relay" });
      }
      return out;
    } catch {
      return [];
    }
  }
};
var new_api_default = adapter8;

// src/host/providers/adapters/openai-compat.ts
function modelsEndpoint(probeUrl) {
  const raw = String(probeUrl || "").trim().replace(/\/+$/, "");
  if (!raw) throw new Error("\u8BF7\u586B\u5199\u517C\u5BB9\u63A5\u53E3\u57FA\u7840\u5730\u5740\uFF08probeUrl\uFF0C\u5982 https://api.openai.com/v1\uFF09");
  if (raw.endsWith("/models")) return raw;
  return `${raw}/models`;
}
var adapter9 = {
  id: "openai-compat",
  name: "OpenAI \u517C\u5BB9\u7AD9\uFF08OpenAI / \u767E\u70BC / \u706B\u5C71 / Gemini \u7B49\uFF09",
  vendor: "openai",
  brandColor: "#10b981",
  defaultAuthEnv: "OPENAI_API_KEY",
  metered: false,
  description: "\u901A\u8FC7 /models \u9A8C\u8BC1 Key \u8FDE\u901A\u6027\u3001\u81EA\u52A8\u53D1\u73B0\u6A21\u578B\u3001\u63D0\u53D6\u901F\u7387\u9650\u5236\u54CD\u5E94\u5934\uFF0C\u5E76\u5185\u7F6E\u591A\u5382\u8017\u5C3D\u8BC6\u522B\u89C4\u5219",
  wallPatterns: [
    "(?i)insufficient_quota",
    "(?i)credit.?balance.?is.?too.?low",
    "(?i)RESOURCE_EXHAUSTED",
    "(?i)Arrearage|AccountOverdueError|AllocationQuota",
    "(?i)billing_not_active|exceeded your current quota"
  ],
  async probeQuota({ secret, poolConfig, fetchImpl = globalThis.fetch }) {
    if (!secret) throw new Error(`\u7F3A\u5C11 ${poolConfig?.authEnv || "API Key"}`);
    const url = modelsEndpoint(poolConfig?.probeUrl);
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), 12e3);
    try {
      const res = await fetchImpl(url, {
        headers: { Accept: "application/json", Authorization: `Bearer ${secret}` },
        signal: controller.signal
      });
      if (!res.ok) {
        const txt = await res.text().catch(() => "");
        throw new Error(`HTTP ${res.status}: ${txt.slice(0, 140)}`);
      }
      const data = await res.json().catch(() => ({}));
      const count = Array.isArray(data?.data) ? data.data.length : 0;
      const windows = [];
      const remReq = Number(res.headers?.get?.("x-ratelimit-remaining-requests"));
      const limReq = Number(res.headers?.get?.("x-ratelimit-limit-requests"));
      if (Number.isFinite(remReq) && Number.isFinite(limReq) && limReq > 0) {
        windows.push({
          key: "rpm",
          label: "\u8BF7\u6C42\u901F\u7387\u7A97\u53E3",
          remaining: Math.max(0, Math.min(1, remReq / limReq)),
          resetsAt: null
        });
      }
      const remTok = Number(res.headers?.get?.("x-ratelimit-remaining-tokens"));
      const limTok = Number(res.headers?.get?.("x-ratelimit-limit-tokens"));
      if (Number.isFinite(remTok) && Number.isFinite(limTok) && limTok > 0) {
        windows.push({
          key: "tpm",
          label: "Token \u901F\u7387\u7A97\u53E3",
          remaining: Math.max(0, Math.min(1, remTok / limTok)),
          resetsAt: null
        });
      }
      return {
        windows,
        balance: null,
        note: count > 0 ? `Key \u8FDE\u901A\u6B63\u5E38\uFF08\u53D1\u73B0 ${count} \u4E2A\u6A21\u578B\uFF09` : "Key \u8FDE\u901A\u6B63\u5E38"
      };
    } finally {
      clearTimeout(timer);
    }
  },
  async listModels({ secret, poolConfig, fetchImpl = globalThis.fetch }) {
    if (!secret || !poolConfig?.probeUrl) return [];
    try {
      const res = await fetchImpl(modelsEndpoint(poolConfig.probeUrl), {
        headers: { Accept: "application/json", Authorization: `Bearer ${secret}` }
      });
      if (!res.ok) return [];
      const data = await res.json();
      const list = Array.isArray(data?.data) ? data.data : [];
      const vendor = poolConfig.vendor || "openai";
      const out = [];
      for (const m of list.slice(0, 60)) {
        if (!m?.id) continue;
        out.push({ id: String(m.id), name: String(m.id), provider: vendor, vendor });
      }
      return out;
    } catch {
      return [];
    }
  }
};
var openai_compat_default = adapter9;

// src/host/providers/adapters/generic-http.ts
function getPath(obj, dotted) {
  if (!dotted || typeof dotted !== "string") return void 0;
  let cur = obj;
  for (const part of dotted.split(".")) {
    if (cur === null || cur === void 0) return void 0;
    cur = cur[part];
  }
  return cur;
}
function normalizeReset(val, now) {
  if (val === null || val === void 0 || val === "") return null;
  if (typeof val === "number" && Number.isFinite(val)) {
    if (val > 1e12) return new Date(val).toISOString();
    if (val > 1e9) return new Date(val * 1e3).toISOString();
    if (val > 0) return new Date(now.getTime() + val * 1e3).toISOString();
    return null;
  }
  if (typeof val === "string") {
    const d = new Date(val);
    return Number.isNaN(d.getTime()) ? val : d.toISOString();
  }
  return null;
}
var adapter10 = {
  id: "generic-http",
  name: "\u901A\u7528 HTTP \u8BA2\u9605\u63A2\u9488\uFF08\u96F6\u4EE3\u7801\uFF09",
  vendor: "custom",
  brandColor: "#f59e0b",
  defaultAuthEnv: "",
  description: "\u901A\u8FC7\u58F0\u660E URL \u4E0E JSON \u5B57\u6BB5\u8DEF\u5F84\u63A5\u5165\u4EFB\u610F\u7B2C\u4E09\u65B9\u8BA2\u9605/\u4E2D\u8F6C\u7AD9\uFF0C\u65E0\u9700\u7F16\u5199\u4EE3\u7801",
  wallPatterns: [],
  async probeQuota({ secret, poolConfig = {}, fetchImpl, now = /* @__PURE__ */ new Date() }) {
    const url = poolConfig.probeUrl;
    if (!url) throw new Error("generic-http \u9700\u8981\u914D\u7F6E probeUrl");
    const headers = { ...poolConfig.headers || {} };
    if (secret) {
      const hName = poolConfig.authHeader || "Authorization";
      const prefix = poolConfig.authPrefix !== void 0 ? poolConfig.authPrefix : "Bearer ";
      headers[hName] = `${prefix}${secret}`;
    }
    const payload = await fetchJson(url, {
      method: poolConfig.method || "GET",
      headers,
      body: poolConfig.body,
      fetchImpl
    });
    const windows = [];
    for (const spec of Array.isArray(poolConfig.windows) ? poolConfig.windows : []) {
      let remaining = null;
      if (spec.remainingFractionPath) {
        const v = Number(getPath(payload, spec.remainingFractionPath));
        if (Number.isFinite(v)) remaining = v;
      } else if (spec.remainingPercentPath) {
        const v = Number(getPath(payload, spec.remainingPercentPath));
        if (Number.isFinite(v)) remaining = v / 100;
      } else if (spec.usedPercentPath) {
        const v = Number(getPath(payload, spec.usedPercentPath));
        if (Number.isFinite(v)) remaining = 1 - v / 100;
      } else if (spec.usedPath && spec.limitPath) {
        const used = Number(getPath(payload, spec.usedPath));
        const limit = Number(getPath(payload, spec.limitPath));
        if (Number.isFinite(used) && Number.isFinite(limit) && limit > 0) remaining = 1 - used / limit;
      } else if (spec.remainingPath && spec.limitPath) {
        const rem = Number(getPath(payload, spec.remainingPath));
        const limit = Number(getPath(payload, spec.limitPath));
        if (Number.isFinite(rem) && Number.isFinite(limit) && limit > 0) remaining = rem / limit;
      }
      if (remaining === null) continue;
      windows.push({
        key: String(spec.key || `w${windows.length}`),
        label: String(spec.label || spec.key || "\u989D\u5EA6"),
        remaining: Math.max(0, Math.min(1, remaining)),
        resetsAt: normalizeReset(getPath(payload, spec.resetPath), now)
      });
    }
    let balance = null;
    if (poolConfig.balancePath) {
      const amt = Number(getPath(payload, poolConfig.balancePath));
      if (Number.isFinite(amt)) {
        balance = { amount: amt, currency: poolConfig.balanceCurrency || "USD", available: amt > 0 };
      }
    }
    return { windows, balance };
  }
};
var generic_http_default = adapter10;

// src/host/providers/adapters/command.ts
import { exec } from "node:child_process";
var adapter11 = {
  id: "command",
  name: "\u81EA\u5B9A\u4E49\u547D\u4EE4\u811A\u672C\u63A2\u9488",
  vendor: "custom",
  brandColor: "#64748b",
  defaultAuthEnv: "",
  description: "\u8C03\u7528\u81EA\u5B9A\u4E49\u811A\u672C\uFF08\u8FD4\u56DE JSON windows \u6216 0~1 \u5C0F\u6570\uFF09\u67E5\u8BE2\u4EFB\u610F\u79C1\u6709\u989D\u5EA6",
  wallPatterns: [],
  async probeQuota({ poolConfig = {}, home }) {
    const raw = poolConfig.probeCommand;
    if (!raw) throw new Error("command \u9002\u914D\u5668\u9700\u8981\u914D\u7F6E probeCommand");
    const cmd2 = String(raw).replaceAll("{kit}", KIT_ROOT);
    const stdout = await new Promise((resolve, reject) => {
      exec(cmd2, {
        timeout: 2e4,
        maxBuffer: 1024 * 1024,
        windowsHide: true,
        env: { ...process.env, DSH_HOME: dshHome(home) }
      }, (err, out, stderr) => {
        if (err) reject(new Error((stderr || err.message || "\u547D\u4EE4\u6267\u884C\u5931\u8D25").trim().slice(0, 180)));
        else resolve(String(out || "").trim());
      });
    });
    if (stdout.startsWith("{")) {
      const parsed = JSON.parse(stdout);
      return { windows: Array.isArray(parsed.windows) ? parsed.windows : [], balance: parsed.balance || null };
    }
    const last = Number(stdout.split(/\s+/).at(-1));
    if (!Number.isFinite(last) || last < 0 || last > 1) {
      throw new Error(`\u547D\u4EE4\u8F93\u51FA\u65E0\u6CD5\u89E3\u6790\u4E3A 0..1 \u5C0F\u6570\uFF1A${stdout.slice(0, 80)}`);
    }
    return { windows: [{ key: "default", label: "\u989D\u5EA6", remaining: last, resetsAt: null }] };
  }
};
var command_default = adapter11;

// src/host/providers/registry.ts
var BUILTINS = [
  zhipu_glm_default,
  minimax_default,
  opencode_go_default,
  deepseek_default,
  openrouter_default,
  moonshot_kimi_default,
  siliconflow_default,
  new_api_default,
  openai_compat_default,
  generic_http_default,
  command_default
];
function userProvidersDir(home) {
  return path9.join(devteamDir(home), "providers");
}
async function loadAdapters({ home } = {}) {
  const map = /* @__PURE__ */ new Map();
  for (const a of BUILTINS) map.set(a.id, { ...a, builtin: true });
  const dir = userProvidersDir(home);
  if (fs9.existsSync(dir)) {
    let entries = [];
    try {
      entries = fs9.readdirSync(dir);
    } catch {
      entries = [];
    }
    for (const file of entries) {
      if (!/\.(?:js|mjs|ts|mts)$/.test(file) || file.endsWith(".d.ts")) continue;
      const full = path9.join(dir, file);
      try {
        const stat = fs9.statSync(full);
        const mod = await import(`${pathToFileURL(full).href}?t=${Math.trunc(stat.mtimeMs)}`);
        const adapter12 = mod?.default || mod;
        if (adapter12 && typeof adapter12.id === "string" && typeof adapter12.probeQuota === "function") {
          map.set(adapter12.id, { ...adapter12, builtin: false, sourceFile: full });
        }
      } catch {
      }
    }
  }
  return map;
}
async function probeOnePool(poolId, poolConfig, { adapters, home, fetchImpl, now = /* @__PURE__ */ new Date() } = {}) {
  const all = adapters || await loadAdapters({ home });
  const adapterId = poolConfig?.adapter || (poolConfig?.probeCommand ? "command" : null);
  const adapter12 = adapterId ? all.get(adapterId) : null;
  const authEnv = poolConfig?.authEnv || adapter12?.defaultAuthEnv || "";
  const secret = authEnv ? resolveSecret(authEnv, { home }) : null;
  if (!adapter12) {
    return {
      pool: poolId,
      adapter: adapterId,
      hasProbe: false,
      authConfigured: Boolean(secret),
      authHint: maskSecret(secret),
      windows: [],
      binding: null,
      balance: null,
      models: [],
      error: null,
      checkedAt: fmtLocal(now)
    };
  }
  let windows = [];
  let balance = null;
  let note = null;
  let error = null;
  let discoveredModels = [];
  try {
    const res = await adapter12.probeQuota({ secret, poolConfig, home, fetchImpl, now });
    windows = Array.isArray(res?.windows) ? res.windows : [];
    balance = res?.balance ?? null;
    note = res?.note ?? null;
  } catch (e) {
    error = String(e?.message || e);
  }
  if (typeof adapter12.listModels === "function") {
    try {
      discoveredModels = await adapter12.listModels({ secret, poolConfig, home, fetchImpl, now });
    } catch {
      discoveredModels = [];
    }
  }
  return {
    pool: poolId,
    adapter: adapter12.id,
    hasProbe: true,
    authConfigured: Boolean(secret),
    authHint: maskSecret(secret),
    windows,
    binding: bindingWindow(windows),
    balance,
    note,
    models: discoveredModels,
    error,
    checkedAt: fmtLocal(now)
  };
}
function collectPoolModels(cfg, poolId, profileProviders, discoveredModels) {
  const configuredKeys = /* @__PURE__ */ new Set();
  const poolProviderNames = /* @__PURE__ */ new Set();
  for (const [chName, ch] of Object.entries(cfg.channels || {})) {
    if (poolOf(cfg, chName) !== poolId) continue;
    const prov = String(ch.provider || "");
    if (prov) poolProviderNames.add(prov);
    const bare = ch.model?.startsWith(prov + "/") ? ch.model.slice(prov.length + 1) : ch.model;
    configuredKeys.add(`${prov}|${bare}`);
  }
  const out = [];
  const seen = /* @__PURE__ */ new Set();
  const push = (m) => {
    const bare = m.id.startsWith(m.provider + "/") ? m.id.slice(m.provider.length + 1) : m.id;
    const key = `${m.provider}|${bare}`;
    if (seen.has(key)) return;
    seen.add(key);
    out.push({
      id: bare,
      name: m.name || bare,
      provider: m.provider,
      vendor: m.vendor || "unknown",
      configured: configuredKeys.has(key)
    });
  };
  for (const m of discoveredModels || []) push(m);
  for (const prov of poolProviderNames) {
    for (const m of profileProviders?.[prov]?.models || []) {
      if (m?.id) push({ id: m.id, name: m.name || m.id, provider: prov, vendor: m.vendor || cfg.pools?.[poolId]?.vendor });
    }
  }
  for (const [chName, ch] of Object.entries(cfg.channels || {})) {
    if (poolOf(cfg, chName) !== poolId) continue;
    push({ id: ch.model, name: ch.model, provider: ch.provider, vendor: ch.vendor });
  }
  return out;
}
async function probeAllPools(cfg, { home, fetchImpl, persist = true, now = /* @__PURE__ */ new Date() } = {}) {
  const adapters = await loadAdapters({ home });
  const profileProviders = readProfileProviders(cfg, home);
  const declared = Object.keys(cfg.pools || {});
  const extra = [...new Set(Object.keys(cfg.channels || {}).map((c) => poolOf(cfg, c)))].filter((p) => !declared.includes(p));
  const poolIds = [...declared, ...extra];
  const settled = await Promise.allSettled(
    poolIds.map((pid) => probeOnePool(pid, cfg.pools?.[pid] || {}, { adapters, home, fetchImpl, now }))
  );
  const pools = {};
  for (let i = 0; i < poolIds.length; i++) {
    const pid = poolIds[i];
    const r = settled[i];
    const entry = r.status === "fulfilled" ? r.value : { pool: pid, hasProbe: true, windows: [], binding: null, balance: null, models: [], error: String(r.reason), checkedAt: fmtLocal(now) };
    entry.models = collectPoolModels(cfg, pid, profileProviders, entry.models);
    pools[pid] = entry;
  }
  const snapshot = { checkedAt: fmtLocal(now), pools };
  if (persist) {
    try {
      saveProbeSnapshot(snapshot, home);
    } catch {
    }
    try {
      recordBalanceSnapshots(snapshot, home, now);
    } catch {
    }
  }
  return snapshot;
}

// src/host/providers/discover.ts
var DEFAULT_ERROR_PATTERNS = {
  config: [
    "dsh: (AUTH|INVALID_CREDENTIAL|MISSING_CREDENTIAL|UNKNOWN_MODEL|MODEL_UNSUPPORTED|NO_ADAPTER|INVALID_CONFIG|ACCOUNT_TOKEN_INVALID|ACCOUNT_SIGN_IN_REQUIRED):",
    "(?i)(status|http|code|error)\\D{0,12}\\b401\\b",
    "(?i)invalid.{0,10}api.?key",
    "(?i)(code|error)\\D{0,12}\\b(1113|1311|1309)\\b",
    "(?i)(unknown|unsupported) model|model.{0,20}not found"
  ],
  wall: [
    "dsh: (QUOTA|ACCOUNT_QUOTA|HTTP_402):",
    "(?i)(code|error)\\D{0,12}\\b(1308|1310)\\b",
    "(?i)(status|http|code|error)\\D{0,12}\\b402\\b",
    "(?i)insufficient.{0,12}(credit|balance|quota)",
    "(?i)usage limit|quota.{0,12}(exceeded|exhausted|reached)",
    "\u989D\u5EA6.{0,6}(\u7528\u5C3D|\u7528\u5B8C|\u4E0D\u8DB3|\u8017\u5C3D)|\u4F59\u989D\u4E0D\u8DB3",
    "\u7528\u91CF\u4E0A\u9650",
    "(?i)token\\s?plan.{0,30}(\u4E0A\u9650|limit|exceeded|\u7528\u5C3D)",
    "(?i)\u8D2D\u4E70\u79EF\u5206|\u5347\u7EA7.{0,8}\u5957\u9910"
  ],
  blip: [
    "dsh: (RATE_LIMIT|SERVER|TIMEOUT|TRANSPORT|EMPTY_RESPONSE|STREAM_CLOSED):",
    "(?i)(code|error)\\D{0,12}\\b(1302|1305)\\b",
    "(?i)(status|http|code|error)\\D{0,12}\\b(429|5\\d\\d)\\b",
    "(?i)rate.?limit|overloaded|timed? ?out|ECONNRESET|ETIMEDOUT|socket hang up"
  ]
};
var PALETTE = ["#3b82f6", "#8b5cf6", "#10b981", "#0ea5e9", "#f59e0b", "#ec4899", "#6366f1", "#14b8a6"];
function hashColor(id) {
  let h = 0;
  for (let i = 0; i < id.length; i++) h = (h << 5) - h + id.charCodeAt(i) | 0;
  return PALETTE[Math.abs(h) % PALETTE.length];
}
function slug(raw) {
  return String(raw || "").toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-+|-+$/g, "").slice(0, 42) || "model";
}
function classifyProvider(provider, baseURL = "", apiKeyEnv = "") {
  const hint = `${provider} ${baseURL} ${apiKeyEnv}`.toLowerCase();
  if (hint.includes("zai-coding") || hint.includes("zhipu") || hint.includes("bigmodel")) {
    return {
      poolId: "glm-plan",
      label: "\u667A\u8C31 GLM \u5957\u9910",
      vendor: "zhipu",
      adapter: "zhipu-glm",
      authEnv: apiKeyEnv || "ZAI_CODING_CN_API_KEY",
      brandColor: "#3b82f6",
      metered: false,
      monthlyFee: 100,
      monthlyTokens: 5e7,
      note: "\u4ECE DSH \u81EA\u52A8\u53D1\u73B0\uFF08\u652F\u6301 5 \u5C0F\u65F6\u4E0E\u6BCF\u5468\u989D\u5EA6\u63A2\u9488\uFF09"
    };
  }
  if (hint.includes("minimax")) {
    return {
      poolId: "minimax-plan",
      label: "MiniMax \u5957\u9910",
      vendor: "minimax",
      adapter: "minimax",
      authEnv: apiKeyEnv || "MINIMAX_CN_API_KEY",
      brandColor: "#8b5cf6",
      metered: false,
      monthlyFee: 80,
      monthlyTokens: 5e7,
      note: "\u4ECE DSH \u81EA\u52A8\u53D1\u73B0\uFF08\u504F\u524D\u7AEF\uFF0C\u652F\u6301 5 \u5C0F\u65F6\u4E0E\u6BCF\u5468\u989D\u5EA6\u63A2\u9488\uFF09"
    };
  }
  if (hint.includes("opencode")) {
    return {
      poolId: "opencode-go",
      label: "OpenCode Go",
      vendor: "opencode",
      adapter: "opencode-go",
      authEnv: apiKeyEnv || "OPENCODE_CONSOLE_TOKEN",
      brandColor: "#10b981",
      metered: false,
      monthlyFee: 140,
      monthlyTokens: 8e7,
      note: "\u4ECE DSH \u81EA\u52A8\u53D1\u73B0\uFF08\u8D26\u53F7\u7EA7\u5171\u4EAB\uFF1A5h/\u5468/\u6708\u63A2\u9488 + \u52A8\u6001\u6A21\u578B\u53D1\u73B0\uFF09"
    };
  }
  if (provider === "deepseek-official" || hint.includes("deepseek")) {
    return {
      poolId: "deepseek-api",
      label: provider === "deepseek-official" ? "DeepSeek \u5B98\u65B9" : "DeepSeek \u6309\u91CF",
      vendor: "deepseek",
      adapter: "deepseek",
      authEnv: apiKeyEnv || "DEEPSEEK_API_KEY",
      brandColor: "#0ea5e9",
      metered: true,
      note: "\u4ECE DSH \u81EA\u52A8\u53D1\u73B0\uFF08\u652F\u6301\u5B98\u65B9\u4F59\u989D\u63A2\u9488\uFF0C\u6309\u91CF\u515C\u5E95\uFF09"
    };
  }
  if (hint.includes("openrouter")) {
    return {
      poolId: slug(provider),
      label: `OpenRouter (${provider})`,
      vendor: "openrouter",
      adapter: "openrouter",
      authEnv: apiKeyEnv || "OPENROUTER_API_KEY",
      brandColor: "#ec4899",
      metered: true,
      note: "\u4ECE DSH \u81EA\u52A8\u53D1\u73B0\uFF08\u652F\u6301 OpenRouter \u989D\u5EA6/\u4F59\u989D\u63A2\u9488\u4E0E\u6A21\u578B\u53D1\u73B0\uFF09"
    };
  }
  if (hint.includes("moonshot") || hint.includes("kimi")) {
    return {
      poolId: slug(provider),
      label: `Moonshot Kimi (${provider})`,
      vendor: "moonshot",
      adapter: "moonshot-kimi",
      ...baseURL ? { probeUrl: baseURL } : {},
      authEnv: apiKeyEnv || "MOONSHOT_API_KEY",
      brandColor: "#6366f1",
      metered: true,
      note: "\u4ECE DSH \u81EA\u52A8\u53D1\u73B0\uFF08\u652F\u6301 Moonshot \u5B98\u65B9\u4F59\u989D\u63A2\u9488\u4E0E\u6A21\u578B\u53D1\u73B0\uFF09"
    };
  }
  if (hint.includes("siliconflow")) {
    return {
      poolId: slug(provider),
      label: `SiliconFlow \u7845\u57FA\u6D41\u52A8 (${provider})`,
      vendor: "siliconflow",
      adapter: "siliconflow",
      authEnv: apiKeyEnv || "SILICONFLOW_API_KEY",
      brandColor: "#7c3aed",
      metered: true,
      note: "\u4ECE DSH \u81EA\u52A8\u53D1\u73B0\uFF08\u652F\u6301\u7845\u57FA\u6D41\u52A8\u4F59\u989D\u63A2\u9488\u4E0E\u6A21\u578B\u53D1\u73B0\uFF09"
    };
  }
  if (hint.includes("oneapi") || hint.includes("one-api") || hint.includes("newapi") || hint.includes("new-api") || hint.includes("voapi") || hint.includes("relay")) {
    return {
      poolId: slug(provider),
      label: `\u4E2D\u8F6C\u7AD9 (${provider})`,
      vendor: slug(provider),
      adapter: "new-api",
      ...baseURL ? { probeUrl: baseURL } : {},
      authEnv: apiKeyEnv || void 0,
      brandColor: "#f59e0b",
      metered: true,
      note: "\u4ECE DSH \u81EA\u52A8\u53D1\u73B0\uFF08\u5DF2\u7ED1\u5B9A One-API / New-API \u4F59\u989D\u4E0E\u6A21\u578B\u63A2\u9488\uFF09"
    };
  }
  if (hint.includes("anthropic") || hint.includes("claude")) {
    return {
      poolId: slug(provider),
      label: `Anthropic (${provider})`,
      vendor: "anthropic",
      ...baseURL ? { adapter: "openai-compat", probeUrl: baseURL } : {},
      authEnv: apiKeyEnv || "ANTHROPIC_API_KEY",
      brandColor: "#d97706",
      metered: false,
      note: "\u4ECE DSH \u81EA\u52A8\u53D1\u73B0\uFF08\u652F\u6301\u8017\u5C3D\u8BC6\u522B\u4E0E\u81EA\u52A8\u6545\u969C\u8F6C\u79FB\uFF09"
    };
  }
  if (hint.includes("openai") || hint.includes("codex")) {
    return {
      poolId: slug(provider),
      label: `OpenAI (${provider})`,
      vendor: "openai",
      adapter: "openai-compat",
      probeUrl: baseURL || "https://api.openai.com/v1",
      authEnv: apiKeyEnv || "OPENAI_API_KEY",
      brandColor: "#10b981",
      metered: false,
      note: "\u4ECE DSH \u81EA\u52A8\u53D1\u73B0\uFF08\u652F\u6301 /models \u63A2\u6D3B\u3001\u901F\u7387\u5934\u8BFB\u53D6\u4E0E\u6A21\u578B\u53D1\u73B0\uFF09"
    };
  }
  if (hint.includes("gemini") || hint.includes("generativelanguage") || hint.includes("google")) {
    return {
      poolId: slug(provider),
      label: `Google Gemini (${provider})`,
      vendor: "google",
      adapter: "openai-compat",
      probeUrl: baseURL || "https://generativelanguage.googleapis.com/v1beta/openai",
      authEnv: apiKeyEnv || "GEMINI_API_KEY",
      brandColor: "#4285f4",
      metered: false,
      note: "\u4ECE DSH \u81EA\u52A8\u53D1\u73B0\uFF08\u652F\u6301 Gemini OpenAI \u517C\u5BB9\u7AEF\u70B9\u63A2\u6D3B\u4E0E\u6A21\u578B\u53D1\u73B0\uFF09"
    };
  }
  if (hint.includes("dashscope") || hint.includes("aliyun") || hint.includes("bailian") || hint.includes("qwen")) {
    return {
      poolId: slug(provider),
      label: `\u963F\u91CC\u767E\u70BC / Qwen (${provider})`,
      vendor: "alibaba",
      adapter: "openai-compat",
      probeUrl: baseURL || "https://dashscope.aliyuncs.com/compatible-mode/v1",
      authEnv: apiKeyEnv || "DASHSCOPE_API_KEY",
      brandColor: "#f97316",
      metered: false,
      note: "\u4ECE DSH \u81EA\u52A8\u53D1\u73B0\uFF08\u652F\u6301\u767E\u70BC\u517C\u5BB9\u7AEF\u70B9\u63A2\u6D3B\u4E0E\u6B20\u8D39/\u9650\u6D41\u8BC6\u522B\uFF09"
    };
  }
  if (hint.includes("volces") || hint.includes("volcengine") || hint.includes("ark.") || hint.includes("doubao")) {
    return {
      poolId: slug(provider),
      label: `\u706B\u5C71\u65B9\u821F / \u8C46\u5305 (${provider})`,
      vendor: "bytedance",
      adapter: "openai-compat",
      probeUrl: baseURL || "https://ark.cn-beijing.volces.com/api/v3",
      authEnv: apiKeyEnv || "ARK_API_KEY",
      brandColor: "#0284c7",
      metered: false,
      note: "\u4ECE DSH \u81EA\u52A8\u53D1\u73B0\uFF08\u652F\u6301\u706B\u5C71\u65B9\u821F\u63A2\u6D3B\u4E0E\u6A21\u578B\u53D1\u73B0\uFF09"
    };
  }
  if (hint.includes("groq") || hint.includes("together") || hint.includes("x.ai") || hint.includes("grok")) {
    return {
      poolId: slug(provider),
      label: provider,
      vendor: slug(provider),
      adapter: "openai-compat",
      ...baseURL ? { probeUrl: baseURL } : {},
      authEnv: apiKeyEnv || void 0,
      brandColor: hashColor(provider),
      metered: false,
      note: "\u4ECE DSH \u81EA\u52A8\u53D1\u73B0\uFF08\u652F\u6301 OpenAI \u517C\u5BB9\u63A2\u6D3B\u4E0E\u901F\u7387\u5934\u89E3\u6790\uFF09"
    };
  }
  return {
    poolId: slug(provider),
    label: provider,
    vendor: slug(provider),
    ...baseURL ? { adapter: "openai-compat", probeUrl: baseURL } : {},
    authEnv: apiKeyEnv || void 0,
    brandColor: hashColor(provider),
    metered: false,
    note: baseURL ? "\u4ECE DSH \u81EA\u52A8\u53D1\u73B0\uFF08\u5DF2\u81EA\u52A8\u6302\u8F7D\u517C\u5BB9\u63A2\u6D3B\uFF0C\u53EF\u6309\u9700\u5207\u4E3A new-api \u6216 generic-http\uFF09" : "\u4ECE DSH \u81EA\u52A8\u53D1\u73B0\u7684\u81EA\u5B9A\u4E49\u4F9B\u5E94\u5546"
  };
}
function inferModelVendor(modelId, fallbackVendor) {
  const m = modelId.toLowerCase();
  if (m.includes("glm")) return "zhipu";
  if (m.includes("minimax")) return "minimax";
  if (m.includes("deepseek")) return "deepseek";
  if (m.includes("claude")) return "anthropic";
  if (m.includes("gpt") || m.includes("o1") || m.includes("o3") || m.includes("codex")) return "openai";
  if (m.includes("gemini")) return "google";
  if (m.includes("kimi")) return "moonshot";
  if (m.includes("qwen")) return "alibaba";
  return fallbackVendor;
}
function classifyModelTier(modelId) {
  const m = modelId.toLowerCase();
  const isFlash = /\b(flash|mini|lite|fast|haiku|small|nano|highspeed)\b/.test(m) || m.includes("-flash");
  const isFlagship = !isFlash && /(5\.4|m4\b|opus|pro\b|max\b|sonnet-4|gpt-5|gpt-6|gemini-2\.5-pro|gemini-4|r1\b|reasoner)/.test(m);
  const frontendFriendly = /(minimax|claude|sonnet|gemini|glm-5\.4|gpt-)/.test(m);
  return {
    tier: isFlash ? "flash" : isFlagship ? "flagship" : "standard",
    frontendFriendly
  };
}
function pickRepresentativeModels(models, maxPerProvider = 4) {
  if (models.length <= maxPerProvider) return models;
  const out = [];
  const addFirst = (pred) => {
    const found = models.find((m) => !out.includes(m) && pred(m));
    if (found) out.push(found);
  };
  addFirst((m) => m.tier === "flagship");
  addFirst((m) => m.tier === "standard");
  addFirst((m) => m.tier === "flash" && m.id.toLowerCase().includes("deepseek"));
  addFirst((m) => m.tier === "flash");
  for (const m of models) {
    if (out.length >= maxPerProvider) break;
    if (!out.includes(m)) out.push(m);
  }
  return out;
}
function discoverDshResources({ home, profile } = {}) {
  const profileProviders = readProfileProviders(void 0, home, profile);
  const allowed = readProfileAllowedModels(home, profile || "desktop");
  const envMap = { ...readDshCredentialsYaml(home), ...readEnvFile(home), ...process.env };
  const out = [];
  const seenPools = /* @__PURE__ */ new Set();
  for (const [provName, spec] of Object.entries(profileProviders)) {
    const baseURL = String(spec.baseURL || spec.baseUrl || "");
    const apiKeyEnv = String(spec.apiKeyEnv || "");
    const meta = classifyProvider(provName, baseURL, apiKeyEnv);
    const rawModels = (spec.models || []).filter((m) => Boolean(m?.id) && !/(4\.6v$|beam-contributor|embedding|rerank|whisper|tts)/i.test(String(m.id))).map((m) => {
      const id = String(m.id);
      const { tier, frontendFriendly } = classifyModelTier(id);
      return {
        id,
        name: String(m.name || id),
        tier,
        frontendFriendly,
        vendor: inferModelVendor(id, meta.vendor)
      };
    });
    if (!rawModels.length) continue;
    const poolId = seenPools.has(meta.poolId) ? slug(provName) : meta.poolId;
    seenPools.add(poolId);
    out.push({
      ...meta,
      poolId,
      provider: provName,
      models: pickRepresentativeModels(rawModels, 30)
    });
  }
  const hasDeepseekPool = out.some((p) => p.poolId === "deepseek-api" || p.provider === "deepseek-official");
  const officialModel = allowed.find((a) => a.provider === "deepseek-official")?.model;
  if (!hasDeepseekPool && (officialModel || envMap.DEEPSEEK_API_KEY || out.length === 0)) {
    const modelId = officialModel || "deepseek-flash";
    const { tier, frontendFriendly } = classifyModelTier(modelId);
    out.push({
      poolId: "deepseek-api",
      provider: "deepseek-official",
      label: "DeepSeek \u5B98\u65B9 / \u6309\u91CF",
      vendor: "deepseek",
      adapter: "deepseek",
      authEnv: "DEEPSEEK_API_KEY",
      brandColor: "#0ea5e9",
      metered: true,
      note: "DSH \u5B98\u65B9\u9ED8\u8BA4\u901A\u9053\uFF08\u914D\u7F6E DEEPSEEK_API_KEY \u53EF\u540C\u6B65\u67E5\u8BE2\u4F59\u989D\uFF09",
      models: [{ id: modelId, name: modelId, tier, frontendFriendly, vendor: "deepseek" }]
    });
  }
  return out;
}
function makeChannelName(provider, modelId, existing) {
  const bare = modelId.startsWith(provider + "/") ? modelId.slice(provider.length + 1) : modelId;
  const pSlug = slug(provider).replace(/^zai-coding-cn$/, "glm").replace(/^minimax-cn$/, "mm").replace(/^opencode-go$/, "oc").replace(/^deepseek-official$/, "ds");
  const mSlug = slug(bare);
  let candidate = mSlug.startsWith(pSlug + "-") || mSlug === pSlug ? mSlug : `${pSlug}-${mSlug}`;
  if (candidate.length > 34) candidate = candidate.slice(0, 34).replace(/-+$/, "");
  let unique = candidate;
  let i = 2;
  while (existing.has(unique)) unique = `${candidate}-${i++}`;
  existing.add(unique);
  return unique;
}
function buildSmartRoleChains(channels, pools, tierByChannel) {
  const all = Object.keys(channels);
  const sub = all.filter((c) => !pools[channels[c].pool || ""]?.metered);
  const met = all.filter((c) => pools[channels[c].pool || ""]?.metered);
  const rankFor = (scorer) => {
    const sortedSub = [...sub].sort((a, b) => scorer(b) - scorer(a));
    const sortedMet = [...met].sort((a, b) => scorer(b) - scorer(a));
    if (sortedMet.length > 0) {
      return [...sortedSub.slice(0, 4), sortedMet[0]];
    }
    return sortedSub.slice(0, 5);
  };
  const tOf = (ch) => tierByChannel.get(ch) || { tier: "standard", frontendFriendly: false };
  const flagshipChain = rankFor((c) => {
    const t = tOf(c);
    return t.tier === "flagship" ? 30 : t.tier === "standard" ? 20 : 10;
  });
  const standardChain = rankFor((c) => {
    const t = tOf(c);
    return t.tier === "standard" ? 30 : t.tier === "flagship" ? 22 : 14;
  });
  const fastWorkChain = rankFor((c) => {
    const t = tOf(c);
    return t.tier === "flash" ? 30 : t.tier === "standard" ? 22 : 10;
  });
  const frontendChain = rankFor((c) => {
    const t = tOf(c);
    return (t.frontendFriendly ? 25 : 0) + (t.tier === "standard" ? 15 : t.tier === "flash" ? 12 : 10);
  });
  const backendPrimaryVendor = channels[fastWorkChain[0]]?.vendor;
  const reviewChain = rankFor((c) => {
    const t = tOf(c);
    const diffVendor = backendPrimaryVendor && channels[c]?.vendor !== backendPrimaryVendor ? 18 : 0;
    return diffVendor + (t.tier === "standard" ? 24 : t.tier === "flagship" ? 22 : 12);
  });
  return {
    lead: {
      label: "\u603B\u7BA1",
      persona: "lead",
      chain: standardChain,
      guardrails: { softContextTokens: 12e4, hardContextTokens: 18e4 }
    },
    architect: {
      label: "\u67B6\u6784\u987E\u95EE",
      tool: "consult_architect",
      persona: "architect",
      readonly: true,
      chain: flagshipChain,
      guardrails: { softSteps: 25, hardSteps: 50, softContextTokens: 12e4, hardContextTokens: 2e5 }
    },
    backend: {
      label: "\u540E\u7AEF\u5DE5\u7A0B\u5E08",
      tool: "backend_engineer",
      persona: "backend",
      escalate: "backend_senior",
      chain: fastWorkChain,
      guardrails: { softSteps: 40, hardSteps: 80, softContextTokens: 14e4, hardContextTokens: 22e4, serialNudgeStreak: 8 }
    },
    backend_senior: {
      label: "\u8D44\u6DF1\u540E\u7AEF",
      tool: "backend_senior",
      persona: "backend",
      effort: "high",
      chain: standardChain,
      guardrails: { softSteps: 50, hardSteps: 100, softContextTokens: 15e4, hardContextTokens: 24e4, serialNudgeStreak: 8 }
    },
    frontend: {
      label: "\u524D\u7AEF\u5DE5\u7A0B\u5E08",
      tool: "frontend_engineer",
      persona: "frontend",
      chain: frontendChain,
      guardrails: { softSteps: 40, hardSteps: 80, softContextTokens: 14e4, hardContextTokens: 22e4, serialNudgeStreak: 8 }
    },
    frontend_quick: {
      label: "\u524D\u7AEF\u5FEB\u4FEE",
      tool: "frontend_quick",
      persona: "frontend",
      escalate: "frontend",
      chain: frontendChain,
      guardrails: { softSteps: 25, hardSteps: 50, softContextTokens: 11e4, hardContextTokens: 18e4, serialNudgeStreak: 6 }
    },
    review: {
      label: "\u5F02\u5382\u8BC4\u5BA1",
      tool: "reviewer",
      persona: "reviewer",
      readonly: true,
      chain: reviewChain,
      guardrails: { softSteps: 25, hardSteps: 50, softContextTokens: 12e4, hardContextTokens: 18e4, serialNudgeStreak: 8 }
    },
    verifier: {
      label: "\u9A8C\u6536\u5458",
      tool: "verifier",
      persona: "verifier",
      readonly: true,
      chain: fastWorkChain,
      guardrails: { softSteps: 20, hardSteps: 40, softContextTokens: 1e5, hardContextTokens: 16e4 }
    },
    scout: {
      label: "\u4FA6\u5BDF\u5458",
      tool: "scout",
      persona: "scout",
      readonly: true,
      chain: fastWorkChain,
      guardrails: { softSteps: 25, hardSteps: 50, softContextTokens: 12e4, hardContextTokens: 18e4, serialNudgeStreak: 6 }
    }
  };
}
function buildDefaultConfigFromDsh({ home, profile = "desktop" } = {}) {
  const discovered = discoverDshResources({ home, profile });
  const pools = {};
  const channels = {};
  const usedNames = /* @__PURE__ */ new Set();
  const tierByChannel = /* @__PURE__ */ new Map();
  for (const p of discovered) {
    let aTierChannel;
    for (const m of p.models) {
      const chName = makeChannelName(p.provider, m.id, usedNames);
      const weight = m.tier === "flagship" ? 4 : m.tier === "standard" ? 2 : 1;
      channels[chName] = {
        provider: p.provider,
        model: m.id,
        vendor: m.vendor,
        pool: p.poolId,
        weight
      };
      tierByChannel.set(chName, { tier: m.tier, frontendFriendly: m.frontendFriendly });
      if (!aTierChannel && (m.tier === "flash" || m.tier === "standard")) {
        aTierChannel = chName;
      }
    }
    const poolCfg = {
      label: p.label,
      ...p.adapter ? { adapter: p.adapter } : {},
      ...p.probeUrl ? { probeUrl: p.probeUrl } : {},
      ...p.authEnv ? { authEnv: p.authEnv } : {},
      vendor: p.vendor,
      brandColor: p.brandColor,
      metered: p.metered,
      ...p.monthlyFee ? { monthlyFee: p.monthlyFee } : {},
      ...p.monthlyTokens ? { monthlyTokens: p.monthlyTokens } : {},
      note: p.note,
      ...!p.metered ? {
        budget: {
          tierMin: p.poolId === "glm-plan" ? 0.35 : 0,
          ...p.poolId === "glm-plan" ? { reservedRoles: ["lead", "architect", "review", "backend_senior"] } : {},
          ...aTierChannel ? { aTierChannel } : {}
        }
      } : {}
    };
    pools[p.poolId] = poolCfg;
  }
  const roles = buildSmartRoleChains(channels, pools, tierByChannel);
  const config = normalizeConfig({
    version: 2,
    dsh: {
      providersFromProfile: profile,
      leadProfile: "lead",
      subagentBackend: "spawn",
      workspaceRoots: defaultWorkspaceRoots()
    },
    pools,
    channels,
    roles,
    policy: {
      probeIntervalSeconds: 60,
      wallDefaultCooldownHours: 5,
      preflightMinRemaining: 0.1,
      stickinessMinutes: 15,
      reworkFreshContextThreshold: 12e4,
      spendMode: "balanced",
      workflowMode: "standard",
      cashBudget: { dailyLimit: 15, monthlyLimit: 150 },
      nightly: { enabled: false, startHour: 0, endHour: 8, minPoolRemaining: 0.35, maxConcurrent: 1 },
      aTierRoles: ["backend", "frontend", "frontend_quick", "verifier", "scout"],
      defaultGuardrails: {
        enabled: true,
        softSteps: 40,
        hardSteps: 80,
        softContextTokens: 14e4,
        hardContextTokens: 22e4,
        serialNudgeStreak: 8
      }
    },
    fence: {
      enabled: true,
      leadWritable: ["docs/**", "tasks/**", "AGENTS.md", "HANDOFF.md", ".devteam.yml"],
      requireTaskWorktree: false
    },
    gate: {
      enabled: true,
      maxRounds: 2,
      baseBranch: "main",
      timeoutSeconds: 900,
      defaultVerify: ["make verify-fast"]
    },
    prompt: { enabled: true, tieredPersona: true },
    errors: DEFAULT_ERROR_PATTERNS
  });
  return { config, discovered };
}
function mergeDshIntoConfig(existing, { home, profile } = {}) {
  const { config: fresh, discovered } = buildDefaultConfigFromDsh({
    home,
    profile: profile || existing.dsh?.providersFromProfile || "desktop"
  });
  const next = structuredClone(existing);
  const addedPools = [];
  const addedChannels = [];
  const existingRoutes = /* @__PURE__ */ new Set();
  const existingProviderPool = /* @__PURE__ */ new Map();
  for (const ch of Object.values(next.channels || {})) {
    const bare = ch.model.startsWith(ch.provider + "/") ? ch.model.slice(ch.provider.length + 1) : ch.model;
    existingRoutes.add(`${ch.provider}|${bare}`);
    if (ch.pool && !existingProviderPool.has(ch.provider)) existingProviderPool.set(ch.provider, ch.pool);
  }
  for (const [pid, poolCfg] of Object.entries(fresh.pools)) {
    if (!next.pools[pid]) {
      next.pools[pid] = poolCfg;
      addedPools.push(pid);
    }
  }
  const usedNames = new Set(Object.keys(next.channels || {}));
  for (const [chName, chCfg] of Object.entries(fresh.channels)) {
    const bare = chCfg.model.startsWith(chCfg.provider + "/") ? chCfg.model.slice(chCfg.provider.length + 1) : chCfg.model;
    if (existingRoutes.has(`${chCfg.provider}|${bare}`)) continue;
    const targetPool = existingProviderPool.get(chCfg.provider) || chCfg.pool;
    let finalName = chName;
    let i = 2;
    while (usedNames.has(finalName)) finalName = `${chName}-${i++}`;
    usedNames.add(finalName);
    next.channels[finalName] = { ...chCfg, pool: targetPool };
    addedChannels.push(finalName);
    existingRoutes.add(`${chCfg.provider}|${bare}`);
  }
  for (const [role, freshSpec] of Object.entries(fresh.roles)) {
    if (!next.roles[role]) {
      next.roles[role] = freshSpec;
    } else if (!next.roles[role].chain?.some((c) => Boolean(next.channels[c]))) {
      const valid = Object.keys(next.channels).slice(0, 4);
      if (valid.length) next.roles[role].chain = valid;
    }
  }
  return { config: normalizeConfig(next), addedPools, addedChannels, discoveredProviders: discovered.length };
}

// src/host/runtime/commands.ts
import fs11 from "node:fs";
import path11 from "node:path";
import { execFileSync as execFileSync2 } from "node:child_process";

// src/host/runtime/budget.ts
function initialBudgetState() {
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
    compactions: 0
  };
}
function budgetViewOf(state, { softContext = 12e4, hardContext = 18e4 } = {}) {
  const s = { ...initialBudgetState(), ...state || {} };
  const promptTokens = s.lastPromptTokens || 0;
  const totalIn = (s.totalInput || 0) + (s.totalCacheRead || 0);
  const cacheHitPct = totalIn > 0 ? Math.round((s.totalCacheRead || 0) / totalIn * 100) : 0;
  let level = "ok";
  let hint = "";
  if (promptTokens >= hardContext) {
    level = "danger";
    hint = "\u4E0A\u4E0B\u6587\u8FC7\u9AD8\uFF0C\u5EFA\u8BAE\u5148\u5199\u8FDB\u5EA6\u5FEB\u7167\u518D /compact \u6216\u5F00\u65B0\u4F1A\u8BDD";
  } else if (promptTokens >= softContext) {
    level = "warn";
    hint = "\u4E0A\u4E0B\u6587\u504F\u9AD8\uFF0C\u5EFA\u8BAE\u9002\u65F6 /compact \u4FDD\u6301\u4F4E\u6210\u672C";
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
    hint
  };
}

// src/host/runtime/handoff.ts
import fs10 from "node:fs";
import path10 from "node:path";
import { execFileSync } from "node:child_process";
function gitOut(cwd, args2, maxChars = 4e3) {
  try {
    const out = execFileSync("git", args2, { cwd, encoding: "utf8", timeout: 5e3, windowsHide: true, env: crossPlatformEnv(), stdio: ["ignore", "pipe", "ignore"] });
    return out.trim().slice(0, maxChars);
  } catch {
    return "";
  }
}
function readSmall(file, maxChars = 3e3) {
  try {
    const raw = fs10.readFileSync(file, "utf8").trim();
    return raw.length > maxChars ? raw.slice(0, maxChars) + "\n\u2026\uFF08\u5DF2\u622A\u65AD\uFF09" : raw;
  } catch {
    return "";
  }
}
function generateHandoffSnapshot({
  cwd,
  note = "",
  nextSteps = [],
  budgetState,
  now = /* @__PURE__ */ new Date()
}) {
  const repoRoot = mainRepoRoot(cwd) || path10.resolve(cwd);
  const branch = gitOut(repoRoot, ["rev-parse", "--abbrev-ref", "HEAD"]) || "unknown";
  const commits = gitOut(repoRoot, ["log", "-n", "4", "--format=- `%h` %s (%cr)"]);
  const dirtyRaw = gitOut(repoRoot, ["status", "--short"]);
  const dirtyLines = dirtyRaw ? dirtyRaw.split(/\r?\n/).slice(0, 8) : [];
  const tasksDir = path10.join(repoRoot, "tasks");
  const openTasks = [];
  try {
    for (const f of fs10.readdirSync(tasksDir)) {
      if (!/^T-[A-Za-z0-9_-]+\.md$/i.test(f) || f.toUpperCase().includes("TEMPLATE")) continue;
      const id = f.replace(/\.md$/i, "");
      const meta = parseTaskText(readSmall(path10.join(tasksDir, f), 2e3));
      const merged = Boolean(gitOut(repoRoot, ["merge-base", "--is-ancestor", `task/${id}`, "main"]) || false);
      if (!merged) openTasks.push(`- **${id}**: ${meta.title || id} (${meta.role || "backend"})`);
    }
  } catch {
  }
  const lines = [
    `# \u9879\u76EE\u8FDB\u5EA6\u5FEB\u7167\uFF08${path10.basename(repoRoot)}\uFF09`,
    "",
    `> \u66F4\u65B0\u65F6\u95F4\uFF1A${fmtLocal(now)} \uFF5C \u5F53\u524D\u5206\u652F\uFF1A\`${branch}\`${budgetState?.lastPromptTokens ? ` \uFF5C \u4E0A\u4E00\u4F1A\u8BDD\u6C34\u4F4D\uFF1A${Math.round(budgetState.lastPromptTokens / 1e3)}K\uFF08${budgetState.steps || 0} \u6B65\uFF09` : ""}`,
    "",
    "## \u6700\u8FD1\u8FDB\u5C55",
    commits || "- \u6682\u65E0\u63D0\u4EA4\u8BB0\u5F55",
    "",
    "## \u5DE5\u4F5C\u533A\u672A\u63D0\u4EA4\u6539\u52A8",
    dirtyLines.length ? dirtyLines.map((l) => `- \`${l.trim()}\``).join("\n") : "- \u5DE5\u4F5C\u533A\u5E72\u51C0"
  ];
  if (openTasks.length) {
    lines.push("", "## \u8FDB\u884C\u4E2D / \u5F85\u529E\u4EFB\u52A1", ...openTasks.slice(0, 8));
  }
  lines.push("", "## \u4E0B\u4E00\u6B65\uFF08Next Actions\uFF09");
  if (note.trim()) lines.push(`- ${note.trim()}`);
  if (nextSteps.length) lines.push(...nextSteps.map((s) => `- [ ] ${s}`));
  if (!note.trim() && !nextSteps.length) lines.push("- [ ] \u5728\u65B0\u4F1A\u8BDD\u4E2D\u7EE7\u7EED\u5F53\u524D\u6700\u9AD8\u4F18\u5148\u7EA7\u4EFB\u52A1");
  const content = lines.join("\n") + "\n";
  const file = path10.join(repoRoot, "docs", "STATUS.md");
  fs10.mkdirSync(path10.dirname(file), { recursive: true });
  fs10.writeFileSync(file, content, "utf8");
  return { file, content, repoRoot };
}
function buildCleanRelayPack({ workspacePath, taskId }) {
  const repoRoot = mainRepoRoot(workspacePath) || path10.resolve(workspacePath);
  const wt = path10.join(repoRoot, ".agents", "worktrees", taskId);
  const targetDir = fs10.existsSync(wt) ? wt : repoRoot;
  const branch = `task/${taskId}`;
  const taskText = readSmall(path10.join(targetDir, "tasks", `${taskId}.md`), 2600) || readSmall(path10.join(repoRoot, "tasks", `${taskId}.md`), 2600);
  const receiptText = readSmall(path10.join(targetDir, "tasks", `${taskId}.receipt.md`), 1500) || readSmall(path10.join(repoRoot, "tasks", `${taskId}.receipt.md`), 1500);
  const reviewText = readSmall(path10.join(targetDir, "tasks", `${taskId}.review.md`), 1800) || readSmall(path10.join(repoRoot, "tasks", `${taskId}.review.md`), 1800);
  const ref = gitOut(repoRoot, ["rev-parse", "--verify", "-q", `refs/heads/${branch}`]) ? branch : "HEAD";
  const diffStat = gitOut(repoRoot, ["diff", "--stat", `main...${ref}`], 1500) || gitOut(targetDir, ["status", "--short"], 1200);
  const meta = parseTaskText(taskText);
  const prompt = [
    `\u89D2\u8272\uFF1A${meta.role === "frontend" ? "\u524D\u7AEF\u5DE5\u7A0B\u5E08" : "\u540E\u7AEF\u5DE5\u7A0B\u5E08"}\uFF08\u5E72\u51C0\u63A5\u529B\uFF0C\u52FF\u91CD\u590D\u5DF2\u5B8C\u6210\u6539\u52A8\uFF09`,
    `\u5DE5\u4F5C\u76EE\u5F55\uFF1A\`${targetDir}\`\uFF08\u5206\u652F \`${branch}\`\uFF09`,
    "",
    "## 1. \u4EFB\u52A1\u76EE\u6807\u4E0E\u8303\u56F4",
    taskText || `\u8BFB\u53D6 tasks/${taskId}.md`,
    "",
    "## 2. \u5F53\u524D\u5206\u652F\u5DF2\u5B8C\u6210\u6539\u52A8\uFF08git diff --stat main...HEAD\uFF09",
    "```",
    diffStat || "\uFF08\u5C1A\u65E0\u76F8\u5BF9 main \u7684\u63D0\u4EA4\uFF09",
    "```",
    ...reviewText ? ["", "## 3. \u8BC4\u5BA1\u9000\u56DE\u95EE\u9898\uFF08\u4F18\u5148\u9010\u6761\u4FEE\u590D\uFF09", reviewText] : [],
    ...receiptText ? ["", "## 4. \u4E0A\u4E00\u8F6E\u56DE\u6267\u6458\u8981", receiptText] : [],
    "",
    "## \u6267\u884C\u8981\u6C42",
    "- \u5E76\u884C\u8BFB\u53D6\u9700\u8981\u4FEE\u6539\u7684\u6587\u4EF6\uFF0C\u7CBE\u51C6\u8865\u9F50\u5269\u4F59\u95EE\u9898\u540E\u8DD1\u901A\u9A8C\u6536\u547D\u4EE4\uFF0C\u66F4\u65B0\u7CBE\u7B80\u56DE\u6267\u5E76\u63D0\u4EA4\u3002"
  ].join("\n");
  return {
    taskId,
    workspacePath: repoRoot,
    worktreePath: targetDir,
    branch,
    diffStat,
    estimatedTokens: Math.round(prompt.length / 3),
    prompt
  };
}
function createTaskSheet({
  workspacePath,
  taskId,
  title,
  role = "backend",
  risk = "low",
  workflowMode = "standard",
  allow = ["src/**", "test/**"],
  verify = ["make verify-fast"],
  goal = ""
}) {
  const repoRoot = mainRepoRoot(workspacePath) || path10.resolve(workspacePath);
  const dir = path10.join(repoRoot, "tasks");
  fs10.mkdirSync(dir, { recursive: true });
  let id = taskId?.trim();
  if (!id) {
    let maxNum = 0;
    for (const f of fs10.readdirSync(dir)) {
      const m = /^T-(\d+)\.md$/i.exec(f);
      if (m) maxNum = Math.max(maxNum, Number(m[1]));
    }
    id = `T-${String(maxNum + 1).padStart(3, "0")}`;
  }
  const file = path10.join(dir, `${id}.md`);
  if (fs10.existsSync(file)) throw new Error(`\u4EFB\u52A1\u5355\u5DF2\u5B58\u5728\uFF1Atasks/${id}.md`);
  const content = [
    "---",
    `id: ${id}`,
    `title: "${title.replace(/"/g, '\\"')}"`,
    `role: ${role}`,
    `risk: ${risk}`,
    `workflow: ${workflowMode}`,
    `allow: [${allow.map((a) => `"${a}"`).join(", ")}]`,
    "deny: []",
    `verify: [${verify.map((v) => `"${v}"`).join(", ")}]`,
    "---",
    "",
    `# ${id} ${title}`,
    "",
    "## \u76EE\u6807",
    goal.trim() || title,
    "",
    "## \u9A8C\u6536\u6807\u51C6",
    "- [ ] \u6838\u5FC3\u5B9E\u73B0\u5B8C\u6210\u5E76\u8986\u76D6\u8FB9\u754C\u60C5\u51B5",
    "- [ ] \u9A8C\u6536\u547D\u4EE4\u5168\u90E8\u901A\u8FC7",
    ""
  ].join("\n");
  fs10.writeFileSync(file, content, "utf8");
  return { id, file, title, role };
}
function mergeTaskBranch({ workspacePath, taskId }) {
  const repoRoot = mainRepoRoot(workspacePath) || path10.resolve(workspacePath);
  const branch = `task/${taskId}`;
  const dirty = gitOut(repoRoot, ["status", "--porcelain"]);
  if (dirty) {
    throw new Error("\u4E3B\u4ED3\u5E93\u5B58\u5728\u672A\u63D0\u4EA4\u6539\u52A8\uFF0C\u8BF7\u5148\u63D0\u4EA4\u6216\u6682\u5B58\u540E\u518D\u5408\u5E76\u3002");
  }
  const exists = gitOut(repoRoot, ["rev-parse", "--verify", "-q", `refs/heads/${branch}`]);
  if (!exists) {
    throw new Error(`\u627E\u4E0D\u5230\u5206\u652F ${branch}`);
  }
  execFileSync("git", ["-C", repoRoot, "merge", "--no-ff", branch, "-m", `\u5408\u5E76 ${taskId}`], {
    encoding: "utf8",
    timeout: 15e3,
    windowsHide: true,
    env: crossPlatformEnv()
  });
  const head = gitOut(repoRoot, ["rev-parse", "--short", "HEAD"]);
  return { ok: true, branch, commit: head, message: `\u5DF2\u5C06 ${branch} \u5408\u5E76\u81F3\u5F53\u524D\u4E3B\u5206\u652F\uFF08${head}\uFF09` };
}

// src/host/runtime/mode.ts
var EVENT = "team/mode";
function setSessionMode(session, on) {
  session.append(EVENT, { on: Boolean(on) });
  return Boolean(on);
}

// src/host/runtime/commands.ts
var HELP = [
  "DevTeam v2 \u547D\u4EE4\uFF1A",
  "  /team mode [on|off]           \u67E5\u770B\u6216\u5207\u6362\u5F53\u524D\u4F1A\u8BDD Team \u6A21\u5F0F",
  "  /team status                  \u67E5\u770B\u5F53\u524D\u4F1A\u8BDD\u4E0A\u4E0B\u6587\u6C34\u4F4D\u3001\u6B65\u6570\u4E0E\u7F13\u5B58\u547D\u4E2D\u7387",
  "  /team handoff [\u5907\u6CE8]          \u4E00\u952E\u751F\u6210 30 \u884C docs/STATUS.md \u4EA4\u63A5\u5FEB\u7167\uFF08\u65B0\u4F1A\u8BDD\u81EA\u52A8\u52A0\u8F7D\uFF09",
  "  /team relay T-NNN             \u751F\u6210\u7CBE\u7B80\u5E72\u51C0\u63A5\u529B\u5305\uFF08\u66FF\u4EE3 300K \u810F\u4E0A\u4E0B\u6587\u8FD4\u5DE5\uFF09",
  "  /team quota [park|clear ...]  \u67E5\u770B\u5404\u989D\u5EA6\u6C60\u5B9E\u65F6\u4F59\u91CF\u4E0E\u505C\u7528\u72B6\u6001",
  "  /team roles                   \u67E5\u770B\u5404\u89D2\u8272\u5907\u9009\u94FE\u4E0E\u7194\u65AD\u62A4\u680F\u914D\u7F6E",
  "  /team init                    \u5728\u5F53\u524D\u4ED3\u5E93\u521D\u59CB\u5316 DevTeam \u9879\u76EE\u6A21\u677F",
  "  /team task T-NNN [\u6807\u9898]       \u4ECE\u6A21\u677F\u521B\u5EFA\u4EFB\u52A1\u5355",
  "  /team worktree T-NNN          \u521B\u5EFA\u9694\u79BB\u5206\u652F task/T-NNN \u4E0E worktree"
].join("\n");
var fmtK = (n) => n >= 1e6 ? `${(n / 1e6).toFixed(2)}M` : `${Math.round(n / 1e3)}K`;
function handleTeamCommand({
  rawInput,
  agent,
  cfg,
  home,
  cwd,
  isTeamOn,
  budgetState,
  hasModeHandle
}) {
  const parts = String(rawInput || "").trim().split(/\s+/).filter(Boolean);
  const sub = (parts[0] || "help").toLowerCase();
  if (sub === "help" || sub === "-h" || sub === "--help") return HELP;
  if (sub === "mode") {
    const arg = parts[1]?.toLowerCase();
    if (!arg) return `Team \u6A21\u5F0F\uFF1A${isTeamOn ? "\u5F00\u542F" : "\u5173\u95ED"}\uFF08\u672C\u4F1A\u8BDD\uFF09\u3002\u7528 /team mode on \u6216 /team mode off \u5207\u6362\u3002`;
    if (arg !== "on" && arg !== "off") return "\u7528\u6CD5\uFF1A/team mode [on|off]";
    if (!hasModeHandle || !agent?.session) return "\u5F53\u524D\u73AF\u5883\u4E0D\u652F\u6301\u4F1A\u8BDD\u7EA7\u6295\u5F71\u5F00\u5173\uFF0C\u8BF7\u6539\u7528 $DSH_HOME/team-mode\u3002";
    const on = setSessionMode(agent.session, arg === "on");
    return on ? "Team \u6A21\u5F0F\u5DF2\u5F00\u542F\uFF1A\u603B\u7BA1\u56F4\u680F\u3001\u5B50\u4EE3\u7406\u7194\u65AD\u62A4\u680F\u3001\u9A8C\u6536\u95E8\u7981\u4E0E\u6545\u969C\u5207\u6362\u5DF2\u6FC0\u6D3B\u3002" : "Team \u6A21\u5F0F\u5DF2\u5173\u95ED\uFF1A\u63D2\u4EF6\u4E0D\u518D\u4ECB\u5165\u672C\u4F1A\u8BDD\u53CA\u5B50\u4EE3\u7406\u7684\u56F4\u680F\u4E0E\u95E8\u7981\u3002";
  }
  if (sub === "status" || sub === "budget") {
    const v = budgetViewOf(budgetState);
    const flag = v.level === "danger" ? "\u{1F534} \u8FC7\u9AD8" : v.level === "warn" ? "\u{1F7E1} \u504F\u9AD8" : "\u{1F7E2} \u5065\u5EB7";
    return [
      `\u4F1A\u8BDD\u5065\u5EB7\u5EA6\uFF1A${flag}`,
      `- \u5F53\u524D\u4E0A\u4E0B\u6587\uFF1A${fmtK(v.promptTokens)}\uFF08\u5CF0\u503C ${fmtK(v.peakPromptTokens)}\uFF09`,
      `- \u7D2F\u8BA1\u6B65\u6570\uFF1A${v.steps} \u6B65 / ${v.turns} \u8F6E\uFF0C\u538B\u7F29 ${v.compactions} \u6B21`,
      `- \u7D2F\u8BA1\u6D88\u8017\uFF1A${fmtK(v.totalTokens)}\uFF08\u7F13\u5B58\u547D\u4E2D\u7387 ${v.cacheHitPct}%\uFF09`,
      ...v.hint ? [`- \u5EFA\u8BAE\uFF1A${v.hint}`] : []
    ].join("\n");
  }
  if (sub === "handoff") {
    const note = parts.slice(1).join(" ");
    const snap = generateHandoffSnapshot({ cwd, note, budgetState });
    return `\u5DF2\u751F\u6210\u4EA4\u63A5\u5FEB\u7167\uFF1A${snap.file}
\u73B0\u5728\u53EF\u4EE5\u76F4\u63A5\u5F00\u4E00\u4E2A\u65B0\u4F1A\u8BDD\uFF0CDevTeam \u4F1A\u81EA\u52A8\u6CE8\u5165\u8FD9\u4EFD 30 \u884C\u8FDB\u5EA6\u5FEB\u7167\uFF0C\u4E0A\u4E0B\u6587\u4ECE 0K \u8F7B\u88C5\u7EE7\u7EED\uFF01`;
  }
  if (sub === "relay") {
    const id = parts[1];
    if (!id) return "\u7528\u6CD5\uFF1A/team relay T-001";
    const pack = buildCleanRelayPack({ workspacePath: cwd, taskId: id });
    return `\u5DF2\u751F\u6210 ${id} \u5E72\u51C0\u63A5\u529B\u5305\uFF08\u7EA6 ${pack.estimatedTokens} tokens\uFF09\uFF1A

${pack.prompt}`;
  }
  if (sub === "quota") {
    const action = parts[1]?.toLowerCase();
    if (action === "park" && parts[2]) {
      const hours = parts[3] !== void 0 ? Number(parts[3]) : 0;
      parkPool(parts[2], { hours, reason: "\u624B\u52A8\u505C\u7528\uFF08/team\uFF09", home });
      return `\u5DF2\u505C\u7528\u989D\u5EA6\u6C60 ${parts[2]}\uFF08${hours === 0 ? "\u76F4\u5230\u624B\u52A8\u542F\u7528" : `${hours} \u5C0F\u65F6`}\uFF09\u3002`;
    }
    if (action === "clear") {
      clearPool(parts[2] || null, { home });
      return parts[2] ? `\u5DF2\u6062\u590D\u989D\u5EA6\u6C60 ${parts[2]}\u3002` : "\u5DF2\u6E05\u9664\u5168\u90E8\u505C\u7528\u8BB0\u5F55\u3002";
    }
    const snap = loadProbeSnapshot(home);
    const lines = [`\u989D\u5EA6\u6C60\u72B6\u6001\uFF08\u6700\u8FD1\u63A2\u6D4B\uFF1A${snap.checkedAt || "\u5C1A\u672A\u63A2\u6D4B"}\uFF09\uFF1A`];
    for (const [pid, spec] of Object.entries(cfg.pools || {})) {
      const park = activePark(pid, { home });
      const p = snap.pools?.[pid];
      const b = bindingWindow(p?.windows);
      const stateText = park ? park.manual ? "\u5DF2\u505C\u7528\uFF08\u624B\u52A8\uFF09" : `\u7B49\u91CD\u7F6E ${park.untilText}` : b && b.remaining <= 0 ? `\u7B49\u91CD\u7F6E\uFF08${b.label} 0%\uFF09` : "\u53EF\u7528";
      const detail = p?.windows?.length ? p.windows.map((w) => `${w.label} ${Math.round(w.remaining * 100)}%`).join(" / ") : p?.balance ? `\u4F59\u989D ${p.balance.amount} ${p.balance.currency}` : spec.metered ? "\u6309\u91CF\u515C\u5E95" : "\u65E0\u7A97\u53E3\u6570\u636E";
      lines.push(`- ${spec.label || pid}\uFF08${pid}\uFF09\uFF1A[${stateText}] ${detail}`);
    }
    return lines.join("\n");
  }
  if (sub === "roles") {
    const lines = ["\u89D2\u8272\u5907\u9009\u94FE\u4E0E\u62A4\u680F\uFF1A"];
    for (const [r, spec] of Object.entries(cfg.roles || {})) {
      const g = spec.guardrails || {};
      const lim = r === "lead" ? `\u4E0A\u4E0B\u6587 ${Math.round((g.softContextTokens || 12e4) / 1e3)}K/${Math.round((g.hardContextTokens || 18e4) / 1e3)}K` : `\u6B65\u6570 ${g.softSteps || 40}/${g.hardSteps || 80} \xB7 \u4E0A\u4E0B\u6587 ${Math.round((g.softContextTokens || 14e4) / 1e3)}K/${Math.round((g.hardContextTokens || 22e4) / 1e3)}K`;
      lines.push(`- ${spec.label || r} (${r}): ${(spec.chain || []).join(" \u2192 ")}  [${lim}]`);
    }
    return lines.join("\n");
  }
  if (sub === "init") {
    const root = checkoutRoot(cwd) || cwd;
    const tplRoot = path11.join(KIT_ROOT, "templates", "project");
    const created = [];
    for (const rel of ["AGENTS.md", "Makefile", ".devteam.yml", "tasks/TEMPLATE.md", "tasks/TEMPLATE.receipt.md"]) {
      const src = path11.join(tplRoot, rel);
      const dst = path11.join(root, rel);
      if (!fs11.existsSync(src) || fs11.existsSync(dst)) continue;
      fs11.mkdirSync(path11.dirname(dst), { recursive: true });
      fs11.copyFileSync(src, dst);
      created.push(rel);
    }
    return created.length ? `\u5DF2\u521D\u59CB\u5316\u9879\u76EE\u6A21\u677F\uFF1A
${created.map((f) => `- ${f}`).join("\n")}` : "\u6A21\u677F\u6587\u4EF6\u5747\u5DF2\u5B58\u5728\uFF0C\u672A\u8986\u76D6\u3002";
  }
  if (sub === "task") {
    const id = parts[1];
    if (!id || !/^T-[A-Za-z0-9_-]+$/i.test(id)) return "\u7528\u6CD5\uFF1A/team task T-001 [\u4EFB\u52A1\u6807\u9898]";
    const title = parts.slice(2).join(" ") || id;
    const root = checkoutRoot(cwd) || cwd;
    const dst = path11.join(root, "tasks", `${id}.md`);
    if (fs11.existsSync(dst)) return `\u4EFB\u52A1\u5355\u5DF2\u5B58\u5728\uFF1Atasks/${id}.md`;
    const tplPath = fs11.existsSync(path11.join(root, "tasks", "TEMPLATE.md")) ? path11.join(root, "tasks", "TEMPLATE.md") : path11.join(KIT_ROOT, "templates", "project", "tasks", "TEMPLATE.md");
    let body = fs11.existsSync(tplPath) ? fs11.readFileSync(tplPath, "utf8") : `---
id: ${id}
title: "${title}"
role: backend
allow: []
deny: []
verify: ["make verify-fast"]
---

# ${id} ${title}
`;
    body = body.replaceAll("T-NNN", id).replaceAll("<\u4EFB\u52A1\u6807\u9898>", title);
    fs11.mkdirSync(path11.dirname(dst), { recursive: true });
    fs11.writeFileSync(dst, body, "utf8");
    return `\u5DF2\u521B\u5EFA\u4EFB\u52A1\u5355\uFF1Atasks/${id}.md\uFF08\u8BF7\u8865\u5168 allow/\u9A8C\u6536\u6807\u51C6\u5E76\u63D0\u4EA4\u5230 main \u518D\u5EFA worktree\uFF09\u3002`;
  }
  if (sub === "worktree") {
    const id = parts[1];
    if (!id || !/^T-[A-Za-z0-9_-]+$/i.test(id)) return "\u7528\u6CD5\uFF1A/team worktree T-001";
    const root = checkoutRoot(cwd);
    if (!root) return "\u5F53\u524D\u76EE\u5F55\u4E0D\u662F git \u4ED3\u5E93\u3002";
    const wt = path11.join(root, ".agents", "worktrees", id);
    if (fs11.existsSync(wt)) return `worktree \u5DF2\u5B58\u5728\uFF1A${wt}`;
    fs11.mkdirSync(path11.dirname(wt), { recursive: true });
    const branch = `task/${id}`;
    try {
      execFileSync2("git", ["-C", root, "worktree", "add", "-b", branch, wt, "HEAD"], { stdio: "pipe", windowsHide: true, env: crossPlatformEnv() });
    } catch {
      execFileSync2("git", ["-C", root, "worktree", "add", wt, branch], { stdio: "pipe", windowsHide: true, env: crossPlatformEnv() });
    }
    return `\u5DF2\u521B\u5EFA\u9694\u79BB\u5DE5\u4F5C\u533A\uFF1A${wt}\uFF08\u5206\u652F ${branch}\uFF09\u3002`;
  }
  return `\u672A\u77E5\u5B50\u547D\u4EE4\uFF1A${sub}

${HELP}`;
}

// src/host/runtime/live-runs.ts
import fs12 from "node:fs";
import path12 from "node:path";
import { randomUUID } from "node:crypto";
var MAX_EVENTS = 16;
var RETAIN_FINISHED_MS = 2 * 36e5;
function liveRunsPath(home) {
  return path12.join(devteamDir(home), "live-runs.json");
}
function isPidAlive(pid) {
  if (!Number.isInteger(pid) || pid <= 0) return false;
  try {
    process.kill(pid, 0);
    return true;
  } catch (err) {
    return err?.code === "EPERM";
  }
}
function loadLiveRuns(home, { checkPids = true, nowMs = Date.now() } = {}) {
  let runs = [];
  try {
    const parsed = JSON.parse(fs12.readFileSync(liveRunsPath(home), "utf8"));
    if (Array.isArray(parsed?.runs)) runs = parsed.runs;
  } catch {
    return [];
  }
  let dirty = false;
  const kept = [];
  for (const r of runs) {
    if (r.status === "running" && checkPids && !isPidAlive(r.pid)) {
      const age = nowMs - new Date(r.updatedAt || r.startedAt).getTime();
      if (age > 15e3) {
        r.status = "failed";
        r.finishedAt = new Date(nowMs).toISOString();
        r.currentAction = "\u8FDB\u7A0B\u5DF2\u7ED3\u675F";
        dirty = true;
      }
    }
    if (r.status !== "running") {
      const finMs = new Date(r.finishedAt || r.updatedAt || r.startedAt).getTime();
      if (Number.isFinite(finMs) && nowMs - finMs > RETAIN_FINISHED_MS) {
        dirty = true;
        continue;
      }
    }
    kept.push(r);
  }
  kept.sort((a, b) => {
    if (a.status === "running" && b.status !== "running") return -1;
    if (b.status === "running" && a.status !== "running") return 1;
    return String(b.updatedAt).localeCompare(String(a.updatedAt));
  });
  if (dirty) saveLiveRuns(kept, home);
  return kept;
}
function saveLiveRuns(runs, home) {
  const file = liveRunsPath(home);
  try {
    fs12.mkdirSync(path12.dirname(file), { recursive: true });
    const tmp = `${file}.tmp-${process.pid}-${Date.now()}`;
    fs12.writeFileSync(tmp, JSON.stringify({ updatedAt: (/* @__PURE__ */ new Date()).toISOString(), runs: runs.slice(0, 30) }, null, 2) + "\n", "utf8");
    fs12.renameSync(tmp, file);
  } catch {
  }
}
function upsertLiveRun(run, home) {
  const runs = loadLiveRuns(home, { checkPids: false });
  const idx = runs.findIndex((r) => r.id === run.id);
  if (idx >= 0) runs[idx] = run;
  else runs.unshift(run);
  saveLiveRuns(runs, home);
}
function killLiveRun(runId, home) {
  const runs = loadLiveRuns(home, { checkPids: false });
  const target = runs.find((r) => r.id === runId);
  if (!target) return { ok: false, message: `\u627E\u4E0D\u5230\u8FD0\u884C\u8BB0\u5F55\uFF1A${runId}` };
  if (target.status !== "running") return { ok: true, message: "\u8BE5\u4EFB\u52A1\u5DF2\u7ED3\u675F" };
  try {
    if (target.pid > 0 && isPidAlive(target.pid)) {
      process.kill(target.pid, "SIGTERM");
    }
  } catch (e) {
    return { ok: false, message: `\u7EC8\u6B62\u8FDB\u7A0B ${target.pid} \u5931\u8D25\uFF1A${e.message}` };
  }
  target.status = "stopped";
  target.finishedAt = (/* @__PURE__ */ new Date()).toISOString();
  target.updatedAt = target.finishedAt;
  target.currentAction = "\u5DF2\u7531\u7528\u6237\u624B\u52A8\u505C\u6B62";
  saveLiveRuns(runs, home);
  return { ok: true, message: `\u5DF2\u505C\u6B62\u5B50\u4EE3\u7406 ${target.taskId || target.role} (PID ${target.pid})` };
}
function formatToolAction(tool, input) {
  const t = String(tool || "tool");
  const inp = input && typeof input === "object" ? input : {};
  const target = inp.file_path || inp.path || inp.pattern || inp.query || inp.url || inp.directory;
  if (typeof target === "string" && target.trim()) {
    const short = target.trim().length > 68 ? "\u2026" + target.trim().slice(-65) : target.trim();
    return `${t} ${short}`;
  }
  const cmd2 = inp.command || inp.cmd;
  if (typeof cmd2 === "string" && cmd2.trim()) {
    const short = cmd2.trim().replace(/\s+/g, " ");
    return `${t}: ${short.length > 70 ? short.slice(0, 67) + "\u2026" : short}`;
  }
  if (typeof inp.prompt === "string" && inp.prompt.trim()) {
    const short = inp.prompt.trim().replace(/\s+/g, " ");
    return `\u59D4\u6D3E ${t}: ${short.length > 54 ? short.slice(0, 51) + "\u2026" : short}`;
  }
  return t;
}
var fmtClock = (d = /* @__PURE__ */ new Date()) => `${String(d.getHours()).padStart(2, "0")}:${String(d.getMinutes()).padStart(2, "0")}:${String(d.getSeconds()).padStart(2, "0")}`;
function createNdjsonEventTracker({
  id = randomUUID().slice(0, 8),
  source = "antigravity",
  pid,
  workspacePath,
  workspaceTitle,
  taskId = null,
  role = "backend",
  home,
  onProgress
}) {
  const nowIso = (/* @__PURE__ */ new Date()).toISOString();
  const run = {
    id,
    source,
    sessionId: null,
    pid,
    workspacePath,
    workspaceTitle: workspaceTitle || path12.basename(workspacePath),
    taskId,
    role,
    status: "running",
    step: 0,
    turn: 0,
    promptTokens: 0,
    totalTokens: 0,
    currentAction: "\u542F\u52A8 DSH Subagent\u2026",
    recentEvents: [{ at: nowIso, step: 0, kind: "step", text: "\u542F\u52A8 DSH Subagent\u2026" }],
    startedAt: nowIso,
    updatedAt: nowIso
  };
  upsertLiveRun(run, home);
  let buf = "";
  let finalText = "";
  let lastWriteMs = 0;
  const pushEvent = (kind, text, forcePersist = false) => {
    const at = (/* @__PURE__ */ new Date()).toISOString();
    run.updatedAt = at;
    run.currentAction = text;
    run.recentEvents = [...run.recentEvents.slice(-(MAX_EVENTS - 1)), { at, step: run.step, kind, text }];
    const now = Date.now();
    if (forcePersist || now - lastWriteMs >= 350) {
      lastWriteMs = now;
      upsertLiveRun(run, home);
    }
    const tag = `[${fmtClock()}] [${taskId || role}${run.step ? ` #${run.step}` : ""}]`;
    onProgress?.(`${tag} ${text}`);
  };
  const handleLine = (line) => {
    const trimmed = line.trim();
    if (!trimmed) return;
    if (!trimmed.startsWith("{")) return;
    let ev;
    try {
      ev = JSON.parse(trimmed);
    } catch {
      return;
    }
    if (ev.type === "session") {
      if (ev.sessionId) run.sessionId = String(ev.sessionId);
      upsertLiveRun(run, home);
    } else if (ev.type === "status") {
      if (ev.phase === "turn_start") {
        run.turn = Number(ev.turn) || run.turn + 1;
      } else if (ev.phase === "step_start") {
        run.step = Number(ev.step) || run.step + 1;
        run.updatedAt = (/* @__PURE__ */ new Date()).toISOString();
        run.currentAction = `\u7B2C ${run.step} \u6B65\u63A8\u7406\u4E2D\u2026`;
        upsertLiveRun(run, home);
      } else if (ev.phase === "step_end" && ev.usage) {
        const u = ev.usage;
        const prompt = (Number(u.inputTokens) || 0) + (Number(u.cacheReadTokens) || 0) + (Number(u.cacheWriteTokens) || 0);
        const tot = Number(u.totalTokens) || prompt + (Number(u.outputTokens) || 0);
        if (prompt > 0) run.promptTokens = prompt;
        run.totalTokens += tot;
        run.updatedAt = (/* @__PURE__ */ new Date()).toISOString();
        upsertLiveRun(run, home);
      }
    } else if (ev.type === "tool_call") {
      const desc = formatToolAction(ev.tool, ev.input);
      pushEvent("tool", desc, true);
    } else if (ev.type === "tool_result" && ev.status && ev.status !== "completed") {
      pushEvent("result", `\u5DE5\u5177\u8FD4\u56DE\u5F02\u5E38\uFF1A${ev.status}`, true);
    } else if (ev.type === "text" && typeof ev.text === "string" && ev.text.trim()) {
      finalText = ev.text;
    } else if (ev.type === "final") {
      if (typeof ev.text === "string" && ev.text.trim()) finalText = ev.text;
      if (ev.sessionId) run.sessionId = String(ev.sessionId);
    }
  };
  return {
    id,
    getRun: () => run,
    getFinalText: () => finalText,
    feed(chunk) {
      buf += String(chunk);
      let idx;
      while ((idx = buf.indexOf("\n")) !== -1) {
        const line = buf.slice(0, idx);
        buf = buf.slice(idx + 1);
        handleLine(line);
      }
    },
    finish(exitCode, fallbackSummary = "") {
      if (buf.trim()) handleLine(buf);
      buf = "";
      const finishedAt = (/* @__PURE__ */ new Date()).toISOString();
      run.exitCode = exitCode;
      run.finishedAt = finishedAt;
      run.updatedAt = finishedAt;
      if (run.status === "running") {
        run.status = exitCode === 0 ? "done" : "failed";
      }
      const summary = (finalText || fallbackSummary || (exitCode === 0 ? "\u6267\u884C\u5B8C\u6210" : `\u9000\u51FA\u7801 ${exitCode}`)).trim().slice(0, 500);
      run.summary = summary;
      run.currentAction = run.status === "done" ? `\u5DF2\u5B8C\u6210\uFF08${run.step} \u6B65 \xB7 ${Math.round(run.promptTokens / 1e3)}K\uFF09` : `\u7ED3\u675F\uFF08exit=${exitCode}\uFF09`;
      run.recentEvents = [
        ...run.recentEvents.slice(-(MAX_EVENTS - 1)),
        { at: finishedAt, step: run.step, kind: exitCode === 0 ? "done" : "error", text: run.currentAction }
      ];
      upsertLiveRun(run, home);
      onProgress?.(`[${fmtClock()}] [${taskId || role}] ${run.currentAction}`);
      return { run, finalText: finalText || fallbackSummary };
    }
  };
}

// src/host/runtime/nightly.ts
import fs13 from "node:fs";
import path13 from "node:path";
import { randomUUID as randomUUID2 } from "node:crypto";
function nightlyQueuePath(home) {
  return path13.join(devteamDir(home), "nightly-queue.json");
}
function loadNightlyQueue(home) {
  try {
    const data = JSON.parse(fs13.readFileSync(nightlyQueuePath(home), "utf8"));
    return Array.isArray(data?.jobs) ? data.jobs : [];
  } catch {
    return [];
  }
}
function saveNightlyQueue(jobs, home) {
  const file = nightlyQueuePath(home);
  fs13.mkdirSync(path13.dirname(file), { recursive: true });
  const tmp = `${file}.tmp-${process.pid}-${Date.now()}`;
  fs13.writeFileSync(tmp, JSON.stringify({ updatedAt: fmtLocal(), jobs }, null, 2) + "\n", "utf8");
  fs13.renameSync(tmp, file);
}
function enqueueNightlyJob({ workspacePath, workspaceTitle, taskId, title, role = "backend", priority = 10, home }) {
  const jobs = loadNightlyQueue(home);
  const existing = jobs.find((j) => j.workspacePath === workspacePath && j.taskId === taskId && (j.status === "queued" || j.status === "running"));
  if (existing) return existing;
  const job = {
    id: randomUUID2().slice(0, 8),
    workspacePath,
    workspaceTitle,
    taskId,
    title,
    role,
    priority,
    status: "queued",
    enqueuedAt: (/* @__PURE__ */ new Date()).toISOString()
  };
  jobs.push(job);
  jobs.sort((a, b) => a.priority - b.priority || a.enqueuedAt.localeCompare(b.enqueuedAt));
  saveNightlyQueue(jobs, home);
  return job;
}

// src/host/runtime/skill-installer.ts
import fs14 from "node:fs";
import os3 from "node:os";
import path14 from "node:path";
var SKILL_VERSION = "2.5.7";
var TARGETS = [
  {
    id: "antigravity",
    name: "Antigravity",
    tagline: "Google Antigravity \u5168\u5C40\u6280\u80FD\uFF08~/.gemini/config/skills/dsh-devteam\uFF09",
    detectDir: (h) => path14.join(h, ".gemini"),
    skillDir: (h) => path14.join(h, ".gemini", "config", "skills", "dsh-devteam")
  },
  {
    id: "claude-code",
    name: "Claude Code",
    tagline: "Anthropic Claude Code \u5168\u5C40\u6280\u80FD\uFF08~/.claude/skills/dsh-devteam\uFF09",
    detectDir: (h) => path14.join(h, ".claude"),
    skillDir: (h) => path14.join(h, ".claude", "skills", "dsh-devteam")
  },
  {
    id: "codex",
    name: "OpenAI Codex",
    tagline: "OpenAI Codex CLI \u5168\u5C40\u6280\u80FD\uFF08~/.codex/skills/dsh-devteam\uFF09",
    detectDir: (h) => path14.join(h, ".codex"),
    skillDir: (h) => path14.join(h, ".codex", "skills", "dsh-devteam")
  }
];
var posixPath = (p) => p.replace(/\\/g, "/");
function readInstalledVersion(skillDir) {
  try {
    const raw = fs14.readFileSync(path14.join(skillDir, "SKILL.md"), "utf8");
    const m = /^devteam-skill-version:\s*([0-9.]+)/m.exec(raw);
    return m ? m[1] : "installed";
  } catch {
    return null;
  }
}
function getSkillStatuses({ userHome = os3.homedir() } = {}) {
  const cliPath = path14.join(KIT_ROOT, "dist", "bin", "devteam.mjs");
  const targets = TARGETS.map((t) => {
    const dir = t.skillDir(userHome);
    const skillFile = path14.join(dir, "SKILL.md");
    const installed = fs14.existsSync(skillFile);
    return {
      id: t.id,
      name: t.name,
      tagline: t.tagline,
      detected: fs14.existsSync(t.detectDir(userHome)),
      installed,
      version: installed ? readInstalledVersion(dir) : null,
      skillDir: dir,
      skillFile
    };
  });
  return { skillVersion: SKILL_VERSION, cliPath, targets };
}
function buildSkillMarkdown(target, scriptPosixPath) {
  return `---
name: dsh-devteam
description: >-
  Orchestrate DeepSeek Harness (DSH) and the local dsh-devteam multi-model plugin
  (GLM, MiniMax, OpenCode Go, DeepSeek, OpenRouter, Kimi, etc.) from ${target.name}.
  Use when the user wants ${target.name} to act as architect/lead/reviewer while delegating
  scoped coding, refactoring, tests, cross-vendor review, or overnight batch tasks to DSH
  via \`dsh headless --json\`, with live step-by-step progress visible in the DSH DevTeam Cockpit.
devteam-skill-version: ${SKILL_VERSION}
---

# DSH DevTeam Orchestrator (${target.name} \xD7 DSH)

Act as **Architect / Lead / Reviewer** (decomposition, micro-specs, diff review, integration),
and delegate scoped coding, testing, and cross-vendor review to **DSH (\`dsh --profile headless --json\`)**
backed by the user's local subscription pools and DevTeam budget guardrails.

Helper script (zero external dependencies, cross-platform macOS & Windows):
\`node "${scriptPosixPath}" <command>\`

## Standard Workflow

### 1. Check Live Subscription Quotas
\`\`\`bash
node "${scriptPosixPath}" quota
\`\`\`
Optionally refresh DSH routes if pool quotas shifted:
\`\`\`bash
node "${scriptPosixPath}" sync-routes
\`\`\`

### 2. Create a Crisp Task Sheet (\`tasks/T-NNN.md\`)
Never send vague one-liners to DSH. Define explicit \`allow\` globs and \`verify\` commands (see [references/task-template.md](./references/task-template.md)):
\`\`\`bash
node "${scriptPosixPath}" create-task \\
  --cwd "<repo_abs_path>" \\
  --title "Implement feature X" \\
  --role backend \\
  --allow "src/**,test/**" \\
  --verify "npm test" \\
  --goal "Concise spec and edge cases"
\`\`\`
Roles: \`backend\`, \`backend_senior\`, \`frontend\`, \`frontend_quick\`, \`review\`, \`scout\`, \`verifier\`, \`architect\`.

### 3. Dispatch to DSH Headless (with Live Cockpit Streaming)
\`\`\`bash
# Isolated git worktree coding task (branch task/T-NNN)
node "${scriptPosixPath}" dispatch \\
  --cwd "<repo_abs_path>" \\
  --task T-001 \\
  --role backend \\
  --worktree

# Readonly review / scout / verification task
node "${scriptPosixPath}" dispatch \\
  --cwd "<repo_abs_path>" \\
  --role review \\
  --readonly \\
  --prompt "Review git diff main...task/T-001 for bugs, security issues, and missing tests."
\`\`\`
Live visibility:
- Streams step & tool-call progress lines to \`stderr\` in real time.
- Simultaneously writes telemetry to \`~/.dsh/devteam/live-runs.json\` so the user can watch live in **DSH Desktop \u2192 DevTeam \u2192 \u9879\u76EE\u9A7E\u9A76\u8231** (with a one-click Stop button).
- Check or stop running workers anytime:
  \`\`\`bash
  node "${scriptPosixPath}" runs
  node "${scriptPosixPath}" kill --id <runId>
  \`\`\`

### 4. Review, Clean Relay Rework, and Merge
1. Inspect \`git -C "<repo>" diff --stat main...task/T-001\` and \`tasks/T-001.receipt.md\`.
2. If rework is needed, generate a compact ~3\u20135K Clean Relay prompt instead of resuming a bloated session:
   \`\`\`bash
   node "${scriptPosixPath}" relay --cwd "<repo_abs_path>" --task T-001
   \`\`\`
3. Merge cleanly into \`main\`:
   \`\`\`bash
   node "${scriptPosixPath}" merge --cwd "<repo_abs_path>" --task T-001
   \`\`\`

### 5. Sync Project Progress to DSH Cockpit & Nightly Queue
\`\`\`bash
node "${scriptPosixPath}" handoff --cwd "<repo_abs_path>" --note "Completed T-001; next: T-002"
node "${scriptPosixPath}" enqueue-nightly --cwd "<repo_abs_path>" --task T-002 --role backend
\`\`\`

## Guardrails
- Always use \`--worktree\` for non-trivial edits so parallel DSH workers never collide on files.
- Ensure the target repo has at least one git commit before using \`--worktree\`.
- Never bypass user quotas, spend modes, or credentials \u2014 always dispatch through DSH's configured providers.
`;
}
function buildDispatchWrapperScript(installedCliPath) {
  const safeCli = posixPath(installedCliPath);
  return `#!/usr/bin/env node
// Auto-generated by dsh-devteam v${SKILL_VERSION} Skill Installer (cross-platform macOS / Windows / Linux).
// Delegates cleanly to the installed \`dsh-devteam\` CLI bundle (zero external dependencies).
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawnSync } from 'node:child_process';

const INSTALLED_CLI = ${JSON.stringify(safeCli)};

function resolveDevteamCli() {
  const dshHome = process.env.DSH_HOME || path.join(os.homedir(), '.dsh');
  const candidates = [
    process.env.DEVTEAM_CLI,
    process.env.DEVTEAM_ROOT ? path.join(process.env.DEVTEAM_ROOT, 'dist', 'bin', 'devteam.mjs') : null,
    INSTALLED_CLI,
    path.join(dshHome, 'profiles', 'desktop', 'node_modules', 'dsh-devteam', 'dist', 'bin', 'devteam.mjs'),
    path.join(dshHome, 'profiles', 'web', 'node_modules', 'dsh-devteam', 'dist', 'bin', 'devteam.mjs'),
    path.join(dshHome, 'profiles', 'headless', 'node_modules', 'dsh-devteam', 'dist', 'bin', 'devteam.mjs'),
  ].filter(Boolean);

  for (const c of candidates) {
    if (fs.existsSync(c)) return c;
  }
  console.error('[dsh-devteam] Could not locate installed dsh-devteam CLI. Please reinstall dsh-devteam in DSH or set DEVTEAM_ROOT.');
  process.exit(1);
}

const cli = resolveDevteamCli();
const res = spawnSync(process.execPath, [cli, ...process.argv.slice(2)], {
  stdio: 'inherit',
  windowsHide: true,
});
process.exit(res.status ?? 1);
`;
}
var TASK_TEMPLATE_MD = `# Task Sheet & Project Config Reference

## Minimal \`tasks/T-NNN.md\`

\`\`\`markdown
---
id: T-001
title: "Implement feature X"
role: backend
risk: low
workflow: standard
allow: ["src/feature/**", "test/feature/**"]
deny: ["package.json"]
verify: ["npm test"]
---

# T-001 Implement feature X

## \u76EE\u6807
Clear functional outcome and edge cases.

## \u5FAE\u89C4\u683C\uFF08Micro-Spec\uFF09
- Input/Output contract or API shape
- Key files to create/edit
- Error handling requirements

## \u9A8C\u6536\u6807\u51C6
- [ ] Core logic implemented within \`allow\` scope
- [ ] Unit tests added and passing
- [ ] Write \`tasks/T-001.receipt.md\` with \`\u72B6\u6001: \u5B8C\u6210\` and verification summary
\`\`\`

## Optional Project-Local \`.devteam.yml\`

\`\`\`yaml
# workflowMode: fast | standard | strict
workflowMode: standard
leadWritable:
  - docs/**
  - tasks/**
  - README.md
\`\`\`
`;
function installSkill(targetId, { userHome = os3.homedir(), cliPath } = {}) {
  const target = TARGETS.find((t) => t.id === targetId);
  if (!target) throw new Error(`\u672A\u77E5\u76EE\u6807\u5BA2\u6237\u7AEF\uFF1A${targetId}`);
  const dir = target.skillDir(userHome);
  const scriptsDir = path14.join(dir, "scripts");
  const refsDir = path14.join(dir, "references");
  fs14.mkdirSync(scriptsDir, { recursive: true });
  fs14.mkdirSync(refsDir, { recursive: true });
  const scriptFile = path14.join(scriptsDir, "dispatch-dsh.mjs");
  const resolvedCli = cliPath || path14.join(KIT_ROOT, "dist", "bin", "devteam.mjs");
  fs14.writeFileSync(path14.join(dir, "SKILL.md"), buildSkillMarkdown(target, posixPath(scriptFile)), "utf8");
  fs14.writeFileSync(scriptFile, buildDispatchWrapperScript(resolvedCli), "utf8");
  fs14.writeFileSync(path14.join(refsDir, "task-template.md"), TASK_TEMPLATE_MD, "utf8");
  try {
    fs14.chmodSync(scriptFile, 493);
  } catch {
  }
  return {
    ok: true,
    target: targetId,
    skillDir: dir,
    version: SKILL_VERSION,
    message: `\u5DF2\u5B89\u88C5 dsh-devteam Skill (v${SKILL_VERSION}) \u5230 ${target.name}\uFF08${dir}\uFF09`
  };
}
function uninstallSkill(targetId, { userHome = os3.homedir() } = {}) {
  const target = TARGETS.find((t) => t.id === targetId);
  if (!target) throw new Error(`\u672A\u77E5\u76EE\u6807\u5BA2\u6237\u7AEF\uFF1A${targetId}`);
  const dir = target.skillDir(userHome);
  if (!fs14.existsSync(dir)) {
    return { ok: true, target: targetId, removed: false, message: `${target.name} \u672A\u5B89\u88C5\u6B64 Skill` };
  }
  fs14.rmSync(dir, { recursive: true, force: true });
  return { ok: true, target: targetId, removed: true, message: `\u5DF2\u4ECE ${target.name} \u5378\u8F7D dsh-devteam Skill` };
}

// src/cli/setup.ts
import fs15 from "node:fs";
import path15 from "node:path";

// src/host/runtime/router.ts
function isMetered(cfg, chName) {
  const pool = poolOf(cfg, chName);
  return cfg?.pools?.[pool]?.metered === true;
}
function computeWindowUrgency(windows, now = /* @__PURE__ */ new Date()) {
  const binding = bindingWindow(windows);
  if (!binding || binding.remaining <= 0) return { urgency: 0, hoursUntilReset: null };
  let soonestHrs = null;
  for (const w of windows || []) {
    if (!w?.resetsAt) continue;
    const ms = new Date(w.resetsAt).getTime() - now.getTime();
    if (!Number.isFinite(ms) || ms <= 0) continue;
    const hrs = ms / 36e5;
    if (soonestHrs === null || hrs < soonestHrs) soonestHrs = hrs;
  }
  if (soonestHrs === null) return { urgency: binding.remaining * 0.05, hoursUntilReset: null };
  return {
    urgency: binding.remaining / Math.max(0.5, soonestHrs),
    hoursUntilReset: Math.round(soonestHrs * 10) / 10
  };
}
function evaluateChannel(cfg, chName, role, {
  home,
  probeSnapshot,
  writeTask = false,
  strictProbe = false,
  spendMode,
  cashSpend,
  now = /* @__PURE__ */ new Date()
} = {}) {
  const ch = cfg?.channels?.[chName];
  if (!ch) return { ok: false, reason: `\u672A\u77E5\u901A\u9053 ${chName}`, remaining: null, urgency: 0, hoursUntilReset: null, metered: false };
  const mode = spendMode || cfg?.policy?.spendMode || "balanced";
  const pool = poolOf(cfg, chName);
  const poolSpec = cfg?.pools?.[pool] || {};
  const metered = poolSpec.metered === true;
  const snap = probeSnapshot || loadProbeSnapshot(home);
  const probe = snap?.pools?.[pool];
  const binding = bindingWindow(probe?.windows);
  const rem = binding ? binding.remaining : null;
  const { urgency, hoursUntilReset } = computeWindowUrgency(probe?.windows, now);
  const minFloor = cfg?.policy?.preflightMinRemaining ?? 0.1;
  const park = activePark(pool, { home, now });
  if (park) {
    if (park.manual) return { ok: false, reason: `\u989D\u5EA6\u6C60 ${pool} \u5DF2\u624B\u52A8\u505C\u7528`, remaining: rem, urgency: 0, hoursUntilReset, metered };
    if (rem !== null && rem >= minFloor) {
      try {
        clearPool(pool, { home });
      } catch {
      }
    } else {
      return { ok: false, reason: `\u989D\u5EA6\u6C60 ${pool} \u7B49\u91CD\u7F6E\u81F3 ${park.untilText}`, remaining: rem, urgency: 0, hoursUntilReset, metered };
    }
  }
  if (metered) {
    if (mode === "saver") {
      return { ok: false, reason: "\u7701\u94B1\u6A21\u5F0F\uFF1A\u7981\u7528\u6309\u91CF\u515C\u5E95\uFF0C\u7B49\u5F85\u8BA2\u9605\u6C60\u91CD\u7F6E", remaining: null, urgency: 0, hoursUntilReset: null, metered: true };
    }
    if (mode === "balanced" && cashSpend) {
      const limits = cfg?.policy?.cashBudget || { dailyLimit: 15, monthlyLimit: 150 };
      if (cashSpend.todayMeteredCost >= limits.dailyLimit) {
        return {
          ok: false,
          reason: `\u5DF2\u8FBE\u6BCF\u65E5\u6309\u91CF\u73B0\u91D1\u7EA2\u7EBF\uFF08\xA5${cashSpend.todayMeteredCost.toFixed(2)} / \xA5${limits.dailyLimit}\uFF09`,
          remaining: 0,
          urgency: 0,
          hoursUntilReset: null,
          metered: true
        };
      }
      if (cashSpend.monthMeteredCost >= limits.monthlyLimit) {
        return {
          ok: false,
          reason: `\u5DF2\u8FBE\u6BCF\u6708\u6309\u91CF\u73B0\u91D1\u7EA2\u7EBF\uFF08\xA5${cashSpend.monthMeteredCost.toFixed(2)} / \xA5${limits.monthlyLimit}\uFF09`,
          remaining: 0,
          urgency: 0,
          hoursUntilReset: null,
          metered: true
        };
      }
    }
    if (probe?.balance && probe.balance.available === false) {
      return { ok: false, reason: `\u6309\u91CF\u6C60 ${pool} \u4F59\u989D\u4E0D\u8DB3`, remaining: 0, urgency: 0, hoursUntilReset: null, metered: true };
    }
    return { ok: true, reason: "\u6309\u91CF\u515C\u5E95", remaining: null, urgency: 0, hoursUntilReset: null, metered: true };
  }
  if (strictProbe && probe?.hasProbe && probe?.error) {
    return { ok: false, reason: `\u989D\u5EA6\u6C60 ${pool} \u63A2\u6D4B\u5931\u8D25\uFF1A${probe.error}`, remaining: null, urgency: 0, hoursUntilReset: null, metered: false };
  }
  if (rem !== null && rem <= 0) {
    return { ok: false, reason: `\u989D\u5EA6\u6C60 ${pool} \u7684\u300C${binding?.label || "\u7A97\u53E3"}\u300D\u989D\u5EA6\u5DF2\u7528\u5C3D`, remaining: 0, urgency: 0, hoursUntilReset, metered: false };
  }
  const budget = poolSpec.budget || {};
  if (rem !== null && typeof budget.tierMin === "number" && budget.tierMin > 0 && rem < budget.tierMin) {
    const reserved = Array.isArray(budget.reservedRoles) ? budget.reservedRoles : [];
    if (!reserved.includes(role)) {
      return {
        ok: false,
        reason: `\u989D\u5EA6\u6C60 ${pool} \u4F59\u91CF ${Math.round(rem * 100)}% < ${Math.round(budget.tierMin * 100)}%\uFF0C\u4FDD\u7559\u7ED9\u9AD8\u89C4\u683C\u89D2\u8272`,
        remaining: rem,
        urgency: 0,
        hoursUntilReset,
        metered: false
      };
    }
  }
  if (writeTask && rem !== null && rem < minFloor) {
    return {
      ok: false,
      reason: `\u989D\u5EA6\u6C60 ${pool} \u4F59\u91CF ${Math.round(rem * 100)}% \u4F4E\u4E8E\u5199\u4EFB\u52A1\u9608\u503C ${Math.round(minFloor * 100)}%`,
      remaining: rem,
      urgency: 0,
      hoursUntilReset,
      metered: false
    };
  }
  return { ok: true, reason: "", remaining: rem, urgency, hoursUntilReset, metered: false };
}
function candidateChannels(cfg, role) {
  const roleSpec = cfg?.roles?.[role];
  if (!roleSpec) return [];
  const raw = [...roleSpec.chain || []];
  const aTierRoles = cfg?.policy?.aTierRoles || [];
  if (aTierRoles.includes(role)) {
    for (const poolSpec of Object.values(cfg.pools || {})) {
      const ch = poolSpec?.budget?.aTierChannel;
      if (ch && cfg.channels?.[ch] && !raw.includes(ch)) raw.push(ch);
    }
  }
  const dedup = [...new Set(raw)].filter((c) => Boolean(cfg.channels?.[c]));
  const subs = dedup.filter((c) => !isMetered(cfg, c));
  const metered = dedup.filter((c) => isMetered(cfg, c));
  return [...subs, ...metered];
}
function pickChannel(cfg, role, {
  currentChannel = null,
  excludeChannel = null,
  excludeVendor = null,
  home,
  probeSnapshot,
  writeTask = false,
  strictProbe = false,
  respectStickiness = true,
  spendMode,
  cashSpend,
  now = /* @__PURE__ */ new Date()
} = {}) {
  const mode = spendMode || cfg?.policy?.spendMode || "balanced";
  const candidates = candidateChannels(cfg, role).filter((ch) => {
    if (excludeChannel && ch === excludeChannel) return false;
    if (excludeVendor && cfg.channels?.[ch]?.vendor === excludeVendor) return false;
    return true;
  });
  if (!candidates.length) {
    return { channel: null, metered: false, skipped: [], reason: "\u65E0\u53EF\u7528\u5019\u9009\u901A\u9053" };
  }
  const snap = probeSnapshot || loadProbeSnapshot(home);
  const skipped = [];
  if (respectStickiness && !excludeChannel) {
    const sticky = currentChannel || getStickiness(role, {
      home,
      ttlMinutes: cfg?.policy?.stickinessMinutes ?? 15,
      now
    });
    if (sticky && candidates.includes(sticky) && !isMetered(cfg, sticky)) {
      const ev = evaluateChannel(cfg, sticky, role, { home, probeSnapshot: snap, writeTask, strictProbe, spendMode: mode, cashSpend, now });
      if (ev.ok) {
        return { channel: sticky, metered: false, skipped: [], reason: "\u7C98\u6027\u547D\u4E2D\uFF08\u4FDD\u62A4 KV Cache\uFF09", remaining: ev.remaining, urgency: ev.urgency };
      }
    }
  }
  const healthySubs = [];
  let meteredFallback = null;
  let blockedByBudget = false;
  for (const ch of candidates) {
    const ev = evaluateChannel(cfg, ch, role, { home, probeSnapshot: snap, writeTask, strictProbe, spendMode: mode, cashSpend, now });
    if (!ev.ok) {
      if (ev.metered && (ev.reason.includes("\u7701\u94B1\u6A21\u5F0F") || ev.reason.includes("\u73B0\u91D1\u7EA2\u7EBF"))) blockedByBudget = true;
      skipped.push({ channel: ch, reason: ev.reason });
      continue;
    }
    if (ev.metered) {
      if (!meteredFallback) meteredFallback = { channel: ch, ev };
    } else {
      healthySubs.push({ channel: ch, ev, chainIdx: candidates.indexOf(ch) });
    }
  }
  if (healthySubs.length > 0) {
    const isATier = (cfg.policy?.aTierRoles || []).includes(role);
    healthySubs.sort((a, b) => {
      const aLow = a.ev.remaining !== null && a.ev.remaining < 0.2 ? 1 : 0;
      const bLow = b.ev.remaining !== null && b.ev.remaining < 0.2 ? 1 : 0;
      if (aLow !== bLow) return aLow - bLow;
      if (mode !== "sprint" && isATier && Math.abs(b.ev.urgency - a.ev.urgency) >= 0.08) {
        return b.ev.urgency - a.ev.urgency;
      }
      return a.chainIdx - b.chainIdx;
    });
    const best = healthySubs[0];
    if (home) {
      try {
        recordStickiness(role, best.channel, { home, now });
      } catch {
      }
    }
    const urgencyNote = best.ev.hoursUntilReset !== null && best.ev.hoursUntilReset <= 5 ? `\u4F18\u5148\u6D88\u8017\u5FEB\u91CD\u7F6E\u7A97\u53E3\uFF08${best.ev.hoursUntilReset}h \u540E\u91CD\u7F6E\uFF09` : skipped.length ? `\u5DF2\u8DF3\u8FC7 ${skipped.length} \u4E2A\u4E0D\u53EF\u7528\u901A\u9053` : "\u9996\u9009\u53EF\u7528";
    return {
      channel: best.channel,
      metered: false,
      skipped,
      remaining: best.ev.remaining,
      urgency: best.ev.urgency,
      reason: urgencyNote
    };
  }
  if (meteredFallback) {
    return {
      channel: meteredFallback.channel,
      metered: true,
      skipped,
      remaining: null,
      reason: "\u5168\u90E8\u8BA2\u9605\u6C60\u4E0D\u53EF\u7528\uFF0C\u56DE\u843D\u81F3\u6309\u91CF\u515C\u5E95"
    };
  }
  return {
    channel: null,
    metered: false,
    blockedByBudget,
    skipped,
    reason: blockedByBudget ? "\u8BA2\u9605\u6C60\u6682\u4E0D\u53EF\u7528\uFF0C\u4E14\u6309\u91CF\u515C\u5E95\u5DF2\u88AB\u7701\u94B1\u6A21\u5F0F/\u73B0\u91D1\u7EA2\u7EBF\u62E6\u622A" : "\u6240\u6709\u5019\u9009\u901A\u9053\u5747\u4E0D\u53EF\u7528"
  };
}

// src/cli/setup.ts
var BLOCK_START = "# >>> DEVTEAM-V2-MANAGED-START >>>";
var BLOCK_END = "# <<< DEVTEAM-V2-MANAGED-END <<<";
async function planProfilePatch(cfg, { profile = "desktop", home, probe = true, fetchImpl } = {}) {
  const snap = probe ? await probeAllPools(cfg, { home, fetchImpl, persist: true }) : { checkedAt: null, pools: {} };
  const caps = channelCapabilities(cfg, home);
  const decisions = [];
  for (const [role, spec] of Object.entries(cfg.roles || {})) {
    if (role === "lead" || !spec.tool || spec.enabled === false) continue;
    const pick = pickChannel(cfg, role, {
      home,
      probeSnapshot: snap,
      strictProbe: probe,
      respectStickiness: false
    });
    const chName = pick.channel || spec.chain[0];
    const ch = cfg.channels[chName];
    const supportedEfforts = caps[chName]?.efforts || [];
    const effort = spec.effort && supportedEfforts.includes(spec.effort) ? spec.effort : null;
    decisions.push({
      role,
      tool: spec.tool,
      rowId: `tool-${role.replace(/_/g, "-")}`,
      channel: chName,
      provider: ch.provider,
      model: ch.model,
      effort,
      metered: pick.metered,
      reason: pick.reason,
      skipped: pick.skipped
    });
  }
  const lines = [
    BLOCK_START,
    `# Generated by dsh-devteam setup for profile "${profile}" (${(/* @__PURE__ */ new Date()).toISOString()})`
  ];
  if (decisions.length > 0) {
    lines.push("- insert:");
  } else {
    lines.push("# All subagent roles are currently disabled.");
  }
  decisions.forEach((d, idx) => {
    lines.push(`    - id: ${d.rowId}`);
    lines.push(`      name: '@deepseek-ai/dsh-tool-subagent'`);
    lines.push("      config:");
    lines.push(`        provider: ${cfg.dsh?.subagentBackend || "spawn"}`);
    lines.push(`        toolName: ${d.tool}`);
    lines.push("        maxDepth: 1");
    lines.push("        agentOptions:");
    lines.push(`          provider: ${d.provider}`);
    lines.push(`          model: ${d.model}`);
    if (d.effort) lines.push(`          reasoningEffort: ${d.effort}`);
    lines.push("        modelSelection: true");
    if (idx === 0) lines.push("        modelDiscovery: true");
  });
  lines.push(BLOCK_END);
  return { profile, yamlBlock: lines.join("\n") + "\n", decisions, snapshot: snap };
}
function applyManagedBlock(existingText, yamlBlock) {
  const rx = new RegExp(`${BLOCK_START}[\\s\\S]*?${BLOCK_END}\\r?\\n?`, "m");
  if (rx.test(existingText)) return existingText.replace(rx, yamlBlock);
  let base = existingText;
  const nonComment = base.replace(/^\s*#.*$/gm, "").trim();
  if (nonComment === "[]") {
    base = base.replace(/^\s*\[\]\s*$/m, "").trimEnd();
  }
  const sep = base.endsWith("\n") || !base ? "" : "\n";
  return `${base}${sep}
${yamlBlock}`;
}
async function runSetup({
  profile = "desktop",
  dryRun = false,
  probe = true,
  home,
  configFile
} = {}) {
  const cfg = loadConfig({ file: configFile, home });
  const plan = await planProfilePatch(cfg, { profile, home, probe });
  const patchFile = path15.join(dshHome(home), "profiles", profile, "cordis.patch.yml");
  if (!dryRun) {
    fs15.mkdirSync(path15.dirname(patchFile), { recursive: true });
    const prev = fs15.existsSync(patchFile) ? fs15.readFileSync(patchFile, "utf8") : "";
    if (prev) fs15.writeFileSync(`${patchFile}.bak-${Date.now()}`, prev, "utf8");
    fs15.writeFileSync(patchFile, applyManagedBlock(prev, plan.yamlBlock), "utf8");
  }
  return { patchFile, kitRoot: KIT_ROOT, dryRun, ...plan };
}

// src/cli/main.ts
var args = process.argv.slice(2);
var cmd = (args[0] || "help").toLowerCase();
var hasFlag = (f) => args.includes(f);
var flagVal = (f, fallback = "") => {
  for (let i = 1; i < args.length; i++) {
    if (args[i] === f && args[i + 1] && !args[i + 1].startsWith("--")) return args[i + 1];
    if (args[i].startsWith(`${f}=`)) return args[i].slice(f.length + 1);
  }
  return fallback;
};
var fmtK2 = (n) => n >= 1e9 ? `${(n / 1e9).toFixed(2)}B` : n >= 1e6 ? `${(n / 1e6).toFixed(2)}M` : n >= 1e3 ? `${(n / 1e3).toFixed(1)}K` : String(Math.round(n || 0));
var HELP2 = `dsh-devteam CLI (macOS & Windows \xB7 Zero-Dependency Node ESM)

Core & Setup:
  dsh-devteam discover [--profile desktop] [--force]
                                    \u81EA\u52A8\u626B\u63CF DSH \u5DF2\u914D\u7F6E\u7684\u4F9B\u5E94\u5546\u4E0E\u6A21\u578B\uFF0C\u751F\u6210/\u540C\u6B65\u9ED8\u8BA4\u914D\u7F6E
  dsh-devteam check                 \u6821\u9A8C\u914D\u7F6E\u4E0E\u89D2\u8272\u5DE5\u5177\u552F\u4E00\u6027
  dsh-devteam quota [--json]        \u5E76\u53D1\u63A2\u6D4B\u6240\u6709\u8BA2\u9605\u6C60\u989D\u5EA6\u4E0E\u4F59\u989D
  dsh-devteam usage [--range 7d] [--json]
                                    \u5206\u6790\u5168\u91CF\u4F1A\u8BDD Token \u6D88\u8017\u3001\u6210\u672C\u4E0E\u5F02\u5E38\u8BCA\u65AD
  dsh-devteam setup [--profile desktop] [--dry-run] [--no-probe]
                                    \u5B89\u5168\u751F\u6210/\u66F4\u65B0 DSH Profile \u59D4\u6D3E\u8DEF\u7531
  dsh-devteam sync-routes           \u540C\u65F6\u66F4\u65B0 headless \u4E0E desktop \u59D4\u6D3E\u8DEF\u7531
  dsh-devteam doctor                \u5168\u9762\u81EA\u68C0\u73AF\u5883\u3001\u51ED\u636E\u3001\u63A2\u9488\u4E0E\u81EA\u5B9A\u4E49\u9002\u914D\u5668
  dsh-devteam init                  \u5728\u5F53\u524D\u76EE\u5F55\u521D\u59CB\u5316\u9879\u76EE\u6A21\u677F
  dsh-devteam scaffold-provider <id> \u5728 ~/.dsh/devteam/providers/<id>.ts \u751F\u6210\u4F9B\u5E94\u5546\u6A21\u677F

Orchestration (used by Antigravity / Claude Code / Codex skills):
  dsh-devteam create-task --cwd <dir> --title <t> [--role backend] [--allow a,b] [--verify cmd] [--goal g]
  dsh-devteam dispatch --cwd <dir> [--task T-NNN] [--role backend] [--worktree] [--readonly] [--prompt p] [--dry-run]
  dsh-devteam runs                  \u67E5\u770B\u6240\u6709\u8FD0\u884C\u4E2D\u4E0E\u8FD1\u671F DSH Subagent \u5B9E\u65F6\u8F68\u8FF9
  dsh-devteam kill --id <runId>     \u505C\u6B62\u5931\u63A7\u7684 DSH Subagent
  dsh-devteam relay --cwd <dir> --task T-NNN
  dsh-devteam merge --cwd <dir> --task T-NNN
  dsh-devteam handoff --cwd <dir> [--note "..."]
  dsh-devteam enqueue-nightly --cwd <dir> --task T-NNN [--role backend]
  dsh-devteam install-skill [antigravity|claude-code|codex|all]
  dsh-devteam uninstall-skill <antigravity|claude-code|codex>
`;
function gitCmd(cwd, gArgs, { allowFail = false } = {}) {
  try {
    return execFileSync3("git", gArgs, {
      cwd,
      encoding: "utf8",
      windowsHide: true,
      env: crossPlatformEnv(),
      stdio: ["ignore", "pipe", "pipe"]
    }).trim();
  } catch (err) {
    if (allowFail) return "";
    throw new Error(`git ${gArgs.join(" ")} failed: ${err.stderr || err.message}`);
  }
}
function ensureWorktree(repoRoot, taskId) {
  const branch = `task/${taskId}`;
  const wtDir = path16.join(repoRoot, ".agents", "worktrees", taskId);
  if (fs16.existsSync(wtDir)) return { wtDir, branch, created: false };
  fs16.mkdirSync(path16.dirname(wtDir), { recursive: true });
  const branchExists = Boolean(gitCmd(repoRoot, ["rev-parse", "--verify", "-q", `refs/heads/${branch}`], { allowFail: true }));
  if (branchExists) gitCmd(repoRoot, ["worktree", "add", wtDir, branch]);
  else gitCmd(repoRoot, ["worktree", "add", "-b", branch, wtDir]);
  const srcTask = path16.join(repoRoot, "tasks", `${taskId}.md`);
  const dstTask = path16.join(wtDir, "tasks", `${taskId}.md`);
  if (fs16.existsSync(srcTask) && !fs16.existsSync(dstTask)) {
    fs16.mkdirSync(path16.dirname(dstTask), { recursive: true });
    fs16.copyFileSync(srcTask, dstTask);
  }
  return { wtDir, branch, created: true };
}
async function runDispatch() {
  const cwd = path16.resolve(flagVal("--cwd", process.cwd()));
  if (!fs16.existsSync(cwd)) throw new Error(`\u5DE5\u4F5C\u76EE\u5F55\u4E0D\u5B58\u5728\uFF1A${cwd}`);
  const role = flagVal("--role", "backend");
  const taskId = flagVal("--task", "").trim() || null;
  const readonly = hasFlag("--readonly") || ["review", "scout", "verifier", "architect"].includes(role);
  const useWorktree = hasFlag("--worktree") && Boolean(taskId) && !readonly;
  const dryRun = hasFlag("--dry-run");
  const timeoutSec = Number(flagVal("--timeout", "900")) || 900;
  let runCwd = cwd;
  let branch = null;
  let repoRoot = cwd;
  const gitTop = gitCmd(cwd, ["rev-parse", "--show-toplevel"], { allowFail: true });
  if (gitTop) repoRoot = path16.resolve(gitTop);
  if (useWorktree && taskId) {
    if (!gitTop) throw new Error(`--worktree \u9700\u8981 git \u4ED3\u5E93\uFF1A${cwd}`);
    if (dryRun) {
      runCwd = path16.join(repoRoot, ".agents", "worktrees", taskId);
      branch = `task/${taskId}`;
    } else {
      const wt = ensureWorktree(repoRoot, taskId);
      runCwd = wt.wtDir;
      branch = wt.branch;
    }
  }
  let prompt = flagVal("--prompt", "");
  if (!prompt && taskId) {
    prompt = buildCleanRelayPack({ workspacePath: repoRoot, taskId }).prompt;
  }
  if (!prompt) throw new Error('\u5FC5\u987B\u63D0\u4F9B --task T-NNN \u6216 --prompt "<\u4EFB\u52A1\u6307\u4EE4>"');
  const extra = flagVal("--extra", "");
  if (extra) prompt += `

## \u8865\u5145\u8981\u6C42
${extra}`;
  const permissionMode = readonly ? "read-only" : flagVal("--permission-mode", "workspace-write");
  const dshArgs = [
    "--profile",
    flagVal("--profile", "headless"),
    "--permission-mode",
    permissionMode,
    "--approval-policy",
    "never",
    "--json"
  ];
  if (!readonly && gitTop && useWorktree) {
    dshArgs.push("--add-dir", path16.join(repoRoot, ".git"));
  }
  dshArgs.push("-");
  if (dryRun) {
    console.log(JSON.stringify({
      dryRun: true,
      role,
      taskId,
      readonly,
      repoRoot,
      runCwd,
      branch,
      command: `dsh ${dshArgs.join(" ")}`,
      promptChars: prompt.length,
      promptPreview: prompt.slice(0, 600)
    }, null, 2));
    return 0;
  }
  const dsh = resolveDshSpawn();
  const child = spawn(dsh.command, dshArgs, {
    cwd: runCwd,
    shell: dsh.shell,
    windowsHide: true,
    stdio: ["pipe", "pipe", "pipe"],
    env: crossPlatformEnv({
      TEAM_MODE: "on",
      TEAM_ROLE: role,
      ...taskId ? { TEAM_TASK: taskId } : {}
    })
  });
  const tracker = createNdjsonEventTracker({
    source: "antigravity",
    pid: child.pid || 0,
    workspacePath: repoRoot,
    workspaceTitle: path16.basename(repoRoot),
    taskId,
    role,
    onProgress: (line) => console.error(line)
  });
  console.error(`[dsh-devteam] Run ${tracker.id} started (pid=${child.pid || "?"}, role=${role}${taskId ? `, task=${taskId}` : ""}) \u2014 live in DSH Cockpit!`);
  let stderrTail = "";
  const rawJson = hasFlag("--json");
  child.stdout?.on("data", (chunk) => {
    if (rawJson) process.stdout.write(chunk);
    tracker.feed(chunk);
  });
  child.stderr?.on("data", (chunk) => {
    const s = String(chunk);
    stderrTail = (stderrTail + s).slice(-1200);
    if (/error|warn|fail/i.test(s)) process.stderr.write(s);
  });
  const timer = setTimeout(() => {
    console.error(`[dsh-devteam] Timeout after ${timeoutSec}s, terminating child...`);
    try {
      child.kill("SIGTERM");
    } catch {
    }
  }, timeoutSec * 1e3);
  child.stdin?.write(prompt);
  child.stdin?.end();
  const exitCode = await new Promise((resolve) => {
    child.on("close", (code) => resolve(typeof code === "number" ? code : 1));
    child.on("error", (err) => {
      console.error(`[dsh-devteam] Failed to launch dsh: ${err.message}`);
      resolve(1);
    });
  });
  clearTimeout(timer);
  const done = tracker.finish(exitCode, stderrTail);
  if (!rawJson && done.finalText) console.log(done.finalText);
  if (gitTop && !readonly) {
    const stat = branch ? gitCmd(repoRoot, ["diff", "--stat", `main...${branch}`], { allowFail: true }) || gitCmd(runCwd, ["status", "--short"], { allowFail: true }) : gitCmd(runCwd, ["status", "--short"], { allowFail: true });
    console.error(`
[dsh-devteam] Finished (exit=${exitCode}). Workspace changes:
${stat || "(clean)"}`);
  }
  return exitCode;
}
async function main() {
  if (cmd === "help" || cmd === "-h" || cmd === "--help") {
    console.log(HELP2);
    return 0;
  }
  if (cmd === "discover") {
    const profile = flagVal("--profile", "desktop");
    const force = hasFlag("--force");
    const target = defaultConfigPath();
    if (force || !fs16.existsSync(target)) {
      const { config, discovered } = buildDefaultConfigFromDsh({ profile });
      saveConfig(config, { file: target });
      console.log(`\u5DF2\u4ECE DSH (${profile}) \u81EA\u52A8\u53D1\u73B0 ${discovered.length} \u4E2A\u4F9B\u5E94\u5546\u3001${Object.keys(config.channels).length} \u4E2A\u6A21\u578B\u901A\u9053\uFF0C\u5199\u5165\u9ED8\u8BA4\u914D\u7F6E\uFF1A${target}`);
    } else {
      const merged = mergeDshIntoConfig(loadConfig({ file: target }), { profile });
      saveConfig(merged.config, { file: target });
      console.log(`\u5DF2\u5C06 DSH (${profile}) \u8D44\u6E90\u975E\u7834\u574F\u6027\u540C\u6B65\u81F3 ${target}\uFF08\u65B0\u589E\u6C60 ${merged.addedPools.length} \u4E2A\uFF0C\u65B0\u589E\u901A\u9053 ${merged.addedChannels.length} \u4E2A\uFF09\u3002`);
    }
    return 0;
  }
  if (cmd === "check") {
    const cfg = loadConfig();
    const errs = validateConfig(cfg);
    if (errs.length) {
      console.error("\u914D\u7F6E\u6821\u9A8C\u5931\u8D25\uFF1A");
      for (const e of errs) console.error(`  - ${e}`);
      return 1;
    }
    console.log(`\u914D\u7F6E\u6821\u9A8C\u901A\u8FC7\uFF1A${Object.keys(cfg.pools).length} \u4E2A\u989D\u5EA6\u6C60\uFF0C${Object.keys(cfg.channels).length} \u6761\u901A\u9053\uFF0C${Object.keys(cfg.roles).length} \u4E2A\u89D2\u8272\u3002`);
    return 0;
  }
  if (cmd === "quota") {
    const cfg = loadConfig();
    const t0 = Date.now();
    const snap = await probeAllPools(cfg, { persist: true });
    if (hasFlag("--json")) {
      console.log(JSON.stringify(snap, null, 2));
      return 0;
    }
    console.log(`\u989D\u5EA6\u63A2\u6D4B\u5B8C\u6210\uFF08${Date.now() - t0} ms\uFF0C\u65F6\u95F4 ${snap.checkedAt}\uFF09\uFF1A`);
    for (const [pid, info] of Object.entries(snap.pools)) {
      const label = (cfg.pools[pid]?.label || pid).padEnd(16);
      const park = activePark(pid);
      const status = park ? park.manual ? "\u5DF2\u505C\u7528" : `\u7B49\u91CD\u7F6E ${park.untilText}` : info.error ? `\u5F02\u5E38: ${info.error}` : "\u53EF\u7528";
      const wins = (info.windows || []).map((w) => `${w.label} ${Math.round(w.remaining * 100)}%`).join(" | ");
      const bal = info.balance ? `\u4F59\u989D ${info.balance.amount} ${info.balance.currency}` : "";
      const b = bindingWindow(info.windows);
      const tail = [wins, bal, info.note].filter(Boolean).join(" \xB7 ") || (b ? `${Math.round(b.remaining * 100)}%` : "\u2014");
      console.log(`  ${label} [${status}]  ${tail}`);
    }
    return 0;
  }
  if (cmd === "usage") {
    const cfg = loadConfig();
    const range = flagVal("--range", "7d");
    const metric = flagVal("--metric", "weighted");
    const data = buildUsageAnalytics(cfg, { range, metric });
    if (hasFlag("--json")) {
      console.log(JSON.stringify(data, null, 2));
      return 0;
    }
    const k = data.kpi;
    console.log(`DevTeam \u7528\u91CF\u62A5\u544A\uFF08\u6700\u8FD1 ${range}\uFF09\uFF1A`);
    console.log(`  \u4F1A\u8BDD\u6570\uFF1A${k.sessionCount} | \u603B\u6B65\u6570\uFF1A${k.totalSteps} | \u7F13\u5B58\u547D\u4E2D\u7387\uFF1A${k.cacheHitPct}%`);
    console.log(`  \u603B\u6D88\u8017\uFF1A${fmtK2(k.totalTokens)} | \u52A0\u6743\uFF1A${fmtK2(k.weightedTokens)} | \u7B49\u6548\u8D39\u7528\uFF1A\xA5${k.equivalentCost}`);
    console.log(`  \u5747\u6B65\u4E0A\u4E0B\u6587\uFF1A${fmtK2(k.avgPromptPerStep)} [${k.contextHealth}] | \u5F02\u5E38\u4F1A\u8BDD\uFF1A${k.anomalyCount} \u4E2A`);
    return 0;
  }
  if (cmd === "setup") {
    const profile = flagVal("--profile", "desktop");
    const dryRun = hasFlag("--dry-run");
    const probe = !hasFlag("--no-probe");
    const res = await runSetup({ profile, dryRun, probe });
    console.log(`
${dryRun ? "[DRY-RUN] " : ""}Profile "${profile}" \u59D4\u6D3E\u8DEF\u7531\u51B3\u7B56\uFF1A`);
    for (const d of res.decisions) {
      console.log(`  ${d.role.padEnd(15)} (${d.tool.padEnd(18)}) -> ${d.channel} (${d.provider}/${d.model})${d.effort ? ` [effort=${d.effort}]` : ""}  // ${d.reason}`);
    }
    if (!dryRun) console.log(`
\u5DF2\u5199\u5165\u53D7\u7BA1\u5757\u81F3\uFF1A${res.patchFile}`);
    return 0;
  }
  if (cmd === "sync-routes") {
    await runSetup({ profile: "headless", probe: true });
    if (!hasFlag("--headless-only")) await runSetup({ profile: "desktop", probe: true });
    console.log("\u5DF2\u540C\u6B65 headless \u4E0E desktop \u59D4\u6D3E\u8DEF\u7531\u3002");
    return 0;
  }
  if (cmd === "dispatch") return runDispatch();
  if (cmd === "runs") {
    const runs = loadLiveRuns();
    if (hasFlag("--json")) {
      console.log(JSON.stringify(runs, null, 2));
      return 0;
    }
    if (!runs.length) {
      console.log("\u5F53\u524D\u65E0\u8FD0\u884C\u4E2D\u6216\u8FD1\u671F DSH Subagent\u3002");
      return 0;
    }
    for (const r of runs) {
      console.log(`[${r.status.toUpperCase()}] ${r.id} | ${r.workspaceTitle} ${r.taskId || ""} (${r.role}) | Step #${r.step} \xB7 ${Math.round((r.promptTokens || 0) / 1e3)}K | \u25B8 ${r.currentAction}`);
      for (const ev of (r.recentEvents || []).slice(-5)) {
        console.log(`    ${ev.at.slice(11, 19)} #${ev.step} ${ev.text}`);
      }
    }
    return 0;
  }
  if (cmd === "kill") {
    const id = flagVal("--id", args[1] || "");
    if (!id) {
      console.error("\u7528\u6CD5\uFF1Adsh-devteam kill --id <runId>");
      return 1;
    }
    const res = killLiveRun(id);
    console.log(JSON.stringify(res, null, 2));
    return res.ok ? 0 : 1;
  }
  if (cmd === "create-task") {
    const cwd = path16.resolve(flagVal("--cwd", process.cwd()));
    const title = flagVal("--title", "");
    if (!title) {
      console.error("\u9700\u8981 --title");
      return 1;
    }
    const allowRaw = flagVal("--allow", "");
    const verifyRaw = flagVal("--verify", "");
    const res = createTaskSheet({
      workspacePath: cwd,
      taskId: flagVal("--task", "") || void 0,
      title,
      role: flagVal("--role", "backend"),
      risk: flagVal("--risk", "low"),
      workflowMode: flagVal("--workflow", "standard"),
      allow: allowRaw ? allowRaw.split(",").map((s) => s.trim()).filter(Boolean) : ["src/**", "test/**"],
      verify: verifyRaw ? verifyRaw.split(",").map((s) => s.trim()).filter(Boolean) : ["npm test"],
      goal: flagVal("--goal", title)
    });
    console.log(JSON.stringify({ ok: true, ...res }, null, 2));
    return 0;
  }
  if (cmd === "relay") {
    const cwd = path16.resolve(flagVal("--cwd", process.cwd()));
    const taskId = flagVal("--task", args[1] || "");
    if (!taskId) {
      console.error("\u9700\u8981 --task T-NNN");
      return 1;
    }
    console.log(buildCleanRelayPack({ workspacePath: cwd, taskId }).prompt);
    return 0;
  }
  if (cmd === "merge") {
    const cwd = path16.resolve(flagVal("--cwd", process.cwd()));
    const taskId = flagVal("--task", args[1] || "");
    if (!taskId) {
      console.error("\u9700\u8981 --task T-NNN");
      return 1;
    }
    const res = mergeTaskBranch({ workspacePath: cwd, taskId });
    console.log(JSON.stringify(res, null, 2));
    return res.ok ? 0 : 1;
  }
  if (cmd === "handoff") {
    const cwd = path16.resolve(flagVal("--cwd", process.cwd()));
    const nextRaw = flagVal("--next", "");
    const res = generateHandoffSnapshot({
      cwd,
      note: flagVal("--note", ""),
      nextSteps: nextRaw ? nextRaw.split(";").map((s) => s.trim()).filter(Boolean) : []
    });
    console.log(JSON.stringify({ ok: true, file: res.file }, null, 2));
    return 0;
  }
  if (cmd === "enqueue-nightly") {
    const cwd = path16.resolve(flagVal("--cwd", process.cwd()));
    const taskId = flagVal("--task", "");
    if (!taskId) {
      console.error("\u9700\u8981 --task T-NNN");
      return 1;
    }
    const job = enqueueNightlyJob({
      workspacePath: cwd,
      workspaceTitle: path16.basename(cwd),
      taskId,
      title: flagVal("--title", taskId),
      role: flagVal("--role", "backend")
    });
    console.log(JSON.stringify({ ok: true, job }, null, 2));
    return 0;
  }
  if (cmd === "install-skill") {
    const raw = (args[1] || "all").toLowerCase();
    const list = raw === "all" ? ["antigravity", "claude-code", "codex"] : ["antigravity", "claude-code", "codex"].includes(raw) ? [raw] : [];
    if (!list.length) {
      console.error("\u7528\u6CD5\uFF1Adsh-devteam install-skill [antigravity|claude-code|codex|all]");
      return 1;
    }
    for (const id of list) {
      const r = installSkill(id);
      console.log(r.message);
    }
    return 0;
  }
  if (cmd === "uninstall-skill") {
    const raw = (args[1] || "").toLowerCase();
    if (!["antigravity", "claude-code", "codex"].includes(raw)) {
      console.error("\u7528\u6CD5\uFF1Adsh-devteam uninstall-skill <antigravity|claude-code|codex>");
      return 1;
    }
    console.log(uninstallSkill(raw).message);
    return 0;
  }
  if (cmd === "doctor") {
    const home = dshHome();
    const cfg = loadConfig({ home });
    const adapters = await loadAdapters({ home });
    const skills = getSkillStatuses();
    console.log("dsh-devteam Doctor\uFF1A");
    console.log(`  Node.js:       ${process.version}`);
    console.log(`  Package Root:  ${KIT_ROOT}`);
    console.log(`  DSH_HOME:      ${home}`);
    console.log(`  Adapters:      ${[...adapters.keys()].join(", ")}`);
    const errs = validateConfig(cfg);
    console.log(`  Config Check:  ${errs.length ? `FAIL (${errs.length} errors)` : "OK"}`);
    console.log("\n\u5DF2\u5B89\u88C5\u6307\u6325 Skill\uFF1A");
    for (const s of skills.targets) {
      console.log(`  ${s.name.padEnd(15)} ${s.installed ? `\u5DF2\u5B89\u88C5 (v${s.version})` : "\u672A\u5B89\u88C5"}  ${s.skillDir}`);
    }
    console.log("\n\u51ED\u636E\u68C0\u67E5\uFF08env / .env / .credentials.yaml\uFF09\uFF1A");
    for (const [pid, spec] of Object.entries(cfg.pools)) {
      const envName = spec.authEnv || (spec.adapter ? adapters.get(spec.adapter)?.defaultAuthEnv : void 0);
      if (!envName) {
        console.log(`  ${pid.padEnd(15)} \u65E0\u9700\u5BC6\u94A5`);
        continue;
      }
      const val = resolveSecret(envName, { home });
      console.log(`  ${pid.padEnd(15)} ${envName.padEnd(26)} ${val ? `OK (${maskSecret(val)})` : "MISSING"}`);
    }
    return errs.length ? 1 : 0;
  }
  if (cmd === "init") {
    console.log(handleTeamCommand({ rawInput: "init", cfg: loadConfig(), cwd: process.cwd(), isTeamOn: true }));
    return 0;
  }
  if (cmd === "scaffold-provider") {
    const id = args[1];
    if (!id || !/^[a-z0-9-]+$/.test(id)) {
      console.error("\u7528\u6CD5\uFF1Adsh-devteam scaffold-provider <adapter-id>");
      return 1;
    }
    const dir = userProvidersDir();
    fs16.mkdirSync(dir, { recursive: true });
    const dst = path16.join(dir, `${id}.ts`);
    if (fs16.existsSync(dst)) {
      console.error(`\u5DF2\u5B58\u5728\uFF1A${dst}`);
      return 1;
    }
    fs16.writeFileSync(dst, `// Custom DevTeam Provider Adapter: ${id}
// Auto-loaded natively by DSH Node 24+ from ~/.dsh/devteam/providers/${id}.ts
export default {
  id: '${id}',
  name: '${id} Subscription',
  vendor: '${id}',
  brandColor: '#ec4899',
  defaultAuthEnv: '${id.toUpperCase().replace(/-/g, "_")}_API_KEY',
  description: '\u81EA\u5B9A\u4E49\u4F9B\u5E94\u5546\u8BA2\u9605\u63A2\u9488',
  wallPatterns: ['(?i)quota.?exceeded'],

  async probeQuota({ secret, poolConfig }: { secret: string | null; poolConfig?: { probeUrl?: string } }) {
    if (!secret) throw new Error('\u7F3A\u5C11\u5BC6\u94A5');
    const url = poolConfig?.probeUrl || 'https://api.example.com/v1/quota';
    const res = await fetch(url, { headers: { Authorization: \`Bearer \${secret}\` } });
    if (!res.ok) throw new Error(\`HTTP \${res.status}\`);
    const data: any = await res.json();
    return {
      windows: [
        { key: 'daily', label: '\u6BCF\u65E5', remaining: Math.max(0, Math.min(1, 1 - (data.usedPercent || 0) / 100)), resetsAt: data.resetsAt || null },
      ],
    };
  },
};
`, "utf8");
    console.log(`\u5DF2\u751F\u6210 TypeScript \u81EA\u5B9A\u4E49\u4F9B\u5E94\u5546\u9002\u914D\u5668\u6A21\u677F\uFF1A${dst}`);
    return 0;
  }
  console.error(`\u672A\u77E5\u547D\u4EE4\uFF1A${cmd}
`);
  console.log(HELP2);
  return 1;
}
main().then((code) => process.exit(code)).catch((err) => {
  console.error(`[dsh-devteam] Error: ${err?.message || err}`);
  process.exit(1);
});

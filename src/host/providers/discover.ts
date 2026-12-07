// Automatic DSH Resource Discovery & Default DevTeam Config Generator.
//
// Lets ANY new macOS / Windows user install `dsh-devteam` and immediately get a ready-to-use
// DevTeam configuration built from the providers & models they ALREADY configured in DSH
// (`~/.dsh/profiles/desktop|web/cordis.patch.yml` + `~/.dsh/.env`) — zero manual JSON editing!
import fs from 'node:fs';
import {
  defaultConfigPath,
  normalizeConfig,
  readProfileAllowedModels,
  readProfileProviders,
  saveConfig,
} from '../../shared/config';
import { defaultWorkspaceRoots } from '../../shared/platform';
import { readDshCredentialsYaml, readEnvFile } from './env';
import type { ChannelConfig, DevTeamConfig, PoolConfig, RoleConfig } from '../../types/model';

const DEFAULT_ERROR_PATTERNS = {
  config: [
    'dsh: (AUTH|INVALID_CREDENTIAL|MISSING_CREDENTIAL|UNKNOWN_MODEL|MODEL_UNSUPPORTED|NO_ADAPTER|INVALID_CONFIG|ACCOUNT_TOKEN_INVALID|ACCOUNT_SIGN_IN_REQUIRED):',
    '(?i)(status|http|code|error)\\D{0,12}\\b401\\b',
    '(?i)invalid.{0,10}api.?key',
    '(?i)(code|error)\\D{0,12}\\b(1113|1311|1309)\\b',
    '(?i)(unknown|unsupported) model|model.{0,20}not found',
  ],
  wall: [
    'dsh: (QUOTA|ACCOUNT_QUOTA|HTTP_402):',
    '(?i)(code|error)\\D{0,12}\\b(1308|1310)\\b',
    '(?i)(status|http|code|error)\\D{0,12}\\b402\\b',
    '(?i)insufficient.{0,12}(credit|balance|quota)',
    '(?i)usage limit|quota.{0,12}(exceeded|exhausted|reached)',
    '额度.{0,6}(用尽|用完|不足|耗尽)|余额不足',
    '用量上限',
    '(?i)token\\s?plan.{0,30}(上限|limit|exceeded|用尽)',
    '(?i)购买积分|升级.{0,8}套餐',
  ],
  blip: [
    'dsh: (RATE_LIMIT|SERVER|TIMEOUT|TRANSPORT|EMPTY_RESPONSE|STREAM_CLOSED):',
    '(?i)(code|error)\\D{0,12}\\b(1302|1305)\\b',
    '(?i)(status|http|code|error)\\D{0,12}\\b(429|5\\d\\d)\\b',
    '(?i)rate.?limit|overloaded|timed? ?out|ECONNRESET|ETIMEDOUT|socket hang up',
  ],
};

const PALETTE = ['#3b82f6', '#8b5cf6', '#10b981', '#0ea5e9', '#f59e0b', '#ec4899', '#6366f1', '#14b8a6'];

function hashColor(id: string): string {
  let h = 0;
  for (let i = 0; i < id.length; i++) h = ((h << 5) - h + id.charCodeAt(i)) | 0;
  return PALETTE[Math.abs(h) % PALETTE.length];
}

function slug(raw: string): string {
  return String(raw || '')
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, 42) || 'model';
}

export interface DiscoveredProviderMeta {
  poolId: string;
  provider: string;
  label: string;
  vendor: string;
  adapter?: string;
  probeUrl?: string;
  authEnv?: string;
  brandColor: string;
  metered: boolean;
  monthlyFee?: number;
  monthlyTokens?: number;
  note: string;
  models: Array<{ id: string; name: string; tier: 'flagship' | 'standard' | 'flash'; frontendFriendly: boolean; vendor: string }>;
}

function classifyProvider(provider: string, baseURL = '', apiKeyEnv = ''): Omit<DiscoveredProviderMeta, 'provider' | 'models'> {
  const hint = `${provider} ${baseURL} ${apiKeyEnv}`.toLowerCase();

  if (hint.includes('zai-coding') || hint.includes('zhipu') || hint.includes('bigmodel')) {
    return {
      poolId: 'glm-plan',
      label: '智谱 GLM 套餐',
      vendor: 'zhipu',
      adapter: 'zhipu-glm',
      authEnv: apiKeyEnv || 'ZAI_CODING_CN_API_KEY',
      brandColor: '#3b82f6',
      metered: false,
      monthlyFee: 100,
      monthlyTokens: 50_000_000,
      note: '从 DSH 自动发现（支持 5 小时与每周额度探针）',
    };
  }
  if (hint.includes('minimax')) {
    return {
      poolId: 'minimax-plan',
      label: 'MiniMax 套餐',
      vendor: 'minimax',
      adapter: 'minimax',
      authEnv: apiKeyEnv || 'MINIMAX_CN_API_KEY',
      brandColor: '#8b5cf6',
      metered: false,
      monthlyFee: 80,
      monthlyTokens: 50_000_000,
      note: '从 DSH 自动发现（偏前端，支持 5 小时与每周额度探针）',
    };
  }
  if (hint.includes('opencode')) {
    return {
      poolId: 'opencode-go',
      label: 'OpenCode Go',
      vendor: 'opencode',
      adapter: 'opencode-go',
      authEnv: apiKeyEnv || 'OPENCODE_CONSOLE_TOKEN',
      brandColor: '#10b981',
      metered: false,
      monthlyFee: 140,
      monthlyTokens: 80_000_000,
      note: '从 DSH 自动发现（账号级共享：5h/周/月探针 + 动态模型发现）',
    };
  }
  if (provider === 'deepseek-official' || hint.includes('deepseek')) {
    return {
      poolId: 'deepseek-api',
      label: provider === 'deepseek-official' ? 'DeepSeek 官方' : 'DeepSeek 按量',
      vendor: 'deepseek',
      adapter: 'deepseek',
      authEnv: apiKeyEnv || 'DEEPSEEK_API_KEY',
      brandColor: '#0ea5e9',
      metered: true,
      note: '从 DSH 自动发现（支持官方余额探针，按量兜底）',
    };
  }
  if (hint.includes('openrouter')) {
    return {
      poolId: slug(provider),
      label: `OpenRouter (${provider})`,
      vendor: 'openrouter',
      adapter: 'openrouter',
      authEnv: apiKeyEnv || 'OPENROUTER_API_KEY',
      brandColor: '#ec4899',
      metered: true,
      note: '从 DSH 自动发现（支持 OpenRouter 额度/余额探针与模型发现）',
    };
  }
  if (hint.includes('moonshot') || hint.includes('kimi')) {
    return {
      poolId: slug(provider),
      label: `Moonshot Kimi (${provider})`,
      vendor: 'moonshot',
      adapter: 'moonshot-kimi',
      ...(baseURL ? { probeUrl: baseURL } : {}),
      authEnv: apiKeyEnv || 'MOONSHOT_API_KEY',
      brandColor: '#6366f1',
      metered: true,
      note: '从 DSH 自动发现（支持 Moonshot 官方余额探针与模型发现）',
    };
  }
  if (hint.includes('siliconflow')) {
    return {
      poolId: slug(provider),
      label: `SiliconFlow 硅基流动 (${provider})`,
      vendor: 'siliconflow',
      adapter: 'siliconflow',
      authEnv: apiKeyEnv || 'SILICONFLOW_API_KEY',
      brandColor: '#7c3aed',
      metered: true,
      note: '从 DSH 自动发现（支持硅基流动余额探针与模型发现）',
    };
  }
  if (hint.includes('oneapi') || hint.includes('one-api') || hint.includes('newapi') || hint.includes('new-api') || hint.includes('voapi') || hint.includes('relay')) {
    return {
      poolId: slug(provider),
      label: `中转站 (${provider})`,
      vendor: slug(provider),
      adapter: 'new-api',
      ...(baseURL ? { probeUrl: baseURL } : {}),
      authEnv: apiKeyEnv || undefined,
      brandColor: '#f59e0b',
      metered: true,
      note: '从 DSH 自动发现（已绑定 One-API / New-API 余额与模型探针）',
    };
  }
  if (hint.includes('anthropic') || hint.includes('claude')) {
    return {
      poolId: slug(provider),
      label: `Anthropic (${provider})`,
      vendor: 'anthropic',
      ...(baseURL ? { adapter: 'openai-compat', probeUrl: baseURL } : {}),
      authEnv: apiKeyEnv || 'ANTHROPIC_API_KEY',
      brandColor: '#d97706',
      metered: false,
      note: '从 DSH 自动发现（支持耗尽识别与自动故障转移）',
    };
  }
  if (hint.includes('openai') || hint.includes('codex')) {
    return {
      poolId: slug(provider),
      label: `OpenAI (${provider})`,
      vendor: 'openai',
      adapter: 'openai-compat',
      probeUrl: baseURL || 'https://api.openai.com/v1',
      authEnv: apiKeyEnv || 'OPENAI_API_KEY',
      brandColor: '#10b981',
      metered: false,
      note: '从 DSH 自动发现（支持 /models 探活、速率头读取与模型发现）',
    };
  }
  if (hint.includes('gemini') || hint.includes('generativelanguage') || hint.includes('google')) {
    return {
      poolId: slug(provider),
      label: `Google Gemini (${provider})`,
      vendor: 'google',
      adapter: 'openai-compat',
      probeUrl: baseURL || 'https://generativelanguage.googleapis.com/v1beta/openai',
      authEnv: apiKeyEnv || 'GEMINI_API_KEY',
      brandColor: '#4285f4',
      metered: false,
      note: '从 DSH 自动发现（支持 Gemini OpenAI 兼容端点探活与模型发现）',
    };
  }
  if (hint.includes('dashscope') || hint.includes('aliyun') || hint.includes('bailian') || hint.includes('qwen')) {
    return {
      poolId: slug(provider),
      label: `阿里百炼 / Qwen (${provider})`,
      vendor: 'alibaba',
      adapter: 'openai-compat',
      probeUrl: baseURL || 'https://dashscope.aliyuncs.com/compatible-mode/v1',
      authEnv: apiKeyEnv || 'DASHSCOPE_API_KEY',
      brandColor: '#f97316',
      metered: false,
      note: '从 DSH 自动发现（支持百炼兼容端点探活与欠费/限流识别）',
    };
  }
  if (hint.includes('volces') || hint.includes('volcengine') || hint.includes('ark.') || hint.includes('doubao')) {
    return {
      poolId: slug(provider),
      label: `火山方舟 / 豆包 (${provider})`,
      vendor: 'bytedance',
      adapter: 'openai-compat',
      probeUrl: baseURL || 'https://ark.cn-beijing.volces.com/api/v3',
      authEnv: apiKeyEnv || 'ARK_API_KEY',
      brandColor: '#0284c7',
      metered: false,
      note: '从 DSH 自动发现（支持火山方舟探活与模型发现）',
    };
  }
  if (hint.includes('groq') || hint.includes('together') || hint.includes('x.ai') || hint.includes('grok')) {
    return {
      poolId: slug(provider),
      label: provider,
      vendor: slug(provider),
      adapter: 'openai-compat',
      ...(baseURL ? { probeUrl: baseURL } : {}),
      authEnv: apiKeyEnv || undefined,
      brandColor: hashColor(provider),
      metered: false,
      note: '从 DSH 自动发现（支持 OpenAI 兼容探活与速率头解析）',
    };
  }
  return {
    poolId: slug(provider),
    label: provider,
    vendor: slug(provider),
    ...(baseURL ? { adapter: 'openai-compat', probeUrl: baseURL } : {}),
    authEnv: apiKeyEnv || undefined,
    brandColor: hashColor(provider),
    metered: false,
    note: baseURL ? '从 DSH 自动发现（已自动挂载兼容探活，可按需切为 new-api 或 generic-http）' : '从 DSH 自动发现的自定义供应商',
  };
}

function inferModelVendor(modelId: string, fallbackVendor: string): string {
  const m = modelId.toLowerCase();
  if (m.includes('glm')) return 'zhipu';
  if (m.includes('minimax')) return 'minimax';
  if (m.includes('deepseek')) return 'deepseek';
  if (m.includes('claude')) return 'anthropic';
  if (m.includes('gpt') || m.includes('o1') || m.includes('o3') || m.includes('codex')) return 'openai';
  if (m.includes('gemini')) return 'google';
  if (m.includes('kimi')) return 'moonshot';
  if (m.includes('qwen')) return 'alibaba';
  return fallbackVendor;
}

function classifyModelTier(modelId: string): { tier: 'flagship' | 'standard' | 'flash'; frontendFriendly: boolean } {
  const m = modelId.toLowerCase();
  const isFlash = /\b(flash|mini|lite|fast|haiku|small|nano|highspeed)\b/.test(m) || m.includes('-flash');
  const isFlagship = !isFlash && /(5\.4|m4\b|opus|pro\b|max\b|sonnet-4|gpt-5|gpt-6|gemini-2\.5-pro|gemini-4|r1\b|reasoner)/.test(m);
  const frontendFriendly = /(minimax|claude|sonnet|gemini|glm-5\.4|gpt-)/.test(m);
  return {
    tier: isFlash ? 'flash' : (isFlagship ? 'flagship' : 'standard'),
    frontendFriendly,
  };
}

function pickRepresentativeModels(models: DiscoveredProviderMeta['models'], maxPerProvider = 4) {
  if (models.length <= maxPerProvider) return models;
  // Prefer up to 1 flagship, 1 standard, 2 flash/popular models so channels stay clean & uncluttered
  const out: DiscoveredProviderMeta['models'] = [];
  const addFirst = (pred: (m: DiscoveredProviderMeta['models'][number]) => boolean) => {
    const found = models.find((m) => !out.includes(m) && pred(m));
    if (found) out.push(found);
  };
  addFirst((m) => m.tier === 'flagship');
  addFirst((m) => m.tier === 'standard');
  addFirst((m) => m.tier === 'flash' && m.id.toLowerCase().includes('deepseek'));
  addFirst((m) => m.tier === 'flash');
  for (const m of models) {
    if (out.length >= maxPerProvider) break;
    if (!out.includes(m)) out.push(m);
  }
  return out;
}

/**
 * Scan the user's real DSH profile (`desktop` -> `web` -> `headless`) and `.env`
 * to discover every configured LLM provider and model without touching any secrets.
 */
export function discoverDshResources({ home, profile }: { home?: string; profile?: string } = {}): DiscoveredProviderMeta[] {
  const profileProviders = readProfileProviders(undefined, home, profile);
  const allowed = readProfileAllowedModels(home, profile || 'desktop');
  const envMap = { ...readDshCredentialsYaml(home), ...readEnvFile(home), ...process.env };

  const out: DiscoveredProviderMeta[] = [];
  const seenPools = new Set<string>();

  for (const [provName, spec] of Object.entries(profileProviders)) {
    const baseURL = String(spec.baseURL || spec.baseUrl || '');
    const apiKeyEnv = String(spec.apiKeyEnv || '');
    const meta = classifyProvider(provName, baseURL, apiKeyEnv);

    // Filter out vision-only / non-coding helper models from primary coding channel auto-selection
    const rawModels = (spec.models || [])
      .filter((m) => Boolean(m?.id) && !/(4\.6v$|beam-contributor|embedding|rerank|whisper|tts)/i.test(String(m.id)))
      .map((m) => {
        const id = String(m.id);
        const { tier, frontendFriendly } = classifyModelTier(id);
        return {
          id,
          name: String(m.name || id),
          tier,
          frontendFriendly,
          vendor: inferModelVendor(id, meta.vendor),
        };
      });

    if (!rawModels.length) continue;
    const poolId = seenPools.has(meta.poolId) ? slug(provName) : meta.poolId;
    seenPools.add(poolId);

    out.push({
      ...meta,
      poolId,
      provider: provName,
      models: pickRepresentativeModels(rawModels, 30),
    });
  }

  // Include built-in `deepseek-official` if listed in allowedModels, OR if DEEPSEEK_API_KEY is present, OR if no other providers exist
  const hasDeepseekPool = out.some((p) => p.poolId === 'deepseek-api' || p.provider === 'deepseek-official');
  const officialModel = allowed.find((a) => a.provider === 'deepseek-official')?.model;
  if (!hasDeepseekPool && (officialModel || envMap.DEEPSEEK_API_KEY || out.length === 0)) {
    const modelId = officialModel || 'deepseek-flash';
    const { tier, frontendFriendly } = classifyModelTier(modelId);
    out.push({
      poolId: 'deepseek-api',
      provider: 'deepseek-official',
      label: 'DeepSeek 官方 / 按量',
      vendor: 'deepseek',
      adapter: 'deepseek',
      authEnv: 'DEEPSEEK_API_KEY',
      brandColor: '#0ea5e9',
      metered: true,
      note: 'DSH 官方默认通道（配置 DEEPSEEK_API_KEY 可同步查询余额）',
      models: [{ id: modelId, name: modelId, tier, frontendFriendly, vendor: 'deepseek' }],
    });
  }

  return out;
}

function makeChannelName(provider: string, modelId: string, existing: Set<string>): string {
  const bare = modelId.startsWith(provider + '/') ? modelId.slice(provider.length + 1) : modelId;
  const pSlug = slug(provider)
    .replace(/^zai-coding-cn$/, 'glm')
    .replace(/^minimax-cn$/, 'mm')
    .replace(/^opencode-go$/, 'oc')
    .replace(/^deepseek-official$/, 'ds');
  const mSlug = slug(bare);
  let candidate = mSlug.startsWith(pSlug + '-') || mSlug === pSlug ? mSlug : `${pSlug}-${mSlug}`;
  if (candidate.length > 34) candidate = candidate.slice(0, 34).replace(/-+$/, '');
  let unique = candidate;
  let i = 2;
  while (existing.has(unique)) unique = `${candidate}-${i++}`;
  existing.add(unique);
  return unique;
}

function buildSmartRoleChains(
  channels: Record<string, ChannelConfig>,
  pools: Record<string, PoolConfig>,
  tierByChannel: Map<string, { tier: 'flagship' | 'standard' | 'flash'; frontendFriendly: boolean }>,
): Record<string, RoleConfig> {
  const all = Object.keys(channels);
  const sub = all.filter((c) => !pools[channels[c].pool || '']?.metered);
  const met = all.filter((c) => pools[channels[c].pool || '']?.metered);

  const rankFor = (scorer: (ch: string) => number): string[] => {
    const sortedSub = [...sub].sort((a, b) => scorer(b) - scorer(a));
    const sortedMet = [...met].sort((a, b) => scorer(b) - scorer(a));
    // Reserve last slot for metered fallback when available so roles never lack a safety net
    if (sortedMet.length > 0) {
      return [...sortedSub.slice(0, 4), sortedMet[0]];
    }
    return sortedSub.slice(0, 5);
  };

  const tOf = (ch: string) => tierByChannel.get(ch) || { tier: 'standard' as const, frontendFriendly: false };

  const flagshipChain = rankFor((c) => {
    const t = tOf(c);
    return (t.tier === 'flagship' ? 30 : t.tier === 'standard' ? 20 : 10);
  });
  const standardChain = rankFor((c) => {
    const t = tOf(c);
    return (t.tier === 'standard' ? 30 : t.tier === 'flagship' ? 22 : 14);
  });
  const fastWorkChain = rankFor((c) => {
    const t = tOf(c);
    return (t.tier === 'flash' ? 30 : t.tier === 'standard' ? 22 : 10);
  });
  const frontendChain = rankFor((c) => {
    const t = tOf(c);
    return (t.frontendFriendly ? 25 : 0) + (t.tier === 'standard' ? 15 : t.tier === 'flash' ? 12 : 10);
  });

  // Cross-vendor diversity for `review`: prefer a different vendor from `backend`'s primary if available
  const backendPrimaryVendor = channels[fastWorkChain[0]]?.vendor;
  const reviewChain = rankFor((c) => {
    const t = tOf(c);
    const diffVendor = backendPrimaryVendor && channels[c]?.vendor !== backendPrimaryVendor ? 18 : 0;
    return diffVendor + (t.tier === 'standard' ? 24 : t.tier === 'flagship' ? 22 : 12);
  });

  return {
    lead: {
      label: '总管',
      persona: 'lead',
      chain: standardChain,
      guardrails: { softContextTokens: 120_000, hardContextTokens: 180_000 },
    },
    architect: {
      label: '架构顾问',
      tool: 'consult_architect',
      persona: 'architect',
      readonly: true,
      chain: flagshipChain,
      guardrails: { softSteps: 25, hardSteps: 50, softContextTokens: 120_000, hardContextTokens: 200_000 },
    },
    backend: {
      label: '后端工程师',
      tool: 'backend_engineer',
      persona: 'backend',
      escalate: 'backend_senior',
      chain: fastWorkChain,
      guardrails: { softSteps: 40, hardSteps: 80, softContextTokens: 140_000, hardContextTokens: 220_000, serialNudgeStreak: 8 },
    },
    backend_senior: {
      label: '资深后端',
      tool: 'backend_senior',
      persona: 'backend',
      effort: 'high',
      chain: standardChain,
      guardrails: { softSteps: 50, hardSteps: 100, softContextTokens: 150_000, hardContextTokens: 240_000, serialNudgeStreak: 8 },
    },
    frontend: {
      label: '前端工程师',
      tool: 'frontend_engineer',
      persona: 'frontend',
      chain: frontendChain,
      guardrails: { softSteps: 40, hardSteps: 80, softContextTokens: 140_000, hardContextTokens: 220_000, serialNudgeStreak: 8 },
    },
    frontend_quick: {
      label: '前端快修',
      tool: 'frontend_quick',
      persona: 'frontend',
      escalate: 'frontend',
      chain: frontendChain,
      guardrails: { softSteps: 25, hardSteps: 50, softContextTokens: 110_000, hardContextTokens: 180_000, serialNudgeStreak: 6 },
    },
    review: {
      label: '异厂评审',
      tool: 'reviewer',
      persona: 'reviewer',
      readonly: true,
      chain: reviewChain,
      guardrails: { softSteps: 25, hardSteps: 50, softContextTokens: 120_000, hardContextTokens: 180_000, serialNudgeStreak: 8 },
    },
    verifier: {
      label: '验收员',
      tool: 'verifier',
      persona: 'verifier',
      readonly: true,
      chain: fastWorkChain,
      guardrails: { softSteps: 20, hardSteps: 40, softContextTokens: 100_000, hardContextTokens: 160_000 },
    },
    scout: {
      label: '侦察员',
      tool: 'scout',
      persona: 'scout',
      readonly: true,
      chain: fastWorkChain,
      guardrails: { softSteps: 25, hardSteps: 50, softContextTokens: 120_000, hardContextTokens: 180_000, serialNudgeStreak: 6 },
    },
  };
}

/**
 * Generate a complete, ready-to-use default DevTeam configuration automatically populated
 * from the user's real DSH providers and models.
 */
export function buildDefaultConfigFromDsh({ home, profile = 'desktop' }: { home?: string; profile?: string } = {}): {
  config: DevTeamConfig;
  discovered: DiscoveredProviderMeta[];
} {
  const discovered = discoverDshResources({ home, profile });
  const pools: Record<string, PoolConfig> = {};
  const channels: Record<string, ChannelConfig> = {};
  const usedNames = new Set<string>();
  const tierByChannel = new Map<string, { tier: 'flagship' | 'standard' | 'flash'; frontendFriendly: boolean }>();

  for (const p of discovered) {
    let aTierChannel: string | undefined;
    for (const m of p.models) {
      const chName = makeChannelName(p.provider, m.id, usedNames);
      const weight = m.tier === 'flagship' ? 4.0 : (m.tier === 'standard' ? 2.0 : 1.0);
      channels[chName] = {
        provider: p.provider,
        model: m.id,
        vendor: m.vendor,
        pool: p.poolId,
        weight,
      };
      tierByChannel.set(chName, { tier: m.tier, frontendFriendly: m.frontendFriendly });
      if (!aTierChannel && (m.tier === 'flash' || m.tier === 'standard')) {
        aTierChannel = chName;
      }
    }

    const poolCfg: PoolConfig = {
      label: p.label,
      ...(p.adapter ? { adapter: p.adapter } : {}),
      ...(p.probeUrl ? { probeUrl: p.probeUrl } : {}),
      ...(p.authEnv ? { authEnv: p.authEnv } : {}),
      vendor: p.vendor,
      brandColor: p.brandColor,
      metered: p.metered,
      ...(p.monthlyFee ? { monthlyFee: p.monthlyFee } : {}),
      ...(p.monthlyTokens ? { monthlyTokens: p.monthlyTokens } : {}),
      note: p.note,
      ...(!p.metered ? {
        budget: {
          tierMin: p.poolId === 'glm-plan' ? 0.35 : 0.0,
          ...(p.poolId === 'glm-plan' ? { reservedRoles: ['lead', 'architect', 'review', 'backend_senior'] } : {}),
          ...(aTierChannel ? { aTierChannel } : {}),
        },
      } : {}),
    };
    pools[p.poolId] = poolCfg;
  }

  const roles = buildSmartRoleChains(channels, pools, tierByChannel);

  const config = normalizeConfig({
    version: 2,
    dsh: {
      providersFromProfile: profile,
      leadProfile: 'lead',
      subagentBackend: 'spawn',
      workspaceRoots: defaultWorkspaceRoots(),
    },
    pools,
    channels,
    roles,
    policy: {
      probeIntervalSeconds: 60,
      wallDefaultCooldownHours: 5,
      preflightMinRemaining: 0.1,
      stickinessMinutes: 15,
      reworkFreshContextThreshold: 120_000,
      spendMode: 'balanced',
      workflowMode: 'standard',
      cashBudget: { dailyLimit: 15, monthlyLimit: 150 },
      nightly: { enabled: false, startHour: 0, endHour: 8, minPoolRemaining: 0.35, maxConcurrent: 1 },
      aTierRoles: ['backend', 'frontend', 'frontend_quick', 'verifier', 'scout'],
      defaultGuardrails: {
        enabled: true,
        softSteps: 40,
        hardSteps: 80,
        softContextTokens: 140_000,
        hardContextTokens: 220_000,
        serialNudgeStreak: 8,
      },
    },
    fence: {
      enabled: true,
      leadWritable: ['docs/**', 'tasks/**', 'AGENTS.md', 'HANDOFF.md', '.devteam.yml'],
      requireTaskWorktree: false,
    },
    gate: {
      enabled: true,
      maxRounds: 2,
      baseBranch: 'main',
      timeoutSeconds: 900,
      defaultVerify: ['make verify-fast'],
    },
    prompt: { enabled: true, tieredPersona: true },
    errors: DEFAULT_ERROR_PATTERNS,
  });

  return { config, discovered };
}

/**
 * Non-destructively merge newly discovered DSH providers & models into an existing DevTeam config.
 * Preserves all user customizations (monthly fees, custom role chains, guardrails, spend policy).
 */
export function mergeDshIntoConfig(
  existing: DevTeamConfig,
  { home, profile }: { home?: string; profile?: string } = {},
): {
  config: DevTeamConfig;
  addedPools: string[];
  addedChannels: string[];
  discoveredProviders: number;
} {
  const { config: fresh, discovered } = buildDefaultConfigFromDsh({
    home,
    profile: profile || existing.dsh?.providersFromProfile || 'desktop',
  });
  const next = structuredClone(existing);
  const addedPools: string[] = [];
  const addedChannels: string[] = [];

  // Index existing (provider, strippedModel) -> channelName so we never duplicate channels
  const existingRoutes = new Set<string>();
  const existingProviderPool = new Map<string, string>();
  for (const ch of Object.values(next.channels || {})) {
    const bare = ch.model.startsWith(ch.provider + '/') ? ch.model.slice(ch.provider.length + 1) : ch.model;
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
    const bare = chCfg.model.startsWith(chCfg.provider + '/') ? chCfg.model.slice(chCfg.provider.length + 1) : chCfg.model;
    if (existingRoutes.has(`${chCfg.provider}|${bare}`)) continue;
    // Reuse existing pool for the same provider if user already named it differently
    const targetPool = existingProviderPool.get(chCfg.provider) || chCfg.pool;
    let finalName = chName;
    let i = 2;
    while (usedNames.has(finalName)) finalName = `${chName}-${i++}`;
    usedNames.add(finalName);
    next.channels[finalName] = { ...chCfg, pool: targetPool };
    addedChannels.push(finalName);
    existingRoutes.add(`${chCfg.provider}|${bare}`);
  }

  // Ensure every role has at least 1 valid channel if its chain was empty or broken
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

/**
 * First-boot bootstrap: if no user config exists yet, automatically discover DSH resources,
 * build a clean default DevTeam config, and persist it to `~/.dsh/devteam/config.json`.
 */
export function ensureDefaultConfig({ home, profile = 'desktop', file }: { home?: string; profile?: string; file?: string } = {}): {
  file: string;
  created: boolean;
  config: DevTeamConfig;
  discoveredProviders: number;
} {
  const target = file || defaultConfigPath(home);
  if (fs.existsSync(target)) {
    const raw = JSON.parse(fs.readFileSync(target, 'utf8'));
    return { file: target, created: false, config: normalizeConfig(raw), discoveredProviders: 0 };
  }
  const { config, discovered } = buildDefaultConfigFromDsh({ home, profile });
  saveConfig(config, { file: target, home });
  return { file: target, created: true, config, discoveredProviders: discovered.length };
}

// Core strongly-typed domain models shared across Host plugin, Provider adapters, Analytics, CLI, and UI.

export interface QuotaWindow {
  key: string;
  label: string;
  remaining: number; // 0..1
  resetsAt: string | null;
}

export interface BalanceInfo {
  amount: number;
  currency: string;
  available: boolean;
}

export interface DiscoveredModel {
  id: string;
  name: string;
  provider: string;
  vendor: string;
  configured?: boolean;
}

export interface GenericHttpWindowSpec {
  key?: string;
  label?: string;
  remainingFractionPath?: string;
  remainingPercentPath?: string;
  usedPercentPath?: string;
  usedPath?: string;
  remainingPath?: string;
  limitPath?: string;
  resetPath?: string;
}

export interface PoolBudgetConfig {
  tierMin?: number;
  reservedRoles?: string[];
  aTierChannel?: string;
}

export interface PoolConfig {
  label?: string;
  adapter?: string;
  authEnv?: string;
  brandColor?: string;
  note?: string;
  vendor?: string;
  metered?: boolean;
  monthlyFee?: number;
  monthlyTokens?: number;
  pricePer1M?: { input?: number; cacheRead?: number; output?: number };
  budget?: PoolBudgetConfig;
  probeUrl?: string;
  method?: string;
  headers?: Record<string, string>;
  body?: unknown;
  authHeader?: string;
  authPrefix?: string;
  windows?: GenericHttpWindowSpec[];
  balancePath?: string;
  balanceCurrency?: string;
  probeCommand?: string;
  wallPatterns?: string[];
}

export interface ChannelConfig {
  provider: string;
  model: string;
  vendor?: string;
  pool?: string;
  weight?: number;
}

export interface ChannelCaps {
  contextWindow?: number;
  maxTokens?: number;
  vision: boolean;
  efforts?: string[];
}

export interface RoleGuardrails {
  enabled?: boolean;
  softSteps?: number;
  hardSteps?: number;
  softContextTokens?: number;
  hardContextTokens?: number;
  serialNudgeStreak?: number;
}

export interface RoleConfig {
  label?: string;
  tool?: string;
  persona?: string;
  enabled?: boolean;
  readonly?: boolean;
  effort?: string;
  escalate?: string;
  prompt?: string;
  chain: string[];
  guardrails?: RoleGuardrails;
}

export type SpendMode = 'saver' | 'balanced' | 'sprint';
export type WorkflowMode = 'fast' | 'standard' | 'strict';

export interface CashBudgetConfig {
  dailyLimit: number;
  monthlyLimit: number;
}

export interface NightlyConfig {
  enabled: boolean;
  startHour: number;  // e.g. 0
  endHour: number;    // e.g. 8
  minPoolRemaining: number; // e.g. 0.35
  maxConcurrent: number;
}

export interface NightlyJob {
  id: string;
  workspacePath: string;
  workspaceTitle: string;
  taskId: string;
  title: string;
  role: string;
  priority: number;
  status: 'queued' | 'running' | 'done' | 'failed';
  enqueuedAt: string;
  startedAt?: string | null;
  finishedAt?: string | null;
  exitCode?: number | null;
  summary?: string | null;
}

export interface SubscriptionRoi {
  pool: string;
  label: string;
  brandColor: string;
  monthlyFee: number;
  /** Period-prorated subscription fee matching the observed window (30d => monthlyFee). */
  periodFee: number;
  /** Actual estimated API equivalent value delivered within the window (NO artificial 30/7 extrapolation). */
  equivalentValue: number;
  /** Leverage = equivalentValue / periodFee (0 if metered or fee=0). */
  leverage: number;
  /** Token-based utilization within DSH local sessions. */
  utilizationPct: number;
  /** Live probe-reported window usage (e.g. OpenCode Go 50% monthly / 100% weekly, includes off-DSH usage). */
  probeUsedPct: number | null;
  probeWindowLabel: string | null;
  /** Metered pool live balance & observed balance-drop spending (when available). */
  balanceAmount: number | null;
  balanceCurrency: string | null;
  balanceDeltaSpent: number | null;
  costSource: 'balance_delta' | 'estimate';
  priceNote: string;
  sessions: number;
  totalTokens: number;
  verdict: 'great' | 'ok' | 'underused' | 'metered';
  advice: string;
}

export interface ModelRoleFitness {
  model: string;
  provider: string;
  role: string;
  sessions: number;
  confidence: 'high' | 'low';
  /** Composite 0..100 score normalized to this role's own baseline. */
  score: number;
  /** P50 steps (or P50 steps/turn for lead) vs role baseline. */
  p50Steps: number;
  baselineSteps: number;
  stepUnit: 'steps' | 'steps/turn';
  /** Legacy compatibility alias for avgSteps. */
  avgSteps: number;
  /** Average tool calls emitted per tool-calling step (higher = parallel fan-out, 1.0 = strictly serial). */
  avgToolsPerStep: number | null;
  baselineToolsPerStep: number;
  /** P50 average prompt tokens per step vs role context baseline. */
  p50Prompt: number;
  baselinePrompt: number;
  avgPrompt: number;
  cacheHitPct: number;
  /** Weighted tokens burned per 1 output token (lower = tighter context efficiency). */
  tokensPerOutput: number | null;
  /** Percentage of sessions staying within role hard guardrails without retry storms. */
  stableRatePct: number;
  avgTokens: number;
  anomalyRatePct: number;
  verdict: 'recommended' | 'normal' | 'caution' | 'insufficient';
  note: string;
  breakdown: {
    convergence: number; // 0..30
    parallelism: number; // 0..20
    context: number;     // 0..20
    outputEff: number;   // 0..15
    stability: number;   // 0..15
  };
}

export interface DevTeamConfig {
  version: number;
  dsh: {
    providersFromProfile: string | null;
    leadProfile: string;
    subagentBackend: string;
    workspaceRoots: string[];
  };
  pools: Record<string, PoolConfig>;
  channels: Record<string, ChannelConfig>;
  roles: Record<string, RoleConfig>;
  policy: {
    probeIntervalSeconds: number;
    wallDefaultCooldownHours: number;
    preflightMinRemaining: number;
    stickinessMinutes: number;
    reworkFreshContextThreshold: number;
    spendMode: SpendMode;
    workflowMode: WorkflowMode;
    cashBudget: CashBudgetConfig;
    nightly: NightlyConfig;
    aTierRoles: string[];
    defaultGuardrails: Required<RoleGuardrails>;
  };
  fence: {
    enabled: boolean;
    leadWritable: string[];
    requireTaskWorktree: boolean;
  };
  gate: {
    enabled: boolean;
    maxRounds: number;
    baseBranch: string;
    timeoutSeconds: number;
    defaultVerify: string[];
  };
  prompt: {
    enabled: boolean;
    tieredPersona: boolean;
  };
  errors: {
    config: string[];
    wall: string[];
    blip: string[];
  };
}

export interface ProviderProbeContext {
  secret: string | null;
  poolConfig?: PoolConfig;
  home?: string;
  fetchImpl?: typeof globalThis.fetch;
  now?: Date;
}

export interface ProviderProbeResult {
  windows: QuotaWindow[];
  balance?: BalanceInfo | null;
  note?: string | null;
}

/** Public contract for built-in and user-supplied provider adapters (~/.dsh/devteam/providers/*.ts|.js). */
export interface ProviderAdapter {
  id: string;
  name: string;
  vendor: string;
  brandColor?: string;
  defaultAuthEnv?: string;
  metered?: boolean;
  description?: string;
  wallPatterns?: string[];
  builtin?: boolean;
  sourceFile?: string;
  probeQuota(ctx: ProviderProbeContext): Promise<ProviderProbeResult>;
  listModels?(ctx: ProviderProbeContext): Promise<DiscoveredModel[]>;
}

export interface PoolProbeEntry {
  pool: string;
  adapter?: string | null;
  hasProbe: boolean;
  authConfigured?: boolean;
  authHint?: string | null;
  windows: QuotaWindow[];
  binding: QuotaWindow | null;
  balance: BalanceInfo | null;
  note?: string | null;
  models: DiscoveredModel[];
  error: string | null;
  checkedAt: string;
}

export interface ProbeSnapshot {
  checkedAt: string | null;
  pools: Record<string, PoolProbeEntry>;
}

export interface BudgetState {
  steps: number;
  turns: number;
  lastPromptTokens: number;
  peakPromptTokens: number;
  totalInput: number;
  totalCacheRead: number;
  totalOutput: number;
  stepToolCount: number;
  serialStreak: number;
  compactions: number;
}

export interface BudgetView {
  promptTokens: number;
  peakPromptTokens: number;
  steps: number;
  turns: number;
  totalTokens: number;
  cacheHitPct: number;
  serialStreak: number;
  compactions: number;
  level: 'ok' | 'warn' | 'danger';
  hint: string;
}

export interface AttributionRecord {
  session: string;
  parent: string | null;
  role: string | null;
  project: string;
  task: string | null;
  cwd: string;
  channel: string | null;
  pool: string | null;
  provider: string | null;
  model: string | null;
  startedAt: string;
  source: string;
}

export interface SessionModelSegment {
  provider: string;
  model: string;
  channel: string | null;
  pool: string;
  steps: number;
  turns: number;
  toolSteps: number;
  toolCalls: number;
  retries: number;
  uncachedInput: number;
  cacheRead: number;
  cacheWrite: number;
  output: number;
  totalTokens: number;
  weightedTokens: number;
  equivalentCost: number;
  avgPromptPerStep: number;
  peakPromptTokens: number;
  cacheHitPct: number;
  firstTsMs: number;
  lastTsMs: number;
}

export interface ScannedSession {
  sessionId: string;
  parentId: string | null;
  isSubagent: boolean;
  source?: 'zstd' | 'projcache';
  title: string;
  project: string;
  task: string | null;
  role: string;
  pool: string;
  channel: string | null;
  provider: string | null;
  model: string | null;
  createdAt: string;
  updatedAt: string;
  timestampMs: number;
  steps: number;
  turns: number;
  toolSteps?: number;
  toolCalls?: number;
  retries?: number;
  uncachedInput: number;
  cacheRead: number;
  cacheWrite: number;
  output: number;
  totalTokens: number;
  weightedTokens: number;
  equivalentCost: number;
  lastPromptTokens: number;
  avgPromptPerStep: number;
  cacheHitPct: number;
  anomalies: string[];
  /** Exact per-(provider, model, pool) segments from zstd event stream (falls back to 1 segment from projcache). */
  segments?: SessionModelSegment[];
}

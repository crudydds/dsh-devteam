import { fetchJson } from '../env';
import type { DiscoveredModel, ProviderAdapter, QuotaWindow } from '../../../types/model';

const USAGE_URL = 'https://opencode.ai/inference/go/v1/usage';
const MODELS_URL = 'https://opencode.ai/inference/go/v1/models';
const HEADERS = {
  'x-opencode-plugin': 'opencode-console/0.1.16',
  'x-opencode-session': 'dsh-opencode-0001',
  'user-agent': 'dsh-opencode/1.0',
};

const VENDOR_HINTS: Array<[string, string]> = [
  ['deepseek', 'deepseek'], ['glm', 'zhipu'], ['minimax', 'minimax'],
  ['gpt', 'openai'], ['claude', 'anthropic'], ['gemini', 'google'],
  ['kimi', 'moonshot'], ['qwen', 'alibaba'], ['grok', 'xai'],
];

function guessVendor(id: string): string {
  const lower = String(id || '').toLowerCase();
  for (const [hint, vendor] of VENDOR_HINTS) {
    if (lower.includes(hint)) return vendor;
  }
  return 'unknown';
}

const adapter: ProviderAdapter = {
  id: 'opencode-go',
  name: 'OpenCode Go',
  vendor: 'opencode',
  brandColor: '#10b981',
  defaultAuthEnv: 'OPENCODE_CONSOLE_TOKEN',
  description: '查询 OpenCode Go 账号级 5h / 周 / 月限额并自动发现可用模型',
  wallPatterns: ['(?i)GoUsageLimitError', '(?i)OpenCode Go usage limit reached'],

  async probeQuota({ secret, poolConfig, fetchImpl }) {
    if (!secret) throw new Error(`缺少密钥（${poolConfig?.authEnv || this.defaultAuthEnv}）`);
    const payload = await fetchJson<any>(poolConfig?.probeUrl || USAGE_URL, {
      headers: { ...HEADERS, Authorization: `Bearer ${secret}` },
      fetchImpl,
    });
    const usage = payload?.usage;
    if (!usage || typeof usage !== 'object') throw new Error('响应缺少 usage 对象');
    const order: Array<[string, string]> = [['rolling', '5 小时'], ['weekly', '每周'], ['monthly', '每月']];
    const windows: QuotaWindow[] = [];
    for (const [key, label] of order) {
      const w = usage[key];
      if (!w || typeof w !== 'object' || typeof w.percent !== 'number' || Number.isNaN(w.percent)) continue;
      windows.push({
        key,
        label,
        remaining: Math.max(0, Math.min(1, 1 - w.percent / 100)),
        resetsAt: typeof w.resetsAt === 'string' ? w.resetsAt : null,
      });
    }
    if (!windows.length) throw new Error('usage 中无可用窗口');
    return { windows };
  },

  async listModels({ secret, fetchImpl }): Promise<DiscoveredModel[]> {
    if (!secret) return [];
    try {
      const payload = await fetchJson<any>(MODELS_URL, {
        headers: { ...HEADERS, Authorization: `Bearer ${secret}` },
        fetchImpl,
      });
      const list = Array.isArray(payload?.data) ? payload.data : [];
      return list
        .filter((m: any) => m && typeof m.id === 'string')
        .map((m: any) => ({
          id: m.id,
          name: m.name || m.id,
          provider: 'opencode-go',
          vendor: guessVendor(m.id),
        }));
    } catch {
      return [];
    }
  },
};

export default adapter;

import { fetchJson } from '../env';
import type { DiscoveredModel, ProviderAdapter } from '../../../types/model';

const KEY_URL = 'https://openrouter.ai/api/v1/auth/key';
const CREDITS_URL = 'https://openrouter.ai/api/v1/credits';
const MODELS_URL = 'https://openrouter.ai/api/v1/models';

const adapter: ProviderAdapter = {
  id: 'openrouter',
  name: 'OpenRouter',
  vendor: 'openrouter',
  brandColor: '#ec4899',
  defaultAuthEnv: 'OPENROUTER_API_KEY',
  metered: true,
  description: '查询 OpenRouter Key 额度/已用金额（兼容普通 Key 与管理 Key 余额）并自动发现模型',
  wallPatterns: [
    '(?i)insufficient.?credits?',
    '(?i)key.?limit.?exceeded',
    '(?i)more credits|add credits',
  ],

  async probeQuota({ secret, fetchImpl }) {
    if (!secret) throw new Error('缺少 OPENROUTER_API_KEY');
    const headers = { Authorization: `Bearer ${secret}` };
    const keyRes = await fetchJson<any>(KEY_URL, { headers, fetchImpl });
    const d = keyRes?.data || {};
    const usage = Number(d.usage ?? 0);
    const limit = typeof d.limit === 'number' && Number.isFinite(d.limit) && d.limit > 0 ? d.limit : null;
    const remainingFromKey = typeof d.limit_remaining === 'number'
      ? d.limit_remaining
      : (limit !== null ? Math.max(0, limit - usage) : null);

    // Optional: try /credits if this is a management key (ignore 403 for standard keys)
    let accountBalance: number | null = null;
    try {
      const credRes = await fetchJson<any>(CREDITS_URL, { headers, fetchImpl, timeoutMs: 6000 });
      const tc = Number(credRes?.data?.total_credits);
      const tu = Number(credRes?.data?.total_usage ?? 0);
      if (Number.isFinite(tc)) accountBalance = Math.max(0, tc - tu);
    } catch { /* standard key returns 403 — expected */ }

    const windows = [];
    if (limit !== null && remainingFromKey !== null) {
      windows.push({
        key: 'key_limit',
        label: 'Key 额度上限',
        remaining: Math.max(0, Math.min(1, remainingFromKey / limit)),
        resetsAt: null,
      });
    }

    const effectiveBal = accountBalance !== null ? accountBalance : remainingFromKey;
    const balance = effectiveBal !== null
      ? { amount: Math.round(effectiveBal * 100) / 100, currency: 'USD', available: effectiveBal > 0 }
      : { amount: Math.round(usage * 100) / 100, currency: 'USD', available: true };

    const noteParts = [
      d.is_free_tier ? 'Free Tier' : null,
      `已用 $${usage.toFixed(2)}`,
      limit !== null ? `Key 上限 $${limit.toFixed(2)}` : '不限 Key 上限',
    ].filter(Boolean);

    return { windows, balance, note: noteParts.join(' · ') };
  },

  async listModels({ secret, fetchImpl }) {
    if (!secret) return [];
    try {
      const res = await fetchJson<any>(MODELS_URL, {
        headers: { Authorization: `Bearer ${secret}` },
        fetchImpl,
        timeoutMs: 8000,
      });
      const list = Array.isArray(res?.data) ? res.data : [];
      const out: DiscoveredModel[] = [];
      for (const m of list.slice(0, 60)) {
        if (!m?.id) continue;
        const id = String(m.id);
        const vendor = id.includes('/') ? id.split('/')[0] : 'openrouter';
        out.push({ id, name: String(m.name || id), provider: 'openrouter', vendor });
      }
      return out;
    } catch {
      return [];
    }
  },
};

export default adapter;

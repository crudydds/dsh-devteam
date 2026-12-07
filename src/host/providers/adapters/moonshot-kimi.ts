import { fetchJson } from '../env';
import type { DiscoveredModel, ProviderAdapter } from '../../../types/model';

function baseOf(probeUrl?: string): string {
  const raw = (probeUrl || 'https://api.moonshot.cn/v1').trim().replace(/\/+$/, '');
  return raw.endsWith('/v1') ? raw : `${raw}/v1`;
}

const adapter: ProviderAdapter = {
  id: 'moonshot-kimi',
  name: 'Moonshot / Kimi',
  vendor: 'moonshot',
  brandColor: '#6366f1',
  defaultAuthEnv: 'MOONSHOT_API_KEY',
  metered: true,
  description: '查询 Moonshot / Kimi 官方账户余额（可用/现金/代金券）并自动发现模型',
  wallPatterns: [
    '(?i)exceeded_current_quota_error',
    '(?i)account.?is.?suspended',
    '余额不足|欠费',
  ],

  async probeQuota({ secret, poolConfig, fetchImpl }) {
    if (!secret) throw new Error('缺少 MOONSHOT_API_KEY');
    const url = poolConfig?.probeUrl && poolConfig.probeUrl.includes('/balance')
      ? poolConfig.probeUrl
      : `${baseOf(poolConfig?.probeUrl)}/users/me/balance`;
    const res = await fetchJson<any>(url, {
      headers: { Authorization: `Bearer ${secret}` },
      fetchImpl,
    });
    const d = res?.data || {};
    const avail = Number(d.available_balance ?? 0);
    const cash = Number(d.cash_balance ?? 0);
    const voucher = Number(d.voucher_balance ?? 0);
    const currency = url.includes('.ai/') ? 'USD' : 'CNY';

    return {
      windows: [],
      balance: {
        amount: Math.round(avail * 100) / 100,
        currency,
        available: avail > 0,
      },
      note: `可用 ${avail.toFixed(2)}（现金 ${cash.toFixed(2)} + 代金券 ${voucher.toFixed(2)} ${currency}）`,
    };
  },

  async listModels({ secret, poolConfig, fetchImpl }) {
    if (!secret) return [];
    try {
      const res = await fetchJson<any>(`${baseOf(poolConfig?.probeUrl)}/models`, {
        headers: { Authorization: `Bearer ${secret}` },
        fetchImpl,
        timeoutMs: 8000,
      });
      const list = Array.isArray(res?.data) ? res.data : [];
      const out: DiscoveredModel[] = [];
      for (const m of list) {
        if (!m?.id) continue;
        out.push({ id: String(m.id), name: String(m.id), provider: 'moonshot', vendor: 'moonshot' });
      }
      return out;
    } catch {
      return [];
    }
  },
};

export default adapter;

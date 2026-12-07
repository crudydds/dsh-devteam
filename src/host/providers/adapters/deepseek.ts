import { fetchJson } from '../env';
import type { ProviderAdapter } from '../../../types/model';

const BALANCE_URL = 'https://api.deepseek.com/user/balance';

const adapter: ProviderAdapter = {
  id: 'deepseek',
  name: 'DeepSeek 官方 API',
  vendor: 'deepseek',
  brandColor: '#0ea5e9',
  defaultAuthEnv: 'DEEPSEEK_API_KEY',
  metered: true,
  description: '查询 DeepSeek 官方账户余额（按量兜底池）',
  wallPatterns: ['(?i)insufficient.?balance', '(?i)balance.{0,12}(not enough|insufficient)'],

  async probeQuota({ secret, poolConfig, fetchImpl }) {
    if (!secret) return { windows: [], balance: null, note: '未配置余额查询密钥（按量池仍可直接调用）' };
    const payload = await fetchJson<any>(poolConfig?.probeUrl || BALANCE_URL, {
      headers: { Authorization: `Bearer ${secret}` },
      fetchImpl,
    });
    const infos = Array.isArray(payload?.balance_infos) ? payload.balance_infos : [];
    const primary = infos.find((b: any) => b.currency === 'CNY') || infos[0];
    const total = primary ? Number(primary.total_balance) : NaN;
    const currency = primary?.currency || 'CNY';
    return {
      windows: [],
      balance: Number.isFinite(total) ? { amount: total, currency, available: payload?.is_available !== false } : null,
    };
  },
};

export default adapter;

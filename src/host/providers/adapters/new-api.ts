// Universal One-API / New-API / VoAPI Relay Adapter.
// Queries standard `/v1/dashboard/billing/subscription` + `/v1/dashboard/billing/usage`
// and `/v1/models` on any self-hosted or third-party New-API / One-API relay!
import { fetchJson } from '../env';
import type { DiscoveredModel, ProviderAdapter } from '../../../types/model';

function rootOf(probeUrl?: string): string {
  const raw = String(probeUrl || '').trim().replace(/\/+$/, '');
  if (!raw) throw new Error('请在资源池配置中填写中转站基础地址（probeUrl，如 https://relay.example.com）');
  return raw.replace(/\/v1(?:\/.*)?$/i, '');
}

const adapter: ProviderAdapter = {
  id: 'new-api',
  name: 'One-API / New-API 中转站',
  vendor: 'relay',
  brandColor: '#f59e0b',
  defaultAuthEnv: 'RELAY_API_KEY',
  metered: true,
  description: '适配任意 One-API / New-API 中转站：自动查总额度/已用余额与 /v1/models 列表',
  wallPatterns: [
    '(?i)insufficient_user_quota',
    '(?i)quota.?is.?not.?enough',
    '令牌额度不足|用户额度不足|额度已用尽',
  ],

  async probeQuota({ secret, poolConfig, fetchImpl, now = new Date() }) {
    if (!secret) throw new Error(`缺少 ${poolConfig?.authEnv || 'RELAY_API_KEY'}`);
    const origin = rootOf(poolConfig?.probeUrl);
    const headers = { Authorization: `Bearer ${secret}` };

    const sub = await fetchJson<any>(`${origin}/v1/dashboard/billing/subscription`, { headers, fetchImpl });
    const hardLimit = Number(sub?.hard_limit_usd ?? sub?.system_hard_limit_usd ?? 0);

    // Fetch usage across wide window (last 100 days to today)
    const endDate = new Date(now.getTime() + 86400_000).toISOString().slice(0, 10);
    const startDate = new Date(now.getTime() - 99 * 86400_000).toISOString().slice(0, 10);
    let usedUsd = 0;
    try {
      const usage = await fetchJson<any>(
        `${origin}/v1/dashboard/billing/usage?start_date=${startDate}&end_date=${endDate}`,
        { headers, fetchImpl },
      );
      // One-API / New-API returns total_usage in US cents (100 = $1.00)
      usedUsd = Number(usage?.total_usage ?? 0) / 100;
    } catch { /* some relays disable /usage */ }

    const remUsd = Math.max(0, hardLimit - usedUsd);
    const windows = hardLimit > 0
      ? [{
          key: 'quota',
          label: '中转总额度',
          remaining: Math.max(0, Math.min(1, remUsd / hardLimit)),
          resetsAt: null,
        }]
      : [];

    const currency = poolConfig?.balanceCurrency || 'USD';
    return {
      windows,
      balance: {
        amount: Math.round(remUsd * 100) / 100,
        currency,
        available: hardLimit <= 0 || remUsd > 0,
      },
      note: hardLimit > 0
        ? `剩余 $${remUsd.toFixed(2)} / 总额 $${hardLimit.toFixed(2)}（已用 $${usedUsd.toFixed(2)}）`
        : '中转站连通正常',
    };
  },

  async listModels({ secret, poolConfig, fetchImpl }) {
    if (!secret || !poolConfig?.probeUrl) return [];
    try {
      const origin = rootOf(poolConfig.probeUrl);
      const res = await fetchJson<any>(`${origin}/v1/models`, {
        headers: { Authorization: `Bearer ${secret}` },
        fetchImpl,
        timeoutMs: 8000,
      });
      const list = Array.isArray(res?.data) ? res.data : [];
      const out: DiscoveredModel[] = [];
      for (const m of list.slice(0, 60)) {
        if (!m?.id) continue;
        const id = String(m.id);
        out.push({ id, name: id, provider: poolConfig.vendor || 'relay', vendor: poolConfig.vendor || 'relay' });
      }
      return out;
    } catch {
      return [];
    }
  },
};

export default adapter;

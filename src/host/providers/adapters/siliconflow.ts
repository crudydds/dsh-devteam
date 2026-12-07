import { fetchJson } from '../env';
import type { DiscoveredModel, ProviderAdapter } from '../../../types/model';

const USER_INFO_URL = 'https://api.siliconflow.cn/v1/user/info';
const MODELS_URL = 'https://api.siliconflow.cn/v1/models?type=text&sub_type=chat';

const adapter: ProviderAdapter = {
  id: 'siliconflow',
  name: 'SiliconFlow 硅基流动',
  vendor: 'siliconflow',
  brandColor: '#7c3aed',
  defaultAuthEnv: 'SILICONFLOW_API_KEY',
  metered: true,
  description: '查询硅基流动官方账户总余额（赠送 + 充值）并自动发现对话模型',
  wallPatterns: [
    '(?i)insufficient.?balance',
    '账户余额不足|余额不足',
  ],

  async probeQuota({ secret, poolConfig, fetchImpl }) {
    if (!secret) throw new Error('缺少 SILICONFLOW_API_KEY');
    const url = poolConfig?.probeUrl || USER_INFO_URL;
    const res = await fetchJson<any>(url, {
      headers: { Authorization: `Bearer ${secret}` },
      fetchImpl,
    });
    const d = res?.data || {};
    const total = Number(d.totalBalance ?? d.balance ?? 0);
    const charge = Number(d.chargeBalance ?? 0);
    const gift = Number(d.balance ?? 0);
    const active = d.status ? String(d.status).toLowerCase() === 'normal' : true;

    return {
      windows: [],
      balance: {
        amount: Math.round(total * 100) / 100,
        currency: 'CNY',
        available: active && total > 0,
      },
      note: `总余额 ¥${total.toFixed(2)}（充值 ¥${charge.toFixed(2)} + 赠送 ¥${gift.toFixed(2)}）`,
    };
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
        const vendor = id.includes('/') ? id.split('/')[0].toLowerCase() : 'siliconflow';
        out.push({ id, name: id, provider: 'siliconflow', vendor });
      }
      return out;
    } catch {
      return [];
    }
  },
};

export default adapter;

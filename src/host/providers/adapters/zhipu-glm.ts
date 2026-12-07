import { fetchJson } from '../env';
import type { ProviderAdapter, QuotaWindow } from '../../../types/model';

const URL = 'https://open.bigmodel.cn/api/monitor/usage/quota/limit';
const LABELS: Record<number, string> = { 3: '5 小时', 6: '每周', 5: '每月' };

const adapter: ProviderAdapter = {
  id: 'zhipu-glm',
  name: '智谱 GLM Coding Plan',
  vendor: 'zhipu',
  brandColor: '#3b82f6',
  defaultAuthEnv: 'ZAI_CODING_CN_API_KEY',
  description: '查询智谱 GLM Coding Plan 5 小时与每周额度窗口',
  wallPatterns: ['(?i)(code|error)\\D{0,12}\\b(1308|1310)\\b'],

  async probeQuota({ secret, poolConfig, fetchImpl }) {
    if (!secret) throw new Error(`缺少密钥（${poolConfig?.authEnv || this.defaultAuthEnv}）`);
    const payload = await fetchJson<any>(poolConfig?.probeUrl || URL, {
      headers: { Authorization: `Bearer ${secret}` },
      fetchImpl,
    });
    const limits = payload?.data?.limits;
    if (!Array.isArray(limits) || !limits.length) throw new Error('响应缺少 data.limits');
    const windows: QuotaWindow[] = [];
    for (const item of limits) {
      if (!item || typeof item !== 'object') continue;
      const used = item.percentage;
      if (typeof used !== 'number' || Number.isNaN(used)) continue;
      const unit = Number(item.unit);
      const resetsAt = typeof item.nextResetTime === 'number' && Number.isFinite(item.nextResetTime)
        ? new Date(item.nextResetTime).toISOString()
        : null;
      windows.push({
        key: String(item.unit ?? windows.length),
        label: LABELS[unit] || `窗口 ${item.unit}`,
        remaining: Math.max(0, Math.min(1, 1 - used / 100)),
        resetsAt,
      });
    }
    if (!windows.length) throw new Error('limits 中无可用窗口');
    return { windows };
  },
};

export default adapter;

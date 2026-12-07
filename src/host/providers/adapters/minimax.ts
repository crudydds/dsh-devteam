import { fetchJson } from '../env';
import type { ProviderAdapter, QuotaWindow } from '../../../types/model';

const URL = 'https://api.minimax.cn/v1/api/openplatform/coding_plan/remains';

const adapter: ProviderAdapter = {
  id: 'minimax',
  name: 'MiniMax 订阅套餐',
  vendor: 'minimax',
  brandColor: '#8b5cf6',
  defaultAuthEnv: 'MINIMAX_CN_API_KEY',
  description: '查询 MiniMax Coding / Token Plan 5 小时与每周剩余额度',
  wallPatterns: [
    '用量上限',
    '(?i)token\\s?plan.{0,30}(上限|limit|exceeded|用尽)',
    '(?i)\\(2056\\)',
    '购买积分',
  ],

  async probeQuota({ secret, poolConfig, fetchImpl, now = new Date() }) {
    if (!secret) throw new Error(`缺少密钥（${poolConfig?.authEnv || this.defaultAuthEnv}）`);
    const payload = await fetchJson<any>(poolConfig?.probeUrl || URL, {
      headers: { Authorization: `Bearer ${secret}` },
      fetchImpl,
    });
    const rows = payload?.model_remains;
    if (!Array.isArray(rows) || !rows.length) throw new Error('响应缺少 model_remains');
    const specs: Array<[string, string, string, string]> = [
      ['interval', '5 小时', 'current_interval_remaining_percent', 'remains_time'],
      ['weekly', '每周', 'current_weekly_remaining_percent', 'weekly_remains_time'],
    ];
    const windows: QuotaWindow[] = [];
    for (const [key, label, pctField, resetField] of specs) {
      const vals: number[] = [];
      const resetMs: number[] = [];
      for (const row of rows) {
        if (!row || typeof row !== 'object') continue;
        const pct = row[pctField];
        if (typeof pct === 'number' && Number.isFinite(pct)) vals.push(Math.max(0, Math.min(1, pct / 100)));
        const rem = row[resetField];
        if (typeof rem === 'number' && Number.isFinite(rem) && rem > 0) resetMs.push(rem);
      }
      if (!vals.length) continue;
      const resetsAt = resetMs.length ? new Date(now.getTime() + Math.min(...resetMs)).toISOString() : null;
      windows.push({ key, label, remaining: Math.min(...vals), resetsAt });
    }
    if (!windows.length) throw new Error('model_remains 中无可用窗口');
    return { windows };
  },
};

export default adapter;

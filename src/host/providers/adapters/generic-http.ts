import { fetchJson } from '../env';
import type { BalanceInfo, ProviderAdapter, QuotaWindow } from '../../../types/model';

export function getPath(obj: unknown, dotted?: string): unknown {
  if (!dotted || typeof dotted !== 'string') return undefined;
  let cur: any = obj;
  for (const part of dotted.split('.')) {
    if (cur === null || cur === undefined) return undefined;
    cur = cur[part];
  }
  return cur;
}

function normalizeReset(val: unknown, now: Date): string | null {
  if (val === null || val === undefined || val === '') return null;
  if (typeof val === 'number' && Number.isFinite(val)) {
    if (val > 1e12) return new Date(val).toISOString();
    if (val > 1e9) return new Date(val * 1000).toISOString();
    if (val > 0) return new Date(now.getTime() + val * 1000).toISOString();
    return null;
  }
  if (typeof val === 'string') {
    const d = new Date(val);
    return Number.isNaN(d.getTime()) ? val : d.toISOString();
  }
  return null;
}

const adapter: ProviderAdapter = {
  id: 'generic-http',
  name: '通用 HTTP 订阅探针（零代码）',
  vendor: 'custom',
  brandColor: '#f59e0b',
  defaultAuthEnv: '',
  description: '通过声明 URL 与 JSON 字段路径接入任意第三方订阅/中转站，无需编写代码',
  wallPatterns: [],

  async probeQuota({ secret, poolConfig = {}, fetchImpl, now = new Date() }) {
    const url = poolConfig.probeUrl;
    if (!url) throw new Error('generic-http 需要配置 probeUrl');
    const headers: Record<string, string> = { ...(poolConfig.headers || {}) };
    if (secret) {
      const hName = poolConfig.authHeader || 'Authorization';
      const prefix = poolConfig.authPrefix !== undefined ? poolConfig.authPrefix : 'Bearer ';
      headers[hName] = `${prefix}${secret}`;
    }
    const payload = await fetchJson<any>(url, {
      method: poolConfig.method || 'GET',
      headers,
      body: poolConfig.body,
      fetchImpl,
    });

    const windows: QuotaWindow[] = [];
    for (const spec of Array.isArray(poolConfig.windows) ? poolConfig.windows : []) {
      let remaining: number | null = null;
      if (spec.remainingFractionPath) {
        const v = Number(getPath(payload, spec.remainingFractionPath));
        if (Number.isFinite(v)) remaining = v;
      } else if (spec.remainingPercentPath) {
        const v = Number(getPath(payload, spec.remainingPercentPath));
        if (Number.isFinite(v)) remaining = v / 100;
      } else if (spec.usedPercentPath) {
        const v = Number(getPath(payload, spec.usedPercentPath));
        if (Number.isFinite(v)) remaining = 1 - v / 100;
      } else if (spec.usedPath && spec.limitPath) {
        const used = Number(getPath(payload, spec.usedPath));
        const limit = Number(getPath(payload, spec.limitPath));
        if (Number.isFinite(used) && Number.isFinite(limit) && limit > 0) remaining = 1 - used / limit;
      } else if (spec.remainingPath && spec.limitPath) {
        const rem = Number(getPath(payload, spec.remainingPath));
        const limit = Number(getPath(payload, spec.limitPath));
        if (Number.isFinite(rem) && Number.isFinite(limit) && limit > 0) remaining = rem / limit;
      }
      if (remaining === null) continue;
      windows.push({
        key: String(spec.key || `w${windows.length}`),
        label: String(spec.label || spec.key || '额度'),
        remaining: Math.max(0, Math.min(1, remaining)),
        resetsAt: normalizeReset(getPath(payload, spec.resetPath), now),
      });
    }

    let balance: BalanceInfo | null = null;
    if (poolConfig.balancePath) {
      const amt = Number(getPath(payload, poolConfig.balancePath));
      if (Number.isFinite(amt)) {
        balance = { amount: amt, currency: poolConfig.balanceCurrency || 'USD', available: amt > 0 };
      }
    }
    return { windows, balance };
  },
};

export default adapter;

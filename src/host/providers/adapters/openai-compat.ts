// Universal OpenAI-Compatible Liveness, Rate-Limit Header & Model Discovery Adapter.
// Covers OpenAI, Anthropic-compatible gateways, Google Gemini OpenAI endpoint,
// Aliyun DashScope (百炼), Volcengine Ark (火山方舟), Groq, Together, xAI, etc.
import type { DiscoveredModel, ProviderAdapter, QuotaWindow } from '../../../types/model';

function modelsEndpoint(probeUrl?: string): string {
  const raw = String(probeUrl || '').trim().replace(/\/+$/, '');
  if (!raw) throw new Error('请填写兼容接口基础地址（probeUrl，如 https://api.openai.com/v1）');
  if (raw.endsWith('/models')) return raw;
  return `${raw}/models`;
}

const adapter: ProviderAdapter = {
  id: 'openai-compat',
  name: 'OpenAI 兼容站（OpenAI / 百炼 / 火山 / Gemini 等）',
  vendor: 'openai',
  brandColor: '#10b981',
  defaultAuthEnv: 'OPENAI_API_KEY',
  metered: false,
  description: '通过 /models 验证 Key 连通性、自动发现模型、提取速率限制响应头，并内置多厂耗尽识别规则',
  wallPatterns: [
    '(?i)insufficient_quota',
    '(?i)credit.?balance.?is.?too.?low',
    '(?i)RESOURCE_EXHAUSTED',
    '(?i)Arrearage|AccountOverdueError|AllocationQuota',
    '(?i)billing_not_active|exceeded your current quota',
  ],

  async probeQuota({ secret, poolConfig, fetchImpl = globalThis.fetch }) {
    if (!secret) throw new Error(`缺少 ${poolConfig?.authEnv || 'API Key'}`);
    const url = modelsEndpoint(poolConfig?.probeUrl);
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), 12_000);
    try {
      const res = await fetchImpl(url, {
        headers: { Accept: 'application/json', Authorization: `Bearer ${secret}` },
        signal: controller.signal,
      });
      if (!res.ok) {
        const txt = await res.text().catch(() => '');
        throw new Error(`HTTP ${res.status}: ${txt.slice(0, 140)}`);
      }
      const data: any = await res.json().catch(() => ({}));
      const count = Array.isArray(data?.data) ? data.data.length : 0;

      // Parse standard x-ratelimit-* headers if provider exposes them
      const windows: QuotaWindow[] = [];
      const remReq = Number(res.headers?.get?.('x-ratelimit-remaining-requests'));
      const limReq = Number(res.headers?.get?.('x-ratelimit-limit-requests'));
      if (Number.isFinite(remReq) && Number.isFinite(limReq) && limReq > 0) {
        windows.push({
          key: 'rpm',
          label: '请求速率窗口',
          remaining: Math.max(0, Math.min(1, remReq / limReq)),
          resetsAt: null,
        });
      }
      const remTok = Number(res.headers?.get?.('x-ratelimit-remaining-tokens'));
      const limTok = Number(res.headers?.get?.('x-ratelimit-limit-tokens'));
      if (Number.isFinite(remTok) && Number.isFinite(limTok) && limTok > 0) {
        windows.push({
          key: 'tpm',
          label: 'Token 速率窗口',
          remaining: Math.max(0, Math.min(1, remTok / limTok)),
          resetsAt: null,
        });
      }

      return {
        windows,
        balance: null,
        note: count > 0 ? `Key 连通正常（发现 ${count} 个模型）` : 'Key 连通正常',
      };
    } finally {
      clearTimeout(timer);
    }
  },

  async listModels({ secret, poolConfig, fetchImpl = globalThis.fetch }) {
    if (!secret || !poolConfig?.probeUrl) return [];
    try {
      const res = await fetchImpl(modelsEndpoint(poolConfig.probeUrl), {
        headers: { Accept: 'application/json', Authorization: `Bearer ${secret}` },
      });
      if (!res.ok) return [];
      const data: any = await res.json();
      const list = Array.isArray(data?.data) ? data.data : [];
      const vendor = poolConfig.vendor || 'openai';
      const out: DiscoveredModel[] = [];
      for (const m of list.slice(0, 60)) {
        if (!m?.id) continue;
        out.push({ id: String(m.id), name: String(m.id), provider: vendor, vendor });
      }
      return out;
    } catch {
      return [];
    }
  },
};

export default adapter;

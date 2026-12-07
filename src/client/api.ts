const BASE = '/devteam';

export async function apiFetch<T = any>(path: string, init: RequestInit = {}): Promise<T> {
  let res: Response;
  try {
    res = await fetch(BASE + path, {
      headers: { 'content-type': 'application/json', ...(init.headers as Record<string, string> || {}) },
      ...init,
    });
  } catch {
    throw new Error('无法连接 DevTeam Host API（/devteam），请确认 dsh-devteam 插件已加载。');
  }
  let data: any = null;
  try { data = await res.json(); } catch { /* non-JSON */ }
  if (!res.ok) throw new Error(data?.error || `请求失败 (${res.status})`);
  return data as T;
}

export const apiGet = <T = any>(path: string) => apiFetch<T>(path);
export const apiPost = <T = any>(path: string, body: unknown) =>
  apiFetch<T>(path, { method: 'POST', body: JSON.stringify(body) });

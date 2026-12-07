const BASE = '/devteam';

export async function apiFetch<T = any>(path: string, init: RequestInit = {}): Promise<T> {
  let res: Response;
  try {
    const extraHeaders = (init.headers as Record<string, string>) || {};
    const headers: Record<string, string> = init.body !== undefined
      ? { 'content-type': 'application/json', ...extraHeaders }
      : extraHeaders;
    res = await fetch(BASE + path, { ...init, headers });
  } catch {
    throw new Error('无法连接 DevTeam Host API（/devteam），请确认 dsh-devteam 插件已加载。');
  }
  const rawText = await res.text().catch(() => '');
  let data: any = null;
  try { data = rawText ? JSON.parse(rawText) : null; } catch { /* non-JSON */ }
  if (!res.ok) {
    const detail = data?.error || (rawText && rawText.length < 200 ? rawText.trim() : '');
    throw new Error(detail ? `${detail} (${res.status})` : `请求失败 (${res.status})`);
  }
  return data as T;
}

export const apiGet = <T = any>(path: string) => apiFetch<T>(path);
export const apiPost = <T = any>(path: string, body: unknown) =>
  apiFetch<T>(path, { method: 'POST', body: JSON.stringify(body) });

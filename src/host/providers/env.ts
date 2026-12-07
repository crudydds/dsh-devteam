// Credential resolver: checks process.env first, then $DSH_HOME/.env.
import fs from 'node:fs';
import path from 'node:path';
import { dshHome } from '../../shared/config';

export function readEnvFile(home?: string): Record<string, string> {
  const file = path.join(dshHome(home), '.env');
  const map: Record<string, string> = {};
  let text: string;
  try { text = fs.readFileSync(file, 'utf8'); } catch { return map; }
  for (const raw of text.split(/\r?\n/)) {
    const line = raw.trim();
    if (!line || line.startsWith('#') || !line.includes('=')) continue;
    const idx = line.indexOf('=');
    const key = line.slice(0, idx).trim();
    let val = line.slice(idx + 1).trim();
    if (val.length >= 2 && ((val[0] === '"' && val.at(-1) === '"') || (val[0] === "'" && val.at(-1) === "'"))) {
      val = val.slice(1, -1);
    }
    if (key && val) map[key] = val;
  }
  return map;
}

export function resolveSecret(envName?: string, { home, env = process.env }: { home?: string; env?: NodeJS.ProcessEnv } = {}): string | null {
  if (!envName) return null;
  const direct = (env[envName] || '').trim();
  if (direct) return direct;
  const fileMap = readEnvFile(home);
  return (fileMap[envName] || '').trim() || null;
}

export function maskSecret(value?: string | null): string | null {
  if (!value) return null;
  if (value.length <= 8) return '****';
  return `${value.slice(0, 4)}…${value.slice(-4)}`;
}

export async function fetchJson<T = any>(
  url: string,
  { headers = {}, method = 'GET', body, timeoutMs = 12_000, fetchImpl = globalThis.fetch }: {
    headers?: Record<string, string>;
    method?: string;
    body?: unknown;
    timeoutMs?: number;
    fetchImpl?: typeof globalThis.fetch;
  } = {},
): Promise<T> {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  try {
    const res = await fetchImpl(url, {
      method,
      headers: { Accept: 'application/json', ...headers },
      ...(body !== undefined ? { body: typeof body === 'string' ? body : JSON.stringify(body) } : {}),
      signal: controller.signal,
    });
    const text = await res.text();
    if (!res.ok) throw new Error(`HTTP ${res.status}: ${text.slice(0, 160)}`);
    try {
      return JSON.parse(text) as T;
    } catch {
      throw new Error(`Invalid JSON response (${text.slice(0, 120)})`);
    }
  } finally {
    clearTimeout(timer);
  }
}

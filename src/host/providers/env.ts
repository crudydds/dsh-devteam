// Credential resolver: checks process.env, $DSH_HOME/.env, $DSH_HOME/.credentials.yaml (refs),
// and optional inline `apiKey` in DSH profile patches (strictly read-only, never logged).
import fs from 'node:fs';
import path from 'node:path';
import { dshHome, readProfileProviders } from '../../shared/config';

function stripQuotes(s: string): string {
  const t = s.trim();
  if (t.length >= 2 && ((t[0] === '"' && t.at(-1) === '"') || (t[0] === "'" && t.at(-1) === "'"))) {
    return t.slice(1, -1);
  }
  return t;
}

export function readEnvFile(home?: string): Record<string, string> {
  const base = dshHome(home);
  const candidates = [
    path.join(base, '.env'),
    path.join(base, 'profiles', 'desktop', '.env'),
    path.join(base, 'profiles', 'web', '.env'),
  ];
  const map: Record<string, string> = {};
  for (const file of candidates) {
    let text: string;
    try { text = fs.readFileSync(file, 'utf8'); } catch { continue; }
    for (const raw of text.split(/\r?\n/)) {
      const line = raw.trim();
      if (!line || line.startsWith('#') || !line.includes('=')) continue;
      const idx = line.indexOf('=');
      const key = line.slice(0, idx).trim();
      const val = stripQuotes(line.slice(idx + 1));
      if (key && val && !map[key]) map[key] = val;
    }
  }
  return map;
}

/**
 * Parse DSH's native `$DSH_HOME/.credentials.yaml`:
 *   1. `refs:` table (used by `llm-pi-ai` providers on macOS & Windows)
 *   2. `records:` entries for built-in plugins like `@deepseek-ai/dsh-llm-deepseek-api-key`
 *      (maps any `*deepseek*` record's `apiKey`/`key`/`secret` to `DEEPSEEK_API_KEY` when not in `refs:`)
 */
export function readDshCredentialsYaml(home?: string): Record<string, string> {
  const file = path.join(dshHome(home), '.credentials.yaml');
  const map: Record<string, string> = {};
  let text: string;
  try { text = fs.readFileSync(file, 'utf8'); } catch { return map; }

  const lines = text.split(/\r?\n/);
  let section: 'none' | 'refs' | 'records' = 'none';
  let refsIndent = -1;
  let pendingKey: string | null = null;
  let recIndent = -1;
  let curRecordName = '';

  for (const raw of lines) {
    const trimmed = raw.trim();
    if (!trimmed || trimmed.startsWith('#')) continue;
    const indent = raw.search(/\S/);

    if (indent === 0) {
      pendingKey = null;
      curRecordName = '';
      if (/^refs:\s*(\{.*\})?$/.test(trimmed)) {
        section = 'refs';
        refsIndent = -1;
        const inline = trimmed.slice(5).trim();
        if (inline.startsWith('{') && inline.endsWith('}')) {
          try {
            const obj = JSON.parse(inline);
            for (const [k, v] of Object.entries(obj)) {
              if (typeof v === 'string' && v.trim()) map[k] = v.trim();
            }
          } catch { /* ignore */ }
          section = 'none';
        }
        continue;
      }
      if (/^records:\s*$/.test(trimmed)) {
        section = 'records';
        recIndent = -1;
        continue;
      }
      section = 'none';
      continue;
    }

    if (section === 'refs') {
      if (refsIndent === -1) refsIndent = indent;
      if (indent === refsIndent) {
        pendingKey = null;
        const idx = trimmed.indexOf(':');
        if (idx <= 0) continue;
        const k = stripQuotes(trimmed.slice(0, idx));
        const rest = trimmed.slice(idx + 1).trim();
        if (!rest) {
          pendingKey = k;
        } else if (rest.startsWith('{') && rest.endsWith('}')) {
          try {
            const obj = JSON.parse(rest);
            const v = obj?.value ?? obj?.secret ?? obj?.apiKey;
            if (typeof v === 'string' && v.trim()) map[k] = v.trim();
          } catch { /* ignore */ }
        } else {
          const val = stripQuotes(rest);
          if (k && val) map[k] = val;
        }
      } else if (pendingKey && indent > refsIndent) {
        const m = /^(?:value|secret|apiKey|token):\s*(.+)$/.exec(trimmed);
        if (m) {
          const val = stripQuotes(m[1]);
          if (val) map[pendingKey] = val;
          pendingKey = null;
        }
      }
      continue;
    }

    if (section === 'records') {
      if (recIndent === -1) recIndent = indent;
      if (indent === recIndent) {
        const idx = trimmed.indexOf(':');
        curRecordName = idx > 0 ? stripQuotes(trimmed.slice(0, idx)) : '';
      } else if (curRecordName && /deepseek/i.test(curRecordName) && !/account|session|oauth/i.test(curRecordName)) {
        const m = /^(?:apiKey|api_key|key|secret|token):\s*(.+)$/.exec(trimmed);
        if (m && !map.DEEPSEEK_API_KEY) {
          const val = stripQuotes(m[1]);
          if (val && val.length >= 8) map.DEEPSEEK_API_KEY = val;
        }
      }
    }
  }

  return map;
}

/** Collect all available credential ref names/values (env -> .env -> .credentials.yaml -> inline apiKey). */
export function readInlineProfileApiKeys(home?: string): Record<string, string> {
  const out: Record<string, string> = {};
  try {
    const providers = readProfileProviders(undefined, home);
    for (const [provName, spec] of Object.entries(providers)) {
      const lit = typeof spec?.apiKey === 'string' ? spec.apiKey.trim() : '';
      if (!lit) continue;
      if (typeof spec?.apiKeyEnv === 'string' && spec.apiKeyEnv.trim()) {
        out[spec.apiKeyEnv.trim()] = lit;
      }
      out[provName] = lit;
    }
  } catch { /* ignore */ }
  return out;
}

export function resolveSecret(
  envName?: string,
  { home, env = process.env }: { home?: string; env?: NodeJS.ProcessEnv } = {},
): string | null {
  if (!envName) return null;
  const direct = (env[envName] || '').trim();
  if (direct) return direct;

  const envFileMap = readEnvFile(home);
  if (envFileMap[envName]) return envFileMap[envName];

  const credMap = readDshCredentialsYaml(home);
  if (credMap[envName]) return credMap[envName];

  const inlineMap = readInlineProfileApiKeys(home);
  if (inlineMap[envName]) return inlineMap[envName];

  return null;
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

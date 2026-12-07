// Error classification (wall / config / blip / other) and reset-time extraction.

export type FailureKind = 'wall' | 'config' | 'blip' | 'other';

export interface FailureLike {
  code?: string;
  status?: number;
  message?: string;
}

const WALL_CODES = new Set(['QUOTA', 'ACCOUNT_QUOTA', 'HTTP_402']);
const CONFIG_CODES = new Set([
  'AUTH', 'INVALID_CREDENTIAL', 'MISSING_CREDENTIAL', 'UNKNOWN_MODEL',
  'MODEL_UNSUPPORTED', 'NO_ADAPTER', 'INVALID_CONFIG',
  'ACCOUNT_TOKEN_INVALID', 'ACCOUNT_SIGN_IN_REQUIRED',
]);
const BLIP_CODES = new Set(['RATE_LIMIT', 'SERVER', 'TIMEOUT', 'TRANSPORT', 'EMPTY_RESPONSE', 'STREAM_CLOSED']);

function compile(pattern: string): RegExp | null {
  try {
    if (pattern.startsWith('(?i)')) return new RegExp(pattern.slice(4), 'i');
    return new RegExp(pattern);
  } catch {
    return null;
  }
}

function matchesAny(text: string, patterns?: Array<string | RegExp>): boolean {
  for (const p of patterns || []) {
    const rx = p instanceof RegExp ? p : compile(String(p));
    if (rx && rx.test(text)) return true;
  }
  return false;
}

export function classifyFailure(
  failure: FailureLike | string | null | undefined,
  errors: { wall?: string[]; config?: string[]; blip?: string[] } = {},
  extraWallPatterns: string[] = [],
): FailureKind {
  const code = typeof failure === 'object' && failure ? String(failure.code || '') : '';
  const status = typeof failure === 'object' && failure ? Number(failure.status || 0) : 0;
  const msg = typeof failure === 'string'
    ? failure
    : `${code} ${status || ''} ${failure?.message || ''}`.trim();

  const wallPatterns = [...(errors.wall || []), ...(extraWallPatterns || [])];
  if (WALL_CODES.has(code) || status === 402 || matchesAny(msg, wallPatterns)) return 'wall';
  if (CONFIG_CODES.has(code) || status === 401 || matchesAny(msg, errors.config || [])) return 'config';
  if (BLIP_CODES.has(code) || status === 429 || (status >= 500 && status < 600) || matchesAny(msg, errors.blip || [])) return 'blip';
  return 'other';
}

export function parseResetTime(failure: FailureLike | string | null | undefined, now = new Date()): Date | null {
  const text = typeof failure === 'string' ? failure : String(failure?.message || '');
  if (!text) return null;

  const abs = /(\d{4}-\d{2}-\d{2})[T ](\d{2}:\d{2}(?::\d{2})?)(Z|[+-]\d{2}:?\d{2})?/.exec(text);
  if (abs) {
    const iso = `${abs[1]}T${abs[2].length === 5 ? abs[2] + ':00' : abs[2]}${abs[3] || ''}`;
    const d = new Date(iso);
    if (!Number.isNaN(d.getTime()) && d.getTime() > now.getTime()) return d;
  }

  const rel = /(?:resets?\s+in|after|wait|将在|剩余)\s*([0-9dhms\s]+)/i.exec(text)
    || /\b(\d+d(?:\s*\d+h)?(?:\s*\d+m)?|\d+h\s*\d+m)\b/i.exec(text);
  if (rel) {
    const chunk = rel[1];
    let ms = 0;
    const d = /(\d+)\s*d/i.exec(chunk);
    const h = /(\d+)\s*h/i.exec(chunk);
    const m = /(\d+)\s*m(?!s)/i.exec(chunk);
    const s = /(\d+)\s*s/i.exec(chunk);
    if (d) ms += Number(d[1]) * 86400_000;
    if (h) ms += Number(h[1]) * 3600_000;
    if (m) ms += Number(m[1]) * 60_000;
    if (s) ms += Number(s[1]) * 1000;
    if (ms > 0) return new Date(now.getTime() + ms);
  }

  return null;
}

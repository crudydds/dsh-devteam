import type React from 'react';

export const COLORS = {
  ok: '#10b981',
  warn: '#f59e0b',
  danger: '#ef4444',
  info: '#3b82f6',
  violet: '#8b5cf6',
  cyan: '#0ea5e9',
  muted: '#64748b',
} as const;

export const BRAND_SWATCHES = ['#10b981', '#3b82f6', '#8b5cf6', '#0ea5e9', '#f59e0b', '#ec4899', '#ef4444', '#14b8a6'];

export const SURFACE = {
  bg: 'var(--bg-primary, transparent)',
  card: 'color-mix(in srgb, currentColor 3.5%, transparent)',
  cardHover: 'color-mix(in srgb, currentColor 6%, transparent)',
  elevated: 'var(--bg-secondary, color-mix(in srgb, Canvas 94%, currentColor 6%))',
  border: 'color-mix(in srgb, currentColor 11%, transparent)',
  borderStrong: 'color-mix(in srgb, currentColor 20%, transparent)',
  subtleText: 'color-mix(in srgb, currentColor 62%, transparent)',
  faintText: 'color-mix(in srgb, currentColor 44%, transparent)',
} as const;

export const tint = (hex: string, pct = 14) => `color-mix(in srgb, ${hex} ${pct}%, transparent)`;

export const S: Record<string, React.CSSProperties> = {
  root: {
    height: '100%',
    display: 'flex',
    flexDirection: 'column',
    fontFamily: '-apple-system, BlinkMacSystemFont, "Segoe UI", "PingFang SC", "Microsoft YaHei", sans-serif',
    fontSize: 13,
    lineHeight: 1.5,
    color: 'inherit',
    overflow: 'hidden',
  },
  header: {
    display: 'flex',
    alignItems: 'center',
    justifyContent: 'space-between',
    gap: 16,
    padding: '14px 24px',
    borderBottom: `1px solid ${SURFACE.border}`,
    flexShrink: 0,
    flexWrap: 'wrap',
  },
  brandGroup: { display: 'flex', alignItems: 'center', gap: 12 },
  brandMark: {
    width: 30, height: 30, borderRadius: 8,
    background: `linear-gradient(135deg, ${COLORS.info}, ${COLORS.violet})`,
    display: 'flex', alignItems: 'center', justifyContent: 'center',
    color: '#fff', fontWeight: 700, fontSize: 14, flexShrink: 0,
    boxShadow: '0 2px 8px color-mix(in srgb, #3b82f6 30%, transparent)',
  },
  title: { margin: 0, fontSize: 16, fontWeight: 650, letterSpacing: '-0.01em' },
  subtitle: { fontSize: 12, color: SURFACE.subtleText },
  navPills: {
    display: 'inline-flex', alignItems: 'center', gap: 4, padding: 3, borderRadius: 10,
    background: SURFACE.card, border: `1px solid ${SURFACE.border}`,
  },
  navBtn: {
    border: 'none', background: 'transparent', color: SURFACE.subtleText,
    padding: '6px 13px', borderRadius: 7, fontSize: 12.5, fontWeight: 550,
    cursor: 'pointer', transition: 'all 0.15s ease', whiteSpace: 'nowrap',
  },
  navBtnActive: {
    background: SURFACE.elevated, color: 'inherit',
    boxShadow: '0 1px 3px color-mix(in srgb, #000 12%, transparent)',
  },
  body: { flex: 1, overflowY: 'auto', padding: '20px 24px 32px' },
  card: {
    background: SURFACE.card, border: `1px solid ${SURFACE.border}`,
    borderRadius: 12, padding: '16px 18px',
  },
  cardTitle: {
    fontSize: 13.5, fontWeight: 600, margin: '0 0 12px',
    display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 8,
  },
  num: { fontVariantNumeric: 'tabular-nums' },
  grid4: { display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(195px, 1fr))', gap: 14, marginBottom: 18 },
  grid2: { display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(360px, 1fr))', gap: 16, marginTop: 18 },
  row: { display: 'flex', alignItems: 'center', gap: 10, flexWrap: 'wrap' },
  between: { display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 10, flexWrap: 'wrap' },
  btn: {
    display: 'inline-flex', alignItems: 'center', justifyContent: 'center', gap: 6,
    height: 30, padding: '0 12px', borderRadius: 8,
    border: `1px solid ${SURFACE.borderStrong}`, background: 'transparent', color: 'inherit',
    fontSize: 12.5, fontWeight: 500, cursor: 'pointer', whiteSpace: 'nowrap', transition: 'all 0.15s ease',
  },
  btnPrimary: {
    border: 'none', background: `linear-gradient(135deg, ${COLORS.info}, ${COLORS.violet})`,
    color: '#fff', fontWeight: 600,
  },
  btnDanger: {
    border: `1px solid ${tint(COLORS.danger, 40)}`, background: tint(COLORS.danger, 10), color: COLORS.danger,
  },
  input: {
    height: 32, padding: '0 10px', borderRadius: 8,
    border: `1px solid ${SURFACE.borderStrong}`, background: SURFACE.elevated, color: 'inherit',
    fontSize: 12.5, outline: 'none', boxSizing: 'border-box',
  },
  select: {
    height: 30, padding: '0 8px', borderRadius: 8,
    border: `1px solid ${SURFACE.borderStrong}`, background: SURFACE.elevated, color: 'inherit',
    fontSize: 12.5, cursor: 'pointer',
  },
};

export function fmtTokens(n?: number | null): string {
  if (typeof n !== 'number' || !Number.isFinite(n)) return '—';
  if (n >= 1e9) return `${(n / 1e9).toFixed(2)}B`;
  if (n >= 1e6) return `${(n / 1e6).toFixed(n >= 1e8 ? 1 : 2)}M`;
  if (n >= 1e3) return `${(n / 1e3).toFixed(n >= 1e5 ? 0 : 1)}K`;
  return String(Math.round(n));
}

export function fmtCost(v?: number | null): string {
  if (typeof v !== 'number' || !Number.isFinite(v)) return '—';
  if (v === 0) return '¥0';
  if (v < 0.01) return '<¥0.01';
  return `¥${v.toFixed(2)}`;
}

export function fmtPct(rem?: number | null): string {
  if (typeof rem !== 'number' || !Number.isFinite(rem)) return '—';
  return `${Math.max(0, Math.min(100, Math.round(rem * 100)))}%`;
}

export function fmtCountdown(iso?: string | null): string {
  if (!iso) return '';
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return String(iso);
  const diff = d.getTime() - Date.now();
  if (diff <= 0) return '即将重置';
  const mins = Math.floor(diff / 60_000);
  const hrs = Math.floor(mins / 60);
  const days = Math.floor(hrs / 24);
  if (days > 0) return `${days}d ${hrs % 24}h 后重置`;
  if (hrs > 0) return `${hrs}h ${mins % 60}m 后重置`;
  return `${mins}m 后重置`;
}

export function fmtShortTime(iso?: string | null): string {
  if (!iso) return '';
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return String(iso);
  const p = (n: number) => String(n).padStart(2, '0');
  return `${p(d.getMonth() + 1)}-${p(d.getDate())} ${p(d.getHours())}:${p(d.getMinutes())}`;
}

export function levelColor(level?: string): string {
  if (level === 'danger' || level === 'error') return COLORS.danger;
  if (level === 'warn' || level === 'waiting') return COLORS.warn;
  if (level === 'disabled') return COLORS.muted;
  return COLORS.ok;
}

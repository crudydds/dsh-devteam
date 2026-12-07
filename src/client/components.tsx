import React, { useState } from 'react';
import { COLORS, fmtCost, fmtCountdown, fmtPct, fmtTokens, S, SURFACE, tint } from './theme';

export function Pill({
  color = COLORS.muted,
  dot = false,
  title,
  children,
}: {
  color?: string;
  dot?: boolean;
  title?: string;
  children: React.ReactNode;
}) {
  return (
    <span
      title={title}
      style={{
        display: 'inline-flex', alignItems: 'center', gap: 5,
        padding: '2px 8px', borderRadius: 999,
        fontSize: 11.5, fontWeight: 550, lineHeight: 1.4,
        background: tint(color, 14), color,
        border: `1px solid ${tint(color, 26)}`,
        whiteSpace: 'nowrap',
      }}
    >
      {dot && <span style={{ width: 6, height: 6, borderRadius: '50%', background: color }} />}
      {children}
    </span>
  );
}

export function KpiCard({
  label, value, sub, accent = COLORS.info, badge,
}: {
  label: string;
  value: string;
  sub?: string;
  accent?: string;
  badge?: React.ReactNode;
}) {
  return (
    <div style={{ ...S.card, position: 'relative', overflow: 'hidden', padding: '15px 17px' }}>
      <div style={{ position: 'absolute', top: 0, left: 0, right: 0, height: 2.5, background: `linear-gradient(90deg, ${accent}, transparent)` }} />
      <div style={{ ...S.between, marginBottom: 6 }}>
        <span style={{ fontSize: 12, color: SURFACE.subtleText, fontWeight: 500 }}>{label}</span>
        {badge}
      </div>
      <div style={{ fontSize: 22, fontWeight: 700, letterSpacing: '-0.02em', ...S.num }}>{value}</div>
      {sub && <div style={{ fontSize: 11.5, color: SURFACE.faintText, marginTop: 4 }}>{sub}</div>}
    </div>
  );
}

export function QuotaBar({ label, remaining, resetsAt }: { label: string; remaining: number; resetsAt?: string | null }) {
  const pct = Math.max(0, Math.min(100, Math.round((remaining || 0) * 100)));
  const color = remaining >= 0.45 ? COLORS.ok : remaining >= 0.15 ? COLORS.warn : COLORS.danger;
  return (
    <div style={{ display: 'flex', flexDirection: 'column', gap: 4, minWidth: 150, flex: '1 1 150px' }}>
      <div style={{ display: 'flex', justifyContent: 'space-between', fontSize: 11.5, gap: 6 }}>
        <span style={{ color: SURFACE.subtleText, fontWeight: 500 }}>{label}</span>
        <span style={{ fontWeight: 650, color, ...S.num }}>{fmtPct(remaining)}</span>
      </div>
      <div style={{ height: 6, borderRadius: 999, background: 'color-mix(in srgb, currentColor 10%, transparent)', overflow: 'hidden' }}>
        <div style={{
          width: `${pct}%`, height: '100%', borderRadius: 999,
          background: `linear-gradient(90deg, ${tint(color, 75)}, ${color})`,
          transition: 'width 0.35s ease',
        }} />
      </div>
      {resetsAt && <div style={{ fontSize: 10.5, color: SURFACE.faintText }}>{fmtCountdown(resetsAt)}</div>}
    </div>
  );
}

export interface ChartBucket {
  label: string;
  value: number;
  isFuture?: boolean;
  uncachedInput?: number;
  cacheRead?: number;
  output?: number;
  sessions?: number;
}

export function DualCurveChart({
  past = [],
  future = [],
  metric = 'weighted',
  forecastMeta = {},
}: {
  past: ChartBucket[];
  future: ChartBucket[];
  metric: string;
  forecastMeta?: { confidence?: string; sampleCount?: number };
}) {
  const [hoverIdx, setHoverIdx] = useState<number | null>(null);
  const all = [...past, ...future];
  if (!all.length) {
    return <div style={{ padding: 36, textAlign: 'center', color: SURFACE.faintText }}>暂无历史用量数据</div>;
  }

  const W = 820, H = 220, padL = 56, padR = 18, padT = 18, padB = 30;
  const plotW = W - padL - padR;
  const plotH = H - padT - padB;
  const maxVal = Math.max(1e-6, ...all.map((d) => Number(d.value) || 0)) * 1.15;
  const xOf = (i: number) => padL + (all.length <= 1 ? 0 : (i / (all.length - 1)) * plotW);
  const yOf = (v: number) => padT + plotH - (Math.max(0, Number(v) || 0) / maxVal) * plotH;
  const fmtAxis = (v: number) => (metric === 'cost' ? fmtCost(v) : fmtTokens(v));

  const pastPts = past.map((d, i) => `${xOf(i).toFixed(1)},${yOf(d.value).toFixed(1)}`);
  const pastPath = pastPts.length ? `M ${pastPts.join(' L ')}` : '';
  const areaPath = pastPts.length
    ? `${pastPath} L ${xOf(past.length - 1).toFixed(1)},${(padT + plotH).toFixed(1)} L ${xOf(0).toFixed(1)},${(padT + plotH).toFixed(1)} Z`
    : '';

  const forecastPts: string[] = [];
  if (past.length && future.length) {
    forecastPts.push(`${xOf(past.length - 1).toFixed(1)},${yOf(past[past.length - 1].value).toFixed(1)}`);
  }
  future.forEach((d, idx) => forecastPts.push(`${xOf(past.length + idx).toFixed(1)},${yOf(d.value).toFixed(1)}`));
  const futurePath = forecastPts.length > 1 ? `M ${forecastPts.join(' L ')}` : '';

  const nowX = past.length ? xOf(past.length - 1) : padL;
  const yTicks = [0, 0.25, 0.5, 0.75, 1];
  const xTickStep = Math.max(1, Math.floor(all.length / 6));
  const hovered = hoverIdx !== null ? all[hoverIdx] : null;

  return (
    <div style={{ position: 'relative' }}>
      <div style={{ ...S.between, marginBottom: 8, fontSize: 12 }}>
        <div style={S.row}>
          <span style={{ display: 'inline-flex', alignItems: 'center', gap: 6 }}>
            <span style={{ width: 14, height: 2.5, background: COLORS.info, borderRadius: 2 }} />
            实际消耗
          </span>
          <span style={{ display: 'inline-flex', alignItems: 'center', gap: 6, color: SURFACE.subtleText }}>
            <span style={{ width: 14, height: 0, borderTop: `2px dashed ${COLORS.violet}` }} />
            趋势预测{forecastMeta.confidence === 'low' ? `（样本 ${forecastMeta.sampleCount} 条·估算）` : ''}
          </span>
        </div>
        {hovered ? (
          <div style={{ fontSize: 12, color: SURFACE.subtleText, ...S.num }}>
            {hovered.label} ·{' '}
            <strong style={{ color: hovered.isFuture ? COLORS.violet : COLORS.info }}>
              {hovered.isFuture ? `预测 ${fmtAxis(hovered.value)}` : fmtAxis(hovered.value)}
            </strong>
            {!hovered.isFuture && ` (输入 ${fmtTokens(hovered.uncachedInput)} / 缓存 ${fmtTokens(hovered.cacheRead)} / 输出 ${fmtTokens(hovered.output)} · ${hovered.sessions} 会话)`}
          </div>
        ) : (
          <span style={{ fontSize: 11.5, color: SURFACE.faintText }}>悬停曲线查看分桶明细</span>
        )}
      </div>

      <svg
        viewBox={`0 0 ${W} ${H}`}
        style={{ width: '100%', height: 220, display: 'block', overflow: 'visible' }}
        onMouseLeave={() => setHoverIdx(null)}
      >
        <defs>
          <linearGradient id="devteam-area-grad" x1="0" y1="0" x2="0" y2="1">
            <stop offset="0%" stopColor={COLORS.info} stopOpacity="0.26" />
            <stop offset="100%" stopColor={COLORS.info} stopOpacity="0.01" />
          </linearGradient>
        </defs>
        {yTicks.map((t, i) => {
          const y = padT + plotH * (1 - t);
          return (
            <g key={i}>
              <line x1={padL} y1={y} x2={W - padR} y2={y} stroke="currentColor" strokeOpacity={0.08} strokeWidth={1} />
              <text x={padL - 8} y={y + 3.5} textAnchor="end" fill="currentColor" fillOpacity={0.5} fontSize={10.5}>
                {fmtAxis(maxVal * t)}
              </text>
            </g>
          );
        })}
        <line x1={nowX} y1={padT} x2={nowX} y2={padT + plotH} stroke={COLORS.violet} strokeOpacity={0.45} strokeWidth={1} strokeDasharray="3 3" />
        <text x={nowX} y={padT - 5} textAnchor="middle" fill={COLORS.violet} fontSize={10} fontWeight={600}>现在</text>
        {areaPath && <path d={areaPath} fill="url(#devteam-area-grad)" />}
        {pastPath && <path d={pastPath} fill="none" stroke={COLORS.info} strokeWidth={2.2} strokeLinejoin="round" strokeLinecap="round" />}
        {futurePath && <path d={futurePath} fill="none" stroke={COLORS.violet} strokeWidth={2} strokeDasharray="5 4" strokeLinejoin="round" />}
        {hovered && hoverIdx !== null && (
          <g>
            <line x1={xOf(hoverIdx)} y1={padT} x2={xOf(hoverIdx)} y2={padT + plotH} stroke="currentColor" strokeOpacity={0.25} strokeWidth={1} />
            <circle cx={xOf(hoverIdx)} cy={yOf(hovered.value)} r={4.5} fill={hovered.isFuture ? COLORS.violet : COLORS.info} stroke="#fff" strokeWidth={1.5} />
          </g>
        )}
        {all.map((d, i) => (i % xTickStep === 0 || i === all.length - 1) ? (
          <text key={`xl-${i}`} x={xOf(i)} y={H - 6} textAnchor="middle" fill="currentColor" fillOpacity={d.isFuture ? 0.45 : 0.6} fontSize={10.5}>
            {d.label}
          </text>
        ) : null)}
        {all.map((_, i) => {
          const colW = plotW / Math.max(1, all.length - 1);
          return (
            <rect
              key={`hit-${i}`}
              x={xOf(i) - colW / 2}
              y={padT}
              width={Math.max(8, colW)}
              height={plotH}
              fill="transparent"
              style={{ cursor: 'crosshair' }}
              onMouseEnter={() => setHoverIdx(i)}
            />
          );
        })}
      </svg>
    </div>
  );
}

export function Drawer({ open, title, onClose, children }: { open: boolean; title: string; onClose: () => void; children: React.ReactNode }) {
  if (!open) return null;
  return (
    <div
      onClick={onClose}
      style={{
        position: 'fixed', inset: 0, zIndex: 1000, background: 'rgba(0,0,0,0.42)',
        display: 'flex', justifyContent: 'flex-end', backdropFilter: 'blur(2px)',
      }}
    >
      <div
        onClick={(e) => e.stopPropagation()}
        style={{
          width: 'min(480px, 92vw)', height: '100%', background: SURFACE.elevated,
          borderLeft: `1px solid ${SURFACE.borderStrong}`, display: 'flex', flexDirection: 'column',
          boxShadow: '-8px 0 32px rgba(0,0,0,0.28)',
        }}
      >
        <div style={{ ...S.between, padding: '16px 20px', borderBottom: `1px solid ${SURFACE.border}` }}>
          <strong style={{ fontSize: 15 }}>{title}</strong>
          <button type="button" onClick={onClose} style={{ ...S.btn, width: 28, height: 28, padding: 0 }}>✕</button>
        </div>
        <div style={{ flex: 1, overflowY: 'auto', padding: '18px 20px' }}>{children}</div>
      </div>
    </div>
  );
}

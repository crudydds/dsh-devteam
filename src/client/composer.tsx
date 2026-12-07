import React, { useState } from 'react';
import { COLORS, fmtTokens, tint } from './theme';
import type { BudgetView } from '../types/model';

export interface TeamBarProps {
  useProjection: <T = any>(key: string) => T | undefined;
  toggle: (next: boolean) => Promise<boolean>;
  handoff?: () => Promise<boolean>;
  locked?: boolean;
}

export function TeamBar({ useProjection, toggle, handoff, locked }: TeamBarProps) {
  const mode = useProjection<{ on: boolean }>('team-mode');
  const budget = useProjection<BudgetView>('team-budget');
  const [busy, setBusy] = useState(false);
  const [handoffState, setHandoffState] = useState<'idle' | 'saving' | 'done'>('idle');

  if (mode === undefined && budget === undefined) return null;
  const on = Boolean(mode?.on);

  const flip = () => {
    if (busy || locked) return;
    setBusy(true);
    void toggle(!on).catch(() => {}).finally(() => setBusy(false));
  };

  const triggerHandoff = () => {
    if (!handoff || handoffState === 'saving' || locked) return;
    setHandoffState('saving');
    void handoff()
      .then(() => {
        setHandoffState('done');
        setTimeout(() => setHandoffState('idle'), 2500);
      })
      .catch(() => setHandoffState('idle'));
  };

  const promptTokens = budget?.promptTokens || 0;
  const level = budget?.level || 'ok';
  const bColor = level === 'danger' ? COLORS.danger : level === 'warn' ? COLORS.warn : COLORS.ok;
  const bTitle = budget
    ? `上下文：${fmtTokens(promptTokens)}（峰值 ${fmtTokens(budget.peakPromptTokens || promptTokens)}）· ${budget.steps || 0} 步 · 缓存命中 ${budget.cacheHitPct || 0}%${budget.hint ? `\n${budget.hint}` : ''}`
    : '';

  return (
    <div style={{ display: 'inline-flex', alignItems: 'center', gap: 6, whiteSpace: 'nowrap' }}>
      {mode !== undefined && (
        <button
          type="button"
          role="switch"
          aria-checked={on}
          disabled={busy || locked}
          title={on ? 'Team 模式已开启（点击关闭）' : 'Team 模式已关闭（点击开启）'}
          onClick={flip}
          style={{
            border: 'none',
            background: on ? tint(COLORS.info, 14) : 'transparent',
            color: on ? COLORS.info : 'inherit',
            borderRadius: 999,
            padding: '3px 9px 3px 6px',
            margin: 0,
            font: 'inherit',
            fontSize: '0.84em',
            lineHeight: 1.2,
            cursor: busy || locked ? 'default' : 'pointer',
            opacity: busy || locked ? 0.6 : 1,
            display: 'inline-flex',
            alignItems: 'center',
            gap: 6,
            transition: 'all 0.15s ease',
          }}
        >
          <span
            aria-hidden
            style={{
              position: 'relative', width: 26, height: 14, borderRadius: 999,
              border: `1px solid ${on ? COLORS.info : 'currentColor'}`,
              background: on ? tint(COLORS.info, 32) : 'transparent',
              flex: 'none', transition: 'all 0.15s ease',
            }}
          >
            <span
              style={{
                position: 'absolute', top: 1.5, left: on ? 12.5 : 1.5,
                width: 10, height: 10, borderRadius: '50%',
                background: on ? COLORS.info : 'currentColor',
                transition: 'left 0.15s ease',
              }}
            />
          </span>
          <span style={{ fontWeight: on ? 600 : 500 }}>{on ? '团队 开' : '团队 关'}</span>
        </button>
      )}

      {budget && promptTokens > 0 && (
        <span
          title={bTitle}
          style={{
            display: 'inline-flex', alignItems: 'center', gap: 4,
            padding: '2px 7px', borderRadius: 999,
            fontSize: '0.78em', fontWeight: 600, fontVariantNumeric: 'tabular-nums',
            color: bColor, background: tint(bColor, 13), border: `1px solid ${tint(bColor, 28)}`,
          }}
        >
          <span style={{ width: 5, height: 5, borderRadius: '50%', background: bColor }} />
          {fmtTokens(promptTokens)}
          {level === 'danger' ? ' · 建议压缩' : level === 'warn' ? ' · 偏高' : ''}
        </span>
      )}

      {handoff && on && (level === 'warn' || level === 'danger' || promptTokens >= 80_000) && (
        <button
          type="button"
          onClick={triggerHandoff}
          disabled={handoffState === 'saving' || locked}
          title="一键生成 30 行 docs/STATUS.md 交接快照，然后开新会话可无缝继续"
          style={{
            border: `1px solid ${tint(COLORS.violet, 35)}`,
            background: tint(COLORS.violet, 12),
            color: COLORS.violet,
            borderRadius: 999,
            padding: '2px 8px',
            font: 'inherit',
            fontSize: '0.78em',
            fontWeight: 600,
            cursor: 'pointer',
          }}
        >
          {handoffState === 'saving' ? '生成中…' : handoffState === 'done' ? '✓ 已写快照' : '⚡ 交接快照'}
        </button>
      )}
    </div>
  );
}

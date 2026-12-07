import React, { useCallback, useEffect, useState } from 'react';
import { apiGet, apiPost } from '../api';
import { Pill } from '../components';
import { COLORS, fmtTokens, S, SURFACE, tint } from '../theme';

function NumField({ label, value, onChange }: { label: string; value: number; onChange: (n: number) => void }) {
  return (
    <label style={{ display: 'inline-flex', alignItems: 'center', gap: 5 }}>
      <span>{label}</span>
      <input
        type="number"
        min={5}
        value={value}
        onChange={(e) => {
          const n = Number(e.target.value);
          if (Number.isFinite(n) && n > 0) onChange(n);
        }}
        style={{ ...S.input, width: 64, height: 25, padding: '0 6px', fontSize: 12, textAlign: 'right', ...S.num }}
      />
    </label>
  );
}

export function RolesTab({ register }: { register?: (key: string, fn: () => Promise<void>) => void }) {
  const [data, setData] = useState<any>(null);
  const [drafts, setDrafts] = useState<Record<string, any>>({});
  const [saving, setSaving] = useState<string | null>(null);
  const [syncing, setSyncing] = useState(false);
  const [msg, setMsg] = useState<{ type: 'ok' | 'error'; text: string } | null>(null);
  const [dragInfo, setDragInfo] = useState<{ role: string; idx: number } | null>(null);

  const load = useCallback(async (preserveDirty = false) => {
    try {
      const res = await apiGet('/roles');
      setData(res);
      setDrafts((prev) => {
        const next: Record<string, any> = {};
        for (const r of res.roles || []) {
          if (preserveDirty && prev[r.name]?.dirty) {
            next[r.name] = prev[r.name];
          } else {
            next[r.name] = { chain: [...r.chain], effort: r.effort || '', guardrails: { ...r.guardrails }, dirty: false };
          }
        }
        return next;
      });
    } catch (e: any) {
      setMsg({ type: 'error', text: e.message });
    }
  }, []);

  useEffect(() => { void load(false); }, [load]);
  useEffect(() => { register?.('roles', () => load(true)); }, [register, load]);

  const patchRole = (roleName: string, updater: (cur: any) => any) => {
    setDrafts((prev) => ({ ...prev, [roleName]: { ...updater(prev[roleName]), dirty: true } }));
  };

  const moveChannel = (roleName: string, from: number, to: number) => {
    patchRole(roleName, (d) => {
      const next = [...d.chain];
      if (to < 0 || to >= next.length) return d;
      const [item] = next.splice(from, 1);
      next.splice(to, 0, item);
      return { ...d, chain: next };
    });
  };

  const saveRole = async (roleName: string) => {
    const d = drafts[roleName];
    if (!d) return;
    setSaving(roleName);
    setMsg(null);
    try {
      await apiPost('/roles/save', { role: roleName, chain: d.chain, effort: d.effort || null, guardrails: d.guardrails });
      // Clear dirty flag ONLY for the saved role so other unsaved roles' drafts are preserved!
      setDrafts((prev) => (prev[roleName] ? { ...prev, [roleName]: { ...prev[roleName], dirty: false } } : prev));
      setMsg({ type: 'ok', text: `已保存角色「${roleName}」配置并即时生效。` });
      await load(true);
    } catch (e: any) {
      setMsg({ type: 'error', text: e.message });
    } finally {
      setSaving(null);
    }
  };

  const dirtyRoleNames = Object.entries(drafts).filter(([, d]) => d?.dirty).map(([k]) => k);

  const saveAllDirty = async () => {
    if (!dirtyRoleNames.length) return;
    setSaving('__all__');
    setMsg(null);
    try {
      for (const roleName of dirtyRoleNames) {
        const d = drafts[roleName];
        if (!d) continue;
        await apiPost('/roles/save', { role: roleName, chain: d.chain, effort: d.effort || null, guardrails: d.guardrails });
      }
      setMsg({ type: 'ok', text: `已批量保存 ${dirtyRoleNames.length} 个角色配置并即时生效。` });
      await load(false);
    } catch (e: any) {
      setMsg({ type: 'error', text: `批量保存失败：${e.message}` });
      await load(true);
    } finally {
      setSaving(null);
    }
  };

  const addModelFromPoolToRole = async (roleName: string, encoded: string) => {
    const [pool, provider, vendor, ...rest] = encoded.split('|');
    const model = rest.join('|');
    if (!pool || !provider || !model) return;
    setMsg(null);
    try {
      const res = await apiPost('/channels/add', { pool, provider, model, vendor });
      const chName = res?.channel;
      if (!chName) throw new Error('未能创建通道');
      patchRole(roleName, (cur) => ({
        ...cur,
        chain: cur.chain.includes(chName) ? cur.chain : [...cur.chain, chName],
      }));
      await load(true);
      setMsg({ type: 'ok', text: `已自动创建通道「${chName}」并加入角色「${roleName}」（记得点击保存）。` });
    } catch (e: any) {
      setMsg({ type: 'error', text: `添加模型失败：${e.message}` });
    }
  };

  const toggleRoleEnabled = async (roleName: string, nextEnabled: boolean) => {
    setSaving(`toggle:${roleName}`);
    setMsg(null);
    try {
      await apiPost('/roles/save', { role: roleName, enabled: nextEnabled });
      setMsg({
        type: 'ok',
        text: nextEnabled
          ? `已启用角色「${roleName}」（即时生效，点击「⚡ 同步委派路由」可写入 DSH 工具列表）。`
          : `已停用角色「${roleName}」（即时生效，不再允许委派给此角色）。`,
      });
      await load(true);
    } catch (e: any) {
      setMsg({ type: 'error', text: e.message });
    } finally {
      setSaving(null);
    }
  };

  const syncRoutes = async () => {
    setSyncing(true);
    setMsg(null);
    try {
      const res = await apiPost('/setup/sync', {});
      setMsg({ type: 'ok', text: `已将 ${res.count} 个子代理委派路由写入 ${res.profile} profile（重启 DSH 生效）。` });
    } catch (e: any) {
      setMsg({ type: 'error', text: `同步路由失败：${e.message}` });
    } finally {
      setSyncing(false);
    }
  };

  if (!data) return <div style={{ padding: 36, textAlign: 'center', color: SURFACE.subtleText }}>加载角色配置中…</div>;
  const chMap = new Map<string, any>((data.channels || []).map((c: any) => [c.name, c]));
  const fitnessList: any[] = data.modelFitness || [];
  // Collect ALL unconfigured models across every DSH pool so users can pick any model directly in RolesTab!
  const unconfiguredPoolModels = (data.poolModels || [])
    .map((pm: any) => ({
      pool: pm.pool,
      label: pm.label || pm.pool,
      models: (pm.models || []).filter((m: any) => !m.configured),
    }))
    .filter((pm: any) => pm.models.length > 0);

  return (
    <div style={{ display: 'flex', flexDirection: 'column', gap: 16 }}>
      {fitnessList.length > 0 && (
        <div style={S.card}>
          <div style={S.cardTitle}>
            <span>🧪 模型-角色实测适配体检（按角色独立基线 5 维评分）</span>
            <span style={{ fontSize: 11.5, color: SURFACE.faintText, fontWeight: 400 }}>
              收敛效率(30) · 并行度(20) · 上下文缓存(20) · 产出比(15) · 稳定性(15) · 少于 3 次标样本不足
            </span>
          </div>
          <div style={{ overflowX: 'auto' }}>
            <table style={{ width: '100%', borderCollapse: 'collapse', fontSize: 12 }}>
              <thead>
                <tr style={{ textAlign: 'left', color: SURFACE.faintText, borderBottom: `1px solid ${SURFACE.border}` }}>
                  {['模型', '角色', '综合分', '样本', 'P50 步数 / 基线', '并行度', 'P50 上下文 / 缓存', '稳定率', '诊断结论'].map((t) => (
                    <th key={t} style={{ padding: '6px 8px', fontWeight: 550, whiteSpace: 'nowrap' }}>{t}</th>
                  ))}
                </tr>
              </thead>
              <tbody>
                {fitnessList.slice(0, 14).map((f: any) => {
                  const vColor = f.verdict === 'recommended'
                    ? COLORS.ok
                    : f.verdict === 'caution'
                      ? COLORS.danger
                      : f.verdict === 'insufficient'
                        ? COLORS.muted
                        : COLORS.info;
                  const vLabel = f.verdict === 'recommended'
                    ? '主力推荐'
                    : f.verdict === 'caution'
                      ? '不建议主力'
                      : f.verdict === 'insufficient'
                        ? '样本不足'
                        : '常规可用';
                  const stepUnit = f.stepUnit === 'steps/turn' ? '步/轮' : '步';
                  const b = f.breakdown || {};
                  const breakdownTip = `收敛 ${b.convergence ?? '-'}/30 · 并行 ${b.parallelism ?? '-'}/20 · 上下文 ${b.context ?? '-'}/20 · 产出 ${b.outputEff ?? '-'}/15 · 稳定 ${b.stability ?? '-'}/15`;
                  return (
                    <tr key={`${f.provider}|${f.model}|${f.role}`} style={{ borderBottom: `1px solid ${SURFACE.border}` }}>
                      <td style={{ padding: '7px 8px', fontWeight: 600, fontFamily: 'monospace', fontSize: 11.5 }}>{f.model}</td>
                      <td style={{ padding: '7px 8px' }}><Pill color={COLORS.info}>{f.role}</Pill></td>
                      <td style={{ padding: '7px 8px', fontWeight: 700, color: vColor, ...S.num }} title={breakdownTip}>
                        {f.score ?? '—'}
                      </td>
                      <td style={{ padding: '7px 8px', ...S.num }}>{f.sessions ?? 0}</td>
                      <td style={{ padding: '7px 8px', whiteSpace: 'nowrap', ...S.num, color: (f.p50Steps ?? 0) > (f.baselineSteps ?? 40) * 1.4 ? COLORS.danger : 'inherit' }}>
                        {f.p50Steps ?? f.avgSteps ?? '—'}{stepUnit} <span style={{ color: SURFACE.faintText }}>/ {f.baselineSteps ?? '—'}</span>
                      </td>
                      <td style={{ padding: '7px 8px', ...S.num, color: typeof f.avgToolsPerStep === 'number' && f.avgToolsPerStep < 1.25 ? COLORS.warn : 'inherit' }}>
                        {typeof f.avgToolsPerStep === 'number' ? `${f.avgToolsPerStep}x` : '—'}
                      </td>
                      <td style={{ padding: '7px 8px', whiteSpace: 'nowrap', ...S.num }}>
                        {fmtTokens(f.p50Prompt ?? f.avgPrompt ?? 0)} <span style={{ color: SURFACE.faintText }}>· {f.cacheHitPct ?? '—'}%</span>
                      </td>
                      <td style={{ padding: '7px 8px', ...S.num, color: typeof f.stableRatePct === 'number' && f.stableRatePct < 75 ? COLORS.danger : 'inherit' }}>
                        {typeof f.stableRatePct === 'number' ? `${f.stableRatePct}%` : '—'}
                      </td>
                      <td style={{ padding: '7px 8px' }}>
                        <div style={{ display: 'flex', alignItems: 'center', gap: 6, flexWrap: 'wrap' }}>
                          <Pill color={vColor} title={breakdownTip}>{vLabel}</Pill>
                          <span style={{ fontSize: 11.5, color: SURFACE.subtleText }}>{f.note}</span>
                        </div>
                      </td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>
        </div>
      )}

      <div>
      <div style={{ ...S.between, marginBottom: 14 }}>
        <div>
          <strong style={{ fontSize: 14 }}>
            角色备选链与 Token 熔断护栏（已启用 {(data.roles || []).filter((r: any) => r.enabled !== false).length} / {(data.roles || []).length}）
          </strong>
          <div style={{ fontSize: 12, color: SURFACE.subtleText }}>
            可按需启用或停用子代理角色（停用后即时拦截调用，同步路由后从 DSH 工具列表移除）；拖动或点箭头调整模型优先级。
          </div>
        </div>
        <div style={S.row}>
          {msg && <Pill color={msg.type === 'ok' ? COLORS.ok : COLORS.danger}>{msg.text}</Pill>}
          {dirtyRoleNames.length > 0 && (
            <button
              type="button"
              disabled={saving !== null}
              onClick={() => void saveAllDirty()}
              style={{ ...S.btn, borderColor: tint(COLORS.ok, 50), color: COLORS.ok, height: 30, fontWeight: 600 }}
            >
              {saving === '__all__' ? '批量保存中…' : `💾 全部保存 (${dirtyRoleNames.length})`}
            </button>
          )}
          <button
            type="button"
            disabled={syncing}
            onClick={() => void syncRoutes()}
            title="根据当前最新额度和角色备选链，一键生成/更新 DSH 桌面端委派路由块"
            style={{ ...S.btn, ...S.btnPrimary, height: 30 }}
          >
            {syncing ? '同步中…' : '⚡ 同步委派路由到 DSH'}
          </button>
        </div>
      </div>

      <div style={{ display: 'flex', flexDirection: 'column', gap: 12 }}>
        {(data.roles || []).map((r: any) => {
          const d = drafts[r.name] || { chain: r.chain, effort: r.effort || '', guardrails: r.guardrails, dirty: false };
          const isLead = r.name === 'lead';
          const isEnabled = r.enabled !== false;
          const availableToAdd = (data.channels || []).filter((c: any) => !d.chain.includes(c.name));
          const headCh = chMap.get(d.chain[0]);

          return (
            <div key={r.name} style={{
              ...S.card,
              opacity: isEnabled ? 1 : 0.62,
              borderColor: !isEnabled ? SURFACE.border : d.dirty ? tint(COLORS.info, 45) : SURFACE.border,
            }}>
              <div style={{ ...S.between, marginBottom: isEnabled ? 12 : 0 }}>
                <div style={S.row}>
                  <strong style={{ fontSize: 14 }}>{r.label}</strong>
                  <Pill color={isLead ? COLORS.violet : isEnabled ? COLORS.info : COLORS.muted}>{r.name}</Pill>
                  {!isEnabled && <Pill color={COLORS.warn}>已停用</Pill>}
                  {r.tool && <span style={{ fontSize: 11.5, color: SURFACE.faintText, fontFamily: 'monospace' }}>{r.tool}</span>}
                  {r.readonly && <Pill color={COLORS.muted}>只读</Pill>}
                </div>
                <div style={S.row}>
                  {!isLead && (
                    <button
                      type="button"
                      disabled={saving === `toggle:${r.name}`}
                      onClick={() => void toggleRoleEnabled(r.name, !isEnabled)}
                      style={isEnabled
                        ? { ...S.btn, height: 28, fontSize: 12, borderColor: tint(COLORS.ok, 45), color: COLORS.ok }
                        : { ...S.btn, height: 28, fontSize: 12, borderColor: tint(COLORS.warn, 45), color: COLORS.warn }}
                      title={isEnabled ? '点击停用此角色' : '点击重新启用此角色'}
                    >
                      {saving === `toggle:${r.name}` ? '切换中…' : isEnabled ? '● 已启用' : '○ 已停用'}
                    </button>
                  )}
                  {isEnabled && headCh?.efforts?.length > 0 && (
                    <select
                      value={d.effort}
                      onChange={(e) => patchRole(r.name, (cur) => ({ ...cur, effort: e.target.value }))}
                      style={{ ...S.select, height: 28, fontSize: 12 }}
                    >
                      <option value="">强度：默认</option>
                      {headCh.efforts.map((ef: string) => <option key={ef} value={ef}>强度：{ef}</option>)}
                    </select>
                  )}
                  {isEnabled && (
                    <button
                      type="button"
                      disabled={!d.dirty || saving === r.name}
                      onClick={() => void saveRole(r.name)}
                      style={d.dirty ? { ...S.btn, ...S.btnPrimary, height: 28 } : { ...S.btn, height: 28, opacity: 0.5 }}
                    >
                      {saving === r.name ? '保存中…' : '保存'}
                    </button>
                  )}
                </div>
              </div>

              {isEnabled && (
              <>

              <div style={{ display: 'flex', alignItems: 'center', gap: 8, flexWrap: 'wrap', marginBottom: 12 }}>
                {d.chain.map((chName: string, idx: number) => {
                  const info = chMap.get(chName);
                  const isFirst = idx === 0;
                  const isMetered = info?.metered;
                  const cColor = isMetered ? COLORS.cyan : isFirst ? COLORS.info : COLORS.muted;
                  return (
                    <div
                      key={chName}
                      draggable
                      onDragStart={() => setDragInfo({ role: r.name, idx })}
                      onDragOver={(e) => e.preventDefault()}
                      onDrop={() => {
                        if (dragInfo && dragInfo.role === r.name && dragInfo.idx !== idx) moveChannel(r.name, dragInfo.idx, idx);
                        setDragInfo(null);
                      }}
                      style={{
                        display: 'inline-flex', alignItems: 'center', gap: 6,
                        padding: '4px 9px', borderRadius: 8, cursor: 'grab',
                        background: tint(cColor, 11), border: `1px solid ${tint(cColor, 28)}`, fontSize: 12,
                      }}
                    >
                      <span style={{ fontSize: 10.5, fontWeight: 700, color: cColor }}>
                        {isMetered ? '兜底' : isFirst ? '首选' : `#${idx + 1}`}
                      </span>
                      <span style={{ fontWeight: 600 }}>{chName}</span>
                      {idx > 0 && (
                        <button type="button" onClick={() => moveChannel(r.name, idx, idx - 1)} style={{ border: 'none', background: 'transparent', color: 'inherit', cursor: 'pointer', padding: '0 2px', opacity: 0.7 }}>←</button>
                      )}
                      {idx < d.chain.length - 1 && (
                        <button type="button" onClick={() => moveChannel(r.name, idx, idx + 1)} style={{ border: 'none', background: 'transparent', color: 'inherit', cursor: 'pointer', padding: '0 2px', opacity: 0.7 }}>→</button>
                      )}
                      {d.chain.length > 1 && (
                        <button type="button" onClick={() => patchRole(r.name, (cur) => ({ ...cur, chain: cur.chain.filter((x: string) => x !== chName) }))} style={{ border: 'none', background: 'transparent', color: COLORS.danger, cursor: 'pointer', padding: '0 2px' }}>×</button>
                      )}
                    </div>
                  );
                })}
                {(availableToAdd.length > 0 || unconfiguredPoolModels.length > 0) && (
                  <select
                    value=""
                    onChange={(e) => {
                      const val = e.target.value;
                      if (!val) return;
                      if (val.startsWith('__new__:')) {
                        void addModelFromPoolToRole(r.name, val.slice(8));
                      } else {
                        patchRole(r.name, (cur) => ({ ...cur, chain: [...cur.chain, val] }));
                      }
                    }}
                    style={{ ...S.select, height: 28, fontSize: 12, maxWidth: 240 }}
                  >
                    <option value="">+ 添加模型 / 通道…</option>
                    {availableToAdd.length > 0 && (
                      <optgroup label="已配置通道">
                        {availableToAdd.map((c: any) => (
                          <option key={c.name} value={c.name}>{c.name} ({c.model} · {c.pool})</option>
                        ))}
                      </optgroup>
                    )}
                    {unconfiguredPoolModels.map((pm: any) => (
                      <optgroup key={pm.pool} label={`未接入模型 · ${pm.label}`}>
                        {pm.models.map((m: any) => (
                          <option
                            key={`${pm.pool}|${m.provider}|${m.id}`}
                            value={`__new__:${pm.pool}|${m.provider}|${m.vendor || 'custom'}|${m.id}`}
                          >
                            + {m.id}
                          </option>
                        ))}
                      </optgroup>
                    ))}
                  </select>
                )}
              </div>

              <div style={{ display: 'flex', alignItems: 'center', gap: 14, flexWrap: 'wrap', paddingTop: 10, borderTop: `1px dashed ${SURFACE.border}`, fontSize: 11.5, color: SURFACE.subtleText }}>
                <span style={{ fontWeight: 600 }}>Token 护栏：</span>
                {!isLead && (
                  <NumField
                    label="软步数"
                    value={d.guardrails.softSteps || 40}
                    onChange={(v) => patchRole(r.name, (cur) => ({ ...cur, guardrails: { ...cur.guardrails, softSteps: v } }))}
                  />
                )}
                {!isLead && (
                  <NumField
                    label="硬熔断步数"
                    value={d.guardrails.hardSteps || 80}
                    onChange={(v) => patchRole(r.name, (cur) => ({ ...cur, guardrails: { ...cur.guardrails, hardSteps: v } }))}
                  />
                )}
                <NumField
                  label="软上下文(K)"
                  value={Math.round((d.guardrails.softContextTokens || 120000) / 1000)}
                  onChange={(v) => patchRole(r.name, (cur) => ({ ...cur, guardrails: { ...cur.guardrails, softContextTokens: v * 1000 } }))}
                />
                <NumField
                  label="硬上下文(K)"
                  value={Math.round((d.guardrails.hardContextTokens || 180000) / 1000)}
                  onChange={(v) => patchRole(r.name, (cur) => ({ ...cur, guardrails: { ...cur.guardrails, hardContextTokens: v * 1000 } }))}
                />
              </div>
              </>
              )}
            </div>
          );
        })}
      </div>
      </div>
    </div>
  );
}

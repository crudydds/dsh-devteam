// Tab 2: Overview, Solo-Dev Spend/Workflow Control, Cash Redline, Subscription ROI Audit & Dual-Curve Chart.
import React, { useCallback, useEffect, useState } from 'react';
import { apiGet, apiPost } from '../api';
import { DualCurveChart, KpiCard, Pill } from '../components';
import { COLORS, fmtCost, fmtPct, fmtTokens, levelColor, S, SURFACE, tint } from '../theme';

export function OverviewTab({ register }: { register?: (key: string, fn: () => Promise<void>) => void }) {
  const [range, setRange] = useState('7d');
  const [metric, setMetric] = useState('weighted');
  const [dimension, setDimension] = useState('all');
  const [target, setTarget] = useState('');
  const [project, setProject] = useState('');
  const [data, setData] = useState<any>(null);
  const [error, setError] = useState<string | null>(null);
  const [loading, setLoading] = useState(true);
  const [savingPolicy, setSavingPolicy] = useState(false);

  const load = useCallback(async () => {
    setLoading(true);
    setError(null);
    try {
      const q = new URLSearchParams({ range, metric, dimension });
      if (target) q.set('target', target);
      if (project) q.set('project', project);
      setData(await apiGet(`/overview?${q.toString()}`));
    } catch (e: any) {
      setError(e.message);
    } finally {
      setLoading(false);
    }
  }, [range, metric, dimension, target, project]);

  useEffect(() => { void load(); }, [load]);
  useEffect(() => { register?.('overview', load); }, [register, load]);

  const updatePolicy = async (patch: Record<string, unknown>) => {
    setSavingPolicy(true);
    try {
      await apiPost('/policy/save', patch);
      await load();
    } catch (e: any) {
      setError(e.message);
    } finally {
      setSavingPolicy(false);
    }
  };

  if (error) return <div style={{ ...S.card, borderColor: tint(COLORS.danger, 40), color: COLORS.danger }}>{error}</div>;
  if (!data && loading) return <div style={{ padding: 40, textAlign: 'center', color: SURFACE.subtleText }}>正在分析全量会话用量…</div>;
  if (!data) return null;

  const kpi = data.kpi || {};
  const pol = data.policy || {};
  const cash = data.cashSpend || { todayMeteredCost: 0, monthMeteredCost: 0 };
  const limits = pol.cashBudget || { dailyLimit: 15, monthlyLimit: 150 };
  const activePools = (data.poolSummary || []).filter((p: any) => p.status === 'ok').length;
  const totalPools = (data.poolSummary || []).length;
  const healthColor = levelColor(kpi.contextHealth);
  const dimOptions: string[] = dimension === 'pool' ? (data.dimensions?.pools || [])
    : dimension === 'project' ? (data.dimensions?.projects || [])
    : dimension === 'role' ? (data.dimensions?.roles || []) : [];

  const breakdownList: any[] = dimension === 'pool' ? (data.breakdowns?.byPool || [])
    : dimension === 'role' ? (data.breakdowns?.byRole || [])
    : (data.breakdowns?.byProject || []);
  const maxBreak = Math.max(1, ...breakdownList.map((x) => x.totalTokens));
  const roiList: any[] = data.subscriptionRoi || [];

  return (
    <div style={{ display: 'flex', flexDirection: 'column', gap: 18 }}>
      {/* Solo-Dev Strategy Bar: Spend Mode + Workflow Mode + Cash Redline */}
      <div style={{ ...S.card, padding: '12px 16px', ...S.between }}>
        <div style={S.row}>
          <span style={{ fontSize: 12, fontWeight: 600, color: SURFACE.subtleText }}>消费策略：</span>
          <div style={S.navPills}>
            {([
              ['saver', '🟢 省钱（禁按量）'],
              ['balanced', '🔵 平衡（护红线）'],
              ['sprint', '🟣 冲刺（优先最强）'],
            ] as const).map(([m, lbl]) => (
              <button
                key={m}
                type="button"
                disabled={savingPolicy}
                onClick={() => void updatePolicy({ spendMode: m })}
                style={{ ...S.navBtn, padding: '4px 9px', fontSize: 12, ...(pol.spendMode === m ? S.navBtnActive : null) }}
              >
                {lbl}
              </button>
            ))}
          </div>
          <span style={{ fontSize: 12, fontWeight: 600, color: SURFACE.subtleText, marginLeft: 8 }}>工作流：</span>
          <div style={S.navPills}>
            {([['fast', '⚡ Fast'], ['standard', '🛠️ Standard'], ['strict', '🛡️ Strict']] as const).map(([w, lbl]) => (
              <button
                key={w}
                type="button"
                disabled={savingPolicy}
                onClick={() => void updatePolicy({ workflowMode: w })}
                style={{ ...S.navBtn, padding: '4px 9px', fontSize: 12, ...(pol.workflowMode === w ? S.navBtnActive : null) }}
              >
                {lbl}
              </button>
            ))}
          </div>
        </div>
        <div style={S.row}>
          <Pill
            color={cash.todayMeteredCost >= limits.dailyLimit ? COLORS.danger : COLORS.cyan}
            title="超过每日/每月按量现金红线后，平衡模式自动熔断按量兜底"
          >
            今日按量 {fmtCost(cash.todayMeteredCost)} / ¥{limits.dailyLimit} · 本月 {fmtCost(cash.monthMeteredCost)} / ¥{limits.monthlyLimit}
          </Pill>
        </div>
      </div>

      {/* 4 KPI Cards */}
      <div style={{ ...S.grid4, marginBottom: 0 }}>
        <KpiCard
          label={`${range} 总消耗 / 等效成本`}
          value={fmtTokens(kpi.totalTokens)}
          sub={`加权 ${fmtTokens(kpi.weightedTokens)} · 等效 ${fmtCost(kpi.equivalentCost)} · ${kpi.sessionCount || 0} 会话`}
          accent={COLORS.info}
        />
        <KpiCard
          label="KV 缓存命中率"
          value={`${kpi.cacheHitPct ?? 0}%`}
          sub={`累计 ${kpi.totalSteps || 0} 步推理`}
          accent={(kpi.cacheHitPct || 0) >= 85 ? COLORS.ok : COLORS.warn}
        />
        <KpiCard
          label="平均单步上下文"
          value={fmtTokens(kpi.avgPromptPerStep)}
          sub={kpi.anomalyCount > 0 ? `发现 ${kpi.anomalyCount} 个高耗/膨胀异常会话` : '上下文水位健康'}
          accent={healthColor}
          badge={
            <Pill color={healthColor} dot>
              {kpi.contextHealth === 'danger' ? '过高' : kpi.contextHealth === 'warn' ? '偏高' : '健康'}
            </Pill>
          }
        />
        <KpiCard
          label="订阅资源池可用度"
          value={`${activePools} / ${totalPools}`}
          sub={(data.poolSummary || []).slice(0, 3).map((p: any) => `${p.label}:${p.remaining !== null ? fmtPct(p.remaining) : (p.metered ? '按量' : p.status)}`).join(' · ')}
          accent={activePools > 0 ? COLORS.ok : COLORS.danger}
        />
      </div>

      {/* Subscription ROI Audit Card */}
      {roiList.length > 0 && (
        <div style={S.card}>
          <div style={S.cardTitle}>
            <span>💎 订阅 ROI 与费用核对（近 30 天逐条消息精确归因）</span>
            <span style={{ fontSize: 11.5, color: SURFACE.faintText, fontWeight: 400 }}>
              按模型档位参考价真实累计（不虚增外推）· 按量池优先显示余额实测扣款
            </span>
          </div>
          <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(240px, 1fr))', gap: 12 }}>
            {roiList.map((r) => {
              const vColor = r.verdict === 'great' ? COLORS.ok : r.verdict === 'underused' ? COLORS.warn : r.verdict === 'metered' ? COLORS.cyan : COLORS.info;
              return (
                <div key={r.pool} title={r.priceNote} style={{
                  padding: '11px 13px', borderRadius: 10,
                  background: SURFACE.elevated,
                  border: `1px solid ${SURFACE.border}`,
                  borderLeft: `3.5px solid ${r.brandColor || vColor}`,
                  display: 'flex', flexDirection: 'column', gap: 5,
                }}>
                  <div style={S.between}>
                    <strong style={{ fontSize: 13 }}>{r.label}</strong>
                    <div style={{ display: 'flex', gap: 4, alignItems: 'center' }}>
                      {typeof r.probeUsedPct === 'number' && (
                        <Pill color={COLORS.muted}>探针{r.probeWindowLabel || ''} {r.probeUsedPct}%</Pill>
                      )}
                      <Pill color={vColor}>
                        {r.verdict === 'metered'
                          ? (r.costSource === 'balance_delta' ? '余额实测' : '参考估算')
                          : `${Number(r.leverage ?? 0).toFixed(1)}x 杠杆`}
                      </Pill>
                    </div>
                  </div>
                  <div style={{ fontSize: 12, color: SURFACE.subtleText, ...S.num }}>
                    {r.verdict === 'metered'
                      ? `${r.costSource === 'balance_delta' ? '30天实扣' : '30天估算'} ${fmtCost(r.equivalentValue)}${typeof r.balanceAmount === 'number' ? ` · 余额 ¥${r.balanceAmount.toFixed(2)}` : ''} · ${fmtTokens(r.totalTokens)}`
                      : `月费 ¥${r.monthlyFee} → 30天等值 ${fmtCost(r.equivalentValue)} · ${fmtTokens(r.totalTokens)}`}
                  </div>
                  <div style={{ fontSize: 11.5, color: vColor }}>{r.advice}</div>
                </div>
              );
            })}
          </div>
        </div>
      )}

      {/* Dual-Curve Usage + Forecast Chart */}
      <div style={S.card}>
        <div style={{ ...S.between, marginBottom: 14 }}>
          <div style={S.row}>
            <strong style={{ fontSize: 14 }}>消耗与预测曲线</strong>
            <div style={S.navPills}>
              {([['24h', '24 小时'], ['7d', '7 天'], ['14d', '14 天']] as const).map(([k, lbl]) => (
                <button key={k} type="button" onClick={() => setRange(k)} style={{ ...S.navBtn, padding: '4px 10px', ...(range === k ? S.navBtnActive : null) }}>
                  {lbl}
                </button>
              ))}
            </div>
          </div>
          <div style={S.row}>
            <select value={metric} onChange={(e) => setMetric(e.target.value)} style={S.select}>
              <option value="weighted">加权 Token</option>
              <option value="total">总 Token</option>
              <option value="cost">等效费用 (¥)</option>
              <option value="output">输出 Token</option>
            </select>
            <select value={dimension} onChange={(e) => { setDimension(e.target.value); setTarget(''); }} style={S.select}>
              <option value="all">维度：总体</option>
              <option value="pool">维度：按额度池</option>
              <option value="project">维度：按项目</option>
              <option value="role">维度：按角色</option>
            </select>
            {dimension === 'role' && (
              <select value={project} onChange={(e) => setProject(e.target.value)} style={S.select}>
                <option value="">全部项目</option>
                {(data.dimensions?.projects || []).map((p: string) => <option key={p} value={p}>{p}</option>)}
              </select>
            )}
            {dimOptions.length > 0 && (
              <select value={target} onChange={(e) => setTarget(e.target.value)} style={S.select}>
                <option value="">全部标的</option>
                {dimOptions.map((o) => <option key={o} value={o}>{o}</option>)}
              </select>
            )}
          </div>
        </div>
        <DualCurveChart past={data.series?.past || []} future={data.series?.future || []} metric={metric} forecastMeta={data.forecastMeta} />
      </div>

      {/* Bottom 2-column Grid: Breakdown + Anomalies */}
      <div style={{ ...S.grid2, marginTop: 0 }}>
        <div style={S.card}>
          <div style={S.cardTitle}>
            <span>{dimension === 'pool' ? '各额度池消耗排行' : dimension === 'role' ? '各角色消耗排行' : '各项目消耗排行'}</span>
            <span style={{ fontSize: 11.5, color: SURFACE.faintText, fontWeight: 400 }}>按总 Token 排序</span>
          </div>
          {!breakdownList.length ? (
            <div style={{ color: SURFACE.faintText, padding: '16px 0' }}>暂无数据</div>
          ) : (
            breakdownList.slice(0, 8).map((item, i) => {
              const pct = Math.max(3, Math.round((item.totalTokens / maxBreak) * 100));
              return (
                <div key={item.key} style={{ marginBottom: 11 }}>
                  <div style={{ ...S.between, fontSize: 12.5, marginBottom: 4 }}>
                    <span style={{ fontWeight: 550 }}>{item.key}</span>
                    <span style={{ color: SURFACE.subtleText, ...S.num }}>
                      {fmtTokens(item.totalTokens)} · {fmtCost(item.equivalentCost)} · {item.steps}步
                    </span>
                  </div>
                  <div style={{ height: 6, borderRadius: 999, background: 'color-mix(in srgb, currentColor 9%, transparent)', overflow: 'hidden' }}>
                    <div style={{ width: `${pct}%`, height: '100%', borderRadius: 999, background: i === 0 ? COLORS.info : i === 1 ? COLORS.violet : COLORS.cyan }} />
                  </div>
                </div>
              );
            })
          )}
        </div>

        <div style={S.card}>
          <div style={S.cardTitle}>
            <span>高耗与异常会话诊断</span>
            <Pill color={(data.anomalies || []).length ? COLORS.danger : COLORS.ok}>
              {(data.anomalies || []).length} 个异常
            </Pill>
          </div>
          {!(data.topSessions || []).length ? (
            <div style={{ color: SURFACE.faintText, padding: '16px 0' }}>暂无会话记录</div>
          ) : (
            <div style={{ display: 'flex', flexDirection: 'column', gap: 8, maxHeight: 280, overflowY: 'auto' }}>
              {(data.topSessions || []).slice(0, 8).map((s: any) => {
                const isBad = s.anomalies?.length > 0;
                return (
                  <div key={s.sessionId} style={{
                    padding: '9px 11px', borderRadius: 9,
                    border: `1px solid ${isBad ? tint(COLORS.danger, 30) : SURFACE.border}`,
                    background: isBad ? tint(COLORS.danger, 5) : 'transparent',
                  }}>
                    <div style={{ ...S.between, marginBottom: 4 }}>
                      <span style={{ fontWeight: 600, fontSize: 12.5, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap', maxWidth: '62%' }} title={s.title}>
                        {s.title}
                      </span>
                      <strong style={{ fontSize: 12.5, color: isBad ? COLORS.danger : COLORS.info, ...S.num }}>{fmtTokens(s.totalTokens)}</strong>
                    </div>
                    <div style={{ ...S.row, gap: 6, fontSize: 11, color: SURFACE.subtleText }}>
                      <Pill color={COLORS.info}>{s.role}</Pill>
                      <span>{s.project}</span>
                      {s.task && <Pill color={COLORS.violet}>{s.task}</Pill>}
                      <span style={S.num}>{s.steps}步 · 均窗 {fmtTokens(s.avgPromptPerStep)} · 缓存 {s.cacheHitPct}%</span>
                      {(s.anomalies || []).map((a: string, idx: number) => <Pill key={idx} color={COLORS.danger}>{a}</Pill>)}
                    </div>
                  </div>
                );
              })}
            </div>
          )}
        </div>
      </div>
    </div>
  );
}

import React, { useCallback, useEffect, useState } from 'react';
import { apiGet, apiPost } from '../api';
import { Drawer, Pill, QuotaBar } from '../components';
import { BRAND_SWATCHES, COLORS, fmtShortTime, fmtTokens, levelColor, S, SURFACE, tint } from '../theme';

const EMPTY_FORM = {
  poolId: '', label: '', adapter: 'generic-http', authEnv: '', brandColor: '#f59e0b',
  note: '', metered: false, monthlyFee: '', monthlyTokens: '50000000',
  probeUrl: '', authHeader: 'Authorization', authPrefix: 'Bearer ',
  windowLabel: '每日', usedPercentPath: 'data.used_percent', resetPath: 'data.resets_at',
  balancePath: '', balanceCurrency: 'USD', probeCommand: '',
  channelName: '', channelProvider: '', channelModel: '', channelVendor: 'custom',
};

function Field({ label, children }: { label: string; children: React.ReactNode }) {
  return (
    <label style={{ display: 'flex', flexDirection: 'column', gap: 4 }}>
      <span style={{ fontSize: 11.5, color: SURFACE.subtleText, fontWeight: 550 }}>{label}</span>
      {children}
    </label>
  );
}

export function PoolsTab({ register }: { register?: (key: string, fn: () => Promise<void>) => void }) {
  const [data, setData] = useState<any>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [expanded, setExpanded] = useState<Record<string, boolean>>({});
  const [busyPool, setBusyPool] = useState<string | null>(null);
  const [syncingDsh, setSyncingDsh] = useState(false);
  const [notice, setNotice] = useState<string | null>(null);
  const [drawerOpen, setDrawerOpen] = useState(false);
  const [form, setForm] = useState(EMPTY_FORM);
  const [testRes, setTestRes] = useState<any>(null);
  const [testing, setTesting] = useState(false);
  const [saving, setSaving] = useState(false);

  const load = useCallback(async (force = false) => {
    setLoading(true);
    setError(null);
    try {
      setData(await apiGet(`/pools${force ? '?refresh=1' : ''}`));
    } catch (e: any) {
      setError(e.message);
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => { void load(false); }, [load]);
  useEffect(() => { register?.('pools', () => load(true)); }, [register, load]);

  const togglePark = async (pool: string, shouldResume: boolean) => {
    setBusyPool(pool);
    try {
      if (shouldResume) await apiPost('/pools/clear', { pool });
      else await apiPost('/pools/park', { pool, hours: 0 });
      await load(false);
    } catch (e: any) {
      setError(e.message);
    } finally {
      setBusyPool(null);
    }
  };

  const addDiscoveredModel = async (pool: string, m: any) => {
    try {
      await apiPost('/roles/add-model', { pool, provider: m.provider, model: m.id, vendor: m.vendor });
      await load(false);
    } catch (e: any) {
      setError(e.message);
    }
  };

  const buildPoolPayload = () => {
    const p: Record<string, any> = {
      poolId: form.poolId.trim(),
      label: form.label.trim() || form.poolId.trim(),
      adapter: form.adapter,
      authEnv: form.authEnv.trim(),
      brandColor: form.brandColor,
      note: form.note.trim(),
      metered: form.metered,
      monthlyFee: form.monthlyFee ? Number(form.monthlyFee) : undefined,
      monthlyTokens: form.monthlyTokens ? Number(form.monthlyTokens) : undefined,
    };
    if (form.adapter === 'generic-http') {
      p.probeUrl = form.probeUrl.trim();
      p.authHeader = form.authHeader.trim() || 'Authorization';
      p.authPrefix = form.authPrefix;
      if (form.usedPercentPath.trim()) {
        p.windows = [{
          key: 'primary',
          label: form.windowLabel.trim() || '额度',
          usedPercentPath: form.usedPercentPath.trim(),
          resetPath: form.resetPath.trim() || undefined,
        }];
      }
      if (form.balancePath.trim()) {
        p.balancePath = form.balancePath.trim();
        p.balanceCurrency = form.balanceCurrency || 'USD';
      }
    } else if (form.adapter === 'command') {
      p.probeCommand = form.probeCommand.trim();
    }
    if (form.channelName.trim() && form.channelProvider.trim() && form.channelModel.trim()) {
      p.channel = {
        name: form.channelName.trim(),
        provider: form.channelProvider.trim(),
        model: form.channelModel.trim(),
        vendor: form.channelVendor.trim() || 'custom',
      };
    }
    return p;
  };

  const runTest = async () => {
    setTesting(true);
    setTestRes(null);
    try {
      const payload = buildPoolPayload();
      setTestRes(await apiPost('/pools/test', { poolId: payload.poolId || 'test', poolConfig: payload }));
    } catch (e: any) {
      setTestRes({ ok: false, result: { error: e.message } });
    } finally {
      setTesting(false);
    }
  };

  const runSave = async () => {
    setSaving(true);
    try {
      await apiPost('/pools/save', buildPoolPayload());
      setDrawerOpen(false);
      setForm(EMPTY_FORM);
      setTestRes(null);
      await load(true);
    } catch (e: any) {
      setTestRes({ ok: false, result: { error: e.message } });
    } finally {
      setSaving(false);
    }
  };

  const syncFromDsh = async () => {
    setSyncingDsh(true);
    setError(null);
    setNotice(null);
    try {
      const res = await apiPost('/pools/sync-dsh', {});
      const ap = res.addedPools?.length || 0;
      const ac = res.addedChannels?.length || 0;
      setNotice(
        ap || ac
          ? `已从 DSH 自动导入 ${ap} 个新资源池、${ac} 个新模型通道（共扫描 ${res.discoveredProviders} 个供应商）。`
          : `已扫描 DSH 中 ${res.discoveredProviders} 个供应商，所有资源均已同步，无需重复导入。`,
      );
      await load(true);
    } catch (e: any) {
      setError(`同步 DSH 资源失败：${e.message}`);
    } finally {
      setSyncingDsh(false);
    }
  };

  const statusLabel = (st: string) => (st === 'disabled' ? '已停用' : st === 'waiting' ? '等重置' : st === 'error' ? '探测异常' : '可用');

  return (
    <div>
      <div style={{ ...S.between, marginBottom: 16 }}>
        <div style={S.row}>
          <strong style={{ fontSize: 14 }}>资源池与供应商 ({(data?.pools || []).length})</strong>
          {data?.checkedAt && <span style={{ fontSize: 11.5, color: SURFACE.faintText }}>最近探测 {fmtShortTime(data.checkedAt)}</span>}
        </div>
        <div style={S.row}>
          <button
            type="button"
            onClick={() => void syncFromDsh()}
            disabled={syncingDsh || loading}
            title="自动读取你在 DSH 设置中配置的全部供应商与模型并导入到 DevTeam（不会覆盖已有自定义配置）"
            style={S.btn}
          >
            {syncingDsh ? '同步中…' : '🔄 从 DSH 同步资源'}
          </button>
          <button type="button" onClick={() => void load(true)} disabled={loading} style={S.btn}>
            {loading ? '探测中…' : '立即探测'}
          </button>
          <button
            type="button"
            onClick={() => { setForm(EMPTY_FORM); setTestRes(null); setDrawerOpen(true); }}
            style={{ ...S.btn, ...S.btnPrimary }}
          >
            + 接入新供应商
          </button>
        </div>
      </div>

      {notice && <div style={{ ...S.card, marginBottom: 14, color: COLORS.ok, borderColor: tint(COLORS.ok, 40) }}>{notice}</div>}
      {error && <div style={{ ...S.card, marginBottom: 14, color: COLORS.danger, borderColor: tint(COLORS.danger, 40) }}>{error}</div>}

      <div style={{ display: 'flex', flexDirection: 'column', gap: 14 }}>
        {(data?.pools || []).map((p: any) => {
          const open = Boolean(expanded[p.pool]);
          const stColor = levelColor(p.status);
          const unconfigured = (p.models || []).filter((m: any) => !m.configured);
          const isStopped = p.status === 'disabled' || p.status === 'waiting';

          return (
            <div key={p.pool} style={{ ...S.card, padding: 0, overflow: 'hidden', borderLeft: `4px solid ${p.brandColor || COLORS.info}` }}>
              <div style={{ padding: '15px 18px', display: 'flex', flexDirection: 'column', gap: 12 }}>
                <div style={S.between}>
                  <div style={S.row}>
                    <strong style={{ fontSize: 14.5 }}>{p.label}</strong>
                    <Pill color={stColor} dot>{statusLabel(p.status)}</Pill>
                    {p.adapter && <Pill color={COLORS.muted}>{p.adapter}</Pill>}
                    {p.metered && <Pill color={COLORS.cyan}>按量兜底</Pill>}
                    {p.authEnv && (
                      <Pill
                        color={p.authConfigured ? COLORS.ok : COLORS.warn}
                        title={p.authConfigured ? `密钥已就绪 (${p.authHint})` : `请在环境变量或 $DSH_HOME/.env 配置 ${p.authEnv}`}
                      >
                        {p.authConfigured ? `密钥 ${p.authHint}` : `缺 ${p.authEnv}`}
                      </Pill>
                    )}
                  </div>
                  <div style={S.row}>
                    <button
                      type="button"
                      onClick={() => setExpanded((prev) => ({ ...prev, [p.pool]: !prev[p.pool] }))}
                      style={S.btn}
                    >
                      {open ? '收起模型' : `模型 (${p.channels.length}/${p.models.length || p.channels.length})`}
                    </button>
                    <button
                      type="button"
                      disabled={busyPool === p.pool}
                      onClick={() => void togglePark(p.pool, isStopped)}
                      style={isStopped ? { ...S.btn, borderColor: tint(COLORS.ok, 45), color: COLORS.ok } : { ...S.btn, ...S.btnDanger }}
                    >
                      {isStopped ? '启用' : '停用'}
                    </button>
                  </div>
                </div>

                {p.note && <div style={{ fontSize: 12, color: SURFACE.subtleText }}>{p.note}</div>}

                {p.windows?.length > 0 ? (
                  <div style={{ display: 'flex', gap: 18, flexWrap: 'wrap' }}>
                    {p.windows.map((w: any) => <QuotaBar key={w.key} label={w.label} remaining={w.remaining} resetsAt={w.resetsAt} />)}
                  </div>
                ) : p.balance ? (
                  <div style={S.row}>
                    <Pill color={p.balance.available ? COLORS.ok : COLORS.danger} dot>
                      账户余额：{p.balance.amount} {p.balance.currency}
                    </Pill>
                  </div>
                ) : p.error ? (
                  <div style={{ fontSize: 12, color: COLORS.danger }}>探测报错：{p.error}</div>
                ) : null}

                {p.parked && (
                  <div style={{ fontSize: 11.5, color: SURFACE.subtleText }}>
                    {p.parked.indefinite ? `手动停用中（${p.parked.reason}）` : `暂停至 ${fmtShortTime(p.parked.until)}（${p.parked.reason}）`}
                  </div>
                )}
              </div>

              {open && (
                <div style={{ borderTop: `1px solid ${SURFACE.border}`, padding: '14px 18px', background: 'color-mix(in srgb, currentColor 2%, transparent)' }}>
                  <div style={{ fontSize: 12, fontWeight: 600, marginBottom: 8, color: SURFACE.subtleText }}>已配置通道与能力</div>
                  <div style={{ overflowX: 'auto' }}>
                    <table style={{ width: '100%', borderCollapse: 'collapse', fontSize: 12 }}>
                      <thead>
                        <tr style={{ textAlign: 'left', color: SURFACE.faintText, borderBottom: `1px solid ${SURFACE.border}` }}>
                          {['通道', 'Provider / Model', '上下文', '最大输出', '推理强度', '视觉', '分配角色'].map((t) => (
                            <th key={t} style={{ padding: '6px 8px', fontWeight: 550 }}>{t}</th>
                          ))}
                        </tr>
                      </thead>
                      <tbody>
                        {p.channels.map((c: any) => (
                          <tr key={c.name} style={{ borderBottom: `1px solid ${SURFACE.border}` }}>
                            <td style={{ padding: '7px 8px', fontWeight: 600 }}>{c.name}</td>
                            <td style={{ padding: '7px 8px', color: SURFACE.subtleText, fontFamily: 'monospace', fontSize: 11.5 }}>{c.provider}/{c.model}</td>
                            <td style={{ padding: '7px 8px', ...S.num }}>{c.caps?.contextWindow ? fmtTokens(c.caps.contextWindow) : '—'}</td>
                            <td style={{ padding: '7px 8px', ...S.num }}>{c.caps?.maxTokens ? fmtTokens(c.caps.maxTokens) : '—'}</td>
                            <td style={{ padding: '7px 8px' }}>{c.caps?.efforts?.length ? c.caps.efforts.join(', ') : '—'}</td>
                            <td style={{ padding: '7px 8px' }}>{c.caps?.vision ? '✓' : '—'}</td>
                            <td style={{ padding: '7px 8px' }}>
                              <div style={{ display: 'flex', gap: 4, flexWrap: 'wrap' }}>
                                {c.roles.length ? c.roles.map((r: string) => <Pill key={r} color={COLORS.info}>{r}</Pill>) : '未使用'}
                              </div>
                            </td>
                          </tr>
                        ))}
                      </tbody>
                    </table>
                  </div>
                  {unconfigured.length > 0 && (
                    <div style={{ marginTop: 14 }}>
                      <div style={{ fontSize: 12, fontWeight: 600, marginBottom: 8, color: SURFACE.subtleText }}>
                        订阅内可一键接入的其他模型 ({unconfigured.length})
                      </div>
                      <div style={{ display: 'flex', gap: 6, flexWrap: 'wrap' }}>
                        {unconfigured.slice(0, 20).map((m: any) => (
                          <button
                            key={`${m.provider}|${m.id}`}
                            type="button"
                            onClick={() => void addDiscoveredModel(p.pool, m)}
                            style={{ ...S.btn, height: 26, fontSize: 11.5, padding: '0 9px' }}
                            title={`点击为 ${m.id} 创建通道`}
                          >
                            + {m.id}
                          </button>
                        ))}
                      </div>
                    </div>
                  )}
                </div>
              )}
            </div>
          );
        })}
      </div>

      <Drawer open={drawerOpen} title="接入新供应商 / 订阅资源池" onClose={() => setDrawerOpen(false)}>
        <div style={{ display: 'flex', flexDirection: 'column', gap: 13 }}>
          <div style={{ fontSize: 12, color: SURFACE.subtleText }}>
            内置 11 种适配器：智谱 GLM / MiniMax / OpenCode Go / DeepSeek / OpenRouter / Moonshot Kimi / 硅基流动 / One-API(New-API)中转站 / OpenAI 兼容站（OpenAI·百炼·火山·Gemini 等）/ 通用 HTTP 探针 / 命令探针；也可将自定义 `.ts` / `.js` 放入 `~/.dsh/devteam/providers/` 热加载。
          </div>

          <Field label="适配器类型">
            <select
              value={form.adapter}
              onChange={(e) => {
                const id = e.target.value;
                const meta = (data?.adapters || []).find((a: any) => a.id === id);
                setForm((f) => ({
                  ...f,
                  adapter: id,
                  authEnv: meta?.defaultAuthEnv || f.authEnv,
                  brandColor: meta?.brandColor || f.brandColor,
                  metered: Boolean(meta?.metered),
                }));
              }}
              style={{ ...S.select, width: '100%' }}
            >
              {(data?.adapters || []).map((a: any) => <option key={a.id} value={a.id}>{a.name} ({a.id})</option>)}
            </select>
          </Field>

          <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr', gap: 10 }}>
            <Field label="池 ID（英文标识）">
              <input value={form.poolId} placeholder="如 claude-relay" onChange={(e) => setForm((f) => ({ ...f, poolId: e.target.value }))} style={{ ...S.input, width: '100%' }} />
            </Field>
            <Field label="展示名称">
              <input value={form.label} placeholder="如 Claude 中转订阅" onChange={(e) => setForm((f) => ({ ...f, label: e.target.value }))} style={{ ...S.input, width: '100%' }} />
            </Field>
          </div>

          <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr', gap: 10 }}>
            <Field label="密钥环境变量（$DSH_HOME/.env）">
              <input value={form.authEnv} placeholder="如 MY_PROVIDER_API_KEY" onChange={(e) => setForm((f) => ({ ...f, authEnv: e.target.value }))} style={{ ...S.input, width: '100%' }} />
            </Field>
            <Field label="月费（元，用于等效成本）">
              <input type="number" value={form.monthlyFee} placeholder="如 140" onChange={(e) => setForm((f) => ({ ...f, monthlyFee: e.target.value }))} style={{ ...S.input, width: '100%' }} />
            </Field>
          </div>

          <Field label="品牌标识色">
            <div style={S.row}>
              {BRAND_SWATCHES.map((c) => (
                <button
                  key={c}
                  type="button"
                  onClick={() => setForm((f) => ({ ...f, brandColor: c }))}
                  style={{ width: 22, height: 22, borderRadius: '50%', background: c, cursor: 'pointer', border: form.brandColor === c ? '2.5px solid currentColor' : '2px solid transparent' }}
                />
              ))}
            </div>
          </Field>

          {(form.adapter === 'new-api' || form.adapter === 'openai-compat' || form.adapter === 'moonshot-kimi') && (
            <div style={{ ...S.card, display: 'flex', flexDirection: 'column', gap: 10, padding: 12 }}>
              <strong style={{ fontSize: 12.5 }}>
                {form.adapter === 'new-api'
                  ? 'One-API / New-API 中转站地址'
                  : form.adapter === 'moonshot-kimi'
                    ? 'Moonshot 接口地址（国内留空即可，国际站填 https://api.moonshot.ai/v1）'
                    : 'OpenAI 兼容接口基础地址'}
              </strong>
              <Field label="Base URL / 探针地址">
                <input
                  value={form.probeUrl}
                  placeholder={
                    form.adapter === 'new-api'
                      ? 'https://relay.example.com'
                      : form.adapter === 'moonshot-kimi'
                        ? 'https://api.moonshot.cn/v1（留空默认国内）'
                        : 'https://dashscope.aliyuncs.com/compatible-mode/v1'
                  }
                  onChange={(e) => setForm((f) => ({ ...f, probeUrl: e.target.value }))}
                  style={{ ...S.input, width: '100%' }}
                />
              </Field>
            </div>
          )}

          {form.adapter === 'generic-http' && (
            <div style={{ ...S.card, display: 'flex', flexDirection: 'column', gap: 10, padding: 12 }}>
              <strong style={{ fontSize: 12.5 }}>HTTP JSON 探针映射（零代码）</strong>
              <Field label="额度查询 URL">
                <input value={form.probeUrl} placeholder="https://api.example.com/v1/usage" onChange={(e) => setForm((f) => ({ ...f, probeUrl: e.target.value }))} style={{ ...S.input, width: '100%' }} />
              </Field>
              <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr', gap: 8 }}>
                <Field label="窗口名称">
                  <input value={form.windowLabel} onChange={(e) => setForm((f) => ({ ...f, windowLabel: e.target.value }))} style={{ ...S.input, width: '100%' }} />
                </Field>
                <Field label="已用百分比 JSON 路径">
                  <input value={form.usedPercentPath} placeholder="data.used_percent" onChange={(e) => setForm((f) => ({ ...f, usedPercentPath: e.target.value }))} style={{ ...S.input, width: '100%' }} />
                </Field>
              </div>
              <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr', gap: 8 }}>
                <Field label="重置时间路径（可选）">
                  <input value={form.resetPath} placeholder="data.resets_at" onChange={(e) => setForm((f) => ({ ...f, resetPath: e.target.value }))} style={{ ...S.input, width: '100%' }} />
                </Field>
                <Field label="余额字段路径（可选）">
                  <input value={form.balancePath} placeholder="data.balance" onChange={(e) => setForm((f) => ({ ...f, balancePath: e.target.value }))} style={{ ...S.input, width: '100%' }} />
                </Field>
              </div>
            </div>
          )}

          {form.adapter === 'command' && (
            <Field label="探针命令（输出 JSON windows 或 0~1 小数）">
              <input value={form.probeCommand} placeholder="node my-probe.mjs" onChange={(e) => setForm((f) => ({ ...f, probeCommand: e.target.value }))} style={{ ...S.input, width: '100%' }} />
            </Field>
          )}

          <div style={{ ...S.card, display: 'flex', flexDirection: 'column', gap: 8, padding: 12 }}>
            <strong style={{ fontSize: 12.5 }}>同时创建首个模型通道（可选）</strong>
            <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr', gap: 8 }}>
              <Field label="通道名">
                <input value={form.channelName} placeholder="如 claude-sonnet" onChange={(e) => setForm((f) => ({ ...f, channelName: e.target.value }))} style={{ ...S.input, width: '100%' }} />
              </Field>
              <Field label="DSH Provider 名">
                <input value={form.channelProvider} placeholder="与 DSH 设置一致" onChange={(e) => setForm((f) => ({ ...f, channelProvider: e.target.value }))} style={{ ...S.input, width: '100%' }} />
              </Field>
            </div>
            <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr', gap: 8 }}>
              <Field label="模型 ID">
                <input value={form.channelModel} placeholder="如 claude-sonnet-4-5" onChange={(e) => setForm((f) => ({ ...f, channelModel: e.target.value }))} style={{ ...S.input, width: '100%' }} />
              </Field>
              <Field label="厂家（异厂评审用）">
                <input value={form.channelVendor} placeholder="如 anthropic" onChange={(e) => setForm((f) => ({ ...f, channelVendor: e.target.value }))} style={{ ...S.input, width: '100%' }} />
              </Field>
            </div>
          </div>

          {testRes && (
            <div style={{
              padding: 10, borderRadius: 8, fontSize: 12,
              background: tint(testRes.ok ? COLORS.ok : COLORS.danger, 12),
              color: testRes.ok ? COLORS.ok : COLORS.danger,
              border: `1px solid ${tint(testRes.ok ? COLORS.ok : COLORS.danger, 30)}`,
            }}>
              {testRes.ok
                ? `连通成功！解析到 ${(testRes.result?.windows || []).length} 个窗口${testRes.result?.balance ? `，余额 ${testRes.result.balance.amount} ${testRes.result.balance.currency}` : ''}`
                : `测试失败：${testRes.result?.error || '未知错误'}`}
            </div>
          )}

          <div style={{ ...S.between, marginTop: 6 }}>
            <button type="button" onClick={() => void runTest()} disabled={testing} style={S.btn}>
              {testing ? '测试中…' : '测试连通性'}
            </button>
            <button type="button" onClick={() => void runSave()} disabled={saving || !form.poolId.trim()} style={{ ...S.btn, ...S.btnPrimary }}>
              {saving ? '保存中…' : '保存并生效'}
            </button>
          </div>
        </div>
      </Drawer>
    </div>
  );
}

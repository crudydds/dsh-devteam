import React, { useCallback, useEffect, useState } from 'react';
import { apiGet, apiPost } from './api';
import { Drawer, Pill } from './components';
import { COLORS, S, SURFACE, tint } from './theme';

const SAMPLE_PROMPT = '使用 dsh-devteam 协作推进当前项目：你负责架构拆解、编写微规格任务单和 Diff Review，具体编码与测试通过 DSH 派发给我的订阅池执行，并把进度同步到驾驶舱。';

const BRAND_COLORS: Record<string, string> = {
  antigravity: COLORS.info,
  'claude-code': COLORS.warn,
  codex: COLORS.ok,
};

export function SkillDrawer({ open, onClose }: { open: boolean; onClose: () => void }) {
  const [data, setData] = useState<any>(null);
  const [busy, setBusy] = useState<string | null>(null);
  const [msg, setMsg] = useState<{ type: 'ok' | 'error'; text: string } | null>(null);
  const [copied, setCopied] = useState(false);

  const load = useCallback(async () => {
    try {
      setData(await apiGet('/skills'));
    } catch (e: any) {
      setMsg({ type: 'error', text: e.message });
    }
  }, []);

  useEffect(() => {
    if (open) {
      setMsg(null);
      void load();
    }
  }, [open, load]);

  const installTarget = async (target: string) => {
    setBusy(`install:${target}`);
    setMsg(null);
    try {
      const res = await apiPost('/skills/install', { target });
      setData(res);
      const count = res.results?.length || 1;
      setMsg({
        type: 'ok',
        text: count > 1
          ? `已安装 dsh-devteam 指挥 Skill (v${res.skillVersion}) 至 ${count} 个客户端，新开会话即可生效！`
          : (res.results?.[0]?.message || '安装成功，新开会话即可生效！'),
      });
    } catch (e: any) {
      setMsg({ type: 'error', text: `安装失败：${e.message}` });
    } finally {
      setBusy(null);
    }
  };

  const uninstallTarget = async (target: string) => {
    setBusy(`uninstall:${target}`);
    setMsg(null);
    try {
      const res = await apiPost('/skills/uninstall', { target });
      setData(res);
      setMsg({ type: 'ok', text: res.message || '已卸载' });
    } catch (e: any) {
      setMsg({ type: 'error', text: `卸载失败：${e.message}` });
    } finally {
      setBusy(null);
    }
  };

  const copyPrompt = async () => {
    try {
      await navigator?.clipboard?.writeText?.(SAMPLE_PROMPT);
      setCopied(true);
      setTimeout(() => setCopied(false), 2500);
    } catch { /* ignore */ }
  };

  const targets: any[] = data?.targets || [];

  return (
    <Drawer open={open} title="🧩 安装「指挥 DSH DevTeam」Skill" onClose={onClose}>
      <div style={{ display: 'flex', flexDirection: 'column', gap: 14 }}>
        <div style={{
          padding: '11px 13px', borderRadius: 10,
          background: tint(COLORS.info, 8), border: `1px solid ${tint(COLORS.info, 28)}`,
          fontSize: 12.5, lineHeight: 1.55,
        }}>
          <strong>高级模型做大脑，DSH 订阅池做双手：</strong>
          将本技能一键安装到 <strong>Antigravity</strong>、<strong>Claude Code</strong> 或 <strong>OpenAI Codex</strong> 后，
          它们可自动读取你的实时额度、创建任务单、在隔离 worktree 中调用 <code>dsh headless</code> 下发编码/测试任务，并在「项目驾驶舱」实时直播每一步工具动作。
        </div>

        {msg && (
          <div style={{
            padding: '9px 12px', borderRadius: 9, fontSize: 12,
            background: tint(msg.type === 'ok' ? COLORS.ok : COLORS.danger, 10),
            border: `1px solid ${tint(msg.type === 'ok' ? COLORS.ok : COLORS.danger, 35)}`,
            color: msg.type === 'ok' ? COLORS.ok : COLORS.danger,
          }}>
            {msg.text}
          </div>
        )}

        <div style={S.between}>
          <span style={{ fontSize: 12, color: SURFACE.subtleText }}>
            当前技能版本：{data?.skillVersion ? `v${data.skillVersion}` : '加载中…'}（跨平台 macOS & Windows）
          </span>
          <button
            type="button"
            disabled={busy !== null}
            onClick={() => void installTarget('all')}
            style={{ ...S.btn, ...S.btnPrimary, height: 28, fontSize: 12 }}
          >
            {busy === 'install:all' ? '安装中…' : '⚡ 一键安装到全部工具'}
          </button>
        </div>

        <div style={{ display: 'flex', flexDirection: 'column', gap: 10 }}>
          {targets.map((t) => {
            const color = BRAND_COLORS[t.id] || COLORS.info;
            const isOutdated = t.installed && data?.skillVersion && t.version !== data.skillVersion;
            return (
              <div key={t.id} style={{
                padding: '12px 14px', borderRadius: 11,
                background: SURFACE.elevated,
                border: `1px solid ${t.installed ? tint(COLORS.ok, 35) : SURFACE.border}`,
                borderLeft: `4px solid ${color}`,
                display: 'flex', flexDirection: 'column', gap: 7,
              }}>
                <div style={S.between}>
                  <div style={S.row}>
                    <strong style={{ fontSize: 13.5 }}>{t.name}</strong>
                    {t.detected && <Pill color={COLORS.info}>已检测</Pill>}
                    {t.installed
                      ? <Pill color={isOutdated ? COLORS.warn : COLORS.ok} dot>{isOutdated ? `已安装 v${t.version}（可更新）` : `已安装 v${t.version}`}</Pill>
                      : <Pill color={COLORS.muted}>未安装</Pill>}
                  </div>
                  <div style={S.row}>
                    <button
                      type="button"
                      disabled={busy !== null}
                      onClick={() => void installTarget(t.id)}
                      style={t.installed && !isOutdated
                        ? { ...S.btn, height: 26, fontSize: 11.5 }
                        : { ...S.btn, ...S.btnPrimary, height: 26, fontSize: 11.5 }}
                    >
                      {busy === `install:${t.id}` ? '处理中…' : (t.installed ? '更新重装' : '一键安装')}
                    </button>
                    {t.installed && (
                      <button
                        type="button"
                        disabled={busy !== null}
                        onClick={() => void uninstallTarget(t.id)}
                        style={{ ...S.btn, ...S.btnDanger, height: 26, fontSize: 11.5 }}
                      >
                        卸载
                      </button>
                    )}
                  </div>
                </div>
                <div style={{ fontSize: 11.5, color: SURFACE.subtleText }}>{t.tagline}</div>
                <div style={{ fontSize: 11, fontFamily: 'monospace', color: SURFACE.faintText, wordBreak: 'break-all' }}>
                  {t.skillDir}
                </div>
              </div>
            );
          })}
        </div>

        {/* Ready-to-use prompt snippet */}
        <div style={{ ...S.card, padding: 12, display: 'flex', flexDirection: 'column', gap: 8 }}>
          <div style={S.between}>
            <strong style={{ fontSize: 12.5 }}>💡 安装后怎么用？（开箱即用提示词）</strong>
            <button type="button" onClick={() => void copyPrompt()} style={{ ...S.btn, height: 24, fontSize: 11 }}>
              {copied ? '✓ 已复制' : '复制提示词'}
            </button>
          </div>
          <div style={{
            padding: '8px 10px', borderRadius: 8, background: SURFACE.elevated,
            border: `1px solid ${SURFACE.border}`, fontSize: 12, lineHeight: 1.5, color: SURFACE.subtleText,
          }}>
            {SAMPLE_PROMPT}
          </div>
          <div style={{ fontSize: 11.5, color: SURFACE.faintText }}>
            提示：如需无头 CLI 也复用你的订阅池，记得在终端执行一次 <code>dsh plugin --profile headless add github:crudydds/dsh-devteam</code>。
          </div>
        </div>
      </div>
    </Drawer>
  );
}

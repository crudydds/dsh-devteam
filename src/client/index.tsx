import React, { Component, useCallback, useRef, useState } from 'react';
import { TeamBar } from './composer';
import { SkillDrawer } from './SkillDrawer';
import { OverviewTab } from './tabs/OverviewTab';
import { PoolsTab } from './tabs/PoolsTab';
import { RolesTab } from './tabs/RolesTab';
import { BoardTab } from './tabs/BoardTab';
import { S } from './theme';
import type { DshClientContext } from '../types/dsh';

const PANEL_ID = 'devteam-console';
const TABS = [
  { key: 'board', label: '项目驾驶舱' },
  { key: 'overview', label: '用量与 ROI' },
  { key: 'pools', label: '资源池与供应商' },
  { key: 'roles', label: '角色与体检' },
] as const;

type TabKey = (typeof TABS)[number]['key'];

class TabErrorBoundary extends Component<
  { tabKey: string; children?: React.ReactNode },
  { error: Error | null }
> {
  constructor(props: { tabKey: string; children?: React.ReactNode }) {
    super(props);
    this.state = { error: null };
  }
  static getDerivedStateFromError(error: Error) {
    return { error };
  }
  componentDidUpdate(prevProps: { tabKey: string }) {
    if (prevProps.tabKey !== this.props.tabKey && this.state.error) {
      this.setState({ error: null });
    }
  }
  render() {
    if (this.state.error) {
      return (
        <div style={{ ...S.card, padding: 20 }}>
          <div style={{ fontWeight: 700, marginBottom: 8 }}>⚠️ 页面渲染异常（若刚更新插件，请重启 DSH Desktop 同步后端）</div>
          <div style={{ fontSize: 12, fontFamily: 'monospace', opacity: 0.8, marginBottom: 12 }}>
            {this.state.error.message || String(this.state.error)}
          </div>
          <button type="button" style={S.btn} onClick={() => this.setState({ error: null })}>重试渲染</button>
        </div>
      );
    }
    return this.props.children;
  }
}

export function DevTeamConsole() {
  const [tab, setTab] = useState<TabKey>('board');
  const [refreshing, setRefreshing] = useState(false);
  const [skillOpen, setSkillOpen] = useState(false);
  const reloadersRef = useRef<Record<string, () => Promise<void> | void>>({});

  const register = useCallback((key: string, fn: () => Promise<void> | void) => {
    reloadersRef.current[key] = fn;
  }, []);

  const refreshActive = useCallback(async () => {
    const fn = reloadersRef.current[tab];
    if (!fn) return;
    setRefreshing(true);
    try { await fn(); } finally { setRefreshing(false); }
  }, [tab]);

  return (
    <div style={S.root}>
      <header style={S.header}>
        <div style={S.brandGroup}>
          <div style={S.brandMark}>DT</div>
          <div>
            <h1 style={S.title}>DevTeam</h1>
            <div style={S.subtitle}>个人开发者驾驶舱 · Token 预算治理 · 订阅 ROI 与夜间调度</div>
          </div>
        </div>
        <div style={S.row}>
          <nav style={S.navPills} role="tablist">
            {TABS.map((t) => (
              <button
                key={t.key}
                type="button"
                role="tab"
                aria-selected={tab === t.key}
                onClick={() => setTab(t.key)}
                style={{ ...S.navBtn, ...(tab === t.key ? S.navBtnActive : null) }}
              >
                {t.label}
              </button>
            ))}
          </nav>
          <button
            type="button"
            onClick={() => setSkillOpen(true)}
            title="一键安装指挥 Skill 到 Antigravity / Claude Code / Codex"
            style={{ ...S.btn, borderColor: 'color-mix(in srgb, #3b82f6 42%, transparent)', color: '#3b82f6' }}
          >
            🧩 指挥 Skill
          </button>
          <button type="button" onClick={() => void refreshActive()} disabled={refreshing} style={S.btn}>
            {refreshing ? '刷新中…' : '刷新'}
          </button>
        </div>
      </header>
      <main style={S.body}>
        <TabErrorBoundary tabKey={tab}>
          {tab === 'board' && <BoardTab register={register} />}
          {tab === 'overview' && <OverviewTab register={register} />}
          {tab === 'pools' && <PoolsTab register={register} />}
          {tab === 'roles' && <RolesTab register={register} />}
        </TabErrorBoundary>
      </main>
      <SkillDrawer open={skillOpen} onClose={() => setSkillOpen(false)} />
    </div>
  );
}

export function SidebarIcon({ size = 16 }: { size?: number }) {
  return (
    <svg width={size} height={size} viewBox="0 0 24 24" fill="none" aria-hidden>
      <rect x={3} y={3} width={7.5} height={7.5} rx={2} fill="currentColor" />
      <rect x={13.5} y={3} width={7.5} height={7.5} rx={2} stroke="currentColor" strokeWidth={1.8} />
      <rect x={3} y={13.5} width={7.5} height={7.5} rx={2} stroke="currentColor" strokeWidth={1.8} />
      <rect x={13.5} y={13.5} width={7.5} height={7.5} rx={2} fill="currentColor" />
    </svg>
  );
}

const clientPlugin = {
  inject: {
    slots: { required: true },
    sessions: { required: false },
  },
  apply(ctx: DshClientContext) {
    ctx.slots.inject('main', () =>
      ctx.slots.register({ name: 'main', key: PANEL_ID, order: 30 }, DevTeamConsole));
    ctx.slots.inject('sidebar.panellist', () =>
      ctx.slots.register({ name: 'sidebar.panellist', id: PANEL_ID, order: 31, label: 'DevTeam' }, SidebarIcon));

    if (ctx.sessions) {
      const runCmd = async (sessionId: string, cmd: string) => {
        const live = ctx.sessions!.binding(sessionId)?.session;
        if (!live) throw new Error('Session not materialized');
        const res = await live.command(cmd);
        if (!res.ok) throw new Error(res.error?.message || 'Command failed');
        return true;
      };
      ctx.slots.inject('conversation.input.left', () =>
        ctx.slots.register({
          name: 'conversation.input.left',
          id: 'devteam-bar',
          order: 10,
          inject: (sessionId: string) => ({
            toggle: (next: boolean) => runCmd(sessionId, `/team mode ${next ? 'on' : 'off'}`),
            handoff: () => runCmd(sessionId, '/team handoff'),
          }),
        }, TeamBar));
    }
  },
};

export default clientPlugin;

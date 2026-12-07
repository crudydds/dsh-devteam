// Solo-Dev Real-Time Project Cockpit & Actionable Board:
//   1. 5-second live auto-refresh (pauses automatically when tab/window hidden)
//   2. "Needs Me" Action Inbox (blocked / ready-to-merge / rework / review / dirty repos)
//   3. Project Pulse Cards (branch, dirty files, last 3 commits, STATUS.md Next Actions, active sessions, 7d spend)
//   4. Actionable Task Board + Slide-Over Detail Drawer (diff stat, Clean Relay copy, Nightly Queue toggle, 1-click Merge)
//   5. "+ New Task" & "Nightly Idle-Window Queue" Drawers
import React, { useCallback, useEffect, useRef, useState } from 'react';
import { apiGet, apiPost } from '../api';
import { Drawer, Pill } from '../components';
import { COLORS, fmtCost, fmtShortTime, fmtTokens, S, SURFACE, tint } from '../theme';

const COL_ACCENT: Record<string, string> = {
  todo: COLORS.muted,
  in_progress: COLORS.info,
  in_review: COLORS.violet,
  rework: COLORS.warn,
  ready_to_merge: COLORS.cyan,
  blocked: COLORS.danger,
  done: COLORS.ok,
};

const NEEDS_BADGE: Record<string, { label: string; color: string }> = {
  blocked: { label: '受阻待拍板', color: COLORS.danger },
  merge: { label: '待合并', color: COLORS.ok },
  rework: { label: '返工/接力', color: COLORS.warn },
  review: { label: '待评审', color: COLORS.violet },
  dirty: { label: '未提交改动', color: COLORS.info },
};

export function BoardTab({ register }: { register?: (key: string, fn: () => Promise<void>) => void }) {
  const [data, setData] = useState<any>(null);
  const [workspace, setWorkspace] = useState('all');
  const [showEmpty, setShowEmpty] = useState(false);
  const [autoLive, setAutoLive] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [toast, setToast] = useState<{ color: string; text: string } | null>(null);

  // Task Detail Drawer
  const [selectedTask, setSelectedTask] = useState<any>(null);
  const [taskDetail, setTaskDetail] = useState<any>(null);
  const [relayPack, setRelayPack] = useState<any>(null);
  const [busyAction, setBusyAction] = useState<string | null>(null);

  // Create Task Drawer
  const [createOpen, setCreateOpen] = useState(false);
  const [createForm, setCreateForm] = useState({
    workspacePath: '', title: '', role: 'backend', risk: 'low',
    workflowMode: 'standard', allow: 'src/**, test/**', verify: 'npm test', goal: '', enqueueNightly: false,
  });

  // Nightly Queue Drawer & Live Subagents Timeline
  const [nightlyOpen, setNightlyOpen] = useState(false);
  const [expandedRun, setExpandedRun] = useState<Record<string, boolean>>({});

  const scrollerRef = useRef<HTMLDivElement | null>(null);

  const flash = (text: string, color: string = COLORS.ok) => {
    setToast({ text, color });
    setTimeout(() => setToast((cur) => (cur?.text === text ? null : cur)), 3500);
  };

  const load = useCallback(async (force = false) => {
    try {
      const res = await apiGet(`/board${force ? '?refresh=1' : ''}`);
      setData(res);
      setError(null);
    } catch (e: any) {
      setError(e.message);
    }
  }, []);

  useEffect(() => { void load(false); }, [load]);
  useEffect(() => { register?.('board', () => load(true)); }, [register, load]);

  // Dynamic live polling: 2.5s when any headless subagent is actively running, 5s otherwise
  const hasRunningWorker = Boolean((data?.liveRuns || []).some((r: any) => r.status === 'running'));
  useEffect(() => {
    if (!autoLive) return;
    const ms = hasRunningWorker ? 2500 : 5000;
    const id = setInterval(() => {
      if (typeof document !== 'undefined' && document.hidden) return;
      void load(hasRunningWorker);
    }, ms);
    return () => clearInterval(id);
  }, [autoLive, hasRunningWorker, load]);

  const stopLiveRun = async (runId: string) => {
    setBusyAction(`kill:${runId}`);
    try {
      const res = await apiPost('/runs/kill', { id: runId });
      flash(res.message || '已停止子代理', COLORS.warn);
      await load(true);
    } catch (e: any) {
      flash(`停止失败：${e.message}`, COLORS.danger);
    } finally {
      setBusyAction(null);
    }
  };

  const openTask = async (task: any) => {
    setSelectedTask(task);
    setTaskDetail(null);
    setRelayPack(null);
    try {
      const q = new URLSearchParams({ workspace: task.workspacePath, id: task.id });
      const res = await apiGet(`/board/task?${q.toString()}`);
      setTaskDetail(res.detail);
    } catch (e: any) {
      flash(`读取详情失败：${e.message}`, COLORS.danger);
    }
  };

  const fetchAndCopyRelay = async (wsPath: string, taskId: string) => {
    setBusyAction(`relay:${taskId}`);
    try {
      const q = new URLSearchParams({ workspace: wsPath, id: taskId });
      const res = await apiGet(`/board/relay?${q.toString()}`);
      setRelayPack(res.relay);
      if (navigator?.clipboard?.writeText) {
        await navigator.clipboard.writeText(res.relay.prompt);
        flash(`已复制 ${taskId} 干净接力包（~${res.relay.estimatedTokens} tokens）到剪贴板！`);
      } else {
        flash(`已生成 ${taskId} 干净接力包，可在下方抽屉复制。`);
      }
    } catch (e: any) {
      flash(`生成接力包失败：${e.message}`, COLORS.danger);
    } finally {
      setBusyAction(null);
    }
  };

  const doMerge = async (wsPath: string, taskId: string) => {
    setBusyAction(`merge:${taskId}`);
    try {
      const res = await apiPost('/board/merge', { workspacePath: wsPath, taskId });
      flash(res.message || `已合并 ${taskId}`);
      setSelectedTask(null);
      await load(true);
    } catch (e: any) {
      flash(`合并失败：${e.message}`, COLORS.danger);
    } finally {
      setBusyAction(null);
    }
  };

  const doHandoff = async (wsPath: string, wsTitle: string) => {
    setBusyAction(`handoff:${wsTitle}`);
    try {
      const res = await apiPost('/board/handoff', { workspacePath: wsPath });
      flash(`已为 ${wsTitle} 生成最新交接快照 (${res.file.split(/[\\/]/).slice(-2).join('/')})`);
      await load(true);
    } catch (e: any) {
      flash(`交接快照失败：${e.message}`, COLORS.danger);
    } finally {
      setBusyAction(null);
    }
  };

  const toggleNightlyTask = async (task: any) => {
    setBusyAction(`nightly:${task.id}`);
    try {
      if (task.nightly?.status === 'queued') {
        await apiPost('/nightly/remove', { id: task.nightly.id, workspacePath: task.workspacePath, taskId: task.id });
        flash(`已将 ${task.id} 移出夜间队列`);
      } else {
        await apiPost('/nightly/enqueue', {
          workspacePath: task.workspacePath, workspaceTitle: task.workspace,
          taskId: task.id, title: task.title, role: task.role || 'backend',
        });
        flash(`已将 ${task.id} 加入夜间空闲队列`);
      }
      await load(true);
    } catch (e: any) {
      flash(e.message, COLORS.danger);
    } finally {
      setBusyAction(null);
    }
  };

  const submitCreateTask = async () => {
    if (!createForm.workspacePath || !createForm.title.trim()) return;
    setBusyAction('create');
    try {
      const ws = (data?.projectPulses || []).find((p: any) => p.path === createForm.workspacePath);
      const res = await apiPost('/board/create', {
        workspacePath: createForm.workspacePath,
        workspaceTitle: ws?.title || '',
        title: createForm.title.trim(),
        role: createForm.role,
        risk: createForm.risk,
        workflowMode: createForm.workflowMode,
        allow: createForm.allow.split(',').map((s) => s.trim()).filter(Boolean),
        verify: createForm.verify.split(',').map((s) => s.trim()).filter(Boolean),
        goal: createForm.goal.trim(),
        enqueueNightly: createForm.enqueueNightly,
      });
      flash(`已创建任务单 ${res.task.id}${createForm.enqueueNightly ? ' 并加入夜间队列' : ''}`);
      setCreateOpen(false);
      setCreateForm((f) => ({ ...f, title: '', goal: '', enqueueNightly: false }));
      await load(true);
    } catch (e: any) {
      flash(e.message, COLORS.danger);
    } finally {
      setBusyAction(null);
    }
  };

  const toggleNightlyEnabled = async (enabled: boolean) => {
    try {
      await apiPost('/policy/save', { nightly: { ...(data?.nightlyPolicy || {}), enabled } });
      flash(enabled ? '已开启夜间空闲窗口自动执行' : '已暂停夜间自动执行');
      await load(true);
    } catch (e: any) {
      flash(e.message, COLORS.danger);
    }
  };

  const runNightlyNow = async () => {
    setBusyAction('nightly-run');
    try {
      const res = await apiPost('/nightly/run', {});
      flash(res.started ? `已启动后台执行 ${res.job?.taskId}` : (res.reason || '无法启动'), res.started ? COLORS.ok : COLORS.warn);
      await load(true);
    } catch (e: any) {
      flash(e.message, COLORS.danger);
    } finally {
      setBusyAction(null);
    }
  };

  if (error && !data) return <div style={{ ...S.card, color: COLORS.danger }}>{error}</div>;
  if (!data) return <div style={{ padding: 36, textAlign: 'center', color: SURFACE.subtleText }}>正在扫描全部项目实时状态…</div>;

  const pulses: any[] = data.projectPulses || [];
  const needsMe: any[] = (data.needsMe || []).filter((n: any) => workspace === 'all' || n.workspace === workspace);
  const liveRuns: any[] = (data.liveRuns || []).filter((r: any) => workspace === 'all' || r.workspaceTitle === workspace);
  const activeRunCount = liveRuns.filter((r: any) => r.status === 'running').length;
  const nightlyQueue: any[] = data.nightlyQueue || [];
  const queuedCount = nightlyQueue.filter((j) => j.status === 'queued' || j.status === 'running').length;

  const columns = (data.columns || []).map((col: any) => ({
    ...col,
    tasks: workspace === 'all' ? col.tasks : col.tasks.filter((t: any) => t.workspace === workspace),
  }));
  const emptyCount = columns.filter((c: any) => !c.tasks.length).length;
  const visibleCols = showEmpty ? columns : columns.filter((c: any) => c.tasks.length > 0);
  const scrollBy = (dx: number) => scrollerRef.current?.scrollBy?.({ left: dx, behavior: 'smooth' });

  const openCreateFor = (wsPath?: string) => {
    setCreateForm((f) => ({ ...f, workspacePath: wsPath || pulses[0]?.path || '' }));
    setCreateOpen(true);
  };

  return (
    <div style={{ display: 'flex', flexDirection: 'column', gap: 18 }}>
      {/* Live Status & Action Top Bar */}
      <div style={S.between}>
        <div style={S.row}>
          <Pill color={autoLive ? COLORS.ok : COLORS.muted} dot>
            {autoLive ? (hasRunningWorker ? '实时直播中 (2.5s)' : '实时同步中 (5s)') : '已暂停自动同步'}
          </Pill>
          <button type="button" onClick={() => setAutoLive((v) => !v)} style={{ ...S.btn, height: 26, fontSize: 11.5 }}>
            {autoLive ? '暂停' : '恢复'}
          </button>
          <span style={{ fontSize: 11.5, color: SURFACE.faintText }}>更新于 {fmtShortTime(data.generatedAt)}</span>
          {toast && <Pill color={toast.color}>{toast.text}</Pill>}
        </div>
        <div style={S.row}>
          <button type="button" onClick={() => setNightlyOpen(true)} style={S.btn}>
            🌙 夜间队列 ({queuedCount})
          </button>
          <button type="button" onClick={() => openCreateFor()} style={{ ...S.btn, ...S.btnPrimary }}>
            + 新建任务
          </button>
        </div>
      </div>

      {/* Section 0: Live Subagent Workers (Antigravity / Headless / Nightly) */}
      {liveRuns.length > 0 && (
        <div style={{
          ...S.card,
          borderColor: activeRunCount ? tint(COLORS.ok, 45) : SURFACE.border,
          background: activeRunCount ? tint(COLORS.ok, 4) : SURFACE.card,
        }}>
          <div style={{ ...S.between, marginBottom: 10 }}>
            <div style={S.row}>
              <strong style={{ fontSize: 13.5 }}>🟢 Subagent 实时动态（Live Workers）</strong>
              <Pill color={activeRunCount ? COLORS.ok : COLORS.muted} dot>
                {activeRunCount ? `${activeRunCount} 个正在干活` : `近 2 小时 ${liveRuns.length} 条记录`}
              </Pill>
            </div>
            <span style={{ fontSize: 11.5, color: SURFACE.subtleText }}>Antigravity 指挥与夜间队列任务实时流式直播</span>
          </div>
          <div style={{ display: 'flex', flexDirection: 'column', gap: 8 }}>
            {liveRuns.slice(0, 6).map((r: any) => {
              const running = r.status === 'running';
              const stColor = running ? COLORS.ok : r.status === 'done' ? COLORS.info : r.status === 'stopped' ? COLORS.warn : COLORS.danger;
              const stLabel = running ? '运行中' : r.status === 'done' ? '已完成' : r.status === 'stopped' ? '已停止' : '异常退出';
              const open = expandedRun[r.id] ?? running;
              return (
                <div key={r.id} style={{
                  padding: '9px 12px', borderRadius: 9,
                  background: SURFACE.elevated,
                  border: `1px solid ${running ? tint(COLORS.ok, 38) : SURFACE.border}`,
                }}>
                  <div style={S.between}>
                    <div style={{ ...S.row, gap: 7, flexWrap: 'wrap' }}>
                      <Pill color={stColor} dot>{stLabel}</Pill>
                      <Pill color={COLORS.violet}>{r.source === 'nightly' ? '夜间队列' : 'Antigravity'}</Pill>
                      <strong style={{ fontSize: 12.5 }}>{r.workspaceTitle}</strong>
                      {r.taskId && <Pill color={COLORS.info}>{r.taskId}</Pill>}
                      <Pill color={COLORS.muted}>{r.role}</Pill>
                      <span style={{ fontSize: 11.5, color: SURFACE.subtleText, ...S.num }}>
                        第 {r.step || 0} 步{r.promptTokens ? ` · ${fmtTokens(r.promptTokens)}` : ''}
                      </span>
                      <span style={{ fontSize: 12, fontFamily: 'monospace', color: running ? COLORS.ok : SURFACE.subtleText }}>
                        ▸ {r.currentAction}
                      </span>
                    </div>
                    <div style={S.row}>
                      <button
                        type="button"
                        onClick={() => setExpandedRun((prev) => ({ ...prev, [r.id]: !open }))}
                        style={{ ...S.btn, height: 24, fontSize: 11, padding: '0 8px' }}
                      >
                        {open ? '收起轨迹' : `轨迹 (${(r.recentEvents || []).length})`}
                      </button>
                      {running && (
                        <button
                          type="button"
                          disabled={busyAction === `kill:${r.id}`}
                          onClick={() => void stopLiveRun(r.id)}
                          style={{ ...S.btn, ...S.btnDanger, height: 24, fontSize: 11, padding: '0 8px' }}
                        >
                          ⏹ 停止
                        </button>
                      )}
                    </div>
                  </div>
                  {open && (r.recentEvents || []).length > 0 && (
                    <div style={{
                      marginTop: 8, paddingTop: 8, borderTop: `1px dashed ${SURFACE.border}`,
                      display: 'flex', flexDirection: 'column', gap: 3, maxHeight: 160, overflowY: 'auto',
                      fontFamily: 'monospace', fontSize: 11.5,
                    }}>
                      {[...(r.recentEvents || [])].reverse().map((ev: any, idx: number) => (
                        <div key={idx} style={{ display: 'flex', gap: 8, color: idx === 0 && running ? 'inherit' : SURFACE.subtleText }}>
                          <span style={{ color: SURFACE.faintText, flexShrink: 0 }}>{fmtShortTime(ev.at)}</span>
                          <span style={{ color: COLORS.info, flexShrink: 0 }}>#{ev.step || 0}</span>
                          <span style={{ overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>{ev.text}</span>
                        </div>
                      ))}
                    </div>
                  )}
                </div>
              );
            })}
          </div>
        </div>
      )}

      {/* Section 1: Needs Me Action Inbox */}
      <div style={{
        ...S.card,
        borderColor: needsMe.length ? tint(COLORS.warn, 40) : tint(COLORS.ok, 30),
        background: needsMe.length ? tint(COLORS.warn, 4) : tint(COLORS.ok, 4),
      }}>
        <div style={{ ...S.between, marginBottom: needsMe.length ? 10 : 0 }}>
          <div style={S.row}>
            <strong style={{ fontSize: 13.5 }}>🔥 待我处理（Needs Me）</strong>
            <Pill color={needsMe.length ? COLORS.warn : COLORS.ok}>
              {needsMe.length ? `${needsMe.length} 项等你决策` : '全部顺畅，无需介入'}
            </Pill>
          </div>
          <span style={{ fontSize: 11.5, color: SURFACE.subtleText }}>聚焦受阻、待合并、返工与未提交改动</span>
        </div>
        {needsMe.length > 0 && (
          <div style={{ display: 'flex', flexDirection: 'column', gap: 7 }}>
            {needsMe.slice(0, 8).map((item, idx) => {
              const badge = NEEDS_BADGE[item.kind] || { label: item.kind, color: COLORS.muted };
              return (
                <div key={`${item.workspace}-${item.taskId || idx}`} style={{
                  ...S.between, padding: '8px 12px', borderRadius: 9,
                  background: SURFACE.elevated, border: `1px solid ${SURFACE.border}`,
                }}>
                  <div style={{ ...S.row, gap: 8 }}>
                    <Pill color={badge.color} dot>{badge.label}</Pill>
                    <Pill color={COLORS.muted}>{item.workspace}</Pill>
                    {item.taskId && <strong style={{ fontSize: 12, color: badge.color }}>{item.taskId}</strong>}
                    <span style={{ fontWeight: 550, fontSize: 12.5 }}>{item.title}</span>
                    <span style={{ fontSize: 11.5, color: SURFACE.subtleText }}>— {item.hint}</span>
                  </div>
                  <div style={S.row}>
                    {item.kind === 'merge' && item.taskId && (
                      <button
                        type="button"
                        disabled={busyAction === `merge:${item.taskId}`}
                        onClick={() => void doMerge(item.workspacePath, item.taskId)}
                        style={{ ...S.btn, height: 26, fontSize: 11.5, borderColor: tint(COLORS.ok, 50), color: COLORS.ok }}
                      >
                        一键合并
                      </button>
                    )}
                    {(item.kind === 'rework' || item.kind === 'blocked') && item.taskId && (
                      <button
                        type="button"
                        disabled={busyAction === `relay:${item.taskId}`}
                        onClick={() => void fetchAndCopyRelay(item.workspacePath, item.taskId)}
                        style={{ ...S.btn, height: 26, fontSize: 11.5 }}
                      >
                        复制干净接力包
                      </button>
                    )}
                    {item.kind === 'dirty' && (
                      <button
                        type="button"
                        onClick={() => void doHandoff(item.workspacePath, item.workspace)}
                        style={{ ...S.btn, height: 26, fontSize: 11.5 }}
                      >
                        ⚡ 生成交接快照
                      </button>
                    )}
                    {item.taskId && (
                      <button
                        type="button"
                        onClick={() => {
                          const found = columns.flatMap((c: any) => c.tasks).find((t: any) => t.id === item.taskId && t.workspace === item.workspace);
                          if (found) void openTask(found);
                        }}
                        style={{ ...S.btn, height: 26, fontSize: 11.5 }}
                      >
                        详情
                      </button>
                    )}
                  </div>
                </div>
              );
            })}
          </div>
        )}
      </div>

      {/* Section 2: Multi-Project Pulse Grid (Know where every project stands & what's next!) */}
      <div>
        <div style={{ ...S.between, marginBottom: 10 }}>
          <strong style={{ fontSize: 14 }}>📊 项目推进全景 ({pulses.length})</strong>
          <div style={S.row}>
            <button type="button" onClick={() => setWorkspace('all')} style={{ ...S.btn, height: 26, fontSize: 11.5, ...(workspace === 'all' ? S.btnPrimary : null) }}>
              全部项目
            </button>
            {pulses.map((p) => (
              <button key={p.title} type="button" onClick={() => setWorkspace(p.title)} style={{ ...S.btn, height: 26, fontSize: 11.5, ...(workspace === p.title ? S.btnPrimary : null) }}>
                {p.title}
              </button>
            ))}
          </div>
        </div>

        <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(320px, 1fr))', gap: 14 }}>
          {pulses.filter((p) => workspace === 'all' || p.title === workspace).map((p) => {
            const pct = p.taskCounts.total > 0 ? Math.round((p.taskCounts.done / p.taskCounts.total) * 100) : null;
            const hasLive = p.activeSessions?.length > 0;
            return (
              <div key={p.path} style={{
                ...S.card,
                display: 'flex', flexDirection: 'column', gap: 10,
                borderColor: hasLive ? tint(COLORS.ok, 45) : SURFACE.border,
              }}>
                <div style={S.between}>
                  <div style={S.row}>
                    <strong style={{ fontSize: 14.5 }}>{p.title}</strong>
                    {p.branch && <Pill color={COLORS.info}>{p.branch}</Pill>}
                    <Pill color={p.workflowMode === 'fast' ? COLORS.ok : p.workflowMode === 'strict' ? COLORS.violet : COLORS.muted}>
                      {p.workflowMode}
                    </Pill>
                    {hasLive && <Pill color={COLORS.ok} dot>活跃 {p.activeSessions.length}</Pill>}
                    {p.dirtyCount > 0 && <Pill color={COLORS.warn}>{p.dirtyCount} 未提交</Pill>}
                  </div>
                  <span style={{ fontSize: 11.5, color: SURFACE.subtleText, ...S.num }}>
                    7d: {fmtTokens(p.tokens7d)} ({fmtCost(p.cost7d)})
                  </span>
                </div>

                {/* Progress bar */}
                {pct !== null && (
                  <div style={{ display: 'flex', alignItems: 'center', gap: 8, fontSize: 11.5 }}>
                    <div style={{ flex: 1, height: 6, borderRadius: 999, background: 'color-mix(in srgb, currentColor 10%, transparent)', overflow: 'hidden' }}>
                      <div style={{ width: `${pct}%`, height: '100%', borderRadius: 999, background: `linear-gradient(90deg, ${COLORS.info}, ${COLORS.ok})` }} />
                    </div>
                    <span style={{ color: SURFACE.subtleText, ...S.num }}>
                      完成 {p.taskCounts.done}/{p.taskCounts.total} ({pct}%)
                    </span>
                  </div>
                )}

                {/* Next Action Highlight */}
                <div style={{
                  padding: '8px 10px', borderRadius: 8,
                  background: tint(COLORS.info, 8), border: `1px solid ${tint(COLORS.info, 22)}`,
                  fontSize: 12,
                }}>
                  <span style={{ fontWeight: 650, color: COLORS.info }}>下一步：</span>
                  <span>{p.nextAction}</span>
                </div>

                {/* Recent 3 Git Commits */}
                {p.recentCommits?.length > 0 && (
                  <div style={{ display: 'flex', flexDirection: 'column', gap: 3, fontSize: 11.5, color: SURFACE.subtleText }}>
                    {p.recentCommits.map((c: any) => (
                      <div key={c.hash} style={{ display: 'flex', gap: 6, alignItems: 'baseline', overflow: 'hidden' }}>
                        <code style={{ fontSize: 11, color: COLORS.violet, flexShrink: 0 }}>{c.hash}</code>
                        <span style={{ overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap', flex: 1 }}>{c.subject}</span>
                        <span style={{ fontSize: 10.5, color: SURFACE.faintText, flexShrink: 0 }}>{c.relTime}</span>
                      </div>
                    ))}
                  </div>
                )}

                {/* Quick Project Actions */}
                <div style={{ ...S.between, paddingTop: 6, borderTop: `1px dashed ${SURFACE.border}` }}>
                  <span style={{ fontSize: 11, color: SURFACE.faintText }}>
                    {p.statusDoc?.hasStatusDoc ? `STATUS.md ${fmtShortTime(p.statusDoc.updatedAt)}` : '尚无 docs/STATUS.md'}
                  </span>
                  <div style={S.row}>
                    <button
                      type="button"
                      disabled={busyAction === `handoff:${p.title}`}
                      onClick={() => void doHandoff(p.path, p.title)}
                      style={{ ...S.btn, height: 25, fontSize: 11.5, padding: '0 8px' }}
                    >
                      ⚡ 写交接快照
                    </button>
                    <button
                      type="button"
                      onClick={() => openCreateFor(p.path)}
                      style={{ ...S.btn, height: 25, fontSize: 11.5, padding: '0 8px' }}
                    >
                      + 任务
                    </button>
                  </div>
                </div>
              </div>
            );
          })}
        </div>
      </div>

      {/* Section 3: Actionable Task Board */}
      <div>
        <div style={{ ...S.between, marginBottom: 10 }}>
          <strong style={{ fontSize: 14 }}>📋 任务推进看板（点击卡片查看 diff / 复制接力包 / 合并）</strong>
          <div style={S.row}>
            {emptyCount > 0 && (
              <button type="button" onClick={() => setShowEmpty((v) => !v)} style={{ ...S.btn, height: 26, fontSize: 11.5 }}>
                {showEmpty ? '隐藏空列' : `显示 ${emptyCount} 个空列`}
              </button>
            )}
            <button type="button" onClick={() => scrollBy(-300)} style={{ ...S.btn, height: 26, padding: '0 9px' }}>←</button>
            <button type="button" onClick={() => scrollBy(300)} style={{ ...S.btn, height: 26, padding: '0 9px' }}>→</button>
          </div>
        </div>

        {!visibleCols.length ? (
          <div style={{ ...S.card, textAlign: 'center', padding: 34, color: SURFACE.subtleText }}>
            当前筛选下暂无任务单，点击右上角「+ 新建任务」即可规划并追踪。
          </div>
        ) : (
          <div ref={scrollerRef} style={{ display: 'flex', gap: 14, overflowX: 'auto', paddingBottom: 10, alignItems: 'flex-start' }}>
            {visibleCols.map((col: any) => {
              const accent = COL_ACCENT[col.key] || COLORS.muted;
              return (
                <div key={col.key} style={{ flex: '0 0 272px', background: SURFACE.card, border: `1px solid ${SURFACE.border}`, borderRadius: 12, padding: 12 }}>
                  <div style={{ ...S.between, marginBottom: 10, paddingBottom: 8, borderBottom: `2px solid ${tint(accent, 45)}` }}>
                    <strong style={{ fontSize: 13 }}>{col.label}</strong>
                    <Pill color={accent}>{String(col.tasks.length)}</Pill>
                  </div>
                  <div style={{ display: 'flex', flexDirection: 'column', gap: 9 }}>
                    {col.tasks.map((t: any) => {
                      const pct = t.acceptance?.total ? Math.round((t.acceptance.done / t.acceptance.total) * 100) : null;
                      const highCost = (t.usage?.totalTokens || 0) >= 20_000_000;
                      return (
                        <div
                          key={`${t.workspace}|${t.id}`}
                          onClick={() => void openTask(t)}
                          style={{
                            padding: '10px 11px', borderRadius: 9, cursor: 'pointer',
                            background: SURFACE.elevated,
                            border: `1px solid ${t.needsCleanRelay ? tint(COLORS.warn, 45) : SURFACE.border}`,
                            display: 'flex', flexDirection: 'column', gap: 7,
                          }}
                        >
                          <div style={S.between}>
                            <span style={{ fontSize: 11.5, fontWeight: 700, color: accent }}>{t.id}</span>
                            <Pill color={COLORS.muted}>{t.workspace}</Pill>
                          </div>
                          <div style={{ fontSize: 12.5, fontWeight: 550, lineHeight: 1.4 }}>{t.title}</div>
                          {t.shortStat && <div style={{ fontSize: 11, color: SURFACE.faintText, fontFamily: 'monospace' }}>{t.shortStat}</div>}
                          {pct !== null && (
                            <div style={{ display: 'flex', alignItems: 'center', gap: 6, fontSize: 11, color: SURFACE.subtleText }}>
                              <div style={{ flex: 1, height: 4, borderRadius: 999, background: 'color-mix(in srgb, currentColor 10%, transparent)', overflow: 'hidden' }}>
                                <div style={{ width: `${pct}%`, height: '100%', background: COLORS.ok }} />
                              </div>
                              <span style={S.num}>{t.acceptance.done}/{t.acceptance.total}</span>
                            </div>
                          )}
                          <div style={{ display: 'flex', gap: 5, flexWrap: 'wrap' }}>
                            {t.role && <Pill color={COLORS.info}>{t.role}</Pill>}
                            {t.nightly && <Pill color={COLORS.violet}>🌙 {t.nightly.status}</Pill>}
                            {t.needsCleanRelay && <Pill color={COLORS.warn}>建议干净接力</Pill>}
                            {t.usage && (
                              <Pill color={highCost ? COLORS.danger : COLORS.violet}>
                                {fmtTokens(t.usage.totalTokens)} · {t.usage.steps}步
                              </Pill>
                            )}
                          </div>
                        </div>
                      );
                    })}
                  </div>
                </div>
              );
            })}
          </div>
        )}
      </div>

      {/* Drawer 1: Task Detail, Live Diff, Clean Relay & One-Click Merge */}
      <Drawer open={Boolean(selectedTask)} title={selectedTask ? `${selectedTask.id} · ${selectedTask.title}` : ''} onClose={() => setSelectedTask(null)}>
        {selectedTask && (
          <div style={{ display: 'flex', flexDirection: 'column', gap: 14 }}>
            <div style={S.row}>
              <Pill color={COL_ACCENT[selectedTask.status] || COLORS.muted}>{selectedTask.status}</Pill>
              <Pill color={COLORS.info}>{selectedTask.workspace}</Pill>
              <Pill color={COLORS.muted}>{selectedTask.role}</Pill>
              {selectedTask.usage && <Pill color={COLORS.violet}>{fmtTokens(selectedTask.usage.totalTokens)} · {fmtCost(selectedTask.usage.equivalentCost)}</Pill>}
            </div>

            <div style={{ display: 'flex', gap: 8, flexWrap: 'wrap' }}>
              <button
                type="button"
                disabled={busyAction === `relay:${selectedTask.id}`}
                onClick={() => void fetchAndCopyRelay(selectedTask.workspacePath, selectedTask.id)}
                style={{ ...S.btn, ...S.btnPrimary }}
              >
                ⚡ 复制干净接力包
              </button>
              <button
                type="button"
                disabled={busyAction === `nightly:${selectedTask.id}`}
                onClick={() => void toggleNightlyTask(selectedTask)}
                style={S.btn}
              >
                {selectedTask.nightly?.status === 'queued' ? '移出夜间队列' : '🌙 加入夜间队列'}
              </button>
              {selectedTask.branch && !selectedTask.merged && (
                <button
                  type="button"
                  disabled={busyAction === `merge:${selectedTask.id}`}
                  onClick={() => void doMerge(selectedTask.workspacePath, selectedTask.id)}
                  style={{ ...S.btn, borderColor: tint(COLORS.ok, 50), color: COLORS.ok }}
                >
                  ✓ 一键合并到 main
                </button>
              )}
            </div>

            {relayPack && (
              <div style={{ ...S.card, padding: 12, borderColor: tint(COLORS.ok, 40) }}>
                <div style={{ ...S.between, marginBottom: 6 }}>
                  <strong style={{ fontSize: 12, color: COLORS.ok }}>干净接力 Prompt（约 {relayPack.estimatedTokens} tokens）</strong>
                </div>
                <pre style={{ margin: 0, fontSize: 11, whiteSpace: 'pre-wrap', maxHeight: 160, overflowY: 'auto', color: SURFACE.subtleText }}>
                  {relayPack.prompt}
                </pre>
              </div>
            )}

            {taskDetail?.diffStat && (
              <div style={{ ...S.card, padding: 12 }}>
                <strong style={{ fontSize: 12 }}>分支变更统计（git diff --stat）</strong>
                <pre style={{ margin: '6px 0 0', fontSize: 11, whiteSpace: 'pre-wrap', color: SURFACE.subtleText }}>{taskDetail.diffStat}</pre>
              </div>
            )}

            {taskDetail?.reviewMarkdown && (
              <div style={{ ...S.card, padding: 12 }}>
                <strong style={{ fontSize: 12 }}>异厂评审结论</strong>
                <pre style={{ margin: '6px 0 0', fontSize: 11.5, whiteSpace: 'pre-wrap', maxHeight: 160, overflowY: 'auto', color: SURFACE.subtleText }}>{taskDetail.reviewMarkdown}</pre>
              </div>
            )}

            {taskDetail?.receiptMarkdown && (
              <div style={{ ...S.card, padding: 12 }}>
                <strong style={{ fontSize: 12 }}>工程师交付回执</strong>
                <pre style={{ margin: '6px 0 0', fontSize: 11.5, whiteSpace: 'pre-wrap', maxHeight: 160, overflowY: 'auto', color: SURFACE.subtleText }}>{taskDetail.receiptMarkdown}</pre>
              </div>
            )}

            {taskDetail?.taskMarkdown && (
              <div style={{ ...S.card, padding: 12 }}>
                <strong style={{ fontSize: 12 }}>任务单原文</strong>
                <pre style={{ margin: '6px 0 0', fontSize: 11.5, whiteSpace: 'pre-wrap', maxHeight: 200, overflowY: 'auto', color: SURFACE.subtleText }}>{taskDetail.taskMarkdown}</pre>
              </div>
            )}
          </div>
        )}
      </Drawer>

      {/* Drawer 2: Create New Task */}
      <Drawer open={createOpen} title="新建任务单" onClose={() => setCreateOpen(false)}>
        <div style={{ display: 'flex', flexDirection: 'column', gap: 12 }}>
          <label style={{ display: 'flex', flexDirection: 'column', gap: 4 }}>
            <span style={{ fontSize: 11.5, color: SURFACE.subtleText }}>目标项目</span>
            <select value={createForm.workspacePath} onChange={(e) => setCreateForm((f) => ({ ...f, workspacePath: e.target.value }))} style={{ ...S.select, width: '100%' }}>
              {pulses.map((p) => <option key={p.path} value={p.path}>{p.title} ({p.branch || 'no-git'})</option>)}
            </select>
          </label>
          <label style={{ display: 'flex', flexDirection: 'column', gap: 4 }}>
            <span style={{ fontSize: 11.5, color: SURFACE.subtleText }}>任务标题</span>
            <input value={createForm.title} placeholder="一句话说清要做什么" onChange={(e) => setCreateForm((f) => ({ ...f, title: e.target.value }))} style={{ ...S.input, width: '100%' }} />
          </label>
          <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr', gap: 10 }}>
            <label style={{ display: 'flex', flexDirection: 'column', gap: 4 }}>
              <span style={{ fontSize: 11.5, color: SURFACE.subtleText }}>执行角色</span>
              <select value={createForm.role} onChange={(e) => setCreateForm((f) => ({ ...f, role: e.target.value }))} style={{ ...S.select, width: '100%' }}>
                <option value="backend">backend（后端）</option>
                <option value="frontend">frontend（前端）</option>
                <option value="backend_senior">backend_senior（资深后端）</option>
                <option value="scout">scout（只读侦察）</option>
              </select>
            </label>
            <label style={{ display: 'flex', flexDirection: 'column', gap: 4 }}>
              <span style={{ fontSize: 11.5, color: SURFACE.subtleText }}>工作流档位</span>
              <select value={createForm.workflowMode} onChange={(e) => setCreateForm((f) => ({ ...f, workflowMode: e.target.value }))} style={{ ...S.select, width: '100%' }}>
                <option value="fast">⚡ Fast（极速免审）</option>
                <option value="standard">🛠️ Standard（标准）</option>
                <option value="strict">🛡️ Strict（严格异厂审）</option>
              </select>
            </label>
          </div>
          <label style={{ display: 'flex', flexDirection: 'column', gap: 4 }}>
            <span style={{ fontSize: 11.5, color: SURFACE.subtleText }}>允许修改范围 (allow，逗号分隔)</span>
            <input value={createForm.allow} onChange={(e) => setCreateForm((f) => ({ ...f, allow: e.target.value }))} style={{ ...S.input, width: '100%' }} />
          </label>
          <label style={{ display: 'flex', flexDirection: 'column', gap: 4 }}>
            <span style={{ fontSize: 11.5, color: SURFACE.subtleText }}>验收命令 (verify，逗号分隔)</span>
            <input value={createForm.verify} onChange={(e) => setCreateForm((f) => ({ ...f, verify: e.target.value }))} style={{ ...S.input, width: '100%' }} />
          </label>
          <label style={{ display: 'flex', flexDirection: 'column', gap: 4 }}>
            <span style={{ fontSize: 11.5, color: SURFACE.subtleText }}>补充目标说明（可选）</span>
            <textarea rows={3} value={createForm.goal} onChange={(e) => setCreateForm((f) => ({ ...f, goal: e.target.value }))} style={{ ...S.input, height: 'auto', padding: 8, width: '100%', fontFamily: 'inherit' }} />
          </label>
          <label style={{ display: 'inline-flex', alignItems: 'center', gap: 8, fontSize: 12.5, cursor: 'pointer' }}>
            <input type="checkbox" checked={createForm.enqueueNightly} onChange={(e) => setCreateForm((f) => ({ ...f, enqueueNightly: e.target.checked }))} />
            同时加入 🌙 夜间空闲窗口自动执行队列
          </label>
          <button type="button" disabled={busyAction === 'create' || !createForm.title.trim()} onClick={() => void submitCreateTask()} style={{ ...S.btn, ...S.btnPrimary, marginTop: 6 }}>
            {busyAction === 'create' ? '创建中…' : '创建任务单'}
          </button>
        </div>
      </Drawer>

      {/* Drawer 3: Nightly Idle-Window Batch Queue */}
      <Drawer open={nightlyOpen} title="🌙 夜间空闲窗口批处理队列" onClose={() => setNightlyOpen(false)}>
        <div style={{ display: 'flex', flexDirection: 'column', gap: 14 }}>
          <div style={{ ...S.card, padding: 12, display: 'flex', flexDirection: 'column', gap: 8 }}>
            <div style={S.between}>
              <strong style={{ fontSize: 13 }}>自动夜间调度 ({data.nightlyPolicy?.startHour ?? 0}:00 – {data.nightlyPolicy?.endHour ?? 8}:00)</strong>
              <button
                type="button"
                onClick={() => void toggleNightlyEnabled(!data.nightlyPolicy?.enabled)}
                style={data.nightlyPolicy?.enabled ? { ...S.btn, ...S.btnDanger, height: 26 } : { ...S.btn, ...S.btnPrimary, height: 26 }}
              >
                {data.nightlyPolicy?.enabled ? '停用自动调度' : '开启自动调度'}
              </button>
            </div>
            <div style={{ fontSize: 12, color: SURFACE.subtleText }}>
              当处于夜间时间窗且任一订阅池余量 ≥ {Math.round((data.nightlyPolicy?.minPoolRemaining ?? 0.35) * 100)}% 时，自动用空闲额度无头执行排队任务，结果保留在独立分支待早晨合并。
            </div>
            <button type="button" disabled={busyAction === 'nightly-run' || !queuedCount} onClick={() => void runNightlyNow()} style={S.btn}>
              {busyAction === 'nightly-run' ? '启动中…' : '▶ 立即执行队首任务'}
            </button>
          </div>

          {!nightlyQueue.length ? (
            <div style={{ textAlign: 'center', padding: 28, color: SURFACE.faintText }}>
              队列为空。点击看板任意任务卡或在「+ 新建任务」中勾选即可入队。
            </div>
          ) : (
            nightlyQueue.map((j) => (
              <div key={j.id} style={{ ...S.card, padding: 11, display: 'flex', flexDirection: 'column', gap: 6 }}>
                <div style={S.between}>
                  <div style={S.row}>
                    <Pill color={j.status === 'done' ? COLORS.ok : j.status === 'failed' ? COLORS.danger : j.status === 'running' ? COLORS.info : COLORS.violet}>
                      {j.status}
                    </Pill>
                    <strong>{j.taskId}</strong>
                    <span style={{ fontSize: 12 }}>{j.title}</span>
                  </div>
                  <button
                    type="button"
                    onClick={() => void apiPost('/nightly/remove', { id: j.id }).then(() => load(true))}
                    style={{ ...S.btn, height: 24, padding: '0 8px', fontSize: 11 }}
                  >
                    移除
                  </button>
                </div>
                <div style={{ fontSize: 11, color: SURFACE.faintText }}>{j.workspaceTitle} · 角色 {j.role}</div>
                {j.summary && <pre style={{ margin: 0, fontSize: 11, whiteSpace: 'pre-wrap', color: SURFACE.subtleText }}>{j.summary}</pre>}
              </div>
            ))
          )}
        </div>
      </Drawer>
    </div>
  );
}

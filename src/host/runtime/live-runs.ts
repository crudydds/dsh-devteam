// Real-Time Live Subagent Run Tracker & NDJSON Stream Parser.
//
// Bridges `dsh --profile headless --json` (invoked by Antigravity's `dsh-devteam` skill or
// DevTeam's Nightly Queue) directly into `~/.dsh/devteam/live-runs.json`, giving:
//   1. Real-time step-by-step progress lines in Antigravity terminal / background task logs
//   2. Live 2.5s auto-updating "Active Subagents" timeline + Stop button in DSH DevTeam Cockpit
import fs from 'node:fs';
import path from 'node:path';
import { randomUUID } from 'node:crypto';
import { devteamDir } from '../../shared/config';

export interface LiveRunEvent {
  at: string;
  step: number;
  kind: 'step' | 'tool' | 'result' | 'text' | 'done' | 'error';
  text: string;
}

export interface LiveRun {
  id: string;
  source: 'antigravity' | 'nightly' | 'cli';
  sessionId?: string | null;
  pid: number;
  workspacePath: string;
  workspaceTitle: string;
  taskId: string | null;
  role: string;
  status: 'running' | 'done' | 'failed' | 'stopped';
  step: number;
  turn: number;
  promptTokens: number;
  totalTokens: number;
  currentAction: string;
  recentEvents: LiveRunEvent[];
  startedAt: string;
  updatedAt: string;
  finishedAt?: string | null;
  exitCode?: number | null;
  summary?: string | null;
}

const MAX_EVENTS = 16;
const RETAIN_FINISHED_MS = 2 * 3600_000; // keep finished runs visible for 2 hours

export function liveRunsPath(home?: string): string {
  return path.join(devteamDir(home), 'live-runs.json');
}

function isPidAlive(pid: number): boolean {
  if (!Number.isInteger(pid) || pid <= 0) return false;
  try {
    process.kill(pid, 0);
    return true;
  } catch (err: any) {
    return err?.code === 'EPERM'; // exists but owned by another user
  }
}

export function loadLiveRuns(home?: string, { checkPids = true, nowMs = Date.now() } = {}): LiveRun[] {
  let runs: LiveRun[] = [];
  try {
    const parsed = JSON.parse(fs.readFileSync(liveRunsPath(home), 'utf8'));
    if (Array.isArray(parsed?.runs)) runs = parsed.runs;
  } catch {
    return [];
  }

  let dirty = false;
  const kept: LiveRun[] = [];
  for (const r of runs) {
    if (r.status === 'running' && checkPids && !isPidAlive(r.pid)) {
      // Mark crashed/orphaned process cleanly so Cockpit never shows ghost workers
      const age = nowMs - new Date(r.updatedAt || r.startedAt).getTime();
      if (age > 15_000) {
        r.status = 'failed';
        r.finishedAt = new Date(nowMs).toISOString();
        r.currentAction = '进程已结束';
        dirty = true;
      }
    }
    if (r.status !== 'running') {
      const finMs = new Date(r.finishedAt || r.updatedAt || r.startedAt).getTime();
      if (Number.isFinite(finMs) && nowMs - finMs > RETAIN_FINISHED_MS) {
        dirty = true;
        continue;
      }
    }
    kept.push(r);
  }

  kept.sort((a, b) => {
    if (a.status === 'running' && b.status !== 'running') return -1;
    if (b.status === 'running' && a.status !== 'running') return 1;
    return String(b.updatedAt).localeCompare(String(a.updatedAt));
  });

  if (dirty) saveLiveRuns(kept, home);
  return kept;
}

export function saveLiveRuns(runs: LiveRun[], home?: string): void {
  const file = liveRunsPath(home);
  try {
    fs.mkdirSync(path.dirname(file), { recursive: true });
    const tmp = `${file}.tmp-${process.pid}-${Date.now()}`;
    fs.writeFileSync(tmp, JSON.stringify({ updatedAt: new Date().toISOString(), runs: runs.slice(0, 30) }, null, 2) + '\n', 'utf8');
    fs.renameSync(tmp, file);
  } catch { /* non-fatal */ }
}

export function upsertLiveRun(run: LiveRun, home?: string): void {
  const runs = loadLiveRuns(home, { checkPids: false });
  const idx = runs.findIndex((r) => r.id === run.id);
  if (idx >= 0) runs[idx] = run;
  else runs.unshift(run);
  saveLiveRuns(runs, home);
}

export function killLiveRun(runId: string, home?: string): { ok: boolean; message: string } {
  const runs = loadLiveRuns(home, { checkPids: false });
  const target = runs.find((r) => r.id === runId);
  if (!target) return { ok: false, message: `找不到运行记录：${runId}` };
  if (target.status !== 'running') return { ok: true, message: '该任务已结束' };

  try {
    if (target.pid > 0 && isPidAlive(target.pid)) {
      process.kill(target.pid, 'SIGTERM');
    }
  } catch (e: any) {
    return { ok: false, message: `终止进程 ${target.pid} 失败：${e.message}` };
  }

  target.status = 'stopped';
  target.finishedAt = new Date().toISOString();
  target.updatedAt = target.finishedAt;
  target.currentAction = '已由用户手动停止';
  saveLiveRuns(runs, home);
  return { ok: true, message: `已停止子代理 ${target.taskId || target.role} (PID ${target.pid})` };
}

/** Produce a crisp 1-line human-readable description of any DSH tool call. */
export function formatToolAction(tool: string, input?: Record<string, any> | null): string {
  const t = String(tool || 'tool');
  const inp = input && typeof input === 'object' ? input : {};
  const target = inp.file_path || inp.path || inp.pattern || inp.query || inp.url || inp.directory;
  if (typeof target === 'string' && target.trim()) {
    const short = target.trim().length > 68 ? '…' + target.trim().slice(-65) : target.trim();
    return `${t} ${short}`;
  }
  const cmd = inp.command || inp.cmd;
  if (typeof cmd === 'string' && cmd.trim()) {
    const short = cmd.trim().replace(/\s+/g, ' ');
    return `${t}: ${short.length > 70 ? short.slice(0, 67) + '…' : short}`;
  }
  if (typeof inp.prompt === 'string' && inp.prompt.trim()) {
    const short = inp.prompt.trim().replace(/\s+/g, ' ');
    return `委派 ${t}: ${short.length > 54 ? short.slice(0, 51) + '…' : short}`;
  }
  return t;
}

const fmtClock = (d = new Date()) =>
  `${String(d.getHours()).padStart(2, '0')}:${String(d.getMinutes()).padStart(2, '0')}:${String(d.getSeconds()).padStart(2, '0')}`;

/**
 * Stateful NDJSON stream consumer for `dsh --profile headless --json`.
 * Updates `~/.dsh/devteam/live-runs.json` in real time AND invokes `onProgress(line)` for live terminal logging.
 */
export function createNdjsonEventTracker({
  id = randomUUID().slice(0, 8),
  source = 'antigravity',
  pid,
  workspacePath,
  workspaceTitle,
  taskId = null,
  role = 'backend',
  home,
  onProgress,
}: {
  id?: string;
  source?: LiveRun['source'];
  pid: number;
  workspacePath: string;
  workspaceTitle?: string;
  taskId?: string | null;
  role?: string;
  home?: string;
  onProgress?: (line: string) => void;
}) {
  const nowIso = new Date().toISOString();
  const run: LiveRun = {
    id,
    source,
    sessionId: null,
    pid,
    workspacePath,
    workspaceTitle: workspaceTitle || path.basename(workspacePath),
    taskId,
    role,
    status: 'running',
    step: 0,
    turn: 0,
    promptTokens: 0,
    totalTokens: 0,
    currentAction: '启动 DSH Subagent…',
    recentEvents: [{ at: nowIso, step: 0, kind: 'step', text: '启动 DSH Subagent…' }],
    startedAt: nowIso,
    updatedAt: nowIso,
  };
  upsertLiveRun(run, home);

  let buf = '';
  let finalText = '';
  let lastWriteMs = 0;

  const pushEvent = (kind: LiveRunEvent['kind'], text: string, forcePersist = false) => {
    const at = new Date().toISOString();
    run.updatedAt = at;
    run.currentAction = text;
    run.recentEvents = [...run.recentEvents.slice(-(MAX_EVENTS - 1)), { at, step: run.step, kind, text }];
    const now = Date.now();
    if (forcePersist || now - lastWriteMs >= 350) {
      lastWriteMs = now;
      upsertLiveRun(run, home);
    }
    const tag = `[${fmtClock()}] [${taskId || role}${run.step ? ` #${run.step}` : ''}]`;
    onProgress?.(`${tag} ${text}`);
  };

  const handleLine = (line: string) => {
    const trimmed = line.trim();
    if (!trimmed) return;
    if (!trimmed.startsWith('{')) return; // skip non-JSON diagnostic lines
    let ev: any;
    try { ev = JSON.parse(trimmed); } catch { return; }

    if (ev.type === 'session') {
      if (ev.sessionId) run.sessionId = String(ev.sessionId);
      upsertLiveRun(run, home);
    } else if (ev.type === 'status') {
      if (ev.phase === 'turn_start') {
        run.turn = Number(ev.turn) || (run.turn + 1);
      } else if (ev.phase === 'step_start') {
        run.step = Number(ev.step) || (run.step + 1);
        run.updatedAt = new Date().toISOString();
        run.currentAction = `第 ${run.step} 步推理中…`;
        upsertLiveRun(run, home);
      } else if (ev.phase === 'step_end' && ev.usage) {
        const u = ev.usage;
        const prompt = (Number(u.inputTokens) || 0) + (Number(u.cacheReadTokens) || 0) + (Number(u.cacheWriteTokens) || 0);
        const tot = Number(u.totalTokens) || (prompt + (Number(u.outputTokens) || 0));
        if (prompt > 0) run.promptTokens = prompt;
        run.totalTokens += tot;
        run.updatedAt = new Date().toISOString();
        upsertLiveRun(run, home);
      }
    } else if (ev.type === 'tool_call') {
      const desc = formatToolAction(ev.tool, ev.input);
      pushEvent('tool', desc, true);
    } else if (ev.type === 'tool_result' && ev.status && ev.status !== 'completed') {
      pushEvent('result', `工具返回异常：${ev.status}`, true);
    } else if (ev.type === 'text' && typeof ev.text === 'string' && ev.text.trim()) {
      finalText = ev.text;
    } else if (ev.type === 'final') {
      if (typeof ev.text === 'string' && ev.text.trim()) finalText = ev.text;
      if (ev.sessionId) run.sessionId = String(ev.sessionId);
    }
  };

  return {
    id,
    getRun: () => run,
    getFinalText: () => finalText,
    feed(chunk: Buffer | string) {
      buf += String(chunk);
      let idx: number;
      while ((idx = buf.indexOf('\n')) !== -1) {
        const line = buf.slice(0, idx);
        buf = buf.slice(idx + 1);
        handleLine(line);
      }
    },
    finish(exitCode: number, fallbackSummary = '') {
      if (buf.trim()) handleLine(buf);
      buf = '';
      const finishedAt = new Date().toISOString();
      run.exitCode = exitCode;
      run.finishedAt = finishedAt;
      run.updatedAt = finishedAt;
      if (run.status === 'running') {
        run.status = exitCode === 0 ? 'done' : 'failed';
      }
      const summary = (finalText || fallbackSummary || (exitCode === 0 ? '执行完成' : `退出码 ${exitCode}`)).trim().slice(0, 500);
      run.summary = summary;
      run.currentAction = run.status === 'done'
        ? `已完成（${run.step} 步 · ${Math.round(run.promptTokens / 1000)}K）`
        : `结束（exit=${exitCode}）`;
      run.recentEvents = [
        ...run.recentEvents.slice(-(MAX_EVENTS - 1)),
        { at: finishedAt, step: run.step, kind: exitCode === 0 ? 'done' : 'error', text: run.currentAction },
      ];
      upsertLiveRun(run, home);
      onProgress?.(`[${fmtClock()}] [${taskId || role}] ${run.currentAction}`);
      return { run, finalText: finalText || fallbackSummary };
    },
  };
}

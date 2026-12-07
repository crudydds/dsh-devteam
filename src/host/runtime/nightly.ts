// Nightly Idle-Window Batch Queue:
// Uses idle overnight 5h/weekly subscription resets to execute well-scoped tasks automatically
// on isolated task branches, leaving clean diffs for quick morning review & merge.
import fs from 'node:fs';
import path from 'node:path';
import { randomUUID } from 'node:crypto';
import { spawn } from 'node:child_process';
import { devteamDir, dshHome } from '../../shared/config';
import { crossPlatformEnv, resolveDshSpawn } from '../../shared/platform';
import { bindingWindow, fmtLocal } from '../../shared/state';
import { buildCleanRelayPack } from './handoff';
import { createNdjsonEventTracker } from './live-runs';
import type { DevTeamConfig, NightlyJob, ProbeSnapshot } from '../../types/model';
import type { QuotaPoller } from '../providers/registry';

export function nightlyQueuePath(home?: string): string {
  return path.join(devteamDir(home), 'nightly-queue.json');
}

export function loadNightlyQueue(home?: string): NightlyJob[] {
  try {
    const data = JSON.parse(fs.readFileSync(nightlyQueuePath(home), 'utf8'));
    return Array.isArray(data?.jobs) ? data.jobs : [];
  } catch {
    return [];
  }
}

export function saveNightlyQueue(jobs: NightlyJob[], home?: string): void {
  const file = nightlyQueuePath(home);
  fs.mkdirSync(path.dirname(file), { recursive: true });
  const tmp = `${file}.tmp-${process.pid}-${Date.now()}`;
  fs.writeFileSync(tmp, JSON.stringify({ updatedAt: fmtLocal(), jobs }, null, 2) + '\n', 'utf8');
  fs.renameSync(tmp, file);
}

export function enqueueNightlyJob(
  { workspacePath, workspaceTitle, taskId, title, role = 'backend', priority = 10, home }: {
    workspacePath: string;
    workspaceTitle: string;
    taskId: string;
    title: string;
    role?: string;
    priority?: number;
    home?: string;
  },
): NightlyJob {
  const jobs = loadNightlyQueue(home);
  const existing = jobs.find((j) => j.workspacePath === workspacePath && j.taskId === taskId && (j.status === 'queued' || j.status === 'running'));
  if (existing) return existing;

  const job: NightlyJob = {
    id: randomUUID().slice(0, 8),
    workspacePath,
    workspaceTitle,
    taskId,
    title,
    role,
    priority,
    status: 'queued',
    enqueuedAt: new Date().toISOString(),
  };
  jobs.push(job);
  jobs.sort((a, b) => a.priority - b.priority || a.enqueuedAt.localeCompare(b.enqueuedAt));
  saveNightlyQueue(jobs, home);
  return job;
}

export function removeNightlyJob(idOrTask: string, { workspacePath, home }: { workspacePath?: string; home?: string } = {}): boolean {
  const jobs = loadNightlyQueue(home);
  const next = jobs.filter((j) => {
    if (j.id === idOrTask) return false;
    if (workspacePath && j.workspacePath === workspacePath && j.taskId === idOrTask && j.status === 'queued') return false;
    return true;
  });
  if (next.length === jobs.length) return false;
  saveNightlyQueue(next, home);
  return true;
}

export function isWithinNightlyWindow(cfg: DevTeamConfig, now = new Date()): boolean {
  const n = cfg.policy?.nightly;
  if (!n?.enabled) return false;
  const h = now.getHours();
  if (n.startHour <= n.endHour) return h >= n.startHour && h < n.endHour;
  return h >= n.startHour || h < n.endHour; // wraps past midnight (e.g. 23 -> 7)
}

export function hasIdleSubscriptionQuota(cfg: DevTeamConfig, snapshot?: ProbeSnapshot | null): boolean {
  const minRem = cfg.policy?.nightly?.minPoolRemaining ?? 0.35;
  for (const [pid, meta] of Object.entries(cfg.pools || {})) {
    if (meta.metered) continue;
    const probe = snapshot?.pools?.[pid];
    const b = bindingWindow(probe?.windows);
    if (b && b.remaining >= minRem) return true;
  }
  return false;
}

export function createNightlyScheduler({
  getConfig,
  poller,
  home,
  log,
  onUpdate,
}: {
  getConfig: () => DevTeamConfig;
  poller: QuotaPoller;
  home?: string;
  log?: (event: string, data?: Record<string, unknown>) => void;
  onUpdate?: () => void;
}) {
  let running = false;
  let timer: NodeJS.Timeout | null = null;

  async function runNext({ force = false }: { force?: boolean } = {}): Promise<{ started: boolean; job?: NightlyJob; reason?: string }> {
    if (running) return { started: false, reason: '已有夜间任务正在执行' };
    const cfg = getConfig();
    const now = new Date();
    if (!force && !isWithinNightlyWindow(cfg, now)) {
      return { started: false, reason: '不在夜间窗口内或未启用' };
    }
    const snap = await poller.refresh({ allowStale: true });
    if (!force && !hasIdleSubscriptionQuota(cfg, snap)) {
      return { started: false, reason: '订阅池余量低于夜间执行阈值' };
    }

    const jobs = loadNightlyQueue(home);
    const next = jobs.find((j) => j.status === 'queued');
    if (!next) return { started: false, reason: '队列为空' };

    running = true;
    next.status = 'running';
    next.startedAt = now.toISOString();
    saveNightlyQueue(jobs, home);
    onUpdate?.();
    log?.('nightly-start', { id: next.id, taskId: next.taskId, workspace: next.workspaceTitle });

    const relay = buildCleanRelayPack({ workspacePath: next.workspacePath, taskId: next.taskId });
    const dsh = resolveDshSpawn();

    // Spawn cross-platform (macOS/Linux/Windows) with --json live NDJSON streaming into live-runs.json
    const child = spawn(
      dsh.command,
      ['--profile', 'headless', '--permission-mode', 'workspace-write', '--approval-policy', 'never', '--json', '-'],
      {
        cwd: relay.worktreePath,
        shell: dsh.shell,
        windowsHide: true,
        stdio: ['pipe', 'pipe', 'pipe'],
        env: crossPlatformEnv({ DSH_HOME: dshHome(home), TEAM_MODE: 'on', TEAM_ROLE: next.role }),
      },
    );

    const tracker = createNdjsonEventTracker({
      id: `nightly-${next.id}`,
      source: 'nightly',
      pid: child.pid || 0,
      workspacePath: next.workspacePath,
      workspaceTitle: next.workspaceTitle,
      taskId: next.taskId,
      role: next.role,
      home,
    });

    let errTail = '';
    child.stdout?.on('data', (chunk: Buffer | string) => tracker.feed(chunk));
    child.stderr?.on('data', (chunk: Buffer | string) => { errTail = (errTail + String(chunk)).slice(-800); });

    const timerHandle = setTimeout(() => {
      try { child.kill('SIGTERM'); } catch { /* ignore */ }
    }, 30 * 60_000);

    const finish = (code: number, errMsg?: string) => {
      clearTimeout(timerHandle);
      if (!running) return;
      running = false;
      const done = tracker.finish(code, errMsg || errTail);
      const latest = loadNightlyQueue(home);
      const target = latest.find((j) => j.id === next.id);
      if (target) {
        target.finishedAt = new Date().toISOString();
        target.exitCode = code;
        target.status = code === 0 ? 'done' : 'failed';
        target.summary = (done.finalText || errMsg || (code === 0 ? '执行完成' : '执行失败')).slice(0, 400);
        saveNightlyQueue(latest, home);
      }
      log?.('nightly-end', { id: next.id, taskId: next.taskId, exitCode: code });
      onUpdate?.();
    };

    child.on('error', (err) => finish(1, err.message));
    child.on('close', (code) => finish(typeof code === 'number' ? code : 1));
    try {
      child.stdin?.write(relay.prompt);
      child.stdin?.end();
    } catch { /* handled by close/error */ }

    return { started: true, job: next };
  }

  function start() {
    if (timer) return;
    timer = setInterval(() => { void runNext({ force: false }); }, 120_000);
    if (typeof timer.unref === 'function') timer.unref();
  }

  function stop() {
    if (timer) { clearInterval(timer); timer = null; }
  }

  return { start, stop, runNext, isRunning: () => running };
}

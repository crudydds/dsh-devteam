// Real-Time Multi-Project Solo-Dev Cockpit & Actionable Board Scanner.
// Gives the developer complete situational awareness in ONE screen:
//   1. Needs Me Inbox (blocked / ready-to-merge / rework / pending review / stale dirty repos)
//   2. Project Pulse Cards (live git branch, dirty count, last 3 commits, docs/STATUS.md next steps,
//      active sessions right now, 7d Token & Cost spend, completion progress bar)
//   3. Live Actionable Task Board (per-task diff stat, Token badge, nightly queue status, clean relay flag)
import fs from 'node:fs';
import path from 'node:path';
import { execFileSync } from 'node:child_process';
import { dshHome, expandHome, isObject } from '../../shared/config';
import { crossPlatformEnv } from '../../shared/platform';
import { loadProjectConfig, parseTaskText } from '../../shared/repo';
import { loadNightlyQueue } from '../runtime/nightly';
import { loadLiveRuns } from '../runtime/live-runs';
import { scanSessions } from './scanner';
import type { DevTeamConfig, NightlyJob, ScannedSession } from '../../types/model';

export const COLUMNS = [
  { key: 'todo', label: '待办' },
  { key: 'in_progress', label: '进行中' },
  { key: 'in_review', label: '待评审' },
  { key: 'rework', label: '返工中' },
  { key: 'ready_to_merge', label: '待合并' },
  { key: 'blocked', label: '受阻' },
  { key: 'done', label: '已完成' },
] as const;

const TASK_FILE = /^(T-[A-Za-z0-9_-]+)\.md$/i;

function readSmall(file: string, max = 256 * 1024): string | null {
  try {
    const st = fs.statSync(file);
    if (!st.isFile() || st.size > max) return null;
    return fs.readFileSync(file, 'utf8');
  } catch { return null; }
}

function gitOut(cwd: string, args: string[]): string {
  try {
    return execFileSync('git', args, {
      cwd, encoding: 'utf8', timeout: 3500, windowsHide: true, env: crossPlatformEnv(), stdio: ['ignore', 'pipe', 'ignore'],
    }).trim();
  } catch { return ''; }
}

function gitOk(cwd: string, args: string[]): boolean {
  try {
    execFileSync('git', args, { cwd, stdio: 'ignore', timeout: 3500, windowsHide: true, env: crossPlatformEnv() });
    return true;
  } catch { return false; }
}

function isProjectDir(dir: string): boolean {
  return fs.existsSync(path.join(dir, '.git')) || fs.existsSync(path.join(dir, 'tasks')) || fs.existsSync(path.join(dir, 'docs', 'STATUS.md'));
}

function listWorkspaces(cfg: DevTeamConfig, home?: string) {
  const out: Array<{ id: string; title: string; path: string }> = [];
  const seen = new Set<string>();
  const push = (ws: { id?: string; title?: string; path: string }) => {
    const norm = path.resolve(ws.path);
    if (seen.has(norm) || !fs.existsSync(norm) || !isProjectDir(norm)) return;
    seen.add(norm);
    out.push({ id: ws.id || norm, title: ws.title || path.basename(norm), path: norm });
  };

  try {
    const parsed = JSON.parse(fs.readFileSync(path.join(dshHome(home), 'storages', 'workspace.json'), 'utf8'));
    const tables = parsed?.tables?.workspaces || {};
    for (const [id, ws] of Object.entries<any>(tables)) {
      if (isObject(ws) && typeof ws.path === 'string') push({ id, title: ws.title, path: ws.path });
    }
  } catch { /* ignore */ }

  for (const rawRoot of cfg?.dsh?.workspaceRoots || ['~/Documents/Code']) {
    const root = path.resolve(expandHome(rawRoot));
    let entries: fs.Dirent[] = [];
    try { entries = fs.readdirSync(root, { withFileTypes: true }); } catch { continue; }
    for (const ent of entries) {
      if (ent.isDirectory()) push({ title: ent.name, path: path.join(root, ent.name) });
    }
  }
  return out;
}

function parseReceiptStatus(text: string | null): 'blocked' | 'done' | 'partial' | null {
  if (!text) return null;
  for (const line of text.split(/\r?\n/)) {
    const s = line.trim().replace('：', ':');
    if (!s.startsWith('状态:')) continue;
    const v = s.slice(3).trim();
    if (!v || v.includes('|')) return null;
    if (v.includes('受阻')) return 'blocked';
    if (v.includes('完成')) return 'done';
    return 'partial';
  }
  return null;
}

function parseReviewVerdict(text: string | null): 'approved' | 'rejected' | null {
  if (!text) return null;
  for (const line of text.split(/\r?\n/)) {
    const s = line.trim().replace(/^#+\s*/, '').replace('：', ':');
    if (!s.startsWith('结论:')) continue;
    const v = s.slice(3).trim();
    if (v.includes('通过')) return 'approved';
    if (v.includes('退回') || v.includes('拒绝')) return 'rejected';
  }
  return null;
}

function acceptanceProgress(text: string) {
  const checked = (text.match(/^\s*-\s*\[[xX]\]/gm) || []).length;
  const unchecked = (text.match(/^\s*-\s*\[\s\]/gm) || []).length;
  return { done: checked, total: checked + unchecked };
}

function parseStatusDoc(wsPath: string): { updatedAt: string | null; nextActions: string[]; hasStatusDoc: boolean } {
  const file = path.join(wsPath, 'docs', 'STATUS.md');
  const text = readSmall(file, 32 * 1024);
  if (!text) return { updatedAt: null, nextActions: [], hasStatusDoc: false };
  let updatedAt: string | null = null;
  try { updatedAt = fs.statSync(file).mtime.toISOString(); } catch { /* ignore */ }

  const nextActions: string[] = [];
  let inNext = false;
  for (const raw of text.split(/\r?\n/)) {
    const line = raw.trim();
    if (/^##\s*(下一步|Next|待办|TODO)/i.test(line)) { inNext = true; continue; }
    if (inNext && /^##\s/.test(line)) break;
    if (inNext && /^[-*]\s+/.test(line)) {
      const cleaned = line.replace(/^[-*]\s+(?:\[[ xX]\]\s*)?/, '').trim();
      if (cleaned) nextActions.push(cleaned);
    }
  }
  return { updatedAt, nextActions: nextActions.slice(0, 4), hasStatusDoc: true };
}

function classifyStatus({ merged, review, receipt, branch, worktree }: {
  merged: boolean; review: string | null; receipt: string | null; branch: boolean; worktree: boolean;
}) {
  if (merged) return 'done';
  if (receipt === 'blocked') return 'blocked';
  if (review === 'approved') return 'ready_to_merge';
  if (review === 'rejected') return 'rework';
  if (receipt === 'done') return 'in_review';
  if (branch || worktree || receipt === 'partial') return 'in_progress';
  return 'todo';
}

export function scanBoard(
  cfg: DevTeamConfig,
  { home, sessions: injectedSessions, now = new Date() }: { home?: string; sessions?: ScannedSession[]; now?: Date } = {},
) {
  const sessions = injectedSessions || scanSessions(cfg, { home });
  const nightlyJobs = loadNightlyQueue(home);
  const nightlyByTask = new Map<string, NightlyJob>();
  for (const j of nightlyJobs) {
    nightlyByTask.set(`${path.resolve(j.workspacePath)}|${j.taskId.toUpperCase()}`, j);
  }

  const tokenByTask = new Map<string, { totalTokens: number; equivalentCost: number; steps: number; sessions: number }>();
  const sevenDaysAgo = now.getTime() - 7 * 86400_000;
  const activeCutoff = now.getTime() - 20 * 60_000; // active within 20 min

  for (const s of sessions) {
    if (!s.task) continue;
    const key = `${s.project}|${s.task.toUpperCase()}`;
    const cur = tokenByTask.get(key) || { totalTokens: 0, equivalentCost: 0, steps: 0, sessions: 0 };
    cur.totalTokens += s.totalTokens;
    cur.equivalentCost = Math.round((cur.equivalentCost + s.equivalentCost) * 100) / 100;
    cur.steps += s.steps;
    cur.sessions += 1;
    tokenByTask.set(key, cur);
  }

  const workspaces = listWorkspaces(cfg, home);
  const allTasks: any[] = [];
  const projectPulses: any[] = [];
  const needsMe: any[] = [];

  for (const ws of workspaces) {
    const isGit = fs.existsSync(path.join(ws.path, '.git'));
    const branch = isGit ? (gitOut(ws.path, ['rev-parse', '--abbrev-ref', 'HEAD']) || 'main') : null;
    const dirtyRaw = isGit ? gitOut(ws.path, ['status', '--porcelain']) : '';
    const dirtyFiles = dirtyRaw ? dirtyRaw.split(/\r?\n/).filter(Boolean) : [];
    const recentCommitsRaw = isGit ? gitOut(ws.path, ['log', '-n', '3', '--format=%h|%s|%cr|%cI']) : '';
    const recentCommits = recentCommitsRaw
      ? recentCommitsRaw.split(/\r?\n/).filter(Boolean).map((line) => {
        const [hash, subject, relTime, iso] = line.split('|');
        return { hash, subject, relTime, iso };
      })
      : [];

    const projCfg = loadProjectConfig(ws.path);
    const statusDoc = parseStatusDoc(ws.path);
    const wsSessions = sessions.filter((s) => s.project === ws.title);
    const recentWsSessions = wsSessions.filter((s) => s.timestampMs >= sevenDaysAgo);
    const activeSessions = wsSessions
      .filter((s) => s.timestampMs >= activeCutoff)
      .slice(0, 4)
      .map((s) => ({
        sessionId: s.sessionId, title: s.title, role: s.role, task: s.task,
        steps: s.steps, lastPromptTokens: s.lastPromptTokens, updatedAt: s.updatedAt,
      }));

    // Scan tasks in this workspace
    const wsTasks: any[] = [];
    const dir = path.join(ws.path, 'tasks');
    let files: string[] = [];
    try { files = fs.readdirSync(dir); } catch { files = []; }
    const ids = [...new Set(files.map((f) => TASK_FILE.exec(f)?.[1]).filter((id): id is string => Boolean(id) && !id!.toUpperCase().includes('TEMPLATE')))];

    for (const id of ids) {
      const taskPath = path.join(dir, `${id}.md`);
      const text = readSmall(taskPath);
      if (!text) continue;
      const meta = parseTaskText(text);
      const receipt = parseReceiptStatus(readSmall(path.join(dir, `${id}.receipt.md`)));
      const review = parseReviewVerdict(readSmall(path.join(dir, `${id}.review.md`)));
      const tBranch = `task/${id}`;
      const branchExists = isGit && gitOk(ws.path, ['rev-parse', '--verify', '-q', `refs/heads/${tBranch}`]);
      const merged = branchExists && gitOk(ws.path, ['merge-base', '--is-ancestor', tBranch, 'main']);
      const worktree = fs.existsSync(path.join(ws.path, '.agents', 'worktrees', id));
      const shortStat = branchExists && !merged ? gitOut(ws.path, ['diff', '--shortstat', `main...${tBranch}`]) : '';
      let mtime: string | null = null;
      try { mtime = fs.statSync(taskPath).mtime.toISOString(); } catch { /* ignore */ }

      const status = classifyStatus({ merged, review, receipt, branch: branchExists, worktree });
      const usage = tokenByTask.get(`${ws.title}|${id.toUpperCase()}`) || null;
      const nJob = nightlyByTask.get(`${ws.path}|${id.toUpperCase()}`) || null;
      const needsCleanRelay = status === 'rework' || (usage !== null && usage.steps >= 65 && status !== 'done');

      const card = {
        id,
        title: typeof meta.title === 'string' ? meta.title : id,
        role: typeof meta.role === 'string' ? meta.role : 'backend',
        risk: typeof meta.risk === 'string' ? meta.risk : 'low',
        workflow: typeof meta.workflow === 'string' ? meta.workflow : (projCfg.workflowMode || cfg.policy.workflowMode),
        workspace: ws.title,
        workspacePath: ws.path,
        status,
        acceptance: acceptanceProgress(text),
        branch: branchExists ? tBranch : null,
        shortStat,
        worktree,
        merged,
        receipt,
        review,
        usage,
        nightly: nJob ? { id: nJob.id, status: nJob.status } : null,
        needsCleanRelay,
        updatedAt: mtime,
      };
      wsTasks.push(card);
      allTasks.push(card);

      // Push actionable items to "Needs Me" Inbox
      if (status === 'blocked') {
        needsMe.push({ kind: 'blocked', urgency: 1, workspace: ws.title, workspacePath: ws.path, taskId: id, title: card.title, hint: '工程师受阻，等你拍板或改规格', usage });
      } else if (status === 'ready_to_merge') {
        needsMe.push({ kind: 'merge', urgency: 2, workspace: ws.title, workspacePath: ws.path, taskId: id, title: card.title, hint: shortStat || '评审通过，可一键合并到 main', usage });
      } else if (status === 'rework') {
        needsMe.push({ kind: 'rework', urgency: 3, workspace: ws.title, workspacePath: ws.path, taskId: id, title: card.title, hint: '评审退回，建议一键生成干净接力包继续', usage });
      } else if (status === 'in_review') {
        needsMe.push({ kind: 'review', urgency: 4, workspace: ws.title, workspacePath: ws.path, taskId: id, title: card.title, hint: '实现已交回执，待异厂评审或人工复核', usage });
      }
    }

    // Only include projects that have tasks, recent commits, STATUS.md, or recent sessions
    const lastActivityIso = [
      recentCommits[0]?.iso,
      statusDoc.updatedAt,
      wsSessions[0]?.updatedAt,
      wsTasks[0]?.updatedAt,
    ].filter((x): x is string => Boolean(x)).sort().at(-1) || null;

    if (!wsTasks.length && !wsSessions.length && !statusDoc.hasStatusDoc && !dirtyFiles.length) continue;

    if (dirtyFiles.length > 0 && !activeSessions.length) {
      needsMe.push({
        kind: 'dirty',
        urgency: 5,
        workspace: ws.title,
        workspacePath: ws.path,
        taskId: null,
        title: `${ws.title} 有 ${dirtyFiles.length} 个未提交改动`,
        hint: `分支 ${branch || 'main'}，建议提交或点「生成交接快照」收尾`,
        usage: null,
      });
    }

    const doneCount = wsTasks.filter((t) => t.status === 'done').length;
    const inFlightCount = wsTasks.filter((t) => ['in_progress', 'in_review', 'rework', 'ready_to_merge', 'blocked'].includes(t.status)).length;
    const nextAction = wsTasks.find((t) => t.status === 'blocked')?.title
      || wsTasks.find((t) => t.status === 'ready_to_merge')?.title
      || statusDoc.nextActions[0]
      || wsTasks.find((t) => t.status === 'in_progress' || t.status === 'todo')?.title
      || '暂无待办，可点击「+ 新建任务」规划下一步';

    projectPulses.push({
      title: ws.title,
      path: ws.path,
      branch,
      workflowMode: projCfg.workflowMode || cfg.policy.workflowMode,
      dirtyCount: dirtyFiles.length,
      recentCommits,
      statusDoc,
      nextAction,
      activeSessions,
      taskCounts: {
        total: wsTasks.length,
        done: doneCount,
        inFlight: inFlightCount,
        blocked: wsTasks.filter((t) => t.status === 'blocked').length,
        readyToMerge: wsTasks.filter((t) => t.status === 'ready_to_merge').length,
      },
      tokens7d: recentWsSessions.reduce((a, s) => a + s.totalTokens, 0),
      cost7d: Math.round(recentWsSessions.reduce((a, s) => a + s.equivalentCost, 0) * 100) / 100,
      lastActivityAt: lastActivityIso,
    });
  }

  projectPulses.sort((a, b) => String(b.lastActivityAt || '').localeCompare(String(a.lastActivityAt || '')));
  allTasks.sort((a, b) => String(b.updatedAt || '').localeCompare(String(a.updatedAt || '')));
  needsMe.sort((a, b) => a.urgency - b.urgency);

  return {
    generatedAt: now.toISOString(),
    workspaces: projectPulses.map((p) => ({ title: p.title, path: p.path, taskCount: p.taskCounts.total })),
    projectPulses,
    needsMe,
    liveRuns: loadLiveRuns(home),
    nightlyQueue: nightlyJobs,
    nightlyPolicy: cfg.policy.nightly,
    totalTasks: allTasks.length,
    columns: COLUMNS.map((c) => ({ ...c, tasks: allTasks.filter((t) => t.status === c.key) })),
  };
}

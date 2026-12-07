// Reliable Role Identity (FIFO queue) & Persistent Attribution Sidecar (attribution.jsonl).
import fs from 'node:fs';
import path from 'node:path';
import { channelOf, devteamDir, poolOf } from '../../shared/config';
import { projectNameOf, taskOf } from '../../shared/repo';
import type { DshAgent } from '../../types/dsh';
import type { AttributionRecord, DevTeamConfig } from '../../types/model';

const QUEUE_TTL_MS = 30_000;

export function attributionFile(home?: string): string {
  return path.join(devteamDir(home), 'attribution.jsonl');
}

export function isChildAgent(agent?: DshAgent): boolean {
  try { return Boolean(agent?.session?.header?.parentSession); } catch { return false; }
}

export function roleForToolName(cfg: DevTeamConfig, toolName?: string): string | undefined {
  if (!toolName || !cfg?.roles) return undefined;
  const byRow = Object.keys(cfg.roles).find((r) => r !== 'lead' && `tool-${r.replace(/_/g, '-')}` === toolName);
  if (byRow) return byRow;
  const matches = Object.entries(cfg.roles).filter(([r, spec]) => r !== 'lead' && spec?.tool === toolName);
  return matches.length === 1 ? matches[0][0] : undefined;
}

export function appendAttribution(record: AttributionRecord, home?: string): void {
  const file = attributionFile(home);
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.appendFileSync(file, JSON.stringify(record) + '\n', 'utf8');
}

export function loadAttributionMap(home?: string): Map<string, AttributionRecord> {
  const file = attributionFile(home);
  const map = new Map<string, AttributionRecord>();
  let text: string;
  try { text = fs.readFileSync(file, 'utf8'); } catch { return map; }
  for (const line of text.split(/\r?\n/)) {
    if (!line.trim()) continue;
    try {
      const rec = JSON.parse(line) as AttributionRecord;
      if (rec?.session) map.set(rec.session, rec);
    } catch { /* skip malformed */ }
  }
  return map;
}

interface QueueEntry {
  role: string;
  at: number;
  token: symbol;
}

export function createIdentityTracker({ getConfig, home }: { getConfig: () => DevTeamConfig; home?: string }) {
  const roleByAgent = new WeakMap<DshAgent, string>();
  const pendingQueues = new Map<string, QueueEntry[]>();
  let diskCache: Map<string, AttributionRecord> | null = null;

  function ensureDiskCache() {
    if (!diskCache) diskCache = loadAttributionMap(home);
    return diskCache;
  }

  function pruneQueue(q: QueueEntry[], now: number) {
    while (q.length && now - q[0].at > QUEUE_TTL_MS) q.shift();
  }

  function enqueueDelegation(parentAgent: DshAgent, toolName: string, now = Date.now()): string | undefined {
    const role = roleForToolName(getConfig(), toolName);
    if (!role || !parentAgent) return undefined;
    const token = Symbol(role);
    const entry: QueueEntry = { role, at: now, token };
    const keys = [parentAgent.id, parentAgent.session?.id].filter((x): x is string => Boolean(x));
    for (const k of new Set(keys)) {
      if (!pendingQueues.has(k)) pendingQueues.set(k, []);
      const q = pendingQueues.get(k)!;
      pruneQueue(q, now);
      q.push(entry);
    }
    return role;
  }

  function dequeueForParent(parentSessionId: string, now = Date.now()): string | undefined {
    const q = pendingQueues.get(parentSessionId);
    if (!q) return undefined;
    pruneQueue(q, now);
    const entry = q.shift();
    if (!entry) return undefined;
    for (const [k, list] of pendingQueues.entries()) {
      const idx = list.findIndex((item) => item.token === entry.token);
      if (idx >= 0) list.splice(idx, 1);
      if (!list.length) pendingQueues.delete(k);
    }
    return entry.role;
  }

  function inferFallbackRole(cfg: DevTeamConfig, selection?: { provider?: string; model?: string }): string | undefined {
    const head = channelOf(cfg, selection);
    if (!head) return undefined;
    const candidates = Object.keys(cfg.roles || {}).filter((r) => r !== 'lead' && cfg.roles[r]?.chain?.[0] === head);
    return candidates.length === 1 ? candidates[0] : undefined;
  }

  function onAgentCreated(agent: DshAgent, { cwd, now = new Date() }: { cwd?: string; now?: Date } = {}): AttributionRecord {
    const cfg = getConfig();
    const sid = agent?.session?.id || agent?.id;
    const parentId = agent?.session?.header?.parentSession || null;
    let role: string | undefined;

    if (parentId) {
      role = dequeueForParent(parentId, now.getTime());
      if (role) roleByAgent.set(agent, role);
    }

    const effectiveCwd = cwd || agent?.session?.header?.cwd || process.cwd();
    const sel = agent?.model?.current?.() || { provider: agent?.options?.provider, model: agent?.options?.model };
    const ch = channelOf(cfg, sel);
    const record: AttributionRecord = {
      session: sid,
      parent: parentId,
      role: role || (parentId ? inferFallbackRole(cfg, sel) : 'lead') || null,
      project: projectNameOf(effectiveCwd),
      task: taskOf(effectiveCwd),
      cwd: effectiveCwd,
      channel: ch || null,
      pool: ch ? poolOf(cfg, ch) : null,
      provider: sel?.provider || null,
      model: sel?.model || null,
      startedAt: now.toISOString(),
      source: 'plugin',
    };

    if (sid) {
      try {
        appendAttribution(record, home);
        ensureDiskCache().set(sid, record);
      } catch { /* non-fatal */ }
    }
    return record;
  }

  function roleFor(agent?: DshAgent, { rootRole = 'lead', teamOn = false }: { rootRole?: string; teamOn?: boolean } = {}): string | undefined {
    if (!agent) return undefined;
    const cfg = getConfig();
    if (!isChildAgent(agent)) {
      return teamOn ? (process.env.TEAM_ROLE || 'lead') : (process.env.TEAM_ROLE || rootRole || 'lead');
    }
    const mem = roleByAgent.get(agent);
    if (mem && cfg.roles?.[mem]) return mem;

    const sid = agent?.session?.id || agent?.id;
    if (sid) {
      const disk = ensureDiskCache().get(sid);
      if (disk?.role && cfg.roles?.[disk.role]) {
        roleByAgent.set(agent, disk.role);
        return disk.role;
      }
    }
    return inferFallbackRole(cfg, { provider: agent.options?.provider, model: agent.options?.model });
  }

  return { enqueueDelegation, onAgentCreated, roleFor };
}

// Git checkout / worktree detection, project name normalization, task frontmatter parsing,
// project-local .devteam.yml loading, and glob matching.
import fs from 'node:fs';
import path from 'node:path';

export interface TaskMeta {
  id?: string;
  title?: string;
  role?: string;
  risk?: string;
  allow?: string[];
  deny?: string[];
  verify?: string[];
  [key: string]: unknown;
}

export function checkoutRoot(cwd?: string | null): string | null {
  if (!cwd) return null;
  let dir = path.resolve(cwd);
  while (true) {
    if (fs.existsSync(path.join(dir, '.git'))) return dir;
    const parent = path.dirname(dir);
    if (parent === dir) return null;
    dir = parent;
  }
}

export function mainRepoRoot(cwd?: string | null): string | null {
  if (!cwd) return null;
  const resolved = path.resolve(cwd);
  const rawNorm = resolved.replace(/\\/g, '/');
  const wtDirect = /^(.*)\/\.agents\/worktrees\/[^/]+(?:\/.*)?$/i.exec(rawNorm);
  if (wtDirect) return path.resolve(wtDirect[1]);

  const root = checkoutRoot(resolved);
  if (!root) return resolved;

  const gitDot = path.join(root, '.git');
  try {
    const stat = fs.statSync(gitDot);
    if (stat.isFile()) {
      const text = fs.readFileSync(gitDot, 'utf8');
      const gm = /^gitdir:\s*(.+)$/m.exec(text);
      if (gm) {
        const gitDir = path.resolve(root, gm[1].trim()).replace(/\\/g, '/');
        const wm = /^(.*)\/\.git\/worktrees\/[^/]+$/i.exec(gitDir);
        if (wm) return path.resolve(wm[1]);
      }
    }
  } catch { /* ignore */ }
  return root;
}

export function projectNameOf(cwd?: string | null): string {
  const main = mainRepoRoot(cwd);
  return main ? path.basename(main) : 'unknown';
}

export function taskOf(dir?: string | null): string | null {
  if (!dir) return null;
  const base = path.basename(path.resolve(dir));
  if (/^T-[A-Za-z0-9_-]+$/i.test(base)) return base;
  const m = /[\\/]\.agents[\\/]worktrees[\\/](T-[A-Za-z0-9_-]+)(?:[\\/]|$)/i.exec(dir);
  return m ? m[1] : null;
}

function unquote(val: string): string {
  const s = val.trim();
  if (s.length >= 2 && ((s[0] === '"' && s.at(-1) === '"') || (s[0] === "'" && s.at(-1) === "'"))) {
    return s.slice(1, -1);
  }
  return s;
}

export function parseTask(filePath: string): TaskMeta | null {
  let text: string;
  try { text = fs.readFileSync(filePath, 'utf8'); } catch { return null; }
  return parseTaskText(text);
}

export function parseTaskText(text: string): TaskMeta {
  if (typeof text !== 'string') return {};
  const m = /^---\r?\n([\s\S]*?)\r?\n---/.exec(text);
  if (!m) return {};
  const meta: Record<string, any> = {};
  let listKey: string | null = null;
  for (const line of m[1].split(/\r?\n/)) {
    const trimmed = line.trim();
    if (!trimmed || trimmed.startsWith('#')) continue;
    if (trimmed.startsWith('- ') && listKey) {
      meta[listKey].push(unquote(trimmed.slice(2)));
      continue;
    }
    const kv = /^([a-zA-Z0-9_-]+):\s*(.*)$/.exec(trimmed);
    if (!kv) continue;
    const [, key, raw] = kv;
    const val = raw.trim();
    if (!val) {
      meta[key] = [];
      listKey = key;
    } else if (val.startsWith('[') && val.endsWith(']')) {
      meta[key] = val.slice(1, -1).split(',').map(unquote).filter(Boolean);
      listKey = null;
    } else {
      meta[key] = unquote(val);
      listKey = null;
    }
  }
  return meta;
}

export function loadProjectConfig(rootDir?: string | null): Record<string, any> {
  if (!rootDir) return {};
  const jsonFile = path.join(rootDir, '.devteam.json');
  if (fs.existsSync(jsonFile)) {
    try { return JSON.parse(fs.readFileSync(jsonFile, 'utf8')) || {}; } catch { return {}; }
  }
  const ymlFile = path.join(rootDir, '.devteam.yml');
  if (fs.existsSync(ymlFile)) {
    try {
      const text = fs.readFileSync(ymlFile, 'utf8');
      return parseTaskText(`---\n${text}\n---`);
    } catch { return {}; }
  }
  return {};
}

export function resolveTarget(cwd: string, target: string): string {
  return path.isAbsolute(target) ? path.resolve(target) : path.resolve(cwd, target);
}

export function inside(root: string, abs: string): boolean {
  const rel = path.relative(path.resolve(root), path.resolve(abs));
  return rel === '' || (!rel.startsWith('..') && !path.isAbsolute(rel));
}

function globToRegex(glob: string): RegExp {
  const g = String(glob || '').replace(/\\/g, '/').replace(/^\.\//, '');
  let re = '^';
  for (let i = 0; i < g.length; i++) {
    const c = g[i];
    if (c === '*' && g[i + 1] === '*') {
      if (g[i + 2] === '/') { re += '(?:.*/)?'; i += 2; }
      else { re += '.*'; i += 1; }
    } else if (c === '*') {
      re += '[^/]*';
    } else if (c === '?') {
      re += '[^/]';
    } else if ('\\^$.|+()[]{}'.includes(c)) {
      re += '\\' + c;
    } else {
      re += c;
    }
  }
  re += '$';
  return new RegExp(re);
}

export function matches(relPath: string, patterns?: string[]): boolean {
  if (!Array.isArray(patterns) || !patterns.length) return false;
  const norm = String(relPath || '').replace(/\\/g, '/').replace(/^\.\//, '');
  return patterns.some((p) => globToRegex(p).test(norm));
}

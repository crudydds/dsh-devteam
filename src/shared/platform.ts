// Cross-platform helpers for macOS (darwin), Windows (win32), and Linux.
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

/**
 * Returns true if the package root lives inside `node_modules` (i.e. installed by an end-user
 * via `dsh plugin add dsh-devteam` rather than running directly from a local git checkout).
 */
export function isInstalledInNodeModules(pkgRoot: string): boolean {
  const norm = pkgRoot.replace(/\\/g, '/').toLowerCase();
  return norm.includes('/node_modules/');
}

/**
 * Default workspace roots scanned by the Project Cockpit (in addition to DSH's own workspace.json).
 * Covers common macOS (`~/Projects`, `~/Developer`, `~/Code`) and Windows (`~/Documents/Code`) layouts.
 */
export function defaultWorkspaceRoots(platform: NodeJS.Platform = process.platform): string[] {
  if (platform === 'darwin') {
    return ['~/Projects', '~/Code', '~/Developer', '~/Documents/Code'];
  }
  if (platform === 'win32') {
    return ['~/Documents/Code', '~/Code', '~/Projects'];
  }
  return ['~/Code', '~/Projects', '~/workspace', '~/Documents/Code'];
}

/**
 * Build a child-process `env` that preserves standard developer tool directories on macOS/Linux
 * GUI launches (Electron apps started from Finder/Dock often miss Homebrew & user bin paths).
 */
export function crossPlatformEnv(
  extra: Record<string, string | undefined> = {},
  { platform = process.platform, baseEnv = process.env }: { platform?: NodeJS.Platform; baseEnv?: NodeJS.ProcessEnv } = {},
): NodeJS.ProcessEnv {
  const env: NodeJS.ProcessEnv = { ...baseEnv, ...extra };
  if (platform !== 'win32') {
    const home = os.homedir();
    const curPath = env.PATH || '';
    const parts = curPath.split(':').filter(Boolean);
    const candidates = [
      path.dirname(process.execPath),
      '/opt/homebrew/bin',
      '/opt/homebrew/sbin',
      '/usr/local/bin',
      path.join(home, '.local', 'bin'),
      path.join(home, '.dsh', 'bin'),
      '/usr/bin',
      '/bin',
    ];
    for (const dir of candidates) {
      if (dir && !parts.includes(dir)) parts.push(dir);
    }
    env.PATH = parts.join(':');
  }
  return env;
}

/**
 * Resolve the DSH CLI executable & spawn options safely across macOS, Linux, and Windows.
 * Note: Node 22+ requires `shell: true` to spawn `.cmd` shims on Windows.
 */
export function resolveDshSpawn(platform: NodeJS.Platform = process.platform): { command: string; shell: boolean } {
  if (platform === 'win32') {
    return { command: 'dsh.cmd', shell: true };
  }
  // On macOS, check standard Homebrew / user locations if PATH lookup might miss
  const macCandidates = [
    '/opt/homebrew/bin/dsh',
    '/usr/local/bin/dsh',
    path.join(os.homedir(), '.local', 'bin', 'dsh'),
  ];
  for (const c of macCandidates) {
    if (fs.existsSync(c)) return { command: c, shell: false };
  }
  return { command: 'dsh', shell: false };
}

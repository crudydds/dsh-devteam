// One-Click Cross-Platform Skill Installer for Antigravity, Claude Code, and OpenAI Codex.
//
// Installs a self-contained `dsh-devteam` skill (SKILL.md + scripts/dispatch-dsh.mjs + references/task-template.md)
// so higher-tier reasoning agents can orchestrate DSH DevTeam subscription pools via `dsh headless --json`
// with live progress streaming directly into DSH DevTeam's Project Cockpit.
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { KIT_ROOT } from '../../shared/config';

export type SkillTargetId = 'antigravity' | 'claude-code' | 'codex';

export interface SkillTargetSpec {
  id: SkillTargetId;
  name: string;
  tagline: string;
  detectDir: (homeDir: string) => string;
  skillDir: (homeDir: string) => string;
}

export interface SkillTargetStatus {
  id: SkillTargetId;
  name: string;
  tagline: string;
  detected: boolean;
  installed: boolean;
  version: string | null;
  skillDir: string;
  skillFile: string;
}

export const SKILL_VERSION = '2.5.7';

const TARGETS: SkillTargetSpec[] = [
  {
    id: 'antigravity',
    name: 'Antigravity',
    tagline: 'Google Antigravity 全局技能（~/.gemini/config/skills/dsh-devteam）',
    detectDir: (h) => path.join(h, '.gemini'),
    skillDir: (h) => path.join(h, '.gemini', 'config', 'skills', 'dsh-devteam'),
  },
  {
    id: 'claude-code',
    name: 'Claude Code',
    tagline: 'Anthropic Claude Code 全局技能（~/.claude/skills/dsh-devteam）',
    detectDir: (h) => path.join(h, '.claude'),
    skillDir: (h) => path.join(h, '.claude', 'skills', 'dsh-devteam'),
  },
  {
    id: 'codex',
    name: 'OpenAI Codex',
    tagline: 'OpenAI Codex CLI 全局技能（~/.codex/skills/dsh-devteam）',
    detectDir: (h) => path.join(h, '.codex'),
    skillDir: (h) => path.join(h, '.codex', 'skills', 'dsh-devteam'),
  },
];

const posixPath = (p: string) => p.replace(/\\/g, '/');

function readInstalledVersion(skillDir: string): string | null {
  try {
    const raw = fs.readFileSync(path.join(skillDir, 'SKILL.md'), 'utf8');
    const m = /^devteam-skill-version:\s*([0-9.]+)/m.exec(raw);
    return m ? m[1] : 'installed';
  } catch {
    return null;
  }
}

export function getSkillStatuses({ userHome = os.homedir() }: { userHome?: string } = {}): {
  skillVersion: string;
  cliPath: string;
  targets: SkillTargetStatus[];
} {
  const cliPath = path.join(KIT_ROOT, 'dist', 'bin', 'devteam.mjs');
  const targets: SkillTargetStatus[] = TARGETS.map((t) => {
    const dir = t.skillDir(userHome);
    const skillFile = path.join(dir, 'SKILL.md');
    const installed = fs.existsSync(skillFile);
    return {
      id: t.id,
      name: t.name,
      tagline: t.tagline,
      detected: fs.existsSync(t.detectDir(userHome)),
      installed,
      version: installed ? readInstalledVersion(dir) : null,
      skillDir: dir,
      skillFile,
    };
  });
  return { skillVersion: SKILL_VERSION, cliPath, targets };
}

function buildSkillMarkdown(target: SkillTargetSpec, scriptPosixPath: string): string {
  return `---
name: dsh-devteam
description: >-
  Orchestrate DeepSeek Harness (DSH) and the local dsh-devteam multi-model plugin
  (GLM, MiniMax, OpenCode Go, DeepSeek, OpenRouter, Kimi, etc.) from ${target.name}.
  Use when the user wants ${target.name} to act as architect/lead/reviewer while delegating
  scoped coding, refactoring, tests, cross-vendor review, or overnight batch tasks to DSH
  via \`dsh headless --json\`, with live step-by-step progress visible in the DSH DevTeam Cockpit.
devteam-skill-version: ${SKILL_VERSION}
---

# DSH DevTeam Orchestrator (${target.name} × DSH)

Act as **Architect / Lead / Reviewer** (decomposition, micro-specs, diff review, integration),
and delegate scoped coding, testing, and cross-vendor review to **DSH (\`dsh --profile headless --json\`)**
backed by the user's local subscription pools and DevTeam budget guardrails.

Helper script (zero external dependencies, cross-platform macOS & Windows):
\`node "${scriptPosixPath}" <command>\`

## Standard Workflow

### 1. Check Live Subscription Quotas
\`\`\`bash
node "${scriptPosixPath}" quota
\`\`\`
Optionally refresh DSH routes if pool quotas shifted:
\`\`\`bash
node "${scriptPosixPath}" sync-routes
\`\`\`

### 2. Create a Crisp Task Sheet (\`tasks/T-NNN.md\`)
Never send vague one-liners to DSH. Define explicit \`allow\` globs and \`verify\` commands (see [references/task-template.md](./references/task-template.md)):
\`\`\`bash
node "${scriptPosixPath}" create-task \\
  --cwd "<repo_abs_path>" \\
  --title "Implement feature X" \\
  --role backend \\
  --allow "src/**,test/**" \\
  --verify "npm test" \\
  --goal "Concise spec and edge cases"
\`\`\`
Roles: \`backend\`, \`backend_senior\`, \`frontend\`, \`frontend_quick\`, \`review\`, \`scout\`, \`verifier\`, \`architect\`.

### 3. Dispatch to DSH Headless (with Live Cockpit Streaming)
\`\`\`bash
# Isolated git worktree coding task (branch task/T-NNN)
node "${scriptPosixPath}" dispatch \\
  --cwd "<repo_abs_path>" \\
  --task T-001 \\
  --role backend \\
  --worktree

# Readonly review / scout / verification task
node "${scriptPosixPath}" dispatch \\
  --cwd "<repo_abs_path>" \\
  --role review \\
  --readonly \\
  --prompt "Review git diff main...task/T-001 for bugs, security issues, and missing tests."
\`\`\`
Live visibility:
- Streams step & tool-call progress lines to \`stderr\` in real time.
- Simultaneously writes telemetry to \`~/.dsh/devteam/live-runs.json\` so the user can watch live in **DSH Desktop → DevTeam → 项目驾驶舱** (with a one-click Stop button).
- Check or stop running workers anytime:
  \`\`\`bash
  node "${scriptPosixPath}" runs
  node "${scriptPosixPath}" kill --id <runId>
  \`\`\`

### 4. Review, Clean Relay Rework, and Merge
1. Inspect \`git -C "<repo>" diff --stat main...task/T-001\` and \`tasks/T-001.receipt.md\`.
2. If rework is needed, generate a compact ~3–5K Clean Relay prompt instead of resuming a bloated session:
   \`\`\`bash
   node "${scriptPosixPath}" relay --cwd "<repo_abs_path>" --task T-001
   \`\`\`
3. Merge cleanly into \`main\`:
   \`\`\`bash
   node "${scriptPosixPath}" merge --cwd "<repo_abs_path>" --task T-001
   \`\`\`

### 5. Sync Project Progress to DSH Cockpit & Nightly Queue
\`\`\`bash
node "${scriptPosixPath}" handoff --cwd "<repo_abs_path>" --note "Completed T-001; next: T-002"
node "${scriptPosixPath}" enqueue-nightly --cwd "<repo_abs_path>" --task T-002 --role backend
\`\`\`

## Guardrails
- Always use \`--worktree\` for non-trivial edits so parallel DSH workers never collide on files.
- Ensure the target repo has at least one git commit before using \`--worktree\`.
- Never bypass user quotas, spend modes, or credentials — always dispatch through DSH's configured providers.
`;
}

function buildDispatchWrapperScript(installedCliPath: string): string {
  const safeCli = posixPath(installedCliPath);
  return `#!/usr/bin/env node
// Auto-generated by dsh-devteam v${SKILL_VERSION} Skill Installer (cross-platform macOS / Windows / Linux).
// Delegates cleanly to the installed \`dsh-devteam\` CLI bundle (zero external dependencies).
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawnSync } from 'node:child_process';

const INSTALLED_CLI = ${JSON.stringify(safeCli)};

function resolveDevteamCli() {
  const dshHome = process.env.DSH_HOME || path.join(os.homedir(), '.dsh');
  const candidates = [
    process.env.DEVTEAM_CLI,
    process.env.DEVTEAM_ROOT ? path.join(process.env.DEVTEAM_ROOT, 'dist', 'bin', 'devteam.mjs') : null,
    INSTALLED_CLI,
    path.join(dshHome, 'profiles', 'desktop', 'node_modules', 'dsh-devteam', 'dist', 'bin', 'devteam.mjs'),
    path.join(dshHome, 'profiles', 'web', 'node_modules', 'dsh-devteam', 'dist', 'bin', 'devteam.mjs'),
    path.join(dshHome, 'profiles', 'headless', 'node_modules', 'dsh-devteam', 'dist', 'bin', 'devteam.mjs'),
  ].filter(Boolean);

  for (const c of candidates) {
    if (fs.existsSync(c)) return c;
  }
  console.error('[dsh-devteam] Could not locate installed dsh-devteam CLI. Please reinstall dsh-devteam in DSH or set DEVTEAM_ROOT.');
  process.exit(1);
}

const cli = resolveDevteamCli();
const res = spawnSync(process.execPath, [cli, ...process.argv.slice(2)], {
  stdio: 'inherit',
  windowsHide: true,
});
process.exit(res.status ?? 1);
`;
}

const TASK_TEMPLATE_MD = `# Task Sheet & Project Config Reference

## Minimal \`tasks/T-NNN.md\`

\`\`\`markdown
---
id: T-001
title: "Implement feature X"
role: backend
risk: low
workflow: standard
allow: ["src/feature/**", "test/feature/**"]
deny: ["package.json"]
verify: ["npm test"]
---

# T-001 Implement feature X

## 目标
Clear functional outcome and edge cases.

## 微规格（Micro-Spec）
- Input/Output contract or API shape
- Key files to create/edit
- Error handling requirements

## 验收标准
- [ ] Core logic implemented within \`allow\` scope
- [ ] Unit tests added and passing
- [ ] Write \`tasks/T-001.receipt.md\` with \`状态: 完成\` and verification summary
\`\`\`

## Optional Project-Local \`.devteam.yml\`

\`\`\`yaml
# workflowMode: fast | standard | strict
workflowMode: standard
leadWritable:
  - docs/**
  - tasks/**
  - README.md
\`\`\`
`;

export function installSkill(
  targetId: SkillTargetId,
  { userHome = os.homedir(), cliPath }: { userHome?: string; cliPath?: string } = {},
): { ok: boolean; target: SkillTargetId; skillDir: string; version: string; message: string } {
  const target = TARGETS.find((t) => t.id === targetId);
  if (!target) throw new Error(`未知目标客户端：${targetId}`);

  const dir = target.skillDir(userHome);
  const scriptsDir = path.join(dir, 'scripts');
  const refsDir = path.join(dir, 'references');
  fs.mkdirSync(scriptsDir, { recursive: true });
  fs.mkdirSync(refsDir, { recursive: true });

  const scriptFile = path.join(scriptsDir, 'dispatch-dsh.mjs');
  const resolvedCli = cliPath || path.join(KIT_ROOT, 'dist', 'bin', 'devteam.mjs');

  fs.writeFileSync(path.join(dir, 'SKILL.md'), buildSkillMarkdown(target, posixPath(scriptFile)), 'utf8');
  fs.writeFileSync(scriptFile, buildDispatchWrapperScript(resolvedCli), 'utf8');
  fs.writeFileSync(path.join(refsDir, 'task-template.md'), TASK_TEMPLATE_MD, 'utf8');
  try { fs.chmodSync(scriptFile, 0o755); } catch { /* ignore on Windows */ }

  return {
    ok: true,
    target: targetId,
    skillDir: dir,
    version: SKILL_VERSION,
    message: `已安装 dsh-devteam Skill (v${SKILL_VERSION}) 到 ${target.name}（${dir}）`,
  };
}

export function uninstallSkill(
  targetId: SkillTargetId,
  { userHome = os.homedir() }: { userHome?: string } = {},
): { ok: boolean; target: SkillTargetId; removed: boolean; message: string } {
  const target = TARGETS.find((t) => t.id === targetId);
  if (!target) throw new Error(`未知目标客户端：${targetId}`);
  const dir = target.skillDir(userHome);
  if (!fs.existsSync(dir)) {
    return { ok: true, target: targetId, removed: false, message: `${target.name} 未安装此 Skill` };
  }
  fs.rmSync(dir, { recursive: true, force: true });
  return { ok: true, target: targetId, removed: true, message: `已从 ${target.name} 卸载 dsh-devteam Skill` };
}

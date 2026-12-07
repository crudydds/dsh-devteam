import fs from 'node:fs';
import path from 'node:path';
import { execFileSync } from 'node:child_process';
import { KIT_ROOT } from '../../shared/config';
import { crossPlatformEnv } from '../../shared/platform';
import { activePark, bindingWindow, clearPool, loadProbeSnapshot, parkPool } from '../../shared/state';
import { checkoutRoot } from '../../shared/repo';
import { budgetViewOf } from './budget';
import { buildCleanRelayPack, generateHandoffSnapshot } from './handoff';
import { setSessionMode } from './mode';
import type { DshAgent } from '../../types/dsh';
import type { BudgetState, DevTeamConfig } from '../../types/model';

const HELP = [
  'DevTeam v2 命令：',
  '  /team mode [on|off]           查看或切换当前会话 Team 模式',
  '  /team status                  查看当前会话上下文水位、步数与缓存命中率',
  '  /team handoff [备注]          一键生成 30 行 docs/STATUS.md 交接快照（新会话自动加载）',
  '  /team relay T-NNN             生成精简干净接力包（替代 300K 脏上下文返工）',
  '  /team quota [park|clear ...]  查看各额度池实时余量与停用状态',
  '  /team roles                   查看各角色备选链与熔断护栏配置',
  '  /team init                    在当前仓库初始化 DevTeam 项目模板',
  '  /team task T-NNN [标题]       从模板创建任务单',
  '  /team worktree T-NNN          创建隔离分支 task/T-NNN 与 worktree',
].join('\n');

const fmtK = (n: number) => (n >= 1e6 ? `${(n / 1e6).toFixed(2)}M` : `${Math.round(n / 1000)}K`);

export function handleTeamCommand({
  rawInput, agent, cfg, home, cwd, isTeamOn, budgetState, hasModeHandle,
}: {
  rawInput: string;
  agent?: DshAgent;
  cfg: DevTeamConfig;
  home?: string;
  cwd: string;
  isTeamOn: boolean;
  budgetState?: BudgetState;
  hasModeHandle?: boolean;
}): string {
  const parts = String(rawInput || '').trim().split(/\s+/).filter(Boolean);
  const sub = (parts[0] || 'help').toLowerCase();

  if (sub === 'help' || sub === '-h' || sub === '--help') return HELP;

  if (sub === 'mode') {
    const arg = parts[1]?.toLowerCase();
    if (!arg) return `Team 模式：${isTeamOn ? '开启' : '关闭'}（本会话）。用 /team mode on 或 /team mode off 切换。`;
    if (arg !== 'on' && arg !== 'off') return '用法：/team mode [on|off]';
    if (!hasModeHandle || !agent?.session) return '当前环境不支持会话级投影开关，请改用 $DSH_HOME/team-mode。';
    const on = setSessionMode(agent.session, arg === 'on');
    return on
      ? 'Team 模式已开启：总管围栏、子代理熔断护栏、验收门禁与故障切换已激活。'
      : 'Team 模式已关闭：插件不再介入本会话及子代理的围栏与门禁。';
  }

  if (sub === 'status' || sub === 'budget') {
    const v = budgetViewOf(budgetState);
    const flag = v.level === 'danger' ? '🔴 过高' : v.level === 'warn' ? '🟡 偏高' : '🟢 健康';
    return [
      `会话健康度：${flag}`,
      `- 当前上下文：${fmtK(v.promptTokens)}（峰值 ${fmtK(v.peakPromptTokens)}）`,
      `- 累计步数：${v.steps} 步 / ${v.turns} 轮，压缩 ${v.compactions} 次`,
      `- 累计消耗：${fmtK(v.totalTokens)}（缓存命中率 ${v.cacheHitPct}%）`,
      ...(v.hint ? [`- 建议：${v.hint}`] : []),
    ].join('\n');
  }

  if (sub === 'handoff') {
    const note = parts.slice(1).join(' ');
    const snap = generateHandoffSnapshot({ cwd, note, budgetState });
    return `已生成交接快照：${snap.file}\n现在可以直接开一个新会话，DevTeam 会自动注入这份 30 行进度快照，上下文从 0K 轻装继续！`;
  }

  if (sub === 'relay') {
    const id = parts[1];
    if (!id) return '用法：/team relay T-001';
    const pack = buildCleanRelayPack({ workspacePath: cwd, taskId: id });
    return `已生成 ${id} 干净接力包（约 ${pack.estimatedTokens} tokens）：\n\n${pack.prompt}`;
  }

  if (sub === 'quota') {
    const action = parts[1]?.toLowerCase();
    if (action === 'park' && parts[2]) {
      const hours = parts[3] !== undefined ? Number(parts[3]) : 0;
      parkPool(parts[2], { hours, reason: '手动停用（/team）', home });
      return `已停用额度池 ${parts[2]}（${hours === 0 ? '直到手动启用' : `${hours} 小时`}）。`;
    }
    if (action === 'clear') {
      clearPool(parts[2] || null, { home });
      return parts[2] ? `已恢复额度池 ${parts[2]}。` : '已清除全部停用记录。';
    }
    const snap = loadProbeSnapshot(home);
    const lines = [`额度池状态（最近探测：${snap.checkedAt || '尚未探测'}）：`];
    for (const [pid, spec] of Object.entries(cfg.pools || {})) {
      const park = activePark(pid, { home });
      const p = snap.pools?.[pid];
      const b = bindingWindow(p?.windows);
      const stateText = park
        ? (park.manual ? '已停用（手动）' : `等重置 ${park.untilText}`)
        : (b && b.remaining <= 0 ? `等重置（${b.label} 0%）` : '可用');
      const detail = p?.windows?.length
        ? p.windows.map((w) => `${w.label} ${Math.round(w.remaining * 100)}%`).join(' / ')
        : (p?.balance ? `余额 ${p.balance.amount} ${p.balance.currency}` : (spec.metered ? '按量兜底' : '无窗口数据'));
      lines.push(`- ${spec.label || pid}（${pid}）：[${stateText}] ${detail}`);
    }
    return lines.join('\n');
  }

  if (sub === 'roles') {
    const lines = ['角色备选链与护栏：'];
    for (const [r, spec] of Object.entries(cfg.roles || {})) {
      const g = spec.guardrails || {};
      const lim = r === 'lead'
        ? `上下文 ${Math.round((g.softContextTokens || 120000) / 1000)}K/${Math.round((g.hardContextTokens || 180000) / 1000)}K`
        : `步数 ${g.softSteps || 40}/${g.hardSteps || 80} · 上下文 ${Math.round((g.softContextTokens || 140000) / 1000)}K/${Math.round((g.hardContextTokens || 220000) / 1000)}K`;
      lines.push(`- ${spec.label || r} (${r}): ${(spec.chain || []).join(' → ')}  [${lim}]`);
    }
    return lines.join('\n');
  }

  if (sub === 'init') {
    const root = checkoutRoot(cwd) || cwd;
    const tplRoot = path.join(KIT_ROOT, 'templates', 'project');
    const created: string[] = [];
    for (const rel of ['AGENTS.md', 'Makefile', '.devteam.yml', 'tasks/TEMPLATE.md', 'tasks/TEMPLATE.receipt.md']) {
      const src = path.join(tplRoot, rel);
      const dst = path.join(root, rel);
      if (!fs.existsSync(src) || fs.existsSync(dst)) continue;
      fs.mkdirSync(path.dirname(dst), { recursive: true });
      fs.copyFileSync(src, dst);
      created.push(rel);
    }
    return created.length ? `已初始化项目模板：\n${created.map((f) => `- ${f}`).join('\n')}` : '模板文件均已存在，未覆盖。';
  }

  if (sub === 'task') {
    const id = parts[1];
    if (!id || !/^T-[A-Za-z0-9_-]+$/i.test(id)) return '用法：/team task T-001 [任务标题]';
    const title = parts.slice(2).join(' ') || id;
    const root = checkoutRoot(cwd) || cwd;
    const dst = path.join(root, 'tasks', `${id}.md`);
    if (fs.existsSync(dst)) return `任务单已存在：tasks/${id}.md`;
    const tplPath = fs.existsSync(path.join(root, 'tasks', 'TEMPLATE.md'))
      ? path.join(root, 'tasks', 'TEMPLATE.md')
      : path.join(KIT_ROOT, 'templates', 'project', 'tasks', 'TEMPLATE.md');
    let body = fs.existsSync(tplPath)
      ? fs.readFileSync(tplPath, 'utf8')
      : `---\nid: ${id}\ntitle: "${title}"\nrole: backend\nallow: []\ndeny: []\nverify: ["make verify-fast"]\n---\n\n# ${id} ${title}\n`;
    body = body.replaceAll('T-NNN', id).replaceAll('<任务标题>', title);
    fs.mkdirSync(path.dirname(dst), { recursive: true });
    fs.writeFileSync(dst, body, 'utf8');
    return `已创建任务单：tasks/${id}.md（请补全 allow/验收标准并提交到 main 再建 worktree）。`;
  }

  if (sub === 'worktree') {
    const id = parts[1];
    if (!id || !/^T-[A-Za-z0-9_-]+$/i.test(id)) return '用法：/team worktree T-001';
    const root = checkoutRoot(cwd);
    if (!root) return '当前目录不是 git 仓库。';
    const wt = path.join(root, '.agents', 'worktrees', id);
    if (fs.existsSync(wt)) return `worktree 已存在：${wt}`;
    fs.mkdirSync(path.dirname(wt), { recursive: true });
    const branch = `task/${id}`;
    try {
      execFileSync('git', ['-C', root, 'worktree', 'add', '-b', branch, wt, 'HEAD'], { stdio: 'pipe', windowsHide: true, env: crossPlatformEnv() });
    } catch {
      execFileSync('git', ['-C', root, 'worktree', 'add', wt, branch], { stdio: 'pipe', windowsHide: true, env: crossPlatformEnv() });
    }
    return `已创建隔离工作区：${wt}（分支 ${branch}）。`;
  }

  return `未知子命令：${sub}\n\n${HELP}`;
}

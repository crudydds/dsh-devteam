import fs from 'node:fs';
import path from 'node:path';
import { defaultConfigPath, dshHome, KIT_ROOT, loadConfig, saveConfig, validateConfig } from '../shared/config';
import { activePark, bindingWindow } from '../shared/state';
import { loadAdapters, probeAllPools, userProvidersDir } from '../host/providers/registry';
import { buildDefaultConfigFromDsh, mergeDshIntoConfig } from '../host/providers/discover';
import { maskSecret, resolveSecret } from '../host/providers/env';
import { buildUsageAnalytics } from '../host/analytics/forecast';
import { handleTeamCommand } from '../host/runtime/commands';
import { runSetup } from './setup';

const args = process.argv.slice(2);
const cmd = (args[0] || 'help').toLowerCase();
const hasFlag = (f: string) => args.includes(f);
const flagVal = (f: string, fallback: string) => {
  const i = args.indexOf(f);
  return i >= 0 && args[i + 1] && !args[i + 1].startsWith('--') ? args[i + 1] : fallback;
};

const fmtK = (n: number) =>
  n >= 1e9 ? `${(n / 1e9).toFixed(2)}B` : n >= 1e6 ? `${(n / 1e6).toFixed(2)}M` : n >= 1e3 ? `${(n / 1e3).toFixed(1)}K` : String(Math.round(n || 0));

const HELP = `dsh-devteam CLI (macOS & Windows · Zero-Dependency Node ESM)

Usage:
  dsh-devteam discover [--profile desktop] [--force]
                                    自动扫描 DSH 已配置的供应商与模型，生成/同步默认 DevTeam 配置
  dsh-devteam check                 校验配置与角色工具唯一性
  dsh-devteam quota [--json]        并发探测所有订阅池额度与余额
  dsh-devteam usage [--range 7d] [--json]
                                    分析全量会话 Token 消耗、成本与异常诊断
  dsh-devteam setup [--profile desktop] [--dry-run] [--no-probe]
                                    安全生成/更新 DSH Profile 委派路由（绝不指向已空池）
  dsh-devteam doctor                全面自检环境、凭据、探针、插件与自定义适配器
  dsh-devteam init                  在当前目录初始化项目模板
  dsh-devteam scaffold-provider <id> 在 ~/.dsh/devteam/providers/<id>.ts 生成强类型供应商模板
`;

async function main(): Promise<number> {
  if (cmd === 'help' || cmd === '-h' || cmd === '--help') {
    console.log(HELP);
    return 0;
  }

  if (cmd === 'discover') {
    const profile = flagVal('--profile', 'desktop');
    const force = hasFlag('--force');
    const target = defaultConfigPath();
    if (force || !fs.existsSync(target)) {
      const { config, discovered } = buildDefaultConfigFromDsh({ profile });
      saveConfig(config, { file: target });
      console.log(`已从 DSH (${profile}) 自动发现 ${discovered.length} 个供应商、${Object.keys(config.channels).length} 个模型通道，写入默认配置：${target}`);
    } else {
      const merged = mergeDshIntoConfig(loadConfig({ file: target }), { profile });
      saveConfig(merged.config, { file: target });
      console.log(`已将 DSH (${profile}) 资源非破坏性同步至 ${target}（新增池 ${merged.addedPools.length} 个，新增通道 ${merged.addedChannels.length} 个）。`);
    }
    return 0;
  }

  if (cmd === 'check') {
    const cfg = loadConfig();
    const errs = validateConfig(cfg);
    if (errs.length) {
      console.error('配置校验失败：');
      for (const e of errs) console.error('  -', e);
      return 1;
    }
    console.log(`配置校验通过：${Object.keys(cfg.pools).length} 个池，${Object.keys(cfg.channels).length} 个通道，${Object.keys(cfg.roles).length} 个角色。`);
    for (const [r, spec] of Object.entries(cfg.roles)) {
      console.log(`  ${r.padEnd(15)} -> ${(spec.chain || []).join(' → ')}`);
    }
    return 0;
  }

  if (cmd === 'quota') {
    const cfg = loadConfig();
    const t0 = Date.now();
    const snap = await probeAllPools(cfg, { persist: true });
    if (hasFlag('--json')) { console.log(JSON.stringify(snap, null, 2)); return 0; }
    console.log(`额度探测完成（${Date.now() - t0} ms，时间 ${snap.checkedAt}）：`);
    for (const [pid, info] of Object.entries(snap.pools)) {
      const meta = cfg.pools[pid] || {};
      const park = activePark(pid);
      const b = bindingWindow(info.windows);
      const st = park ? (park.manual ? '已停用' : `等重置 ${park.untilText}`) : (b && b.remaining <= 0 ? '等重置' : info.error ? '探测失败' : '可用');
      const detail = info.windows?.length
        ? info.windows.map((w) => `${w.label} ${Math.round(w.remaining * 100)}%`).join(' | ')
        : info.balance ? `余额 ${info.balance.amount} ${info.balance.currency}` : (info.error || '无窗口');
      console.log(`  ${(meta.label || pid).padEnd(16)} [${st}]  ${detail}`);
    }
    return 0;
  }

  if (cmd === 'usage') {
    const cfg = loadConfig();
    const range = flagVal('--range', '7d');
    const metric = flagVal('--metric', 'weighted');
    const data = buildUsageAnalytics(cfg, { range, metric });
    if (hasFlag('--json')) { console.log(JSON.stringify(data, null, 2)); return 0; }
    const k = data.kpi;
    console.log(`DevTeam 用量报告（最近 ${range}）：`);
    console.log(`  会话数：${k.sessionCount} | 总步数：${k.totalSteps} | 缓存命中率：${k.cacheHitPct}%`);
    console.log(`  总消耗：${fmtK(k.totalTokens)} | 加权：${fmtK(k.weightedTokens)} | 等效费用：¥${k.equivalentCost}`);
    console.log(`  均步上下文：${fmtK(k.avgPromptPerStep)} [${k.contextHealth}] | 异常会话：${k.anomalyCount} 个`);
    if (data.anomalies.length) {
      console.log('\n异常高耗会话 Top 5：');
      for (const s of data.anomalies.slice(0, 5)) {
        console.log(`  - ${s.title.slice(0, 34).padEnd(36)} ${fmtK(s.totalTokens).padStart(7)} (${s.steps}步, 均窗 ${fmtK(s.avgPromptPerStep)}) [${s.anomalies.join(', ')}]`);
      }
    }
    return 0;
  }

  if (cmd === 'setup') {
    const profile = flagVal('--profile', 'desktop');
    const dryRun = hasFlag('--dry-run');
    const probe = !hasFlag('--no-probe');
    const res = await runSetup({ profile, dryRun, probe });
    console.log(`\n${dryRun ? '[DRY-RUN] ' : ''}Profile "${profile}" 委派路由决策：`);
    for (const d of res.decisions) {
      const warn = d.metered ? ' [⚠ 按量兜底]' : '';
      console.log(`  ${d.role.padEnd(15)} (${d.tool.padEnd(18)}) -> ${d.channel} (${d.provider}/${d.model})${warn}  // ${d.reason}`);
    }
    if (dryRun) console.log('\n预览补丁块：\n' + res.yamlBlock);
    else {
      console.log(`\n已写入受管块至：${res.patchFile}`);
      console.log(`挂载统一插件包：dsh plugin --profile ${profile} add "${KIT_ROOT}"`);
    }
    return 0;
  }

  if (cmd === 'doctor') {
    const cfg = loadConfig();
    const home = dshHome();
    const adapters = await loadAdapters({ home });
    console.log('DevTeam v2 Doctor');
    console.log(`  Node.js:       ${process.version}`);
    console.log(`  DSH_HOME:      ${home}`);
    console.log(`  Kit Root:      ${KIT_ROOT}`);
    console.log(`  Host Bundle:   ${fs.existsSync(path.join(KIT_ROOT, 'dist/host/index.js')) ? 'OK' : 'MISSING (run npm run build)'}`);
    console.log(`  Client Bundle: ${fs.existsSync(path.join(KIT_ROOT, 'dist/client.js')) ? 'OK' : 'MISSING (run npm run build)'}`);
    console.log(`  Adapters:      ${[...adapters.keys()].join(', ')}`);
    console.log(`  Custom Dir:    ${userProvidersDir(home)} (supports .ts & .js)`);
    const errs = validateConfig(cfg);
    console.log(`  Config Check:  ${errs.length ? `FAIL (${errs.length} errors)` : 'OK'}`);
    console.log('\n凭据检查（env / $DSH_HOME/.env）：');
    for (const [pid, spec] of Object.entries(cfg.pools)) {
      const envName = spec.authEnv || (spec.adapter ? adapters.get(spec.adapter)?.defaultAuthEnv : undefined);
      if (!envName) { console.log(`  ${pid.padEnd(15)} 无需密钥`); continue; }
      const val = resolveSecret(envName, { home });
      console.log(`  ${pid.padEnd(15)} ${envName.padEnd(26)} ${val ? `OK (${maskSecret(val)})` : 'MISSING'}`);
    }
    return errs.length ? 1 : 0;
  }

  if (cmd === 'init') {
    console.log(handleTeamCommand({ rawInput: 'init', cfg: loadConfig(), cwd: process.cwd(), isTeamOn: true }));
    return 0;
  }

  if (cmd === 'scaffold-provider') {
    const id = args[1];
    if (!id || !/^[a-z0-9-]+$/.test(id)) {
      console.error('用法：devteam scaffold-provider <adapter-id>');
      return 1;
    }
    const dir = userProvidersDir();
    fs.mkdirSync(dir, { recursive: true });
    const dst = path.join(dir, `${id}.ts`);
    if (fs.existsSync(dst)) { console.error(`已存在：${dst}`); return 1; }
    fs.writeFileSync(dst, `// Custom DevTeam Provider Adapter: ${id}
// Auto-loaded natively by DSH Node 24+ from ~/.dsh/devteam/providers/${id}.ts
export default {
  id: '${id}',
  name: '${id} Subscription',
  vendor: '${id}',
  brandColor: '#ec4899',
  defaultAuthEnv: '${id.toUpperCase().replace(/-/g, '_')}_API_KEY',
  description: '自定义供应商订阅探针',
  wallPatterns: ['(?i)quota.?exceeded'],

  async probeQuota({ secret, poolConfig }: { secret: string | null; poolConfig?: { probeUrl?: string } }) {
    if (!secret) throw new Error('缺少密钥');
    const url = poolConfig?.probeUrl || 'https://api.example.com/v1/quota';
    const res = await fetch(url, { headers: { Authorization: \`Bearer \${secret}\` } });
    if (!res.ok) throw new Error(\`HTTP \${res.status}\`);
    const data: any = await res.json();
    return {
      windows: [
        { key: 'daily', label: '每日', remaining: Math.max(0, Math.min(1, 1 - (data.usedPercent || 0) / 100)), resetsAt: data.resetsAt || null },
      ],
    };
  },
};
`, 'utf8');
    console.log(`已生成 TypeScript 自定义供应商适配器模板：${dst}`);
    return 0;
  }

  console.error(`未知命令：${cmd}\n`);
  console.log(HELP);
  return 1;
}

main().then((code) => process.exit(code || 0)).catch((e) => {
  console.error(e?.message || e);
  process.exit(1);
});

import { exec } from 'node:child_process';
import { dshHome, KIT_ROOT } from '../../../shared/config';
import type { ProviderAdapter } from '../../../types/model';

const adapter: ProviderAdapter = {
  id: 'command',
  name: '自定义命令脚本探针',
  vendor: 'custom',
  brandColor: '#64748b',
  defaultAuthEnv: '',
  description: '调用自定义脚本（返回 JSON windows 或 0~1 小数）查询任意私有额度',
  wallPatterns: [],

  async probeQuota({ poolConfig = {}, home }) {
    const raw = poolConfig.probeCommand;
    if (!raw) throw new Error('command 适配器需要配置 probeCommand');
    const cmd = String(raw).replaceAll('{kit}', KIT_ROOT);
    const stdout = await new Promise<string>((resolve, reject) => {
      exec(cmd, {
        timeout: 20_000,
        maxBuffer: 1024 * 1024,
        windowsHide: true,
        env: { ...process.env, DSH_HOME: dshHome(home) },
      }, (err, out, stderr) => {
        if (err) reject(new Error((stderr || err.message || '命令执行失败').trim().slice(0, 180)));
        else resolve(String(out || '').trim());
      });
    });

    if (stdout.startsWith('{')) {
      const parsed = JSON.parse(stdout);
      return { windows: Array.isArray(parsed.windows) ? parsed.windows : [], balance: parsed.balance || null };
    }
    const last = Number(stdout.split(/\s+/).at(-1));
    if (!Number.isFinite(last) || last < 0 || last > 1) {
      throw new Error(`命令输出无法解析为 0..1 小数：${stdout.slice(0, 80)}`);
    }
    return { windows: [{ key: 'default', label: '额度', remaining: last, resetsAt: null }] };
  },
};

export default adapter;

ORCA is better
https://github.com/stablyai/orca




# dsh-devteam — DeepSeek Harness 个人开发者多模型团队与项目驾驶舱插件

> **支持 macOS / Windows / Linux · TypeScript + React TSX 单一 Bundle · 运行态零依赖 · 无需 Python**

`dsh-devteam` 面向使用 **DeepSeek Harness (DSH)** 的个人开发者与小团队，把多订阅池额度治理、Token 熔断护栏、项目驾驶舱与模型体检合为一体：

- **实时项目驾驶舱（默认首屏，5 秒自动刷新）**：`待我处理（Needs Me）` 跨项目行动收件箱（受阻 / 待合并 / 返工 / 未提交改动）+ 多项目进度全景（分支、近 3 条提交、`docs/STATUS.md` 下一步、活跃会话、7 天 Token/成本）+ 一键合并 / 干净接力 / 夜间队列；
- **Token 利用率最大化**：基于 DSH 原生 `sessionProjections` 实时追踪上下文水位、步数与串行工具次数，输入框自带水位徽标与「⚡ 交接快照」按钮；子代理软/硬熔断防失控；「用完即废」衰减优先路由 + KV Cache 通道粘性 + 省钱/平衡/冲刺三档花费策略与日/月现金红线；
- **精准用量与诚实 ROI 审计**：原生增量缓存解析 `session.v4.jsonl.zstd` 逐条消息精确归因（彻底解决多模型会话串账）；按量池自动追踪余额实测扣款；近 30 天真实累计 ROI 联动实时探针窗口消耗；
- **按角色归一化 5 维模型体检**：针对 `lead` / `backend` / `frontend` / `review` / `scout` / `verifier` 独立基线，用 P50 中位数评估收敛效率、工具并行度、上下文缓存、单位产出效率与稳定性（样本 `<3` 自动标样本不足）；
- **插件化供应商扩展（内置 11 种适配器）**：开箱内置**智谱 GLM、MiniMax、OpenCode Go、DeepSeek、OpenRouter、Moonshot Kimi、硅基流动 SiliconFlow、One-API / New-API 中转站、OpenAI 兼容站（OpenAI / 阿里百炼 / 火山方舟 / Gemini / Groq / xAI 等）、零代码通用 HTTP（JSONPath）与命令探针**，支持首次自动从 DSH 发现绑定，也支持 UI 内「+ 接入新供应商」向导及 `~/.dsh/devteam/providers/*.ts|.js` 热加载；
- **上级 Agent 指挥 Skill 一键安装**：控制台顶栏内置 **「🧩 指挥 Skill」** 入口，可一键把 `dsh-devteam` 指挥技能安装到 **Antigravity / Claude Code / OpenAI Codex**，让顶级模型作为架构师与审核者向 DSH DevTeam 下发任务、跨厂商复核，并在驾驶舱实时观看 Subagent 执行动态。

---

## 安装指南（macOS & Windows）

前置条件：已安装 **DeepSeek Harness (DSH)** Desktop 或 CLI（内置 Node >= 22，无需额外运行依赖）。

### 方式 1：直接从 GitHub 一行安装（推荐，macOS & Windows 通用）

**macOS / Linux：**
```bash
dsh plugin --profile desktop add github:crudydds/dsh-devteam#v2.5.7
```

**Windows (PowerShell)：**
```powershell
dsh plugin --profile desktop add github:crudydds/dsh-devteam#v2.5.7
```

> 如需在无头 CLI（`dsh headless`）中也启用 DevTeam 护栏与路由，再执行一次：
> ```bash
> dsh plugin --profile headless add github:crudydds/dsh-devteam#v2.5.7
> ```

### 方式 2：从 npm 安装（发布至 npm 后）

```bash
dsh plugin --profile desktop add dsh-devteam
```

### 方式 3：本地克隆开发安装

```bash
git clone https://github.com/crudydds/dsh-devteam.git
cd dsh-devteam
npm install && npm run build
# macOS / Linux:
dsh plugin --profile desktop add "$(pwd)"
# Windows (PowerShell):
dsh plugin --profile desktop add "$PWD"
```

---

## 首次使用（零配置开箱即用，无需手改 JSON）

1. **重启 DSH Desktop**：安装完成后重启桌面端，插件会**首次自动扫描你在 DSH 中已配置的所有供应商与模型**（`cordis.patch.yml` + `.env`），智能编排 9 个团队角色的默认备选链，并持久化生成 **`~/.dsh/devteam/config.json`**（以后升级插件绝不覆盖）。
2. **随时同步新增资源**：如果你之后在 DSH 设置里新加了任何厂商或模型（如 Kimi / 阿里百炼 / OpenRouter / Claude / 自定义中转站），只需打开 **DevTeam →「资源池与供应商」→「🔄 从 DSH 同步资源」** 一键增量导入。
3. **一键同步委派路由**：打开 **DevTeam →「角色与体检」**，点击右上角 **「⚡ 同步委派路由到 DSH」**，再重启一次 DSH Desktop，所有子代理角色即自动绑定到最优模型。

---

## 常用对话指令与 CLI

在 DSH 任意会话输入框中使用：
- `/team mode [on|off]` — 开启/关闭当前会话团队模式
- `/team status` — 查看上下文水位、步数、缓存命中率
- `/team handoff [备注]` — 一键生成 ≤30 行 `docs/STATUS.md`（新开 0K 会话自动注入）
- `/team relay T-NNN` — 打包任务单 + `git diff --stat` + 回执生成 ~3–5K 干净接力 Prompt
- `/team worktree T-NNN` — 创建独立任务隔离工作区（`.agents/worktrees/T-NNN`）

命令行工具（通过 npm 全局/本地安装均可）：
```bash
dsh-devteam doctor                         # 自检环境、配置与已安装的外部指挥 Skill
dsh-devteam quota                          # 并发探测全部订阅池实时额度
dsh-devteam usage --range 7d               # 查看近 7 天精确用量报告
dsh-devteam setup --profile desktop        # 命令行同步委派路由
dsh-devteam install-skill all              # 安装指挥 Skill 到 Antigravity / Claude Code / Codex
dsh-devteam dispatch --cwd . --prompt "…"  # 无头下发任务给 DSH DevTeam（实时流式输出并同步驾驶舱）
dsh-devteam runs                           # 查看当前正在运行的 Subagent 实时动态
dsh-devteam scaffold-provider foo          # 生成自定义 TypeScript 供应商适配器模板
```

---

## 本地开发与发布校验

```bash
npm install
npm run typecheck   # TypeScript 严格检查
npm test            # 构建 dist/ 并运行全部单元测试
npm run dev         # 监听 src/ 自动热编译（~30ms）
npm pack --dry-run  # 预览将发布到 npm 的文件清单
```

## License

MIT

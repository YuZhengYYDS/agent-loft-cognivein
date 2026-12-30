# 智脉 · CogniVein

> 像 Git 开分支一样的可视化人机协作沙盘、实时任务自动同步、0-Token 质检门禁与决策归档插件（Agent Loft Plugin `v0.4.0`）
> **Git-Branching Visual Human-AI Collaboration Sandbox, Live Mission Sync, 0-Token Quality Gate & Decision Archive Plugin for Agent Loft (`v0.4.0`)**

[中文指南](#中文指南) · [English Guide](#english-guide) · [用户手册 / User Guide](docs/USER_GUIDE.md) · [v0.1 契约 / Contract](docs/CONTRACT.md) · [v0.3 契约 / v0.3.0 Contract](docs/CONTRACT-v0.3.md)

| 属性 / Property         | 值 / Value                                                                                                                                                                    |
| ----------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| **Plugin ID**           | `cognivein`（本地安装键 / Local key：`local.cognivein`）                                                                                                                      |
| **Version**             | `0.4.0` (`manifestVersion: 2`, `pluginApi: 1`; declared 6 capabilities unchanged from `v0.2.1`/`0.3.0`, target `needsReconsent: false` — determined during host installation) |
| **Target Host**         | Agent Loft `>=1.4.300`（已验证 / Verified on `1.8.1`, Host API `1.10`）                                                                                                       |
| **Execution Profile**   | `trusted-worker`（主入口 / Main：`src/main.ts`）                                                                                                                              |
| **Shortcuts**           | `⌘⇧V` (`Mod+Shift+V`) 打开沙盘 · `⌘⇧G` (`Mod+Shift+G`) 运行 0-Token 质检门禁                                                                                                  |
| **Standalone CLI**      | `bin/cognivein-gate.mjs`（零依赖 Node 22/24，支持 `check` / `brief`）                                                                                                         |
| **Default Archive Dir** | `~/agent-loft/archives/cognivein`                                                                                                                                             |
| **License**             | MIT (`Agent Loft Office`)                                                                                                                                                     |

---

<a id="中文指南"></a>

## 中文指南

### 1. 项目概览与 Git 分叉协作 + 实时任务同步 + 0-Token 质检心智模型

在复杂工程与多轮人机协作中，传统单线程聊天窗口长期存在三大痛点：

1. **细节深聊污染主线**：为一个子问题连续追问 15 轮，会彻底冲散主线架构方案并让上下文迅速膨胀。
2. **盲目重试与自审失真**：AI 反复贴全量报错日志死循环消耗 Token，且由同一作者 Bot 自查自批难以发现盲区。
3. **项目收尾难以沉淀**：任务完成后，关键拍板结论散落在历史聊天中，既难以检索，又无法干净复用。

**「智脉」（CogniVein `v0.4.0`）** 将 Git 分支工程范式、实时任务自动同步与确定性质量门禁引入 Agent Loft 人机协作，构建「主线干净、实时同步、横向并行、0-Token 质检、三击熔断、冷启动盲审、拍板锁死、摘要合回、归档沉淀」的完整闭环：

```text
主线 (main)  ──● 目标 (goal) ──● 里程碑 (milestone) ───────────────────────● 合并节点 (merge) ──● 归档 (archived)
                                   │                                        ▲
                                   ├── ⑂ 分叉 A [teal]   → Sol6.2 ──▶ 0-Token 门禁 PASS (Oracle-Direct) ──▶ 拍板锁死 🔒 ──┤
                                   ├── ⑂ 分叉 B [indigo] → Helium ──▶ 门禁 FAIL (Strike 1→2→3 熔断) ──▶ 解除熔断 ─────────┤
                                   └── ⑂ 分叉 C [emerald]→ Carbon ──▶ 高风险 (AUDIT_INDEX.md 跨 Bot 盲审) ──▶ 拍板锁死 🔒 ──┘
```

- **实时任务自动同步（`v0.4.0` Live Mission Sync）**：后台 Worker 以纯只读方式通过本地 Agent Loft CLI（`bot list`、`bot item list --bot <name> --status in_progress,waiting,needs_you`、`bot item show <n>` 与 `worktree ps`）将活跃任务与运行中的 Worker 投影为内存只读沙盘镜像（`live_item_<n>`，绝不占用 `cognivein.store.v1` 256 KiB 存储配额）。点击右下角状态栏 `智脉` 或按 `⌘⇧V` 时，若已显式选中某个实时任务则打开该任务，否则在存在进行中任务时优先直达最高优先级真实任务画布（并同步当前活动目标）；支持侧边栏与全屏画布一键 **「立即刷新」**（`cognivein.refreshLiveMissions`）与 **「另存为可编辑沙盘」**（`cognivein.promoteLiveMission`）。
- **主线（Main Trunk）**：只保留总体目标（`goal`）、阶段里程碑（`milestone`）、备注（`note`）和降噪后的合并结论（`merge`），始终保持高信噪比。
- **横向分叉（Horizontal Fork）**：从任意主线节点分叉出子议题，指派给专长 Bot（如 `Sol6.2`、`Helium`、`Carbon`、`Hydrogen`、`neon4` 等）。智脉自动根据上游主线链与已锁定结论编译结构化 **前情提要（Context Briefing）**，并通过 `agent-loft orchestration send --to bot:<name> --chat new` 派发到独立聊天窗口深聊。
- **0-Token 质检门禁（Oxlint 驱动）**：本地零 LLM Token 运行 `Oxlint`、`tsc`（`typecheck`）、`anti_gaming`（测试防作弊扫描）、`comment_noise`（AI 叙述噪音过滤）、`path_hygiene`（本机路径/密钥防泄漏）、`arch_boundaries`（架构边界与零不安全 DOM）以及可选 `oxfmt`，仅输出截断至 `GATE_MAX_VIOLATIONS`（30 条）的紧凑结构化 `{file, line, rule, fixHint}` JSON。
- **风险分级双轨评审（Risk-Tiered Dual-Track Review）**：
  - **`Oracle-Direct`（确定性直通，`oracle_direct`）**：改动规模小、不涉及高风险核心协议/安全边界且 0-Token 门禁全绿时，免除冗余跨 Bot 盲审，直接拍板锁死合入主线。
  - **冷启动盲审（Cold-Start Blind Review，`cold_start_blind`）**：改动面大、涉及核心/协议/清单变更或曾触发 Strike 时，自动生成剥离所有作者试错聊天噪音的 **`AUDIT_INDEX.md`**，通过 `--chat new` 派发给独立评审 Bot 盲审。
- **三击熔断器（Three-Strike Circuit Breaker：`Strike 1 / 2 / 3`）**：
  - `Strike 1`（`strike_1_repair`）：向作者 Bot 发送紧凑违规清单进行 `strike1_local` 局部自愈（严禁倾倒全量终端日志）。
  - `Strike 2`（`strike_2_escalate`）：通过 `--chat new` 执行 `strike2_cold_escalate` 冷启动升级（剥离 Strike 1 试错上下文）。
  - `Strike 3`（`strike_3_halted`）：触发熔断（`STRIKE_3_HALTED`），强制拦截自动修复、拍板锁死与合回主线，直至人工点击「解除熔断」（`resetStrike`）复位。
- **反自审机制（Anti-Self-Approval，`SELF_APPROVAL_BLOCKED`）**：侧边栏候选下拉自动排除 `branch.assigneeBot`（忽略大小写与前后空白），Worker 端在 `dispatchBlindVerify` 与 `recordVerifyVerdict` 强制校验，阻止同一作者 Bot 或同一 `dispatchId` 自审自批。
- **拍板锁死与一键合回主线（Deterministic Lock-in Seal & Merge Digest）**：生成基于 `branchId + conclusion + constraints` 的确定性 8 位十六进制印章 `sealHash`，合回主线时仅推送干净 **Merge Digest** 给主线总指挥 Bot（默认 `neon4`）。
- **归档库与派生（Archive Vault & Fork from Archive）**：一键冻结至 `storage:own`（存储键 `cognivein.store.v1`），导出 Markdown 决策报告（`files.saveAs` + 本地 `~/agent-loft/archives/cognivein`），并支持从历史归档派生全新协作脉络。

---

### 2. 系统架构、交互界面与独立 CLI

智脉采用零打包器（Zero-Bundler）、零外部 CDN/网络请求、原生 TypeScript + `--loft-*` 设计令牌（Studio Loft 亮色/暗色主题自适应）架构，由以下六大组件构成：

| 组件 / Surface                      | 入口与模块                                                                                                          | 职责与特性                                                                                                                                                                                                              |
| ----------------------------------- | ------------------------------------------------------------------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| **后台引擎 (`trusted-worker`)**     | `src/main.ts`（`src/types.ts`, `src/protocol.ts`, `src/graph.ts`, `src/live-missions.ts`, `src/bot-bridge.ts`, `src/gate/**`） | 持有唯一状态真相（`cognivein.store.v1`），实现全部 31 个公开类型化 RPC（v0.1 原生 19 个 + v0.2 分叉实录 4 个 + v0.3 门禁/熔断/盲审 6 个 + v0.4 实时任务同步 2 个；另含编辑器内部基线确认辅助方法 `cognivein.sandbox.confirmFileBaseline`）、`cognivein.updated` 实时推送、实时任务只读投影、Bot CLI 桥接与 0-Token 门禁引擎。 |
| **独立质检 CLI (`cognivein-gate`)** | `bin/cognivein-gate.mjs`                                                                                            | 零依赖 Node 22/24 可复用命令行工具，供任意 Agent Loft Worker 在任意本地仓库运行 `check` 质检与 `brief`（生成 `AUDIT_INDEX.md`）。                                                                                       |
| **宽屏自定义编辑器 (`canvas`)**     | `editor/main.ts`（`editor/types.ts`, `editor/sync.ts`, `editor/layout.ts`, `editor/styles.ts`, `editor/canvas.ts`） | 默认打开 `.cognivein.json`（`priority: "default"`, `contentKind: "text"`, `frame: "isolated"`），展示泳道拓扑、Oxlint/Gate/Strike 徽标、分支质检抽屉与基于 ID 的冲突安全三方合并（`editor/sync.ts` `mergeDocuments`）。 |
| **右侧边栏控制面板 (`sandbox`)**    | `panel/main.ts`（`panel/types.ts`, `panel/state.ts`, `panel/styles.ts`, `panel/mini-graph.ts`, `panel/views.ts`）   | 320px 零水平溢出 HTML 沙盒面板（`ui: "html"`, `whenHidden: "keep"`, `icon: "branch"`），内置 **「脉络」/「分叉」/「归档库」** 三页签、门禁健康摘要条、Strike 1/2/3 阶梯、反自审盲审派发与归档全文检索。                 |
| **状态栏胶囊 (`status`)**           | `contributes.statusBarItems`                                                                                        | 右侧常驻 `智脉` 胶囊（`alignment: "right"`, `tone: "accent"`, `icon: "branch"`），点击触发 `cognivein.openCanvas`，实时反馈活跃分叉、待合入与熔断状态。                                                                 |
| **命令面板、新建菜单与快捷键**      | `contributes.commands`, `contributes.newFiles`, `contributes.keybindings`                                           | 支持 `+` 菜单新建 `.cognivein.json`（模板 `templates/starter.cognivein.json`）、5 条全局命令与双快捷键 `⌘⇧V`（`Mod+Shift+V`）及 `⌘⇧G`（`Mod+Shift+G`）。                                                                |

#### 独立 CLI：`bin/cognivein-gate.mjs` 用法

```bash
# 1. 运行 0-Token 质检门禁（输出紧凑 GateReport JSON；退出码 0=pass, 1=fail/blocked, 2=参数或路径错误）
node bin/cognivein-gate.mjs check --repo . --base main --json

# 强制要求特定检查工具存在（缺失即 fail）
node bin/cognivein-gate.mjs check --repo . --require-tool oxlint --require-tool typecheck --json

# 2. 编译干净冷启动盲审简报 AUDIT_INDEX.md（可输出 JSON 或写入文件）
node bin/cognivein-gate.mjs brief --repo . --base main --author Sol6.2 --title "v0.3 门禁引擎" --out AUDIT_INDEX.md --json
```

#### 命令面板与快捷键（`v0.4.0`）

| Command ID                     | 标题                                           | 作用域   | 快捷键                                                    |
| ------------------------------ | ---------------------------------------------- | -------- | --------------------------------------------------------- |
| `cognivein.openCanvas`         | 智脉：打开宽屏可视化沙盘                       | `global` | `Mod+Shift+V`（macOS `⌘⇧V` / Win & Linux `Ctrl+Shift+V`） |
| `cognivein.newSandbox`         | 智脉：新建人机协作脉络                         | `global` | —                                                         |
| `cognivein.archiveActive`      | 智脉：归档当前脉络并导出决策报告               | `global` | —                                                         |
| `cognivein.runGate`            | 智脉：运行 0-Token 质检门禁（Oxlint + 防作弊） | `global` | `Mod+Shift+G`（macOS `⌘⇧G` / Win & Linux `Ctrl+Shift+G`） |
| `cognivein.generateAuditBrief` | 智脉：生成冷启动盲审简报（Audit Index）        | `global` | —                                                         |

#### 插件设置项（`contributes.settings`）

| Setting Key            | 类型                      | 默认值                              | 说明                                                                                            |
| ---------------------- | ------------------------- | ----------------------------------- | ----------------------------------------------------------------------------------------------- |
| `defaultMainBot`       | `string`                  | `"neon4"`                           | 合回主线结论时默认推送的目标主线总指挥 Bot 名称。                                               |
| `archiveDir`           | `string`                  | `"~/agent-loft/archives/cognivein"` | 归档脉络时导出本地 Markdown 决策报告的默认目录。                                                |
| `autoWriteArchiveFile` | `boolean`                 | `true`                              | 归档脉络时是否自动向 `archiveDir` 写入可检索 Markdown 报告。                                    |
| `defaultDispatchMode`  | `"handoff" \| "question"` | `"handoff"`                         | 派发横向分支给 Bot 时的默认模式（移交独立深聊 / 问询回传）。                                    |
| `oxlintPath`           | `string`                  | `""`                                | 可选：自定义 `oxlint` 可执行文件路径；留空则自动按本地 `node_modules` / `PATH` / 共享依赖探测。 |
| `gateStrictTools`      | `string`                  | `""`                                | 可选：逗号分隔的必选检查工具列表（如 `oxlint` 或 `oxlint,typecheck`）；缺失时门禁直接判定失败。 |

#### Worker ↔ Panel / Editor RPC 协议全览（`src/protocol.ts`，共 31 个公开类型化 RPC）

- **v0.1 核心 19 个 RPC（100% 向后兼容）**：
  - 状态与 Bot：`cognivein.state.get`、`cognivein.bots.list`、`cognivein.bots.chats`
  - 沙盘管理：`cognivein.sandbox.create`、`cognivein.sandbox.select`、`cognivein.sandbox.syncDoc`、`cognivein.sandbox.openInEditor`
  - 主线与分叉：`cognivein.main.addNode`、`cognivein.branch.previewBrief`、`cognivein.branch.fork`、`cognivein.branch.dispatch`、`cognivein.branch.syncReply`、`cognivein.branch.addManualReply`
  - 拍板与合入：`cognivein.branch.lock`、`cognivein.branch.reopen`、`cognivein.branch.merge`
  - 归档与复用：`cognivein.sandbox.archive`、`cognivein.sandbox.forkFromArchive`、`cognivein.sandbox.exportMarkdown`
- **v0.2 分叉执行实录 4 个 RPC**：`cognivein.branch.addWorkItem`、`cognivein.branch.toggleWorkItem`、`cognivein.branch.addArtifact`、`cognivein.branch.sendFollowup`
- **v0.3.0 质检门禁、三击熔断与盲审 6 个新增 RPC**：

| RPC Method                             | 输入关键字段                                                                  | 输出关键字段                                                             | 职责与核心错误码                                                                                                 |
| -------------------------------------- | ----------------------------------------------------------------------------- | ------------------------------------------------------------------------ | ---------------------------------------------------------------------------------------------------------------- |
| `cognivein.branch.runGate`             | `{ sandboxId, branchId, targetPath?, baseRef?, requireTools? }`               | `{ sandbox, branch?, report, strikeState }`                              | 本地零 Token 执行门禁检查，更新 `gateReport` 与 3-Strike 状态机（路径缺失报 `GATE_TARGET_MISSING`）。            |
| `cognivein.branch.dispatchRepair`      | `{ sandboxId, branchId, mode, escalateBotName? }`                             | `{ sandbox, branch?, dispatched, mode, targetBot, compactPrompt, note }` | 派发 `strike1_local` 紧凑自愈或 `strike2_cold_escalate` 冷启动升级；若已 Strike 3 熔断则报错 `STRIKE_3_HALTED`。 |
| `cognivein.branch.resetStrike`         | `{ sandboxId, branchId, reason? }`                                            | `{ sandbox, branch? }`                                                   | 人工解除熔断，将 `strikeState` 复位为 `count: 0, phase: 'ok'` 并写入 `workLog`。                                 |
| `cognivein.branch.generateAuditBrief`  | `{ sandboxId, branchId, targetPath?, baseRef? }`                              | `{ sandbox, branch?, auditBrief }`                                       | 生成干净冷启动 `AUDIT_INDEX.md`（严格剥离 `branch.replies` 试错对话噪音）。                                      |
| `cognivein.branch.dispatchBlindVerify` | `{ sandboxId, branchId, verifierBot }`                                        | `{ sandbox, branch?, dispatched, auditBrief, note }`                     | 强制校验 `SELF_APPROVAL_BLOCKED`，仅将 `briefMarkdown` 通过 `--chat new` 派发给独立盲审 Bot。                    |
| `cognivein.branch.recordVerifyVerdict` | `{ sandboxId, branchId, verifierBot, verdict, summary, verifierDispatchId? }` | `{ sandbox, branch? }`                                                   | 强制校验 `SELF_APPROVAL_BLOCKED`（Bot 名与 `dispatchId` 双重防自审），记录 `passed` / `changes_requested`。      |

- **v0.4.0 实时任务自动同步 2 个新增 RPC**：

| RPC Method                     | 输入关键字段                        | 输出关键字段                                                                           | 职责与核心错误码                                                                                                                   |
| ------------------------------ | ----------------------------------- | -------------------------------------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------- |
| `cognivein.refreshLiveMissions` | `{ force?: boolean }`               | `{ state, bots, workspace, liveMeta, verifiedAuditBranches?, migrationSkippedDueToQuota? }` | 通过只读 CLI 刷新活跃实时任务投影（`live_item_<n>`）并返回最新 `liveMeta` 同步状态。                                                |
| `cognivein.promoteLiveMission`  | `{ sandboxId, expectedItemUid? }`   | `{ ok, sandbox?, state?, opened?, openError?, pathPersistWarning?, error? }`           | 将内存只读实时任务镜像另存为持久化可编辑沙盘并可选打开（校验 `ITEM_UID_MISMATCH`；直接编辑只读镜像返回 `READONLY_LIVE_MISSION`）。 |

- **Worker 内部辅助 RPC**：`cognivein.sandbox.confirmFileBaseline`（由自定义编辑器调用，用于确认 `.cognivein.json` 磁盘基线同步）
- **Worker 推送事件**：`cognivein.updated`（包含向后兼容的 v0.3.0 门禁可选计数 `gateFailedBranches`、`haltedBranches`、`pendingBlindAudits` 与 v0.4.0 实时任务可选计数 `activeMissionsCount`、`runningWorkersCount`、`needsYouCount`、`lastSyncedAt`）
- **订阅宿主事件**：`agent.status.changed`、`workspace.changed`

---

### 3. 最小权限原则：6 项受控能力说明（权限声明未变更）

`v0.4.0` 声明的 **6 项最小权限能力** 与 `v0.1.0`/`v0.2.x`/`v0.3.0` 完全一致，未新增任何敏感权限（实际升级时的 `needsReconsent` 状态由宿主 `agent-loft plugin install` 校验确认）：

| 能力标识（Capability） | 启用功能                                                                   | 为何需要                                                                                                                    |
| ---------------------- | -------------------------------------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------- |
| `storage:own`          | 读写插件专属隔离存储键 `cognivein.store.v1`                                | 在 Worker、侧边栏面板和宽屏编辑器之间持久化并实时共享活跃沙盘、门禁报告与归档库。                                           |
| `settings:own`         | 读取和监听插件专属配置项                                                   | 支持自定义 `defaultMainBot`、`archiveDir`、`autoWriteArchiveFile`、`defaultDispatchMode`、`oxlintPath`、`gateStrictTools`。 |
| `workspace:read`       | 读取当前工作区名称/分支/路径及监听 `workspace.changed`                     | 绑定 `.cognivein.json` 与待质检代码仓库路径，在切换工作区时自动刷新视图。                                                   |
| `workspace:write`      | 调用 `editor.open` 在宽屏沙盘打开 `.cognivein.json` 文件及触发宿主内建命令 | 实现 `cognivein.openCanvas` 与 `cognivein.sandbox.openInEditor` 一键落盘并唤起自定义编辑器。                                |
| `agent:read`           | 调用 `agents.list` 并订阅 `agent.status.changed` 事件                      | 感知工作区内 Bot 与 Agent 运行状态，在面板和状态栏准确反馈协作进度。                                                        |
| `notifications:show`   | 展示带插件署名的桌面通知                                                   | 在分支派发、门禁通过/熔断、盲审派发、拍板锁死、合回主线或归档完成时给予及时反馈。                                           |

> **安全底线**：零外部网络与 CDN 请求；禁止任何不安全 `innerHTML` / `outerHTML` / `insertAdjacentHTML` / `eval` / `new Function`；源码零硬编码本机用户目录路径；`files.saveAs` 严格在用户显式点击手势后触发。

---

### 4. 安装、开发与验证命令

请使用 Agent Loft 原生插件 CLI（无需额外 bundler）：

```bash
# 1. 生成 Agent Loft 插件 TypeScript 类型定义（写入 .agent-loft/types/，已 gitignore）
agent-loft plugin types .

# 2. 校验插件清单、宿主 API 兼容性与权限声明
agent-loft plugin validate . --json

# 3. 运行全部单元与端到端生命周期测试（零网络，使用内置 agent-loft/testing）
agent-loft plugin test . --json

# 4. 执行静态检查与自定义编辑器/面板渲染检查
agent-loft plugin check . --json

# 5. 运行独立 0-Token 质检门禁 CLI 自查
node bin/cognivein-gate.mjs check --repo . --json

# 6. 开发模式热加载或本地正式安装
agent-loft plugin dev load . --json
agent-loft plugin install . --json
```

---

<a id="english-guide"></a>

## English Guide

### 1. Overview: Git-Branching Collaboration, Live Mission Sync & 0-Token Quality Gate (`v0.4.0`)

Long linear chat threads fail on complex engineering tasks in three ways:

1. **Context pollution**: Spending 15 turns debating one detail buries the master architectural plan and bloats the context window.
2. **Token-burning repair loops & self-approval blind spots**: Dumping raw terminal logs into repeated retries wastes tokens, and having the same author Bot approve its own work hides defects.
3. **Unarchived decisions**: Finished decisions remain scattered inside chat scrollback instead of forming a clean, searchable archive.

**CogniVein (`v0.4.0`)** combines Git-style branching, real-time Live Mission Sync, and a deterministic 0-Token quality control layer inside Agent Loft:

- **Live Mission Sync (`v0.4.0`)**: The background worker projects active missions and running workers read-only via local Agent Loft CLI commands (`bot list`, `bot item list --bot <name> --status in_progress,waiting,needs_you`, `bot item show <n>`, and `worktree ps`) into in-memory read-only sandboxes (`live_item_<n>`) without consuming any of the 256 KiB `cognivein.store.v1` storage quota. Clicking the status bar `智脉` pill or pressing `⌘⇧V` opens the explicitly selected live mission (or jumps directly to the highest-priority active mission canvas while syncing the active target), with one-click **Refresh** (`cognivein.refreshLiveMissions`) and **Promote to Editable Sandbox** (`cognivein.promoteLiveMission`) in both the sidebar and full-width canvas.

- **Clean Main Trunk (`main`)**: Retains only `goal`, `milestone`, `note`, and denoised `merge` commits.
- **Horizontal Fork (`branch`)**: Forks sub-topics to specialist Bots (`Sol6.2`, `Helium`, `Carbon`, `Hydrogen`, `neon4`) with auto-compiled **Context Briefings (`前情提要`)** dispatched via `agent-loft orchestration send --to bot:<name> --chat new`.
- **0-Token Quality Gate (Oxlint-Driven)**: Runs deterministic local static checks with **zero LLM tokens** — `oxlint`, `typecheck` (`tsc --noEmit`), `anti_gaming` (rejects `.skip`/`.only`/suppression gaming), `comment_noise` (AI narration noise filter), `path_hygiene` (blocks machine-local user paths & secrets), `arch_boundaries` (blocks external URLs & unsafe `innerHTML`/`eval`), and optional `oxfmt` — returning compact `{file, line, rule, fixHint}` diagnostics capped at `GATE_MAX_VIOLATIONS` (30).
- **Standalone Reusable CLI (`bin/cognivein-gate.mjs`)**: Zero-dependency Node 22/24 CLI supporting `check --json` (exit `0` pass, `1` fail/blocked, `2` usage/path error) and `brief --json` (compiles spotless `AUDIT_INDEX.md`).
- **Risk-Tiered Dual-Track Review**:
  - **`Oracle-Direct` (`oracle_direct`)**: Low-risk, small diffs that pass all deterministic checks proceed straight to Lock-in and Merge without redundant cross-Bot blind review.
  - **Cold-Start Blind Review (`cold_start_blind`)**: High-risk changes (large diff, core/protocol/manifest changes, or prior strikes) compile a clean **`AUDIT_INDEX.md`** with all author trial-and-error `replies` strictly stripped, and dispatch it via `--chat new` to an independent verifier Bot.
- **Three-Strike Circuit Breaker (`Strike 1 / 2 / 3`)**:
  - `Strike 1` (`strike_1_repair`): compact `strike1_local` repair prompt (never raw log dumps).
  - `Strike 2` (`strike_2_escalate`): clean `strike2_cold_escalate` via `--chat new`.
  - `Strike 3` (`strike_3_halted`): trips the breaker (`STRIKE_3_HALTED`), blocking automated repair, Lock-in, and Merge until manual `resetStrike` recovery.
- **Anti-Self-Approval (`SELF_APPROVAL_BLOCKED`)**: Both sidebar reviewer dropdowns and Worker RPCs (`cognivein.branch.dispatchBlindVerify`, `cognivein.branch.recordVerifyVerdict`) enforce case-insensitive, whitespace-trimmed exclusion of `branch.assigneeBot` (and matching `authorDispatchId`).
- **Deterministic Lock-in (`sealHash`), One-Click Merge Digest & Archive Vault**: Seals conclusions into immutable `locked` commits, delivers noise-free **Merge Digests** back to `defaultMainBot` (`neon4`), archives into `cognivein.store.v1` with Markdown reports (`files.saveAs` + `~/agent-loft/archives/cognivein`), and derives new sandboxes (`cognivein.sandbox.forkFromArchive`).

---

### 2. Architecture, Shortcuts, Settings & 31 Typed Worker RPCs

CogniVein is zero-bundler, zero-network/zero-CDN TypeScript styled with `--loft-*` Studio Loft Light/Dark tokens:

- **Trusted Worker (`src/main.ts`, `src/graph.ts`, `src/live-missions.ts`, `src/bot-bridge.ts`, `src/gate/**`)**: Serves all **31 typed RPC methods** in `src/protocol.ts` (19 original v0.1 RPCs + 4 v0.2 branch workLog/artifact/followup RPCs + 6 v0.3 Gate/Strike/Audit RPCs: `cognivein.branch.runGate`, `cognivein.branch.dispatchRepair`, `cognivein.branch.resetStrike`, `cognivein.branch.generateAuditBrief`, `cognivein.branch.dispatchBlindVerify`, `cognivein.branch.recordVerifyVerdict` + 2 v0.4 Live Mission Sync RPCs: `cognivein.refreshLiveMissions`, `cognivein.promoteLiveMission`; plus the internal editor helper `cognivein.sandbox.confirmFileBaseline`) and pushes `cognivein.updated` (including optional v0.3 gate counters `gateFailedBranches`, `haltedBranches`, `pendingBlindAudits` and v0.4 live mission counters `activeMissionsCount`, `runningWorkersCount`, `needsYouCount`, `lastSyncedAt`).
- **Full-Width Custom Editor (`editor/`)**: Isolated `.cognivein.json` canvas with ID-level 3-way merge (`editor/sync.ts` `mergeDocuments`), Oxlint/Gate/Strike badges, and Gate inspector tab.
- **Right Sidebar HTML Panel (`panel/`)**: Zero-overflow 320px panel with **`脉络`**, **`分叉`**, and **`归档库`** tabs, Gate Health Summary Strip, mini-graph (`panel/mini-graph.ts`) with gate indicators, Strike 1/2/3 ladder, and Anti-Self-Approval blind audit controls.
- **Shortcuts & Commands**:
  - `Mod+Shift+V` (`⌘⇧V`) → `cognivein.openCanvas`
  - `Mod+Shift+G` (`⌘⇧G`) → `cognivein.runGate`
  - Additional commands: `cognivein.newSandbox`, `cognivein.archiveActive`, `cognivein.generateAuditBrief`
  - New file template: `templates/starter.cognivein.json`
- **Settings**: `defaultMainBot` (`"neon4"`), `archiveDir` (`"~/agent-loft/archives/cognivein"`), `autoWriteArchiveFile` (`true`), `defaultDispatchMode` (`"handoff"` | `"question"`), `oxlintPath` (`""`), `gateStrictTools` (`""`).

---

### 3. Six Least-Privilege Capabilities (Unchanged Declarations from `v0.2.1`/`v0.3.0`)

CogniVein `v0.4.0` keeps the **exact same 6 declared capabilities** (`storage:own`, `settings:own`, `workspace:read`, `workspace:write`, `agent:read`, `notifications:show`) as `v0.1.x`/`v0.2.x`/`v0.3.0` (designed for `needsReconsent: false`; actual upgrade re-consent behavior is determined by the Agent Loft host installation).

---

### 4. Development, CLI & Verification Commands

```bash
agent-loft plugin types .
agent-loft plugin validate . --json
agent-loft plugin test . --json
agent-loft plugin check . --json
node bin/cognivein-gate.mjs check --repo . --json
node bin/cognivein-gate.mjs brief --repo . --author Sol6.2 --json
agent-loft plugin dev load . --json
agent-loft plugin install . --json
```

Read the full bilingual walkthrough, 3-Strike recovery rules, and troubleshooting handbook in [docs/USER_GUIDE.md](docs/USER_GUIDE.md).

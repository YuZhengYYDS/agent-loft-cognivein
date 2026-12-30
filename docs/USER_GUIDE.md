# 智脉 · CogniVein 用户使用指南 / User Guide (`v0.4.0`)

> 面向 Agent Loft 用户的双语实战手册：从实时任务自动同步（Live Mission Sync）、新建沙盘、横向分叉、Bot 编排深聊、0-Token 质检门禁（`0.3.0`）、三击熔断与冷启动盲审、拍板锁死、降噪合回主线到项目归档与派生复用。
> **Bilingual Practical Handbook for Agent Loft (`v0.4.0`)**: From Live Mission Sync (auto-following active Agent Loft items & running workers) and creating `.cognivein.json` sandboxes to 0-Token Quality Gates (`Oxlint`), Three-Strike Circuit Breakers, Cold-Start Blind Audits (`AUDIT_INDEX.md`), Anti-Self-Approval (`SELF_APPROVAL_BLOCKED`), Lock-in Seals, Merge Digests, and Archive Vault reuse.

[中文使用指南](#中文使用指南) · [English User Guide](#english-user-guide) · [README](../README.md) · [v0.1 Contract](CONTRACT.md) · [v0.3.0 Contract](CONTRACT-v0.3.md)

---

<a id="中文使用指南"></a>

## 中文使用指南

### 1. 核心心智模型：Git 分叉协作 + 确定性质量门禁

使用「智脉」（CogniVein `v0.3.0`）时，请建立以下核心概念的对应关系：

| 概念                                   | 类比工程实践                 | 在智脉中的作用与数据结构                                                                                                                                                                                                   |
| -------------------------------------- | ---------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| **主线（Mainline / `main`）**          | `main` 主干分支              | 只记录总体目标（`goal`）、里程碑（`milestone`）、简短备注（`note`）和已合入的最终结论（`merge`），绝不混入冗长试错过程。                                                                                                   |
| **横向分叉（Horizontal Branch）**      | `feature/*` 特性分支         | 从主线节点（`parentMainNodeId`）水平拉出的子议题，分配给专长 Bot（如 `Sol6.2`、`Helium`、`Carbon`），并用 6 色泳道（`teal`/`indigo`/`emerald`/`violet`/`amber`/`rose`）区分。                                              |
| **前情提要（Context Briefing）**       | 精准上下文快照               | 由 `compileContextBrief` 自动编译的结构化 Markdown，打包主线目标、分叉点上游主线与已锁定的前置结论。                                                                                                                       |
| **0-Token 质检门禁（Gate Engine）**    | 本地极速 CI 预检             | 零 LLM Token 本地运行 `Oxlint`、`tsc`（`typecheck`）、`anti_gaming`、`comment_noise`、`path_hygiene`、`arch_boundaries` 与可选 `oxfmt`，生成紧凑 `{file, line, rule, fixHint}` JSON（截断至 `GATE_MAX_VIOLATIONS = 30`）。 |
| **风险双轨评审（Dual-Track）**         | Fast-Track vs Security Audit | 低风险全绿变更走 **`Oracle-Direct`**（`oracle_direct`）免盲审直通；高风险或曾触发 Strike 的变更走 **冷启动盲审**（`cold_start_blind`）。                                                                                   |
| **三击熔断器（Strike 1/2/3）**         | Circuit Breaker              | 连续 3 次门禁失败自动熔断（`strike_1_repair` → `strike_2_escalate` → `strike_3_halted` / `STRIKE_3_HALTED`），禁止无休止重试与带病合入，需人工执行 `resetStrike` 解除。                                                    |
| **冷启动盲审简报（`AUDIT_INDEX.md`）** | 无偏见独立审计包             | 严格剥离作者分支 `replies` 中的试错与辩解对话，仅向独立评审 Bot 暴露锁定的 commit、变更文件、门禁结果与必跑命令。                                                                                                          |
| **反自审保护（Anti-Self-Approval）**   | Code Owner Isolation         | 严格禁止 `branch.assigneeBot`（忽略大小写与空白）或相同 `dispatchId` 审批自己的分支，违规即返回 `SELF_APPROVAL_BLOCKED`。                                                                                                  |
| **确定性拍板印章（Lock-in Seal）**     | Signed Tag                   | 计算确定性 8 位十六进制哈希 `sealHash`（基于 `branchId + conclusion + constraints`），将分支冻结为 `locked`。                                                                                                              |
| **降噪合并摘要（Merge Digest）**       | Squash Merge Commit          | 作为 `kind: "merge"` 节点合回主线，可选仅把这份干净摘要发回主线总指挥 Bot（默认 `neon4`）。                                                                                                                                |
| **归档库与派生（Archive Vault）**      | Release Archive & Fork       | 冻结完结沙盘至 `cognivein.store.v1`，导出 Markdown（`files.saveAs` + `~/agent-loft/archives/cognivein`），并支持一键派生新脉络（`cognivein.sandbox.forkFromArchive`）。                                                    |

#### 分支、门禁与熔断状态机

```text
分支状态 (BranchStatus):
  draft ──(dispatch)──▶ discussing ──(0-Token 门禁 + 拍板 lock)──▶ locked ──(merge)──▶ merged
                            │                                        │
                            ├──▶ abandoned                           └──(reopen)──▶ discussing

三击熔断器 (BranchStrikeState):
  ok (0/3) ──(FAIL)──▶ strike_1_repair (1/3 · strike1_local 局部自愈)
           ──(FAIL)──▶ strike_2_escalate (2/3 · strike2_cold_escalate 冷启动升级)
           ──(FAIL)──▶ strike_3_halted (3/3 · 熔断挂起，禁用自动修复/拍板/合入)
           ──(人工 resetStrike)──▶ ok (0/3)
```

---

### 2. 端到端完整工作流（含 v0.3.0 质检门禁与盲审闭环）

#### 第 0 步：实时任务自动同步（`v0.4.0` Live Mission Sync）

1. **右下角状态栏智能直达（`⌘⇧V` / `cognivein.openCanvas`）**：状态栏实时展示活跃任务数、运行中 Worker 数或待拍板提醒（`智脉 · N 任务 · M 待拍板` / `运行中`）。点击状态栏或按 `⌘⇧V` 时，若已显式选中某个实时任务则直达该任务，否则在存在进行中的 Agent Loft 实时任务时自动打开最高优先级任务的宽屏只读镜像画布（并同步当前活动目标，确定性复用 `cognivein-live_item_<n>.cognivein.json`，不污染手工沙盘，也不占用 `storage:own` 256 KiB 配额）。
2. **侧边栏分组浏览**：在 **「脉络」** 页签顶部自动分为 **「实时任务（自动同步）」** 与 **「本地沙盘」** 两组，可随时点击 **「刷新」**（`cognivein.refreshLiveMissions`）、**「宽屏查看」** 或 **「另存为可编辑沙盘」**（`cognivein.promoteLiveMission`）。
3. **只读镜像保护与自动刷新**：宽屏画布打开 `live_item_<n>` 镜像时顶部显示实时同步横幅并自动轮询更新，保持平移/缩放与选中分支不变；如需批注、拆分支或跑门禁，点击 **「另存为可编辑沙盘」** 即可克隆为普通本地可编辑沙盘。

#### 第 1 步：创建或打开 `.cognivein.json` 协作沙盘

1. **`+` 新建文件菜单**：点击 `+` → **「新建智脉沙盘 (.cognivein.json)」**（基于 `templates/starter.cognivein.json`）。
2. **全局快捷键 `⌘⇧V`（`Mod+Shift+V`）**：触发 `cognivein.openCanvas` 打开宽屏可视化画布。
3. **右侧边栏面板（`智脉 CogniVein`）**：在 **「脉络」** 标签页点击 `+ 新建`（`cognivein.sandbox.create`），随后可点击「全屏沙盘」（`cognivein.sandbox.openInEditor`）。
4. **命令面板**：运行 `cognivein.newSandbox` 或 `cognivein.openCanvas`。

#### 第 2 步：在主线记录目标与里程碑

- 使用 `cognivein.main.addNode` 追加 `milestone` 或 `note` 节点，保持主线高信噪比。

#### 第 3 步：横向分叉、预览「前情提要」并派发给专长 Bot

1. 选中主线节点，填写分叉标题、深聊议题、指派 Bot（`cognivein.bots.list`）与泳道颜色。
2. 点击 **「预览前情提要」**（`cognivein.branch.previewBrief`），核对自动打包的主线背景与已锁定约束后创建分叉（`cognivein.branch.fork`）。
3. 点击 **「派发」**（`cognivein.branch.dispatch`），通过 `agent-loft orchestration send --to bot:<name> --chat new` 开启独立聊天窗口（受 `defaultDispatchMode` 控制：`handoff` 或 `question`）。
4. 离线或 Bot 不可达时自动降级，支持复制「前情提要」并通过 **「手动录入回复」**（`cognivein.branch.addManualReply`）以及 **「同步回复」**（`cognivein.branch.syncReply`）继续协作。

#### 第 4 步：运行 0-Token 质检门禁（`⌘⇧G` / `cognivein.branch.runGate`）

1. 按全局快捷键 **`⌘⇧G`（`Mod+Shift+G`）** 执行命令 `cognivein.runGate`，或在侧边栏「脉络」总览健康条、任意分叉卡片、分叉详情抽屉点击 **「🛡 跑门禁」**（调用 `cognivein.branch.runGate`）。
2. 门禁引擎本地零 Token 依次运行 6 项核心检查（+ 可选 `oxfmt`）：
   - **`oxlint`**：极速 Rust JS/TS Linter（要求 0 error；路径可通过 `oxlintPath` 自定义）。
   - **`typecheck`**：存在 `tsconfig.json` 时运行 `tsc --noEmit`。
   - **`anti_gaming`**：扫描新增改动中的测试跳过（skip/only）及禁用注释作弊。
   - **`comment_noise`**：识别残留调试输出与冗长 AI 叙述噪音注释。
   - **`path_hygiene`**：阻断硬编码本机用户目录路径、敏感密钥与 `.agent-loft/` 产物误提交。
   - **`arch_boundaries`**：强制隔离帧不引入后端/Node 模块，禁止外部 HTTP(S) URL 与不安全 `innerHTML`/`eval`。
3. 检查结果以紧凑卡片 `{file, line, rule, fixHint}` 展示在侧边栏（320px 零水平溢出），并自动判定风险双轨：
   - 低风险且全绿 → 标记 **`Oracle-Direct`**，可直接进入拍板与合回。
   - 高风险（变更文件 ≥ 8、触及核心协议/清单/安全路径、存在失败/跳过或曾触发 Strike）→ 标记 **「冷启动盲审」**。

#### 第 5 步：三击熔断器（`Strike 1 / 2 / 3`）与人工复位

- **Strike 1（1/3）**：点击 **「⚡ 局部自愈」**（`cognivein.branch.dispatchRepair`，`mode: 'strike1_local'`），仅向作者 Bot 发送紧凑违规清单，杜绝全量日志刷屏。
- **Strike 2（2/3）**：点击 **「🧊 冷启动升级」**（`cognivein.branch.dispatchRepair`，`mode: 'strike2_cold_escalate'`），通过 `--chat new` 开启全新干净会话升级排障，剥离 Strike 1 试错上下文。
- **Strike 3（3/3 熔断）**：连续第 3 次门禁失败后进入 `strike_3_halted`：
  - `dispatchRepair` 强制拒绝并返回 `STRIKE_3_HALTED`。
  - 侧边栏自动禁用该分叉的 **「拍板锁死」** 与 **「一键合回主线」** 按钮，并展示红色熔断警示横幅。
  - 人工介入排查后，点击 **「🔓 解除熔断」**（`cognivein.branch.resetStrike`）清零计数，再重跑门禁通过即可恢复正常流程。

#### 第 6 步：冷启动盲审（`AUDIT_INDEX.md`）与反自审保护

1. 运行命令 `cognivein.generateAuditBrief` 或在分叉详情页点击 **「📋 生成盲审简报」**（`cognivein.branch.generateAuditBrief`），生成严格剥离作者聊天噪音的 **`AUDIT_INDEX.md`**，支持折叠预览与一键复制。
2. 在盲审派发区选择一位独立评审 Bot（下拉列表已自动排除 `branch.assigneeBot`，忽略大小写与前后空白），点击 **「🕵️ 派发盲审」**（`cognivein.branch.dispatchBlindVerify`），仅通过 `--chat new` 投递干净的 `AUDIT_INDEX.md`。
3. 盲审官验收完成后，点击 **「✓ 记录盲审裁决」**（`cognivein.branch.recordVerifyVerdict`）录入 `passed` 或 `changes_requested`；若任何请求企图让作者 Bot 自审自批，系统强制拒绝并报错 **`SELF_APPROVAL_BLOCKED`**。

#### 第 7 步：独立命令行 CLI（`bin/cognivein-gate.mjs`）

无需打开 UI，任意 Worker 或终端均可直接运行独立零依赖 CLI：

```bash
# 运行 0-Token 门禁并输出标准 GateReport JSON
node bin/cognivein-gate.mjs check --repo . --base main --require-tool oxlint --json

# 生成并导出冷启动盲审简报 AUDIT_INDEX.md
node bin/cognivein-gate.mjs brief --repo . --base main --author Sol6.2 --title "架构评审" --out AUDIT_INDEX.md --json
```

#### 第 8 步：拍板锁死、一键合回主线与归档派生

1. 门禁通过（高风险分叉建议盲审 `passed`）后，点击 **「拍板锁死 🔒」**（`cognivein.branch.lock`）生成确定性 8 位 `sealHash`；如需修改可显式 **「解锁重聊」**（`cognivein.branch.reopen`）。
2. 点击 **「一键合回主线 ⤢」**（`cognivein.branch.merge`）生成主线 `merge` 节点与干净 **Merge Digest**，可选仅推送摘要至主线 Bot（`defaultMainBot: "neon4"`）。
3. 项目完结后执行 `cognivein.archiveActive` / `cognivein.sandbox.archive` 冻结至 **「归档库」**，支持按关键词/标签/Bot 检索、导出 Markdown（`cognivein.sandbox.exportMarkdown` + `files.saveAs` + 本地 `~/agent-loft/archives/cognivein`）以及一键 **「派生新脉络」**（`cognivein.sandbox.forkFromArchive`）。

---

### 3. 权限详解、快捷键、侧边栏与冲突安全三方合并

- **6 项最小权限能力声明未变**：`storage:own`、`settings:own`、`workspace:read`、`workspace:write`、`agent:read`、`notifications:show`（与 `v0.2.1` 声明完全一致，设计目标 `needsReconsent: false`，实际升级是否需要重新授权由宿主安装流程确认）。
- **配置项**：`defaultMainBot`、`archiveDir`、`autoWriteArchiveFile`、`defaultDispatchMode`、`oxlintPath`、`gateStrictTools`。
- **双快捷键**：`⌘⇧V`（`Mod+Shift+V` → `cognivein.openCanvas`）、`⌘⇧G`（`Mod+Shift+G` → `cognivein.runGate`）。
- **侧边栏三页签**：**`脉络`**（主线概览 + 门禁健康摘要条 + 迷你拓扑图）、**`分叉`**（全生命周期 + 门禁/熔断/盲审抽屉）、**`归档库`**（全文检索 + 降噪统计 + 只读回看 + 派生）。
- **Studio Loft 双主题与 ID 级三方合并（`editor/sync.ts` `mergeDocuments`）**：宽屏编辑器与磁盘 `.cognivein.json` 通过 `loft.document.session()` + `cognivein.sandbox.syncDoc` 保持同步；`mergeDocuments` 严格按 ID 合并主线节点、分叉、`replies`、`gateReport`、`strikeState`（绝不静默丢弃 `strike_3_halted`）和 `auditBrief`。

#### v0.3.0 静态门禁语法边界

- 零依赖静态门禁覆盖标准 JS/TS 测试跳过（含条件/展开覆写与基线-候选有效跳过状态对比）、空循环/有序集合变更，以及子路径/包自引用/常量与遮蔽动态导入；涉及复杂任意运行时控制流或动态元编程时按 **fail-closed** 原则回退人工或冷启动盲审（`cold_start_blind`）。
- 盲审回复最多包含**一条**顶层独立 `VERDICT:` 行（引用历史或上轮裁决时须放入 `>` 引用块或代码围栏内）；包含多条冲突顶层裁决行的回复在两个方向（`passed` / `changes_requested`）均会被严格拒收。

---

### 4. 常见问题与排障（Troubleshooting）

| 现象 / 错误码                                  | 可能原因                                                                             | 解决方法                                                                                                                        |
| ---------------------------------------------- | ------------------------------------------------------------------------------------ | ------------------------------------------------------------------------------------------------------------------------------- |
| `SELF_APPROVAL_BLOCKED`                        | 尝试让分支作者 Bot（或其大小写/空格变体、相同 `dispatchId`）担任盲审官或提交盲审裁决 | 在盲审下拉中选择与 `assigneeBot` 不同的其他独立 Bot（如 `Helium`、`Carbon`、`neon4`）重新派发盲审。                             |
| `STRIKE_3_HALTED` / 拍板与合入按钮置灰         | 分支连续 3 次 0-Token 门禁失败，三击熔断器已触发（`Strike 3/3`）                     | 人工修复违规代码后，点击侧边栏红色 **「🔓 解除熔断」**（`cognivein.branch.resetStrike`），再重新运行门禁至通过。                |
| `GATE_TARGET_MISSING`                          | 分叉未绑定 `workspacePath` 且当前无活跃本地工作区                                    | 在 Agent Loft 中打开对应本地工作区，或在 `runGate` 时显式传入 `targetPath`。                                                    |
| `oxlint` 显示 `skip` 或严格模式下失败          | 本机 `PATH`、仓库 `node_modules/.bin` 与共享 QA 依赖均未找到 `oxlint`                | 在插件设置中配置 `oxlintPath` 指定可执行文件路径，或在目标仓库安装 `oxlint`；如暂不强制可清空 `gateStrictTools`。               |
| `plugin_system_disabled` / `approval_required` | 插件系统未启用或首次加载需授权                                                       | 在 `Settings → Plugins` 开启插件，核对 6 项权限后使用提示的 `--approve <fingerprint>` 启用。                                    |
| 派发分叉提示 Bot 离线                          | 目标 Bot 暂停或 CLI 暂不可达                                                         | 通过 `agent-loft bot list --json` 排查，同时可复制「前情提要」手动沟通并用 `cognivein.branch.addManualReply` 记录。             |
| 找不到导出的 Markdown 或 `files.saveAs` 未弹出 | `files.saveAs` 需用户显式点击手势，或 `autoWriteArchiveFile` 关闭                    | 直接点击「导出 Markdown」按钮，或确认设置中 `autoWriteArchiveFile: true` 且 `archiveDir` 为 `~/agent-loft/archives/cognivein`。 |

---

<a id="english-user-guide"></a>

## English User Guide

### 1. Core Mental Model (`v0.3.0`)

CogniVein pairs Git-like branching with a deterministic 0-Token quality control layer:

- **Mainline (`main`)**: Holds only `goal`, `milestone`, `note`, and denoised `merge` commits.
- **Horizontal Branches (`branch`)**: Fork sub-topics to specialist Bots (`Sol6.2`, `Helium`, `Carbon`, `Hydrogen`, `neon4`) with compiled **Context Briefings (`前情提要`)** dispatched via `agent-loft orchestration send --to bot:<name> --chat new`.
- **0-Token Quality Gate (`Oxlint` + Deterministic Checks)**: Runs locally with zero LLM tokens (`oxlint`, `typecheck` via `tsc`, `anti_gaming`, `comment_noise`, `path_hygiene`, `arch_boundaries`, optional `oxfmt`) and emits compact `{file, line, rule, fixHint}` violations capped at `GATE_MAX_VIOLATIONS` (30).
- **Risk-Tiered Dual-Track Review**:
  - **`Oracle-Direct` (`oracle_direct`)**: Low-risk, small, passing diffs proceed straight to Lock-in and Merge without blind review.
  - **Cold-Start Blind Review (`cold_start_blind`)**: High-risk changes compile a clean **`AUDIT_INDEX.md`** (stripping all author trial-and-error `replies`) for cross-Bot verification via `--chat new`.
- **Three-Strike Circuit Breaker (`Strike 1 / 2 / 3`)**: Consecutive gate failures escalate from `strike_1_repair` (`strike1_local`) → `strike_2_escalate` (`strike2_cold_escalate`) → `strike_3_halted` (`STRIKE_3_HALTED`), disabling automated repair, Lock-in, and Merge until manual `resetStrike` recovery.
- **Anti-Self-Approval (`SELF_APPROVAL_BLOCKED`)**: Automatically excludes `branch.assigneeBot` (case-insensitive, trimmed) in UI dropdowns and enforces strict rejection in `cognivein.branch.dispatchBlindVerify` and `cognivein.branch.recordVerifyVerdict`.
- **Lock-in Seal (`sealHash`), Merge Digest & Archive Vault**: Stamps deterministic 8-hex seals, delivers denoised **Merge Digests** to `defaultMainBot` (`neon4`), archives into `cognivein.store.v1`, exports Markdown (`files.saveAs` + `~/agent-loft/archives/cognivein`), and forks new veins (`cognivein.sandbox.forkFromArchive`).

---

### 2. End-to-End Workflow

1. **Create a `.cognivein.json` Sandbox**: Use the `+` menu (`templates/starter.cognivein.json`), press `⌘⇧V` (`Mod+Shift+V` → `cognivein.openCanvas`), create in the sidebar **`脉络`** tab (`cognivein.sandbox.create`), or run `cognivein.newSandbox`.
2. **Add Mainline Milestones**: Append `milestone` / `note` nodes via `cognivein.main.addNode`.
3. **Fork & Dispatch Parallel Branches**: Preview briefings (`cognivein.branch.previewBrief`), fork (`cognivein.branch.fork`), dispatch (`cognivein.branch.dispatch` using `defaultDispatchMode`), sync replies (`cognivein.branch.syncReply`), or log manual replies (`cognivein.branch.addManualReply`).
4. **Run the 0-Token Gate (`⌘⇧G` / `Mod+Shift+G`)**: Invoke `cognivein.runGate` or click **跑门禁** (`cognivein.branch.runGate`) to inspect per-check statuses, compact violation cards, and risk track (`Oracle-Direct` vs `cold_start_blind`).
5. **Handle Three-Strike Circuit Breaker (`Strike 1 / 2 / 3`)**: Trigger compact repair (`cognivein.branch.dispatchRepair`) on Strike 1 (`strike1_local`) or Strike 2 (`strike2_cold_escalate`). If Strike 3 trips (`STRIKE_3_HALTED`), Lock-in and Merge stay disabled until human recovery via `cognivein.branch.resetStrike`.
6. **Run Cold-Start Blind Audit (`AUDIT_INDEX.md`)**: Generate a noise-free brief (`cognivein.generateAuditBrief` / `cognivein.branch.generateAuditBrief`), dispatch to an independent Bot (`cognivein.branch.dispatchBlindVerify`), and record the verdict (`cognivein.branch.recordVerifyVerdict`). Same-Bot approval is rejected with `SELF_APPROVAL_BLOCKED`.
7. **Use Standalone CLI (`bin/cognivein-gate.mjs`)**: Run `node bin/cognivein-gate.mjs check --repo . --json` or `node bin/cognivein-gate.mjs brief --repo . --author Sol6.2 --json` from any terminal or worker.
8. **Lock, Merge Digest & Archive**: Stamp Lock-in (`cognivein.branch.lock` / `cognivein.branch.reopen`), merge (`cognivein.branch.merge`), archive (`cognivein.archiveActive` / `cognivein.sandbox.archive`), export (`cognivein.sandbox.exportMarkdown` + `files.saveAs`), or derive (`cognivein.sandbox.forkFromArchive`).

---

### 3. Capabilities, Settings, Sidebar Tabs & Conflict-Safe 3-Way Merge

- **6 Unchanged Declared Capabilities**: `storage:own`, `settings:own`, `workspace:read`, `workspace:write`, `agent:read`, `notifications:show` (identical to `v0.2.1`, designed for `needsReconsent: false`; actual re-consent on upgrade is determined by the Agent Loft host installer).
- **Settings**: `defaultMainBot`, `archiveDir`, `autoWriteArchiveFile`, `defaultDispatchMode`, `oxlintPath`, `gateStrictTools`.
- **Shortcuts**: `Mod+Shift+V` (`⌘⇧V` → `cognivein.openCanvas`), `Mod+Shift+G` (`⌘⇧G` → `cognivein.runGate`).
- **Sidebar Tabs**: **`脉络`** (overview + gate health strip + mini-graph), **`分叉`** (lifecycle + Gate/Strike/Blind Audit drill-down), **`归档库`** (full-text search + export + derive).
- **ID-Level 3-Way Merge (`editor/sync.ts` `mergeDocuments` & `cognivein.sandbox.syncDoc`)**: Merges `mainNodes`, `branches`, `replies`, `gateReport`, `strikeState` (preserving `strike_3_halted` unless explicitly reset), and `auditBrief` safely by ID.

#### v0.3.0 Static Scanner Syntax Scope & Verdict Conflict Rejection

- The zero-dependency lexical gate covers standard JS/TS test skips (including conditional/spread overrides and base-vs-candidate effective skip transitions), empty loops and ordered collection mutations, and subpath/self-reference/const/shadowed dynamic imports. Arbitrary complex runtime control flow or dynamic metaprogramming falls back **fail-closed** to human or cold-start blind review (`cold_start_blind`).
- Reviewer replies must contain at most **one** top-level `VERDICT:` line (`VERDICT: PASSED` or `VERDICT: CHANGES_REQUESTED`); any cited prior verdict must be placed inside a `>` blockquote or fenced code block. Replies containing multiple conflicting top-level verdict lines are rejected in both directions.

---

### 4. Troubleshooting

- **`SELF_APPROVAL_BLOCKED`**: Select a reviewer Bot different from `branch.assigneeBot` (checked case-insensitively and trimmed) before dispatching blind audit or recording a verdict.
- **`STRIKE_3_HALTED` / disabled Lock & Merge buttons**: The branch hit 3 consecutive gate failures. Fix the underlying violations, click **解除熔断** (`cognivein.branch.resetStrike`), and re-run `cognivein.branch.runGate`.
- **`GATE_TARGET_MISSING`**: Open a local workspace or supply `targetPath` when running `cognivein.branch.runGate`.
- **`oxlint` skipped or failing under strict tools**: Set `oxlintPath` in plugin settings or install `oxlint` locally; clear `gateStrictTools` if optional.
- **`plugin_system_disabled` / `approval_required`**: Enable plugins in **Settings → Plugins** and approve the 6 declared capabilities using `--approve <fingerprint>`.

# 智脉（CogniVein）— Shared Plugin Engineering Contract v1.0

> **Project Path**: `<repo-root>`
> **Plugin ID**: `cognivein` (local install key: `local.cognivein`)  
> **Target Host**: Agent Loft `>=1.4.300` (verified on `1.8.1`, Host API `1.10`, `pluginApi: 1`, `manifestVersion: 2`)  
> **Base Branch**: `main` (local-only Git repo registered in Agent Loft; **do NOT `git push` or `gh pr create`**, do NOT merge into `main` yourself)

---

## 1. Product Vision & Core User Loop

**Pain points solved**:

1. Deep-diving 15 rounds of detail in one chat shatters the main architectural plan and bloats context.
2. Finished tasks/projects linger unarchived inside chat windows.

**Git-like Human-AI Collaboration Loop**:

1. **Main Trunk (`main` / 主线)**: Keeps ONLY the high-level master plan, milestones, and clean merged conclusions.
2. **Horizontal Fork (`branch` / 横向分叉)**: Split any detail off a main node into a parallel branch assigned to a chosen Bot (`Sol6.2`, `Helium`, `Carbon`, `Hydrogen`, `neon4`, etc.). CogniVein auto-compiles a structured **前情提要 (Context Briefing)** from the ancestor main chain + locked decisions, and dispatches a real isolated chat (`agent-loft orchestration send --to bot:<name> --chat new ...`) so the user & Bot can debate 15 rounds without polluting the main trunk.
3. **Sync Reply (`同步回复`)**: Pulls the assigned Bot's latest reply from its branch chat into the branch node.
4. **Decision Lock (`拍板锁死 🔒`)**: Seals the distilled conclusion, key constraints, and rejected alternatives on the branch (`status = "locked"`, immutable unless explicitly reopened).
5. **One-Click Merge to Main (`一键合回主线 ⤢`)**: Creates a Merge Commit node on the main trunk with a curved merge edge, generates a concise noise-free **Merge Digest**, and optionally delivers ONLY that clean digest back to the Mainline Bot/Chat (or copies Markdown).
6. **Archive Vault (`项目归档 📦`)**: Freezes completed sandboxes into a searchable Archive Vault (`storage:own`), exports a structured Markdown Decision Report (`files.saveAs` + optional local file in `archiveDir`), and supports read-only inspection or **Fork New Sandbox from Archive** so the main chat stays spotless.

---

## 2. Environment, Zero-Build Native Tooling & Strict File Ownership

- **Node / CLI**:
  - `AGENT_LOFT="${AGENT_LOFT_CLI_COMMAND:-agent-loft}"`
  - Node 24+ available on `PATH`.
  - Generate typings inside any worktree with: `"${AGENT_LOFT_CLI_COMMAND:-agent-loft}" plugin types .` (never edit or commit `.agent-loft/`).
  - Run tests with: `"${AGENT_LOFT_CLI_COMMAND:-agent-loft}" plugin test . --json` (uses built-in `agent-loft/testing`: `test`, `assert`, `mountWorker`, `mockHost`, `mockEditorHost`).
- **Zero network / zero external CDN / zero bundler**: All CSS/TS/SVG/assets MUST be self-contained inside the plugin folder. Style with `--loft-*` CSS variables and react to `loft.on('theme', ...)` for Light & Dark themes.
- **Zero file overlap across parallel Office branches**:

| Owner               | Branch               | Owned Paths (STRICT)                                                                                                                                                                                                                         |
| ------------------- | -------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `neon4` (Commander) | `main`               | `.gitignore`, `.gitattributes`, `tsconfig.json`, `docs/CONTRACT.md`, final `agent-loft-plugin.json` assembly, merges & local install                                                                                                         |
| `Sol6.2`            | `feat/core-worker`   | `src/types.ts`, `src/protocol.ts`, `src/graph.ts`, `src/bot-bridge.ts`, `src/main.ts`, `src/graph.test.ts`, `src/main.test.ts`                                                                                                               |
| `Helium`            | `feat/visual-editor` | `editor/types.ts`, `editor/sync.ts`, `editor/layout.ts`, `editor/styles.ts`, `editor/canvas.ts`, `editor/main.ts`, `editor/sync.test.ts`, `editor/layout.test.ts`, `assets/icon.png`, `assets/cover.png`, `templates/starter.cognivein.json` |
| `Carbon`            | `feat/sidebar-panel` | `panel/types.ts`, `panel/state.ts`, `panel/styles.ts`, `panel/mini-graph.ts`, `panel/views.ts`, `panel/main.ts`, `panel/state.test.ts`                                                                                                       |
| `Hydrogen`          | `feat/qa-docs`       | `README.md`, `docs/USER_GUIDE.md`, `tests/e2e-lifecycle.test.ts`                                                                                                                                                                             |

> **Do NOT edit `agent-loft-plugin.json` on feature branches** so there are zero merge conflicts and `plugin test` runs cleanly in every worktree! During Phase 2 integration on `main`, `neon4` will switch `agent-loft-plugin.json` to the full `trusted-worker` production manifest specified in Section 6 below.

---

## 3. Frozen Data Schema (`CogniVeinDocument` — `.cognivein.json` & `loft.storage`)

All dates are Unix epoch milliseconds (`number`). All IDs are opaque URL-safe strings (e.g. `sb_...`, `n_...`, `b_...`, `ar_...`).

```ts
export type MainNodeKind = 'goal' | 'milestone' | 'merge' | 'note'
export type BranchStatus = 'draft' | 'discussing' | 'locked' | 'merged' | 'abandoned'
export type SandboxStatus = 'active' | 'archived'
export type DispatchMode = 'handoff' | 'question'

export interface MainNode {
  id: string
  kind: MainNodeKind
  title: string
  summary: string
  createdAt: number
  updatedAt: number
  /** Present when kind === 'merge': source branch that merged into this main node */
  mergedFromBranchId?: string
  /** Optional tags or references (PR URLs, file paths, item links) */
  refs?: string[]
}

export interface BranchReply {
  id: string
  author: string
  content: string
  capturedAt: number
  source: 'bot-cli' | 'manual'
}

export interface DecisionLock {
  conclusion: string
  constraints: string[]
  rejectedOptions: string[]
  lockedBy: string
  lockedAt: number
  /** Short deterministic 8-hex SHA/FNV seal computed over branchId + conclusion + constraints */
  sealHash: string
}

export interface BranchNode {
  id: string
  /** MainNode.id where this horizontal branch forked off */
  parentMainNodeId: string
  /** MainNode.id created on main when merged (set once status === 'merged') */
  mergedMainNodeId?: string
  title: string
  question: string
  assigneeBot: string
  /** Color token key for visual lane rendering: 'teal' | 'indigo' | 'emerald' | 'violet' | 'amber' | 'rose' */
  laneColor: 'teal' | 'indigo' | 'emerald' | 'violet' | 'amber' | 'rose'
  status: BranchStatus
  /** Auto-compiled structured context briefing sent to the assigned Bot */
  contextBrief: string
  /** Dispatch metadata when sent to a real Agent Loft Bot */
  dispatch?: {
    mode: DispatchMode
    messageId?: string
    chatId?: string
    chatTitle?: string
    dispatchedAt: number
    lastSyncedAt?: number
  }
  replies: BranchReply[]
  decision?: DecisionLock
  createdAt: number
  updatedAt: number
}

export interface SandboxArchiveMeta {
  archivedAt: number
  archiveSummary: string
  markdownPath?: string
  tags: string[]
  stats: {
    mainNodeCount: number
    branchCount: number
    mergedBranchCount: number
    lockedDecisionCount: number
    distilledRepliesCount: number
  }
}

export interface CogniVeinSandbox {
  schemaVersion: 1
  id: string
  title: string
  goal: string
  status: SandboxStatus
  /** Target mainline bot/chat where merge digests can be pushed back */
  mainTarget?: {
    botName: string
    chatId?: string
    chatTitle?: string
  }
  /** Optional workspace path if linked to a .cognivein.json file */
  filePath?: string
  tags: string[]
  mainNodes: MainNode[]
  branches: BranchNode[]
  archive?: SandboxArchiveMeta
  createdAt: number
  updatedAt: number
}

/** Root JSON schema stored in a `.cognivein.json` file */
export type CogniVeinDocument = CogniVeinSandbox

/** Live Bot descriptor returned by worker from `agent-loft bot list` */
export interface BotInfo {
  name: string
  agent: string
  purpose: string
  chatsCount: number
  paused?: boolean
}

export interface BotChatSummary {
  chatId: string
  title: string
  activeAgo: string
  lastAsk?: string
  lastReply?: string
  isHome?: boolean
}

export interface CogniVeinStoreState {
  activeSandboxId: string | null
  sandboxes: CogniVeinSandbox[]
  updatedAt: number
}
```

### Storage Keys (`storage:own`)

- `'cognivein.store.v1'`: `CogniVeinStoreState` (holds all active & archived sandboxes; seeded on first load with 1 helpful welcome starter sandbox if empty so the UI is never blank).

### Deterministic Document Merge (`mergeDocuments(base, outside, mine)`)

Used by `editor/sync.ts` and `src/graph.ts`:

- Merge `mainNodes` and `branches` **by `id`** (never by array index!):
  - Items added on either side are preserved.
  - Items modified on only one side take the modified version.
  - Items modified on both sides take the entry with the newer `updatedAt` (merging `replies` union by `reply.id` and preferring a present `decision` over absent).
  - Top-level fields (`title`, `goal`, `status`, `archive`, `mainTarget`, `tags`) prefer the side that changed relative to `base`, or newer `updatedAt` on conflict.

---

## 4. Worker ↔ Panel / Editor RPC Protocol (`src/protocol.ts`)

Both `panel/main.ts` and `editor/main.ts` communicate with `src/main.ts` via `loft.plugin.request(name, input)` and subscribe to worker pushes via `loft.plugin.on(event, handler)`.

### Requests (`PluginRequests`)

| Request Name                          | Input                                                                                                                                                                                                                  | Output                                                                                                                                          |
| ------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------- |
| `'cognivein.state.get'`               | `{}`                                                                                                                                                                                                                   | `{ state: CogniVeinStoreState; bots: BotInfo[]; workspace: { workspaceId?: string; displayName: string; branch: string } \| null }`             |
| `'cognivein.bots.list'`               | `{ refresh?: boolean }`                                                                                                                                                                                                | `{ bots: BotInfo[]; source: 'live-cli' \| 'fallback'; error?: string }`                                                                         |
| `'cognivein.bots.chats'`              | `{ botName: string }`                                                                                                                                                                                                  | `{ chats: BotChatSummary[]; error?: string }`                                                                                                   |
| `'cognivein.sandbox.create'`          | `{ title: string; goal: string; mainBot?: string; tags?: string[] }`                                                                                                                                                   | `{ sandbox: CogniVeinSandbox; state: CogniVeinStoreState }`                                                                                     |
| `'cognivein.sandbox.select'`          | `{ sandboxId: string }`                                                                                                                                                                                                | `{ state: CogniVeinStoreState }`                                                                                                                |
| `'cognivein.sandbox.syncDoc'`         | `{ sandbox: CogniVeinSandbox }`                                                                                                                                                                                        | `{ sandbox: CogniVeinSandbox; state: CogniVeinStoreState }` (upserts an editor document into shared store so Sidebar & Status Bar stay in sync) |
| `'cognivein.main.addNode'`            | `{ sandboxId: string; kind: 'milestone' \| 'note'; title: string; summary: string; refs?: string[] }`                                                                                                                  | `{ node: MainNode; sandbox: CogniVeinSandbox }`                                                                                                 |
| `'cognivein.branch.previewBrief'`     | `{ sandboxId: string; parentMainNodeId: string; title: string; question: string; assigneeBot: string }`                                                                                                                | `{ brief: string }`                                                                                                                             |
| `'cognivein.branch.fork'`             | `{ sandboxId: string; parentMainNodeId: string; title: string; question: string; assigneeBot: string; laneColor?: BranchNode['laneColor']; customBrief?: string; dispatchNow?: boolean; dispatchMode?: DispatchMode }` | `{ branch: BranchNode; sandbox: CogniVeinSandbox; dispatched: boolean; dispatchError?: string }`                                                |
| `'cognivein.branch.dispatch'`         | `{ sandboxId: string; branchId: string; mode?: DispatchMode; customBrief?: string }`                                                                                                                                   | `{ branch: BranchNode; sandbox: CogniVeinSandbox; dispatched: boolean; dispatchError?: string }`                                                |
| `'cognivein.branch.syncReply'`        | `{ sandboxId: string; branchId: string }`                                                                                                                                                                              | `{ branch: BranchNode; sandbox: CogniVeinSandbox; newReplyAdded: boolean; error?: string }`                                                     |
| `'cognivein.branch.addManualReply'`   | `{ sandboxId: string; branchId: string; author: string; content: string }`                                                                                                                                             | `{ branch: BranchNode; sandbox: CogniVeinSandbox }`                                                                                             |
| `'cognivein.branch.lock'`             | `{ sandboxId: string; branchId: string; conclusion: string; constraints?: string[]; rejectedOptions?: string[]; lockedBy?: string }`                                                                                   | `{ branch: BranchNode; sandbox: CogniVeinSandbox }`                                                                                             |
| `'cognivein.branch.reopen'`           | `{ sandboxId: string; branchId: string }`                                                                                                                                                                              | `{ branch: BranchNode; sandbox: CogniVeinSandbox }`                                                                                             |
| `'cognivein.branch.merge'`            | `{ sandboxId: string; branchId: string; deliverToMain?: boolean; mainBot?: string; mainChatId?: string }`                                                                                                              | `{ mergeNode: MainNode; branch: BranchNode; sandbox: CogniVeinSandbox; digest: string; delivered: boolean; deliveryError?: string }`            |
| `'cognivein.sandbox.archive'`         | `{ sandboxId: string; archiveSummary?: string; tags?: string[]; writeFile?: boolean }`                                                                                                                                 | `{ sandbox: CogniVeinSandbox; markdown: string; filePath?: string; state: CogniVeinStoreState }`                                                |
| `'cognivein.sandbox.forkFromArchive'` | `{ archiveSandboxId: string; newTitle: string; newGoal?: string }`                                                                                                                                                     | `{ sandbox: CogniVeinSandbox; state: CogniVeinStoreState }`                                                                                     |
| `'cognivein.sandbox.exportMarkdown'`  | `{ sandboxId: string }`                                                                                                                                                                                                | `{ filename: string; markdown: string }`                                                                                                        |
| `'cognivein.sandbox.openInEditor'`    | `{ sandboxId: string }`                                                                                                                                                                                                | `{ opened: boolean; filePath?: string; error?: string }` (writes `.cognivein.json` into active workspace or archive dir & calls `editor.open`)  |

### Worker Push Events (`PluginPanelEvents`)

- `'cognivein.updated'`: `{ activeSandboxId: string | null; activeBranches: number; lockedPendingMerge: number; archivedCount: number; updatedAt: number }`

---

## 5. Context Briefing & Merge Digest Formats

### Compiled Context Briefing (`compileContextBrief`)

When forking a branch to a Bot, the compiled Markdown brief MUST contain:

1. `# 【智脉分叉任务】<branch.title>`
2. `## 主线目标（Main Goal）` — sandbox title + goal
3. `## 前情提要（Mainline Timeline up to Fork Point）` — ordered ancestor `mainNodes` up to `parentMainNodeId` (concise titles + summaries)
4. `## 已拍板锁定的前置结论（Locked Decisions）` — summaries of any already-locked/merged branches so the Bot respects prior decisions
5. `## 本分叉需深聊的具体问题（Branch Question）` — `branch.question`
6. `## 协作约定` — explicit instruction: keep this discussion focused on this sub-topic; conclude with clear recommendation, constraints, and trade-offs for locking & merging back to main.

### Clean Merge Digest (`compileMergeDigest`)

When merging a locked branch back to Main Trunk:

1. `## ⤢ 智脉结论合入：<branch.title>`
2. `- 负责 Bot：<assigneeBot> · 锁死印章：#<sealHash>`
3. `- 原始议题：<question>`
4. `### 拍板结论` — `decision.conclusion`
5. `### 关键约束` — bullet list (`decision.constraints`)
6. `### 已排除方案` — bullet list (`decision.rejectedOptions`)
7. `> （本结论已由智脉压缩沉淀，原始多轮讨论保留在分支归档中，无需拉回主线上下文。）`

---

## 6. Final Production `agent-loft-plugin.json` (Assembled by `neon4` on `main` Integration)

```json
{
  "manifestVersion": 2,
  "id": "cognivein",
  "name": "智脉 · CogniVein",
  "version": "0.1.0",
  "description": "像 Git 开分支一样的可视化人机协作沙盘：主线留大方案，横向分叉派给不同 Bot 带前情提要并行深聊，拍板锁死后一键合回主线并归档沉淀。",
  "author": { "name": "Agent Loft Office" },
  "license": "MIT",
  "icon": "assets/icon.png",
  "cover": {
    "path": "assets/cover.png",
    "alt": "智脉 CogniVein 可视化人机协作分叉沙盘与归档面板"
  },
  "engines": { "agent-loft": ">=1.4.300" },
  "execution": "trusted-worker",
  "pluginApi": 1,
  "main": "src/main.ts",
  "capabilities": [
    { "kind": "storage:own" },
    { "kind": "settings:own" },
    { "kind": "workspace:read" },
    { "kind": "workspace:write" },
    { "kind": "agent:read" },
    { "kind": "notifications:show" }
  ],
  "contributes": {
    "panels": [
      {
        "id": "sandbox",
        "title": "智脉 CogniVein",
        "icon": "branch",
        "entry": "panel/main.ts",
        "ui": "html",
        "whenHidden": "keep"
      }
    ],
    "customEditors": [
      {
        "id": "canvas",
        "title": "智脉沙盘",
        "icon": "assets/icon.png",
        "extensions": [".cognivein.json"],
        "entry": "editor/main.ts",
        "priority": "default",
        "contentKind": "text",
        "frame": "isolated"
      }
    ],
    "newFiles": [
      {
        "id": "new-sandbox",
        "title": "新建智脉沙盘 (.cognivein.json)",
        "extension": ".cognivein.json",
        "template": "templates/starter.cognivein.json",
        "icon": "assets/icon.png"
      }
    ],
    "commands": [
      { "id": "cognivein.openCanvas", "title": "智脉：打开宽屏可视化沙盘", "when": "global" },
      { "id": "cognivein.newSandbox", "title": "智脉：新建人机协作脉络", "when": "global" },
      {
        "id": "cognivein.archiveActive",
        "title": "智脉：归档当前脉络并导出决策报告",
        "when": "global"
      }
    ],
    "keybindings": [{ "command": "cognivein.openCanvas", "key": "Mod+Shift+V", "when": "global" }],
    "statusBarItems": [
      {
        "id": "status",
        "text": "智脉",
        "icon": "branch",
        "tone": "accent",
        "alignment": "right",
        "tooltip": "智脉（CogniVein）可视化人机协作沙盘",
        "command": "cognivein.openCanvas"
      }
    ],
    "events": [{ "on": "agent.status.changed" }, { "on": "workspace.changed" }],
    "settings": [
      {
        "key": "defaultMainBot",
        "title": "默认主线总指挥 Bot",
        "description": "合回主线结论时默认推送的目标 Bot 名称。",
        "type": "string",
        "default": "neon4"
      },
      {
        "key": "archiveDir",
        "title": "Markdown 归档目录",
        "description": "归档脉络时导出本地 Markdown 决策报告的目录路径。",
        "type": "string",
        "default": "~/agent-loft/archives/cognivein"
      },
      {
        "key": "autoWriteArchiveFile",
        "title": "归档时自动写入本地 Markdown 报告",
        "description": "开启后，归档脉络时会自动在归档目录生成一份可检索的 Markdown 文件。",
        "type": "boolean",
        "default": true
      },
      {
        "key": "defaultDispatchMode",
        "title": "分支派发默认模式",
        "description": "派发横向分支给 Bot 时使用移交独立聊天（handoff）或带回复问询（question）。",
        "type": "string",
        "enum": ["handoff", "question"],
        "enumLabels": ["移交独立深聊 (handoff)", "问询回传 (question)"],
        "default": "handoff"
      }
    ]
  }
}
```

---

## 7. Visual & Asset Constraints (`Helium` & `Carbon`)

- **Studio Loft Architectural Aesthetic**:
  - Uses `--loft-background`, `--loft-card`, `--loft-foreground`, `--loft-muted`, `--loft-muted-foreground`, `--loft-border`, `--loft-primary`, `--loft-accent`, `--loft-destructive`, `--loft-radius`, `--loft-font-sans`, `--loft-font-mono`.
  - Crisp Light AND Dark mode rendering (re-render / restyle on `loft.on('theme', ...)`).
  - Never use unsafe `innerHTML` with untrusted user/Bot strings (build DOM safely with `document.createElement` / `textContent` / SVG DOM APIs!).
- **Icon & Cover Requirements** (`references/manifest.md` strict validator rules!):
  - `assets/icon.png`: static PNG, **square, at least 128×128** (recommended 256×256), **≤ 256 KB**.
  - `assets/cover.png`: static PNG, **16:10, at least 800×500** (recommended 1600×1000), **≤ 1024 KB**.
  - `templates/starter.cognivein.json`: valid UTF-8 `CogniVeinDocument` JSON (≤ 256 KB) showcasing a rich, realistic Chinese multi-Bot architecture collaboration example (1 main goal + milestones + 3 colored parallel branches: 1 `merged` into main, 1 `locked` ready to merge, 1 `discussing` active with Bot!).

# 智脉（CogniVein）— Shared Engineering Contract v0.3.0

> **Status**: FROZEN (Phase 1 CORE Serial Contract Lock)  
> **Extends**: `docs/CONTRACT.md` (v0.1.0 / v0.2.x remains 100% backward-compatible)  
> **Plugin ID**: `cognivein` · **Target Version**: `0.3.0`  
> **Capabilities**: Unchanged (exact same 6 capabilities → `needsReconsent: false`)

---

## 1. Overview & v0.3.0 Architecture

CogniVein `v0.3.0` adds a deterministic quality-control and anti-context-rot layer on top of the Git-like branching workflow without breaking any `0.1.0` / `0.2.x` document, RPC, or manifest capability:

1. **0-Token Gate Engine (`Oxlint` + Deterministic Checks)**: Runs zero-LLM static checks locally against a branch's bound repo/worktree (`workspacePath` or active workspace), returning a compact capped `GateReport` JSON (`version: '0.3'`).
2. **3-Strike Circuit Breaker**: Tracks consecutive gate failures per branch (`ok` → `strike_1_repair` → `strike_2_escalate` → `strike_3_halted`), preventing infinite repair loops and token burn.
3. **Cold-Start Blind Audit Brief (`AUDIT_INDEX.md`) & Anti-Self-Approval**: Compiles a spotless cold-start audit brief (stripping all author retry/repair chatter) and enforces independent verification by a distinct Bot via `--chat new`.
4. **Standalone Reusable CLI (`bin/cognivein-gate.mjs`)**: Zero-dependency Node 22/24 CLI usable by any Agent Loft worker on any repository.

---

## 2. Frozen Data Schema Additions (Backward-Compatible)

All new types are defined in `src/types.ts` and mirrored identically in the isolated frames `editor/types.ts` and `panel/types.ts`.

### 2.1 0-Token Gate Types

```ts
export type GateStatus = 'idle' | 'pass' | 'fail' | 'blocked'
export type GateCheckId =
  | 'oxlint'
  | 'oxfmt'
  | 'typecheck'
  | 'anti_gaming'
  | 'comment_noise'
  | 'path_hygiene'
  | 'arch_boundaries'
export type GateCheckStatus = 'pass' | 'fail' | 'skip'
export type GateRiskLevel = 'low' | 'high'
export type GateReviewTrack = 'oracle_direct' | 'cold_start_blind'
export type GateViolationSeverity = 'error' | 'warning'

export interface GateViolation {
  checkId: GateCheckId
  severity: GateViolationSeverity
  file: string
  line: number
  column?: number
  rule: string
  message: string
  fixHint: string
}

export interface GateCheckResult {
  id: GateCheckId
  label: string
  status: GateCheckStatus
  durationMs: number
  toolVersion?: string
  summary: string
  violationCount: number
  skippedReason?: string
  installHint?: string
}

export interface GateReport {
  version: '0.3'
  status: GateStatus
  oxlintStatus: GateCheckStatus
  riskLevel: GateRiskLevel
  reviewTrack: GateReviewTrack
  riskReasons: string[]
  targetPath: string
  baseRef?: string
  commitSha?: string
  changedFilesCount: number
  durationMs: number
  checkedAt: number
  checks: GateCheckResult[]
  violations: GateViolation[] // capped at GATE_MAX_VIOLATIONS (30)
  totalViolations: number
}
```

### 2.2 3-Strike Circuit Breaker & Blind Audit Types

```ts
export type StrikePhase = 'ok' | 'strike_1_repair' | 'strike_2_escalate' | 'strike_3_halted'
export type StrikeCount = 0 | 1 | 2 | 3
export type StrikeNumber = 1 | 2 | 3
export type RepairDispatchMode = 'strike1_local' | 'strike2_cold_escalate'

export interface StrikeEvent {
  strike: StrikeNumber
  at: number
  phase: StrikePhase
  summary: string
  violationCount: number
  commitSha?: string
  actionTaken?: string
}

export interface BranchStrikeState {
  count: StrikeCount
  phase: StrikePhase
  haltedReason?: string
  lastUpdatedAt: number
  history: StrikeEvent[]
}

export type VerifierStatus =
  | 'not_needed'
  | 'pending'
  | 'dispatched'
  | 'passed'
  | 'changes_requested'
export type VerifyVerdict = 'passed' | 'changes_requested'

export interface AuditBriefRecord {
  generatedAt: number
  commitSha?: string
  baseRef?: string
  riskLevel: GateRiskLevel
  reviewTrack: GateReviewTrack
  authorBot: string
  authorDispatchId?: string
  verifierBot?: string
  verifierDispatchId?: string
  verifierStatus: VerifierStatus
  briefMarkdown: string
  mandatoryCommands: string[]
}
```

### 2.3 Optional `BranchNode` Extensions

All four additions on `BranchNode` are strictly optional (`?`):

```ts
export interface BranchNode {
  // ... existing v0.1 / v0.2 fields unchanged ...
  workspacePath?: string
  gateReport?: GateReport
  strikeState?: BranchStrikeState
  auditBrief?: AuditBriefRecord
}
```

> **Canonical Author Bot Field**: `BranchNode` stores the assigned author Bot in `branch.assigneeBot`. Anti-Self-Approval checks compare against `branch.assigneeBot` (and `branch.auditBrief?.authorBot` when present).

### 2.4 Backward-Compatible Migration & 3-Way Merge Rules

- **`schemaVersion` stays `1`** (`CogniVeinSandbox.schemaVersion = 1`). All existing `0.1.0` and `0.2.x` `.cognivein.json` files and `cognivein.store.v1` entries load and validate with zero migration required.
- **`validateDocument` (`src/graph.ts`) & `normalizeDocument` (`editor/types.ts`)**:
  - Accept `undefined` for `workspacePath`, `gateReport`, `strikeState`, `auditBrief`.
  - When present, validate structure (`gateReport.version === '0.3'`, valid enums, safe integer timestamps, bounded `strikeState.count` in `0..3`).
  - `storage:own` 256 KiB single-key budget remains enforced: `gateReport.violations` MUST be capped at `GATE_MAX_VIOLATIONS = 30` and `auditBrief.briefMarkdown` SHOULD stay concise (`<= 12 KiB`).
- **3-Way Document Merge (`src/graph.ts` & `editor/sync.ts`)**:
  - `workspacePath`: standard scalar 3-way merge (`updatedAt` tie-break).
  - `gateReport`: if changed on both sides, prefer the report with newer `checkedAt`.
  - `strikeState`: if changed on both sides, prefer the state with newer `lastUpdatedAt`, union `history` entries by `(strike, at)` sorted chronologically, and never silently drop `strike_3_halted` unless the newer side explicitly reset to `ok`.
  - `auditBrief`: if changed on both sides, prefer newer `generatedAt`, preserving a recorded `verifierStatus` (`passed` / `changes_requested`) over `pending` / `dispatched` when targeting the same `commitSha`.

---

## 3. 0-Token Gate Engine Specification

### 3.1 Gate Checks (6 Core Checks + Optional `oxfmt`)

Every check executes locally with **zero LLM tokens**, records `durationMs`, and emits normalized `GateViolation` entries capped to the top `GATE_MAX_VIOLATIONS = 30` (errors sorted before warnings) while recording the exact `totalViolations`.

| #   | `GateCheckId`     | Default Mode | What It Checks                                                                                                                                                                                                                                                                                        | Pass / Fail / Skip Semantics                                                                                                                                                         |
| --- | ----------------- | ------------ | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| 1   | `oxlint`          | Core         | Fast Rust JS/TS linter (`oxlint --format json`) on changed JS/TS/MJS/CJS files (or repo files if no base diff)                                                                                                                                                                                        | `fail` on lint errors; `skip` with `installHint` if `oxlint` binary not found UNLESS `oxlint` is in `requireTools` (then `fail`). `report.oxlintStatus` mirrors this check's status. |
| 2   | `typecheck`       | Core         | `tsc --noEmit` when `tsconfig.json` exists in target repo                                                                                                                                                                                                                                             | `fail` on TS diagnostics; `skip` if no `tsconfig.json` or no `tsc` binary UNLESS `typecheck` is in `requireTools` (then `fail`).                                                     |
| 3   | `anti_gaming`     | Core         | Zero-dependency static scan on changed files/diff for test/lint gaming patterns: newly added `.skip` / `.only` / `xit` / `xdescribe`, `eslint-disable` / `oxlint-disable` / `@ts-ignore` / `@ts-nocheck` suppressions, `assert.ok(true)` / vacuous tests, or deleted assertions without justification | `fail` if error-severity gaming pattern found in added lines; `pass` otherwise.                                                                                                      |
| 4   | `comment_noise`   | Core         | Detects noisy AI narration/scaffolding comments in added diff lines (e.g., excessive boilerplate narration, leftover `TODO(ai)` / `FIXME: remove`, or high comment-to-code bloat on small diffs)                                                                                                      | Emits `warning` (or `error` on explicit leftover debug markers like `console.log('DEBUG')` / `debugger;`).                                                                           |
| 5   | `path_hygiene`    | Core         | Scans added/changed files for hardcoded machine-local user home paths (macOS/Linux/Windows user-directory absolute prefixes), accidental `.env` / secret keys, or forbidden `.agent-loft/` generated artifacts committed                                                                              | `fail` immediately on any match (`severity: 'error'`).                                                                                                                               |
| 6   | `arch_boundaries` | Core         | Enforces project architectural boundaries: isolated frames (`editor/`, `panel/`) MUST NOT import `src/` or Node built-ins; zero external `http://` / `https://` URLs (outside W3C SVG/XHTML XML namespaces); zero unsafe `innerHTML` / `outerHTML` / `insertAdjacentHTML` / `eval` / `new Function`   | `fail` on any boundary violation (`severity: 'error'`).                                                                                                                              |
| 7   | `oxfmt`           | Optional     | Optional formatter check (`oxfmt --check`) when `oxfmt` binary is available or requested via `requireTools`                                                                                                                                                                                           | `skip` when binary absent unless `oxfmt` is listed in `requireTools`; `fail` on formatting drift.                                                                                    |

### 3.2 Tool Binary Discovery Order (Zero Hardcoded User Paths)

For external binaries (`oxlint`, `oxfmt`, `tsc`):

1. Explicit plugin setting (`oxlintPath` for `oxlint`) or environment variable (`COGNIVEIN_OXLINT_PATH`, `COGNIVEIN_OXFMT_PATH`, `COGNIVEIN_TSC_PATH`).
2. Target repo local `node_modules/.bin/<tool>`.
3. System `PATH`.
4. Shared QA fallback using runtime `os.homedir()`: `path.join(os.homedir(), 'agent-loft', 'qa-deps', 'node_modules', '.bin', tool)`.

**NEVER hardcode machine-local user home directory paths anywhere in source code, tests, or CLI scripts.**

### 3.3 Overall `GateStatus`, Risk Classification & Review Track

- **Overall `GateReport.status`**:
  - `'blocked'` if the branch is already in `strike_3_halted` (or a required tool is missing / execution blocked).
  - `'fail'` if any check has `status === 'fail'`.
  - `'pass'` if zero checks failed (every check is `'pass'` or `'skip'`).
- **Risk Classification (`riskLevel` & `reviewTrack`)**:
  - `'high'` → `reviewTrack: 'cold_start_blind'` when ANY of the following holds (each adds an entry to `riskReasons`):
    - `changedFilesCount >= 8` or large diff (`>= 300` added/modified lines).
    - Touches high-risk areas: manifest/capabilities (`agent-loft-plugin.json`), security/auth/protocol/storage/bridge (`src/protocol.ts`, `src/bot-bridge.ts`, `src/main.ts`, `bin/`), or schema files (`types.ts`).
    - Branch previously triggered Strike 1+ (`strikeState.count >= 1`).
    - Any gate check was `fail` or a core check (`oxlint` / `typecheck`) was `skip`.
  - `'low'` → `reviewTrack: 'oracle_direct'` otherwise (small, clean, deterministic-passing diff).

### 3.4 v0.3.0 静态门禁语法边界（Static Scanner Syntax Scope & Verdict Conflict Rejection）

- **零依赖词法门禁覆盖范围**：`src/gate/scanners.mjs` 采用零外部依赖的 JS/TS 词法与作用域分析，覆盖标准测试跳过（`.skip`/`.only`/选项对象/条件覆写/展开覆盖以及基线与候选有效跳过状态差异）、空集合与有序无条件集合变更（`length = 0`、`pop()`、`shift()`、`splice(0)`、`clear()`、`push()` 等）、以及隔离帧内相对路径、`#...` 子路径、包自引用、常量传播与遮蔽动态导入（含无花括号嵌套循环语句、函数级 `var` 提升、多字段 TS 返回类型标注）。
- **Fail-Closed 边界回退**：超出标准静态词法范围的任意复杂运行时控制流或动态元编程（如不可解析的动态导入、非字面量回调、动态属性计算）按 **fail-closed** 原则报错或升级至高风险人工/冷启动盲审（`cold_start_blind`），不作乐观放行。
- **盲审裁决唯一性与冲突拒收**：盲审官回复中最多只能包含**一条**顶层独立裁决行（`VERDICT: PASSED` 或 `VERDICT: CHANGES_REQUESTED`）；若需引用历史或上轮裁决，必须将其放入 `>` 引用块或代码围栏内。包含多条相互冲突顶层裁决行的回复在两个方向（`passed` 与 `changes_requested`）均会被严格拒收。

---

## 4. 3-Strike Circuit Breaker State Machine

| Current State                            | Trigger                        | Next State                       | Behavior                                                                                                                                                                                |
| ---------------------------------------- | ------------------------------ | -------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `ok` (`count: 0`)                        | `runGate` → `pass`             | `ok` (`count: 0`)                | Clears `haltedReason`; branch stays healthy.                                                                                                                                            |
| `ok` (`count: 0`)                        | `runGate` → `fail`             | `strike_1_repair` (`count: 1`)   | Appends `StrikeEvent(strike: 1)`. Eligible for `dispatchRepair(mode: 'strike1_local')`.                                                                                                 |
| `strike_1_repair` (`count: 1`)           | `runGate` → `fail`             | `strike_2_escalate` (`count: 2`) | Appends `StrikeEvent(strike: 2)`. Eligible for `dispatchRepair(mode: 'strike2_cold_escalate')`.                                                                                         |
| `strike_2_escalate` (`count: 2`)         | `runGate` → `fail`             | `strike_3_halted` (`count: 3`)   | **Circuit breaker trips!** Sets `haltedReason`, sets `report.status = 'blocked'`, appends `StrikeEvent(strike: 3)`. Blocks all automated `dispatchRepair` calls with `STRIKE_3_HALTED`. |
| `strike_3_halted` (`count: 3`)           | `runGate` (without reset)      | `strike_3_halted` (`count: 3`)   | Remains halted (`report.status = 'blocked'`) until human/commander calls `cognivein.branch.resetStrike`.                                                                                |
| `strike_1_repair` or `strike_2_escalate` | `runGate` → `pass`             | `ok` (`count: 0`)                | Auto-recovers to `ok` (preserves `history` for auditability).                                                                                                                           |
| Any state                                | `cognivein.branch.resetStrike` | `ok` (`count: 0`)                | Clears `haltedReason`, records manual intervention in `workLog`, preserves `history`.                                                                                                   |

### Repair Prompt Discipline

- **`strike1_local`**: Sends to `branch.assigneeBot` ONLY a compact structured prompt containing `branch.title`, `commitSha`, failed check summary, and capped `violations` (`file:line` · `rule` · `message` · `fixHint`). **NEVER** dump raw terminal stdout/stderr logs.
- **`strike2_cold_escalate`**: Dispatches via `--chat new` to `escalateBotName` (defaulting to a distinct/stronger Bot, or `branch.assigneeBot` in a brand-new cold session if no alternate Bot is available — preferring a distinct Bot when configured) with ONLY the branch goal, pinned `commitSha`, and compact gate diagnostics. **Strictly omits** all prior Strike-1 retry/repair chatter.
- **`strike_3_halted`**: `cognivein.branch.dispatchRepair` MUST reject with error code `STRIKE_3_HALTED` and NOT invoke `bridge.send`.

---

## 5. Cold-Start Blind Audit Brief (`AUDIT_INDEX.md`) & Anti-Self-Approval

### 5.1 `AUDIT_INDEX.md` Structure

Generated by both `cognivein.branch.generateAuditBrief` and `bin/cognivein-gate.mjs brief`:

1. `# AUDIT_INDEX · <branch.title or --title>`
2. **Metadata Block**: Pinned `commitSha`, `baseRef`, `authorBot`, `riskLevel`, `reviewTrack`, `generatedAt` (ISO-8601).
3. `## Changed Files` — clean file list + diffstat (`git diff --stat <baseRef>...HEAD` or working tree status).
4. `## 0-Token Gate Summary` — Markdown table of every `GateCheckResult` (`Check | Status | Violations | Duration | Summary`), plus `riskReasons`.
5. `## Mandatory Verification Commands` — exact runnable commands (`mandatoryCommands`, e.g., `node bin/cognivein-gate.mjs check --json`, `agent-loft plugin validate . --json`, `agent-loft plugin test . --json`).
6. `## Blind Review Checklist` — concise objective checklist for the cold-start verifier (correctness, boundary conditions, anti-gaming, regressions, verdict format).

**Strict Hygiene Rule**: `briefMarkdown` MUST NOT include `branch.replies`, prior Strike-1/Strike-2 repair logs, or author self-justifications.

### 5.2 Anti-Self-Approval Rules (`SELF_APPROVAL_BLOCKED`)

Enforced strictly in `cognivein.branch.dispatchBlindVerify` AND `cognivein.branch.recordVerifyVerdict`:

1. `verifierBot.trim().toLowerCase() !== branch.assigneeBot.trim().toLowerCase()` (and if `branch.auditBrief?.authorBot` is set, also `!== branch.auditBrief.authorBot.trim().toLowerCase()`). On violation, throw error with `code = 'SELF_APPROVAL_BLOCKED'`.
2. In `recordVerifyVerdict`, when both `verifierDispatchId` and `auditBrief.authorDispatchId` are non-empty, they MUST NOT be equal; otherwise throw `SELF_APPROVAL_BLOCKED`.
3. `dispatchBlindVerify` MUST send ONLY `auditBrief.briefMarkdown` using `chatId: 'new'` (`--chat new`) to `verifierBot`, then set `auditBrief.verifierBot = verifierBot`, `auditBrief.verifierDispatchId = receipt.messageId`, and `auditBrief.verifierStatus = 'dispatched'`.

---

## 6. Worker RPC Protocol Additions (`src/protocol.ts`)

All 23 existing v0.1/v0.2 RPCs remain 100% unchanged. Six new RPCs are added (total 29):

| RPC Method                               | Input                                                                                                          | Output                                                                     | Key Side Effects & Error Codes                                                                                                                                                                                                                                                                                      |
| ---------------------------------------- | -------------------------------------------------------------------------------------------------------------- | -------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `'cognivein.branch.runGate'`             | `{ sandboxId, branchId, targetPath?, baseRef?, requireTools? }`                                                | `{ sandbox, branch?, report: GateReport, strikeState: BranchStrikeState }` | Resolves `targetPath` (`input.targetPath \|\| branch.workspacePath \|\| active local workspace path`); errors `GATE_TARGET_MISSING` if none. Persists `branch.workspacePath`, `branch.gateReport`, updates `branch.strikeState`, appends compact `workLog` entry, syncs bound `.cognivein.json` in place if linked. |
| `'cognivein.branch.dispatchRepair'`      | `{ sandboxId, branchId, mode: 'strike1_local' \| 'strike2_cold_escalate', escalateBotName? }`                  | `{ sandbox, branch?, dispatched, mode, targetBot, compactPrompt, note }`   | Rejects with `STRIKE_3_HALTED` when `strikeState.phase === 'strike_3_halted'`. Dispatches compact repair prompt (`strike1_local`) or clean cold-start escalation via `--chat new` (`strike2_cold_escalate`). Appends `actionTaken` to latest `StrikeEvent`.                                                         |
| `'cognivein.branch.resetStrike'`         | `{ sandboxId, branchId, reason? }`                                                                             | `{ sandbox, branch? }`                                                     | Resets `strikeState.count = 0`, `phase = 'ok'`, clears `haltedReason`, records manual reset in `workLog`, syncs snapshot.                                                                                                                                                                                           |
| `'cognivein.branch.generateAuditBrief'`  | `{ sandboxId, branchId, targetPath?, baseRef? }`                                                               | `{ sandbox, branch?, auditBrief: AuditBriefRecord }`                       | Compiles spotless `AUDIT_INDEX.md` (zero author retry chatter), populates `branch.auditBrief` (`verifierStatus`: `'pending'` if `high` risk else `'not_needed'`), syncs snapshot.                                                                                                                                   |
| `'cognivein.branch.dispatchBlindVerify'` | `{ sandboxId, branchId, verifierBot }`                                                                         | `{ sandbox, branch?, dispatched, auditBrief, note }`                       | Enforces `SELF_APPROVAL_BLOCKED`. Generates brief if absent, sends ONLY `briefMarkdown` via `--chat new` to `verifierBot`, updates `verifierStatus = 'dispatched'`, appends `workLog` entry.                                                                                                                        |
| `'cognivein.branch.recordVerifyVerdict'` | `{ sandboxId, branchId, verifierBot, verdict: 'passed' \| 'changes_requested', summary, verifierDispatchId? }` | `{ sandbox, branch? }`                                                     | Enforces `SELF_APPROVAL_BLOCKED` (bot name + dispatch ID). Updates `auditBrief.verifierStatus = verdict`, appends `workLog` verdict entry, syncs snapshot.                                                                                                                                                          |

### Push Event (`cognivein.updated`)

`Updated` keeps all 5 existing required fields and adds 3 optional backward-compatible counters:

- `gateFailedBranches?: number`
- `haltedBranches?: number`
- `pendingBlindAudits?: number`

### Protocol Constants (`src/protocol.ts`)

- `COGNIVEIN_PROTOCOL_VERSION = '0.3'`
- `GATE_MAX_VIOLATIONS = 30`
- `COGNIVEIN_EVENTS`, `COGNIVEIN_COMMANDS`, `COGNIVEIN_ERROR_CODES`, `COGNIVEIN_V03_RPC_METHODS`

---

## 7. Plugin Manifest Updates (`agent-loft-plugin.json` — Owned by Lane 1)

- Bump `"version"` from `"0.2.1"` to `"0.3.0"`.
- **Keep the EXACT SAME 6 `capabilities`** (`storage:own`, `settings:own`, `workspace:read`, `workspace:write`, `agent:read`, `notifications:show`) so host upgrade has `needsReconsent: false`.
- **Add 2 commands** under `contributes.commands`:
  - `{ "id": "cognivein.runGate", "title": "智脉：运行 0-Token 质检门禁（Oxlint + 防作弊）", "when": "global" }`
  - `{ "id": "cognivein.generateAuditBrief", "title": "智脉：生成冷启动盲审简报（Audit Index）", "when": "global" }`
- **Add 1 keybinding** under `contributes.keybindings`:
  - `{ "command": "cognivein.runGate", "key": "Mod+Shift+G", "when": "global" }`
- **Add 2 optional settings** under `contributes.settings`:
  - `oxlintPath`: `{ "key": "oxlintPath", "title": "自定义 Oxlint 路径", "description": "可选：指定自定义 oxlint 可执行文件路径；留空则自动探测本地与共享依赖。", "type": "string", "default": "" }`
  - `gateStrictTools`: `{ "key": "gateStrictTools", "title": "门禁必选检查工具", "description": "可选：逗号分隔的必选工具列表（如 oxlint 或 oxlint,typecheck）；缺失时门禁将直接判定失败。", "type": "string", "default": "" }`

---

## 8. Standalone Reusable CLI Contract (`bin/cognivein-gate.mjs`)

Must run **zero-dependency** on Node 22/24 and Agent Loft's bundled Node (`ELECTRON_RUN_AS_NODE=1`), with zero hardcoded user home directory paths (using `os.homedir()` for `~/agent-loft/qa-deps` fallback discovery).

### Subcommands

1. **`check`**:

   ```sh
   node bin/cognivein-gate.mjs check [--repo <dir>] [--base <ref>] [--require-tool <name>]... [--oxlint-path <path>] [--json]
   ```
   - Defaults: `--repo` defaults to `process.cwd()`, `--base` auto-detects `main` / `HEAD~1` when in a git repo (falls back cleanly to working tree if not).
   - `--require-tool <name>` may be repeated or comma-separated (e.g. `--require-tool oxlint --require-tool typecheck`).
   - Output: when `--json` is set, prints strictly valid `GateReport` JSON to `stdout` (no extraneous logs on stdout). Without `--json`, prints concise human-readable check summary table.
   - Exit codes: `0` on `status === 'pass'`, `1` on `status === 'fail'` or `'blocked'`, `2` on invalid CLI arguments or unreadable `--repo`.

2. **`brief`**:
   ```sh
   node bin/cognivein-gate.mjs brief [--repo <dir>] [--base <ref>] [--author <bot>] [--title <str>] [--out <file>] [--json]
   ```
   - Runs the 0-Token Gate first (or uses provided state) and compiles the clean cold-start `AUDIT_INDEX.md`.
   - If `--out <file>` is given, writes UTF-8 Markdown to `<file>`.
   - If `--json` is set, prints `{ ok: true, report: GateReport, auditBrief: AuditBriefRecord, outPath?: string }` to `stdout`; otherwise prints raw `AUDIT_INDEX.md` Markdown to `stdout`.
   - Exit code: `0` on success, `2` on invalid CLI arguments or I/O error.

---

## 9. Phase 2 Parallel Lane File Ownership Matrix (Zero-Conflict Boundaries)

Phase 1 CORE files are **LOCKED**. Phase 2 workers operate strictly within their disjoint file sets below — zero overlap across Lanes 1, 2, and 3:

| Phase / Lane                | Scope                                                | Strictly Owned Files (Create / Edit)                                                                                                                                                   | Must NOT Touch                                                                                                   |
| --------------------------- | ---------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------- |
| **Phase 1 CORE** _(LOCKED)_ | Shared v0.3.0 Contract & Types                       | `docs/CONTRACT-v0.3.md`, `src/types.ts`, `src/protocol.ts`, `editor/types.ts`, `panel/types.ts`                                                                                        | All runtime, UI, manifest, and test files                                                                        |
| **Phase 2 · Lane 1**        | 0-Token Gate Engine, Standalone CLI & Worker Backend | `bin/cognivein-gate.mjs`, `src/gate/**` (new), `src/graph.ts`, `src/main.ts`, `src/bot-bridge.ts`, `src/graph.test.ts`, `src/main.test.ts`, `agent-loft-plugin.json`                   | Phase 1 CORE files, `editor/**`, `panel/**`, `tests/**`, `README.md`, `docs/USER_GUIDE.md`                       |
| **Phase 2 · Lane 2**        | Visual Editor Canvas, Badges & Branch Gate Inspector | `editor/canvas.ts`, `editor/layout.ts`, `editor/styles.ts`, `editor/sync.ts`, `editor/main.ts`, `editor/layout.test.ts`, `editor/sync.test.ts`                                         | Phase 1 CORE files, `src/**`, `bin/**`, `panel/**`, `tests/**`, `agent-loft-plugin.json`, `docs/**`, `README.md` |
| **Phase 2 · Lane 3**        | Sidebar Panel UI, v0.3.0 E2E Suite & Bilingual Docs  | `panel/state.ts`, `panel/styles.ts`, `panel/mini-graph.ts`, `panel/views.ts`, `panel/main.ts`, `panel/state.test.ts`, `tests/e2e-lifecycle.test.ts`, `README.md`, `docs/USER_GUIDE.md` | Phase 1 CORE files, `src/**`, `bin/**`, `editor/**`, `agent-loft-plugin.json`                                    |

### Integration Notes for Phase 2 Lanes

- **Lane 1** exports gate/strike/brief core logic from `src/gate/` and wires `bin/cognivein-gate.mjs` + the 6 RPCs + 2 commands + 2 settings in `src/main.ts` and `agent-loft-plugin.json`. Keep `src/gate/` free of hardcoded user home paths and external network calls.
- **Lane 2** consumes the mirrored v0.3.0 types and `BranchInspectorTab` (`'activity' | 'gate' | 'brief' | 'decision'`) from `editor/types.ts`, renders compact Oxlint/Gate/Strike/Audit badges on canvas cards, adds the `'gate'` inspector tab, and preserves `workspacePath`/`gateReport`/`strikeState`/`auditBrief` in `editor/sync.ts` 3-way merge. Zero unsafe `innerHTML`.
- **Lane 3** consumes the mirrored v0.3.0 types and 6 new RPC entries in `panel/types.ts`, exposes quick Gate/Strike/Audit controls in the sidebar, updates `README.md` & `docs/USER_GUIDE.md` (preserving all v0.1/v0.2 contracted tokens while documenting v0.3.0), and expands `tests/e2e-lifecycle.test.ts` to cover the full v0.3.0 lifecycle (Gate pass/fail, 3-Strike halt & reset, Audit Brief chatter stripping, `SELF_APPROVAL_BLOCKED`, CLI `check`/`brief`, and `needsReconsent: false`).

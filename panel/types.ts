/**
 * CogniVein (智脉) Sidebar Panel — Self-contained TypeScript types & RPC client.
 * Mirrors docs/CONTRACT.md §3 (Frozen Data Schema) & §4 (Worker <-> Panel RPC Protocol).
 * Zero Node dependencies; runs cleanly in Agent Loft's isolated HTML panel frame and in Node tests.
 */

export type MainNodeKind = 'goal' | 'milestone' | 'merge' | 'note'
export type BranchStatus = 'draft' | 'discussing' | 'locked' | 'merged' | 'abandoned'
export type SandboxStatus = 'active' | 'archived'
export type DispatchMode = 'handoff' | 'question'
export type LaneColor = 'teal' | 'indigo' | 'emerald' | 'violet' | 'amber' | 'rose'
export type BranchWorkKind = 'research' | 'code' | 'test' | 'decision' | 'note'
export type BranchWorkStatus = 'done' | 'in_progress' | 'blocked'
export type BranchArtifactKind = 'file' | 'pr' | 'commit' | 'test' | 'doc' | 'link'

/* -------------------------------------------------------------------------- */
/*  v0.3.0 — 0-Token Gate Engine, 3-Strike Circuit Breaker & Blind Audit      */
/* -------------------------------------------------------------------------- */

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
  /** Quick badge status for Oxlint check in sidebar cards */
  oxlintStatus: GateCheckStatus
  riskLevel: GateRiskLevel
  reviewTrack: GateReviewTrack
  riskReasons: string[]
  /** Runtime repository or worktree path (never hardcoded in source) */
  targetPath: string
  baseRef?: string
  commitSha?: string
  changedFilesCount: number
  durationMs: number
  checkedAt: number
  checks: GateCheckResult[]
  /** Compact capped diagnostic list (default max 30) so Strike-1 repairs avoid raw log floods */
  violations: GateViolation[]
  totalViolations: number
}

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
  /** Clean cold-start AUDIT_INDEX.md with author retry/repair chatter strictly stripped */
  briefMarkdown: string
  mandatoryCommands: string[]
}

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
  role?: 'owner' | 'bot' | 'system'
}

export interface BranchWorkItem {
  id: string
  kind: BranchWorkKind
  status: BranchWorkStatus
  title: string
  detail?: string
  /** Optional concrete evidence: file path, test output, benchmark number, PR/commit ref */
  evidence?: string
  actor: string
  timestamp: number
}

export interface BranchArtifact {
  id: string
  label: string
  kind: BranchArtifactKind
  ref: string
  note?: string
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
  laneColor: LaneColor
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
  workLog?: BranchWorkItem[]
  artifacts?: BranchArtifact[]
  decision?: DecisionLock
  /** Optional bound repo/worktree path for running the 0-Token Gate directly on this branch */
  workspacePath?: string
  gateReport?: GateReport
  strikeState?: BranchStrikeState
  auditBrief?: AuditBriefRecord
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

export type LiveMissionItemStatus = 'in_progress' | 'waiting' | 'needs_you'

export interface LiveMissionMeta {
  readonly: true
  itemNumber: number
  itemUid?: string
  ownerBot: string
  itemStatus: LiveMissionItemStatus
  chatTitle?: string
  waitText?: string
  questionGist?: string
  prUrl?: string
  activeWorkersCount: number
  totalWorkersCount: number
  syncedAt: number
  source: 'agent-loft-live'
}

export interface LiveSyncMeta {
  activeMissionsCount: number
  runningWorkersCount: number
  needsYouCount: number
  lastSyncedAt: number | null
  syncing: boolean
  error?: string
  truncated?: boolean
  worktreesTruncated?: boolean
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
  liveMission?: LiveMissionMeta
  createdAt: number
  updatedAt: number
}

export type CogniVeinDocument = CogniVeinSandbox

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

export interface WorkspaceSummary {
  workspaceId?: string
  displayName: string
  branch: string
}

/** Worker Push Event payload for 'cognivein.updated' (docs/CONTRACT.md §4 & docs/CONTRACT-v0.3.md) */
export interface CogniVeinUpdatedEvent {
  activeSandboxId: string | null
  activeBranches: number
  lockedPendingMerge: number
  archivedCount: number
  updatedAt: number
  /** Optional v0.3.0 gate & circuit-breaker counters (backward-compatible) */
  gateFailedBranches?: number
  haltedBranches?: number
  pendingBlindAudits?: number
  /** Optional v0.4.0 live mission sync counters (backward-compatible) */
  activeMissionsCount?: number
  runningWorkersCount?: number
  needsYouCount?: number
  lastSyncedAt?: number | null
}

/** Complete Worker <-> Panel RPC contract (docs/CONTRACT.md §4) */
export interface CogniVeinRpcMap {
  'cognivein.state.get': {
    input: { refreshIfStale?: boolean }
    output: {
      state: CogniVeinStoreState
      bots: BotInfo[]
      workspace: WorkspaceSummary | null
      verifiedAuditBranches?: Record<string, boolean>
      migrationSkippedDueToQuota?: boolean
      liveMeta?: LiveSyncMeta
    }
  }
  'cognivein.refreshLiveMissions': {
    input: { force?: boolean }
    output: {
      state: CogniVeinStoreState
      bots: BotInfo[]
      workspace: WorkspaceSummary | null
      verifiedAuditBranches?: Record<string, boolean>
      migrationSkippedDueToQuota?: boolean
      liveMeta: LiveSyncMeta
    }
  }
  'cognivein.promoteLiveMission': {
    input: { sandboxId: string; expectedItemUid?: string }
    output: {
      ok?: boolean
      sandbox?: CogniVeinSandbox
      state?: CogniVeinStoreState
      opened?: boolean
      openError?: string
      pathPersistWarning?: string
      error?: string
    }
  }
  'cognivein.bots.list': {
    input: { refresh?: boolean }
    output: {
      bots: BotInfo[]
      source: 'live-cli' | 'fallback'
      error?: string
    }
  }
  'cognivein.bots.chats': {
    input: { botName: string }
    output: {
      chats: BotChatSummary[]
      error?: string
    }
  }
  'cognivein.sandbox.create': {
    input: { title: string; goal: string; mainBot?: string; tags?: string[] }
    output: { sandbox: CogniVeinSandbox; state: CogniVeinStoreState }
  }
  'cognivein.sandbox.select': {
    input: { sandboxId: string }
    output: { state: CogniVeinStoreState }
  }
  'cognivein.sandbox.syncDoc': {
    input: { sandbox: CogniVeinSandbox }
    output: { sandbox: CogniVeinSandbox; state: CogniVeinStoreState }
  }
  'cognivein.main.addNode': {
    input: {
      sandboxId: string
      kind: 'milestone' | 'note'
      title: string
      summary: string
      refs?: string[]
    }
    output: { node: MainNode; sandbox: CogniVeinSandbox }
  }
  'cognivein.branch.previewBrief': {
    input: {
      sandboxId: string
      parentMainNodeId: string
      title: string
      question: string
      assigneeBot: string
    }
    output: { brief: string }
  }
  'cognivein.branch.fork': {
    input: {
      sandboxId: string
      parentMainNodeId: string
      title: string
      question: string
      assigneeBot: string
      laneColor?: LaneColor
      customBrief?: string
      dispatchNow?: boolean
      dispatchMode?: DispatchMode
    }
    output: {
      branch: BranchNode
      sandbox: CogniVeinSandbox
      dispatched: boolean
      dispatchError?: string
    }
  }
  'cognivein.branch.dispatch': {
    input: {
      sandboxId: string
      branchId: string
      mode?: DispatchMode
      customBrief?: string
    }
    output: {
      branch: BranchNode
      sandbox: CogniVeinSandbox
      dispatched: boolean
      dispatchError?: string
    }
  }
  'cognivein.branch.syncReply': {
    input: { sandboxId: string; branchId: string }
    output: {
      branch: BranchNode
      sandbox: CogniVeinSandbox
      newReplyAdded: boolean
      error?: string
    }
  }
  'cognivein.branch.addManualReply': {
    input: {
      sandboxId: string
      branchId: string
      author: string
      content: string
      role?: BranchReply['role']
    }
    output: { branch: BranchNode; sandbox: CogniVeinSandbox }
  }
  'cognivein.branch.addWorkItem': {
    input: {
      sandboxId: string
      branchId: string
      kind: BranchWorkKind
      status: BranchWorkStatus
      title: string
      detail?: string
      evidence?: string
      actor?: string
    }
    output: { branch: BranchNode; sandbox: CogniVeinSandbox; workItem: BranchWorkItem }
  }
  'cognivein.branch.toggleWorkItem': {
    input: {
      sandboxId: string
      branchId: string
      workItemId: string
      status: BranchWorkStatus
    }
    output: { branch: BranchNode; sandbox: CogniVeinSandbox; workItem: BranchWorkItem }
  }
  'cognivein.branch.addArtifact': {
    input: {
      sandboxId: string
      branchId: string
      label: string
      kind: BranchArtifactKind
      ref: string
      note?: string
    }
    output: { branch: BranchNode; sandbox: CogniVeinSandbox; artifact: BranchArtifact }
  }
  'cognivein.branch.sendFollowup': {
    input: {
      sandboxId: string
      branchId: string
      content: string
      sendToBot?: boolean
    }
    output: {
      branch: BranchNode
      sandbox: CogniVeinSandbox
      reply: BranchReply
      sent: boolean
      sendError?: string
    }
  }
  'cognivein.branch.lock': {
    input: {
      sandboxId: string
      branchId: string
      conclusion: string
      constraints?: string[]
      rejectedOptions?: string[]
      lockedBy?: string
    }
    output: { branch: BranchNode; sandbox: CogniVeinSandbox }
  }
  'cognivein.branch.reopen': {
    input: { sandboxId: string; branchId: string }
    output: { branch: BranchNode; sandbox: CogniVeinSandbox }
  }
  'cognivein.branch.merge': {
    input: {
      sandboxId: string
      branchId: string
      deliverToMain?: boolean
      mainBot?: string
      mainChatId?: string
    }
    output: {
      mergeNode: MainNode
      branch: BranchNode
      sandbox: CogniVeinSandbox
      digest: string
      delivered: boolean
      deliveryError?: string
    }
  }
  'cognivein.branch.runGate': {
    input: {
      sandboxId: string
      branchId: string
      targetPath?: string
      baseRef?: string
      requireTools?: string[]
    }
    output: {
      sandbox: CogniVeinSandbox
      branch?: BranchNode
      report: GateReport
      strikeState: BranchStrikeState
    }
  }
  'cognivein.branch.dispatchRepair': {
    input: {
      sandboxId: string
      branchId: string
      mode: RepairDispatchMode
      escalateBotName?: string
      expectedCheckId?: number
      expectedCheckedAt?: number
      expectedCommitSha?: string
      expectedStage?: StrikePhase
      expectedWorkspacePath?: string
      expectedHasGateReport?: boolean
    }
    output: {
      sandbox: CogniVeinSandbox
      branch?: BranchNode
      dispatched: boolean
      mode: RepairDispatchMode
      targetBot: string
      compactPrompt: string
      note: string
    }
  }
  'cognivein.branch.resetStrike': {
    input: {
      sandboxId: string
      branchId: string
      reason?: string
    }
    output: {
      sandbox: CogniVeinSandbox
      branch?: BranchNode
    }
  }
  'cognivein.branch.generateAuditBrief': {
    input: {
      sandboxId: string
      branchId: string
      targetPath?: string
      baseRef?: string
    }
    output: {
      sandbox: CogniVeinSandbox
      branch?: BranchNode
      auditBrief: AuditBriefRecord
    }
  }
  'cognivein.branch.dispatchBlindVerify': {
    input: {
      sandboxId: string
      branchId: string
      verifierBot: string
      expectedCheckId?: number
      expectedCheckedAt?: number
      expectedCommitSha?: string
      expectedBriefGeneratedAt?: number
      expectedWorkspacePath?: string
      expectedHasGateReport?: boolean
    }
    output: {
      sandbox: CogniVeinSandbox
      branch?: BranchNode
      dispatched: boolean
      auditBrief: AuditBriefRecord
      note: string
    }
  }
  'cognivein.branch.recordVerifyVerdict': {
    input: {
      sandboxId: string
      branchId: string
      verifierBot: string
      verdict: VerifyVerdict
      summary: string
      verifierDispatchId?: string
    }
    output: {
      sandbox: CogniVeinSandbox
      branch?: BranchNode
    }
  }
  'cognivein.sandbox.archive': {
    input: {
      sandboxId: string
      archiveSummary?: string
      tags?: string[]
      writeFile?: boolean
    }
    output: {
      sandbox: CogniVeinSandbox
      markdown: string
      filePath?: string
      state: CogniVeinStoreState
    }
  }
  'cognivein.sandbox.forkFromArchive': {
    input: { archiveSandboxId: string; newTitle: string; newGoal?: string }
    output: { sandbox: CogniVeinSandbox; state: CogniVeinStoreState }
  }
  'cognivein.sandbox.exportMarkdown': {
    input: { sandboxId: string }
    output: { filename: string; markdown: string }
  }
  'cognivein.sandbox.openInEditor': {
    input: { sandboxId: string }
    output: {
      opened: boolean
      filePath?: string
      error?: string
      migrationSkippedDueToQuota?: boolean
    }
  }
}

export type CogniVeinRpcName = keyof CogniVeinRpcMap

/* -------------------------------------------------------------------------- */
/*  Sidebar UI & Interaction Types                                            */
/* -------------------------------------------------------------------------- */

export type SidebarTab = 'vein' | 'forks' | 'archive'
export type ForkFilter = 'all' | BranchStatus
export type ThemeScheme = 'light' | 'dark'

export type SelectedGraphItem = { kind: 'main'; id: string } | { kind: 'branch'; id: string } | null

export interface ToastMessage {
  id: number
  tone: 'info' | 'success' | 'warning' | 'error'
  text: string
}

export interface ArchiveSearchQuery {
  keyword: string
  tag: string
  bot: string
}

export interface NewSandboxDraft {
  open: boolean
  title: string
  goal: string
  mainBot: string
  tagsText: string
}

export interface NewMainNodeDraft {
  open: boolean
  kind: 'milestone' | 'note'
  title: string
  summary: string
  refsText: string
}

export interface ForkDraft {
  open: boolean
  parentMainNodeId: string
  title: string
  question: string
  assigneeBot: string
  laneColor: LaneColor
  dispatchNow: boolean
  dispatchMode: DispatchMode
  previewBrief: string
  customBrief: string
  briefLoading: boolean
}

export interface LockDraft {
  branchId: string
  conclusion: string
  constraintsText: string
  rejectedText: string
  lockedBy: string
}

export interface ManualReplyDraft {
  branchId: string
  author: string
  content: string
}

export interface WorkItemDraft {
  branchId: string
  kind: BranchWorkKind
  status: BranchWorkStatus
  title: string
  detail: string
  evidence: string
}

export interface ArtifactDraft {
  branchId: string
  kind: BranchArtifactKind
  label: string
  ref: string
  note: string
}

export interface FollowupDraft {
  branchId: string
  content: string
  sendToBot: boolean
}

export interface MergeDraft {
  branchId: string
  deliverToMain: boolean
  mainBot: string
  mainChatId: string
  chats: BotChatSummary[]
  chatsLoading: boolean
}

export interface ArchiveConfirmDraft {
  open: boolean
  archiveSummary: string
  tagsText: string
  writeFile: boolean
}

export interface DeriveDraft {
  archiveSandboxId: string
  newTitle: string
  newGoal: string
}

export interface GateRunDraft {
  branchId: string
  targetPath: string
  baseRef: string
}

export interface BlindVerifyDraft {
  branchId: string
  verifierBot: string
}

export interface VerifyVerdictDraft {
  sandboxId?: string
  branchId: string
  commitSha?: string
  verifierDispatchId?: string
  verifierBot: string
  verdict: VerifyVerdict
  summary: string
}

export interface SandboxCompressionStats {
  mainNodeCount: number
  branchCount: number
  mergedBranchCount: number
  lockedDecisionCount: number
  distilledRepliesCount: number
  totalSourceItems: number
  noiseReductionPercent: number
}

export interface VaultCompressionStats {
  totalArchives: number
  totalMainNodes: number
  totalBranches: number
  totalMergedBranches: number
  totalLockedDecisions: number
  totalDistilledReplies: number
  mergeRatePercent: number
  noiseReductionPercent: number
  participatingBotsCount: number
}

export interface DisposableHandle {
  dispose(): void
}

export interface SaveAsRequest {
  suggestedName?: string
  mimeType?: string
  data: string | ArrayBuffer | ArrayBufferView
}

/**
 * Minimal structural subset of `window.loft` (LoftFrameApi) used by the sidebar panel.
 * Allows seamless runtime binding to Agent Loft's frame shell and full mocking in Node tests.
 */
export interface PanelHostBridge {
  readonly locale?: string
  on(event: 'theme', handler: (payload: { colorScheme: ThemeScheme }) => unknown): DisposableHandle
  readonly plugin: {
    request(name: string, input?: unknown, options?: { timeoutMs?: number }): Promise<unknown>
    on(event: string, handler: (payload: unknown) => unknown): DisposableHandle
  }
  readonly files?: {
    saveAs(options: SaveAsRequest): Promise<{ status: 'saved' | 'cancelled' }>
  }
  readonly host?: {
    call(method: string, params?: unknown): Promise<unknown>
    has?(method: string): boolean
  }
}

export interface CogniVeinRpcClient {
  request<K extends CogniVeinRpcName>(
    name: K,
    input: CogniVeinRpcMap[K]['input']
  ): Promise<CogniVeinRpcMap[K]['output']>
  onUpdated(handler: (event: CogniVeinUpdatedEvent) => void): DisposableHandle
  onTheme(handler: (scheme: ThemeScheme) => void): DisposableHandle
  saveMarkdownFile(
    filename: string,
    markdown: string
  ): Promise<{ status: 'saved' | 'cancelled' | 'unsupported' }>
}

export function createRpcClient(bridge: PanelHostBridge): CogniVeinRpcClient {
  return {
    async request<K extends CogniVeinRpcName>(
      name: K,
      input: CogniVeinRpcMap[K]['input']
    ): Promise<CogniVeinRpcMap[K]['output']> {
      const result = await bridge.plugin.request(name, input)
      return result as CogniVeinRpcMap[K]['output']
    },
    onUpdated(handler: (event: CogniVeinUpdatedEvent) => void): DisposableHandle {
      return bridge.plugin.on('cognivein.updated', (payload) => {
        if (payload && typeof payload === 'object') {
          handler(payload as CogniVeinUpdatedEvent)
        }
      })
    },
    onTheme(handler: (scheme: ThemeScheme) => void): DisposableHandle {
      return bridge.on('theme', (payload) => {
        if (payload && (payload.colorScheme === 'light' || payload.colorScheme === 'dark')) {
          handler(payload.colorScheme)
        }
      })
    },
    async saveMarkdownFile(
      filename: string,
      markdown: string
    ): Promise<{ status: 'saved' | 'cancelled' | 'unsupported' }> {
      const options: SaveAsRequest = {
        suggestedName: filename,
        mimeType: 'text/markdown;charset=utf-8',
        data: markdown
      }
      if (bridge.files && typeof bridge.files.saveAs === 'function') {
        const res = await bridge.files.saveAs(options)
        return { status: res.status }
      }
      if (bridge.host && (!bridge.host.has || bridge.host.has('files.saveAs'))) {
        const res = (await bridge.host.call('files.saveAs', options)) as {
          status?: 'saved' | 'cancelled'
        }
        return { status: res?.status === 'saved' ? 'saved' : 'cancelled' }
      }
      return { status: 'unsupported' }
    }
  }
}

/* -------------------------------------------------------------------------- */
/*  Shared Visual & Domain Constants                                          */
/* -------------------------------------------------------------------------- */

export const LANE_COLORS: readonly LaneColor[] = [
  'teal',
  'indigo',
  'emerald',
  'violet',
  'amber',
  'rose'
]

export const LANE_COLOR_LABELS: Readonly<Record<LaneColor, string>> = {
  teal: '青脉',
  indigo: '靛蓝',
  emerald: '翠绿',
  violet: '绛紫',
  amber: '琥珀',
  rose: '绯红'
}

export const BRANCH_STATUS_META: Readonly<
  Record<BranchStatus, { label: string; shortLabel: string; symbol: string }>
> = {
  draft: { label: '草稿', shortLabel: '草稿', symbol: '○' },
  discussing: { label: '深聊中', shortLabel: '深聊中', symbol: '●' },
  locked: { label: '已拍板待合入', shortLabel: '待合入', symbol: '🔒' },
  merged: { label: '已合入', shortLabel: '已合入', symbol: '⤢' },
  abandoned: { label: '已放弃', shortLabel: '已放弃', symbol: '✕' }
}

export const LIVE_MISSION_STATUS_META: Readonly<
  Record<LiveMissionItemStatus, { label: string; tone: 'active' | 'warning' | 'muted' }>
> = {
  in_progress: { label: '进行中', tone: 'active' },
  needs_you: { label: '待拍板', tone: 'warning' },
  waiting: { label: '等待中', tone: 'muted' }
}

export const MAIN_NODE_KIND_META: Readonly<
  Record<MainNodeKind, { label: string; symbol: string }>
> = {
  goal: { label: '主线目标', symbol: '◎' },
  milestone: { label: '里程碑', symbol: '◆' },
  merge: { label: '结论合入', symbol: '⤢' },
  note: { label: '主线备注', symbol: '▪' }
}

export const WORK_KIND_META: Readonly<Record<BranchWorkKind, { label: string; symbol: string }>> = {
  research: { label: '调研', symbol: '🔎' },
  code: { label: '代码', symbol: '⌘' },
  test: { label: '测试', symbol: '✓' },
  decision: { label: '决策', symbol: '◈' },
  note: { label: '记录', symbol: '•' }
}

export const WORK_STATUS_META: Readonly<
  Record<BranchWorkStatus, { label: string; symbol: string }>
> = {
  done: { label: '已完成', symbol: '✓' },
  in_progress: { label: '进行中', symbol: '●' },
  blocked: { label: '阻塞', symbol: '!' }
}

export const ARTIFACT_KIND_META: Readonly<
  Record<BranchArtifactKind, { label: string; symbol: string }>
> = {
  file: { label: '文件', symbol: '📄' },
  pr: { label: 'PR', symbol: '⇄' },
  commit: { label: '提交', symbol: '◉' },
  test: { label: '测试', symbol: '🧪' },
  doc: { label: '文档', symbol: '📑' },
  link: { label: '链接', symbol: '↗' }
}

export const GATE_STATUS_META: Readonly<
  Record<GateStatus, { label: string; shortLabel: string; symbol: string }>
> = {
  idle: { label: '未质检', shortLabel: '未检', symbol: '○' },
  pass: { label: '门禁通过', shortLabel: 'PASS', symbol: '✓' },
  fail: { label: '门禁未过', shortLabel: 'FAIL', symbol: '✕' },
  blocked: { label: '门禁受阻', shortLabel: 'BLOCKED', symbol: '⚠' }
}

export const GATE_CHECK_STATUS_META: Readonly<
  Record<GateCheckStatus, { label: string; symbol: string }>
> = {
  pass: { label: '通过', symbol: '✓' },
  fail: { label: '失败', symbol: '✕' },
  skip: { label: '跳过', symbol: '–' }
}

export const STRIKE_PHASE_META: Readonly<
  Record<StrikePhase, { label: string; shortLabel: string; symbol: string }>
> = {
  ok: { label: '正常', shortLabel: 'OK', symbol: '✓' },
  strike_1_repair: { label: 'Strike 1 · 局部自愈', shortLabel: 'S1', symbol: '!' },
  strike_2_escalate: { label: 'Strike 2 · 冷启动升级', shortLabel: 'S2', symbol: '⚠' },
  strike_3_halted: { label: 'Strike 3 · 熔断挂起', shortLabel: 'S3 HALT', symbol: '⛔' }
}

export const VERIFIER_STATUS_META: Readonly<
  Record<VerifierStatus, { label: string; symbol: string }>
> = {
  not_needed: { label: '免盲审', symbol: '·' },
  pending: { label: '待派发盲审', symbol: '◔' },
  dispatched: { label: '盲审进行中', symbol: '◑' },
  passed: { label: '盲审通过', symbol: '✓' },
  changes_requested: { label: '盲审退回修订', symbol: '↺' }
}

export const RISK_LEVEL_META: Readonly<Record<GateRiskLevel, { label: string }>> = {
  low: { label: '低风险' },
  high: { label: '高风险' }
}

export const REVIEW_TRACK_META: Readonly<Record<GateReviewTrack, { label: string }>> = {
  oracle_direct: { label: '确定性直通' },
  cold_start_blind: { label: '冷启动盲审' }
}

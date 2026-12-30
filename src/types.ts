export type MainNodeKind = 'goal' | 'milestone' | 'merge' | 'note'
export type BranchStatus = 'draft' | 'discussing' | 'locked' | 'merged' | 'abandoned'
export type SandboxStatus = 'active' | 'archived'
export type DispatchMode = 'handoff' | 'question'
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
  /** Quick badge status for Oxlint check on canvas cards and sidebar */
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
  identityUnverified?: boolean
  identityConflict?: boolean
  unverifiedExpectedUid?: string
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

export interface LiveBotItemPr {
  number?: number
  url?: string
  state?: string
  checks?: string
  title?: string
  worktreeId?: string
}

export interface LiveBotItemReport {
  subject?: string
  body?: string
}

export interface LiveBotItemLink {
  kind?: string
  ref: string
  latest?: boolean | string
  title?: string
  state?: 'working' | 'completed' | 'failed' | string
  agent?: string
  worktreeId?: string
  hostId?: string
  host?: string
  hostEnvironmentId?: string
  startedAt?: number
  settledAt?: number
  report?: LiveBotItemReport
  pr?: LiveBotItemPr
}

export interface LiveBotItemEvent {
  id?: string
  kind?: string
  type?: string
  author?: string
  actor?: string
  actorKind?: string
  text?: string
  body?: string
  summary?: string
  at?: number
  createdAt?: number
}

export interface LiveBotItem {
  number: number
  uid?: string
  version?: number
  lastEventId?: string
  title: string
  status: 'in_progress' | 'waiting' | 'needs_you' | 'done' | 'canceled' | 'cancelled' | string
  doneMeans?: string
  description?: string
  wait?: { text?: string; at?: number } | null
  question?: { text?: string; gist?: string; decisions?: string[] } | null
  hasWait?: boolean
  hasQuestion?: boolean
  owner?: { name?: string; botId?: string }
  assignee?: { name?: string; botId?: string }
  chat?: { title?: string; id?: string }
  links?: LiveBotItemLink[]
  events?: LiveBotItemEvent[]
  updatedAt?: number
  lastActivityAt?: number
  createdAt?: number
}

export interface LiveWorktreeAgent {
  paneKey?: string
  loftSessionId?: string
  dispatchId?: string
  dispatchRef?: string
  hostId?: string
  parentPaneKey?: string
  state?: string
  agentType?: string
  prompt?: string
  taskTitle?: string
  conversationName?: string
  lastAssistantMessage?: string
  toolName?: string
  toolInput?: string
  updatedAt?: number
}

export interface LiveWorktreeLinkedItemRef {
  number?: number
  uid?: string
  provider?: string
  type?: string
  kind?: string
  url?: string
}

export interface LiveWorktreeInfo {
  worktreeId?: string
  hostId?: string
  repo?: string
  path?: string
  branch?: string
  bot?: string
  displayName?: string
  status?: string
  linkedItems?: Array<number | string>
  linkedItemRefs?: LiveWorktreeLinkedItemRef[]
  agents: LiveWorktreeAgent[]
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
  /** Present only on read-only in-memory live mission mirrors synced from Agent Loft CLI */
  liveMission?: LiveMissionMeta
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

export interface BotItemSummary {
  id: string
  title: string
  status: string
  summary?: string
  chatId?: string
  links?: string[]
  updatedAt?: number
}

export interface CogniVeinStoreState {
  activeSandboxId: string | null
  sandboxes: CogniVeinSandbox[]
  updatedAt: number
}

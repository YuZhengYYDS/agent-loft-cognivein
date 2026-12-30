/**
 * Frozen data schema & shared pure helpers for CogniVein (智脉) custom editor.
 * Strictly conforms to docs/CONTRACT.md §3, §4, §5, and §7.
 */

export type MainNodeKind = 'goal' | 'milestone' | 'merge' | 'note'
export type BranchStatus = 'draft' | 'discussing' | 'locked' | 'merged' | 'abandoned'
export type SandboxStatus = 'active' | 'archived'
export type DispatchMode = 'handoff' | 'question'
export type LaneColor = 'teal' | 'indigo' | 'emerald' | 'violet' | 'amber' | 'rose'
export type BranchWorkKind = 'research' | 'code' | 'test' | 'decision' | 'note'
export type BranchWorkStatus = 'done' | 'in_progress' | 'blocked'
export type BranchArtifactKind = 'file' | 'pr' | 'commit' | 'test' | 'doc' | 'link'
export type BranchInspectorTab = 'activity' | 'gate' | 'brief' | 'decision'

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
  /** Quick badge status for Oxlint check on canvas cards */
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

export const LANE_COLORS: readonly LaneColor[] = [
  'teal',
  'indigo',
  'emerald',
  'violet',
  'amber',
  'rose'
] as const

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

export interface BranchDispatchMeta {
  mode: DispatchMode
  messageId?: string
  chatId?: string
  chatTitle?: string
  dispatchedAt: number
  lastSyncedAt?: number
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
  /** Color token key for visual lane rendering */
  laneColor: LaneColor
  status: BranchStatus
  /** Auto-compiled structured context briefing sent to the assigned Bot */
  contextBrief: string
  /** Dispatch metadata when sent to a real Agent Loft Bot */
  dispatch?: BranchDispatchMeta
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

export function isLiveMissionDocument(doc: CogniVeinDocument | null | undefined): boolean {
  return Boolean(doc?.liveMission?.readonly === true)
}

export const LIVE_MISSION_STATUS_LABELS: Record<LiveMissionItemStatus, string> = {
  in_progress: '进行中',
  needs_you: '待拍板',
  waiting: '等待中'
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

export type ThemeMode = 'light' | 'dark'

export type SelectionTarget = { kind: 'main'; id: string } | { kind: 'branch'; id: string } | null

export type DrawerMode = 'closed' | 'inspector' | 'new-main' | 'fork' | 'archive' | 'overview'

export type RpcConnectionMode = 'connecting' | 'connected' | 'offline-demo'

export interface ViewportTransform {
  x: number
  y: number
  scale: number
}

export interface LanePalette {
  key: LaneColor
  label: string
  stroke: string
  strokeMuted: string
  tint: string
  tintHover: string
  badgeBg: string
  badgeText: string
  dot: string
}

const LIGHT_PALETTE: Record<LaneColor, LanePalette> = {
  teal: {
    key: 'teal',
    label: '青脉',
    stroke: '#0D9488',
    strokeMuted: 'rgba(13, 148, 136, 0.34)',
    tint: 'rgba(13, 148, 136, 0.055)',
    tintHover: 'rgba(13, 148, 136, 0.11)',
    badgeBg: 'rgba(13, 148, 136, 0.13)',
    badgeText: '#0F766E',
    dot: '#14B8A6'
  },
  indigo: {
    key: 'indigo',
    label: '靛脉',
    stroke: '#4F46E5',
    strokeMuted: 'rgba(79, 70, 229, 0.34)',
    tint: 'rgba(79, 70, 229, 0.055)',
    tintHover: 'rgba(79, 70, 229, 0.11)',
    badgeBg: 'rgba(79, 70, 229, 0.12)',
    badgeText: '#4338CA',
    dot: '#6366F1'
  },
  emerald: {
    key: 'emerald',
    label: '翠脉',
    stroke: '#059669',
    strokeMuted: 'rgba(5, 150, 105, 0.34)',
    tint: 'rgba(5, 150, 105, 0.055)',
    tintHover: 'rgba(5, 150, 105, 0.11)',
    badgeBg: 'rgba(5, 150, 105, 0.13)',
    badgeText: '#047857',
    dot: '#10B981'
  },
  violet: {
    key: 'violet',
    label: '紫脉',
    stroke: '#7C3AED',
    strokeMuted: 'rgba(124, 58, 237, 0.34)',
    tint: 'rgba(124, 58, 237, 0.055)',
    tintHover: 'rgba(124, 58, 237, 0.11)',
    badgeBg: 'rgba(124, 58, 237, 0.12)',
    badgeText: '#6D28D9',
    dot: '#8B5CF6'
  },
  amber: {
    key: 'amber',
    label: '琥珀',
    stroke: '#D97706',
    strokeMuted: 'rgba(217, 119, 6, 0.36)',
    tint: 'rgba(217, 119, 6, 0.06)',
    tintHover: 'rgba(217, 119, 6, 0.12)',
    badgeBg: 'rgba(217, 119, 6, 0.14)',
    badgeText: '#B45309',
    dot: '#F59E0B'
  },
  rose: {
    key: 'rose',
    label: '绯脉',
    stroke: '#E11D48',
    strokeMuted: 'rgba(225, 29, 72, 0.34)',
    tint: 'rgba(225, 29, 72, 0.055)',
    tintHover: 'rgba(225, 29, 72, 0.11)',
    badgeBg: 'rgba(225, 29, 72, 0.12)',
    badgeText: '#BE123C',
    dot: '#F43F5E'
  }
}

const DARK_PALETTE: Record<LaneColor, LanePalette> = {
  teal: {
    key: 'teal',
    label: '青脉',
    stroke: '#2DD4BF',
    strokeMuted: 'rgba(45, 212, 191, 0.34)',
    tint: 'rgba(45, 212, 191, 0.065)',
    tintHover: 'rgba(45, 212, 191, 0.13)',
    badgeBg: 'rgba(45, 212, 191, 0.16)',
    badgeText: '#5EEAD4',
    dot: '#2DD4BF'
  },
  indigo: {
    key: 'indigo',
    label: '靛脉',
    stroke: '#818CF8',
    strokeMuted: 'rgba(129, 140, 248, 0.34)',
    tint: 'rgba(129, 140, 248, 0.068)',
    tintHover: 'rgba(129, 140, 248, 0.13)',
    badgeBg: 'rgba(129, 140, 248, 0.17)',
    badgeText: '#A5B4FC',
    dot: '#818CF8'
  },
  emerald: {
    key: 'emerald',
    label: '翠脉',
    stroke: '#34D399',
    strokeMuted: 'rgba(52, 211, 153, 0.34)',
    tint: 'rgba(52, 211, 153, 0.065)',
    tintHover: 'rgba(52, 211, 153, 0.13)',
    badgeBg: 'rgba(52, 211, 153, 0.16)',
    badgeText: '#6EE7B7',
    dot: '#34D399'
  },
  violet: {
    key: 'violet',
    label: '紫脉',
    stroke: '#A78BFA',
    strokeMuted: 'rgba(167, 139, 250, 0.34)',
    tint: 'rgba(167, 139, 250, 0.068)',
    tintHover: 'rgba(167, 139, 250, 0.13)',
    badgeBg: 'rgba(167, 139, 250, 0.17)',
    badgeText: '#C4B5FD',
    dot: '#A78BFA'
  },
  amber: {
    key: 'amber',
    label: '琥珀',
    stroke: '#FBBF24',
    strokeMuted: 'rgba(251, 191, 36, 0.36)',
    tint: 'rgba(251, 191, 36, 0.065)',
    tintHover: 'rgba(251, 191, 36, 0.13)',
    badgeBg: 'rgba(251, 191, 36, 0.16)',
    badgeText: '#FCD34D',
    dot: '#FBBF24'
  },
  rose: {
    key: 'rose',
    label: '绯脉',
    stroke: '#FB7185',
    strokeMuted: 'rgba(251, 113, 133, 0.34)',
    tint: 'rgba(251, 113, 133, 0.065)',
    tintHover: 'rgba(251, 113, 133, 0.13)',
    badgeBg: 'rgba(251, 113, 133, 0.16)',
    badgeText: '#FDA4AF',
    dot: '#FB7185'
  }
}

export function getLanePalette(color: LaneColor, theme: ThemeMode): LanePalette {
  const table = theme === 'dark' ? DARK_PALETTE : LIGHT_PALETTE
  return table[color] ?? table.teal
}

export const FALLBACK_BOTS: readonly BotInfo[] = [
  { name: 'Sol6.2', agent: 'codex', purpose: '核心架构与后端协议深潜', chatsCount: 3 },
  { name: 'Helium', agent: 'gemini', purpose: '可视化画布与交互体验设计', chatsCount: 2 },
  { name: 'Carbon', agent: 'claude', purpose: '产品体验、归档与文档梳理', chatsCount: 4 },
  { name: 'Hydrogen', agent: 'gemini', purpose: '测试验证、边界审查与 QA', chatsCount: 1 },
  { name: 'neon4', agent: 'gemini', purpose: '主线总指挥与跨分支集成', chatsCount: 5 }
]

export const MAIN_NODE_KIND_LABELS: Record<MainNodeKind, string> = {
  goal: '主线目标',
  milestone: '里程碑',
  merge: '合入节点',
  note: '主线备忘'
}

export const BRANCH_STATUS_LABELS: Record<BranchStatus, string> = {
  draft: '草稿待派发',
  discussing: '深聊中',
  locked: '已拍板锁死',
  merged: '已合回主线',
  abandoned: '已搁置'
}

export const WORK_KIND_META: Record<BranchWorkKind, { label: string; icon: string }> = {
  research: { label: '调研', icon: '🔎' },
  code: { label: '代码', icon: '⌘' },
  test: { label: '测试', icon: '✓' },
  decision: { label: '决策', icon: '◈' },
  note: { label: '记录', icon: '•' }
}

export const WORK_STATUS_META: Record<BranchWorkStatus, { label: string; symbol: string }> = {
  done: { label: '已完成', symbol: '✓' },
  in_progress: { label: '进行中', symbol: '●' },
  blocked: { label: '阻塞', symbol: '!' }
}

export const ARTIFACT_KIND_META: Record<BranchArtifactKind, { label: string; icon: string }> = {
  file: { label: '文件', icon: '📄' },
  pr: { label: 'PR', icon: '⇄' },
  commit: { label: '提交', icon: '◉' },
  test: { label: '测试', icon: '🧪' },
  doc: { label: '文档', icon: '📑' },
  link: { label: '链接', icon: '↗' }
}

export const GATE_STATUS_META: Record<
  GateStatus,
  { label: string; shortLabel: string; symbol: string }
> = {
  idle: { label: '未质检', shortLabel: '未检', symbol: '○' },
  pass: { label: '门禁通过', shortLabel: 'PASS', symbol: '✓' },
  fail: { label: '门禁未过', shortLabel: 'FAIL', symbol: '✕' },
  blocked: { label: '门禁受阻', shortLabel: 'BLOCKED', symbol: '⚠' }
}

export const GATE_CHECK_STATUS_META: Record<GateCheckStatus, { label: string; symbol: string }> = {
  pass: { label: '通过', symbol: '✓' },
  fail: { label: '失败', symbol: '✕' },
  skip: { label: '跳过', symbol: '–' }
}

export const STRIKE_PHASE_META: Record<
  StrikePhase,
  { label: string; shortLabel: string; symbol: string }
> = {
  ok: { label: '正常', shortLabel: 'OK', symbol: '✓' },
  strike_1_repair: { label: 'Strike 1 · 局部自愈', shortLabel: 'S1', symbol: '!' },
  strike_2_escalate: { label: 'Strike 2 · 冷启动升级', shortLabel: 'S2', symbol: '⚠' },
  strike_3_halted: { label: 'Strike 3 · 熔断挂起', shortLabel: 'S3 HALT', symbol: '⛔' }
}

export const VERIFIER_STATUS_META: Record<VerifierStatus, { label: string; symbol: string }> = {
  not_needed: { label: '免盲审', symbol: '·' },
  pending: { label: '待派发盲审', symbol: '◔' },
  dispatched: { label: '盲审进行中', symbol: '◑' },
  passed: { label: '盲审通过', symbol: '✓' },
  changes_requested: { label: '盲审退回修订', symbol: '↺' }
}

export const RISK_LEVEL_META: Record<GateRiskLevel, { label: string }> = {
  low: { label: '低风险' },
  high: { label: '高风险' }
}

export const REVIEW_TRACK_META: Record<GateReviewTrack, { label: string }> = {
  oracle_direct: { label: '确定性直通' },
  cold_start_blind: { label: '冷启动盲审' }
}

export function inferReplyRole(
  reply: BranchReply,
  assigneeBot: string
): 'owner' | 'bot' | 'system' {
  if (reply.role === 'owner' || reply.role === 'bot' || reply.role === 'system') {
    return reply.role
  }
  if (reply.source === 'bot-cli') {
    if (
      reply.author === '我' ||
      reply.author === '架构师' ||
      reply.author === '用户' ||
      reply.author === 'owner'
    ) {
      return 'owner'
    }
    return 'bot'
  }
  if (reply.author === assigneeBot) return 'bot'
  if (reply.author === '智脉' || reply.author === 'system') return 'system'
  return 'owner'
}

export function formatBranchActivityFooter(branch: BranchNode): string {
  const work = branch.workLog ?? []
  const artifacts = branch.artifacts ?? []
  const parts: string[] = []
  if (work.length > 0) {
    const doneCount = work.filter((w) => w.status === 'done').length
    parts.push(`✓ ${doneCount}/${work.length} 任务`)
  }
  if (artifacts.length > 0) {
    parts.push(`${artifacts.length} 产出`)
  }
  if (branch.replies.length > 0 || parts.length === 0) {
    parts.push(parts.length > 0 ? `${branch.replies.length} 轮` : `${branch.replies.length} 轮对话`)
  }
  return parts.join(' · ')
}

export function createId(prefix: string): string {
  const rand = Math.random().toString(36).slice(2, 8)
  const ts = Date.now().toString(36).slice(-4)
  return `${prefix}_${ts}${rand}`
}

/**
 * Deterministic 8-hex FNV-1a 32-bit seal hash computed over branchId + conclusion + constraints.
 */
export function computeSealHash(
  branchId: string,
  conclusion: string,
  constraints: readonly string[]
): string {
  const payload = `${branchId}\n${conclusion.trim()}\n${constraints.map((c) => c.trim()).join('\n')}`
  let hash = 0x811c9dc5
  for (let i = 0; i < payload.length; i += 1) {
    hash ^= payload.charCodeAt(i)
    hash = Math.imul(hash, 0x01000193)
  }
  return (hash >>> 0).toString(16).padStart(8, '0')
}

export const DEFAULT_MAX_BRIEF_CHARS = 16_000

/**
 * Truncates `str` to at most `maxChars` UTF-16 code units without ever splitting a UTF-16
 * surrogate pair (so `result.isWellFormed()` is always `true`).
 */
export function truncateCodePoints(str: string, maxChars: number): string {
  const limit = Math.max(0, Math.floor(maxChars))
  if (limit === 0) return ''
  if (str.length <= limit) return str
  if (limit === 1) return '…'
  let cut = limit - 1
  if (cut > 0) {
    const lastCode = str.charCodeAt(cut - 1)
    if (lastCode >= 0xd800 && lastCode <= 0xdbff) {
      cut -= 1
    }
  }
  const prefix = str.slice(0, cut).trimEnd()
  return `${prefix}…`
}

/**
 * Compiles the structured Context Briefing (前情提要) strictly matching CONTRACT.md §5
 * with the same priority-first 16,000-character budget as Worker (`src/graph.ts`).
 */
export function compileContextBrief(
  doc: CogniVeinDocument,
  parentMainNodeId: string,
  branchTitle: string,
  branchQuestion: string,
  maxChars = DEFAULT_MAX_BRIEF_CHARS
): string {
  const oneLine = (s: string) => s.replace(/\s+/g, ' ').trim()
  const parentIdx = doc.mainNodes.findIndex((n) => n.id === parentMainNodeId)
  const ancestors =
    parentIdx >= 0 ? doc.mainNodes.slice(0, parentIdx + 1) : doc.mainNodes.slice(0, 3)

  const timelineLines =
    ancestors.length > 0
      ? ancestors.map(
          (node, idx) =>
            `${idx + 1}. **[${MAIN_NODE_KIND_LABELS[node.kind]}] ${oneLine(node.title)}**：${oneLine(node.summary) || '（无补充说明）'}`
        )
      : ['1. （主线尚无历史节点）']

  const lockedBranches = doc.branches.filter(
    (b) => (b.status === 'locked' || b.status === 'merged') && Boolean(b.decision)
  )
  const formatLocked = (b: BranchNode, maxConclusionChars?: number): string => {
    const d = b.decision!
    const prefix = `- **${oneLine(b.title)}**（${b.assigneeBot} · #${d.sealHash}）：`
    const constraintsSuffix =
      d.constraints.length > 0 ? `；约束：${d.constraints.map(oneLine).join('、')}` : ''
    const rawConclusion = oneLine(d.conclusion)
    const conclusion =
      maxConclusionChars !== undefined && rawConclusion.length > maxConclusionChars
        ? truncateCodePoints(rawConclusion, Math.max(16, maxConclusionChars))
        : rawConclusion
    return `${prefix}${conclusion}${constraintsSuffix}`
  }

  const lockedLines =
    lockedBranches.length > 0
      ? lockedBranches.map((b) => formatLocked(b))
      : ['- 暂无已拍板的前置结论。']

  const fullGoal = doc.goal || '保持主线架构清晰可控，分叉解决关键细节后再合回主线。'
  const safeTitle = branchTitle.trim() || '未命名分叉议题'
  const safeQuestion =
    branchQuestion.trim() || '请针对本分叉主题给出清晰方案建议、关键约束与取舍分析。'

  const fullDocTitle = oneLine(doc.title || '未命名沙盘')
  const assemble = (
    docTitleText: string,
    goalText: string,
    tlLines: string[],
    decLines: string[]
  ): string =>
    [
      `# 【智脉分叉任务】${safeTitle}`,
      '',
      '## 主线目标（Main Goal）',
      `- **脉络主题**：${docTitleText}`,
      `- **核心目标**：${goalText}`,
      '',
      '## 前情提要（Mainline Timeline up to Fork Point）',
      ...tlLines,
      '',
      '## 已拍板锁定的前置结论（Locked Decisions）',
      ...decLines,
      '',
      '## 本分叉需深聊的具体问题（Branch Question）',
      safeQuestion,
      '',
      '## 协作约定',
      '请将本次独立深聊严格聚焦于本分叉议题，避免发散污染主线上下文；讨论收敛后，请给出：**拍板结论**、**关键约束清单**与**已排除方案及理由**，便于在智脉中拍板锁死并一键合回主线。'
    ].join('\n')

  const full = assemble(fullDocTitle, fullGoal, timelineLines, lockedLines)
  const cap =
    Number.isFinite(maxChars) && maxChars > 0 ? Math.floor(maxChars) : DEFAULT_MAX_BRIEF_CHARS
  if (full.length <= cap) return full
  if (cap < 256) return truncateCodePoints(full, cap)

  // Priority 1: Always preserve Branch Question + Collaboration Rules + Locked Constraints FIRST!
  let minTitle = truncateCodePoints(fullDocTitle, Math.min(fullDocTitle.length, 40))
  let minGoal = truncateCodePoints(fullGoal, Math.min(fullGoal.length, 40))
  let minimalDecisions =
    lockedBranches.length > 0
      ? lockedBranches.map((b) => formatLocked(b, 80))
      : ['- 暂无已拍板的前置结论。']
  let mandatoryFrame = assemble(minTitle, minGoal, [], minimalDecisions)
  if (mandatoryFrame.length > cap) {
    minTitle = truncateCodePoints(fullDocTitle, Math.min(fullDocTitle.length, 24))
    minGoal = truncateCodePoints(fullGoal, Math.min(fullGoal.length, 24))
    minimalDecisions =
      lockedBranches.length > 0
        ? lockedBranches.map((b) => formatLocked(b, 24))
        : ['- 暂无已拍板的前置结论。']
    mandatoryFrame = assemble(minTitle, minGoal, [], minimalDecisions)
  }
  if (mandatoryFrame.length > cap) {
    throw Object.assign(
      new Error(
        `分叉问题、锁定约束与协作约定超过前情提要上限（${cap} 字符），无法安全截断，请精简分叉问题或前置约束后重试`
      ),
      { code: 'too_large' }
    )
  }

  // Priority 2: Reserve the fork-point node BEFORE expanding docTitle, goal, or conclusions.
  // Account for the 1 extra `\n` separator introduced when `...tlLines` transitions from [] to [line].
  const forkRaw = timelineLines[timelineLines.length - 1] ?? ''
  const roomAfterMandatory = Math.max(0, cap - mandatoryFrame.length)
  const forkBudget = Math.max(0, roomAfterMandatory - 1)
  const reservedForkLen = forkRaw ? Math.min(forkRaw.length, Math.min(800, forkBudget)) : 0
  const reservedForkLines =
    reservedForkLen > 0 ? [truncateCodePoints(forkRaw, reservedForkLen)] : []

  const totalContentBudget = Math.max(0, cap - assemble('', '', [], []).length)

  // Expand doc title & Main Goal ONLY from remaining room after mandatory fields + reserved fork-point
  let titleStr = minTitle
  let goalStr = minGoal
  const roomAfterForkForHeader = Math.max(
    0,
    cap - assemble(titleStr, goalStr, reservedForkLines, minimalDecisions).length
  )
  const maxTitleShare = Math.min(fullDocTitle.length, 120)
  if (maxTitleShare > titleStr.length && roomAfterForkForHeader > 0) {
    const candTitle = truncateCodePoints(
      fullDocTitle,
      Math.min(maxTitleShare, titleStr.length + roomAfterForkForHeader)
    )
    if (assemble(candTitle, goalStr, reservedForkLines, minimalDecisions).length <= cap) {
      titleStr = candTitle
    }
  }
  const roomAfterTitle = Math.max(
    0,
    cap - assemble(titleStr, goalStr, reservedForkLines, minimalDecisions).length
  )
  const maxGoalShare = Math.min(
    fullGoal.length,
    2_400,
    Math.max(goalStr.length, Math.floor(totalContentBudget * 0.25))
  )
  if (maxGoalShare > goalStr.length && roomAfterTitle > 0) {
    const candGoal = truncateCodePoints(
      fullGoal,
      Math.min(maxGoalShare, goalStr.length + roomAfterTitle)
    )
    if (assemble(titleStr, candGoal, reservedForkLines, minimalDecisions).length <= cap) {
      goalStr = candGoal
    }
  }

  // Account for the 1 extra `\n` separator introduced when `...decLines` transitions from [] to non-empty.
  const remainingAfterGoalAndFork = Math.max(
    0,
    cap - assemble(titleStr, goalStr, reservedForkLines, []).length - 1
  )
  const reservedForkStrLen = reservedForkLines.join('\n').length
  const extraTimelineRaw = Math.max(0, timelineLines.join('\n').length - reservedForkStrLen)
  const extraTimelineReserve = Math.min(
    extraTimelineRaw,
    Math.floor(Math.max(0, remainingAfterGoalAndFork - minimalDecisions.join('\n').length) * 0.5)
  )
  const decisionBudget = Math.max(
    minimalDecisions.join('\n').length,
    remainingAfterGoalAndFork - extraTimelineReserve
  )
  let compactDecisions = lockedLines
  if (compactDecisions.join('\n').length > decisionBudget && lockedBranches.length > 0) {
    const fixedParts = lockedBranches.reduce((sum, b) => {
      const d = b.decision!
      const pLen = `- **${oneLine(b.title)}**（${b.assigneeBot} · #${d.sealHash}）：`.length
      const cLen =
        d.constraints.length > 0 ? `；约束：${d.constraints.map(oneLine).join('、')}`.length : 0
      return sum + pLen + cLen + 1
    }, 0)
    const perConclusionMax = Math.max(
      16,
      Math.floor((decisionBudget - fixedParts) / Math.max(1, lockedBranches.length))
    )
    compactDecisions = lockedBranches.map((b) => formatLocked(b, perConclusionMax))
    if (compactDecisions.join('\n').length > decisionBudget) {
      compactDecisions = minimalDecisions
    }
  }

  // Account for the 1 extra `\n` separator introduced when `...tlLines` transitions from [] to non-empty.
  const remainingForTimeline = Math.max(
    0,
    cap - assemble(titleStr, goalStr, [], compactDecisions).length - 1
  )
  const buildRecentTimeline = (budget: number): string[] => {
    if (timelineLines.length === 0 || budget <= 0) return []
    const perNodeMax = Math.max(120, Math.min(600, Math.floor(budget * 0.45)))
    const forkLine = truncateCodePoints(
      timelineLines[timelineLines.length - 1],
      Math.min(budget, Math.max(reservedForkStrLen, perNodeMax, 240))
    )
    const keptReversed: string[] = [forkLine]
    let used = forkLine.length
    let omittedCount = 0
    for (let i = timelineLines.length - 2; i >= 0; i -= 1) {
      const entry = truncateCodePoints(timelineLines[i], perNodeMax)
      const markerReserve = i > 0 ? `…（较早 ${i} 条主线节点已省略）\n`.length : 0
      if (used + 1 + entry.length + markerReserve > budget) {
        omittedCount = i + 1
        break
      }
      keptReversed.push(entry)
      used += 1 + entry.length
    }
    keptReversed.reverse()
    if (omittedCount > 0) {
      const notice = `…（较早 ${omittedCount} 条主线节点已省略）`
      if (used + 1 + notice.length <= budget) {
        keptReversed.unshift(notice)
      }
    }
    return keptReversed
  }

  let compactTimeline = buildRecentTimeline(remainingForTimeline)
  let compact = assemble(titleStr, goalStr, compactTimeline, compactDecisions)

  if (goalStr.length < fullGoal.length && compact.length < cap) {
    const expandedGoal = truncateCodePoints(
      fullGoal,
      Math.min(fullGoal.length, goalStr.length + (cap - compact.length))
    )
    const candidate = assemble(titleStr, expandedGoal, compactTimeline, compactDecisions)
    if (candidate.length <= cap) {
      goalStr = expandedGoal
      compact = candidate
    }
  }

  if (compact.length > cap && titleStr.length > minTitle.length) {
    const excess = compact.length - cap
    titleStr = truncateCodePoints(titleStr, Math.max(minTitle.length, titleStr.length - excess))
    compact = assemble(titleStr, goalStr, compactTimeline, compactDecisions)
  }
  if (compact.length > cap && goalStr.length > minGoal.length) {
    const excess = compact.length - cap
    goalStr = truncateCodePoints(goalStr, Math.max(minGoal.length, goalStr.length - excess))
    compact = assemble(titleStr, goalStr, compactTimeline, compactDecisions)
  }
  if (compact.length > cap && compactDecisions !== minimalDecisions) {
    compactDecisions = minimalDecisions
    compact = assemble(titleStr, goalStr, compactTimeline, compactDecisions)
  }
  if (compact.length > cap) {
    const tlBudget = Math.max(0, cap - assemble(titleStr, goalStr, [], compactDecisions).length - 1)
    compactTimeline = buildRecentTimeline(tlBudget)
    compact = assemble(titleStr, goalStr, compactTimeline, compactDecisions)
  }
  if (compact.length > cap) {
    compactTimeline = []
    compact = assemble(titleStr, goalStr, compactTimeline, compactDecisions)
  }
  if (compact.length > cap) {
    throw Object.assign(
      new Error(
        `分叉问题、锁定约束与协作约定超过前情提要上限（${cap} 字符），无法安全截断，请精简分叉问题或前置约束后重试`
      ),
      { code: 'too_large' }
    )
  }
  return compact
}

/**
 * Compiles the denoised Merge Digest strictly matching CONTRACT.md §5.
 */
export function compileMergeDigest(branch: BranchNode): string {
  const decision = branch.decision
  const seal = decision?.sealHash ?? 'unsealed'
  const conclusion = decision?.conclusion?.trim() || '（待补充拍板结论）'
  const constraints =
    decision && decision.constraints.length > 0
      ? decision.constraints.map((item) => `- ${item}`)
      : ['- 无额外硬性约束']
  const rejected =
    decision && decision.rejectedOptions.length > 0
      ? decision.rejectedOptions.map((item) => `- ${item}`)
      : ['- 无明确排除方案']

  return [
    `## ⤢ 智脉结论合入：${branch.title}`,
    `- 负责 Bot：${branch.assigneeBot} · 锁死印章：#${seal}`,
    `- 原始议题：${branch.question}`,
    '',
    '### 拍板结论',
    conclusion,
    '',
    '### 关键约束',
    ...constraints,
    '',
    '### 已排除方案',
    ...rejected,
    '',
    '> （本结论已由智脉压缩沉淀，原始多轮讨论保留在分支归档中，无需拉回主线上下文。）'
  ].join('\n')
}

/**
 * Compiles a structured Markdown Decision Report for Archive Vault / SaveAs export.
 */
export function compileArchiveMarkdown(doc: CogniVeinDocument, archiveSummary?: string): string {
  const mergedCount = doc.branches.filter((b) => b.status === 'merged').length
  const lockedCount = doc.branches.filter((b) => Boolean(b.decision)).length
  const repliesCount = doc.branches.reduce((acc, b) => acc + b.replies.length, 0)
  const summaryText = archiveSummary?.trim() || doc.archive?.archiveSummary || doc.goal

  const mainLines = doc.mainNodes.map(
    (node, i) =>
      `### ${i + 1}. [${MAIN_NODE_KIND_LABELS[node.kind]}] ${node.title}\n\n${node.summary}${
        node.refs && node.refs.length > 0 ? `\n\n- 关联引用：${node.refs.join(' · ')}` : ''
      }`
  )

  const branchLines = doc.branches.map((branch) => {
    const header = `### ⑂ ${branch.title}（${branch.assigneeBot} · ${BRANCH_STATUS_LABELS[branch.status]}）`
    const meta = `- 议题：${branch.question}\n- 回复沉淀：${branch.replies.length} 条`
    const workSection =
      (branch.workLog && branch.workLog.length > 0) ||
      (branch.artifacts && branch.artifacts.length > 0)
        ? [
            '#### 执行工作清单 & 产出物',
            ...(branch.workLog ?? []).map(
              (w) =>
                `- [${WORK_STATUS_META[w.status].symbol}] **${WORK_KIND_META[w.kind].label}** ${w.title}${
                  w.evidence ? ` (\`${w.evidence}\`)` : ''
                }${w.detail ? ` — ${w.detail}` : ''}`
            ),
            ...(branch.artifacts ?? []).map(
              (a) =>
                `- 产出 · [${ARTIFACT_KIND_META[a.kind].label}] **${a.label}**：\`${a.ref}\`${
                  a.note ? `（${a.note}）` : ''
                }`
            )
          ].join('\n')
        : ''
    const decisionBlock = branch.decision
      ? [
          `- 锁死印章：\`#${branch.decision.sealHash}\`（由 ${branch.decision.lockedBy} 拍板）`,
          `- 拍板结论：${branch.decision.conclusion}`,
          branch.decision.constraints.length > 0
            ? `- 关键约束：\n${branch.decision.constraints.map((c) => `  - ${c}`).join('\n')}`
            : '',
          branch.decision.rejectedOptions.length > 0
            ? `- 已排除方案：\n${branch.decision.rejectedOptions.map((r) => `  - ${r}`).join('\n')}`
            : ''
        ]
          .filter(Boolean)
          .join('\n')
      : '- 尚未拍板锁死。'
    return [header, meta, workSection, decisionBlock].filter(Boolean).join('\n\n')
  })

  return [
    `# 智脉决策归档报告：${doc.title}`,
    '',
    `- 沙盘 ID：\`${doc.id}\``,
    `- 状态：${doc.status === 'archived' ? '已归档' : '进行中'}`,
    `- 标签：${doc.tags.length > 0 ? doc.tags.join('、') : '无'}`,
    `- 统计：主线节点 ${doc.mainNodes.length} 个 · 横向分支 ${doc.branches.length} 条 · 已合入 ${mergedCount} 条 · 已锁死决策 ${lockedCount} 项 · 沉淀回复 ${repliesCount} 条`,
    '',
    '## 主线目标与归档总结',
    summaryText,
    '',
    '## 主线演进脉络',
    ...(mainLines.length > 0 ? mainLines : ['（暂无主线节点）']),
    '',
    '## 横向分叉与决策印章',
    ...(branchLines.length > 0 ? branchLines : ['（暂无横向分支）']),
    ''
  ].join('\n')
}

export function isLaneColor(value: unknown): value is LaneColor {
  return typeof value === 'string' && (LANE_COLORS as readonly string[]).includes(value)
}

export function isMainNodeKind(value: unknown): value is MainNodeKind {
  return value === 'goal' || value === 'milestone' || value === 'merge' || value === 'note'
}

export function isBranchStatus(value: unknown): value is BranchStatus {
  return (
    value === 'draft' ||
    value === 'discussing' ||
    value === 'locked' ||
    value === 'merged' ||
    value === 'abandoned'
  )
}

export function isWorkKind(value: unknown): value is BranchWorkKind {
  return (
    value === 'research' ||
    value === 'code' ||
    value === 'test' ||
    value === 'decision' ||
    value === 'note'
  )
}

export function isWorkStatus(value: unknown): value is BranchWorkStatus {
  return value === 'done' || value === 'in_progress' || value === 'blocked'
}

export function isArtifactKind(value: unknown): value is BranchArtifactKind {
  return (
    value === 'file' ||
    value === 'pr' ||
    value === 'commit' ||
    value === 'test' ||
    value === 'doc' ||
    value === 'link'
  )
}

export function isGateStatus(value: unknown): value is GateStatus {
  return value === 'idle' || value === 'pass' || value === 'fail' || value === 'blocked'
}

export function isGateCheckId(value: unknown): value is GateCheckId {
  return (
    value === 'oxlint' ||
    value === 'oxfmt' ||
    value === 'typecheck' ||
    value === 'anti_gaming' ||
    value === 'comment_noise' ||
    value === 'path_hygiene' ||
    value === 'arch_boundaries'
  )
}

export function isGateCheckStatus(value: unknown): value is GateCheckStatus {
  return value === 'pass' || value === 'fail' || value === 'skip'
}

export function isStrikePhase(value: unknown): value is StrikePhase {
  return (
    value === 'ok' ||
    value === 'strike_1_repair' ||
    value === 'strike_2_escalate' ||
    value === 'strike_3_halted'
  )
}

export function isVerifierStatus(value: unknown): value is VerifierStatus {
  return (
    value === 'not_needed' ||
    value === 'pending' ||
    value === 'dispatched' ||
    value === 'passed' ||
    value === 'changes_requested'
  )
}

export function pickLaneColor(index: number): LaneColor {
  return LANE_COLORS[Math.abs(index) % LANE_COLORS.length]
}

/**
 * Selects the most relevant branch on initial editor load:
 * prefers first `discussing`, else first `locked`, else first branch, else `null`.
 */
export function pickInitialBranchSelection(doc: CogniVeinDocument): SelectionTarget {
  if (!doc.branches || doc.branches.length === 0) return null
  const discussing = doc.branches.find((b) => b.status === 'discussing')
  if (discussing) return { kind: 'branch', id: discussing.id }
  const locked = doc.branches.find((b) => b.status === 'locked')
  if (locked) return { kind: 'branch', id: locked.id }
  return { kind: 'branch', id: doc.branches[0].id }
}

export function createDefaultStarterDocument(now = Date.now()): CogniVeinDocument {
  const t0 = now - 7_200_000
  const t1 = now - 5_400_000
  const t2 = now - 3_600_000
  const t3 = now - 1_800_000

  const syncConclusion =
    '采用按实体 ID 键控的 3-Way 文档合并策略：主线节点与分支节点按 id 增量合并，冲突时按 updatedAt 裁决，replies 按 reply.id 取并集，decision 优先保留已锁死印章，并通过 session.onReplace 区分外部写入以杜绝写回回环。'
  const syncConstraints = [
    '禁止按数组下标合并 mainNodes 或 branches，避免并发增删导致错位',
    '所有编辑器写入统一经过 loft.document.session 防抖队列，单飞发送',
    '外部写入触发 onReplace 时只更新视图状态，不反向调用 session.change'
  ]
  const syncRejected = [
    '整份文档 Last-Write-Wins 覆盖：会直接丢弃侧边栏或 Worker 并行写入的回复与归档元数据',
    '引入第三方 CRDT 同步库：违反零构建、零外部依赖与单文件轻量化约束'
  ]
  const syncSeal = computeSealHash('b_sync_01', syncConclusion, syncConstraints)

  const canvasConclusion =
    '采用水平主线脊柱 + 上下交替 6 色 Bot 泳道的确定性布局算法：同泳道多分支通过区间碰撞检测自动分配子轨道，fork/merge 边使用 SVG 三次贝塞尔曲线并锚定合入菱形 ⤢，主题切换通过 --loft-* 变量与 loft.on("theme") 实时重绘。'
  const canvasConstraints = [
    '零外部 CDN / 零打包器，纯原生 TypeScript + SVG DOM 安全渲染（禁止不安全 innerHTML）',
    '所有主线节点与分支卡片包围盒必须严格零重叠，合入节点始终位于来源分支右侧',
    '明暗双主题均满足高对比度可读性，支持拖拽平移、滚轮缩放与一键适应居中'
  ]
  const canvasRejected = [
    '力导向物理模拟布局：每次打开位置漂移，破坏建筑制图般的稳定空间记忆',
    '纯纵向时间轴堆叠：多 Bot 并行深聊时无法直观呈现“横向开分支、收敛合回主线”的 Git 心智模型'
  ]
  const canvasSeal = computeSealHash('b_canvas_02', canvasConclusion, canvasConstraints)

  const doc: CogniVeinDocument = {
    schemaVersion: 1,
    id: 'sb_cognivein_starter_01',
    title: '智脉 CogniVein 多 Bot 协作引擎架构设计',
    goal: '在不污染主线上下文的前提下，建立像 Git 分支一样清晰的人机协作闭环：主线沉淀大方案与里程碑，横向分叉派给专长 Bot 带前情提要独立深聊，拍板锁死后一键合回主线并归档沉淀。',
    status: 'active',
    mainTarget: {
      botName: 'neon4',
      chatTitle: '主线架构总指挥'
    },
    tags: ['架构设计', '人机协作', '本地优先', 'v1.0'],
    mainNodes: [
      {
        id: 'n_goal_01',
        kind: 'goal',
        title: '主线目标：构建零噪声 Git 式人机协作沙盘',
        summary:
          '将 15 轮细节探讨从主聊天窗口剥离到横向分支，让主线仅保留顶层目标、关键里程碑与压缩后的拍板结论。',
        createdAt: t0,
        updatedAt: t0,
        refs: ['docs/CONTRACT.md#1']
      },
      {
        id: 'n_mile_02',
        kind: 'milestone',
        title: '里程碑一：冻结文档 Schema 与 Worker RPC 协议',
        summary:
          '确立 .cognivein.json 单一数据契约与 19 组标准化 RPC 接口，实现编辑器、侧边栏面板与后台 Worker 解耦协作。',
        createdAt: t1,
        updatedAt: t1,
        refs: ['docs/CONTRACT.md#3', 'docs/CONTRACT.md#4']
      },
      {
        id: 'n_merge_03',
        kind: 'merge',
        title: '⤢ 合入：ID 级 3-Way 并发合并与防回环协议',
        summary:
          '已由 Sol6.2 深聊拍板并合回主线（印章 #' +
          syncSeal +
          '）：按实体 ID 执行 3-Way 合并，replies 取并集，decision 优先保留锁定状态，彻底杜绝并发写冲突与回环。',
        mergedFromBranchId: 'b_sync_01',
        createdAt: t2,
        updatedAt: t2,
        refs: ['editor/sync.ts', 'editor/sync.test.ts']
      },
      {
        id: 'n_mile_04',
        kind: 'milestone',
        title: '里程碑二：宽屏可视化沙盘与归档 Vault 验收',
        summary:
          '完成 SVG 贝塞尔分叉渲染、离线演示兜底及 Markdown 决策报告归档规范，进入全链路集成验收阶段。',
        createdAt: t3,
        updatedAt: t3,
        refs: ['editor/canvas.ts', 'editor/main.ts']
      }
    ],
    branches: [],
    createdAt: t0,
    updatedAt: now
  }

  const branch1: BranchNode = {
    id: 'b_sync_01',
    parentMainNodeId: 'n_mile_02',
    mergedMainNodeId: 'n_merge_03',
    title: '3-Way 并发合并与防回环同步协议',
    question:
      '当侧边栏面板、后台 Worker 与宽屏编辑器同时改写同一份 .cognivein.json 时，如何保证零数据覆盖且不触发写回死循环？',
    assigneeBot: 'Sol6.2',
    laneColor: 'teal',
    status: 'merged',
    contextBrief: '',
    dispatch: {
      mode: 'handoff',
      messageId: 'msg_starter_sync_01',
      chatId: 'chat_sol_sync_01',
      chatTitle: '分支深聊：3-Way 同步协议',
      dispatchedAt: t1 + 180_000,
      lastSyncedAt: t2 - 300_000
    },
    workLog: [
      {
        id: 'w_sync_01',
        kind: 'research',
        status: 'done',
        title: '梳理 3 端并发写入竞态矩阵（编辑器 / 侧边栏 / Worker）',
        detail:
          '逐项对比整文件覆盖、数组下标 diff 与实体 ID 3-Way 合并在并发新增分支与同步回复时的丢数风险。',
        evidence: 'docs/CONTRACT.md#3',
        actor: 'Sol6.2',
        timestamp: t1 + 420_000
      },
      {
        id: 'w_sync_02',
        kind: 'code',
        status: 'done',
        title: '实现 mergeDocuments ID 级 3-Way 合并与防回环队列',
        detail:
          '按 id 增量合并 mainNodes/branches，replies/workLog/artifacts 按 id 取并集，onReplace 抑制二次写回。',
        evidence: 'editor/sync.ts + src/graph.ts',
        actor: 'Sol6.2',
        timestamp: t1 + 1_080_000
      },
      {
        id: 'w_sync_03',
        kind: 'test',
        status: 'done',
        title: '验证冲突重试（conflictNext）与损坏 JSON 容错恢复',
        detail: '覆盖外部替换零回环、并发锁死保留印章与半截 JSON 安全兜底，全部通过无回归。',
        evidence: 'editor/sync.test.ts · 8/8 passed',
        actor: 'Sol6.2',
        timestamp: t2 - 240_000
      },
      {
        id: 'w_sync_04',
        kind: 'decision',
        status: 'done',
        title: `拍板锁死并合入主线节点 #${syncSeal}`,
        detail: '将 15 轮并发同步细节压缩为 3 条硬约束合入主线，完整讨论保留在本分支实录中。',
        evidence: `seal #${syncSeal} → n_merge_03`,
        actor: '架构师',
        timestamp: t2
      }
    ],
    artifacts: [
      {
        id: 'a_sync_01',
        label: '3-Way 并发合并同步引擎',
        kind: 'file',
        ref: 'editor/sync.ts',
        note: '单飞防抖写入 + onReplace 防回环'
      },
      {
        id: 'a_sync_02',
        label: '并发合并与容错测试套件',
        kind: 'test',
        ref: 'editor/sync.test.ts',
        note: '覆盖 conflictNext / readOnly / malformed JSON'
      },
      {
        id: 'a_sync_03',
        label: 'Worker 图状态机与合并逻辑',
        kind: 'file',
        ref: 'src/graph.ts',
        note: '保护已锁死决策与归档只读不变性'
      }
    ],
    replies: [
      {
        id: 'r_sync_01',
        author: '架构师',
        role: 'owner',
        content:
          '侧边栏点击「同步回复」的同时，我可能在全屏画布拖节点或改标题。怎么确保双方都不会把对方的改动覆盖掉？',
        capturedAt: t1 + 240_000,
        source: 'manual'
      },
      {
        id: 'r_sync_02',
        author: 'Sol6.2',
        role: 'bot',
        content:
          '建议严格以实体 id 为主键做 3-Way 合并：\n1. 先比对 outside/mine 相对 base 的增量，双方独立新增的主线节点与分支直接保留；\n2. 同 ID 冲突按 updatedAt 较新者裁决，但 `replies`、`workLog`、`artifacts` 必须按 id 取并集；\n3. 已拍板的 `decision` 锁死印章优先保留，绝不因旧标签页延迟写入被清空。',
        capturedAt: t1 + 900_000,
        source: 'bot-cli'
      },
      {
        id: 'r_sync_03',
        author: '架构师',
        role: 'owner',
        content:
          '如果磁盘文件刚被外部工具写坏（空文件或半截 JSON），打开画布会不会直接白屏报错？另外 `onReplace` 会不会触发写回死循环？',
        capturedAt: t2 - 540_000,
        source: 'manual'
      },
      {
        id: 'r_sync_04',
        author: 'Sol6.2',
        role: 'bot',
        content:
          '已在 `decodeDocumentWithStatus` 加入容错恢复：遇到损坏 JSON 时仅在顶部提示并载入安全模板，不覆盖原文件。收到 `session.onReplace` 时同步刷新 `lastSerialized` 并仅重绘 UI，实测外部替换后 `host.edits.length === 0`，彻底杜绝回环。',
        capturedAt: t2 - 360_000,
        source: 'bot-cli'
      }
    ],
    decision: {
      conclusion: syncConclusion,
      constraints: syncConstraints,
      rejectedOptions: syncRejected,
      lockedBy: '架构师',
      lockedAt: t2 - 120_000,
      sealHash: syncSeal
    },
    createdAt: t1 + 120_000,
    updatedAt: t2
  }
  branch1.contextBrief = compileContextBrief(
    doc,
    branch1.parentMainNodeId,
    branch1.title,
    branch1.question
  )
  doc.branches.push(branch1)

  const branch2: BranchNode = {
    id: 'b_canvas_02',
    parentMainNodeId: 'n_merge_03',
    title: '宽屏 SVG 贝塞尔布局与 6 色 Bot 泳道算法',
    question:
      '如何在零打包器与零外部库约束下，实现主线脊柱 + 6 色 Bot 泳道的零重叠确定性布局，并兼顾明暗主题的高级建筑制图质感？',
    assigneeBot: 'Helium',
    laneColor: 'indigo',
    status: 'locked',
    contextBrief: '',
    dispatch: {
      mode: 'handoff',
      messageId: 'msg_starter_canvas_02',
      chatId: 'chat_helium_canvas_02',
      chatTitle: '分支深聊：SVG 贝塞尔泳道画布',
      dispatchedAt: t2 + 240_000,
      lastSyncedAt: t3 - 300_000
    },
    workLog: [
      {
        id: 'w_canvas_01',
        kind: 'research',
        status: 'done',
        title: '对比力导向布局与确定性水平泳道的空间稳定性',
        detail:
          '验证力导向布局在增删节点时会破坏空间记忆，确定性上下交替 6 色泳道可保证每次打开坐标完全一致。',
        evidence: '6 泳道 / 12 节点压测对比',
        actor: 'Helium',
        timestamp: t2 + 480_000
      },
      {
        id: 'w_canvas_02',
        kind: 'code',
        status: 'done',
        title: '实现贪心区间子轨道打包与 SVG 三次贝塞尔曲线锚点',
        detail:
          '同一 Bot 泳道多分支自动下沉/上浮至独立子轨道（水平净距 >= 36px），合入曲线精准对齐菱形 ⤢ 顶点。',
        evidence: 'editor/layout.ts + editor/canvas.ts',
        actor: 'Helium',
        timestamp: t2 + 1_020_000
      },
      {
        id: 'w_canvas_03',
        kind: 'test',
        status: 'done',
        title: '通过 6 色泳道零重叠回归与明暗主题双端视觉验收',
        detail:
          '全量卡片包围盒两两检测 0 重叠，所有 SVG 文本采用 CJK 宽度感知折行器，确认 0 处 innerHTML。',
        evidence: 'editor/layout.test.ts · 5/5 passed',
        actor: 'Helium',
        timestamp: t3 - 260_000
      },
      {
        id: 'w_canvas_04',
        kind: 'decision',
        status: 'done',
        title: `拍板锁死确定性画布布局方案 #${canvasSeal}`,
        detail: '结论已锁死，可随时在「拍板合入」页签一键合回主线脊柱。',
        evidence: `seal #${canvasSeal}`,
        actor: '架构师',
        timestamp: t3 - 120_000
      }
    ],
    artifacts: [
      {
        id: 'a_canvas_01',
        label: '确定性 6 泳道 DAG 布局引擎',
        kind: 'file',
        ref: 'editor/layout.ts',
        note: '支持区间碰撞子轨道与视口自动居中'
      },
      {
        id: 'a_canvas_02',
        label: '纯 SVG DOM 画布与明暗色板',
        kind: 'file',
        ref: 'editor/canvas.ts',
        note: '建筑点阵背景 + --loft-* 主题同步'
      },
      {
        id: 'a_canvas_03',
        label: '6 泳道零重叠压力测试',
        kind: 'test',
        ref: 'editor/layout.test.ts',
        note: '验证 0 重叠与贝塞尔锚点精确对齐'
      }
    ],
    replies: [
      {
        id: 'r_canvas_01',
        author: '架构师',
        role: 'owner',
        content:
          '同一个 Bot 从同一主线节点连续拆出 2~3 条子分支时，卡片会不会叠在一起？中文标题和长路径在卡片里怎么避免被裁切？',
        capturedAt: t2 + 300_000,
        source: 'manual'
      },
      {
        id: 'r_canvas_02',
        author: 'Helium',
        role: 'bot',
        content:
          '主线居中水平延展，Bot 泳道按上下交替排布能显著降低纵向跨度；同泳道内引入区间碰撞子轨道（greedy interval packing），任意分支密度下都能严格保证卡片与曲线零重叠。文字层使用 `wrapSvgText` 按 CJK 字符宽度精确折行与省略。',
        capturedAt: t2 + 780_000,
        source: 'bot-cli'
      },
      {
        id: 'r_canvas_03',
        author: '架构师',
        role: 'owner',
        content:
          '浅色模式和深色模式都要保持克制的高级感，切换主题时画布上的泳道色板能实时跟着变吗？',
        capturedAt: t2 + 1_140_000,
        source: 'manual'
      },
      {
        id: 'r_canvas_04',
        author: 'Helium',
        role: 'bot',
        content:
          '完全实时同步：背景采用随平移缩放联动的建筑制图点阵，所有卡片、徽章与抽屉优先消费 `--loft-*` 变量并监听 `loft.on("theme")` 即时切换 Light/Dark 两套 6 色泳道色板，已做无头浏览器双主题截图核验。',
        capturedAt: t3 - 360_000,
        source: 'bot-cli'
      }
    ],
    decision: {
      conclusion: canvasConclusion,
      constraints: canvasConstraints,
      rejectedOptions: canvasRejected,
      lockedBy: '架构师',
      lockedAt: t3 - 120_000,
      sealHash: canvasSeal
    },
    createdAt: t2 + 180_000,
    updatedAt: t3 - 60_000
  }
  branch2.contextBrief = compileContextBrief(
    doc,
    branch2.parentMainNodeId,
    branch2.title,
    branch2.question
  )
  doc.branches.push(branch2)

  const branch3: BranchNode = {
    id: 'b_archive_03',
    parentMainNodeId: 'n_mile_04',
    title: '归档 Vault 结构与 Markdown 决策报告规范',
    question:
      '沙盘完结归档后，Markdown 决策报告应沉淀哪些核心字段与统计指标，才能兼顾轻量可读与「基于归档再开新沙盘」的复用能力？',
    assigneeBot: 'Carbon',
    laneColor: 'amber',
    status: 'discussing',
    contextBrief: '',
    dispatch: {
      mode: 'question',
      messageId: 'msg_starter_archive_03',
      chatId: 'chat_carbon_archive_03',
      chatTitle: '分支深聊：归档 Vault 与报告模板',
      dispatchedAt: t3 + 120_000,
      lastSyncedAt: now - 180_000
    },
    workLog: [
      {
        id: 'w_archive_01',
        kind: 'research',
        status: 'done',
        title: '盘点归档库多维检索模型（关键词 / 标签 / Bot / 印章）',
        detail:
          '确认纯函数检索管线支持多词 AND 匹配标题、结论、工作清单、产出物路径与 8 位印章哈希。',
        evidence: 'panel/state.ts · searchArchivedSandboxes',
        actor: 'Carbon',
        timestamp: t3 + 360_000
      },
      {
        id: 'w_archive_02',
        kind: 'code',
        status: 'done',
        title: '升级 Markdown 归档导出模板（附执行清单与产出证据）',
        detail:
          '每条分支输出紧凑的「执行工作清单 & 产出物」小节，既能一目了然看到干了什么，又不把原始聊天噪声塞进主报告。',
        evidence: 'src/graph.ts · exportMarkdown',
        actor: 'Carbon',
        timestamp: t3 + 840_000
      },
      {
        id: 'w_archive_03',
        kind: 'note',
        status: 'in_progress',
        title: '确认「从归档 Fork 新沙盘」最小上下文继承规范',
        detail: '正在核对派生新脉络时剥离旧 chatId / filePath、保留历史已拍板约束的边界用例。',
        evidence: '待本轮确认后拍板锁死',
        actor: 'Carbon',
        timestamp: now - 180_000
      }
    ],
    artifacts: [
      {
        id: 'a_archive_01',
        label: '归档库全文检索与降噪统计',
        kind: 'file',
        ref: 'panel/state.ts',
        note: '支持主线降噪率与合入率实时统计'
      },
      {
        id: 'a_archive_02',
        label: '归档只读回看与导出视图',
        kind: 'file',
        ref: 'panel/views.ts',
        note: '对接 files.saveAs 本地另存 Markdown'
      },
      {
        id: 'a_archive_03',
        label: '归档全链路契约文档',
        kind: 'doc',
        ref: 'docs/USER_GUIDE.md',
        note: '中英双语归档与派生操作指南'
      }
    ],
    replies: [
      {
        id: 'r_archive_01',
        author: '架构师',
        role: 'owner',
        content:
          '归档报告如果把 20 轮对话全贴进去会很臃肿，但如果只有一句总结，回头复盘时又看不到当时做了哪些实验和测试，怎么拿捏信息密度？',
        capturedAt: t3 + 180_000,
        source: 'manual'
      },
      {
        id: 'r_archive_02',
        author: 'Carbon',
        role: 'bot',
        content:
          '建议归档报告采用三段分层结构：\n1. 顶部元数据与 5 项降噪统计（主线/分支/合入/锁死/沉淀回复数）；\n2. 主线脉络摘要；\n3. 每条分支附上紧凑的「执行工作清单 & 产出物」+ 8 位印章决策卡，原始多轮深聊留在 `.cognivein.json` 供随时点开。',
        capturedAt: t3 + 720_000,
        source: 'bot-cli'
      },
      {
        id: 'r_archive_03',
        author: '架构师',
        role: 'owner',
        content:
          '如果下个月基于这份归档点击「派生新脉络」，会不会误把新消息发回旧的已关闭 Bot 会话里？',
        capturedAt: now - 420_000,
        source: 'manual'
      },
      {
        id: 'r_archive_04',
        author: 'Carbon',
        role: 'bot',
        content:
          '不会：`forkFromArchive` 会深度拷贝历史主线和锁死印章作为新脉络的起点知识，但会彻底清空所有 `dispatch`（chatId/messageId）、旧 `filePath` 和 `mainTarget.chatId`。确认这个边界后我就可以整理最终约束供您拍板。',
        capturedAt: now - 180_000,
        source: 'bot-cli'
      }
    ],
    createdAt: t3 + 90_000,
    updatedAt: now - 120_000
  }
  branch3.contextBrief = compileContextBrief(
    doc,
    branch3.parentMainNodeId,
    branch3.title,
    branch3.question
  )
  doc.branches.push(branch3)

  return doc
}

/**
 * Defensive schema normalization so malformed/partial JSON never crashes the editor.
 */
export function normalizeDocument(raw: unknown): CogniVeinDocument {
  if (!raw || typeof raw !== 'object') {
    return createDefaultStarterDocument()
  }
  const obj = raw as Record<string, unknown>
  const now = Date.now()
  const createdAt =
    typeof obj.createdAt === 'number' && Number.isFinite(obj.createdAt) ? obj.createdAt : now
  const updatedAt =
    typeof obj.updatedAt === 'number' && Number.isFinite(obj.updatedAt) ? obj.updatedAt : createdAt

  const mainNodesRaw = Array.isArray(obj.mainNodes) ? obj.mainNodes : []
  const mainNodes: MainNode[] = []
  const seenMain = new Set<string>()
  for (const item of mainNodesRaw) {
    if (!item || typeof item !== 'object') continue
    const n = item as Record<string, unknown>
    const id = typeof n.id === 'string' && n.id.trim() ? n.id.trim() : createId('n')
    if (seenMain.has(id)) continue
    seenMain.add(id)
    const nodeCreated =
      typeof n.createdAt === 'number' && Number.isFinite(n.createdAt) ? n.createdAt : createdAt
    const nodeUpdated =
      typeof n.updatedAt === 'number' && Number.isFinite(n.updatedAt) ? n.updatedAt : nodeCreated
    const refs = Array.isArray(n.refs)
      ? n.refs.filter((r): r is string => typeof r === 'string' && r.trim().length > 0)
      : undefined
    const node: MainNode = {
      id,
      kind: isMainNodeKind(n.kind) ? n.kind : 'milestone',
      title: typeof n.title === 'string' && n.title.trim() ? n.title : '未命名主线节点',
      summary: typeof n.summary === 'string' ? n.summary : '',
      createdAt: nodeCreated,
      updatedAt: nodeUpdated
    }
    if (typeof n.mergedFromBranchId === 'string' && n.mergedFromBranchId.trim()) {
      node.mergedFromBranchId = n.mergedFromBranchId.trim()
    }
    if (refs && refs.length > 0) {
      node.refs = refs
    }
    mainNodes.push(node)
  }

  const branchesRaw = Array.isArray(obj.branches) ? obj.branches : []
  const branches: BranchNode[] = []
  const seenBranch = new Set<string>()
  for (let idx = 0; idx < branchesRaw.length; idx += 1) {
    const item = branchesRaw[idx]
    if (!item || typeof item !== 'object') continue
    const b = item as Record<string, unknown>
    const id = typeof b.id === 'string' && b.id.trim() ? b.id.trim() : createId('b')
    if (seenBranch.has(id)) continue
    seenBranch.add(id)

    const bCreated =
      typeof b.createdAt === 'number' && Number.isFinite(b.createdAt) ? b.createdAt : createdAt
    const bUpdated =
      typeof b.updatedAt === 'number' && Number.isFinite(b.updatedAt) ? b.updatedAt : bCreated

    const repliesRaw = Array.isArray(b.replies) ? b.replies : []
    const replies: BranchReply[] = []
    const seenReplies = new Set<string>()
    for (const rItem of repliesRaw) {
      if (!rItem || typeof rItem !== 'object') continue
      const r = rItem as Record<string, unknown>
      const rid = typeof r.id === 'string' && r.id.trim() ? r.id.trim() : createId('r')
      if (seenReplies.has(rid)) continue
      seenReplies.add(rid)
      const replyObj: BranchReply = {
        id: rid,
        author: typeof r.author === 'string' && r.author.trim() ? r.author : 'Bot',
        content: typeof r.content === 'string' ? r.content : '',
        capturedAt:
          typeof r.capturedAt === 'number' && Number.isFinite(r.capturedAt)
            ? r.capturedAt
            : bUpdated,
        source: r.source === 'bot-cli' ? 'bot-cli' : 'manual'
      }
      if (r.role === 'owner' || r.role === 'bot' || r.role === 'system') {
        replyObj.role = r.role
      }
      replies.push(replyObj)
    }

    let workLog: BranchWorkItem[] | undefined
    if (Array.isArray(b.workLog)) {
      const parsedWork: BranchWorkItem[] = []
      const seenWork = new Set<string>()
      for (const wItem of b.workLog) {
        if (!wItem || typeof wItem !== 'object') continue
        const w = wItem as Record<string, unknown>
        const wid = typeof w.id === 'string' && w.id.trim() ? w.id.trim() : createId('w')
        if (seenWork.has(wid)) continue
        seenWork.add(wid)
        const titleText = typeof w.title === 'string' && w.title.trim() ? w.title.trim() : ''
        if (!titleText) continue
        const entry: BranchWorkItem = {
          id: wid,
          kind: isWorkKind(w.kind) ? w.kind : 'note',
          status: isWorkStatus(w.status) ? w.status : 'done',
          title: titleText,
          actor: typeof w.actor === 'string' && w.actor.trim() ? w.actor.trim() : 'Bot',
          timestamp:
            typeof w.timestamp === 'number' && Number.isFinite(w.timestamp) ? w.timestamp : bUpdated
        }
        if (typeof w.detail === 'string' && w.detail.trim()) entry.detail = w.detail.trim()
        if (typeof w.evidence === 'string' && w.evidence.trim()) entry.evidence = w.evidence.trim()
        parsedWork.push(entry)
      }
      if (parsedWork.length > 0) workLog = parsedWork
    }

    let artifacts: BranchArtifact[] | undefined
    if (Array.isArray(b.artifacts)) {
      const parsedArts: BranchArtifact[] = []
      const seenArts = new Set<string>()
      for (const aItem of b.artifacts) {
        if (!aItem || typeof aItem !== 'object') continue
        const a = aItem as Record<string, unknown>
        const aid = typeof a.id === 'string' && a.id.trim() ? a.id.trim() : createId('a')
        if (seenArts.has(aid)) continue
        seenArts.add(aid)
        const labelText = typeof a.label === 'string' && a.label.trim() ? a.label.trim() : ''
        const refText = typeof a.ref === 'string' && a.ref.trim() ? a.ref.trim() : ''
        if (!labelText || !refText) continue
        const art: BranchArtifact = {
          id: aid,
          label: labelText,
          kind: isArtifactKind(a.kind) ? a.kind : 'file',
          ref: refText
        }
        if (typeof a.note === 'string' && a.note.trim()) art.note = a.note.trim()
        parsedArts.push(art)
      }
      if (parsedArts.length > 0) artifacts = parsedArts
    }

    let decision: DecisionLock | undefined
    if (b.decision && typeof b.decision === 'object') {
      const d = b.decision as Record<string, unknown>
      const conclusion = typeof d.conclusion === 'string' ? d.conclusion : ''
      const constraints = Array.isArray(d.constraints)
        ? d.constraints.filter((c): c is string => typeof c === 'string')
        : []
      const rejectedOptions = Array.isArray(d.rejectedOptions)
        ? d.rejectedOptions.filter((r): r is string => typeof r === 'string')
        : []
      decision = {
        conclusion,
        constraints,
        rejectedOptions,
        lockedBy: typeof d.lockedBy === 'string' && d.lockedBy.trim() ? d.lockedBy : '用户',
        lockedAt:
          typeof d.lockedAt === 'number' && Number.isFinite(d.lockedAt) ? d.lockedAt : bUpdated,
        sealHash:
          typeof d.sealHash === 'string' && d.sealHash.trim()
            ? d.sealHash.trim()
            : computeSealHash(id, conclusion, constraints)
      }
    }

    let dispatch: BranchDispatchMeta | undefined
    if (b.dispatch && typeof b.dispatch === 'object') {
      const dp = b.dispatch as Record<string, unknown>
      dispatch = {
        mode: dp.mode === 'question' ? 'question' : 'handoff',
        dispatchedAt:
          typeof dp.dispatchedAt === 'number' && Number.isFinite(dp.dispatchedAt)
            ? dp.dispatchedAt
            : bCreated
      }
      if (typeof dp.messageId === 'string') dispatch.messageId = dp.messageId
      if (typeof dp.chatId === 'string') dispatch.chatId = dp.chatId
      if (typeof dp.chatTitle === 'string') dispatch.chatTitle = dp.chatTitle
      if (typeof dp.lastSyncedAt === 'number' && Number.isFinite(dp.lastSyncedAt)) {
        dispatch.lastSyncedAt = dp.lastSyncedAt
      }
    }

    const parentMainNodeId =
      typeof b.parentMainNodeId === 'string' && b.parentMainNodeId.trim()
        ? b.parentMainNodeId.trim()
        : (mainNodes[0]?.id ?? '')

    const branch: BranchNode = {
      id,
      parentMainNodeId,
      title: typeof b.title === 'string' && b.title.trim() ? b.title : '未命名分支',
      question: typeof b.question === 'string' ? b.question : '',
      assigneeBot:
        typeof b.assigneeBot === 'string' && b.assigneeBot.trim() ? b.assigneeBot : 'Sol6.2',
      laneColor: isLaneColor(b.laneColor) ? b.laneColor : pickLaneColor(idx),
      status: isBranchStatus(b.status) ? b.status : 'draft',
      contextBrief: typeof b.contextBrief === 'string' ? b.contextBrief : '',
      replies,
      createdAt: bCreated,
      updatedAt: bUpdated
    }
    if (typeof b.mergedMainNodeId === 'string' && b.mergedMainNodeId.trim()) {
      branch.mergedMainNodeId = b.mergedMainNodeId.trim()
    }
    if (dispatch) branch.dispatch = dispatch
    if (workLog) branch.workLog = workLog
    if (artifacts) branch.artifacts = artifacts
    if (decision) branch.decision = decision
    if (typeof b.workspacePath === 'string' && b.workspacePath.trim()) {
      branch.workspacePath = b.workspacePath.trim()
    }
    if (b.gateReport && typeof b.gateReport === 'object') {
      const gr = b.gateReport as Record<string, unknown>
      if (gr.version === '0.3' && isGateStatus(gr.status) && isGateCheckStatus(gr.oxlintStatus)) {
        const checksRaw = Array.isArray(gr.checks) ? gr.checks : []
        const checks: GateCheckResult[] = []
        for (const cItem of checksRaw) {
          if (!cItem || typeof cItem !== 'object') continue
          const c = cItem as Record<string, unknown>
          if (!isGateCheckId(c.id) || !isGateCheckStatus(c.status)) continue
          const checkObj: GateCheckResult = {
            id: c.id,
            label: typeof c.label === 'string' ? c.label : c.id,
            status: c.status,
            durationMs:
              typeof c.durationMs === 'number' && Number.isFinite(c.durationMs) ? c.durationMs : 0,
            summary: typeof c.summary === 'string' ? c.summary : '',
            violationCount:
              typeof c.violationCount === 'number' && Number.isFinite(c.violationCount)
                ? c.violationCount
                : 0
          }
          if (typeof c.toolVersion === 'string' && c.toolVersion.trim())
            checkObj.toolVersion = c.toolVersion.trim()
          if (typeof c.skippedReason === 'string' && c.skippedReason.trim())
            checkObj.skippedReason = c.skippedReason.trim()
          if (typeof c.installHint === 'string' && c.installHint.trim())
            checkObj.installHint = c.installHint.trim()
          checks.push(checkObj)
        }
        const violationsRaw = Array.isArray(gr.violations) ? gr.violations : []
        const violations: GateViolation[] = []
        for (const vItem of violationsRaw) {
          if (!vItem || typeof vItem !== 'object') continue
          const v = vItem as Record<string, unknown>
          if (!isGateCheckId(v.checkId)) continue
          const violationObj: GateViolation = {
            checkId: v.checkId,
            severity: v.severity === 'warning' ? 'warning' : 'error',
            file: typeof v.file === 'string' ? v.file : '',
            line: typeof v.line === 'number' && Number.isFinite(v.line) ? v.line : 0,
            rule: typeof v.rule === 'string' ? v.rule : '',
            message: typeof v.message === 'string' ? v.message : '',
            fixHint: typeof v.fixHint === 'string' ? v.fixHint : ''
          }
          if (typeof v.column === 'number' && Number.isFinite(v.column))
            violationObj.column = v.column
          violations.push(violationObj)
        }
        const gateReport: GateReport = {
          version: '0.3',
          status: gr.status,
          oxlintStatus: gr.oxlintStatus,
          riskLevel: gr.riskLevel === 'high' ? 'high' : 'low',
          reviewTrack: gr.reviewTrack === 'cold_start_blind' ? 'cold_start_blind' : 'oracle_direct',
          riskReasons: Array.isArray(gr.riskReasons)
            ? gr.riskReasons.filter((r): r is string => typeof r === 'string')
            : [],
          targetPath: typeof gr.targetPath === 'string' ? gr.targetPath : '',
          changedFilesCount:
            typeof gr.changedFilesCount === 'number' && Number.isFinite(gr.changedFilesCount)
              ? gr.changedFilesCount
              : 0,
          durationMs:
            typeof gr.durationMs === 'number' && Number.isFinite(gr.durationMs) ? gr.durationMs : 0,
          checkedAt:
            typeof gr.checkedAt === 'number' && Number.isFinite(gr.checkedAt)
              ? gr.checkedAt
              : bUpdated,
          checks,
          violations,
          totalViolations:
            typeof gr.totalViolations === 'number' && Number.isFinite(gr.totalViolations)
              ? gr.totalViolations
              : violations.length
        }
        if (typeof gr.baseRef === 'string' && gr.baseRef.trim())
          gateReport.baseRef = gr.baseRef.trim()
        if (typeof gr.commitSha === 'string' && gr.commitSha.trim())
          gateReport.commitSha = gr.commitSha.trim()
        branch.gateReport = gateReport
      }
    }
    if (b.strikeState && typeof b.strikeState === 'object') {
      const ss = b.strikeState as Record<string, unknown>
      if (
        (ss.count === 0 || ss.count === 1 || ss.count === 2 || ss.count === 3) &&
        isStrikePhase(ss.phase)
      ) {
        const histRaw = Array.isArray(ss.history) ? ss.history : []
        const history: StrikeEvent[] = []
        for (const hItem of histRaw) {
          if (!hItem || typeof hItem !== 'object') continue
          const h = hItem as Record<string, unknown>
          if ((h.strike !== 1 && h.strike !== 2 && h.strike !== 3) || !isStrikePhase(h.phase))
            continue
          const ev: StrikeEvent = {
            strike: h.strike,
            at: typeof h.at === 'number' && Number.isFinite(h.at) ? h.at : bUpdated,
            phase: h.phase,
            summary: typeof h.summary === 'string' ? h.summary : '',
            violationCount:
              typeof h.violationCount === 'number' && Number.isFinite(h.violationCount)
                ? h.violationCount
                : 0
          }
          if (typeof h.commitSha === 'string' && h.commitSha.trim())
            ev.commitSha = h.commitSha.trim()
          if (typeof h.actionTaken === 'string' && h.actionTaken.trim())
            ev.actionTaken = h.actionTaken.trim()
          history.push(ev)
        }
        const strikeState: BranchStrikeState = {
          count: ss.count,
          phase: ss.phase,
          lastUpdatedAt:
            typeof ss.lastUpdatedAt === 'number' && Number.isFinite(ss.lastUpdatedAt)
              ? ss.lastUpdatedAt
              : bUpdated,
          history
        }
        if (typeof ss.haltedReason === 'string' && ss.haltedReason.trim()) {
          strikeState.haltedReason = ss.haltedReason.trim()
        }
        branch.strikeState = strikeState
      }
    }
    if (b.auditBrief && typeof b.auditBrief === 'object') {
      const ab = b.auditBrief as Record<string, unknown>
      if (isVerifierStatus(ab.verifierStatus) && typeof ab.briefMarkdown === 'string') {
        const auditBrief: AuditBriefRecord = {
          generatedAt:
            typeof ab.generatedAt === 'number' && Number.isFinite(ab.generatedAt)
              ? ab.generatedAt
              : bUpdated,
          riskLevel: ab.riskLevel === 'high' ? 'high' : 'low',
          reviewTrack: ab.reviewTrack === 'cold_start_blind' ? 'cold_start_blind' : 'oracle_direct',
          authorBot:
            typeof ab.authorBot === 'string' && ab.authorBot.trim()
              ? ab.authorBot.trim()
              : branch.assigneeBot,
          verifierStatus: ab.verifierStatus,
          briefMarkdown: ab.briefMarkdown,
          mandatoryCommands: Array.isArray(ab.mandatoryCommands)
            ? ab.mandatoryCommands.filter((cmd): cmd is string => typeof cmd === 'string')
            : []
        }
        if (typeof ab.commitSha === 'string' && ab.commitSha.trim())
          auditBrief.commitSha = ab.commitSha.trim()
        if (typeof ab.baseRef === 'string' && ab.baseRef.trim())
          auditBrief.baseRef = ab.baseRef.trim()
        if (typeof ab.authorDispatchId === 'string' && ab.authorDispatchId.trim()) {
          auditBrief.authorDispatchId = ab.authorDispatchId.trim()
        }
        if (typeof ab.verifierBot === 'string' && ab.verifierBot.trim()) {
          auditBrief.verifierBot = ab.verifierBot.trim()
        }
        if (typeof ab.verifierDispatchId === 'string' && ab.verifierDispatchId.trim()) {
          auditBrief.verifierDispatchId = ab.verifierDispatchId.trim()
        }
        branch.auditBrief = auditBrief
      }
    }
    branches.push(branch)
  }

  let mainTarget: CogniVeinDocument['mainTarget']
  if (obj.mainTarget && typeof obj.mainTarget === 'object') {
    const mt = obj.mainTarget as Record<string, unknown>
    if (typeof mt.botName === 'string' && mt.botName.trim()) {
      mainTarget = { botName: mt.botName.trim() }
      if (typeof mt.chatId === 'string') mainTarget.chatId = mt.chatId
      if (typeof mt.chatTitle === 'string') mainTarget.chatTitle = mt.chatTitle
    }
  }

  let archive: SandboxArchiveMeta | undefined
  if (obj.archive && typeof obj.archive === 'object') {
    const ar = obj.archive as Record<string, unknown>
    const statsObj = (ar.stats && typeof ar.stats === 'object' ? ar.stats : {}) as Record<
      string,
      unknown
    >
    archive = {
      archivedAt:
        typeof ar.archivedAt === 'number' && Number.isFinite(ar.archivedAt)
          ? ar.archivedAt
          : updatedAt,
      archiveSummary: typeof ar.archiveSummary === 'string' ? ar.archiveSummary : '',
      tags: Array.isArray(ar.tags) ? ar.tags.filter((t): t is string => typeof t === 'string') : [],
      stats: {
        mainNodeCount:
          typeof statsObj.mainNodeCount === 'number' ? statsObj.mainNodeCount : mainNodes.length,
        branchCount:
          typeof statsObj.branchCount === 'number' ? statsObj.branchCount : branches.length,
        mergedBranchCount:
          typeof statsObj.mergedBranchCount === 'number'
            ? statsObj.mergedBranchCount
            : branches.filter((b) => b.status === 'merged').length,
        lockedDecisionCount:
          typeof statsObj.lockedDecisionCount === 'number'
            ? statsObj.lockedDecisionCount
            : branches.filter((b) => Boolean(b.decision)).length,
        distilledRepliesCount:
          typeof statsObj.distilledRepliesCount === 'number'
            ? statsObj.distilledRepliesCount
            : branches.reduce((acc, b) => acc + b.replies.length, 0)
      }
    }
    if (typeof ar.markdownPath === 'string' && ar.markdownPath.trim()) {
      archive.markdownPath = ar.markdownPath.trim()
    }
  }

  const doc: CogniVeinDocument = {
    schemaVersion: 1,
    id: typeof obj.id === 'string' && obj.id.trim() ? obj.id.trim() : createId('sb'),
    title: typeof obj.title === 'string' && obj.title.trim() ? obj.title : '未命名智脉沙盘',
    goal: typeof obj.goal === 'string' ? obj.goal : '',
    status: obj.status === 'archived' ? 'archived' : 'active',
    tags: Array.isArray(obj.tags) ? obj.tags.filter((t): t is string => typeof t === 'string') : [],
    mainNodes,
    branches,
    createdAt,
    updatedAt
  }
  if (mainTarget) doc.mainTarget = mainTarget
  if (typeof obj.filePath === 'string' && obj.filePath.trim()) doc.filePath = obj.filePath.trim()
  if (archive) doc.archive = archive
  if (obj.liveMission && typeof obj.liveMission === 'object') {
    const lm = obj.liveMission as Record<string, unknown>
    if (
      lm.readonly === true &&
      typeof lm.itemNumber === 'number' &&
      Number.isSafeInteger(lm.itemNumber) &&
      lm.itemNumber >= 0 &&
      typeof lm.ownerBot === 'string' &&
      lm.ownerBot.trim() &&
      (lm.itemStatus === 'in_progress' ||
        lm.itemStatus === 'waiting' ||
        lm.itemStatus === 'needs_you') &&
      lm.source === 'agent-loft-live'
    ) {
      const liveMeta: LiveMissionMeta = {
        readonly: true,
        itemNumber: lm.itemNumber,
        ownerBot: lm.ownerBot.trim(),
        itemStatus: lm.itemStatus,
        activeWorkersCount:
          typeof lm.activeWorkersCount === 'number' && Number.isFinite(lm.activeWorkersCount)
            ? Math.max(0, Math.floor(lm.activeWorkersCount))
            : 0,
        totalWorkersCount:
          typeof lm.totalWorkersCount === 'number' && Number.isFinite(lm.totalWorkersCount)
            ? Math.max(0, Math.floor(lm.totalWorkersCount))
            : 0,
        syncedAt:
          typeof lm.syncedAt === 'number' && Number.isFinite(lm.syncedAt) ? lm.syncedAt : updatedAt,
        source: 'agent-loft-live'
      }
      if (typeof lm.itemUid === 'string' && lm.itemUid.trim()) liveMeta.itemUid = lm.itemUid.trim()
      if (lm.identityUnverified === true) liveMeta.identityUnverified = true
      if (lm.identityConflict === true) liveMeta.identityConflict = true
      if (typeof lm.unverifiedExpectedUid === 'string' && lm.unverifiedExpectedUid.trim()) {
        liveMeta.unverifiedExpectedUid = lm.unverifiedExpectedUid.trim()
      }
      if (typeof lm.chatTitle === 'string' && lm.chatTitle.trim()) {
        liveMeta.chatTitle = lm.chatTitle.trim()
      }
      if (typeof lm.waitText === 'string' && lm.waitText.trim()) {
        liveMeta.waitText = lm.waitText.trim()
      }
      if (typeof lm.questionGist === 'string' && lm.questionGist.trim()) {
        liveMeta.questionGist = lm.questionGist.trim()
      }
      if (typeof lm.prUrl === 'string' && lm.prUrl.trim()) liveMeta.prUrl = lm.prUrl.trim()
      doc.liveMission = liveMeta
    }
  }
  return doc
}

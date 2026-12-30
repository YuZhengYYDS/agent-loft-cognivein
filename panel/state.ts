/**
 * CogniVein (智脉) Sidebar Panel — Pure state, reducers, selectors & statistics.
 * Zero DOM / Node dependencies so all business logic is fast and deterministically testable.
 */

import {
  LANE_COLORS,
  type ArchiveConfirmDraft,
  type ArchiveSearchQuery,
  type ArtifactDraft,
  type BlindVerifyDraft,
  type BotInfo,
  type BranchNode,
  type BranchReply,
  type BranchStatus,
  type CogniVeinSandbox,
  type CogniVeinStoreState,
  type DeriveDraft,
  type FollowupDraft,
  type ForkDraft,
  type ForkFilter,
  type GateCheckStatus,
  type GateReviewTrack,
  type GateRiskLevel,
  type GateRunDraft,
  type GateStatus,
  type LaneColor,
  type LiveSyncMeta,
  type LockDraft,
  type ManualReplyDraft,
  type MergeDraft,
  type NewMainNodeDraft,
  type NewSandboxDraft,
  type SandboxCompressionStats,
  type SelectedGraphItem,
  type SidebarTab,
  type StrikeCount,
  type StrikePhase,
  type ThemeScheme,
  type ToastMessage,
  type VaultCompressionStats,
  type VerifierStatus,
  type VerifyVerdictDraft,
  type WorkItemDraft,
  type WorkspaceSummary
} from './types.ts'

export interface PanelState {
  loading: boolean
  busyAction: string | null
  error: string | null
  theme: ThemeScheme
  tab: SidebarTab
  store: CogniVeinStoreState
  bots: BotInfo[]
  botsSource: 'live-cli' | 'fallback' | null
  workspace: WorkspaceSummary | null
  liveMeta: LiveSyncMeta | null
  verifiedAuditBranches: Record<string, boolean>
  selectedItem: SelectedGraphItem
  forkFilter: ForkFilter
  expandedBranchId: string | null
  detailBranchId: string | null
  detailBriefOpen: boolean
  detailAuditBriefOpen: boolean
  briefOpenBranchIds: string[]
  repliesOpenBranchIds: string[]
  archiveSearch: ArchiveSearchQuery
  viewingArchiveId: string | null
  newSandboxDraft: NewSandboxDraft
  newMainNodeDraft: NewMainNodeDraft
  forkDraft: ForkDraft
  lockDraft: LockDraft | null
  manualReplyDraft: ManualReplyDraft | null
  workItemDraft: WorkItemDraft | null
  artifactDraft: ArtifactDraft | null
  followupDraft: FollowupDraft | null
  mergeDraft: MergeDraft | null
  gateRunDraft: GateRunDraft | null
  blindVerifyDraft: BlindVerifyDraft | null
  verifyVerdictDraft: VerifyVerdictDraft | null
  archiveConfirmDraft: ArchiveConfirmDraft
  deriveDraft: DeriveDraft | null
  toasts: ToastMessage[]
  nextToastId: number
  lastEventAt: number | null
  lastGateEventSummary: {
    gateFailedBranches?: number
    haltedBranches?: number
    pendingBlindAudits?: number
  } | null
}

export interface BranchGateSummary {
  gateStatus: GateStatus
  oxlintStatus: GateCheckStatus | null
  strikeCount: StrikeCount
  strikePhase: StrikePhase
  isHalted: boolean
  haltedReason: string | null
  riskLevel: GateRiskLevel | null
  reviewTrack: GateReviewTrack | null
  verifierStatus: VerifierStatus
  isUnverifiedLegacyAudit?: boolean
  isPendingBlindAudit: boolean
  canLockOrMerge: boolean
  lockOrMergeDisabledReason: string | null
  totalViolations: number
}

export interface SandboxGateHealthSummary {
  totalBranches: number
  passed: number
  failed: number
  halted: number
  idle: number
  pendingBlindAudit: number
  blindAuditPassed: number
  oracleDirect: number
}

export interface GateStrikeBadgeInfo {
  label: string
  shortText: string
  tone: GateStatus
}

export interface ReviewTrackBadgeInfo {
  label: string
  track: GateReviewTrack
}

export interface ForkStatusCounts {
  all: number
  draft: number
  discussing: number
  locked: number
  merged: number
  abandoned: number
}

export interface ArchiveFacets {
  tags: string[]
  bots: string[]
}

export function createEmptyNewSandboxDraft(defaultBot = ''): NewSandboxDraft {
  return {
    open: false,
    title: '',
    goal: '',
    mainBot: defaultBot,
    tagsText: ''
  }
}

export function createEmptyNewMainNodeDraft(): NewMainNodeDraft {
  return {
    open: false,
    kind: 'milestone',
    title: '',
    summary: '',
    refsText: ''
  }
}

export function createEmptyForkDraft(
  parentMainNodeId = '',
  assigneeBot = '',
  laneColor: LaneColor = 'teal'
): ForkDraft {
  return {
    open: false,
    parentMainNodeId,
    title: '',
    question: '',
    assigneeBot,
    laneColor,
    dispatchNow: true,
    dispatchMode: 'handoff',
    previewBrief: '',
    customBrief: '',
    briefLoading: false
  }
}

export function createEmptyArchiveConfirmDraft(): ArchiveConfirmDraft {
  return {
    open: false,
    archiveSummary: '',
    tagsText: '',
    writeFile: true
  }
}

export function createInitialState(theme: ThemeScheme = 'dark'): PanelState {
  return {
    loading: true,
    busyAction: null,
    error: null,
    theme,
    tab: 'vein',
    store: {
      activeSandboxId: null,
      sandboxes: [],
      updatedAt: 0
    },
    bots: [],
    botsSource: null,
    workspace: null,
    liveMeta: null,
    verifiedAuditBranches: {},
    selectedItem: null,
    forkFilter: 'all',
    expandedBranchId: null,
    detailBranchId: null,
    detailBriefOpen: false,
    detailAuditBriefOpen: false,
    briefOpenBranchIds: [],
    repliesOpenBranchIds: [],
    archiveSearch: {
      keyword: '',
      tag: '',
      bot: ''
    },
    viewingArchiveId: null,
    newSandboxDraft: createEmptyNewSandboxDraft(),
    newMainNodeDraft: createEmptyNewMainNodeDraft(),
    forkDraft: createEmptyForkDraft(),
    lockDraft: null,
    manualReplyDraft: null,
    workItemDraft: null,
    artifactDraft: null,
    followupDraft: null,
    mergeDraft: null,
    gateRunDraft: null,
    blindVerifyDraft: null,
    verifyVerdictDraft: null,
    archiveConfirmDraft: createEmptyArchiveConfirmDraft(),
    deriveDraft: null,
    toasts: [],
    nextToastId: 1,
    lastEventAt: null,
    lastGateEventSummary: null
  }
}

/* -------------------------------------------------------------------------- */
/*  Selectors                                                                 */
/* -------------------------------------------------------------------------- */

export function isLiveMissionSandbox(sandbox: CogniVeinSandbox | null | undefined): boolean {
  return Boolean(sandbox?.liveMission?.readonly === true)
}

export function getLiveMissionSandboxes(state: Pick<PanelState, 'store'>): CogniVeinSandbox[] {
  return state.store.sandboxes.filter((sb) => sb.status === 'active' && isLiveMissionSandbox(sb))
}

export function getManualActiveSandboxes(state: Pick<PanelState, 'store'>): CogniVeinSandbox[] {
  return state.store.sandboxes
    .filter((sb) => sb.status === 'active' && !isLiveMissionSandbox(sb))
    .sort((a, b) => b.updatedAt - a.updatedAt)
}

export function getActiveSandboxes(state: Pick<PanelState, 'store'>): CogniVeinSandbox[] {
  return [...getLiveMissionSandboxes(state), ...getManualActiveSandboxes(state)]
}

export function getArchivedSandboxes(state: Pick<PanelState, 'store'>): CogniVeinSandbox[] {
  return state.store.sandboxes
    .filter((sb) => sb.status === 'archived')
    .sort((a, b) => {
      const aTime = a.archive?.archivedAt ?? a.updatedAt
      const bTime = b.archive?.archivedAt ?? b.updatedAt
      return bTime - aTime
    })
}

export function getCurrentSandbox(state: Pick<PanelState, 'store'>): CogniVeinSandbox | null {
  const active = getActiveSandboxes(state)
  if (state.store.activeSandboxId) {
    const matched = active.find((sb) => sb.id === state.store.activeSandboxId)
    if (matched) return matched
  }
  return active[0] ?? null
}

export function getSandboxById(
  state: Pick<PanelState, 'store'>,
  sandboxId: string | null
): CogniVeinSandbox | null {
  if (!sandboxId) return null
  return state.store.sandboxes.find((sb) => sb.id === sandboxId) ?? null
}

export function getForkCounts(sandbox: CogniVeinSandbox | null): ForkStatusCounts {
  const counts: ForkStatusCounts = {
    all: 0,
    draft: 0,
    discussing: 0,
    locked: 0,
    merged: 0,
    abandoned: 0
  }
  if (!sandbox) return counts
  for (const branch of sandbox.branches) {
    counts.all += 1
    if (branch.status in counts) {
      counts[branch.status] += 1
    }
  }
  return counts
}

const BRANCH_SORT_WEIGHT: Readonly<Record<BranchStatus, number>> = {
  locked: 0,
  discussing: 1,
  draft: 2,
  merged: 3,
  abandoned: 4
}

export function filterBranches(sandbox: CogniVeinSandbox | null, filter: ForkFilter): BranchNode[] {
  if (!sandbox) return []
  const matched =
    filter === 'all'
      ? sandbox.branches.slice()
      : sandbox.branches.filter((branch) => branch.status === filter)

  return matched.sort((a, b) => {
    const weightDiff = BRANCH_SORT_WEIGHT[a.status] - BRANCH_SORT_WEIGHT[b.status]
    if (weightDiff !== 0) return weightDiff
    return b.updatedAt - a.updatedAt
  })
}

export function getBranchBots(sandbox: CogniVeinSandbox): string[] {
  const set = new Set<string>()
  if (sandbox.mainTarget?.botName?.trim()) {
    set.add(sandbox.mainTarget.botName.trim())
  }
  for (const branch of sandbox.branches) {
    if (branch.assigneeBot?.trim()) {
      set.add(branch.assigneeBot.trim())
    }
  }
  return Array.from(set).sort((a, b) => a.localeCompare(b))
}

export function getSandboxTags(sandbox: CogniVeinSandbox): string[] {
  const set = new Set<string>()
  for (const tag of sandbox.tags ?? []) {
    const trimmed = tag.trim()
    if (trimmed) set.add(trimmed)
  }
  for (const tag of sandbox.archive?.tags ?? []) {
    const trimmed = tag.trim()
    if (trimmed) set.add(trimmed)
  }
  return Array.from(set).sort((a, b) => a.localeCompare(b))
}

export function extractArchiveFacets(archives: readonly CogniVeinSandbox[]): ArchiveFacets {
  const tagSet = new Set<string>()
  const botSet = new Set<string>()
  for (const sb of archives) {
    for (const tag of getSandboxTags(sb)) {
      tagSet.add(tag)
    }
    for (const bot of getBranchBots(sb)) {
      botSet.add(bot)
    }
  }
  return {
    tags: Array.from(tagSet).sort((a, b) => a.localeCompare(b)),
    bots: Array.from(botSet).sort((a, b) => a.localeCompare(b))
  }
}

function buildArchiveSearchCorpus(sandbox: CogniVeinSandbox): string {
  const parts: string[] = [
    sandbox.id,
    sandbox.title,
    sandbox.goal,
    sandbox.mainTarget?.botName ?? '',
    ...(sandbox.tags ?? []),
    sandbox.archive?.archiveSummary ?? '',
    ...(sandbox.archive?.tags ?? [])
  ]

  for (const node of sandbox.mainNodes) {
    parts.push(node.title, node.summary, ...(node.refs ?? []))
  }

  for (const branch of sandbox.branches) {
    parts.push(branch.title, branch.question, branch.assigneeBot, branch.contextBrief)
    for (const reply of branch.replies) {
      parts.push(reply.author, reply.content)
    }
    for (const work of branch.workLog ?? []) {
      parts.push(work.title, work.detail ?? '', work.evidence ?? '', work.actor)
    }
    for (const art of branch.artifacts ?? []) {
      parts.push(art.label, art.ref, art.note ?? '')
    }
    if (branch.decision) {
      parts.push(
        branch.decision.conclusion,
        branch.decision.lockedBy,
        branch.decision.sealHash,
        ...branch.decision.constraints,
        ...branch.decision.rejectedOptions
      )
    }
  }

  return parts.join('\n').toLowerCase()
}

export function searchArchivedSandboxes(
  archives: readonly CogniVeinSandbox[],
  query: ArchiveSearchQuery
): CogniVeinSandbox[] {
  const tagFilter = query.tag.trim().toLowerCase()
  const botFilter = query.bot.trim().toLowerCase()
  const tokens = query.keyword
    .trim()
    .toLowerCase()
    .split(/\s+/)
    .filter((token) => token.length > 0)

  return archives.filter((sandbox) => {
    if (tagFilter) {
      const tags = getSandboxTags(sandbox).map((t) => t.toLowerCase())
      if (!tags.includes(tagFilter)) return false
    }

    if (botFilter) {
      const bots = getBranchBots(sandbox).map((b) => b.toLowerCase())
      if (!bots.includes(botFilter)) return false
    }

    if (tokens.length > 0) {
      const corpus = buildArchiveSearchCorpus(sandbox)
      for (const token of tokens) {
        if (!corpus.includes(token)) return false
      }
    }

    return true
  })
}

export function computeSandboxCompressionStats(sandbox: CogniVeinSandbox): SandboxCompressionStats {
  const archivedStats = sandbox.archive?.stats
  const mainNodeCount = archivedStats ? archivedStats.mainNodeCount : sandbox.mainNodes.length
  const branchCount = archivedStats ? archivedStats.branchCount : sandbox.branches.length
  const mergedBranchCount = archivedStats
    ? archivedStats.mergedBranchCount
    : sandbox.branches.filter((b) => b.status === 'merged').length
  const lockedDecisionCount = archivedStats
    ? archivedStats.lockedDecisionCount
    : sandbox.branches.filter(
        (b) => Boolean(b.decision) || b.status === 'locked' || b.status === 'merged'
      ).length
  const distilledRepliesCount = archivedStats
    ? archivedStats.distilledRepliesCount
    : sandbox.branches.reduce((sum, b) => sum + b.replies.length, 0)

  const totalSourceItems = branchCount + distilledRepliesCount
  const keptOutcomes = Math.max(mergedBranchCount, lockedDecisionCount > 0 ? 1 : 0)
  const noiseReductionPercent =
    totalSourceItems <= 0
      ? 0
      : keptOutcomes >= totalSourceItems
        ? 0
        : Math.round(((totalSourceItems - keptOutcomes) / totalSourceItems) * 100)

  return {
    mainNodeCount,
    branchCount,
    mergedBranchCount,
    lockedDecisionCount,
    distilledRepliesCount,
    totalSourceItems,
    noiseReductionPercent
  }
}

export function computeVaultCompressionStats(
  archives: readonly CogniVeinSandbox[]
): VaultCompressionStats {
  let totalMainNodes = 0
  let totalBranches = 0
  let totalMergedBranches = 0
  let totalLockedDecisions = 0
  let totalDistilledReplies = 0
  const botSet = new Set<string>()

  for (const sb of archives) {
    const s = computeSandboxCompressionStats(sb)
    totalMainNodes += s.mainNodeCount
    totalBranches += s.branchCount
    totalMergedBranches += s.mergedBranchCount
    totalLockedDecisions += s.lockedDecisionCount
    totalDistilledReplies += s.distilledRepliesCount
    for (const bot of getBranchBots(sb)) {
      botSet.add(bot)
    }
  }

  const mergeRatePercent =
    totalBranches === 0 ? 0 : Math.round((totalMergedBranches / totalBranches) * 100)
  const totalSourceItems = totalBranches + totalDistilledReplies
  const distilledOutcomes = totalMergedBranches > 0 ? totalMergedBranches : totalLockedDecisions
  const noiseReductionPercent =
    totalSourceItems <= 0
      ? 0
      : distilledOutcomes >= totalSourceItems
        ? 0
        : Math.round(((totalSourceItems - distilledOutcomes) / totalSourceItems) * 100)

  return {
    totalArchives: archives.length,
    totalMainNodes,
    totalBranches,
    totalMergedBranches,
    totalLockedDecisions,
    totalDistilledReplies,
    mergeRatePercent,
    noiseReductionPercent,
    participatingBotsCount: botSet.size
  }
}

export function pickNextLaneColor(sandbox: CogniVeinSandbox | null): LaneColor {
  if (!sandbox || sandbox.branches.length === 0) return LANE_COLORS[0]
  return LANE_COLORS[sandbox.branches.length % LANE_COLORS.length]
}

export function getDefaultParentMainNodeId(
  sandbox: CogniVeinSandbox | null,
  selectedItem: SelectedGraphItem
): string {
  if (!sandbox || sandbox.mainNodes.length === 0) return ''
  if (selectedItem?.kind === 'main') {
    const exists = sandbox.mainNodes.some((n) => n.id === selectedItem.id)
    if (exists) return selectedItem.id
  }
  if (selectedItem?.kind === 'branch') {
    const branch = sandbox.branches.find((b) => b.id === selectedItem.id)
    if (branch && sandbox.mainNodes.some((n) => n.id === branch.parentMainNodeId)) {
      return branch.parentMainNodeId
    }
  }
  return sandbox.mainNodes[sandbox.mainNodes.length - 1].id
}

export function getDefaultBotName(bots: readonly BotInfo[], preferred?: string): string {
  if (preferred && bots.some((b) => b.name === preferred)) return preferred
  const active = bots.find((b) => !b.paused)
  return active?.name ?? bots[0]?.name ?? preferred ?? 'Sol6.2'
}

/* -------------------------------------------------------------------------- */
/*  State Reducers (Preserve UI state & inline form drafts across refreshes)  */
/* -------------------------------------------------------------------------- */

function reconcileSelectedItem(
  sandbox: CogniVeinSandbox | null,
  selected: SelectedGraphItem
): SelectedGraphItem {
  if (!sandbox || !selected) return null
  if (selected.kind === 'main') {
    return sandbox.mainNodes.some((n) => n.id === selected.id) ? selected : null
  }
  return sandbox.branches.some((b) => b.id === selected.id) ? selected : null
}

function reconcileDraftsAfterStoreChange(
  state: PanelState,
  nextStore: CogniVeinStoreState,
  nextBots: BotInfo[]
): Partial<PanelState> {
  const current = getCurrentSandbox({ store: nextStore })
  const selectedItem = reconcileSelectedItem(current, state.selectedItem)

  let forkDraft = state.forkDraft
  if (forkDraft.open && current) {
    const validParent = current.mainNodes.some((n) => n.id === forkDraft.parentMainNodeId)
    if (!validParent) {
      forkDraft = {
        ...forkDraft,
        parentMainNodeId: getDefaultParentMainNodeId(current, selectedItem)
      }
    }
    if (!forkDraft.assigneeBot && nextBots.length > 0) {
      forkDraft = { ...forkDraft, assigneeBot: getDefaultBotName(nextBots) }
    }
  }

  const prevLockDraft = state.lockDraft
  const lockDraft =
    prevLockDraft && current && !current.branches.some((b) => b.id === prevLockDraft.branchId)
      ? null
      : prevLockDraft

  const prevManualReplyDraft = state.manualReplyDraft
  const manualReplyDraft =
    prevManualReplyDraft &&
    current &&
    !current.branches.some((b) => b.id === prevManualReplyDraft.branchId)
      ? null
      : prevManualReplyDraft

  const prevMergeDraft = state.mergeDraft
  const mergeDraft =
    prevMergeDraft && current && !current.branches.some((b) => b.id === prevMergeDraft.branchId)
      ? null
      : prevMergeDraft

  const detailBranchId =
    state.detailBranchId && current && !current.branches.some((b) => b.id === state.detailBranchId)
      ? null
      : state.detailBranchId

  const workItemDraft =
    state.workItemDraft &&
    current &&
    !current.branches.some((b) => b.id === state.workItemDraft!.branchId)
      ? null
      : state.workItemDraft

  const artifactDraft =
    state.artifactDraft &&
    current &&
    !current.branches.some((b) => b.id === state.artifactDraft!.branchId)
      ? null
      : state.artifactDraft

  const followupDraft =
    state.followupDraft &&
    current &&
    !current.branches.some((b) => b.id === state.followupDraft!.branchId)
      ? null
      : state.followupDraft

  const gateRunDraft =
    state.gateRunDraft &&
    current &&
    !current.branches.some((b) => b.id === state.gateRunDraft!.branchId)
      ? null
      : state.gateRunDraft

  const blindVerifyDraft =
    state.blindVerifyDraft &&
    current &&
    !current.branches.some((b) => b.id === state.blindVerifyDraft!.branchId)
      ? null
      : state.blindVerifyDraft

  let verifyVerdictDraft = state.verifyVerdictDraft
  if (verifyVerdictDraft) {
    const pinnedBranch = current?.branches.find((b) => b.id === verifyVerdictDraft!.branchId)
    const sandboxMismatch = Boolean(
      verifyVerdictDraft.sandboxId && current && verifyVerdictDraft.sandboxId !== current.id
    )
    const brief = pinnedBranch?.auditBrief
    const targetDrifted =
      !pinnedBranch ||
      sandboxMismatch ||
      brief?.verifierStatus !== 'dispatched' ||
      (verifyVerdictDraft.commitSha !== undefined &&
        (brief?.commitSha ?? '') !== verifyVerdictDraft.commitSha) ||
      (verifyVerdictDraft.verifierDispatchId !== undefined &&
        (brief?.verifierDispatchId ?? '') !== verifyVerdictDraft.verifierDispatchId)
    if (targetDrifted) {
      verifyVerdictDraft = null
    }
  }

  let viewingArchiveId = state.viewingArchiveId
  if (
    viewingArchiveId &&
    !nextStore.sandboxes.some((sb) => sb.id === viewingArchiveId && sb.status === 'archived')
  ) {
    viewingArchiveId = null
  }

  return {
    selectedItem,
    forkDraft,
    lockDraft,
    manualReplyDraft,
    workItemDraft,
    artifactDraft,
    followupDraft,
    mergeDraft,
    gateRunDraft,
    blindVerifyDraft,
    verifyVerdictDraft,
    detailBranchId,
    viewingArchiveId
  }
}

export function applyHydration(
  state: PanelState,
  payload: {
    state: CogniVeinStoreState
    bots: BotInfo[]
    workspace: WorkspaceSummary | null
    verifiedAuditBranches?: Record<string, boolean>
    liveMeta?: LiveSyncMeta
  }
): PanelState {
  const reconciled = reconcileDraftsAfterStoreChange(state, payload.state, payload.bots)
  return {
    ...state,
    ...reconciled,
    loading: false,
    error: null,
    store: payload.state,
    bots: payload.bots,
    workspace: payload.workspace,
    liveMeta: payload.liveMeta !== undefined ? payload.liveMeta : state.liveMeta,
    verifiedAuditBranches: payload.verifiedAuditBranches
      ? { ...payload.verifiedAuditBranches }
      : state.verifiedAuditBranches
  }
}

export function applyStoreUpdate(state: PanelState, nextStore: CogniVeinStoreState): PanelState {
  const reconciled = reconcileDraftsAfterStoreChange(state, nextStore, state.bots)
  return {
    ...state,
    ...reconciled,
    loading: false,
    error: null,
    store: nextStore
  }
}

export function applySandboxUpsert(state: PanelState, sandbox: CogniVeinSandbox): PanelState {
  const exists = state.store.sandboxes.some((sb) => sb.id === sandbox.id)
  const sandboxes = exists
    ? state.store.sandboxes.map((sb) => (sb.id === sandbox.id ? sandbox : sb))
    : [sandbox, ...state.store.sandboxes]
  const nextStore: CogniVeinStoreState = {
    ...state.store,
    sandboxes,
    updatedAt: Math.max(state.store.updatedAt, sandbox.updatedAt)
  }
  return applyStoreUpdate(state, nextStore)
}

export function pushToast(state: PanelState, tone: ToastMessage['tone'], text: string): PanelState {
  const id = state.nextToastId
  const nextToasts = [...state.toasts.slice(-2), { id, tone, text }]
  return {
    ...state,
    toasts: nextToasts,
    nextToastId: id + 1
  }
}

export function dismissToast(state: PanelState, toastId: number): PanelState {
  return {
    ...state,
    toasts: state.toasts.filter((t) => t.id !== toastId)
  }
}

export function toggleStringInList(list: readonly string[], item: string): string[] {
  return list.includes(item) ? list.filter((x) => x !== item) : [...list, item]
}

/* -------------------------------------------------------------------------- */
/*  Text Parsing & Formatting Utilities                                       */
/* -------------------------------------------------------------------------- */

export function parseMultilineList(text: string): string[] {
  const seen = new Set<string>()
  const result: string[] = []
  for (const rawLine of text.split(/\r?\n/)) {
    const cleaned = rawLine.replace(/^\s*[-*•·]\s+/, '').trim()
    if (!cleaned || seen.has(cleaned)) continue
    seen.add(cleaned)
    result.push(cleaned)
  }
  return result
}

export function parseTagList(text: string): string[] {
  const seen = new Set<string>()
  const result: string[] = []
  for (const raw of text.split(/[,，、\r\n]+/)) {
    const cleaned = raw.replace(/^#+/, '').trim()
    if (!cleaned || seen.has(cleaned)) continue
    seen.add(cleaned)
    result.push(cleaned)
  }
  return result
}

export function formatRelativeTime(timestamp: number, now = Date.now()): string {
  if (!Number.isFinite(timestamp) || timestamp <= 0) return '未知'
  const diffSec = Math.max(0, Math.floor((now - timestamp) / 1000))
  if (diffSec < 45) return '刚刚'
  const diffMin = Math.floor(diffSec / 60)
  if (diffMin < 60) return `${diffMin} 分钟前`
  const diffHr = Math.floor(diffMin / 60)
  if (diffHr < 24) return `${diffHr} 小时前`
  const diffDay = Math.floor(diffHr / 24)
  if (diffDay < 30) return `${diffDay} 天前`
  return formatShortDate(timestamp)
}

export function formatShortDate(timestamp: number): string {
  if (!Number.isFinite(timestamp) || timestamp <= 0) return '—'
  const d = new Date(timestamp)
  const month = String(d.getMonth() + 1).padStart(2, '0')
  const day = String(d.getDate()).padStart(2, '0')
  const hours = String(d.getHours()).padStart(2, '0')
  const mins = String(d.getMinutes()).padStart(2, '0')
  return `${d.getFullYear()}-${month}-${day} ${hours}:${mins}`
}

export function truncateText(text: string, maxChars: number): string {
  const normalized = text.replace(/\s+/g, ' ').trim()
  if (normalized.length <= maxChars) return normalized
  return `${normalized.slice(0, Math.max(1, maxChars - 1))}…`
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

export function formatBranchActivitySummary(branch: BranchNode): string {
  const work = branch.workLog ?? []
  const arts = branch.artifacts ?? []
  const parts: string[] = []
  if (work.length > 0) {
    const done = work.filter((w) => w.status === 'done').length
    parts.push(`✓ ${done}/${work.length} 任务`)
  }
  if (arts.length > 0) {
    parts.push(`${arts.length} 产出`)
  }
  parts.push(`${branch.replies.length} 轮对话`)
  return parts.join(' · ')
}

/* -------------------------------------------------------------------------- */
/*  v0.3.0 — 0-Token Gate, 3-Strike Circuit Breaker & Anti-Self-Approval      */
/* -------------------------------------------------------------------------- */

function normalizeBotHandle(name: string | undefined | null): string {
  return (name ?? '').trim().toLowerCase()
}

export function deriveBranchGateSummary(
  branch: BranchNode,
  opts?: { isAuditVerified?: boolean }
): BranchGateSummary {
  const report = branch.gateReport
  const strike = branch.strikeState
  const audit = branch.auditBrief

  const rawCount = strike?.count ?? 0
  const strikeCount: StrikeCount = rawCount >= 3 ? 3 : rawCount === 2 ? 2 : rawCount === 1 ? 1 : 0
  const strikePhase: StrikePhase =
    strike?.phase ??
    (strikeCount === 3
      ? 'strike_3_halted'
      : strikeCount === 2
        ? 'strike_2_escalate'
        : strikeCount === 1
          ? 'strike_1_repair'
          : 'ok')

  const isHalted = strikePhase === 'strike_3_halted' || strikeCount >= 3

  const gateStatus: GateStatus = isHalted
    ? 'blocked'
    : (report?.status ?? (strikeCount > 0 ? 'fail' : 'idle'))

  const riskLevel: GateRiskLevel | null = report?.riskLevel ?? audit?.riskLevel ?? null
  const reviewTrack: GateReviewTrack | null = report?.reviewTrack ?? audit?.reviewTrack ?? null

  const verifierStatus: VerifierStatus =
    audit?.verifierStatus ?? (reviewTrack === 'cold_start_blind' ? 'pending' : 'not_needed')
  const isUnverifiedLegacyAudit = verifierStatus === 'passed' && opts?.isAuditVerified === false

  const isPendingBlindAudit =
    branch.status !== 'abandoned' &&
    (isUnverifiedLegacyAudit ||
      verifierStatus === 'pending' ||
      verifierStatus === 'dispatched' ||
      verifierStatus === 'changes_requested' ||
      (reviewTrack === 'cold_start_blind' && !audit && branch.status !== 'merged'))

  const haltedReason = isHalted
    ? strike?.haltedReason?.trim() ||
      '已连续 3 次门禁失败并触发 Strike 3 熔断，禁止自动修复、拍板与合回主线。'
    : null

  return {
    gateStatus,
    oxlintStatus: report?.oxlintStatus ?? null,
    strikeCount,
    strikePhase,
    isHalted,
    haltedReason,
    riskLevel,
    reviewTrack,
    verifierStatus,
    isUnverifiedLegacyAudit,
    isPendingBlindAudit,
    canLockOrMerge: !isHalted,
    lockOrMergeDisabledReason: isHalted
      ? '分支已触发 Strike 3 熔断（3/3），请先点击「解除熔断」并重新通过质检后再拍板或合回主线。'
      : null,
    totalViolations: report?.totalViolations ?? report?.violations.length ?? 0
  }
}

export function computeSandboxGateHealth(
  sandbox: CogniVeinSandbox | null,
  verifiedAuditBranches?: Record<string, boolean>
): SandboxGateHealthSummary {
  const summary: SandboxGateHealthSummary = {
    totalBranches: 0,
    passed: 0,
    failed: 0,
    halted: 0,
    idle: 0,
    pendingBlindAudit: 0,
    blindAuditPassed: 0,
    oracleDirect: 0
  }
  if (!sandbox) return summary

  for (const branch of sandbox.branches) {
    if (branch.status === 'abandoned') continue
    summary.totalBranches += 1
    const g = deriveBranchGateSummary(branch, {
      isAuditVerified: verifiedAuditBranches?.[`${sandbox.id}/${branch.id}`]
    })
    if (g.isHalted) {
      summary.halted += 1
    } else if (g.gateStatus === 'fail' || g.gateStatus === 'blocked') {
      summary.failed += 1
    } else if (g.gateStatus === 'pass') {
      summary.passed += 1
      if (g.reviewTrack === 'oracle_direct') {
        summary.oracleDirect += 1
      }
    } else {
      summary.idle += 1
    }

    if (g.isPendingBlindAudit) {
      summary.pendingBlindAudit += 1
    }
    if (g.verifierStatus === 'passed' && !g.isUnverifiedLegacyAudit) {
      summary.blindAuditPassed += 1
    }
  }

  return summary
}

export function formatGateStrikeBadge(branch: BranchNode): GateStrikeBadgeInfo {
  const g = deriveBranchGateSummary(branch)
  if (g.isHalted) {
    return {
      label: '熔断 3/3',
      shortText: '⛔ 熔断 3/3',
      tone: 'blocked'
    }
  }
  if (g.gateStatus === 'blocked') {
    return {
      label: '门禁受阻',
      shortText: '⚠ 门禁受阻',
      tone: 'blocked'
    }
  }
  if (g.gateStatus === 'fail') {
    const count = Math.max(1, g.strikeCount)
    return {
      label: `FAIL · Strike ${count}/3`,
      shortText: `✕ FAIL · Strike ${count}/3`,
      tone: 'fail'
    }
  }
  if (g.gateStatus === 'pass') {
    const label = g.oxlintStatus === 'pass' ? 'Oxlint / Gate PASS' : 'Gate PASS'
    return {
      label,
      shortText: `✓ ${label}`,
      tone: 'pass'
    }
  }
  return {
    label: '未质检',
    shortText: '○ 未质检',
    tone: 'idle'
  }
}

export function formatReviewTrackBadge(branch: BranchNode): ReviewTrackBadgeInfo | null {
  const g = deriveBranchGateSummary(branch)
  if (g.reviewTrack === 'oracle_direct') {
    return { label: 'Oracle-Direct', track: 'oracle_direct' }
  }
  if (g.reviewTrack === 'cold_start_blind') {
    return { label: '冷启动盲审', track: 'cold_start_blind' }
  }
  return null
}

export function isSelfApprovalCandidate(
  branch: Pick<BranchNode, 'assigneeBot' | 'auditBrief'>,
  verifierBot: string
): boolean {
  const normalizedVerifier = normalizeBotHandle(verifierBot)
  if (!normalizedVerifier) return false
  const assignee = normalizeBotHandle(branch.assigneeBot)
  const auditAuthor = normalizeBotHandle(branch.auditBrief?.authorBot)
  return (
    (assignee.length > 0 && normalizedVerifier === assignee) ||
    (auditAuthor.length > 0 && normalizedVerifier === auditAuthor)
  )
}

export function getEligibleBlindReviewBots(
  branch: Pick<BranchNode, 'assigneeBot' | 'auditBrief'>,
  bots: readonly BotInfo[]
): BotInfo[] {
  const seen = new Set<string>()
  const eligible: BotInfo[] = []
  for (const bot of bots) {
    const normalized = normalizeBotHandle(bot.name)
    if (!normalized || seen.has(normalized)) continue
    if (isSelfApprovalCandidate(branch, bot.name)) continue
    seen.add(normalized)
    eligible.push(bot)
  }
  return eligible
}

export function getDefaultGateTargetBranchId(
  sandbox: CogniVeinSandbox | null,
  selectedItem: SelectedGraphItem
): string | null {
  if (!sandbox || sandbox.branches.length === 0) return null
  if (selectedItem?.kind === 'branch') {
    const selected = sandbox.branches.find(
      (b) => b.id === selectedItem.id && b.status !== 'abandoned'
    )
    if (selected) return selected.id
  }
  const ordered = filterBranches(sandbox, 'all').filter((b) => b.status !== 'abandoned')
  return ordered[0]?.id ?? null
}

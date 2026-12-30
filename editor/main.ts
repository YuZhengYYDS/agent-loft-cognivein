/**
 * CogniVein (智脉) Custom Editor entry point (`editor/main.ts`).
 * - Studio Loft Architectural full-width DAG sandbox
 * - Live Light/Dark theme sync (`--loft-*` + `loft.on('theme')`)
 * - Document 3-way merge sync (`editor/sync.ts`)
 * - Worker RPC integration strictly aligned with CONTRACT.md §4 + offline demo fallback
 * - Strictly ZERO unsafe `innerHTML` usage
 */

import type { Disposable } from 'agent-loft/host'
import { DagCanvasController } from './canvas.ts'
import { injectEditorStyles } from './styles.ts'
import {
  buildInitialConfirmedHostBaseline,
  canonicalJson,
  mergeHostAuthoritativeDocument,
  startEditorSync,
  type EditorSyncController,
  type HostFileBaselineIds
} from './sync.ts'
import {
  ARTIFACT_KIND_META,
  BRANCH_STATUS_LABELS,
  compileArchiveMarkdown,
  compileContextBrief,
  compileMergeDigest,
  computeSealHash,
  createId,
  FALLBACK_BOTS,
  GATE_CHECK_STATUS_META,
  GATE_STATUS_META,
  getLanePalette,
  inferReplyRole,
  isLiveMissionDocument,
  LANE_COLORS,
  LIVE_MISSION_STATUS_LABELS,
  MAIN_NODE_KIND_LABELS,
  normalizeDocument,
  pickInitialBranchSelection,
  pickLaneColor,
  REVIEW_TRACK_META,
  RISK_LEVEL_META,
  STRIKE_PHASE_META,
  VERIFIER_STATUS_META,
  WORK_KIND_META,
  WORK_STATUS_META,
  type AuditBriefRecord,
  type BotInfo,
  type BranchArtifact,
  type BranchArtifactKind,
  type BranchInspectorTab,
  type BranchNode,
  type BranchStrikeState,
  type BranchWorkItem,
  type BranchWorkKind,
  type BranchWorkStatus,
  type CogniVeinDocument,
  type DispatchMode,
  type DrawerMode,
  type GateReport,
  type LaneColor,
  type LiveSyncMeta,
  type MainNode,
  type MainNodeKind,
  type RepairDispatchMode,
  type RpcConnectionMode,
  type SelectionTarget,
  type ThemeMode,
  type VerifyVerdict
} from './types.ts'

const SVG_NS = 'http://www.w3.org/2000/svg'

function el<K extends keyof HTMLElementTagNameMap>(
  tag: K,
  className?: string,
  text?: string
): HTMLElementTagNameMap[K] {
  const node = document.createElement(tag)
  if (className) node.className = className
  if (text !== undefined) node.textContent = text
  return node
}

function clearNode(node: HTMLElement): void {
  while (node.firstChild) {
    node.removeChild(node.firstChild)
  }
}

function createBrandSvg(): SVGSVGElement {
  const svg = document.createElementNS(SVG_NS, 'svg')
  svg.setAttribute('width', '16')
  svg.setAttribute('height', '16')
  svg.setAttribute('viewBox', '0 0 24 24')
  svg.setAttribute('fill', 'none')
  svg.setAttribute('stroke', 'currentColor')
  svg.setAttribute('stroke-width', '2.2')
  svg.setAttribute('stroke-linecap', 'round')
  svg.setAttribute('stroke-linejoin', 'round')

  const p1 = document.createElementNS(SVG_NS, 'path')
  p1.setAttribute('d', 'M4 12h16')
  const p2 = document.createElementNS(SVG_NS, 'path')
  p2.setAttribute('d', 'M7 12C9.5 12 9.5 6 13 6h2c2.5 0 2.5 6 5 6')
  const p3 = document.createElementNS(SVG_NS, 'path')
  p3.setAttribute('d', 'M9 12c2 0 2.5 6 5.5 6H17')
  const c1 = document.createElementNS(SVG_NS, 'circle')
  c1.setAttribute('cx', '5')
  c1.setAttribute('cy', '12')
  c1.setAttribute('r', '2')
  c1.setAttribute('fill', 'currentColor')
  const d1 = document.createElementNS(SVG_NS, 'polygon')
  d1.setAttribute('points', '19,9.5 21.5,12 19,14.5 16.5,12')
  d1.setAttribute('fill', '#2DD4BF')
  d1.setAttribute('stroke', '#2DD4BF')

  svg.append(p1, p2, p3, c1, d1)
  return svg
}

function formatTimeShort(ts: number): string {
  try {
    const d = new Date(ts)
    const hh = String(d.getHours()).padStart(2, '0')
    const mm = String(d.getMinutes()).padStart(2, '0')
    return `${hh}:${mm}`
  } catch {
    return ''
  }
}

function parseLines(raw: string): string[] {
  return raw
    .split(/\r?\n/)
    .map((s) => s.trim())
    .filter(Boolean)
}

/**
 * Safely renders multi-line chat text with inline `code` spans using DOM text nodes only (ZERO innerHTML).
 */
function appendFormattedMessageBody(container: HTMLElement, content: string): void {
  const parts = content.split(/(`[^`\n]+`)/g)
  for (const part of parts) {
    if (!part) continue
    if (part.length >= 2 && part.startsWith('`') && part.endsWith('`')) {
      container.appendChild(el('code', 'cv-inline-code', part.slice(1, -1)))
    } else {
      container.appendChild(document.createTextNode(part))
    }
  }
}

function nextWorkStatus(status: BranchWorkStatus): BranchWorkStatus {
  if (status === 'in_progress') return 'done'
  if (status === 'done') return 'blocked'
  return 'in_progress'
}

function detectInitialTheme(): ThemeMode {
  if (typeof document !== 'undefined') {
    const rootEl = document.documentElement
    if (rootEl.classList.contains('dark') || rootEl.getAttribute('data-theme') === 'dark') {
      return 'dark'
    }
    if (rootEl.classList.contains('light') || rootEl.getAttribute('data-theme') === 'light') {
      return 'light'
    }
  }
  if (typeof window !== 'undefined' && typeof window.matchMedia === 'function') {
    return window.matchMedia('(prefers-color-scheme: dark)').matches ? 'dark' : 'light'
  }
  return 'light'
}

export function resolveInitialInspectorState(doc: CogniVeinDocument): {
  selection: SelectionTarget
  drawerMode: DrawerMode
  branchTab: BranchInspectorTab
} {
  const selection = pickInitialBranchSelection(doc)
  if (selection) {
    return {
      selection,
      drawerMode: 'inspector',
      branchTab: 'activity'
    }
  }
  return {
    selection: null,
    drawerMode: 'closed',
    branchTab: 'activity'
  }
}

/**
 * Strictly filters out the branch author Bot (and auditBrief.authorBot if present) using
 * `.trim().toLowerCase()` comparison to prevent self-review (`SELF_APPROVAL_BLOCKED`).
 */
export function filterIndependentVerifierBots(
  bots: readonly BotInfo[],
  branch: Pick<BranchNode, 'assigneeBot' | 'auditBrief'>
): BotInfo[] {
  const excluded = new Set<string>()
  const assignee = branch.assigneeBot.trim().toLowerCase()
  if (assignee) excluded.add(assignee)
  const briefAuthor = branch.auditBrief?.authorBot?.trim().toLowerCase()
  if (briefAuthor) excluded.add(briefAuthor)
  return bots.filter((bot) => !excluded.has(bot.name.trim().toLowerCase()))
}

export interface SandboxGateSummary {
  pass: number
  fail: number
  halted: number
  pendingBlind: number
  totalChecked: number
}

/**
 * Computes concise sandbox-wide gate & circuit-breaker counts for the canvas status bar.
 */
export function computeSandboxGateSummary(doc: CogniVeinDocument): SandboxGateSummary {
  let pass = 0
  let fail = 0
  let halted = 0
  let pendingBlind = 0
  let totalChecked = 0
  for (const branch of doc.branches) {
    const report = branch.gateReport
    const strike = branch.strikeState
    if (report || strike) totalChecked += 1
    const isHalted = strike?.phase === 'strike_3_halted' || strike?.count === 3
    const isFail =
      !isHalted &&
      (report?.status === 'fail' ||
        report?.status === 'blocked' ||
        (Boolean(strike) && strike!.count > 0 && strike!.phase !== 'ok'))
    if (isHalted) {
      halted += 1
    } else if (isFail) {
      fail += 1
    } else if (report?.status === 'pass') {
      pass += 1
    }
    const track = branch.auditBrief?.reviewTrack ?? report?.reviewTrack
    if (track === 'cold_start_blind' && branch.auditBrief?.verifierStatus !== 'passed') {
      pendingBlind += 1
    }
  }
  return { pass, fail, halted, pendingBlind, totalChecked }
}

export function resolveGateTabBadge(branch: BranchNode): {
  text: string
  tone: 'pass' | 'warn' | 'danger' | 'neutral'
} {
  const report = branch.gateReport
  const strike = branch.strikeState
  if (strike?.phase === 'strike_3_halted' || strike?.count === 3) {
    return { text: '3/3', tone: 'danger' }
  }
  if (report?.status === 'blocked') {
    return { text: '受阻', tone: 'danger' }
  }
  if (report?.status === 'fail' || (strike && strike.count > 0 && strike.phase !== 'ok')) {
    const count = strike && strike.count > 0 ? strike.count : 1
    return { text: `${count}/3`, tone: 'warn' }
  }
  if (report?.status === 'pass') {
    return { text: '✓', tone: 'pass' }
  }
  return { text: '○', tone: 'neutral' }
}

type WorkerRpcResult<T> =
  | { ok: true; data: T }
  | { ok: false; offline: boolean; code?: string; message: string }

export class CogniVeinEditorApp {
  private readonly mountEl: HTMLElement
  private sync!: EditorSyncController
  private canvas!: DagCanvasController
  private readonly disposables: Disposable[] = []

  private doc!: CogniVeinDocument
  private theme: ThemeMode = detectInitialTheme()
  private selection: SelectionTarget = null
  private drawerMode: DrawerMode = 'closed'
  private branchTab: BranchInspectorTab = 'activity'
  private addWorkFormOpen = false
  private addArtifactFormOpen = false
  private forkParentMainNodeId: string | null = null
  private connectionMode: RpcConnectionMode = 'connecting'
  private bots: BotInfo[] = [...FALLBACK_BOTS]
  private busyAction = false
  private disposed = false
  private toastTimer: number | null = null
  private readonly activeRpcTimers = new Set<number>()
  private gateBaseRefByBranch = new Map<string, string>()
  private gateErrorByBranch = new Map<string, string>()
  private gateOfflineNoticeByBranch = new Map<string, string>()
  private verdictDraftByBranch = new Map<
    string,
    {
      sandboxId: string
      branchId: string
      commitSha: string
      verifierDispatchId: string
      verifierBot: string
      verdict: VerifyVerdict
      summary: string
    }
  >()
  private gateBusyBranchId: string | null = null
  private gateBusyLabel = ''
  private recoveryPending = false
  private docGeneration = 0
  private hostSyncedOnce = false
  private hostTrustedSandbox: CogniVeinDocument | null = null
  private lastConfirmedHostDoc: CogniVeinDocument | null = null
  private hostFileBaselineIds: HostFileBaselineIds | undefined
  private pendingBaselineConfirm = false
  private verifiedAuditBranches: Record<string, boolean> = {}
  private initialSyncFailed = false
  private initialSyncError: string | null = null
  private livePollTimer: number | null = null
  private readonly livePollIntervalMs: number
  private readonly livePollTimeoutMs: number
  private readonly liveRefreshTimeoutMs: number
  private liveRefreshBusy = false
  private liveMissionsList: CogniVeinDocument[] = []
  private allHostSandboxes: CogniVeinDocument[] = []
  private liveSyncStatus: 'synced' | 'timeout' | 'error' | 'removed' = 'synced'
  private liveSyncError: string | null = null
  private liveMeta: LiveSyncMeta | null = null
  private externalDocGen = 0
  private probeSeq = 0
  private manualEditVersion = 0
  private lastSyncedManualVersion = -1
  private lastFailedManualVersion = -1
  private lastDiskFlushedExternalGen = -1
  private lastDiskFlushedDocGen = -1
  private lastDiskFlushedManualVersion = -1
  private syncInFlightVersion: number | null = null
  private syncInFlightExternalGen: number | null = null
  private syncInFlightAttemptSeq: number | null = null
  private syncInFlightPromise: Promise<boolean> | null = null
  private syncAttemptSeq = 0
  private hasPendingManualSync = false
  private pendingManualSyncExternalGen: number | null = null
  private pendingManualSyncFlushPromise: Promise<boolean> | null = null
  private externalReplaceAwaitingHostConfirm = false
  private pendingSaveConfirmationToast: {
    externalDocGen: number
    docGeneration: number
    manualEditVersion: number
  } | null = null
  private trustedReadSeq = 0
  private activeTrustedReadSeq: number | null = null
  private trustedReadInFlightExternalGen: number | null = null
  private trustedReadInFlightDocGen: number | null = null
  private trustedReadRetryTimer: number | null = null
  private liveSwitchInFlightSeq: number | null = null
  private pinnedLiveItemUid: string | undefined = undefined
  private liveMissionIdentityConflict = false
  private liveBannerLeftEl: HTMLDivElement | null = null
  private liveBannerRightEl: HTMLDivElement | null = null
  private liveSwitcherHostEl: HTMLDivElement | null = null
  private liveBannerActionsEl: HTMLDivElement | null = null
  private liveSwitcherEl: HTMLSelectElement | null = null
  private liveSwitcherSignature = ''
  private lastDrawerContextKey = ''
  private syncSeq = 0
  private latestAppliedSyncSeq = 0
  private bridgeSeq = 0
  private latestBridgeSuccessSeq = 0
  private hostStatePushSeq = 0
  private hostUnavailablePermanently = false

  private get isLiveMission(): boolean {
    return isLiveMissionDocument(this.doc)
  }

  private hasHostPluginBridge(): boolean {
    return (
      typeof loft !== 'undefined' &&
      Boolean(loft.plugin) &&
      typeof loft.plugin.request === 'function' &&
      !this.hostUnavailablePermanently
    )
  }

  private get isWriteLocked(): boolean {
    return (
      this.sync.readOnly || this.recoveryPending || this.sync.recoveryLocked || this.isLiveMission
    )
  }

  private isUnverifiedLegacyPassed(branchId: string): boolean {
    if (!this.hostSyncedOnce) return false
    const hostBr = this.hostTrustedSandbox?.branches.find((b) => b.id === branchId)
    if (hostBr?.auditBrief?.verifierStatus !== 'passed') return false
    return this.verifiedAuditBranches[`${this.doc.id}/${branchId}`] === false
  }

  // DOM references
  private rootEl!: HTMLDivElement
  private liveBannerEl!: HTMLDivElement
  private warningBannerEl!: HTMLDivElement
  private addMainBtn!: HTMLButtonElement
  private forkBtn!: HTMLButtonElement
  private archiveBtn!: HTMLButtonElement
  private titleEl!: HTMLSpanElement
  private statusPillEl!: HTMLSpanElement
  private connPillEl!: HTMLSpanElement
  private readOnlyPillEl!: HTMLSpanElement
  private zoomLabelEl!: HTMLSpanElement
  private legendEl!: HTMLDivElement
  private drawerEl!: HTMLElement
  private drawerKickerEl!: HTMLDivElement
  private drawerTitleEl!: HTMLDivElement
  private drawerBodyEl!: HTMLDivElement
  private toastEl!: HTMLDivElement
  private inspectorToggleBtn!: HTMLButtonElement

  constructor(
    mountEl: HTMLElement,
    options?: {
      livePollIntervalMs?: number
      livePollTimeoutMs?: number
      liveRefreshTimeoutMs?: number
    }
  ) {
    this.mountEl = mountEl
    this.livePollIntervalMs = options?.livePollIntervalMs ?? 5000
    this.livePollTimeoutMs = options?.livePollTimeoutMs ?? 8000
    this.liveRefreshTimeoutMs = options?.liveRefreshTimeoutMs ?? 10_000
  }

  public getDoc(): CogniVeinDocument {
    return this.doc
  }

  public getSelection(): SelectionTarget {
    return this.selection
  }

  public getDrawerMode(): DrawerMode {
    return this.drawerMode
  }

  public getBranchTab(): BranchInspectorTab {
    return this.branchTab
  }

  public getConnectionMode(): RpcConnectionMode {
    return this.connectionMode
  }

  private getDrawerReservedWidth(): number {
    if (this.drawerMode === 'closed') return 0
    const measured = this.drawerEl?.getBoundingClientRect().width ?? 0
    if (measured > 0) return measured
    const winW = typeof window !== 'undefined' && window.innerWidth > 0 ? window.innerWidth : 1280
    return Math.min(480, Math.max(430, Math.round(winW * 0.34)))
  }

  public async mount(): Promise<void> {
    injectEditorStyles()
    if (typeof loft === 'undefined' || !loft.plugin || typeof loft.plugin.request !== 'function') {
      this.connectionMode = 'offline-demo'
    }
    this.buildShellDom()
    this.applyTheme(this.theme)

    this.sync = await startEditorSync({
      debounceMs: 220,
      deferStarterMigration: this.connectionMode !== 'offline-demo',
      onParseWarning: (msg) => {
        if (this.disposed) return
        if (this.sync?.recoveredFromMalformed) {
          this.showRecoveryBanner(msg)
        } else {
          this.showWarningBanner(msg)
        }
      }
    })
    if (this.disposed) {
      this.sync.dispose()
      return
    }
    this.doc = this.sync.getValue()
    const initialUid = this.doc.liveMission?.itemUid?.trim() || undefined
    const initialConflict = Boolean(
      this.isLiveMission && !initialUid && this.doc.liveMission?.identityConflict === true
    )
    const initialUnverifiedUid = initialConflict
      ? undefined
      : this.doc.liveMission?.unverifiedExpectedUid?.trim() || undefined
    const initialIdentityUnverified = Boolean(
      this.isLiveMission &&
      !initialUid &&
      (initialConflict ||
        this.doc.liveMission?.identityUnverified === true ||
        Boolean(initialUnverifiedUid))
    )
    this.liveMissionIdentityConflict = initialConflict
    this.pinnedLiveItemUid = initialConflict ? undefined : (initialUid ?? initialUnverifiedUid)
    if (initialConflict) {
      this.liveSyncStatus = 'removed'
      this.liveSyncError =
        '检测到同编号历史实时任务镜像身份冲突，已禁用另存，请重新打开目标任务镜像'
    } else if (initialIdentityUnverified) {
      this.liveSyncStatus = 'removed'
      this.liveSyncError = '当前实时任务缺少 UID，无法核验与快照身份是否一致（已禁用另存）'
    }
    this.recoveryPending = this.sync.recoveryLocked
    if (this.recoveryPending) {
      this.showRecoveryBanner(
        this.sync.recoveryWarning ||
          '文档内容损坏，已载入只读预览模板，未覆盖原文件。如需用模板覆盖原文件请手动确认。'
      )
    } else if (this.sync.recoveryWarning) {
      this.showWarningBanner(this.sync.recoveryWarning)
    }

    const initialUi = resolveInitialInspectorState(this.getDisplayDoc())
    this.selection = initialUi.selection
    this.drawerMode = initialUi.drawerMode
    this.branchTab = initialUi.branchTab

    const externalDisposable = this.sync.onExternalChange((externalDoc) => {
      if (this.disposed) return
      const prevDocId = this.doc.id
      const prevLiveItemNumber = this.doc.liveMission?.itemNumber
      const prevPinnedUid =
        this.pinnedLiveItemUid ?? (this.doc.liveMission?.itemUid?.trim() || undefined)
      const wasLive = this.isLiveMission
      this.externalDocGen += 1
      this.docGeneration += 1
      this.syncSeq += 1
      this.latestAppliedSyncSeq = Math.max(this.latestAppliedSyncSeq, this.syncSeq)
      this.doc = externalDoc
      const incomingUid = externalDoc.liveMission?.itemUid?.trim() || undefined
      const incomingConflict = Boolean(
        this.isLiveMission && !incomingUid && externalDoc.liveMission?.identityConflict === true
      )
      const incomingUnverifiedUid = incomingConflict
        ? undefined
        : externalDoc.liveMission?.unverifiedExpectedUid?.trim() || undefined
      const incomingIdentityUnverified = Boolean(
        this.isLiveMission &&
        !incomingUid &&
        (incomingConflict ||
          externalDoc.liveMission?.identityUnverified === true ||
          Boolean(incomingUnverifiedUid))
      )
      const sameLiveItem =
        wasLive &&
        this.isLiveMission &&
        externalDoc.id === prevDocId &&
        prevLiveItemNumber !== undefined &&
        externalDoc.liveMission?.itemNumber === prevLiveItemNumber
      const lostKnownLiveUid = Boolean(sameLiveItem && prevPinnedUid && !incomingUid)
      this.liveMissionIdentityConflict = incomingConflict
      this.pinnedLiveItemUid = incomingConflict
        ? undefined
        : (incomingUid ?? (lostKnownLiveUid ? prevPinnedUid : incomingUnverifiedUid))
      this.clearTrustedReadRetryTimer()
      this.pendingBaselineConfirm = false
      this.manualEditVersion = 0
      this.lastSyncedManualVersion = -1
      this.lastFailedManualVersion = -1
      this.lastDiskFlushedExternalGen = -1
      this.lastDiskFlushedDocGen = -1
      this.lastDiskFlushedManualVersion = -1
      this.syncInFlightVersion = null
      this.syncInFlightExternalGen = null
      this.syncInFlightAttemptSeq = null
      this.syncInFlightPromise = null
      this.hasPendingManualSync = false
      this.pendingManualSyncExternalGen = null
      this.pendingManualSyncFlushPromise = null
      this.pendingSaveConfirmationToast = null
      this.recoveryPending = this.sync.recoveryLocked
      if (externalDoc.id !== prevDocId || wasLive !== this.isLiveMission) {
        this.hostSyncedOnce = false
        this.hostTrustedSandbox = null
        this.lastConfirmedHostDoc = null
        this.hostFileBaselineIds = undefined
      }
      if (!this.isWriteLocked) {
        this.externalReplaceAwaitingHostConfirm = true
        if (!this.doesManualDocMatchHost(this.doc, this.hostTrustedSandbox)) {
          this.hasPendingManualSync = true
          this.pendingManualSyncExternalGen = this.externalDocGen
        }
      } else {
        this.externalReplaceAwaitingHostConfirm = false
      }
      if (incomingConflict) {
        this.liveSyncStatus = 'removed'
        this.liveSyncError =
          '检测到同编号历史实时任务镜像身份冲突，已禁用另存，请重新打开目标任务镜像'
      } else if (lostKnownLiveUid || incomingIdentityUnverified) {
        this.liveSyncStatus = 'removed'
        this.liveSyncError = '当前实时任务缺少 UID，无法核验与快照身份是否一致（已禁用另存）'
      } else {
        this.liveSyncStatus = 'synced'
        this.liveSyncError = null
      }
      if (this.isLiveMission) {
        this.startLivePolling()
      } else {
        this.stopLivePolling()
      }
      if (this.recoveryPending) {
        this.showRecoveryBanner(
          this.sync.recoveryWarning || '检测到损坏文档，已暂停自动回写，未覆盖原文件。'
        )
      }
      this.reconcilePinnedVerdictDrafts()
      this.reconcileSelection()
      this.renderAll()
      this.showToast('已同步外部文档变更')
      if (this.connectionMode === 'connected' && !this.recoveryPending) {
        void this.refreshHostTrustedState(false)
      } else if (
        this.connectionMode === 'connecting' &&
        !this.recoveryPending &&
        this.hasHostPluginBridge()
      ) {
        void this.probeWorkerConnection()
      }
    })
    this.disposables.push(externalDisposable)

    const flushDisposable = this.sync.onFlush(async (flushedDoc) => {
      if (this.disposed) return
      if (!this.sync.isDirty() && !this.isWriteLocked) {
        this.lastDiskFlushedExternalGen = this.externalDocGen
        this.lastDiskFlushedDocGen = this.docGeneration
        this.lastDiskFlushedManualVersion = this.manualEditVersion
        const pendingToast = this.pendingSaveConfirmationToast
        if (
          pendingToast &&
          pendingToast.externalDocGen === this.externalDocGen &&
          pendingToast.docGeneration === this.docGeneration &&
          pendingToast.manualEditVersion === this.manualEditVersion
        ) {
          this.pendingSaveConfirmationToast = null
          if (
            this.isVersionConfirmedOnDiskAndHost(
              this.externalDocGen,
              this.docGeneration,
              this.manualEditVersion
            )
          ) {
            this.showToast('文档已保存同步')
          }
        }
      }
      if (!this.pendingBaselineConfirm) return
      if (!this.sync.isDirty()) {
        this.pendingBaselineConfirm = false
      }
      await this.confirmFileBaselineToWorker(flushedDoc)
    })
    this.disposables.push(flushDisposable)

    // Subscribe to Agent Loft live theme changes
    if (typeof loft !== 'undefined' && typeof loft.on === 'function') {
      const themeDisp = loft.on('theme', (payload) => {
        if (this.disposed) return
        if (payload && (payload.colorScheme === 'light' || payload.colorScheme === 'dark')) {
          this.applyTheme(payload.colorScheme)
        }
      })
      this.disposables.push(themeDisp)
    }

    // Subscribe to worker push updates if plugin bridge exists
    if (typeof loft !== 'undefined' && loft.plugin && typeof loft.plugin.on === 'function') {
      const pushDisp = loft.plugin.on('cognivein.updated', () => {
        if (this.disposed) return
        this.hostStatePushSeq += 1
        const pushSeq = ++this.bridgeSeq
        this.latestBridgeSuccessSeq = Math.max(this.latestBridgeSuccessSeq, pushSeq)
        this.hostUnavailablePermanently = false
        const wasDisconnected = this.connectionMode !== 'connected'
        if (wasDisconnected) {
          this.setConnectionMode('connected')
        }
        if (this.isLiveMission) {
          void this.pollLiveMissionState({ fromPush: true })
        } else {
          void this.refreshBotsSilently()
          if (
            this.hasPendingManualSync &&
            this.pendingManualSyncExternalGen === this.externalDocGen &&
            !this.isWriteLocked
          ) {
            void this.flushPendingManualSync({ fromReconnect: wasDisconnected })
          }
        }
      })
      this.disposables.push(pushDisp)
    }

    if (this.isLiveMission) {
      this.startLivePolling()
    }

    window.addEventListener('keydown', this.handleKeyDown)

    this.renderAll()
    this.canvas.fitToCenter(this.getDrawerReservedWidth())
    if (typeof requestAnimationFrame === 'function') {
      requestAnimationFrame(() => {
        if (this.disposed) return
        if (!this.canvas.hasUserInteracted()) {
          this.canvas.fitToCenter(this.getDrawerReservedWidth())
        }
      })
    }

    // Probe worker RPC connection asynchronously without blocking initial paint
    void this.probeWorkerConnection()
  }

  private buildShellDom(): void {
    clearNode(this.mountEl)
    this.rootEl = el('div', 'cv-root')
    this.rootEl.setAttribute('data-theme', this.theme)

    // Top command bar
    const topbar = el('header', 'cv-topbar')
    const left = el('div', 'cv-topbar-left')
    const brand = el('div', 'cv-brand-mark')
    brand.appendChild(createBrandSvg())

    const titleWrap = el('div', 'cv-title-wrap')
    this.titleEl = el('span', 'cv-doc-title', '智脉沙盘')
    this.titleEl.title = '点击编辑沙盘概览与归档信息'
    this.titleEl.addEventListener('click', () => {
      this.drawerMode = 'overview'
      this.renderDrawer()
    })

    this.statusPillEl = el('span', 'cv-pill cv-pill--active')
    this.connPillEl = el('span', 'cv-pill cv-pill--offline')
    this.readOnlyPillEl = el('span', 'cv-pill cv-pill--readonly', '只读')
    this.readOnlyPillEl.style.display = 'none'

    titleWrap.append(this.titleEl, this.statusPillEl, this.connPillEl, this.readOnlyPillEl)
    left.append(brand, titleWrap)

    const right = el('div', 'cv-topbar-right')

    const addMainBtn = el('button', 'cv-btn', '+ 主线节点')
    addMainBtn.type = 'button'
    addMainBtn.setAttribute('data-action', 'new-main')
    addMainBtn.addEventListener('click', () => {
      if (this.isLiveMission) {
        this.showToast('当前为实时同步任务（只读），请先另存为可编辑沙盘')
        return
      }
      this.drawerMode = 'new-main'
      this.renderDrawer()
    })
    this.addMainBtn = addMainBtn

    const forkBtn = el('button', 'cv-btn cv-btn--teal', '⑂ 拆分支')
    forkBtn.type = 'button'
    forkBtn.setAttribute('data-action', 'fork-branch')
    forkBtn.addEventListener('click', () => {
      if (this.isLiveMission) {
        this.showToast('当前为实时同步任务（只读），请先另存为可编辑沙盘')
        return
      }
      this.openForkDrawer(
        this.selection?.kind === 'main'
          ? this.selection.id
          : (this.doc.mainNodes[this.doc.mainNodes.length - 1]?.id ?? null)
      )
    })
    this.forkBtn = forkBtn

    const archiveBtn = el('button', 'cv-btn', '归档导出')
    archiveBtn.type = 'button'
    archiveBtn.setAttribute('data-action', 'archive')
    archiveBtn.addEventListener('click', () => {
      if (this.isLiveMission) {
        this.showToast('当前为实时同步任务（只读），请先另存为可编辑沙盘')
        return
      }
      this.drawerMode = 'archive'
      this.renderDrawer()
    })
    this.archiveBtn = archiveBtn

    const sep1 = el('div', 'cv-divider')

    const zoomGroup = el('div', 'cv-zoom-group')
    const zoomOutBtn = el('button', 'cv-btn cv-btn--icon', '−')
    zoomOutBtn.type = 'button'
    zoomOutBtn.title = '缩小 (-)'
    zoomOutBtn.addEventListener('click', () => this.canvas.zoomOut())

    this.zoomLabelEl = el('span', 'cv-zoom-label', '100%')
    this.zoomLabelEl.title = '重置为 100%'
    this.zoomLabelEl.addEventListener('click', () => this.canvas.resetZoom())

    const zoomInBtn = el('button', 'cv-btn cv-btn--icon', '+')
    zoomInBtn.type = 'button'
    zoomInBtn.title = '放大 (+)'
    zoomInBtn.addEventListener('click', () => this.canvas.zoomIn())

    zoomGroup.append(zoomOutBtn, this.zoomLabelEl, zoomInBtn)

    const fitBtn = el('button', 'cv-btn', '适应居中')
    fitBtn.type = 'button'
    fitBtn.title = '适应画布居中 (0)'
    fitBtn.setAttribute('data-action', 'fit-center')
    fitBtn.addEventListener('click', () => this.canvas.fitToCenter(this.getDrawerReservedWidth()))

    this.inspectorToggleBtn = el('button', 'cv-btn cv-btn--subtle', '检查器')
    this.inspectorToggleBtn.type = 'button'
    this.inspectorToggleBtn.setAttribute('data-action', 'toggle-drawer')
    this.inspectorToggleBtn.addEventListener('click', () => {
      if (this.drawerMode === 'closed') {
        this.drawerMode = this.selection ? 'inspector' : 'overview'
      } else {
        this.drawerMode = 'closed'
      }
      this.renderDrawer()
    })

    right.append(addMainBtn, forkBtn, archiveBtn, sep1, zoomGroup, fitBtn, this.inspectorToggleBtn)
    topbar.append(left, right)

    // Optional live mission banner (v0.4.0 read-only auto-sync)
    this.liveBannerEl = el('div', 'cv-live-banner')
    this.liveBannerEl.setAttribute('data-testid', 'live-mission-banner')
    this.liveBannerEl.style.display = 'none'

    // Optional malformed-file recovery warning bar
    this.warningBannerEl = el('div', 'cv-warning-banner')
    this.warningBannerEl.style.display = 'none'

    // Main workspace: full-width canvas + collapsible right drawer
    const workspace = el('div', 'cv-workspace')
    const stage = el('div', 'cv-stage')

    this.canvas = new DagCanvasController(stage, {
      onSelect: (target) => {
        if (target?.kind === 'branch') {
          const branchChanged = this.selection?.kind !== 'branch' || this.selection.id !== target.id
          this.selection = target
          this.branchTab = 'activity'
          if (branchChanged) {
            this.addWorkFormOpen = false
            this.addArtifactFormOpen = false
          }
          this.drawerMode = 'inspector'
        } else if (target?.kind === 'main') {
          this.selection = target
          this.drawerMode = 'inspector'
        } else {
          this.selection = null
          if (this.drawerMode === 'inspector') {
            this.drawerMode = 'closed'
          }
        }
        this.renderDrawer()
        this.renderCanvas()
        if (target && typeof requestAnimationFrame === 'function') {
          requestAnimationFrame(() => {
            if (this.disposed) return
            this.canvas.focusTarget(target, this.getDrawerReservedWidth())
          })
        }
      },
      onOpenQuickFork: (mainNodeId) => {
        this.openForkDrawer(mainNodeId)
      },
      onViewportChange: (vp) => {
        this.zoomLabelEl.textContent = `${Math.round(vp.scale * 100)}%`
      },
      onEmptyCreateMain: () => {
        this.drawerMode = 'new-main'
        this.renderDrawer()
      }
    })

    this.legendEl = el('div', 'cv-legend')
    stage.appendChild(this.legendEl)

    this.drawerEl = el('aside', 'cv-drawer is-closed')
    const drawerHeader = el('div', 'cv-drawer-header')
    const drawerHeading = el('div', 'cv-drawer-heading')
    this.drawerKickerEl = el('div', 'cv-drawer-kicker', 'INSPECTOR')
    this.drawerTitleEl = el('div', 'cv-drawer-title', '沙盘概览')
    drawerHeading.append(this.drawerKickerEl, this.drawerTitleEl)

    const closeDrawerBtn = el('button', 'cv-btn cv-btn--icon cv-btn--subtle', '✕')
    closeDrawerBtn.type = 'button'
    closeDrawerBtn.title = '收起侧边抽屉 (Esc)'
    closeDrawerBtn.addEventListener('click', () => {
      this.drawerMode = 'closed'
      this.renderDrawer()
    })
    drawerHeader.append(drawerHeading, closeDrawerBtn)

    this.drawerBodyEl = el('div', 'cv-drawer-body')
    this.drawerEl.append(drawerHeader, this.drawerBodyEl)

    workspace.append(stage, this.drawerEl)

    this.toastEl = el('div', 'cv-toast')
    this.rootEl.append(topbar, this.liveBannerEl, this.warningBannerEl, workspace, this.toastEl)
    this.mountEl.appendChild(this.rootEl)
  }

  private showWarningBanner(message: string): void {
    if (this.disposed) return
    clearNode(this.warningBannerEl)
    this.warningBannerEl.setAttribute('data-banner-kind', 'warning')
    const text = el('span', undefined, `提示：${message}`)
    const dismiss = el('button', 'cv-btn cv-btn--sm', '知道了')
    dismiss.type = 'button'
    dismiss.addEventListener('click', () => {
      this.warningBannerEl.style.display = 'none'
    })
    this.warningBannerEl.append(text, dismiss)
    this.warningBannerEl.style.display = 'flex'
  }

  private showRecoveryBanner(message: string): void {
    if (this.disposed) return
    clearNode(this.warningBannerEl)
    this.warningBannerEl.setAttribute('data-banner-kind', 'recovery')
    const text = el('span', undefined, `恢复保护：${message}`)
    const confirmBtn = el(
      'button',
      'cv-btn cv-btn--danger cv-btn--sm',
      '确认使用默认模板覆盖原文件'
    )
    confirmBtn.type = 'button'
    confirmBtn.setAttribute('data-action', 'confirm-recovery-overwrite')
    confirmBtn.disabled = this.sync.readOnly
    confirmBtn.addEventListener('click', () => {
      this.recoveryPending = false
      this.warningBannerEl.style.display = 'none'
      this.docGeneration += 1
      this.doc = this.sync.confirmRecoveryOverwrite(this.doc)
      this.renderAll()
      this.markManualEditAndSync()
      this.showToast('已确认恢复模板并同步到当前文档')
    })
    this.warningBannerEl.append(text, confirmBtn)
    this.warningBannerEl.style.display = 'flex'
  }

  private getDisplayDoc(): CogniVeinDocument {
    const projected = JSON.parse(JSON.stringify(this.doc)) as CogniVeinDocument
    if (this.isLiveMission) {
      return projected
    }
    if (this.hostSyncedOnce) {
      const hostBranchById = new Map(
        (this.hostTrustedSandbox?.branches ?? []).map((b) => [b.id, b])
      )
      for (const br of projected.branches) {
        const hostBr = hostBranchById.get(br.id)
        if (hostBr?.dispatch) br.dispatch = JSON.parse(JSON.stringify(hostBr.dispatch))
        else delete br.dispatch
        if (hostBr?.gateReport) br.gateReport = JSON.parse(JSON.stringify(hostBr.gateReport))
        else delete br.gateReport
        if (hostBr?.strikeState) br.strikeState = JSON.parse(JSON.stringify(hostBr.strikeState))
        else delete br.strikeState
        if (hostBr?.auditBrief) {
          br.auditBrief = JSON.parse(JSON.stringify(hostBr.auditBrief))
          // Legacy unverified `passed` records lacking GATE_META_KEY must NEVER render as live verified on canvas
          if (
            br.auditBrief?.verifierStatus === 'passed' &&
            this.verifiedAuditBranches[`${projected.id}/${br.id}`] === false
          ) {
            br.auditBrief.verifierStatus = 'pending'
          }
        } else {
          delete br.auditBrief
        }
      }
      return projected
    }
    if (this.connectionMode !== 'offline-demo') {
      for (const br of projected.branches) {
        if (br.auditBrief && br.auditBrief.verifierStatus === 'passed') {
          br.auditBrief = {
            ...br.auditBrief,
            verifierStatus: 'pending'
          }
          delete br.auditBrief.verifierBot
          delete br.auditBrief.verifierDispatchId
        }
      }
    }
    return projected
  }

  private applyHostSandboxResult(
    sandbox: CogniVeinDocument,
    sentGen?: number,
    opts?: {
      markBranchAuditVerified?: string
      skipSessionWriteOnStaleGen?: boolean
      skipSessionWriteIfEquivalentTo?: CogniVeinDocument
    }
  ): void {
    this.hostSyncedOnce = true
    this.hostTrustedSandbox = JSON.parse(JSON.stringify(sandbox)) as CogniVeinDocument
    if (opts?.markBranchAuditVerified) {
      this.verifiedAuditBranches[`${sandbox.id}/${opts.markBranchAuditVerified}`] = true
    }
    for (const br of sandbox.branches) {
      const key = `${sandbox.id}/${br.id}`
      if (br.auditBrief?.verifierStatus !== 'passed') {
        delete this.verifiedAuditBranches[key]
      }
    }
    const baseDoc = this.lastConfirmedHostDoc ?? undefined
    const isStaleSyncPush =
      opts?.skipSessionWriteOnStaleGen === true &&
      sentGen !== undefined &&
      this.docGeneration !== sentGen
    if (!this.isWriteLocked && !isStaleSyncPush) {
      const merged =
        sandbox.id === this.doc.id
          ? mergeHostAuthoritativeDocument(baseDoc, this.doc, sandbox)
          : normalizeDocument(sandbox)
      // Always record the exact authoritative HOST snapshot (never the locally merged doc
      // that may still carry unsynced external edits!)
      this.lastConfirmedHostDoc = JSON.parse(JSON.stringify(sandbox)) as CogniVeinDocument
      const skipEquivalentWrite =
        opts?.skipSessionWriteIfEquivalentTo !== undefined &&
        canonicalJson(normalizeDocument(merged)) ===
          canonicalJson(normalizeDocument(opts.skipSessionWriteIfEquivalentTo))
      if (skipEquivalentWrite) {
        this.doc = merged
      } else {
        this.doc = this.sync.applyRemoteResult(merged)
        if (this.sync.isDirty()) {
          // Defer file-baseline confirmation until `session.flush()` actually succeeds!
          this.pendingBaselineConfirm = true
        }
      }
    } else if (this.isWriteLocked || this.lastConfirmedHostDoc === null) {
      this.lastConfirmedHostDoc = buildInitialConfirmedHostBaseline(
        sandbox,
        this.doc,
        this.hostFileBaselineIds
      )
    }
    this.reconcilePinnedVerdictDrafts()
    this.reconcileSelection()
  }

  private clearTrustedReadRetryTimer(): void {
    if (this.trustedReadRetryTimer !== null && typeof window !== 'undefined') {
      window.clearTimeout(this.trustedReadRetryTimer)
      this.trustedReadRetryTimer = null
    }
  }

  private scheduleTrailingTrustedRead(
    applyToWritableSession: boolean,
    expectedExternalGen: number,
    expectedDocGen: number
  ): void {
    this.clearTrustedReadRetryTimer()
    if (this.disposed) return
    if (typeof window === 'undefined' || typeof window.setTimeout !== 'function') return
    this.trustedReadRetryTimer = window.setTimeout(() => {
      this.trustedReadRetryTimer = null
      if (
        this.disposed ||
        this.isWriteLocked ||
        this.connectionMode === 'offline-demo' ||
        this.externalDocGen !== expectedExternalGen ||
        this.docGeneration !== expectedDocGen
      ) {
        return
      }
      if (this.externalReplaceAwaitingHostConfirm || this.pendingSaveConfirmationToast) {
        void this.refreshHostTrustedState(applyToWritableSession, expectedDocGen, 0)
      }
    }, 150)
  }

  private async refreshHostTrustedState(
    applyToWritableSession = false,
    expectedGen?: number,
    retryDepth = 0
  ): Promise<void> {
    if (this.disposed || this.connectionMode === 'offline-demo') return
    const startGen = expectedGen ?? this.docGeneration
    const startExternalGen = this.externalDocGen
    const pushSeqAtReadStart = this.hostStatePushSeq
    this.clearTrustedReadRetryTimer()
    const readSeq = ++this.trustedReadSeq
    this.activeTrustedReadSeq = readSeq
    this.trustedReadInFlightExternalGen = startExternalGen
    this.trustedReadInFlightDocGen = startGen
    try {
      const stateRes = await this.callWorkerDetailed<{
        state?: { activeSandboxId: string | null; sandboxes: CogniVeinDocument[] }
        bots?: BotInfo[]
        verifiedAuditBranches?: Record<string, boolean>
        migrationSkippedDueToQuota?: boolean
        fileBaselines?: Record<string, HostFileBaselineIds>
      }>(
        'cognivein.state.get',
        {},
        2500,
        () =>
          this.disposed ||
          this.externalDocGen !== startExternalGen ||
          this.docGeneration !== startGen
      )
      if (this.disposed || !stateRes.ok) return
      // A stale prior-generation `state.get` MUST return immediately without mutating a newer
      // generation's `pendingSaveConfirmationToast` or host confirmation state!
      if (this.externalDocGen !== startExternalGen || this.docGeneration !== startGen) {
        return
      }
      if (this.hostStatePushSeq !== pushSeqAtReadStart) {
        // A `cognivein.updated` push arrived while `state.get` was in flight: this snapshot may
        // predate a concurrent host mutation. Never settle pending `Cmd+S` confirmation from a
        // potentially stale read; retry immediately up to the cap, and if pushes keep arriving,
        // schedule ONE bounded trailing debounced re-verification once pushes settle.
        if (this.disposed) return
        if (!this.isWriteLocked && retryDepth < 2) {
          return await this.refreshHostTrustedState(
            applyToWritableSession,
            startGen,
            retryDepth + 1
          )
        }
        if (!this.isWriteLocked) {
          this.scheduleTrailingTrustedRead(applyToWritableSession, startExternalGen, startGen)
          return
        }
        if (
          this.pendingSaveConfirmationToast &&
          this.pendingSaveConfirmationToast.externalDocGen === startExternalGen &&
          this.pendingSaveConfirmationToast.docGeneration === startGen
        ) {
          this.pendingSaveConfirmationToast = null
        }
        return
      }
      if (Array.isArray(stateRes.data.bots) && stateRes.data.bots.length > 0) {
        this.bots = stateRes.data.bots
      }
      if (stateRes.data.verifiedAuditBranches) {
        this.verifiedAuditBranches = { ...stateRes.data.verifiedAuditBranches }
      }
      // Strictly exclude read-only live mirrors when looking up a manual document in Host state.
      const hostSb =
        stateRes.data.state?.sandboxes?.find((s) =>
          this.isLiveMission
            ? s.id === this.doc.id && isLiveMissionDocument(s)
            : s.id === this.doc.id && !isLiveMissionDocument(s)
        ) ?? null
      if (hostSb && stateRes.data.fileBaselines) {
        this.hostFileBaselineIds = stateRes.data.fileBaselines[hostSb.id]
      }
      this.hostSyncedOnce = true
      this.hostTrustedSandbox = hostSb
        ? (JSON.parse(JSON.stringify(hostSb)) as CogniVeinDocument)
        : null
      if (
        this.externalReplaceAwaitingHostConfirm &&
        !this.isWriteLocked &&
        this.externalDocGen === startExternalGen &&
        this.docGeneration === startGen &&
        this.manualEditVersion === 0
      ) {
        if (this.doesManualDocMatchHost(this.doc, this.hostTrustedSandbox)) {
          this.externalReplaceAwaitingHostConfirm = false
          if (this.pendingManualSyncExternalGen === this.externalDocGen) {
            this.hasPendingManualSync = false
            this.pendingManualSyncExternalGen = null
          }
          const pendingToast = this.pendingSaveConfirmationToast
          if (
            pendingToast &&
            pendingToast.externalDocGen === this.externalDocGen &&
            pendingToast.docGeneration === this.docGeneration &&
            pendingToast.manualEditVersion === this.manualEditVersion &&
            this.isVersionConfirmedOnDiskAndHost(
              this.externalDocGen,
              this.docGeneration,
              this.manualEditVersion
            )
          ) {
            this.pendingSaveConfirmationToast = null
            this.showToast('文档已保存同步')
          }
        } else {
          if (
            this.pendingSaveConfirmationToast &&
            this.pendingSaveConfirmationToast.externalDocGen === startExternalGen &&
            this.pendingSaveConfirmationToast.docGeneration === startGen
          ) {
            this.pendingSaveConfirmationToast = null
          }
          this.hasPendingManualSync = true
          this.pendingManualSyncExternalGen = this.externalDocGen
        }
      }
      if (
        applyToWritableSession &&
        hostSb &&
        !this.isWriteLocked &&
        this.externalDocGen === startExternalGen &&
        this.docGeneration === startGen
      ) {
        const baseDoc = this.lastConfirmedHostDoc ?? undefined
        const merged = mergeHostAuthoritativeDocument(baseDoc, this.doc, hostSb)
        this.lastConfirmedHostDoc = JSON.parse(JSON.stringify(hostSb)) as CogniVeinDocument
        this.doc = this.sync.applyRemoteResult(merged)
        if (this.sync.isDirty()) {
          this.pendingBaselineConfirm = true
        }
      } else if (hostSb && this.lastConfirmedHostDoc === null) {
        this.lastConfirmedHostDoc = buildInitialConfirmedHostBaseline(
          hostSb,
          this.doc,
          stateRes.data.fileBaselines?.[hostSb.id]
        )
      }
      this.reconcilePinnedVerdictDrafts()
      this.reconcileSelection()
      this.renderAll()
    } finally {
      if (this.activeTrustedReadSeq === readSeq) {
        this.activeTrustedReadSeq = null
        this.trustedReadInFlightExternalGen = null
        this.trustedReadInFlightDocGen = null
      }
    }
  }

  public applyTheme(theme: ThemeMode): void {
    if (this.disposed) return
    this.theme = theme
    if (this.rootEl) {
      this.rootEl.setAttribute('data-theme', theme)
    }
    if (this.doc) {
      this.renderCanvas()
      if (this.drawerMode !== 'closed') {
        this.renderDrawer()
      }
    }
  }

  private doesManualDocMatchHost(
    doc: CogniVeinDocument,
    hostDoc: CogniVeinDocument | null
  ): boolean {
    if (!hostDoc || hostDoc.id !== doc.id) return false
    const stripFilePath = (d: CogniVeinDocument) => {
      const normalized = normalizeDocument(d)
      delete normalized.filePath
      return normalized
    }
    return canonicalJson(stripFilePath(doc)) === canonicalJson(stripFilePath(hostDoc))
  }

  private isVersionConfirmedOnDiskAndHost(
    extGen: number,
    docGen: number,
    manualVer: number
  ): boolean {
    const confirmedOnDisk =
      !this.sync.isDirty() &&
      this.lastDiskFlushedExternalGen === extGen &&
      this.lastDiskFlushedDocGen === docGen &&
      this.lastDiskFlushedManualVersion === manualVer
    const confirmedOnHost =
      this.connectionMode === 'connected' &&
      !this.hasPendingManualSync &&
      this.syncInFlightVersion === null &&
      (manualVer === 0
        ? this.hostSyncedOnce &&
          !this.initialSyncFailed &&
          (this.lastSyncedManualVersion >= 0 ||
            (!this.externalReplaceAwaitingHostConfirm &&
              this.doesManualDocMatchHost(this.doc, this.hostTrustedSandbox)))
        : this.lastSyncedManualVersion >= manualVer)
    return confirmedOnDisk && confirmedOnHost
  }

  private handleKeyDown = (event: KeyboardEvent): void => {
    if (this.disposed) return
    const target = event.target as HTMLElement | null
    const inInput =
      target &&
      (target.tagName === 'INPUT' ||
        target.tagName === 'TEXTAREA' ||
        target.tagName === 'SELECT' ||
        target.isContentEditable)

    if ((event.metaKey || event.ctrlKey) && event.key.toLowerCase() === 's') {
      event.preventDefault()
      if (this.isLiveMission) {
        this.showToast('实时任务镜像为只读，请先点击「另存为可编辑沙盘」后再保存修改')
        return
      }
      if (this.isWriteLocked) {
        this.showToast('当前文档为只读或恢复锁定状态，无法直接保存')
        return
      }
      const targetExternalGen = this.externalDocGen
      const targetDocGen = this.docGeneration
      const targetManualVersion = this.manualEditVersion
      void this.sync
        .flush()
        .then(async () => {
          if (
            this.disposed ||
            this.isWriteLocked ||
            this.externalDocGen !== targetExternalGen ||
            this.docGeneration !== targetDocGen ||
            this.manualEditVersion !== targetManualVersion ||
            this.sync.isDirty()
          ) {
            return
          }
          this.lastDiskFlushedExternalGen = targetExternalGen
          this.lastDiskFlushedDocGen = targetDocGen
          this.lastDiskFlushedManualVersion = targetManualVersion
          if (this.connectionMode !== 'connected') {
            this.hasPendingManualSync = true
            this.pendingManualSyncExternalGen = this.externalDocGen
            this.showToast('已保存到磁盘，等待连接宿主后同步')
            return
          }
          const needsHostSync =
            (this.hasPendingManualSync &&
              this.pendingManualSyncExternalGen === targetExternalGen) ||
            (this.syncInFlightExternalGen === targetExternalGen &&
              this.syncInFlightVersion !== null) ||
            (targetManualVersion === 0 &&
              this.externalReplaceAwaitingHostConfirm &&
              this.lastSyncedManualVersion < 0 &&
              !this.doesManualDocMatchHost(this.doc, this.hostTrustedSandbox)) ||
            (targetManualVersion > 0 && this.lastSyncedManualVersion < targetManualVersion)
          if (!needsHostSync) {
            if (
              this.isVersionConfirmedOnDiskAndHost(
                targetExternalGen,
                targetDocGen,
                targetManualVersion
              )
            ) {
              this.pendingSaveConfirmationToast = null
              this.showToast('文档已保存同步')
            } else {
              if (this.externalReplaceAwaitingHostConfirm && targetManualVersion === 0) {
                this.pendingSaveConfirmationToast = {
                  externalDocGen: targetExternalGen,
                  docGeneration: targetDocGen,
                  manualEditVersion: targetManualVersion
                }
                const readInFlightForCurrentGen =
                  this.activeTrustedReadSeq !== null &&
                  this.trustedReadInFlightExternalGen === targetExternalGen &&
                  this.trustedReadInFlightDocGen === targetDocGen
                if (!readInFlightForCurrentGen) {
                  void this.refreshHostTrustedState(false, targetDocGen, 0)
                }
              }
              this.showToast('已保存到磁盘，尚未确认同步到宿主')
            }
            return
          }
          if (!this.hasPendingManualSync && targetManualVersion === 0) {
            this.hasPendingManualSync = true
            this.pendingManualSyncExternalGen = targetExternalGen
          }
          this.showToast('已保存到磁盘，正在同步到宿主…')
          const synced = await this.flushPendingManualSync({ explicitRetry: true })
          if (
            !this.disposed &&
            synced &&
            !this.isWriteLocked &&
            this.externalDocGen === targetExternalGen &&
            this.docGeneration === targetDocGen &&
            this.manualEditVersion === targetManualVersion
          ) {
            if (
              this.isVersionConfirmedOnDiskAndHost(
                targetExternalGen,
                targetDocGen,
                targetManualVersion
              )
            ) {
              this.pendingSaveConfirmationToast = null
              this.showToast('文档已保存同步')
            } else if (
              this.sync.isDirty() &&
              this.connectionMode === 'connected' &&
              !this.hasPendingManualSync &&
              this.syncInFlightVersion === null
            ) {
              // Post-syncDoc write-back (e.g. fresh Worker updatedAt) dirtied the session;
              // arm completion toast so onFlush transitions directly to "文档已保存同步".
              this.pendingSaveConfirmationToast = {
                externalDocGen: targetExternalGen,
                docGeneration: targetDocGen,
                manualEditVersion: targetManualVersion
              }
            }
          }
        })
        .catch(() => {
          // Disk flush failed; retain dirty state and never show saved/synced toast.
        })
      return
    }

    if (event.key === 'Escape') {
      if (this.drawerMode !== 'closed') {
        this.drawerMode = 'closed'
        this.renderDrawer()
      } else if (this.selection) {
        this.selection = null
        this.renderCanvas()
      }
      return
    }

    if (inInput) return

    if (event.key === '0') {
      this.canvas.fitToCenter(this.getDrawerReservedWidth())
    } else if (event.key === '=' || event.key === '+') {
      this.canvas.zoomIn()
    } else if (event.key === '-') {
      this.canvas.zoomOut()
    }
  }

  private async callWorkerDetailed<T>(
    name: string,
    input: Record<string, unknown>,
    timeoutMs?: number,
    isStale?: () => boolean
  ): Promise<WorkerRpcResult<T>> {
    if (this.disposed) {
      return { ok: false, offline: false, code: 'disposed', message: 'Editor disposed' }
    }
    const reqSeq = ++this.bridgeSeq
    const startExternalGen = this.externalDocGen
    const isConnectionStale = () =>
      this.disposed ||
      reqSeq < this.latestBridgeSuccessSeq ||
      this.externalDocGen !== startExternalGen ||
      Boolean(isStale?.())

    if (typeof loft === 'undefined' || !loft.plugin || typeof loft.plugin.request !== 'function') {
      if (!isConnectionStale()) {
        this.hostUnavailablePermanently = true
        this.setConnectionMode('offline-demo')
      }
      return { ok: false, offline: true, code: 'unavailable', message: 'Worker RPC 未连接' }
    }
    try {
      const req = loft.plugin.request(name as never, input as never) as Promise<T>
      const result =
        timeoutMs && timeoutMs > 0
          ? await new Promise<T>((resolve, reject) => {
              const timer = window.setTimeout(() => {
                this.activeRpcTimers.delete(timer)
                reject(Object.assign(new Error('Worker RPC timeout'), { code: 'timeout' }))
              }, timeoutMs)
              this.activeRpcTimers.add(timer)
              req.then(
                (val) => {
                  this.activeRpcTimers.delete(timer)
                  if (typeof window !== 'undefined') window.clearTimeout(timer)
                  resolve(val)
                },
                (err) => {
                  this.activeRpcTimers.delete(timer)
                  if (typeof window !== 'undefined') window.clearTimeout(timer)
                  reject(err)
                }
              )
            })
          : await req
      if (this.disposed) {
        return { ok: false, offline: false, code: 'disposed', message: 'Editor disposed' }
      }
      this.latestBridgeSuccessSeq = Math.max(this.latestBridgeSuccessSeq, reqSeq)
      if (!isStale?.()) {
        this.hostUnavailablePermanently = false
        this.setConnectionMode('connected')
      }
      return { ok: true, data: result }
    } catch (err) {
      if (this.disposed) {
        return { ok: false, offline: false, code: 'disposed', message: 'Editor disposed' }
      }
      const errObj = err as { code?: string; message?: string } | null
      const code = typeof errObj?.code === 'string' ? errObj.code : undefined
      const message =
        typeof errObj?.message === 'string' && errObj.message.trim()
          ? errObj.message.trim()
          : String(err)
      const isMissingHost =
        code === 'unavailable' || code === 'unknown_method' || code === 'not_permitted'
      const isTimeout = code === 'timeout'
      const isTransportOffline = isMissingHost || isTimeout
      if (!isConnectionStale()) {
        if (isMissingHost) {
          this.hostUnavailablePermanently = true
          this.setConnectionMode('offline-demo')
        } else if (this.connectionMode === 'connecting' && !this.isLiveMission && isTimeout) {
          this.setConnectionMode('offline-demo')
        }
      }
      return {
        ok: false,
        offline: isTransportOffline,
        code,
        message
      }
    }
  }

  private async callWorker<T>(
    name: string,
    input: Record<string, unknown>,
    timeoutMs?: number
  ): Promise<T | null> {
    const res = await this.callWorkerDetailed<T>(name, input, timeoutMs)
    return res.ok ? res.data : null
  }

  private setConnectionMode(mode: RpcConnectionMode): void {
    if (this.disposed) return
    if (this.connectionMode === mode) return
    this.connectionMode = mode
    this.renderHeader()
  }

  private reconcilePinnedVerdictDrafts(): void {
    const displayDoc = this.getDisplayDoc()
    for (const [branchId, draft] of this.verdictDraftByBranch.entries()) {
      const br = displayDoc.branches.find((b) => b.id === branchId)
      const brief = br?.auditBrief
      const drifted =
        !br ||
        draft.sandboxId !== displayDoc.id ||
        brief?.verifierStatus !== 'dispatched' ||
        (brief?.commitSha ?? '') !== draft.commitSha ||
        (brief?.verifierDispatchId ?? '') !== draft.verifierDispatchId
      if (drifted) {
        this.verdictDraftByBranch.delete(branchId)
      }
    }
  }

  private async probeWorkerConnection(): Promise<boolean> {
    if (this.disposed) return false
    const probeId = ++this.probeSeq
    const mountGen = this.docGeneration
    const mountExternalGen = this.externalDocGen
    const startedAsLive = this.isLiveMission
    const liveSeq = startedAsLive ? ++this.syncSeq : 0
    const isStaleProbe = () =>
      this.disposed ||
      this.externalDocGen !== mountExternalGen ||
      this.probeSeq !== probeId ||
      (startedAsLive && (liveSeq < this.latestAppliedSyncSeq || !this.isLiveMission))
    const stateResDetailed = await this.callWorkerDetailed<{
      state?: { activeSandboxId: string | null; sandboxes: CogniVeinDocument[] }
      bots?: BotInfo[]
      verifiedAuditBranches?: Record<string, boolean>
      migrationSkippedDueToQuota?: boolean
      fileBaselines?: Record<string, HostFileBaselineIds>
      liveMeta?: LiveSyncMeta
    }>('cognivein.state.get', {}, 2500, isStaleProbe)

    if (isStaleProbe()) return false
    if (!stateResDetailed.ok) {
      if (startedAsLive) {
        this.latestAppliedSyncSeq = liveSeq
        this.liveSyncStatus = stateResDetailed.code === 'timeout' ? 'timeout' : 'error'
        this.liveSyncError = stateResDetailed.message
        this.renderAll()
      }
      return false
    }
    const stateRes = stateResDetailed.data

    if (stateRes) {
      if (Array.isArray(stateRes.bots) && stateRes.bots.length > 0) {
        this.bots = stateRes.bots
      } else {
        void this.refreshBotsSilently()
      }
      if (stateRes.verifiedAuditBranches) {
        this.verifiedAuditBranches = { ...stateRes.verifiedAuditBranches }
      }
      // Strictly exclude read-only live mirrors when looking up a manual document in Host state.
      const hostSb =
        stateRes.state?.sandboxes?.find((s) =>
          this.isLiveMission
            ? s.id === this.doc.id && isLiveMissionDocument(s)
            : s.id === this.doc.id && !isLiveMissionDocument(s)
        ) ?? null
      this.hostFileBaselineIds = hostSb ? stateRes.fileBaselines?.[hostSb.id] : undefined
      this.hostSyncedOnce = true
      this.hostTrustedSandbox = hostSb
        ? (JSON.parse(JSON.stringify(hostSb)) as CogniVeinDocument)
        : null
      if (hostSb) {
        this.lastConfirmedHostDoc = buildInitialConfirmedHostBaseline(
          hostSb,
          this.doc,
          this.hostFileBaselineIds
        )
      }

      // Malformed file recovery protection: NEVER auto-call syncDoc or session.change until user confirms!
      if (this.recoveryPending) {
        this.renderAll()
        return true
      }

      // Read-only document or read-only live mission mirror: never write back via syncDoc or session.change!
      if (this.sync.readOnly || this.isLiveMission) {
        if (startedAsLive && this.isLiveMission && stateRes.state?.sandboxes && !isStaleProbe()) {
          this.latestAppliedSyncSeq = liveSeq
          this.applyLiveMissionsPayload(stateRes.state.sandboxes, stateRes.liveMeta)
        }
        this.reconcilePinnedVerdictDrafts()
        this.reconcileSelection()
        this.renderAll()
        return true
      }

      // Pre-connect quota-safe starter migration: NEVER expand demo gates before state.get confirms
      // quota, AND preserve any real pre-connect user edits (e.g. rebinding workspacePath while
      // state.get was still in flight) across display, working copy, session, and disk!
      const hasPreConnectLocalChange =
        this.docGeneration !== mountGen ||
        (this.hasPendingManualSync && this.pendingManualSyncExternalGen === mountExternalGen)
      const allowStarterMigration = stateRes.migrationSkippedDueToQuota !== true
      const migratedCandidate = this.sync.confirmStarterMigration(allowStarterMigration)
      let baseLocal = this.doc
      if (
        !hasPreConnectLocalChange &&
        allowStarterMigration &&
        migratedCandidate &&
        migratedCandidate.id === this.doc.id
      ) {
        baseLocal = migratedCandidate
        this.doc = JSON.parse(JSON.stringify(migratedCandidate)) as CogniVeinDocument
      }

      // Build initial sync payload without pushing locally backfilled demo data onto host locked/merged branches,
      // while preserving exact original disk IDs so host NEVER writes host-replaced unflushed items into
      // GATE_META_KEY file baseline until `session.flush()` actually succeeds.
      const sentGen = this.docGeneration
      const sentManualVersion = this.manualEditVersion
      if (
        this.syncInFlightExternalGen === mountExternalGen &&
        this.syncInFlightVersion === sentManualVersion &&
        this.syncInFlightPromise
      ) {
        return await this.syncInFlightPromise
      }

      const originalDiskDoc = JSON.parse(JSON.stringify(baseLocal)) as CogniVeinDocument
      const outgoing = JSON.parse(JSON.stringify(baseLocal)) as CogniVeinDocument
      let replacedBranchFromHost = false
      if (hostSb) {
        const hostBrById = new Map(hostSb.branches.map((b) => [b.id, b]))
        outgoing.branches = outgoing.branches.map((br) => {
          const hostBr = hostBrById.get(br.id)
          if (
            hostBr &&
            (hostBr.decision ||
              hostBr.status === 'locked' ||
              hostBr.status === 'merged' ||
              hostBr.status === 'abandoned')
          ) {
            if (canonicalJson(br) !== canonicalJson(hostBr)) {
              replacedBranchFromHost = true
            }
            return JSON.parse(JSON.stringify(hostBr)) as BranchNode
          }
          if (
            hostBr &&
            !hostBr.decision &&
            br.decision &&
            br.decision.lockedAt < hostBr.updatedAt
          ) {
            replacedBranchFromHost = true
            const reopened = JSON.parse(JSON.stringify(br)) as BranchNode
            delete reopened.decision
            reopened.status = hostBr.status
            return reopened
          }
          return br
        })
      }

      const wasDirtyBeforeInitialSync = this.sync.isDirty()
      const deferBaselineConfirm = wasDirtyBeforeInitialSync || replacedBranchFromHost
      const attemptSeq = ++this.syncAttemptSeq
      const runInitialSync = async (): Promise<boolean> => {
        try {
          const syncRes = await this.callWorkerDetailed<{ sandbox?: CogniVeinDocument }>(
            'cognivein.sandbox.syncDoc',
            {
              sandbox: outgoing,
              ...(deferBaselineConfirm ? { deferBaselineConfirm: true } : {}),
              ...(!wasDirtyBeforeInitialSync && replacedBranchFromHost
                ? { originalDiskBaseline: originalDiskDoc }
                : {})
            }
          )
          if (this.disposed || this.externalDocGen !== mountExternalGen) return false
          if (syncRes.ok && syncRes.data.sandbox) {
            this.initialSyncFailed = false
            this.initialSyncError = null
            this.lastSyncedManualVersion = Math.max(this.lastSyncedManualVersion, sentManualVersion)
            if (
              this.pendingManualSyncExternalGen === mountExternalGen &&
              this.manualEditVersion === sentManualVersion
            ) {
              this.hasPendingManualSync = false
              this.pendingManualSyncExternalGen = null
            }
            if (deferBaselineConfirm && this.sync.isDirty()) {
              this.pendingBaselineConfirm = true
            }
            this.applyHostSandboxResult(syncRes.data.sandbox, sentGen, {
              skipSessionWriteOnStaleGen: true,
              ...(stateRes.migrationSkippedDueToQuota === true
                ? { skipSessionWriteIfEquivalentTo: baseLocal }
                : {})
            })
            this.renderAll()
            return true
          }
          if (!syncRes.ok && syncRes.offline) {
            this.hasPendingManualSync = true
            this.pendingManualSyncExternalGen = mountExternalGen
            return false
          }
          if (!syncRes.ok && !syncRes.offline) {
            this.initialSyncFailed = true
            this.initialSyncError = this.formatGateRpcError(syncRes.code, syncRes.message)
            this.lastFailedManualVersion = Math.max(this.lastFailedManualVersion, sentManualVersion)
            this.hasPendingManualSync = true
            this.pendingManualSyncExternalGen = mountExternalGen
            this.showWarningBanner(`首次同步宿主失败：${this.initialSyncError}`)
            this.showToast(`同步失败：${this.initialSyncError}`)
            this.reconcilePinnedVerdictDrafts()
            this.renderAll()
            return false
          }
          return false
        } finally {
          if (
            this.syncInFlightExternalGen === mountExternalGen &&
            this.syncInFlightVersion === sentManualVersion &&
            this.syncInFlightAttemptSeq === attemptSeq
          ) {
            this.syncInFlightVersion = null
            this.syncInFlightExternalGen = null
            this.syncInFlightAttemptSeq = null
            this.syncInFlightPromise = null
          }
        }
      }
      const syncPromise = runInitialSync()
      this.syncInFlightExternalGen = mountExternalGen
      this.syncInFlightVersion = sentManualVersion
      this.syncInFlightAttemptSeq = attemptSeq
      this.syncInFlightPromise = syncPromise
      const initialOk = await syncPromise
      if (
        !this.disposed &&
        initialOk &&
        this.externalDocGen === mountExternalGen &&
        this.hasPendingManualSync &&
        this.pendingManualSyncExternalGen === mountExternalGen &&
        this.manualEditVersion > sentManualVersion &&
        this.connectionMode === 'connected' &&
        !this.isWriteLocked
      ) {
        void this.flushPendingManualSync()
      }
      return initialOk
    } else if (this.connectionMode === 'connecting') {
      this.sync.confirmStarterMigration(false)
      this.setConnectionMode('offline-demo')
    }
    this.renderHeader()
    if (this.drawerMode === 'fork') {
      this.renderDrawer()
    }
    return false
  }

  private async confirmFileBaselineToWorker(docOverride?: CogniVeinDocument): Promise<void> {
    if (
      this.disposed ||
      this.connectionMode !== 'connected' ||
      this.isWriteLocked ||
      typeof loft === 'undefined' ||
      !loft.plugin ||
      typeof loft.plugin.request !== 'function'
    ) {
      return
    }
    try {
      const snapshot = JSON.parse(JSON.stringify(docOverride ?? this.doc)) as CogniVeinDocument
      await loft.plugin.request(
        'cognivein.sandbox.confirmFileBaseline' as never,
        { sandbox: snapshot } as never
      )
    } catch {
      // Best-effort baseline confirmation; never alter connectionMode or show user error on legacy bridges
    }
  }

  private async confirmBaselineWhenClean(): Promise<void> {
    if (this.sync.isDirty()) {
      this.pendingBaselineConfirm = true
      return
    }
    await this.confirmFileBaselineToWorker(this.doc)
  }

  private async refreshBotsSilently(): Promise<void> {
    if (this.disposed) return
    const res = await this.callWorker<{ bots: BotInfo[] }>('cognivein.bots.list', {})
    if (!this.disposed && res && Array.isArray(res.bots) && res.bots.length > 0) {
      this.bots = res.bots
    }
  }

  private markManualEditAndSync(): void {
    this.manualEditVersion += 1
    this.hasPendingManualSync = true
    this.pendingManualSyncExternalGen = this.externalDocGen
    this.pendingSaveConfirmationToast = null
    void this.syncDocToWorker()
  }

  private async flushPendingManualSync(opts?: {
    explicitRetry?: boolean
    fromReconnect?: boolean
  }): Promise<boolean> {
    if (this.disposed || this.connectionMode !== 'connected' || this.isWriteLocked) {
      return false
    }
    const startExternalGen = this.externalDocGen
    const currentVersion = this.manualEditVersion

    // Coalesce if a sync for this exact doc & manualEditVersion is already in flight
    if (
      this.syncInFlightExternalGen === startExternalGen &&
      this.syncInFlightVersion === currentVersion &&
      this.syncInFlightPromise
    ) {
      return await this.syncInFlightPromise
    }

    // Serialize concurrent flushPendingManualSync calls on the same document
    if (this.pendingManualSyncFlushPromise) {
      const prevOk = await this.pendingManualSyncFlushPromise
      if (this.externalDocGen !== startExternalGen) return false
      if (prevOk && !this.hasPendingManualSync) return true
      if (!opts?.explicitRetry || this.manualEditVersion <= this.lastFailedManualVersion) {
        return prevOk
      }
    }

    if (!this.hasPendingManualSync || this.pendingManualSyncExternalGen !== startExternalGen) {
      return !this.hasPendingManualSync
    }

    const allowFailedVersionOnce = Boolean(opts?.explicitRetry || opts?.fromReconnect)
    if (!allowFailedVersionOnce && currentVersion <= this.lastFailedManualVersion) {
      return false
    }

    let consumedFailedVersionRetry = false
    const runFlush = async (): Promise<boolean> => {
      let lastOk = false
      while (
        !this.disposed &&
        this.connectionMode === 'connected' &&
        !this.isWriteLocked &&
        this.externalDocGen === startExternalGen &&
        this.hasPendingManualSync &&
        this.pendingManualSyncExternalGen === startExternalGen
      ) {
        const attemptVersion = this.manualEditVersion
        if (attemptVersion <= this.lastFailedManualVersion) {
          if (!allowFailedVersionOnce || consumedFailedVersionRetry) {
            break
          }
          consumedFailedVersionRetry = true
        }
        if (!this.hostSyncedOnce) {
          lastOk = await this.probeWorkerConnection()
        } else {
          lastOk = await this.syncDocToWorker({ explicitRetry: Boolean(opts?.explicitRetry) })
        }
        if (
          this.externalDocGen !== startExternalGen ||
          !this.hasPendingManualSync ||
          this.pendingManualSyncExternalGen !== startExternalGen
        ) {
          break
        }
        // Bounded failure: stop immediately unless a genuine NEW user edit bumped manualEditVersion
        if (!lastOk && this.manualEditVersion === attemptVersion) {
          break
        }
        if (this.manualEditVersion === attemptVersion) {
          break
        }
      }
      return lastOk && this.externalDocGen === startExternalGen && !this.hasPendingManualSync
    }

    const flushPromise = runFlush().finally(() => {
      if (this.pendingManualSyncFlushPromise === flushPromise) {
        this.pendingManualSyncFlushPromise = null
      }
    })
    this.pendingManualSyncFlushPromise = flushPromise
    return await flushPromise
  }

  private async syncDocToWorker(opts?: { explicitRetry?: boolean }): Promise<boolean> {
    if (this.disposed || this.recoveryPending || this.sync.readOnly || this.isLiveMission) {
      return false
    }
    if (this.connectionMode !== 'connected') {
      this.hasPendingManualSync = true
      this.pendingManualSyncExternalGen = this.externalDocGen
      return false
    }
    const sentExternalGen = this.externalDocGen
    const targetVersion = this.manualEditVersion

    if (
      this.syncInFlightExternalGen === sentExternalGen &&
      this.syncInFlightVersion === targetVersion &&
      this.syncInFlightPromise
    ) {
      return await this.syncInFlightPromise
    }

    if (this.syncInFlightExternalGen === sentExternalGen && this.syncInFlightPromise) {
      await this.syncInFlightPromise
      if (
        this.externalDocGen !== sentExternalGen ||
        this.recoveryPending ||
        this.sync.readOnly ||
        this.isLiveMission
      ) {
        return false
      }
      if (this.connectionMode !== 'connected') {
        this.hasPendingManualSync = true
        this.pendingManualSyncExternalGen = sentExternalGen
        return false
      }
      const latestVersion = this.manualEditVersion
      if (
        this.syncInFlightExternalGen === sentExternalGen &&
        this.syncInFlightVersion === latestVersion &&
        this.syncInFlightPromise
      ) {
        return await this.syncInFlightPromise
      }
      if (
        latestVersion <= this.lastSyncedManualVersion &&
        !this.hasPendingManualSync &&
        !opts?.explicitRetry
      ) {
        return true
      }
    }

    const sentGen = this.docGeneration
    const sentManualVersion = this.manualEditVersion
    const attemptSeq = ++this.syncAttemptSeq
    const sentSnapshot = JSON.parse(JSON.stringify(this.doc)) as CogniVeinDocument
    const deferBaselineConfirm = this.sync.isDirty()

    const runSync = async (): Promise<boolean> => {
      try {
        const syncRes = await this.callWorkerDetailed<{ sandbox?: CogniVeinDocument }>(
          'cognivein.sandbox.syncDoc',
          {
            sandbox: sentSnapshot,
            ...(deferBaselineConfirm ? { deferBaselineConfirm: true } : {})
          }
        )
        if (this.disposed || this.externalDocGen !== sentExternalGen) return false
        if (syncRes.ok && syncRes.data.sandbox) {
          this.initialSyncFailed = false
          this.initialSyncError = null
          this.externalReplaceAwaitingHostConfirm = false
          this.lastSyncedManualVersion = Math.max(this.lastSyncedManualVersion, sentManualVersion)
          if (
            this.pendingManualSyncExternalGen === sentExternalGen &&
            this.manualEditVersion === sentManualVersion
          ) {
            this.hasPendingManualSync = false
            this.pendingManualSyncExternalGen = null
          }
          if (deferBaselineConfirm && this.sync.isDirty()) {
            this.pendingBaselineConfirm = true
          }
          this.applyHostSandboxResult(syncRes.data.sandbox, sentGen, {
            skipSessionWriteOnStaleGen: true
          })
          this.renderAll()
          return true
        }
        if (!syncRes.ok && syncRes.offline) {
          if (this.pendingSaveConfirmationToast?.externalDocGen === sentExternalGen) {
            this.pendingSaveConfirmationToast = null
          }
          this.hasPendingManualSync = true
          this.pendingManualSyncExternalGen = sentExternalGen
          return false
        }
        if (!syncRes.ok && !syncRes.offline) {
          if (this.pendingSaveConfirmationToast?.externalDocGen === sentExternalGen) {
            this.pendingSaveConfirmationToast = null
          }
          this.lastFailedManualVersion = Math.max(this.lastFailedManualVersion, sentManualVersion)
          this.hasPendingManualSync = true
          this.pendingManualSyncExternalGen = sentExternalGen
          const formatted = this.formatGateRpcError(syncRes.code, syncRes.message)
          this.showWarningBanner(`同步宿主失败：${formatted}`)
          this.showToast(formatted)
          void this.refreshHostTrustedState(false)
          return false
        }
        return false
      } finally {
        if (
          this.syncInFlightExternalGen === sentExternalGen &&
          this.syncInFlightVersion === sentManualVersion &&
          this.syncInFlightAttemptSeq === attemptSeq
        ) {
          this.syncInFlightVersion = null
          this.syncInFlightExternalGen = null
          this.syncInFlightAttemptSeq = null
          this.syncInFlightPromise = null
        }
      }
    }

    const syncPromise = runSync()
    this.syncInFlightExternalGen = sentExternalGen
    this.syncInFlightVersion = sentManualVersion
    this.syncInFlightAttemptSeq = attemptSeq
    this.syncInFlightPromise = syncPromise
    return await syncPromise
  }

  private reconcileSelection(): void {
    if (!this.selection) return
    if (
      this.selection.kind === 'main' &&
      !this.doc.mainNodes.some((n) => n.id === this.selection!.id)
    ) {
      this.selection = null
    } else if (
      this.selection.kind === 'branch' &&
      !this.doc.branches.some((b) => b.id === this.selection!.id)
    ) {
      this.selection = null
    }
  }

  private showToast(message: string): void {
    if (this.disposed) return
    this.toastEl.textContent = message
    this.toastEl.classList.add('is-visible')
    if (this.toastTimer !== null) {
      window.clearTimeout(this.toastTimer)
    }
    this.toastTimer = window.setTimeout(() => {
      this.toastTimer = null
      if (this.disposed) return
      this.toastEl.classList.remove('is-visible')
    }, 2600)
  }

  private stripVolatileLiveSyncFields(doc: CogniVeinDocument): CogniVeinDocument {
    const normalized = normalizeDocument(doc)
    if (!normalized.liveMission) return normalized
    return {
      ...normalized,
      liveMission: {
        ...normalized.liveMission,
        syncedAt: 0
      }
    }
  }

  private applyLiveMissionsPayload(
    sandboxes: readonly CogniVeinDocument[],
    liveMeta?: LiveSyncMeta
  ): { found: boolean; changed: boolean } {
    if (!this.isLiveMission) {
      return { found: false, changed: false }
    }
    this.allHostSandboxes = sandboxes.map((s) => normalizeDocument(s))
    this.liveMissionsList = this.allHostSandboxes.filter((s) => isLiveMissionDocument(s))
    if (liveMeta !== undefined) {
      this.liveMeta = liveMeta
    }
    const currentItemNum = this.doc.liveMission?.itemNumber
    const currentIdentityConflict = Boolean(
      this.liveMissionIdentityConflict ||
      (this.doc.liveMission?.identityConflict === true && !this.doc.liveMission?.itemUid?.trim())
    )
    const expectedUid = currentIdentityConflict
      ? undefined
      : (this.pinnedLiveItemUid ??
        (this.doc.liveMission?.itemUid?.trim() ||
          this.doc.liveMission?.unverifiedExpectedUid?.trim() ||
          undefined))
    const currentUnverified = Boolean(
      (this.doc.liveMission?.identityUnverified || currentIdentityConflict) &&
      !this.doc.liveMission?.itemUid?.trim()
    )
    let uidMismatchDetected = false
    let uidUnverifiableDetected = false
    const fresh = this.liveMissionsList.find((s) => {
      const sameIdOrNumber =
        s.id === this.doc.id ||
        (currentItemNum !== undefined && s.liveMission?.itemNumber === currentItemNum)
      if (!sameIdOrNumber) return false
      if (currentIdentityConflict) {
        uidMismatchDetected = true
        return false
      }
      const incomingUid = s.liveMission?.itemUid?.trim() || undefined
      if (expectedUid || currentUnverified) {
        if (!incomingUid) {
          uidUnverifiableDetected = true
          return false
        }
        if (expectedUid && incomingUid !== expectedUid) {
          uidMismatchDetected = true
          return false
        }
      }
      return true
    })
    if (!fresh) {
      if (currentIdentityConflict) {
        this.liveSyncStatus = 'removed'
        this.liveSyncError =
          '检测到同编号历史实时任务镜像身份冲突，已禁用另存，请重新打开目标任务镜像'
      } else if (uidMismatchDetected) {
        this.liveSyncStatus = 'removed'
        this.liveSyncError = '当前文件对应的实时任务身份已变更（UID 不匹配）'
      } else if (uidUnverifiableDetected) {
        this.liveSyncStatus = 'removed'
        this.liveSyncError = '当前实时任务缺少 UID，无法核验与快照身份是否一致（已禁用另存）'
      } else if (liveMeta?.error) {
        this.liveSyncStatus = 'error'
        this.liveSyncError = liveMeta.error
      } else {
        this.liveSyncStatus = 'removed'
        this.liveSyncError = null
      }
      return { found: false, changed: false }
    }
    this.liveSyncStatus = 'synced'
    this.liveSyncError = liveMeta?.error ?? null
    const freshUid = fresh.liveMission?.itemUid?.trim() || undefined
    if (freshUid && !this.pinnedLiveItemUid) {
      this.pinnedLiveItemUid = freshUid
    }
    if (
      canonicalJson(this.stripVolatileLiveSyncFields(fresh)) ===
      canonicalJson(this.stripVolatileLiveSyncFields(this.doc))
    ) {
      if (this.doc.liveMission && fresh.liveMission) {
        this.doc.liveMission.syncedAt = fresh.liveMission.syncedAt
      }
      return { found: true, changed: false }
    }
    this.doc = fresh
    this.reconcileSelection()
    return { found: true, changed: true }
  }

  private startLivePolling(): void {
    if (this.disposed || this.livePollTimer !== null || this.livePollIntervalMs <= 0) return
    if (typeof window === 'undefined' || typeof window.setInterval !== 'function') return
    this.livePollTimer = window.setInterval(() => {
      if (!this.disposed && this.isLiveMission) {
        void this.pollLiveMissionState()
      }
    }, this.livePollIntervalMs)
  }

  private stopLivePolling(): void {
    if (this.livePollTimer !== null && typeof window !== 'undefined') {
      window.clearInterval(this.livePollTimer)
      this.livePollTimer = null
    }
  }

  public async pollLiveMissionState(opts?: { fromPush?: boolean }): Promise<void> {
    if (this.disposed || !this.isLiveMission || !this.hasHostPluginBridge()) return
    const seq = ++this.syncSeq
    const startGen = this.docGeneration
    const isStale = () =>
      this.disposed ||
      seq < this.latestAppliedSyncSeq ||
      this.docGeneration !== startGen ||
      !this.isLiveMission
    const res = opts?.fromPush
      ? await this.callWorkerDetailed<{
          state?: { activeSandboxId: string | null; sandboxes: CogniVeinDocument[] }
          liveMeta?: LiveSyncMeta
        }>('cognivein.state.get', {}, this.livePollTimeoutMs, isStale)
      : await this.callWorkerDetailed<{
          state?: { activeSandboxId: string | null; sandboxes: CogniVeinDocument[] }
          liveMeta?: LiveSyncMeta
        }>('cognivein.refreshLiveMissions', { force: false }, this.livePollTimeoutMs, isStale)

    if (isStale()) return
    if (!res.ok) {
      this.latestAppliedSyncSeq = seq
      this.liveSyncStatus = res.code === 'timeout' ? 'timeout' : 'error'
      this.liveSyncError = res.message
      this.renderLiveBanner()
      return
    }
    if (!res.data.state?.sandboxes) return
    this.latestAppliedSyncSeq = seq
    const applied = this.applyLiveMissionsPayload(res.data.state.sandboxes, res.data.liveMeta)
    if (applied.changed) {
      // Preserve current pan/zoom and selected branch smoothly on live refresh
      this.renderAll()
    } else {
      this.renderLiveBanner()
    }
  }

  private async handleRefreshLiveMission(): Promise<void> {
    if (this.disposed || this.liveRefreshBusy || !this.hasHostPluginBridge()) return
    const seq = ++this.syncSeq
    const startGen = this.docGeneration
    const isStale = () =>
      this.disposed ||
      seq < this.latestAppliedSyncSeq ||
      this.docGeneration !== startGen ||
      !this.isLiveMission
    this.liveRefreshBusy = true
    this.renderLiveBanner()
    try {
      const res = await this.callWorkerDetailed<{
        state?: { sandboxes: CogniVeinDocument[] }
        liveMeta?: LiveSyncMeta
      }>('cognivein.refreshLiveMissions', { force: true }, this.liveRefreshTimeoutMs, isStale)
      if (isStale()) return
      if (res.ok && res.data.state?.sandboxes) {
        this.latestAppliedSyncSeq = seq
        const applied = this.applyLiveMissionsPayload(res.data.state.sandboxes, res.data.liveMeta)
        this.renderAll()
        if (!applied.found && this.liveSyncStatus === 'removed') {
          this.showToast(this.liveSyncError || '任务已结束或移出活跃列表，当前展示上次快照')
        } else if (res.data.liveMeta?.error) {
          this.showToast(`实时同步受限：${res.data.liveMeta.error}`)
        } else {
          this.showToast('已刷新实时任务状态')
        }
      } else if (!res.ok) {
        this.latestAppliedSyncSeq = seq
        this.liveSyncStatus = res.code === 'timeout' ? 'timeout' : 'error'
        this.liveSyncError = res.message
        this.showToast(
          res.code === 'timeout'
            ? '连接超时，保留上次快照，可点击「立即刷新」重试'
            : `刷新失败：${res.message}`
        )
      }
    } finally {
      this.liveRefreshBusy = false
      this.renderLiveBanner()
    }
  }

  private async handlePromoteLiveMission(): Promise<void> {
    if (this.disposed || this.liveRefreshBusy || !this.hasHostPluginBridge()) return
    const unverifiedIdentity = Boolean(
      this.liveMissionIdentityConflict ||
      ((this.doc.liveMission?.identityUnverified || this.doc.liveMission?.identityConflict) &&
        !this.doc.liveMission?.itemUid?.trim())
    )
    if (this.liveSyncStatus === 'removed' || unverifiedIdentity) {
      this.showToast(
        this.liveSyncError || '该实时任务已结束、移出活跃列表或身份无法核验，无法另存为可编辑沙盘'
      )
      return
    }
    this.liveRefreshBusy = true
    this.renderLiveBanner()
    try {
      const expectedItemUid =
        this.pinnedLiveItemUid ??
        (this.doc.liveMission?.itemUid?.trim() ||
          this.doc.liveMission?.unverifiedExpectedUid?.trim() ||
          undefined)
      const res = await this.callWorkerDetailed<{
        ok?: boolean
        sandbox?: CogniVeinDocument
        opened?: boolean
        openError?: string
        pathPersistWarning?: string
        error?: string
      }>(
        'cognivein.promoteLiveMission',
        {
          sandboxId: this.doc.id,
          ...(expectedItemUid ? { expectedItemUid } : {})
        },
        6000
      )
      if (!res.ok) {
        this.showToast(`另存失败：${res.message}`)
        return
      }
      if (res.data.ok === false) {
        this.showToast(`另存失败：${res.data.error || '无法另存实时任务'}`)
        return
      }
      if (res.data.sandbox) {
        const promoted = res.data.sandbox
        const persistWarning = res.data.pathPersistWarning || res.data.openError
        if (res.data.opened === false) {
          this.showToast(
            `已另存为本地沙盘「${promoted.title}」，但打开新文件失败：${res.data.openError || '无法打开编辑器'}`
          )
        } else if (res.data.opened === true && persistWarning) {
          this.showToast(`已另存为可编辑沙盘「${promoted.title}」（提示：${persistWarning}）`)
        } else if (res.data.opened === true) {
          this.showToast(`已另存为可编辑沙盘「${promoted.title}」`)
        } else {
          const openRes = await this.callWorkerDetailed<{ opened?: boolean; error?: string }>(
            'cognivein.sandbox.openInEditor',
            { sandboxId: promoted.id },
            6000
          )
          if (!openRes.ok || openRes.data.opened === false || Boolean(openRes.data.error)) {
            const errMsg = !openRes.ok ? openRes.message : openRes.data.error || '无法打开编辑器'
            this.showToast(`已另存为本地沙盘「${promoted.title}」，但打开新文件失败：${errMsg}`)
          } else {
            this.showToast(`已另存为可编辑沙盘「${promoted.title}」`)
          }
        }
      }
    } finally {
      this.liveRefreshBusy = false
      this.renderLiveBanner()
    }
  }

  private syncLiveSwitcherSelection(): void {
    if (!this.liveSwitcherEl) return
    const expectedValue = this.liveSyncStatus === 'removed' ? '' : this.doc.id
    if (this.liveSwitcherEl.value !== expectedValue) {
      this.liveSwitcherEl.value = expectedValue
    }
  }

  private isCurrentLiveMirrorUnboundOrConflicted(): boolean {
    if (!this.isLiveMission) return false
    return Boolean(
      this.liveSyncStatus === 'removed' ||
      this.liveMissionIdentityConflict ||
      ((this.doc.liveMission?.identityConflict || this.doc.liveMission?.identityUnverified) &&
        !this.doc.liveMission?.itemUid?.trim())
    )
  }

  private async handleSwitchLiveMission(targetSandboxId: string): Promise<void> {
    if (this.disposed) return
    if (!targetSandboxId) return
    if (targetSandboxId === this.doc.id && !this.isCurrentLiveMirrorUnboundOrConflicted()) return
    const startDocGen = this.docGeneration
    const seq = ++this.syncSeq
    this.latestAppliedSyncSeq = seq
    this.liveSwitchInFlightSeq = seq
    let failed = false
    try {
      const res = await this.callWorkerDetailed<{ opened?: boolean; error?: string }>(
        'cognivein.sandbox.openInEditor',
        { sandboxId: targetSandboxId },
        6000
      )
      if (this.disposed) return
      if (!res.ok) {
        failed = true
        this.showToast(`切换失败：${res.message}`)
      } else if (res.data.opened === false) {
        failed = true
        if (res.data.error) this.showToast(res.data.error)
      }
    } catch (e) {
      if (this.disposed) return
      failed = true
      this.showToast(`切换失败：${e instanceof Error ? e.message : String(e)}`)
    } finally {
      if (this.liveSwitchInFlightSeq === seq) {
        this.liveSwitchInFlightSeq = null
      }
    }
    if (
      !this.disposed &&
      failed &&
      this.docGeneration === startDocGen &&
      this.latestAppliedSyncSeq === seq
    ) {
      this.syncLiveSwitcherSelection()
    }
  }

  private renderAll(): void {
    if (this.disposed) return
    this.renderHeader()
    this.renderLiveBanner()
    this.renderLegend()
    this.renderDrawer()
    this.renderCanvas()
  }

  private renderLiveBanner(): void {
    if (this.disposed || !this.liveBannerEl) return
    if (!this.isLiveMission) {
      this.liveBannerEl.style.display = 'none'
      return
    }
    if (!this.liveBannerLeftEl || !this.liveBannerRightEl) {
      clearNode(this.liveBannerEl)
      this.liveBannerLeftEl = el('div', 'cv-live-banner-left')
      this.liveBannerRightEl = el('div', 'cv-live-banner-right')
      this.liveSwitcherHostEl = el('div', 'cv-live-switcher-host')
      this.liveBannerActionsEl = el('div', 'cv-live-banner-actions')
      this.liveBannerRightEl.append(this.liveSwitcherHostEl, this.liveBannerActionsEl)
      this.liveBannerEl.append(this.liveBannerLeftEl, this.liveBannerRightEl)
    }
    this.liveBannerEl.style.display = 'flex'

    const lm = this.doc.liveMission
    const statusLabel = lm ? LIVE_MISSION_STATUS_LABELS[lm.itemStatus] : '进行中'
    const syncTime = lm ? formatTimeShort(lm.syncedAt) : formatTimeShort(this.doc.updatedAt)
    const itemNum = lm ? `#${lm.itemNumber}` : this.doc.id

    const left = this.liveBannerLeftEl
    clearNode(left)
    if (this.liveSyncStatus === 'removed') {
      const badge = el(
        'span',
        'cv-live-banner-pill cv-live-banner-pill--removed',
        '任务已结束或移出活跃列表（上次快照）'
      )
      badge.setAttribute('data-testid', 'live-banner-status')
      left.appendChild(badge)
      left.appendChild(
        el(
          'span',
          'cv-live-banner-note',
          this.liveSyncError
            ? `Item ${itemNum} · ${this.liveSyncError}`
            : `Item ${itemNum} · 上次更新于 ${syncTime}`
        )
      )
    } else if (this.liveSyncStatus === 'timeout') {
      const badge = el(
        'span',
        'cv-live-banner-pill cv-live-banner-pill--warning',
        '连接超时，保留上次快照 · 可重试'
      )
      badge.setAttribute('data-testid', 'live-banner-status')
      left.appendChild(badge)
      left.appendChild(
        el(
          'span',
          'cv-live-banner-note',
          this.liveSyncError
            ? `Item ${itemNum} · ${this.liveSyncError}`
            : `Item ${itemNum} · 上次更新于 ${syncTime}`
        )
      )
    } else if (this.liveSyncStatus === 'error') {
      const badge = el(
        'span',
        'cv-live-banner-pill cv-live-banner-pill--warning',
        '同步失败，保留上次快照 · 可重试'
      )
      badge.setAttribute('data-testid', 'live-banner-status')
      left.appendChild(badge)
      left.appendChild(
        el(
          'span',
          'cv-live-banner-note',
          this.liveSyncError
            ? `Item ${itemNum} · ${this.liveSyncError}`
            : `Item ${itemNum} · 上次更新于 ${syncTime}`
        )
      )
    } else {
      const badge = el(
        'span',
        `cv-live-banner-pill cv-live-banner-pill--${lm?.itemStatus ?? 'in_progress'}`,
        `实时同步中 · Item ${itemNum} · ${statusLabel} · 更新于 ${syncTime}`
      )
      badge.setAttribute('data-testid', 'live-banner-status')
      left.appendChild(badge)

      if (lm && lm.activeWorkersCount > 0) {
        left.appendChild(
          el('span', 'cv-pill cv-pill--online', `⚡ ${lm.activeWorkersCount} 运行中`)
        )
      }
      if (this.liveMeta?.error) {
        left.appendChild(el('span', 'cv-live-banner-note', `同步受限：${this.liveMeta.error}`))
      } else if (lm?.itemStatus === 'needs_you' && lm.questionGist) {
        left.appendChild(el('span', 'cv-live-banner-note', `待拍板：${lm.questionGist}`))
      } else if (lm?.itemStatus === 'waiting' && lm.waitText) {
        left.appendChild(el('span', 'cv-live-banner-note', `等待：${lm.waitText}`))
      }
    }

    if (this.liveMeta?.truncated || this.liveMeta?.worktreesTruncated) {
      const truncMsg =
        this.liveMeta.truncated && this.liveMeta.worktreesTruncated
          ? '部分任务与工作区已截断'
          : this.liveMeta.truncated
            ? '任务列表已截断'
            : '工作区列表已截断'
      const truncBadge = el('span', 'cv-live-banner-pill cv-live-banner-pill--truncated', truncMsg)
      truncBadge.setAttribute('data-testid', 'live-truncated-badge')
      left.appendChild(truncBadge)
    }

    const otherLive = this.liveMissionsList.filter((m) => m.id !== this.doc.id)
    const otherLocal = this.allHostSandboxes.filter(
      (s) => s.status === 'active' && !isLiveMissionDocument(s) && s.id !== this.doc.id
    )
    const hasRecoverableSameIdLive =
      this.isCurrentLiveMirrorUnboundOrConflicted() &&
      this.liveMissionsList.some((m) => m.id === this.doc.id)
    const switcherHost = this.liveSwitcherHostEl!
    if (otherLive.length > 0 || otherLocal.length > 0 || hasRecoverableSameIdLive) {
      const switcherSignature = JSON.stringify({
        removed: this.liveSyncStatus === 'removed',
        docId: this.doc.id,
        docTitle: this.doc.title,
        live: this.liveMissionsList.map((m) => [m.id, m.title]),
        local: otherLocal.map((s) => [s.id, s.title])
      })
      if (!this.liveSwitcherEl || switcherSignature !== this.liveSwitcherSignature) {
        clearNode(switcherHost)
        const switcher = el('select', 'cv-select cv-live-switcher')
        switcher.setAttribute('data-testid', 'editor-live-switcher')
        switcher.setAttribute('aria-label', '切换任务或沙盘')
        if (this.liveSyncStatus === 'removed') {
          const curOpt = el('option', undefined, `${this.doc.title}（已移出）`)
          curOpt.value = ''
          curOpt.selected = true
          switcher.appendChild(curOpt)
        }
        if (this.liveMissionsList.length > 0) {
          const liveGroup = el('optgroup')
          liveGroup.label = '活跃实时任务'
          for (const m of this.liveMissionsList) {
            const opt = el('option', undefined, m.title)
            opt.value = m.id
            if (this.liveSyncStatus !== 'removed' && m.id === this.doc.id) opt.selected = true
            liveGroup.appendChild(opt)
          }
          switcher.appendChild(liveGroup)
        }
        if (otherLocal.length > 0) {
          const localGroup = el('optgroup')
          localGroup.label = '本地沙盘'
          for (const s of otherLocal) {
            const opt = el('option', undefined, s.title)
            opt.value = s.id
            localGroup.appendChild(opt)
          }
          switcher.appendChild(localGroup)
        }
        switcher.addEventListener('change', () => {
          if (switcher.value) void this.handleSwitchLiveMission(switcher.value)
        })
        this.liveSwitcherEl = switcher
        this.liveSwitcherSignature = switcherSignature
        switcherHost.appendChild(switcher)
      } else if (this.liveSwitchInFlightSeq === null) {
        this.syncLiveSwitcherSelection()
      }
      switcherHost.style.display = ''
    } else {
      clearNode(switcherHost)
      switcherHost.style.display = 'none'
      this.liveSwitcherEl = null
      this.liveSwitcherSignature = ''
    }

    const actionsHost = this.liveBannerActionsEl!
    clearNode(actionsHost)
    const hostAvailable = this.hasHostPluginBridge()
    const refreshBtn = el(
      'button',
      'cv-btn cv-btn--sm',
      this.liveRefreshBusy ? '同步中…' : '↻ 立即刷新'
    )
    refreshBtn.type = 'button'
    refreshBtn.setAttribute('data-action', 'refresh-live-mission')
    refreshBtn.disabled = this.liveRefreshBusy || !hostAvailable
    refreshBtn.addEventListener('click', () => void this.handleRefreshLiveMission())

    const promoteBtn = el('button', 'cv-btn cv-btn--teal cv-btn--sm', '另存为可编辑沙盘')
    promoteBtn.type = 'button'
    promoteBtn.setAttribute('data-action', 'promote-live-mission')
    const identityBlocked = Boolean(
      this.liveMissionIdentityConflict ||
      ((this.doc.liveMission?.identityUnverified || this.doc.liveMission?.identityConflict) &&
        !this.doc.liveMission?.itemUid?.trim())
    )
    promoteBtn.disabled =
      this.liveRefreshBusy || !hostAvailable || this.liveSyncStatus === 'removed' || identityBlocked
    if (this.liveSyncStatus === 'removed' || identityBlocked) {
      promoteBtn.title =
        this.liveSyncError || '实时任务已结束、移出活跃列表或身份冲突，无法另存为可编辑沙盘'
    }
    promoteBtn.addEventListener('click', () => void this.handlePromoteLiveMission())

    actionsHost.append(refreshBtn, promoteBtn)
  }

  private renderHeader(): void {
    if (this.disposed) return
    this.titleEl.textContent = this.doc.title || '未命名智脉沙盘'

    clearNode(this.statusPillEl)
    this.statusPillEl.className =
      this.doc.status === 'archived' ? 'cv-pill cv-pill--archived' : 'cv-pill cv-pill--active'
    this.statusPillEl.append(
      el('span', 'cv-pill-dot'),
      el('span', undefined, this.doc.status === 'archived' ? '已归档' : '主线进行中')
    )

    clearNode(this.connPillEl)
    if (this.initialSyncFailed) {
      this.connPillEl.className = 'cv-pill cv-pill--offline'
      this.connPillEl.title = this.initialSyncError || '宿主同步失败'
      this.connPillEl.append(el('span', 'cv-pill-dot'), el('span', undefined, '宿主同步失败'))
    } else if (this.connectionMode === 'connected') {
      this.connPillEl.className = 'cv-pill cv-pill--online'
      this.connPillEl.title = ''
      this.connPillEl.append(el('span', 'cv-pill-dot'), el('span', undefined, 'Worker 已联动'))
    } else if (this.connectionMode === 'offline-demo') {
      this.connPillEl.className = 'cv-pill cv-pill--offline'
      this.connPillEl.title = ''
      this.connPillEl.append(el('span', 'cv-pill-dot'), el('span', undefined, '本地沙盘模式'))
    } else {
      this.connPillEl.className = 'cv-pill cv-pill--readonly'
      this.connPillEl.title = ''
      this.connPillEl.append(el('span', 'cv-pill-dot'), el('span', undefined, '连接中'))
    }

    const showReadOnly = this.sync.readOnly || this.isLiveMission
    this.readOnlyPillEl.textContent = this.isLiveMission ? '实时只读' : '只读'
    this.readOnlyPillEl.style.display = showReadOnly ? 'inline-flex' : 'none'

    const hideEditControls = this.isLiveMission
    if (this.addMainBtn) this.addMainBtn.style.display = hideEditControls ? 'none' : ''
    if (this.forkBtn) this.forkBtn.style.display = hideEditControls ? 'none' : ''
    if (this.archiveBtn) this.archiveBtn.style.display = hideEditControls ? 'none' : ''
  }

  private renderLegend(): void {
    if (this.disposed) return
    clearNode(this.legendEl)
    const addItem = (swatch: HTMLElement, label: string) => {
      const item = el('span', 'cv-legend-item')
      item.append(swatch, el('span', undefined, label))
      this.legendEl.appendChild(item)
    }

    const sDiscussing = el('span', 'cv-legend-swatch')
    sDiscussing.style.background = '#F59E0B'
    addItem(sDiscussing, '深聊中')

    const sLocked = el('span', 'cv-legend-swatch')
    sLocked.style.background = '#10B981'
    addItem(sLocked, '🔒 已拍板锁死')

    const sDiamond = el('span', 'cv-legend-diamond')
    addItem(sDiamond, '⤢ 主线合入')

    this.legendEl.appendChild(el('span', 'cv-legend-sep'))

    const displayDoc = this.getDisplayDoc()
    const lockedCount = displayDoc.branches.filter((b) => b.status === 'locked').length
    const mergedCount = displayDoc.branches.filter((b) => b.status === 'merged').length
    const stats = el(
      'span',
      'cv-legend-mono',
      `主线 ${displayDoc.mainNodes.length} · 分支 ${displayDoc.branches.length} · 待合入 ${lockedCount} · 已合入 ${mergedCount}`
    )
    this.legendEl.appendChild(stats)

    const gateSummary = computeSandboxGateSummary(displayDoc)
    if (gateSummary.totalChecked > 0) {
      this.legendEl.appendChild(el('span', 'cv-legend-sep'))
      const gateGroup = el('span', 'cv-legend-gate')
      gateGroup.setAttribute('data-gate-overview', 'true')
      gateGroup.appendChild(el('span', undefined, '门禁'))
      if (gateSummary.pass > 0) {
        gateGroup.appendChild(
          el('span', 'cv-legend-gate-chip cv-legend-gate-chip--pass', `✓ ${gateSummary.pass}`)
        )
      }
      if (gateSummary.fail > 0) {
        gateGroup.appendChild(
          el('span', 'cv-legend-gate-chip cv-legend-gate-chip--fail', `✕ ${gateSummary.fail}`)
        )
      }
      if (gateSummary.halted > 0) {
        gateGroup.appendChild(
          el('span', 'cv-legend-gate-chip cv-legend-gate-chip--blocked', `⛔ ${gateSummary.halted}`)
        )
      }
      if (gateSummary.pass === 0 && gateSummary.fail === 0 && gateSummary.halted === 0) {
        gateGroup.appendChild(el('span', 'cv-legend-mono', `${gateSummary.totalChecked} 已检`))
      }
      this.legendEl.appendChild(gateGroup)
    }

    this.legendEl.appendChild(el('span', 'cv-legend-sep'))
    this.legendEl.appendChild(el('span', undefined, '拖拽 · 缩放 · 0 居中'))
  }

  private renderCanvas(): void {
    if (this.disposed) return
    this.canvas.render(this.getDisplayDoc(), this.selection, this.theme)
  }

  private openForkDrawer(parentId: string | null): void {
    if (this.isLiveMission) {
      this.showToast('当前为实时同步任务（只读），请先另存为可编辑沙盘')
      return
    }
    this.forkParentMainNodeId =
      parentId ?? this.doc.mainNodes[this.doc.mainNodes.length - 1]?.id ?? null
    this.drawerMode = 'fork'
    this.renderDrawer()
  }

  private restoreDrawerScroll(prevScrollTop: number, contextKey: string): void {
    const sameContext = contextKey === this.lastDrawerContextKey
    this.lastDrawerContextKey = contextKey
    if (!this.drawerBodyEl) return
    if (!sameContext) {
      this.drawerBodyEl.scrollTop = 0
      return
    }
    if (prevScrollTop <= 0) return
    const sh = this.drawerBodyEl.scrollHeight
    const ch = this.drawerBodyEl.clientHeight
    if (typeof sh === 'number' && typeof ch === 'number' && sh > 0) {
      this.drawerBodyEl.scrollTop = Math.min(prevScrollTop, Math.max(0, sh - ch))
    } else {
      this.drawerBodyEl.scrollTop = prevScrollTop
    }
  }

  private renderDrawer(): void {
    if (this.disposed) return
    if (this.drawerMode === 'closed') {
      this.drawerEl.classList.add('is-closed')
      this.inspectorToggleBtn.textContent = '检查器'
      return
    }
    const prevScrollTop = this.drawerBodyEl?.scrollTop ?? 0
    this.drawerEl.classList.remove('is-closed')
    this.inspectorToggleBtn.textContent = '收起抽屉'
    clearNode(this.drawerBodyEl)

    if (this.drawerMode === 'new-main') {
      this.drawerKickerEl.textContent = 'MAINLINE · 主线脊柱'
      this.drawerTitleEl.textContent = '添加主线节点'
      this.renderNewMainNodeForm()
      this.restoreDrawerScroll(prevScrollTop, `${this.doc.id}:new-main`)
      return
    }
    if (this.drawerMode === 'fork') {
      this.drawerKickerEl.textContent = 'FORK · 横向分叉'
      this.drawerTitleEl.textContent = '从主线拆出 Bot 深聊分支'
      this.renderForkComposer()
      this.restoreDrawerScroll(prevScrollTop, `${this.doc.id}:fork`)
      return
    }
    if (this.drawerMode === 'archive') {
      this.drawerKickerEl.textContent = 'ARCHIVE VAULT · 归档沉淀'
      this.drawerTitleEl.textContent = '项目归档与 Markdown 导出'
      this.renderArchiveDrawer()
      this.restoreDrawerScroll(prevScrollTop, `${this.doc.id}:archive`)
      return
    }
    if (this.drawerMode === 'overview' || !this.selection) {
      this.drawerKickerEl.textContent = 'SANDBOX · 沙盘总览'
      this.drawerTitleEl.textContent = this.doc.title || '智脉沙盘概览'
      this.renderOverviewDrawer()
      this.restoreDrawerScroll(prevScrollTop, `${this.doc.id}:overview`)
      return
    }
    const displayDoc = this.getDisplayDoc()
    if (this.selection.kind === 'main') {
      const node = displayDoc.mainNodes.find((n) => n.id === this.selection!.id)
      if (!node) {
        this.drawerMode = 'overview'
        this.renderOverviewDrawer()
        this.restoreDrawerScroll(prevScrollTop, `${this.doc.id}:overview`)
        return
      }
      this.drawerKickerEl.textContent = `MAIN NODE · ${MAIN_NODE_KIND_LABELS[node.kind]}`
      this.drawerTitleEl.textContent = node.title
      this.renderMainNodeInspector(node)
      this.restoreDrawerScroll(prevScrollTop, `${this.doc.id}:main:${node.id}`)
      return
    }
    const branch = displayDoc.branches.find((b) => b.id === this.selection!.id)
    if (!branch) {
      this.drawerMode = 'overview'
      this.renderOverviewDrawer()
      this.restoreDrawerScroll(prevScrollTop, `${this.doc.id}:overview`)
      return
    }
    this.drawerKickerEl.textContent = `BRANCH · ${branch.assigneeBot}`
    this.drawerTitleEl.textContent = branch.title
    this.renderBranchInspector(branch)
    this.restoreDrawerScroll(prevScrollTop, `${this.doc.id}:branch:${branch.id}:${this.branchTab}`)
  }

  private renderOverviewDrawer(): void {
    const displayDoc = this.getDisplayDoc()
    const statsGrid = el('div', 'cv-stats-grid')
    const statItems: [string, string][] = [
      [String(displayDoc.mainNodes.length), '主线节点'],
      [String(displayDoc.branches.length), '横向分支'],
      [String(displayDoc.branches.filter((b) => b.status === 'locked').length), '已锁死待合入'],
      [String(displayDoc.branches.filter((b) => b.status === 'merged').length), '已合回主线']
    ]
    for (const [val, label] of statItems) {
      const box = el('div', 'cv-stat-box')
      box.append(el('div', 'cv-stat-value', val), el('div', 'cv-stat-label', label))
      statsGrid.appendChild(box)
    }
    this.drawerBodyEl.appendChild(statsGrid)

    const gateOverview = computeSandboxGateSummary(displayDoc)
    if (gateOverview.totalChecked > 0) {
      const gateSec = el('div', 'cv-section cv-section--card')
      gateSec.appendChild(el('div', 'cv-section-title', '0-Token 门禁与熔断总览'))
      const row = el('div', 'cv-row')
      row.append(
        el('span', 'cv-gate-status-pill cv-gate-status-pill--pass', `✓ PASS ${gateOverview.pass}`),
        el('span', 'cv-gate-status-pill cv-gate-status-pill--fail', `✕ FAIL ${gateOverview.fail}`),
        el(
          'span',
          'cv-gate-status-pill cv-gate-status-pill--blocked',
          `⛔ 熔断 ${gateOverview.halted}`
        )
      )
      if (gateOverview.pendingBlind > 0) {
        row.appendChild(
          el('span', 'cv-track-pill cv-track-pill--blind', `待盲审 ${gateOverview.pendingBlind}`)
        )
      }
      gateSec.appendChild(row)
      this.drawerBodyEl.appendChild(gateSec)
    }

    const metaSec = el('div', 'cv-section')
    metaSec.appendChild(el('div', 'cv-section-title', '主线元信息'))

    const titleField = el('div', 'cv-field')
    titleField.appendChild(el('label', 'cv-label', '沙盘标题'))
    const titleInput = el('input', 'cv-input')
    titleInput.setAttribute('data-role', 'overview-title-input')
    titleInput.value = this.doc.title
    titleInput.readOnly = this.isWriteLocked
    titleInput.disabled = this.isWriteLocked
    titleField.appendChild(titleInput)

    const goalField = el('div', 'cv-field')
    goalField.appendChild(el('label', 'cv-label', '核心主线目标（Main Goal）'))
    const goalArea = el('textarea', 'cv-textarea')
    goalArea.setAttribute('data-role', 'overview-goal-input')
    goalArea.value = this.doc.goal
    goalArea.readOnly = this.isWriteLocked
    goalArea.disabled = this.isWriteLocked
    goalField.appendChild(goalArea)

    const mainBotField = el('div', 'cv-field')
    mainBotField.appendChild(el('label', 'cv-label', '主线总指挥 Bot（合入摘要回传目标）'))
    const mainBotInput = el('input', 'cv-input')
    mainBotInput.value = this.doc.mainTarget?.botName ?? 'neon4'
    mainBotInput.readOnly = this.isWriteLocked
    mainBotInput.disabled = this.isWriteLocked
    mainBotField.appendChild(mainBotInput)

    const tagsField = el('div', 'cv-field')
    tagsField.appendChild(el('label', 'cv-label', '标签（逗号分隔）'))
    const tagsInput = el('input', 'cv-input')
    tagsInput.value = this.doc.tags.join(', ')
    tagsInput.readOnly = this.isWriteLocked
    tagsInput.disabled = this.isWriteLocked
    tagsField.appendChild(tagsInput)

    const saveBtn = el('button', 'cv-btn cv-btn--primary', '保存概览信息')
    saveBtn.type = 'button'
    saveBtn.setAttribute('data-action', 'save-overview')
    saveBtn.disabled = this.isWriteLocked
    saveBtn.addEventListener('click', () => {
      if (this.isWriteLocked) return
      const nextTags = tagsInput.value
        .split(/[,，]/)
        .map((s) => s.trim())
        .filter(Boolean)
      const botName = mainBotInput.value.trim()
      this.docGeneration += 1
      this.doc = this.sync.update((draft) => {
        draft.title = titleInput.value.trim() || draft.title
        draft.goal = goalArea.value.trim()
        draft.tags = nextTags
        if (botName) {
          draft.mainTarget = { ...(draft.mainTarget ?? { botName }), botName }
        }
      })
      this.markManualEditAndSync()
      this.renderAll()
      this.showToast('已更新沙盘主线信息')
    })

    metaSec.append(titleField, goalField, mainBotField, tagsField, saveBtn)
    this.drawerBodyEl.appendChild(metaSec)

    if (!this.isLiveMission) {
      const quickSec = el('div', 'cv-section cv-section--card')
      quickSec.appendChild(el('div', 'cv-section-title', '快捷协作动作'))
      const row = el('div', 'cv-row')
      const b1 = el('button', 'cv-btn', '+ 添加主线节点')
      b1.type = 'button'
      b1.disabled = this.isWriteLocked
      b1.addEventListener('click', () => {
        this.drawerMode = 'new-main'
        this.renderDrawer()
      })
      const b2 = el('button', 'cv-btn cv-btn--teal', '⑂ 横向拆分支')
      b2.type = 'button'
      b2.disabled = this.isWriteLocked
      b2.addEventListener('click', () => this.openForkDrawer(null))
      const b3 = el('button', 'cv-btn', '归档并导出报告')
      b3.type = 'button'
      b3.disabled = this.isWriteLocked
      b3.addEventListener('click', () => {
        this.drawerMode = 'archive'
        this.renderDrawer()
      })
      row.append(b1, b2, b3)
      quickSec.appendChild(row)
      this.drawerBodyEl.appendChild(quickSec)
    }
  }

  private renderMainNodeInspector(node: MainNode): void {
    const actionsRow = el('div', 'cv-row')
    const forkFromHereBtn = el('button', 'cv-btn cv-btn--teal', '⑂ 从此节点拆出横向分支')
    forkFromHereBtn.type = 'button'
    forkFromHereBtn.setAttribute('data-action', 'fork-from-node')
    forkFromHereBtn.disabled = this.isWriteLocked
    forkFromHereBtn.addEventListener('click', () => this.openForkDrawer(node.id))

    const focusBtn = el('button', 'cv-btn', '画布居中')
    focusBtn.type = 'button'
    focusBtn.addEventListener('click', () => this.canvas.focusTarget({ kind: 'main', id: node.id }))

    actionsRow.append(forkFromHereBtn, focusBtn)
    this.drawerBodyEl.appendChild(actionsRow)

    // Edit form
    const editSec = el('div', 'cv-section')
    editSec.appendChild(el('div', 'cv-section-title', '节点内容'))

    const kindField = el('div', 'cv-field')
    kindField.appendChild(el('label', 'cv-label', '节点类型'))
    const kindSelect = el('select', 'cv-select')
    const kinds: MainNodeKind[] = node.kind === 'merge' ? ['merge'] : ['goal', 'milestone', 'note']
    for (const k of kinds) {
      const opt = el('option', undefined, MAIN_NODE_KIND_LABELS[k])
      opt.value = k
      if (k === node.kind) opt.selected = true
      kindSelect.appendChild(opt)
    }
    kindSelect.disabled = this.isWriteLocked || node.kind === 'merge'
    kindField.appendChild(kindSelect)

    const titleField = el('div', 'cv-field')
    titleField.appendChild(el('label', 'cv-label', '节点标题'))
    const titleInput = el('input', 'cv-input')
    titleInput.value = node.title
    titleInput.readOnly = this.isWriteLocked
    titleInput.disabled = this.isWriteLocked
    titleField.appendChild(titleInput)

    const summaryField = el('div', 'cv-field')
    summaryField.appendChild(el('label', 'cv-label', '主线摘要 / 约束说明'))
    const summaryArea = el('textarea', 'cv-textarea')
    summaryArea.value = node.summary
    summaryArea.readOnly = this.isWriteLocked
    summaryArea.disabled = this.isWriteLocked
    summaryField.appendChild(summaryArea)

    const refsField = el('div', 'cv-field')
    refsField.appendChild(el('label', 'cv-label', '关联文件或引用（每行一条）'))
    const refsArea = el('textarea', 'cv-textarea')
    refsArea.style.minHeight = '54px'
    refsArea.value = (node.refs ?? []).join('\n')
    refsArea.readOnly = this.isWriteLocked
    refsArea.disabled = this.isWriteLocked
    refsField.appendChild(refsArea)

    const saveBtn = el('button', 'cv-btn cv-btn--primary', '保存主线节点')
    saveBtn.type = 'button'
    saveBtn.disabled = this.isWriteLocked
    saveBtn.addEventListener('click', () => {
      if (this.isWriteLocked) return
      const nextRefs = parseLines(refsArea.value)
      this.docGeneration += 1
      this.doc = this.sync.update((draft) => {
        const target = draft.mainNodes.find((n) => n.id === node.id)
        if (!target) return
        if (target.kind !== 'merge') {
          target.kind = kindSelect.value as MainNodeKind
        }
        target.title = titleInput.value.trim() || target.title
        target.summary = summaryArea.value.trim()
        if (nextRefs.length > 0) {
          target.refs = nextRefs
        } else {
          delete target.refs
        }
        target.updatedAt = Date.now()
      })
      this.markManualEditAndSync()
      this.renderAll()
      this.showToast('已保存主线节点变更')
    })

    editSec.append(kindField, titleField, summaryField, refsField, saveBtn)
    this.drawerBodyEl.appendChild(editSec)

    // If merge node, display source branch & direct jump to its Execution Timeline
    if (node.kind === 'merge' && node.mergedFromBranchId) {
      const sourceBranch = this.doc.branches.find((b) => b.id === node.mergedFromBranchId)
      if (sourceBranch) {
        const mergeSec = el('div', 'cv-section cv-section--seal')
        const header = el('div', 'cv-section-title')
        header.append(
          el('span', undefined, '⤢ 来源合入分支实录'),
          el('span', 'cv-seal-hash', `#${sourceBranch.decision?.sealHash ?? 'unsealed'}`)
        )
        const srcWork = sourceBranch.workLog ?? []
        const srcDone = srcWork.filter((w) => w.status === 'done').length
        const srcArts = sourceBranch.artifacts ?? []
        const jumpBtn = el('button', 'cv-source-cta')
        jumpBtn.type = 'button'
        jumpBtn.setAttribute('data-action', 'jump-source-branch-activity')
        const leftCol = el('div')
        leftCol.style.display = 'flex'
        leftCol.style.flexDirection = 'column'
        leftCol.style.gap = '2px'
        leftCol.append(
          el('strong', undefined, `${sourceBranch.title} (@${sourceBranch.assigneeBot})`),
          el(
            'span',
            'cv-helper',
            `已完成 ${srcDone}/${srcWork.length} 项工作 · ${srcArts.length} 项产出 · ${sourceBranch.replies.length} 轮完整深聊`
          )
        )
        const ctaLabel = el('span', 'cv-btn cv-btn--teal cv-btn--sm', '查看来源分支执行实录 →')
        jumpBtn.append(leftCol, ctaLabel)
        jumpBtn.addEventListener('click', () => {
          this.selection = { kind: 'branch', id: sourceBranch.id }
          this.branchTab = 'activity'
          this.addWorkFormOpen = false
          this.addArtifactFormOpen = false
          this.canvas.focusTarget(this.selection)
          this.renderCanvas()
          this.renderDrawer()
        })
        const digestPre = el('pre', 'cv-code-preview', compileMergeDigest(sourceBranch))
        mergeSec.append(header, jumpBtn, digestPre)
        this.drawerBodyEl.appendChild(mergeSec)
      }
    }

    // Linked child branches forked off this node
    const children = this.doc.branches.filter((b) => b.parentMainNodeId === node.id)
    const childSec = el('div', 'cv-section cv-section--card')
    childSec.appendChild(
      el('div', 'cv-section-title', `从此节点拆出的横向分支 (${children.length})`)
    )
    if (children.length === 0) {
      childSec.appendChild(
        el('div', 'cv-helper', '尚无横向分支。遇到需要多轮深聊的细节，请点击上方按钮拆出分支。')
      )
    } else {
      for (const b of children) {
        const item = el('button', 'cv-link-item')
        item.type = 'button'
        const leftTxt = el('span', undefined, `${b.title}`)
        const rightTxt = el(
          'span',
          'cv-helper',
          `${b.assigneeBot} · ${BRANCH_STATUS_LABELS[b.status]}`
        )
        item.append(leftTxt, rightTxt)
        item.addEventListener('click', () => {
          this.selection = { kind: 'branch', id: b.id }
          this.branchTab = 'activity'
          this.addWorkFormOpen = false
          this.addArtifactFormOpen = false
          this.canvas.focusTarget(this.selection)
          this.renderCanvas()
          this.renderDrawer()
        })
        childSec.appendChild(item)
      }
    }
    this.drawerBodyEl.appendChild(childSec)
  }

  private renderNewMainNodeForm(): void {
    const sec = el('div', 'cv-section')
    sec.appendChild(el('div', 'cv-section-title', '新增主线里程碑 / 备忘'))

    const kindField = el('div', 'cv-field')
    kindField.appendChild(el('label', 'cv-label', '节点类型'))
    const kindSelect = el('select', 'cv-select')
    const opts: ['milestone' | 'note', string][] = [
      ['milestone', '里程碑 (milestone)'],
      ['note', '主线备忘 (note)']
    ]
    for (const [val, text] of opts) {
      const o = el('option', undefined, text)
      o.value = val
      kindSelect.appendChild(o)
    }
    kindField.appendChild(kindSelect)

    const titleField = el('div', 'cv-field')
    titleField.appendChild(el('label', 'cv-label', '节点标题'))
    const titleInput = el('input', 'cv-input')
    titleInput.placeholder = '例如：里程碑三：完成灰度发布与回滚演练'
    titleField.appendChild(titleInput)

    const summaryField = el('div', 'cv-field')
    summaryField.appendChild(el('label', 'cv-label', '主线大方案摘要'))
    const summaryArea = el('textarea', 'cv-textarea')
    summaryArea.placeholder = '保持精炼，仅记录大方向决策与里程碑验收标准……'
    summaryField.appendChild(summaryArea)

    const refsField = el('div', 'cv-field')
    refsField.appendChild(el('label', 'cv-label', '关联引用（可选，每行一条）'))
    const refsArea = el('textarea', 'cv-textarea')
    refsArea.style.minHeight = '52px'
    refsArea.placeholder = 'docs/CONTRACT.md\nPR #42'
    refsField.appendChild(refsArea)

    const createBtn = el('button', 'cv-btn cv-btn--primary', '添加到主线脊柱')
    createBtn.type = 'button'
    createBtn.disabled = this.isWriteLocked
    createBtn.addEventListener('click', async () => {
      const title = titleInput.value.trim()
      if (!title) {
        this.showToast('请先填写主线节点标题')
        titleInput.focus()
        return
      }
      const kind = kindSelect.value as 'milestone' | 'note'
      const summary = summaryArea.value.trim()
      const refs = parseLines(refsArea.value)

      const rpcRes = await this.callWorker<{ node: MainNode; sandbox: CogniVeinDocument }>(
        'cognivein.main.addNode',
        {
          sandboxId: this.doc.id,
          kind,
          title,
          summary,
          refs: refs.length > 0 ? refs : undefined
        }
      )

      let createdId: string
      if (rpcRes?.sandbox && rpcRes.node) {
        this.applyHostSandboxResult(rpcRes.sandbox)
        createdId = rpcRes.node.id
      } else {
        if (this.isWriteLocked) return
        const now = Date.now()
        const newNode: MainNode = {
          id: createId('n'),
          kind,
          title,
          summary,
          createdAt: now,
          updatedAt: now
        }
        if (refs.length > 0) newNode.refs = refs
        this.doc = this.sync.update((draft) => {
          draft.mainNodes.push(newNode)
        })
        createdId = newNode.id
      }

      this.selection = { kind: 'main', id: createdId }
      this.drawerMode = 'inspector'
      this.renderAll()
      this.canvas.focusTarget(this.selection)
      this.showToast('已添加新的主线节点')
    })

    sec.append(kindField, titleField, summaryField, refsField, createBtn)
    this.drawerBodyEl.appendChild(sec)
  }

  private renderForkComposer(): void {
    const sec = el('div', 'cv-section')
    sec.appendChild(el('div', 'cv-section-title', '分叉配置与前情提要'))

    if (this.doc.mainNodes.length === 0) {
      sec.appendChild(el('div', 'cv-helper', '请先至少创建一个主线节点，再拆出横向分支。'))
      this.drawerBodyEl.appendChild(sec)
      return
    }

    // Parent main node selector
    const parentField = el('div', 'cv-field')
    parentField.appendChild(el('label', 'cv-label', '分叉起点（主线节点）'))
    const parentSelect = el('select', 'cv-select')
    const defaultParentId =
      this.forkParentMainNodeId &&
      this.doc.mainNodes.some((n) => n.id === this.forkParentMainNodeId)
        ? this.forkParentMainNodeId
        : this.doc.mainNodes[this.doc.mainNodes.length - 1].id
    for (const n of this.doc.mainNodes) {
      const opt = el('option', undefined, `[${MAIN_NODE_KIND_LABELS[n.kind]}] ${n.title}`)
      opt.value = n.id
      if (n.id === defaultParentId) opt.selected = true
      parentSelect.appendChild(opt)
    }
    parentField.appendChild(parentSelect)

    // Title & Question
    const titleField = el('div', 'cv-field')
    titleField.appendChild(el('label', 'cv-label', '分支议题标题'))
    const titleInput = el('input', 'cv-input')
    titleInput.placeholder = '例如：离线缓存失效与增量索引策略'
    titleField.appendChild(titleInput)

    const questionField = el('div', 'cv-field')
    questionField.appendChild(el('label', 'cv-label', '需与 Bot 深聊的具体问题'))
    const questionArea = el('textarea', 'cv-textarea')
    questionArea.placeholder = '明确描述边界条件、备选方案与期望输出……'
    questionField.appendChild(questionArea)

    // Assignee Bot selector
    const botField = el('div', 'cv-field')
    botField.appendChild(el('label', 'cv-label', '指派专长 Bot'))
    const botSelect = el('select', 'cv-select')
    for (const bot of this.bots) {
      const opt = el(
        'option',
        undefined,
        `${bot.name} (${bot.agent})${bot.purpose ? ` · ${bot.purpose}` : ''}`
      )
      opt.value = bot.name
      botSelect.appendChild(opt)
    }
    botField.appendChild(botSelect)

    // 6-Color Bot swimlane picker
    let selectedColor: LaneColor = pickLaneColor(this.doc.branches.length)
    const colorField = el('div', 'cv-field')
    colorField.appendChild(el('label', 'cv-label', 'Bot 泳道色彩'))
    const colorGrid = el('div', 'cv-color-grid')
    const colorChips: HTMLButtonElement[] = []
    for (const colorKey of LANE_COLORS) {
      const lp = getLanePalette(colorKey, this.theme)
      const chip = el('button', `cv-color-chip${colorKey === selectedColor ? ' is-selected' : ''}`)
      chip.type = 'button'
      chip.title = lp.label
      const dot = el('span', 'cv-legend-swatch')
      dot.style.background = lp.dot
      chip.append(dot, el('span', undefined, lp.label.slice(0, 1)))
      chip.addEventListener('click', () => {
        selectedColor = colorKey
        for (const c of colorChips) c.classList.remove('is-selected')
        chip.classList.add('is-selected')
      })
      colorChips.push(chip)
      colorGrid.appendChild(chip)
    }
    colorField.appendChild(colorGrid)

    // Dispatch options
    const dispatchModeField = el('div', 'cv-field')
    dispatchModeField.appendChild(el('label', 'cv-label', '派发模式'))
    const dispatchModeSelect = el('select', 'cv-select')
    const modeOpts: [DispatchMode, string][] = [
      ['handoff', '移交独立深聊 (handoff · --chat new)'],
      ['question', '问询回传 (question)']
    ]
    for (const [val, txt] of modeOpts) {
      const o = el('option', undefined, txt)
      o.value = val
      dispatchModeSelect.appendChild(o)
    }
    dispatchModeField.appendChild(dispatchModeSelect)

    const dispatchNowLabel = el('label', 'cv-checkbox-row')
    const dispatchNowCheck = el('input')
    dispatchNowCheck.type = 'checkbox'
    dispatchNowCheck.checked = true
    dispatchNowLabel.append(dispatchNowCheck, el('span', undefined, '创建后立即派发给所选 Bot'))

    // Live Context Brief preview (`前情提要`)
    const previewHeader = el('div', 'cv-section-title')
    previewHeader.appendChild(el('span', undefined, '前情提要实时预览（Context Brief）'))
    const syncBriefBtn = el('button', 'cv-btn cv-btn--sm', 'Worker 编译校验')
    syncBriefBtn.type = 'button'
    previewHeader.appendChild(syncBriefBtn)

    const briefPreview = el('pre', 'cv-code-preview')
    let customBriefModifiedByUser = false
    const updateLocalBrief = () => {
      customBriefModifiedByUser = false
      try {
        briefPreview.textContent = compileContextBrief(
          this.doc,
          parentSelect.value,
          titleInput.value,
          questionArea.value
        )
      } catch (err) {
        const msg = err instanceof Error ? err.message : String(err)
        briefPreview.textContent = `⚠️ ${msg}`
      }
    }
    updateLocalBrief()

    parentSelect.addEventListener('change', updateLocalBrief)
    titleInput.addEventListener('input', updateLocalBrief)
    questionArea.addEventListener('input', updateLocalBrief)

    syncBriefBtn.addEventListener('click', async () => {
      const res = await this.callWorkerDetailed<{ brief: string }>(
        'cognivein.branch.previewBrief',
        {
          sandboxId: this.doc.id,
          parentMainNodeId: parentSelect.value,
          title: titleInput.value.trim() || '未命名分支',
          question: questionArea.value.trim(),
          assigneeBot: botSelect.value
        }
      )
      if (res.ok && res.data?.brief) {
        briefPreview.textContent = res.data.brief
        customBriefModifiedByUser = false
        this.showToast('已由 Worker 重新编译前情提要')
      } else if (!res.ok && (!res.offline || this.connectionMode === 'connected')) {
        briefPreview.textContent = `⚠️ ${res.message}`
        this.showToast(`前情提要编译失败：${res.message}`)
      } else {
        updateLocalBrief()
        this.showToast('当前为离线模式，已使用本地编译器实时生成前情提要')
      }
    })

    const submitBtn = el('button', 'cv-btn cv-btn--teal', '⑂ 创建横向分支')
    submitBtn.type = 'button'
    submitBtn.disabled = this.isWriteLocked
    submitBtn.addEventListener('click', async () => {
      if (this.busyAction) return
      const title = titleInput.value.trim()
      if (!title) {
        this.showToast('请先输入分支议题标题')
        titleInput.focus()
        return
      }
      this.busyAction = true
      submitBtn.disabled = true
      try {
        const question = questionArea.value.trim() || `请围绕「${title}」开展深聊并沉淀可锁死结论。`
        const assigneeBot = botSelect.value || 'Sol6.2'
        const dispatchNow = dispatchNowCheck.checked
        const dispatchMode = dispatchModeSelect.value as DispatchMode
        const shouldOmitCustomBrief =
          this.connectionMode === 'connected' && !customBriefModifiedByUser

        let compiledLocalBrief: string | undefined
        if (!shouldOmitCustomBrief) {
          if (customBriefModifiedByUser && briefPreview.textContent) {
            compiledLocalBrief = briefPreview.textContent
          } else if (this.connectionMode === 'offline-demo') {
            try {
              compiledLocalBrief = compileContextBrief(
                this.doc,
                parentSelect.value,
                title,
                question
              )
            } catch (err) {
              const msg = err instanceof Error ? err.message : String(err)
              this.showToast(`创建分支失败：${msg}`)
              return
            }
          }
        }

        const rpcRes = await this.callWorkerDetailed<{
          branch: BranchNode
          sandbox: CogniVeinDocument
          dispatched: boolean
          dispatchError?: string
        }>('cognivein.branch.fork', {
          sandboxId: this.doc.id,
          parentMainNodeId: parentSelect.value,
          title,
          question,
          assigneeBot,
          laneColor: selectedColor,
          ...(compiledLocalBrief !== undefined ? { customBrief: compiledLocalBrief } : {}),
          dispatchNow,
          dispatchMode
        })

        let newBranchId: string
        if (rpcRes.ok && rpcRes.data?.sandbox && rpcRes.data.branch) {
          this.applyHostSandboxResult(rpcRes.data.sandbox)
          newBranchId = rpcRes.data.branch.id
          if (rpcRes.data.dispatchError) {
            this.showToast(`分支已创建，但派发提示：${rpcRes.data.dispatchError}`)
          } else {
            this.showToast(
              rpcRes.data.dispatched ? `已拆出分支并派发给 ${assigneeBot}` : '已创建横向分支'
            )
          }
        } else if (!rpcRes.ok && (!rpcRes.offline || this.connectionMode === 'connected')) {
          // NEVER synthesize an offline demo branch on an online Worker business error
          // (e.g. too_large, UNSETTLED_RECEIPTS_LIMIT, conflict, READONLY_LIVE_MISSION).
          this.showToast(`创建分支失败：${rpcRes.message}`)
          return
        } else {
          if (this.isWriteLocked) return
          let offlineBrief = compiledLocalBrief
          if (!offlineBrief) {
            try {
              offlineBrief = compileContextBrief(this.doc, parentSelect.value, title, question)
            } catch (err) {
              const msg = err instanceof Error ? err.message : String(err)
              this.showToast(`创建分支失败：${msg}`)
              return
            }
          }
          const now = Date.now()
          const newBranch: BranchNode = {
            id: createId('b'),
            parentMainNodeId: parentSelect.value,
            title,
            question,
            assigneeBot,
            laneColor: selectedColor,
            status: dispatchNow ? 'discussing' : 'draft',
            contextBrief: offlineBrief,
            replies: [],
            createdAt: now,
            updatedAt: now
          }
          if (dispatchNow) {
            newBranch.dispatch = {
              mode: dispatchMode,
              chatId: `demo_chat_${newBranch.id}`,
              chatTitle: `分支深聊：${title}`,
              dispatchedAt: now
            }
          }
          this.doc = this.sync.update((draft) => {
            draft.branches.push(newBranch)
          })
          newBranchId = newBranch.id
          this.showToast(
            dispatchNow ? `已创建分支并进入 ${assigneeBot} 深聊状态（离线模拟）` : '已创建横向分支'
          )
        }

        this.selection = { kind: 'branch', id: newBranchId }
        this.drawerMode = 'inspector'
        this.renderAll()
        this.canvas.focusTarget(this.selection)
      } finally {
        this.busyAction = false
        submitBtn.disabled = this.isWriteLocked
      }
    })

    sec.append(
      parentField,
      titleField,
      questionField,
      botField,
      colorField,
      dispatchModeField,
      dispatchNowLabel,
      previewHeader,
      briefPreview,
      submitBtn
    )
    this.drawerBodyEl.appendChild(sec)
  }

  private renderBranchInspector(branch: BranchNode): void {
    const workLog = branch.workLog ?? []
    const artifacts = branch.artifacts ?? []
    const doneWorkCount = workLog.filter((w) => w.status === 'done').length
    const gateBadge = resolveGateTabBadge(branch)

    // Sticky 4-tab single-row segmented switcher
    const tabBarWrap = el('div', 'cv-drawer-tabs')
    const segmented = el('div', 'cv-segmented')
    segmented.setAttribute('role', 'tablist')
    const tabs: {
      key: BranchInspectorTab
      label: string
      badge?: string
      badgeTone?: 'pass' | 'warn' | 'danger' | 'neutral'
    }[] = [
      { key: 'activity', label: '执行实录', badge: `${workLog.length + branch.replies.length}` },
      { key: 'gate', label: '质检门禁', badge: gateBadge.text, badgeTone: gateBadge.tone },
      { key: 'brief', label: '前情提要' },
      { key: 'decision', label: '拍板合入', badge: branch.decision ? '🔒' : undefined }
    ]
    for (const t of tabs) {
      const btn = el('button', `cv-seg-btn${this.branchTab === t.key ? ' is-active' : ''}`)
      btn.type = 'button'
      btn.setAttribute('role', 'tab')
      btn.setAttribute('aria-selected', String(this.branchTab === t.key))
      btn.setAttribute('data-branch-tab', t.key)
      btn.appendChild(el('span', undefined, t.label))
      if (t.badge) {
        const badgeCls = t.badgeTone ? `cv-seg-badge cv-seg-badge--${t.badgeTone}` : 'cv-seg-badge'
        btn.appendChild(el('span', badgeCls, t.badge))
      }
      btn.addEventListener('click', () => {
        if (this.branchTab === t.key) return
        this.branchTab = t.key
        this.renderDrawer()
      })
      segmented.appendChild(btn)
    }
    tabBarWrap.appendChild(segmented)
    this.drawerBodyEl.appendChild(tabBarWrap)

    if (this.branchTab === 'activity') {
      this.renderBranchActivityTab(branch, workLog, artifacts, doneWorkCount)
    } else if (this.branchTab === 'gate') {
      this.renderBranchGateTab(branch)
    } else if (this.branchTab === 'brief') {
      this.renderBranchBriefTab(branch)
    } else {
      this.renderBranchDecisionTab(branch)
    }
  }

  private renderBranchGateTab(branch: BranchNode): void {
    const report = branch.gateReport
    const strike = branch.strikeState
    const brief = branch.auditBrief
    const isBusy = this.gateBusyBranchId === branch.id
    const isHalted = strike?.phase === 'strike_3_halted' || strike?.count === 3
    const currentBaseRef =
      this.gateBaseRefByBranch.get(branch.id) ?? report?.baseRef ?? brief?.baseRef ?? ''

    const activeErr = this.gateErrorByBranch.get(branch.id)
    if (activeErr) {
      const errBanner = el('div', 'cv-error-banner')
      errBanner.setAttribute('role', 'alert')
      errBanner.setAttribute('data-gate-error', 'true')
      const msgSpan = el('span', undefined, activeErr)
      const closeBtn = el('button', 'cv-btn cv-btn--sm', '知道了')
      closeBtn.type = 'button'
      closeBtn.addEventListener('click', () => {
        this.gateErrorByBranch.delete(branch.id)
        this.renderDrawer()
      })
      errBanner.append(msgSpan, closeBtn)
      this.drawerBodyEl.appendChild(errBanner)
    }

    const offlineNote = this.gateOfflineNoticeByBranch.get(branch.id)
    if (offlineNote) {
      const noteEl = el('div', 'cv-audit-notice', offlineNote)
      noteEl.setAttribute('data-gate-offline-notice', 'true')
      this.drawerBodyEl.appendChild(noteEl)
    }

    // 1. Run 0-Token Gate (Oxlint) control
    const runnerSec = el('div', 'cv-section')
    runnerSec.appendChild(el('div', 'cv-section-title', '0-Token 静态门禁执行器'))

    const wsField = el('div', 'cv-field')
    wsField.appendChild(el('label', 'cv-label', '绑定仓库 / Worktree 路径（workspacePath）'))
    const wsInput = el('input', 'cv-input')
    wsInput.setAttribute('data-field', 'workspace-path')
    wsInput.placeholder = '留空则默认使用当前活跃工作区路径'
    wsInput.value = branch.workspacePath ?? ''
    wsInput.disabled = this.isWriteLocked || isBusy
    wsInput.addEventListener('change', () => {
      if (this.isWriteLocked) {
        wsInput.value = branch.workspacePath ?? ''
        return
      }
      const nextPath = wsInput.value.trim()
      if ((branch.workspacePath ?? '') === nextPath) return
      this.docGeneration += 1
      this.doc = this.sync.update((draft) => {
        const target = draft.branches.find((b) => b.id === branch.id)
        if (!target) return
        if (nextPath) {
          target.workspacePath = nextPath
        } else {
          delete target.workspacePath
        }
        // Rebinding workspacePath immediately invalidates prior repo's gateReport & auditBrief
        delete target.gateReport
        delete target.auditBrief
        target.updatedAt = Date.now()
      })
      if (this.hostTrustedSandbox) {
        const hostTarget = this.hostTrustedSandbox.branches.find((b) => b.id === branch.id)
        if (hostTarget) {
          if (nextPath) hostTarget.workspacePath = nextPath
          else delete hostTarget.workspacePath
          delete hostTarget.gateReport
          delete hostTarget.auditBrief
        }
      }
      this.reconcilePinnedVerdictDrafts()
      this.renderAll()
      this.markManualEditAndSync()
      this.showToast(
        nextPath ? '已改绑分支工作区路径（已清空旧门禁与简报）' : '已清除自定义工作区路径'
      )
    })
    wsField.appendChild(wsInput)

    const baseRefField = el('div', 'cv-field')
    baseRefField.appendChild(el('label', 'cv-label', '对比基线引用（baseRef，可选）'))
    const baseRefInput = el('input', 'cv-input')
    baseRefInput.setAttribute('data-field', 'gate-base-ref')
    baseRefInput.placeholder = '例如：main 或 HEAD~1（留空自动探测）'
    baseRefInput.value = currentBaseRef
    baseRefInput.disabled = this.isWriteLocked || isBusy
    baseRefInput.addEventListener('input', () => {
      this.gateBaseRefByBranch.set(branch.id, baseRefInput.value)
    })
    baseRefField.appendChild(baseRefInput)

    const runBtn = el(
      'button',
      'cv-btn cv-btn--teal',
      isBusy && this.gateBusyLabel ? this.gateBusyLabel : '运行 0-Token 门禁（Oxlint）'
    )
    runBtn.type = 'button'
    runBtn.setAttribute('data-action', 'run-gate')
    runBtn.disabled = this.isWriteLocked || isBusy
    runBtn.addEventListener('click', () => {
      const targetPath = wsInput.value.trim() || undefined
      const baseRef = baseRefInput.value.trim() || undefined
      this.gateBaseRefByBranch.set(branch.id, baseRef ?? '')
      void this.handleRunGate(branch, targetPath, baseRef)
    })

    runnerSec.append(wsField, baseRefField, runBtn)
    this.drawerBodyEl.appendChild(runnerSec)

    // 2. Summary header card
    const summarySec = el('div', 'cv-section cv-section--card')
    summarySec.setAttribute('data-gate-section', 'summary')
    if (report) {
      const statusMeta = GATE_STATUS_META[report.status]
      const statusPillText = isHalted
        ? '⛔ HALT · 熔断挂起'
        : `${statusMeta.symbol} ${statusMeta.shortLabel} · ${statusMeta.label}`
      const headRow = el('div', 'cv-row cv-row--between')
      const statusPill = el(
        'span',
        `cv-gate-status-pill cv-gate-status-pill--${report.status}`,
        statusPillText
      )
      const isVerified = brief?.verifierStatus === 'passed'
      const trackCls = isVerified
        ? 'cv-track-pill cv-track-pill--verified'
        : report.riskLevel === 'high' || report.reviewTrack === 'cold_start_blind'
          ? 'cv-track-pill cv-track-pill--blind'
          : 'cv-track-pill cv-track-pill--oracle'
      const trackText =
        report.riskLevel === 'high' || report.reviewTrack === 'cold_start_blind'
          ? `${RISK_LEVEL_META.high.label} · 需${REVIEW_TRACK_META.cold_start_blind.label}`
          : `${RISK_LEVEL_META.low.label} · Oracle-Direct 直通`
      const trackPill = el('span', trackCls, trackText)
      headRow.append(statusPill, trackPill)

      const metaGrid = el('div', 'cv-gate-meta-grid')
      const shortSha = report.commitSha ? report.commitSha.slice(0, 8) : 'working'
      const metaCards: [string, string, string?][] = [
        [`${report.changedFilesCount} 个`, '变更文件'],
        [`${report.durationMs} ms`, '门禁耗时'],
        [shortSha, '固定 Commit', report.commitSha]
      ]
      for (const [val, label, copyVal] of metaCards) {
        const card = el('div', 'cv-metric-card')
        const valEl = el('div', 'cv-metric-value', val)
        if (copyVal) {
          valEl.title = `点击复制完整 commitSha：${copyVal}`
          valEl.style.cursor = 'pointer'
          valEl.addEventListener('click', () => {
            if (navigator.clipboard?.writeText) {
              void navigator.clipboard
                .writeText(copyVal)
                .then(() => this.showToast(`已复制 commitSha：${copyVal}`))
            }
          })
        }
        card.append(valEl, el('div', 'cv-metric-label', label))
        metaGrid.appendChild(card)
      }

      summarySec.append(headRow, metaGrid)

      if (report.riskReasons.length > 0) {
        const reasonsBox = el('div', 'cv-gate-risk-list')
        reasonsBox.appendChild(el('div', 'cv-label', '风险定级依据（riskReasons）'))
        for (const reason of report.riskReasons) {
          reasonsBox.appendChild(el('div', undefined, `• ${reason}`))
        }
        summarySec.appendChild(reasonsBox)
      }

      summarySec.appendChild(
        el(
          'div',
          'cv-helper',
          `目标路径：${report.targetPath || '.'} · 检查于 ${formatTimeShort(report.checkedAt)}`
        )
      )
    } else {
      summarySec.append(
        el('div', 'cv-section-title', '尚未运行 0-Token 质检门禁'),
        el(
          'div',
          'cv-helper',
          '点击上方「运行 0-Token 门禁（Oxlint）」即可零 Token 扫描 Oxlint、类型检查、防作弊、注释噪声、路径卫生与架构边界。'
        )
      )
    }
    this.drawerBodyEl.appendChild(summarySec)

    // 3. Per-check gate list
    if (report && report.checks.length > 0) {
      const checksSec = el('div', 'cv-section')
      checksSec.setAttribute('data-gate-section', 'checks')
      checksSec.appendChild(el('div', 'cv-section-title', `检查项明细 (${report.checks.length})`))
      const list = el('div', 'cv-check-list')
      for (const check of report.checks) {
        const card = el('div', `cv-check-card${check.status === 'fail' ? ' is-fail' : ''}`)
        card.setAttribute('data-check-id', check.id)
        const head = el('div', 'cv-check-head')
        const leftGrp = el('div', 'cv-check-name-group')
        leftGrp.appendChild(el('span', 'cv-check-name', check.label || check.id))
        if (check.toolVersion) {
          leftGrp.appendChild(el('span', 'cv-check-ver', check.toolVersion))
        }
        const rightGrp = el('div', 'cv-check-right')
        const cMeta = GATE_CHECK_STATUS_META[check.status]
        rightGrp.append(
          el('span', undefined, `${check.durationMs}ms`),
          el('span', undefined, `${check.violationCount} 项`),
          el(
            'span',
            `cv-check-pill cv-check-pill--${check.status}`,
            `${cMeta.symbol} ${check.status.toUpperCase()}`
          )
        )
        head.append(leftGrp, rightGrp)
        card.appendChild(head)
        if (check.summary) {
          card.appendChild(el('div', 'cv-helper', check.summary))
        }
        if (check.status === 'skip') {
          if (check.skippedReason) {
            card.appendChild(el('div', 'cv-helper', `跳过原因：${check.skippedReason}`))
          }
          if (check.installHint) {
            card.appendChild(el('div', 'cv-install-hint', `安装提示：${check.installHint}`))
          }
        }
        list.appendChild(card)
      }
      checksSec.appendChild(list)
      this.drawerBodyEl.appendChild(checksSec)
    }

    // 4. Compact violation cards
    if (report) {
      const violSec = el('div', 'cv-section')
      violSec.setAttribute('data-gate-section', 'violations')
      const countLabel =
        report.totalViolations > report.violations.length
          ? `${report.violations.length} / 共 ${report.totalViolations} 项`
          : `${report.violations.length} 项`
      violSec.appendChild(el('div', 'cv-section-title', `违规诊断卡片 (${countLabel})`))

      if (report.violations.length === 0) {
        violSec.appendChild(el('div', 'cv-helper', '✓ 零阻断项，未发现静态门禁违规。'))
      } else {
        const vList = el('div', 'cv-violation-list')
        for (const v of report.violations) {
          const card = el(
            'div',
            `cv-violation-card${v.severity === 'warning' ? ' is-warning' : ''}`
          )
          const head = el('div', 'cv-violation-head')
          const badges = el('div', 'cv-violation-badges')
          const locText = `${v.file}:${v.line}${v.column !== undefined ? `:${v.column}` : ''}`
          badges.append(
            el('span', `cv-sev-pill cv-sev-pill--${v.severity}`, v.severity),
            el('span', 'cv-violation-loc', locText),
            el('span', 'cv-violation-rule', v.rule || v.checkId)
          )
          const copyBtn = el('button', 'cv-btn cv-btn--sm', '复制')
          copyBtn.type = 'button'
          copyBtn.addEventListener('click', () => {
            const snippet = `${locText} [${v.rule}] ${v.message}`
            if (navigator.clipboard?.writeText) {
              void navigator.clipboard
                .writeText(snippet)
                .then(() => this.showToast('已复制违规诊断'))
            }
          })
          head.append(badges, copyBtn)
          card.append(head, el('div', 'cv-violation-msg', v.message))
          if (v.fixHint) {
            card.appendChild(el('div', 'cv-violation-hint', `修复建议：${v.fixHint}`))
          }
          vList.appendChild(card)
        }
        violSec.appendChild(vList)
      }
      this.drawerBodyEl.appendChild(violSec)
    }

    // 5. 3-Strike Circuit Breaker control area
    const strikeSec = el('div', 'cv-section')
    strikeSec.setAttribute('data-gate-section', 'strike')
    const strikeCount = strike?.count ?? 0
    const strikePhase = strike?.phase ?? 'ok'
    const phaseMeta = STRIKE_PHASE_META[strikePhase]

    const strikeHead = el('div', 'cv-section-title')
    strikeHead.append(
      el('span', undefined, `3-Strike 熔断控制 (${strikeCount}/3)`),
      el(
        'span',
        `cv-gate-status-pill cv-gate-status-pill--${
          isHalted ? 'blocked' : strikeCount > 0 ? 'fail' : 'pass'
        }`,
        `${phaseMeta.symbol} ${phaseMeta.label}`
      )
    )
    strikeSec.appendChild(strikeHead)

    // 3-segment visual progress bar
    const bar = el('div', 'cv-strike-bar')
    for (let i = 1; i <= 3; i += 1) {
      const seg = el('div', 'cv-strike-seg')
      seg.setAttribute('data-strike-segment', String(i))
      if (i <= strikeCount) {
        seg.classList.add(isHalted ? 'is-danger' : 'is-warn')
      }
      bar.appendChild(seg)
    }
    strikeSec.appendChild(bar)

    if (isHalted) {
      const haltBanner = el('div', 'cv-halt-banner')
      haltBanner.setAttribute('data-strike-halted', 'true')
      haltBanner.append(
        el('div', 'cv-halt-title', '⛔ 熔断 Strike 3/3 已触发 · 自动派发修复已锁定'),
        el(
          'div',
          'cv-halt-desc',
          strike?.haltedReason ||
            '连续 3 次未通过 0-Token 门禁，系统已暂停自动修复循环，防止上下文腐烂与 Token 空转。请人工核查后解除熔断。'
        )
      )
      strikeSec.appendChild(haltBanner)

      const lockedRow = el('div', 'cv-row')
      const disabledAutoBtn = el('button', 'cv-btn cv-btn--sm', '自动修复已锁定 (Strike 3/3)')
      disabledAutoBtn.type = 'button'
      disabledAutoBtn.setAttribute('data-action', 'dispatch-repair-locked')
      disabledAutoBtn.disabled = true
      disabledAutoBtn.title = '已触发 Strike 3 熔断，禁止自动派发修复'
      lockedRow.appendChild(disabledAutoBtn)
      strikeSec.appendChild(lockedRow)

      const resetNoteInput = el('input', 'cv-input')
      resetNoteInput.placeholder = '人工确认说明（可选，例如：已手动修复根因并验证通过）'
      resetNoteInput.disabled = this.isWriteLocked || isBusy

      const resetBtn = el('button', 'cv-btn cv-btn--danger', '人工确认并解除熔断')
      resetBtn.type = 'button'
      resetBtn.setAttribute('data-action', 'reset-strike')
      resetBtn.disabled = this.isWriteLocked || isBusy
      resetBtn.addEventListener(
        'click',
        () => void this.handleResetStrike(branch, resetNoteInput.value.trim() || undefined)
      )
      strikeSec.append(resetNoteInput, resetBtn)
    } else if (strikePhase === 'strike_1_repair' || strikeCount === 1) {
      const s1Btn = el('button', 'cv-btn cv-btn--warn', '发给分支 Bot 精准修复 (Strike-1)')
      s1Btn.type = 'button'
      s1Btn.setAttribute('data-action', 'dispatch-repair-s1')
      s1Btn.disabled = this.isWriteLocked || isBusy
      s1Btn.addEventListener('click', () => void this.handleDispatchRepair(branch, 'strike1_local'))
      strikeSec.appendChild(s1Btn)
    } else if (strikePhase === 'strike_2_escalate' || strikeCount === 2) {
      const escField = el('div', 'cv-field')
      escField.appendChild(el('label', 'cv-label', '冷启动救援目标 Bot（可选，优先不同 Bot）'))
      const escSelect = el('select', 'cv-select')
      escSelect.setAttribute('data-role', 'escalate-bot-select')
      const distinctBots = filterIndependentVerifierBots(this.bots, branch)
      const orderedBots = [
        ...distinctBots,
        ...this.bots.filter((b) => !distinctBots.some((d) => d.name === b.name))
      ]
      for (const b of orderedBots) {
        const isAuthor = b.name.trim().toLowerCase() === branch.assigneeBot.trim().toLowerCase()
        const opt = el(
          'option',
          undefined,
          `${b.name} (${b.agent})${isAuthor ? ' · 原作者冷启动会话' : ' · 独立升格救援'}`
        )
        opt.value = b.name
        escSelect.appendChild(opt)
      }
      escSelect.disabled = this.isWriteLocked || isBusy
      escField.appendChild(escSelect)

      const s2Btn = el('button', 'cv-btn cv-btn--warn', '冷启动升格救援 (Strike-2)')
      s2Btn.type = 'button'
      s2Btn.setAttribute('data-action', 'dispatch-repair-s2')
      s2Btn.disabled = this.isWriteLocked || isBusy
      s2Btn.addEventListener(
        'click',
        () =>
          void this.handleDispatchRepair(
            branch,
            'strike2_cold_escalate',
            escSelect.value || undefined
          )
      )
      strikeSec.append(escField, s2Btn)
    } else {
      strikeSec.appendChild(
        el(
          'div',
          'cv-helper',
          '当前熔断计数 0/3，分支处于健康状态。若门禁连续失败将自动升级修复策略并在 Strike 3 熔断。'
        )
      )
    }

    if (strike && strike.history.length > 0) {
      const histTitle = el('div', 'cv-label', `熔断事件历史 (${strike.history.length})`)
      const histList = el('div', 'cv-strike-history')
      const sortedHistory = [...strike.history].sort((a, b) => a.at - b.at)
      for (const ev of sortedHistory) {
        const item = el('div', 'cv-strike-event')
        const head = el('div', 'cv-strike-event-head')
        head.append(
          el(
            'span',
            undefined,
            `Strike #${ev.strike} · ${ev.violationCount} 违规${ev.commitSha ? ` · ${ev.commitSha.slice(0, 7)}` : ''}`
          ),
          el('span', undefined, formatTimeShort(ev.at))
        )
        item.append(head, el('div', undefined, ev.summary))
        if (ev.actionTaken) {
          item.appendChild(el('div', 'cv-helper', `已执行动作：${ev.actionTaken}`))
        }
        histList.appendChild(item)
      }
      strikeSec.append(histTitle, histList)
    }
    this.drawerBodyEl.appendChild(strikeSec)

    // 6. Cold-start Blind Review (冷启动盲审) section
    const auditSec = el('div', 'cv-section cv-section--card')
    auditSec.setAttribute('data-gate-section', 'blind-audit')
    const auditHead = el('div', 'cv-section-title')
    auditHead.appendChild(el('span', undefined, '冷启动盲审（AUDIT_INDEX）'))
    if (brief) {
      const isLegacyUnverified = this.isUnverifiedLegacyPassed(branch.id)
      const vMeta = VERIFIER_STATUS_META[brief.verifierStatus]
      const tone = isLegacyUnverified
        ? 'idle'
        : brief.verifierStatus === 'passed'
          ? 'pass'
          : brief.verifierStatus === 'changes_requested'
            ? 'fail'
            : 'idle'
      const labelText = isLegacyUnverified
        ? '◔ 历史记录 · 未核验'
        : `${vMeta.symbol} ${vMeta.label}`
      auditHead.appendChild(
        el('span', `cv-gate-status-pill cv-gate-status-pill--${tone}`, labelText)
      )
    }
    auditSec.appendChild(auditHead)

    const genBriefBtn = el('button', 'cv-btn cv-btn--primary', '生成冷启动盲审简报（AUDIT_INDEX）')
    genBriefBtn.type = 'button'
    genBriefBtn.setAttribute('data-action', 'generate-audit-brief')
    genBriefBtn.disabled = this.isWriteLocked || isBusy
    genBriefBtn.addEventListener(
      'click',
      () =>
        void this.handleGenerateAuditBrief(
          branch,
          wsInput.value.trim() || undefined,
          baseRefInput.value.trim() || undefined
        )
    )
    auditSec.appendChild(genBriefBtn)

    if (brief) {
      const metaLine = el(
        'div',
        'cv-helper',
        `作者：@${brief.authorBot}${brief.verifierBot ? ` · 盲审者：@${brief.verifierBot}` : ''}${brief.commitSha ? ` · #${brief.commitSha.slice(0, 8)}` : ''} · 生成于 ${formatTimeShort(brief.generatedAt)}`
      )
      auditSec.appendChild(metaLine)

      const details = el('details', 'cv-details')
      details.open = true
      const summary = el('summary', 'cv-details-summary')
      summary.append(
        el('span', undefined, 'AUDIT_INDEX.md 纯净简报（已剥离试错噪声）'),
        el('span', 'cv-helper', '展开 / 收起')
      )
      const pre = el('pre', 'cv-code-preview')
      pre.textContent = brief.briefMarkdown
      details.append(summary, pre)

      const copyBriefBtn = el('button', 'cv-btn cv-btn--sm', '复制 AUDIT_INDEX 简报')
      copyBriefBtn.type = 'button'
      copyBriefBtn.addEventListener('click', () => {
        if (navigator.clipboard?.writeText) {
          void navigator.clipboard
            .writeText(brief.briefMarkdown)
            .then(() => this.showToast('已复制冷启动盲审简报'))
        }
      })
      auditSec.append(details, copyBriefBtn)
    }

    // Strict Anti-Self-Review Bot Filter (`SELF_APPROVAL_BLOCKED`)
    const eligibleVerifiers = filterIndependentVerifierBots(this.bots, branch)
    const antiSelfNotice = el(
      'div',
      'cv-audit-notice',
      `已自动排除作者本人 @${branch.assigneeBot} 防止自审（SELF_APPROVAL_BLOCKED）`
    )
    auditSec.appendChild(antiSelfNotice)

    const dispatchField = el('div', 'cv-field')
    dispatchField.appendChild(el('label', 'cv-label', '选择独立盲审 Bot（严格排除作者本人）'))
    const verifyBotSelect = el('select', 'cv-select')
    verifyBotSelect.setAttribute('data-role', 'blind-verify-bot-select')
    for (const bot of eligibleVerifiers) {
      const opt = el('option', undefined, `${bot.name} (${bot.agent})`)
      opt.value = bot.name
      if (
        brief?.verifierBot &&
        bot.name.trim().toLowerCase() === brief.verifierBot.trim().toLowerCase()
      ) {
        opt.selected = true
      }
      verifyBotSelect.appendChild(opt)
    }
    if (eligibleVerifiers.length === 0) {
      const opt = el('option', undefined, '暂无可用的其他独立 Bot')
      opt.value = ''
      verifyBotSelect.appendChild(opt)
    }
    verifyBotSelect.disabled = this.isWriteLocked || isBusy || eligibleVerifiers.length === 0
    dispatchField.appendChild(verifyBotSelect)

    const dispatchVerifyBtn = el('button', 'cv-btn cv-btn--teal', '派发独立盲审')
    dispatchVerifyBtn.type = 'button'
    dispatchVerifyBtn.setAttribute('data-action', 'dispatch-blind-verify')
    dispatchVerifyBtn.disabled = this.isWriteLocked || isBusy || eligibleVerifiers.length === 0
    dispatchVerifyBtn.addEventListener('click', () => {
      const verifierBot = verifyBotSelect.value.trim()
      if (!verifierBot) {
        this.showToast('请先选择独立的盲审 Bot')
        return
      }
      void this.handleDispatchBlindVerify(branch, verifierBot)
    })
    auditSec.append(dispatchField, dispatchVerifyBtn)

    // Record blind-review verdict form (strictly pinned to sandboxId, branchId, commitSha, verifierDispatchId)
    this.reconcilePinnedVerdictDrafts()
    const canRecordVerdict =
      brief?.verifierStatus === 'dispatched' &&
      Boolean(brief.verifierDispatchId?.trim()) &&
      Boolean(brief.commitSha?.trim())
    const pinnedCommitSha = brief?.commitSha ?? ''
    const pinnedDispatchId = brief?.verifierDispatchId ?? ''
    let activeVerdictDraft = this.verdictDraftByBranch.get(branch.id)
    if (
      canRecordVerdict &&
      (!activeVerdictDraft ||
        activeVerdictDraft.sandboxId !== this.doc.id ||
        activeVerdictDraft.commitSha !== pinnedCommitSha ||
        activeVerdictDraft.verifierDispatchId !== pinnedDispatchId)
    ) {
      const defaultBot =
        (brief?.verifierBot &&
          eligibleVerifiers.some(
            (b) => b.name.trim().toLowerCase() === brief.verifierBot!.trim().toLowerCase()
          ) &&
          brief.verifierBot) ||
        eligibleVerifiers[0]?.name ||
        ''
      activeVerdictDraft = {
        sandboxId: this.doc.id,
        branchId: branch.id,
        commitSha: pinnedCommitSha,
        verifierDispatchId: pinnedDispatchId,
        verifierBot: defaultBot,
        verdict: 'passed',
        summary: ''
      }
      this.verdictDraftByBranch.set(branch.id, activeVerdictDraft)
    }

    const verdictBox = el('div', 'cv-inline-form')
    verdictBox.appendChild(el('div', 'cv-label', '登记独立盲审结论（recordVerifyVerdict）'))
    const verdictGrid = el('div', 'cv-grid-2')

    const verdictBotSelect = el('select', 'cv-select')
    verdictBotSelect.setAttribute('data-role', 'verdict-bot-select')
    for (const bot of eligibleVerifiers) {
      const opt = el('option', undefined, `@${bot.name}`)
      opt.value = bot.name
      if (
        (activeVerdictDraft?.verifierBot ?? brief?.verifierBot)?.trim().toLowerCase() ===
        bot.name.trim().toLowerCase()
      ) {
        opt.selected = true
      }
      verdictBotSelect.appendChild(opt)
    }
    verdictBotSelect.disabled =
      this.isWriteLocked || isBusy || !canRecordVerdict || eligibleVerifiers.length === 0
    verdictBotSelect.addEventListener('change', () => {
      if (activeVerdictDraft) activeVerdictDraft.verifierBot = verdictBotSelect.value.trim()
    })

    const verdictSelect = el('select', 'cv-select')
    verdictSelect.setAttribute('data-role', 'verdict-status-select')
    const verdictOpts: [VerifyVerdict, string][] = [
      ['passed', '✓ 通过（passed）'],
      ['changes_requested', '↺ 退回修订（changes_requested）']
    ]
    for (const [val, txt] of verdictOpts) {
      const opt = el('option', undefined, txt)
      opt.value = val
      if ((activeVerdictDraft?.verdict ?? brief?.verifierStatus) === val) opt.selected = true
      verdictSelect.appendChild(opt)
    }
    verdictSelect.disabled = this.isWriteLocked || isBusy || !canRecordVerdict
    verdictSelect.addEventListener('change', () => {
      if (activeVerdictDraft) activeVerdictDraft.verdict = verdictSelect.value as VerifyVerdict
    })
    verdictGrid.append(verdictBotSelect, verdictSelect)

    const verdictSummary = el('textarea', 'cv-textarea')
    verdictSummary.style.minHeight = '54px'
    verdictSummary.placeholder = '填写盲审复核结论或需修订要点……'
    verdictSummary.value = activeVerdictDraft?.summary ?? ''
    verdictSummary.disabled = this.isWriteLocked || isBusy || !canRecordVerdict
    verdictSummary.addEventListener('input', () => {
      if (activeVerdictDraft) activeVerdictDraft.summary = verdictSummary.value
    })

    const recordVerdictBtn = el('button', 'cv-btn cv-btn--primary cv-btn--sm', '记录盲审结论')
    recordVerdictBtn.type = 'button'
    recordVerdictBtn.setAttribute('data-action', 'record-verify-verdict')
    recordVerdictBtn.disabled =
      this.isWriteLocked || isBusy || !canRecordVerdict || eligibleVerifiers.length === 0
    recordVerdictBtn.addEventListener('click', () => {
      const verifierBot = verdictBotSelect.value.trim()
      const verdict = verdictSelect.value as VerifyVerdict
      const summaryText = verdictSummary.value.trim()
      if (!verifierBot) {
        this.showToast('请选择独立的盲审 Bot')
        return
      }
      if (!summaryText) {
        const msg = '请填写具体的盲审复核结论说明，禁止空白自动填充通过结论。'
        this.gateErrorByBranch.set(branch.id, msg)
        this.renderDrawer()
        this.showToast(msg)
        return
      }
      void this.handleRecordVerifyVerdict(
        branch,
        verifierBot,
        verdict,
        summaryText,
        pinnedCommitSha,
        pinnedDispatchId
      )
    })

    verdictBox.append(verdictGrid, verdictSummary, recordVerdictBtn)
    auditSec.appendChild(verdictBox)
    this.drawerBodyEl.appendChild(auditSec)
  }

  private renderBranchActivityTab(
    branch: BranchNode,
    workLog: BranchWorkItem[],
    artifacts: BranchArtifact[],
    doneWorkCount: number
  ): void {
    const lanePalette = getLanePalette(branch.laneColor, this.theme)
    const canEdit =
      !this.isWriteLocked && (branch.status === 'draft' || branch.status === 'discussing')

    // Concrete Summary Strip
    const strip = el('div', 'cv-summary-strip')
    const headRow = el('div', 'cv-row cv-row--between')
    const botChip = el('span', 'cv-pill')
    botChip.style.background = lanePalette.badgeBg
    botChip.style.color = lanePalette.badgeText
    botChip.append(
      el('span', 'cv-pill-dot'),
      el('span', undefined, `@${branch.assigneeBot} · ${lanePalette.label}`)
    )
    const statusBadge = el('span', 'cv-pill cv-pill--active', BRANCH_STATUS_LABELS[branch.status])
    headRow.append(botChip, statusBadge)

    const metrics = el('div', 'cv-summary-metrics')
    const metricItems: [string, string][] = [
      [workLog.length > 0 ? `${doneWorkCount}/${workLog.length} 项` : '0 项', '工作项完成'],
      [`${branch.replies.length} 轮`, '分支深聊'],
      [`${artifacts.length} 项`, '关联产出']
    ]
    for (const [val, label] of metricItems) {
      const box = el('div', 'cv-metric-card')
      box.append(el('div', 'cv-metric-value', val), el('div', 'cv-metric-label', label))
      metrics.appendChild(box)
    }

    const qCallout = el('div', 'cv-question-callout', `议题：${branch.question || '（未填写）'}`)

    const actionRow = el('div', 'cv-row')
    const syncReplyBtn = el('button', 'cv-btn cv-btn--teal cv-btn--sm', '↻ 同步 Bot 回复')
    syncReplyBtn.type = 'button'
    syncReplyBtn.setAttribute('data-action', 'sync-reply')
    syncReplyBtn.disabled = !canEdit
    syncReplyBtn.addEventListener('click', () => void this.handleSyncReply(branch))

    const focusBtn = el('button', 'cv-btn cv-btn--sm', '◎ 画布居中')
    focusBtn.type = 'button'
    focusBtn.addEventListener('click', () =>
      this.canvas.focusTarget({ kind: 'branch', id: branch.id })
    )

    const dispatchBtn = el('button', 'cv-btn cv-btn--sm', branch.dispatch ? '重新派发' : '派发 Bot')
    dispatchBtn.type = 'button'
    dispatchBtn.setAttribute('data-action', 'dispatch-bot')
    dispatchBtn.disabled = !canEdit
    dispatchBtn.addEventListener('click', () => void this.handleDispatchBranch(branch))

    actionRow.append(syncReplyBtn, focusBtn, dispatchBtn)
    strip.append(headRow, metrics, qCallout, actionRow)
    this.drawerBodyEl.appendChild(strip)

    // Quick-jump pill bar so work items, artifacts, and conversation thread are immediately scannable
    const quickJump = el('div', 'cv-quick-jump')
    const jumpTo = (targetEl: HTMLElement) => {
      if (typeof targetEl.scrollIntoView === 'function') {
        targetEl.scrollIntoView({ behavior: 'smooth', block: 'start' })
      }
    }

    // Block A: What Was Done (Work Log Execution Checklist)
    const workSec = el('div', 'cv-section')
    workSec.setAttribute('data-activity-section', 'work')
    // Block B & C containers declared upfront so quick-jump pills wire directly
    const artSec = el('div', 'cv-section')
    artSec.setAttribute('data-activity-section', 'artifacts')
    const threadSec = el('div', 'cv-section')
    threadSec.setAttribute('data-activity-section', 'thread')

    const makeJumpPill = (
      icon: string,
      label: string,
      count: string,
      targetEl: HTMLElement,
      key: string
    ) => {
      const btn = el('button', 'cv-jump-pill')
      btn.type = 'button'
      btn.setAttribute('data-jump-target', key)
      btn.append(el('span', undefined, `${icon} ${label}`), el('span', 'cv-jump-count', count))
      btn.addEventListener('click', () => jumpTo(targetEl))
      return btn
    }
    quickJump.append(
      makeJumpPill('✓', '执行清单', `${doneWorkCount}/${workLog.length}`, workSec, 'work'),
      makeJumpPill('📄', '关联产出', `${artifacts.length}`, artSec, 'artifacts'),
      makeJumpPill('💬', '完整对话', `${branch.replies.length}轮`, threadSec, 'thread')
    )
    this.drawerBodyEl.appendChild(quickJump)

    const workHead = el('div', 'cv-section-title')
    workHead.appendChild(
      el('span', undefined, `具体干了什么 · 执行清单 (${doneWorkCount}/${workLog.length})`)
    )
    if (canEdit) {
      const toggleAddBtn = el(
        'button',
        'cv-btn cv-btn--sm',
        this.addWorkFormOpen ? '收起' : '+ 记录一项进展'
      )
      toggleAddBtn.type = 'button'
      toggleAddBtn.setAttribute('data-action', 'toggle-add-work')
      toggleAddBtn.addEventListener('click', () => {
        this.addWorkFormOpen = !this.addWorkFormOpen
        this.renderDrawer()
      })
      workHead.appendChild(toggleAddBtn)
    }
    workSec.appendChild(workHead)

    const workList = el('div', 'cv-work-list')
    if (workLog.length === 0) {
      workList.appendChild(
        el(
          'div',
          'cv-helper',
          '尚未记录具体执行项。派发 Bot、同步回复或点击上方「+ 记录一项进展」会自动沉淀执行清单。'
        )
      )
    } else {
      for (const item of workLog) {
        const card = el('div', `cv-work-card${item.status === 'blocked' ? ' is-blocked' : ''}`)
        card.setAttribute('data-work-id', item.id)

        const top = el('div', 'cv-work-top')
        const badges = el('div', 'cv-work-badges')
        const statusMeta = WORK_STATUS_META[item.status]
        const statusBtn = el(
          'button',
          `cv-work-status-btn cv-work-status--${item.status}`,
          `${statusMeta.symbol} ${statusMeta.label}`
        )
        statusBtn.type = 'button'
        statusBtn.disabled = !canEdit
        statusBtn.title = canEdit ? '点击切换状态（进行中 → 已完成 → 阻塞）' : statusMeta.label
        statusBtn.addEventListener(
          'click',
          () => void this.handleToggleWorkItem(branch, item.id, nextWorkStatus(item.status))
        )

        const kindMeta = WORK_KIND_META[item.kind]
        const kindTag = el('span', 'cv-work-kind', `${kindMeta.icon} ${kindMeta.label}`)
        badges.append(statusBtn, kindTag)

        const meta = el(
          'span',
          'cv-work-meta',
          `${item.actor} · ${formatTimeShort(item.timestamp)}`
        )
        top.append(badges, meta)

        card.append(top, el('div', 'cv-work-title', item.title))
        if (item.detail) {
          card.appendChild(el('div', 'cv-work-detail', item.detail))
        }
        if (item.evidence) {
          const foot = el('div', 'cv-work-foot')
          foot.appendChild(el('span', 'cv-evidence-pill', `证据 · ${item.evidence}`))
          card.appendChild(foot)
        }
        workList.appendChild(card)
      }
    }
    workSec.appendChild(workList)

    if (canEdit && this.addWorkFormOpen) {
      const form = el('div', 'cv-inline-form')
      const grid = el('div', 'cv-grid-2')

      const kindField = el('div', 'cv-field')
      kindField.appendChild(el('label', 'cv-label', '类型'))
      const kindSelect = el('select', 'cv-select')
      for (const k of ['research', 'code', 'test', 'decision', 'note'] as BranchWorkKind[]) {
        const opt = el('option', undefined, `${WORK_KIND_META[k].icon} ${WORK_KIND_META[k].label}`)
        opt.value = k
        kindSelect.appendChild(opt)
      }
      kindField.appendChild(kindSelect)

      const statusField = el('div', 'cv-field')
      statusField.appendChild(el('label', 'cv-label', '状态'))
      const statusSelect = el('select', 'cv-select')
      for (const st of ['done', 'in_progress', 'blocked'] as BranchWorkStatus[]) {
        const opt = el(
          'option',
          undefined,
          `${WORK_STATUS_META[st].symbol} ${WORK_STATUS_META[st].label}`
        )
        opt.value = st
        statusSelect.appendChild(opt)
      }
      statusField.appendChild(statusSelect)
      grid.append(kindField, statusField)

      const titleInput = el('input', 'cv-input')
      titleInput.placeholder = '具体做了什么（例如：完成并发合并压测验证）'
      const detailArea = el('textarea', 'cv-textarea')
      detailArea.style.minHeight = '52px'
      detailArea.placeholder = '关键发现、做法或边界说明（可选）'
      const evidenceInput = el('input', 'cv-input')
      evidenceInput.placeholder = '具体证据：文件路径 / 测试通过数 / commit ref（可选）'

      const btnRow = el('div', 'cv-row')
      const saveBtn = el('button', 'cv-btn cv-btn--primary cv-btn--sm', '保存进展')
      saveBtn.type = 'button'
      saveBtn.addEventListener('click', () => {
        const title = titleInput.value.trim()
        if (!title) {
          this.showToast('请填写进展标题')
          titleInput.focus()
          return
        }
        void this.handleAddWorkItem(branch, {
          kind: kindSelect.value as BranchWorkKind,
          status: statusSelect.value as BranchWorkStatus,
          title,
          detail: detailArea.value.trim() || undefined,
          evidence: evidenceInput.value.trim() || undefined
        })
      })
      const cancelBtn = el('button', 'cv-btn cv-btn--sm', '取消')
      cancelBtn.type = 'button'
      cancelBtn.addEventListener('click', () => {
        this.addWorkFormOpen = false
        this.renderDrawer()
      })
      btnRow.append(saveBtn, cancelBtn)
      form.append(grid, titleInput, detailArea, evidenceInput, btnRow)
      workSec.appendChild(form)
    }
    this.drawerBodyEl.appendChild(workSec)

    // Block B: Linked Artifacts & Evidence
    const artHead = el('div', 'cv-section-title')
    artHead.appendChild(el('span', undefined, `关联产出与证据 (${artifacts.length})`))
    if (canEdit) {
      const toggleArtBtn = el(
        'button',
        'cv-btn cv-btn--sm',
        this.addArtifactFormOpen ? '收起' : '+ 添加产出'
      )
      toggleArtBtn.type = 'button'
      toggleArtBtn.setAttribute('data-action', 'toggle-add-artifact')
      toggleArtBtn.addEventListener('click', () => {
        this.addArtifactFormOpen = !this.addArtifactFormOpen
        this.renderDrawer()
      })
      artHead.appendChild(toggleArtBtn)
    }
    artSec.appendChild(artHead)

    const artList = el('div', 'cv-artifact-list')
    if (artifacts.length === 0) {
      artList.appendChild(
        el('div', 'cv-helper', '暂无关联产出物。可挂载具体代码文件、测试套件、PR 或文档引用。')
      )
    } else {
      for (const art of artifacts) {
        const card = el('div', 'cv-artifact-card')
        const main = el('div', 'cv-artifact-main')
        const head = el('div', 'cv-artifact-head')
        const meta = ARTIFACT_KIND_META[art.kind]
        head.append(
          el('span', 'cv-artifact-kind', `${meta.icon} ${meta.label}`),
          el('span', 'cv-artifact-label', art.label)
        )
        main.append(head, el('div', 'cv-artifact-ref', art.ref))
        if (art.note) main.appendChild(el('div', 'cv-artifact-note', art.note))

        const artActions = el('div', 'cv-row')
        let isHttpRef = false
        try {
          const parsedUrl = new URL(art.ref)
          isHttpRef = parsedUrl.protocol === 'https:' || parsedUrl.protocol === 'http:'
        } catch {
          isHttpRef = false
        }
        if (isHttpRef) {
          const openLink = el('a', 'cv-btn cv-btn--sm', '打开 ↗')
          openLink.href = art.ref
          openLink.target = '_blank'
          openLink.rel = 'noopener noreferrer'
          artActions.appendChild(openLink)
        }
        const copyBtn = el('button', 'cv-btn cv-btn--sm', '复制')
        copyBtn.type = 'button'
        copyBtn.title = `复制引用：${art.ref}`
        copyBtn.addEventListener('click', () => {
          if (navigator.clipboard?.writeText) {
            void navigator.clipboard
              .writeText(art.ref)
              .then(() => this.showToast(`已复制：${art.ref}`))
          } else {
            this.showToast(`引用：${art.ref}`)
          }
        })
        artActions.appendChild(copyBtn)
        card.append(main, artActions)
        artList.appendChild(card)
      }
    }
    artSec.appendChild(artList)

    if (canEdit && this.addArtifactFormOpen) {
      const form = el('div', 'cv-inline-form')
      const grid = el('div', 'cv-grid-2')
      const kindSelect = el('select', 'cv-select')
      for (const k of ['file', 'test', 'pr', 'commit', 'doc', 'link'] as BranchArtifactKind[]) {
        const opt = el(
          'option',
          undefined,
          `${ARTIFACT_KIND_META[k].icon} ${ARTIFACT_KIND_META[k].label}`
        )
        opt.value = k
        kindSelect.appendChild(opt)
      }
      const labelInput = el('input', 'cv-input')
      labelInput.placeholder = '产出名称（如：布局引擎）'
      grid.append(kindSelect, labelInput)

      const refInput = el('input', 'cv-input')
      refInput.placeholder = '路径或引用（如：editor/layout.ts 或 PR #12）'
      const noteInput = el('input', 'cv-input')
      noteInput.placeholder = '补充说明（可选）'

      const btnRow = el('div', 'cv-row')
      const saveBtn = el('button', 'cv-btn cv-btn--primary cv-btn--sm', '添加产出')
      saveBtn.type = 'button'
      saveBtn.addEventListener('click', () => {
        const label = labelInput.value.trim()
        const ref = refInput.value.trim()
        if (!label || !ref) {
          this.showToast('请填写产出名称和路径/引用')
          return
        }
        void this.handleAddArtifact(branch, {
          kind: kindSelect.value as BranchArtifactKind,
          label,
          ref,
          note: noteInput.value.trim() || undefined
        })
      })
      const cancelBtn = el('button', 'cv-btn cv-btn--sm', '取消')
      cancelBtn.type = 'button'
      cancelBtn.addEventListener('click', () => {
        this.addArtifactFormOpen = false
        this.renderDrawer()
      })
      btnRow.append(saveBtn, cancelBtn)
      form.append(grid, refInput, noteInput, btnRow)
      artSec.appendChild(form)
    }
    this.drawerBodyEl.appendChild(artSec)

    // Block C: Full Multi-Turn Conversation Thread + Inline Follow-Up Composer
    const threadHead = el('div', 'cv-section-title')
    threadHead.append(
      el('span', undefined, `分支完整对话记录 (${branch.replies.length} 轮)`),
      el('span', 'cv-helper', '全部隔离在本分支，不污染主线')
    )
    threadSec.appendChild(threadHead)

    const thread = el('div', 'cv-thread')
    if (branch.replies.length === 0) {
      thread.appendChild(
        el(
          'div',
          'cv-helper',
          '暂无分支对话记录。点击「同步 Bot 回复」拉取深聊内容，或在下方直接追问此分支。'
        )
      )
    } else {
      for (const reply of branch.replies) {
        const role = inferReplyRole(reply, branch.assigneeBot)
        const bubble = el('div', `cv-bubble cv-bubble--${role}`)
        const head = el('div', 'cv-bubble-head')
        const authorSpan = el('span', 'cv-bubble-author')
        authorSpan.appendChild(
          el('span', undefined, role === 'bot' ? `@${reply.author}` : reply.author)
        )
        authorSpan.appendChild(
          el('span', 'cv-role-tag', role === 'owner' ? '我方' : role === 'bot' ? 'Bot' : '系统')
        )
        const timeSpan = el(
          'span',
          undefined,
          `${reply.source === 'bot-cli' ? 'CLI 同步' : '分支内记录'} · ${formatTimeShort(reply.capturedAt)}`
        )
        head.append(authorSpan, timeSpan)

        const body = el('div', 'cv-bubble-body')
        appendFormattedMessageBody(body, reply.content)
        bubble.append(head, body)
        thread.appendChild(bubble)
      }
    }
    threadSec.appendChild(thread)

    if (canEdit) {
      const composer = el('div', 'cv-composer')
      const followupArea = el('textarea', 'cv-textarea')
      followupArea.style.minHeight = '62px'
      followupArea.placeholder = `向 @${branch.assigneeBot} 继续追问此分支细节（仅留在本分支，绝不污染主线）……`

      const bottomRow = el('div', 'cv-row cv-row--between')
      const sendToBotCheck = el('input')
      sendToBotCheck.type = 'checkbox'
      sendToBotCheck.checked = Boolean(branch.dispatch)
      sendToBotCheck.disabled = !branch.dispatch
      const checkLabel = el('label', 'cv-checkbox-row')
      checkLabel.append(
        sendToBotCheck,
        el(
          'span',
          undefined,
          branch.dispatch ? `同时发给 @${branch.assigneeBot}` : '仅本地记录（未派发）'
        )
      )

      const sendBtn = el('button', 'cv-btn cv-btn--teal cv-btn--sm', '继续追问此分支 →')
      sendBtn.type = 'button'
      sendBtn.setAttribute('data-action', 'send-followup')
      sendBtn.addEventListener('click', () => {
        const content = followupArea.value.trim()
        if (!content) {
          this.showToast('请先输入追问内容')
          followupArea.focus()
          return
        }
        void this.handleSendFollowup(branch, content, sendToBotCheck.checked)
      })
      bottomRow.append(checkLabel, sendBtn)
      composer.append(followupArea, bottomRow)
      threadSec.appendChild(composer)
    }
    this.drawerBodyEl.appendChild(threadSec)
  }

  private renderBranchBriefTab(branch: BranchNode): void {
    const briefSec = el('div', 'cv-section cv-section--card')
    const briefHeader = el('div', 'cv-section-title')
    briefHeader.appendChild(el('span', undefined, '派发给 Bot 的完整前情提要（Context Brief）'))
    let briefText = branch.contextBrief
    if (!briefText) {
      try {
        briefText = compileContextBrief(
          this.doc,
          branch.parentMainNodeId,
          branch.title,
          branch.question
        )
      } catch (err) {
        briefText = `⚠️ ${err instanceof Error ? err.message : String(err)}`
      }
    }

    const btnRow = el('div', 'cv-row')
    const copyBriefBtn = el('button', 'cv-btn cv-btn--sm', '复制前情提要')
    copyBriefBtn.type = 'button'
    copyBriefBtn.addEventListener('click', () => {
      if (navigator.clipboard?.writeText) {
        void navigator.clipboard.writeText(briefText).then(() => this.showToast('已复制前情提要'))
      }
    })

    const canRecompile =
      !this.isWriteLocked && (branch.status === 'draft' || branch.status === 'discussing')
    const recompileBtn = el('button', 'cv-btn cv-btn--sm', '从当前主线重新编译')
    recompileBtn.type = 'button'
    recompileBtn.disabled = !canRecompile
    recompileBtn.addEventListener('click', () => {
      if (this.isWriteLocked || recompileBtn.disabled) return
      void this.handleRecompileBranchBrief(branch, recompileBtn)
    })

    btnRow.append(copyBriefBtn, recompileBtn)
    const briefPre = el('pre', 'cv-code-preview', briefText)
    briefPre.style.maxHeight = '520px'
    briefSec.append(briefHeader, btnRow, briefPre)
    this.drawerBodyEl.appendChild(briefSec)
  }

  private async handleRecompileBranchBrief(
    branch: BranchNode,
    btn?: HTMLButtonElement
  ): Promise<void> {
    if (this.isWriteLocked || this.busyAction) return
    const startDocId = this.doc.id
    const startGen = this.docGeneration
    this.busyAction = true
    if (btn) btn.disabled = true
    try {
      let fresh: string | undefined
      if (this.connectionMode === 'connected') {
        const res = await this.callWorkerDetailed<{ brief: string }>(
          'cognivein.branch.previewBrief',
          {
            sandboxId: this.doc.id,
            parentMainNodeId: branch.parentMainNodeId,
            title: branch.title,
            question: branch.question,
            assigneeBot: branch.assigneeBot
          }
        )
        if (res.ok && res.data?.brief) {
          fresh = res.data.brief
        } else if (!res.ok && (!res.offline || this.connectionMode === 'connected')) {
          this.showToast(`前情提要重新编译失败：${res.message}`)
          return
        }
      }
      if (fresh === undefined) {
        try {
          fresh = compileContextBrief(
            this.doc,
            branch.parentMainNodeId,
            branch.title,
            branch.question
          )
        } catch (err) {
          const msg = err instanceof Error ? err.message : String(err)
          this.showToast(`前情提要重新编译失败：${msg}`)
          return
        }
      }
      if (this.isWriteLocked || this.doc.id !== startDocId || this.docGeneration !== startGen) {
        return
      }
      const nextBrief = fresh
      this.docGeneration += 1
      this.doc = this.sync.update((draft) => {
        const target = draft.branches.find((b) => b.id === branch.id)
        if (!target) return
        target.contextBrief = nextBrief
        target.updatedAt = Date.now()
      })
      this.markManualEditAndSync()
      this.renderDrawer()
      this.showToast('已根据最新主线与已锁死结论重新编译前情提要')
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err)
      this.showToast(`前情提要重新编译失败：${msg}`)
    } finally {
      this.busyAction = false
      if (btn) {
        btn.disabled = !(
          !this.isWriteLocked &&
          (branch.status === 'draft' || branch.status === 'discussing')
        )
      }
    }
  }

  private renderBranchDecisionTab(branch: BranchNode): void {
    // Lifecycle stepper
    const stepper = el('div', 'cv-stepper')
    const steps: [BranchNode['status'], string][] = [
      ['draft', '1. 草稿'],
      ['discussing', '2. 深聊'],
      ['locked', '3. 锁死'],
      ['merged', '4. 合入']
    ]
    const orderMap: Record<BranchNode['status'], number> = {
      draft: 0,
      discussing: 1,
      locked: 2,
      merged: 3,
      abandoned: 0
    }
    const currentIdx = orderMap[branch.status]
    steps.forEach(([key, label], idx) => {
      const cls =
        idx < currentIdx
          ? 'cv-step is-done'
          : idx === currentIdx && branch.status !== 'abandoned'
            ? 'cv-step is-active'
            : 'cv-step'
      const stepEl = el('div', cls, label)
      stepEl.setAttribute('data-step', key)
      stepper.appendChild(stepEl)
    })
    this.drawerBodyEl.appendChild(stepper)

    if (branch.decision && (branch.status === 'locked' || branch.status === 'merged')) {
      const sealSec = el('div', 'cv-section cv-section--seal')
      const sealHeader = el('div', 'cv-section-title')
      sealHeader.append(
        el('span', undefined, '🔒 拍板锁死印章'),
        el('span', 'cv-seal-hash', `#${branch.decision.sealHash}`)
      )
      sealSec.appendChild(sealHeader)
      sealSec.appendChild(el('div', 'cv-reply-body', branch.decision.conclusion))

      if (branch.decision.constraints.length > 0) {
        sealSec.appendChild(el('div', 'cv-label', '关键约束'))
        for (const c of branch.decision.constraints) {
          sealSec.appendChild(el('div', 'cv-helper', `• ${c}`))
        }
      }
      if (branch.decision.rejectedOptions.length > 0) {
        sealSec.appendChild(el('div', 'cv-label', '已排除方案'))
        for (const r of branch.decision.rejectedOptions) {
          sealSec.appendChild(el('div', 'cv-helper', `✕ ${r}`))
        }
      }

      if (branch.status === 'locked') {
        const isHalted =
          branch.strikeState?.phase === 'strike_3_halted' || branch.strikeState?.count === 3
        const digestTitle = el('div', 'cv-label', '合回主线精简摘要预览（Merge Digest）')
        const digestPre = el('pre', 'cv-code-preview', compileMergeDigest(branch))

        if (isHalted) {
          const haltWarn = el('div', 'cv-halt-banner')
          haltWarn.append(
            el('div', 'cv-halt-title', '⛔ Strike 3/3 熔断中 · 禁止合回主线'),
            el(
              'div',
              'cv-halt-desc',
              branch.strikeState?.haltedReason ||
                '请先在「质检门禁」页签人工解除熔断后再执行合回主线。'
            )
          )
          sealSec.appendChild(haltWarn)
        }

        const deliverRow = el('label', 'cv-checkbox-row')
        const deliverCheck = el('input')
        deliverCheck.type = 'checkbox'
        deliverCheck.checked = this.connectionMode === 'connected'
        deliverRow.append(
          deliverCheck,
          el(
            'span',
            undefined,
            `合入时同步推送精简摘要给主线 Bot（${this.doc.mainTarget?.botName ?? 'neon4'}）`
          )
        )

        const btnRow = el('div', 'cv-row')
        const mergeBtn = el('button', 'cv-btn cv-btn--teal', '⤢ 一键合回主线')
        mergeBtn.type = 'button'
        mergeBtn.setAttribute('data-action', 'merge-branch')
        mergeBtn.disabled = this.isWriteLocked || isHalted
        mergeBtn.addEventListener(
          'click',
          () => void this.handleMergeBranch(branch, deliverCheck.checked)
        )

        const reopenBtn = el('button', 'cv-btn', '重新打开讨论')
        reopenBtn.type = 'button'
        reopenBtn.disabled = this.isWriteLocked
        reopenBtn.addEventListener('click', () => void this.handleReopenBranch(branch))

        btnRow.append(mergeBtn, reopenBtn)
        sealSec.append(digestTitle, digestPre, deliverRow, btnRow)
      } else if (branch.mergedMainNodeId) {
        const jumpMergedBtn = el('button', 'cv-link-item')
        jumpMergedBtn.type = 'button'
        jumpMergedBtn.append(
          el('span', undefined, '⤢ 已合入主线节点'),
          el('span', 'cv-helper', '定位主线节点 →')
        )
        jumpMergedBtn.addEventListener('click', () => {
          this.selection = { kind: 'main', id: branch.mergedMainNodeId! }
          this.canvas.focusTarget(this.selection)
          this.renderCanvas()
          this.renderDrawer()
        })
        sealSec.appendChild(jumpMergedBtn)
      }

      this.drawerBodyEl.appendChild(sealSec)
    } else {
      const isHalted =
        branch.strikeState?.phase === 'strike_3_halted' || branch.strikeState?.count === 3
      const lockSec = el('div', 'cv-section')
      lockSec.appendChild(el('div', 'cv-section-title', '🔒 拍板锁死决策（Decision Lock）'))

      if (isHalted) {
        const haltWarn = el('div', 'cv-halt-banner')
        haltWarn.append(
          el('div', 'cv-halt-title', '⛔ Strike 3/3 熔断中 · 禁止拍板锁死'),
          el(
            'div',
            'cv-halt-desc',
            branch.strikeState?.haltedReason ||
              '请先在「质检门禁」页签人工解除熔断后再执行拍板锁死。'
          )
        )
        lockSec.appendChild(haltWarn)
      }

      const concField = el('div', 'cv-field')
      concField.appendChild(el('label', 'cv-label', '拍板结论（必填）'))
      const concArea = el('textarea', 'cv-textarea')
      concArea.placeholder = '提炼本分支讨论收敛后的最终拍板结论……'
      concArea.value = branch.decision?.conclusion ?? ''
      concArea.readOnly = this.isWriteLocked
      concArea.disabled = this.isWriteLocked || isHalted
      concField.appendChild(concArea)

      const consField = el('div', 'cv-field')
      consField.appendChild(el('label', 'cv-label', '关键约束（每行一条）'))
      const consArea = el('textarea', 'cv-textarea')
      consArea.style.minHeight = '56px'
      consArea.placeholder = '例如：必须保持零外部依赖\n必须兼容明暗主题'
      consArea.value = (branch.decision?.constraints ?? []).join('\n')
      consArea.readOnly = this.isWriteLocked
      consArea.disabled = this.isWriteLocked || isHalted
      consField.appendChild(consArea)

      const rejField = el('div', 'cv-field')
      rejField.appendChild(el('label', 'cv-label', '已排除方案及理由（每行一条）'))
      const rejArea = el('textarea', 'cv-textarea')
      rejArea.style.minHeight = '52px'
      rejArea.placeholder = '例如：方案 B 复杂度过高，已放弃'
      rejArea.value = (branch.decision?.rejectedOptions ?? []).join('\n')
      rejArea.readOnly = this.isWriteLocked
      rejArea.disabled = this.isWriteLocked || isHalted
      rejField.appendChild(rejArea)

      const lockBtn = el('button', 'cv-btn cv-btn--primary', '🔒 确认拍板锁死')
      lockBtn.type = 'button'
      lockBtn.setAttribute('data-action', 'lock-branch')
      lockBtn.disabled = this.isWriteLocked || isHalted
      lockBtn.addEventListener(
        'click',
        () =>
          void this.handleLockBranch(
            branch,
            concArea.value.trim(),
            parseLines(consArea.value),
            parseLines(rejArea.value)
          )
      )

      lockSec.append(concField, consField, rejField, lockBtn)
      this.drawerBodyEl.appendChild(lockSec)
    }
  }

  private renderArchiveDrawer(): void {
    const sec = el('div', 'cv-section')
    sec.appendChild(el('div', 'cv-section-title', '归档冻结与 Markdown 决策报告'))

    const summaryField = el('div', 'cv-field')
    summaryField.appendChild(el('label', 'cv-label', '归档总结'))
    const summaryArea = el('textarea', 'cv-textarea')
    summaryArea.value = this.doc.archive?.archiveSummary ?? this.doc.goal
    summaryArea.readOnly = this.isWriteLocked
    summaryArea.disabled = this.isWriteLocked
    summaryField.appendChild(summaryArea)

    const tagsField = el('div', 'cv-field')
    tagsField.appendChild(el('label', 'cv-label', '归档标签（逗号分隔）'))
    const tagsInput = el('input', 'cv-input')
    tagsInput.value = (this.doc.archive?.tags ?? this.doc.tags).join(', ')
    tagsInput.readOnly = this.isWriteLocked
    tagsInput.disabled = this.isWriteLocked
    tagsField.appendChild(tagsInput)

    const previewLabel = el('div', 'cv-label', 'Markdown 决策报告预览')
    const previewPre = el(
      'pre',
      'cv-code-preview',
      compileArchiveMarkdown(this.doc, summaryArea.value)
    )
    summaryArea.addEventListener('input', () => {
      previewPre.textContent = compileArchiveMarkdown(this.doc, summaryArea.value)
    })

    const btnRow = el('div', 'cv-row')
    const archiveBtn = el(
      'button',
      'cv-btn cv-btn--primary',
      this.doc.status === 'archived' ? '更新归档记录' : '归档并冻结当前沙盘'
    )
    archiveBtn.type = 'button'
    archiveBtn.setAttribute('data-action', 'confirm-archive')
    archiveBtn.disabled = this.isWriteLocked
    archiveBtn.addEventListener(
      'click',
      () =>
        void this.handleArchiveSandbox(
          summaryArea.value.trim(),
          tagsInput.value
            .split(/[,，]/)
            .map((s) => s.trim())
            .filter(Boolean)
        )
    )

    const exportBtn = el('button', 'cv-btn cv-btn--teal', '导出 Markdown 报告')
    exportBtn.type = 'button'
    exportBtn.setAttribute('data-action', 'export-markdown')
    exportBtn.addEventListener(
      'click',
      () => void this.handleExportMarkdown(summaryArea.value.trim())
    )

    btnRow.append(archiveBtn, exportBtn)
    sec.append(summaryField, tagsField, previewLabel, previewPre, btnRow)
    this.drawerBodyEl.appendChild(sec)
  }

  private formatGateRpcError(code: string | undefined, message: string): string {
    if (code === 'SELF_APPROVAL_BLOCKED' || message.includes('SELF_APPROVAL_BLOCKED')) {
      return `SELF_APPROVAL_BLOCKED：禁止作者本人自审或使用同一派发会话审批，请选择独立的盲审 Bot。（${message}）`
    }
    if (code === 'STRIKE_3_HALTED' || message.includes('STRIKE_3_HALTED')) {
      return `STRIKE_3_HALTED：分支已触发 3-Strike 熔断，自动修复已锁定，请先人工确认并解除熔断。`
    }
    if (code === 'GATE_TARGET_MISSING' || message.includes('GATE_TARGET_MISSING')) {
      return `GATE_TARGET_MISSING：未找到可检查的仓库目录，请先在上方填写 workspacePath。`
    }
    return code ? `[${code}] ${message}` : message
  }

  private async handleRunGate(
    branch: BranchNode,
    targetPath?: string,
    baseRef?: string
  ): Promise<void> {
    if (this.isWriteLocked) {
      this.showToast('当前为只读模式，无法执行 0-Token 门禁')
      return
    }
    if (this.gateBusyBranchId) return
    this.gateBusyBranchId = branch.id
    this.gateBusyLabel = '正在运行 0-Token 门禁…'
    this.gateErrorByBranch.delete(branch.id)
    this.gateOfflineNoticeByBranch.delete(branch.id)
    this.renderDrawer()
    try {
      const payload: Record<string, unknown> = {
        sandboxId: this.doc.id,
        branchId: branch.id
      }
      if (targetPath) payload.targetPath = targetPath
      if (baseRef) payload.baseRef = baseRef

      const sentGen = this.docGeneration
      const rpcRes = await this.callWorkerDetailed<{
        sandbox: CogniVeinDocument
        branch?: BranchNode
        report: GateReport
        strikeState: BranchStrikeState
      }>('cognivein.branch.runGate', payload)

      if (rpcRes.ok && rpcRes.data.sandbox) {
        this.applyHostSandboxResult(rpcRes.data.sandbox, sentGen)
        this.renderAll()
        const isHalted = rpcRes.data.strikeState.phase === 'strike_3_halted'
        const isBlocked = !isHalted && rpcRes.data.report.status === 'blocked'
        const toastMsg = isHalted
          ? `已触发 Strike 3 熔断（3/3）：${rpcRes.data.strikeState.haltedReason || '自动修复与合入已拦截'}`
          : isBlocked
            ? `0-Token 门禁受阻（${rpcRes.data.report.totalViolations} 项阻断 · Strike ${rpcRes.data.strikeState.count}/3）`
            : `0-Token 门禁完成：${GATE_STATUS_META[rpcRes.data.report.status].shortLabel} (${rpcRes.data.report.totalViolations} 违规)`
        this.showToast(toastMsg)
        return
      }
      if (!rpcRes.ok && !rpcRes.offline) {
        const formatted = this.formatGateRpcError(rpcRes.code, rpcRes.message)
        this.gateErrorByBranch.set(branch.id, formatted)
        await this.refreshHostTrustedState(true, sentGen)
        this.showToast(formatted)
        return
      }

      // Never write simulated/forged gateReport or strikeState into persisted .cognivein.json when host worker is offline
      const offlineMsg =
        '当前未连接 Agent Loft 宿主 Worker RPC，无法执行真实 0-Token 门禁；为防止伪造门禁结论，未修改持久化文档。请在 Agent Loft 宿主环境中运行门禁或使用 CLI `node bin/cognivein-gate.mjs check`。'
      this.gateOfflineNoticeByBranch.set(branch.id, offlineMsg)
      this.renderDrawer()
      this.showToast('需要连接宿主 Worker 才能运行真实 0-Token 门禁（未写入伪造报告）')
    } finally {
      this.gateBusyBranchId = null
      this.gateBusyLabel = ''
      this.renderDrawer()
    }
  }

  private async handleDispatchRepair(
    branch: BranchNode,
    mode: RepairDispatchMode,
    escalateBotName?: string
  ): Promise<void> {
    if (this.isWriteLocked) {
      this.showToast('当前为只读模式，无法派发修复指令')
      return
    }
    if (this.gateBusyBranchId) return
    this.gateBusyBranchId = branch.id
    this.gateBusyLabel =
      mode === 'strike1_local' ? '正在派发 Strike-1 修复…' : '正在派发 Strike-2 救援…'
    this.gateErrorByBranch.delete(branch.id)
    this.renderDrawer()
    try {
      const payload: Record<string, unknown> = {
        sandboxId: this.doc.id,
        branchId: branch.id,
        mode,
        expectedWorkspacePath:
          branch.workspacePath?.trim() || branch.gateReport?.targetPath?.trim() || '',
        expectedHasGateReport: Boolean(branch.gateReport)
      }
      if (escalateBotName) payload.escalateBotName = escalateBotName
      if (branch.gateReport?.checkedAt !== undefined) {
        payload.expectedCheckedAt = branch.gateReport.checkedAt
      }
      if (branch.gateReport?.commitSha !== undefined) {
        payload.expectedCommitSha = branch.gateReport.commitSha
      }
      if (branch.strikeState?.phase) {
        payload.expectedStage = branch.strikeState.phase
      }

      const sentGen = this.docGeneration
      const rpcRes = await this.callWorkerDetailed<{
        sandbox: CogniVeinDocument
        branch?: BranchNode
        dispatched: boolean
        mode: RepairDispatchMode
        targetBot: string
        compactPrompt: string
        note: string
      }>('cognivein.branch.dispatchRepair', payload)

      if (rpcRes.ok && rpcRes.data.sandbox) {
        this.applyHostSandboxResult(rpcRes.data.sandbox, sentGen)
        this.renderAll()
        this.showToast(
          rpcRes.data.note ||
            `已派发 ${mode === 'strike1_local' ? 'Strike-1 精准修复' : 'Strike-2 冷启动救援'} 给 @${rpcRes.data.targetBot}`
        )
        return
      }
      if (!rpcRes.ok && !rpcRes.offline) {
        const formatted = this.formatGateRpcError(rpcRes.code, rpcRes.message)
        this.gateErrorByBranch.set(branch.id, formatted)
        await this.refreshHostTrustedState(true, sentGen)
        this.showToast(formatted)
        return
      }

      if (branch.strikeState?.phase === 'strike_3_halted') {
        const msg = this.formatGateRpcError('STRIKE_3_HALTED', 'Branch is halted at Strike 3')
        this.gateErrorByBranch.set(branch.id, msg)
        this.renderDrawer()
        this.showToast(msg)
        return
      }

      this.gateOfflineNoticeByBranch.set(
        branch.id,
        '当前未连接 Agent Loft 宿主 Worker RPC，无法派发真实修复指令（未修改持久化文档）。'
      )
      this.renderDrawer()
      this.showToast('需要连接宿主 Worker 才能派发修复指令')
    } finally {
      this.gateBusyBranchId = null
      this.gateBusyLabel = ''
      this.renderDrawer()
    }
  }

  private async handleResetStrike(branch: BranchNode, reason?: string): Promise<void> {
    if (this.isWriteLocked) {
      this.showToast('当前为只读模式，无法解除熔断')
      return
    }
    if (this.gateBusyBranchId) return
    this.gateBusyBranchId = branch.id
    this.gateBusyLabel = '正在解除熔断…'
    this.gateErrorByBranch.delete(branch.id)
    this.renderDrawer()
    try {
      const payload: Record<string, unknown> = {
        sandboxId: this.doc.id,
        branchId: branch.id
      }
      if (reason) payload.reason = reason

      const sentGen = this.docGeneration
      const rpcRes = await this.callWorkerDetailed<{
        sandbox: CogniVeinDocument
        branch?: BranchNode
      }>('cognivein.branch.resetStrike', payload)

      if (rpcRes.ok && rpcRes.data.sandbox) {
        this.applyHostSandboxResult(rpcRes.data.sandbox, sentGen)
        this.renderAll()
        this.showToast('已人工确认并解除 3-Strike 熔断')
        return
      }
      if (!rpcRes.ok && !rpcRes.offline) {
        const formatted = this.formatGateRpcError(rpcRes.code, rpcRes.message)
        this.gateErrorByBranch.set(branch.id, formatted)
        await this.refreshHostTrustedState(true, sentGen)
        this.showToast(formatted)
        return
      }

      this.gateOfflineNoticeByBranch.set(
        branch.id,
        '当前未连接 Agent Loft 宿主 Worker RPC，无法在离线模式下解除宿主托管的 3-Strike 熔断状态。'
      )
      this.renderDrawer()
      this.showToast('需要连接宿主 Worker 才能解除 3-Strike 熔断')
    } finally {
      this.gateBusyBranchId = null
      this.gateBusyLabel = ''
      this.renderDrawer()
    }
  }

  private async handleGenerateAuditBrief(
    branch: BranchNode,
    targetPath?: string,
    baseRef?: string
  ): Promise<void> {
    if (this.isWriteLocked) {
      this.showToast('当前为只读模式，无法生成盲审简报')
      return
    }
    if (this.gateBusyBranchId) return
    this.gateBusyBranchId = branch.id
    this.gateBusyLabel = '正在编译 AUDIT_INDEX 简报…'
    this.gateErrorByBranch.delete(branch.id)
    this.renderDrawer()
    try {
      const payload: Record<string, unknown> = {
        sandboxId: this.doc.id,
        branchId: branch.id
      }
      if (targetPath) payload.targetPath = targetPath
      if (baseRef) payload.baseRef = baseRef

      const sentGen = this.docGeneration
      const rpcRes = await this.callWorkerDetailed<{
        sandbox: CogniVeinDocument
        branch?: BranchNode
        auditBrief: AuditBriefRecord
      }>('cognivein.branch.generateAuditBrief', payload)

      if (rpcRes.ok && rpcRes.data.sandbox) {
        this.applyHostSandboxResult(rpcRes.data.sandbox, sentGen)
        this.renderAll()
        this.showToast('已生成纯净冷启动盲审简报（AUDIT_INDEX）')
        return
      }
      if (!rpcRes.ok && !rpcRes.offline) {
        const formatted = this.formatGateRpcError(rpcRes.code, rpcRes.message)
        this.gateErrorByBranch.set(branch.id, formatted)
        await this.refreshHostTrustedState(true, sentGen)
        this.showToast(formatted)
        return
      }

      this.gateOfflineNoticeByBranch.set(
        branch.id,
        '当前未连接 Agent Loft 宿主 Worker RPC，无法编译受信任的冷启动盲审简报（未写入持久化文档）。'
      )
      this.renderDrawer()
      this.showToast('需要连接宿主 Worker 才能生成冷启动盲审简报')
    } finally {
      this.gateBusyBranchId = null
      this.gateBusyLabel = ''
      this.renderDrawer()
    }
  }

  private async handleDispatchBlindVerify(branch: BranchNode, verifierBot: string): Promise<void> {
    if (this.isWriteLocked) {
      this.showToast('当前为只读模式，无法派发独立盲审')
      return
    }
    if (this.gateBusyBranchId) return
    const normalizedVerifier = verifierBot.trim().toLowerCase()
    const normalizedAuthor = branch.assigneeBot.trim().toLowerCase()
    const normalizedBriefAuthor = branch.auditBrief?.authorBot?.trim().toLowerCase()
    if (normalizedVerifier === normalizedAuthor || normalizedVerifier === normalizedBriefAuthor) {
      const msg = this.formatGateRpcError(
        'SELF_APPROVAL_BLOCKED',
        `verifierBot @${verifierBot} matches branch author @${branch.assigneeBot}`
      )
      this.gateErrorByBranch.set(branch.id, msg)
      this.renderDrawer()
      this.showToast(msg)
      return
    }

    this.gateBusyBranchId = branch.id
    this.gateBusyLabel = `正在派发盲审给 @${verifierBot}…`
    this.gateErrorByBranch.delete(branch.id)
    this.renderDrawer()
    try {
      const payload: Record<string, unknown> = {
        sandboxId: this.doc.id,
        branchId: branch.id,
        verifierBot,
        expectedWorkspacePath:
          branch.workspacePath?.trim() || branch.gateReport?.targetPath?.trim() || '',
        expectedHasGateReport: Boolean(branch.gateReport)
      }
      if (branch.gateReport?.checkedAt !== undefined) {
        payload.expectedCheckedAt = branch.gateReport.checkedAt
      }
      const expectedCommit = branch.auditBrief?.commitSha ?? branch.gateReport?.commitSha
      if (expectedCommit !== undefined) {
        payload.expectedCommitSha = expectedCommit
      }
      if (branch.auditBrief?.generatedAt !== undefined) {
        payload.expectedBriefGeneratedAt = branch.auditBrief.generatedAt
      }

      const sentGen = this.docGeneration
      const rpcRes = await this.callWorkerDetailed<{
        sandbox: CogniVeinDocument
        branch?: BranchNode
        dispatched: boolean
        auditBrief: AuditBriefRecord
        note: string
      }>('cognivein.branch.dispatchBlindVerify', payload)

      if (rpcRes.ok && rpcRes.data.sandbox) {
        this.applyHostSandboxResult(rpcRes.data.sandbox, sentGen)
        this.renderAll()
        this.showToast(rpcRes.data.note || `已派发独立冷启动盲审给 @${verifierBot}`)
        return
      }
      if (!rpcRes.ok && !rpcRes.offline) {
        const formatted = this.formatGateRpcError(rpcRes.code, rpcRes.message)
        this.gateErrorByBranch.set(branch.id, formatted)
        await this.refreshHostTrustedState(true, sentGen)
        this.showToast(formatted)
        return
      }

      this.gateOfflineNoticeByBranch.set(
        branch.id,
        '当前未连接 Agent Loft 宿主 Worker RPC，无法向独立盲审 Bot 派发真实盲审请求（未写入持久化文档）。'
      )
      this.renderDrawer()
      this.showToast('需要连接宿主 Worker 才能派发冷启动盲审')
    } finally {
      this.gateBusyBranchId = null
      this.gateBusyLabel = ''
      this.renderDrawer()
    }
  }

  private async handleRecordVerifyVerdict(
    branch: BranchNode,
    verifierBot: string,
    verdict: VerifyVerdict,
    summary: string,
    pinnedCommitSha?: string,
    pinnedDispatchId?: string
  ): Promise<void> {
    if (this.isWriteLocked) {
      this.showToast('当前为只读模式，无法记录盲审结论')
      return
    }
    if (this.gateBusyBranchId) return
    const normalizedVerifier = verifierBot.trim().toLowerCase()
    const normalizedAuthor = branch.assigneeBot.trim().toLowerCase()
    const normalizedBriefAuthor = branch.auditBrief?.authorBot?.trim().toLowerCase()
    if (normalizedVerifier === normalizedAuthor || normalizedVerifier === normalizedBriefAuthor) {
      const msg = this.formatGateRpcError(
        'SELF_APPROVAL_BLOCKED',
        `verifierBot @${verifierBot} cannot approve own branch @${branch.assigneeBot}`
      )
      this.gateErrorByBranch.set(branch.id, msg)
      this.renderDrawer()
      this.showToast(msg)
      return
    }

    const cleanSummary = summary.trim()
    if (!cleanSummary) {
      const msg = '请填写具体的盲审复核结论说明，禁止空白提交。'
      this.gateErrorByBranch.set(branch.id, msg)
      this.renderDrawer()
      this.showToast(msg)
      return
    }

    const displayDoc = this.getDisplayDoc()
    const latestBranch = displayDoc.branches.find((b) => b.id === branch.id) ?? branch
    const currentBrief = latestBranch.auditBrief
    const effectiveDispatchId = (pinnedDispatchId ?? '').trim()
    const effectiveCommitSha = pinnedCommitSha ?? ''
    if (
      !currentBrief ||
      currentBrief.verifierStatus !== 'dispatched' ||
      !effectiveDispatchId ||
      effectiveDispatchId !== (currentBrief.verifierDispatchId ?? '').trim() ||
      effectiveCommitSha !== (currentBrief.commitSha ?? '')
    ) {
      this.verdictDraftByBranch.delete(branch.id)
      const driftMsg = '盲审目标提交或派发回执已变更，旧表单草稿已失效，请核对新简报后再提交。'
      this.gateErrorByBranch.set(branch.id, driftMsg)
      this.renderDrawer()
      this.showToast(driftMsg)
      return
    }

    this.gateBusyBranchId = branch.id
    this.gateBusyLabel = '正在记录盲审结论…'
    this.gateErrorByBranch.delete(branch.id)
    this.renderDrawer()
    try {
      const sentGen = this.docGeneration
      const rpcRes = await this.callWorkerDetailed<{
        sandbox: CogniVeinDocument
        branch?: BranchNode
      }>('cognivein.branch.recordVerifyVerdict', {
        sandboxId: this.doc.id,
        branchId: branch.id,
        verifierBot,
        verdict,
        summary: cleanSummary,
        verifierDispatchId: effectiveDispatchId
      })

      if (rpcRes.ok && rpcRes.data.sandbox) {
        this.verdictDraftByBranch.delete(branch.id)
        this.applyHostSandboxResult(
          rpcRes.data.sandbox,
          sentGen,
          verdict === 'passed' ? { markBranchAuditVerified: branch.id } : undefined
        )
        this.renderAll()
        this.showToast(
          verdict === 'passed'
            ? `已记录盲审通过（@${verifierBot}）`
            : `已记录盲审退回修订（@${verifierBot}）`
        )
        return
      }
      if (!rpcRes.ok && !rpcRes.offline) {
        const formatted = this.formatGateRpcError(rpcRes.code, rpcRes.message)
        this.gateErrorByBranch.set(branch.id, formatted)
        await this.refreshHostTrustedState(true, sentGen)
        this.showToast(formatted)
        return
      }

      this.gateOfflineNoticeByBranch.set(
        branch.id,
        '当前未连接 Agent Loft 宿主 Worker RPC，禁止在离线模式下写入或伪造盲审裁决（未修改持久化文档）。'
      )
      this.renderDrawer()
      this.showToast('需要连接宿主 Worker 才能记录受信任的盲审裁决')
    } finally {
      this.gateBusyBranchId = null
      this.gateBusyLabel = ''
      this.renderDrawer()
    }
  }

  private async handleDispatchBranch(branch: BranchNode): Promise<void> {
    if (this.busyAction) return
    if (branch.strikeState?.phase === 'strike_3_halted' || branch.strikeState?.count === 3) {
      this.showToast(this.formatGateRpcError('STRIKE_3_HALTED', '分支已触发 Strike 3 熔断'))
      return
    }
    this.busyAction = true
    try {
      const sentGen = this.docGeneration
      const rpcRes = await this.callWorkerDetailed<{
        branch: BranchNode
        sandbox: CogniVeinDocument
        dispatched: boolean
        dispatchError?: string
      }>('cognivein.branch.dispatch', {
        sandboxId: this.doc.id,
        branchId: branch.id,
        mode: branch.dispatch?.mode ?? 'handoff',
        customBrief: branch.contextBrief
      })
      if (rpcRes.ok && rpcRes.data.sandbox) {
        this.applyHostSandboxResult(rpcRes.data.sandbox, sentGen)
        this.renderAll()
        this.showToast(
          rpcRes.data.dispatchError
            ? `派发提示：${rpcRes.data.dispatchError}`
            : `已派发给 ${branch.assigneeBot} 独立深聊`
        )
        return
      }
      if (!rpcRes.ok && !rpcRes.offline) {
        await this.refreshHostTrustedState(true, sentGen)
        this.showToast(this.formatGateRpcError(rpcRes.code, rpcRes.message))
        return
      }
      const now = Date.now()
      this.doc = this.sync.update((draft) => {
        const target = draft.branches.find((b) => b.id === branch.id)
        if (!target) return
        target.status = 'discussing'
        target.dispatch = {
          mode: target.dispatch?.mode ?? 'handoff',
          chatId: target.dispatch?.chatId ?? `demo_chat_${target.id}`,
          chatTitle: `分支深聊：${target.title}`,
          dispatchedAt: now
        }
        target.updatedAt = now
      })
      this.renderAll()
      this.showToast(`已模拟派发给 ${branch.assigneeBot}（离线演示模式）`)
    } finally {
      this.busyAction = false
    }
  }

  private async handleSyncReply(branch: BranchNode): Promise<void> {
    if (this.busyAction) return
    this.busyAction = true
    try {
      const rpcRes = await this.callWorkerDetailed<{
        branch: BranchNode
        sandbox: CogniVeinDocument
        newReplyAdded: boolean
        error?: string
      }>('cognivein.branch.syncReply', {
        sandboxId: this.doc.id,
        branchId: branch.id
      })
      if (rpcRes.ok && rpcRes.data.sandbox) {
        // True 3-way merge against lastConfirmedHostDoc preserves ALL unsynced local/external edits,
        // additions, same-ID edits, and deletions across 1st, 2nd, and Nth syncReply calls!
        this.applyHostSandboxResult(rpcRes.data.sandbox)
        this.renderAll()
        // Confirm mutually visible IDs into host GATE_META_KEY file baseline ONLY AFTER flush()
        // actually persists the merged snapshot to disk (never while dirty === true!).
        await this.confirmBaselineWhenClean()
        if (rpcRes.data.error) {
          this.showToast(`同步提示：${rpcRes.data.error}`)
        } else {
          this.showToast(rpcRes.data.newReplyAdded ? '已拉取到 Bot 最新回复' : '已是最新回复')
        }
        return
      }
      if (!rpcRes.ok && !rpcRes.offline) {
        this.showToast(this.formatGateRpcError(rpcRes.code, rpcRes.message))
        return
      }
      if (this.isWriteLocked) return
      // Offline demo fallback: append a realistic distilled Bot summary reply
      const now = Date.now()
      this.doc = this.sync.update((draft) => {
        const target = draft.branches.find((b) => b.id === branch.id)
        if (!target) return
        target.replies.push({
          id: createId('r'),
          author: target.assigneeBot,
          content: `【离线同步摘要】针对「${target.title}」已完成多轮对比评估：建议优先落地简洁可验证方案，并将边界约束固化到 DecisionLock 后合回主线。`,
          capturedAt: now,
          source: 'bot-cli'
        })
        if (target.dispatch) target.dispatch.lastSyncedAt = now
        if (target.status === 'draft') target.status = 'discussing'
        target.updatedAt = now
      })
      this.renderAll()
      this.showToast(`已同步 ${branch.assigneeBot} 回复摘要（离线演示）`)
    } finally {
      this.busyAction = false
    }
  }

  private async handleAddWorkItem(
    branch: BranchNode,
    input: {
      kind: BranchWorkKind
      status: BranchWorkStatus
      title: string
      detail?: string
      evidence?: string
    }
  ): Promise<void> {
    const rpcRes = await this.callWorkerDetailed<{
      branch: BranchNode
      sandbox: CogniVeinDocument
      workItem: BranchWorkItem
    }>('cognivein.branch.addWorkItem', {
      sandboxId: this.doc.id,
      branchId: branch.id,
      kind: input.kind,
      status: input.status,
      title: input.title,
      detail: input.detail,
      evidence: input.evidence,
      actor: '我'
    })
    if (rpcRes.ok && rpcRes.data.sandbox) {
      this.applyHostSandboxResult(rpcRes.data.sandbox)
      await this.confirmBaselineWhenClean()
    } else if (!rpcRes.ok && !rpcRes.offline) {
      this.showToast(this.formatGateRpcError(rpcRes.code, rpcRes.message))
      return
    } else {
      if (this.isWriteLocked) return
      const now = Date.now()
      this.doc = this.sync.update((draft) => {
        const target = draft.branches.find((b) => b.id === branch.id)
        if (!target) return
        target.workLog = target.workLog ?? []
        target.workLog.push({
          id: createId('w'),
          kind: input.kind,
          status: input.status,
          title: input.title,
          ...(input.detail ? { detail: input.detail } : {}),
          ...(input.evidence ? { evidence: input.evidence } : {}),
          actor: '我',
          timestamp: now
        })
        target.updatedAt = now
      })
    }
    this.addWorkFormOpen = false
    this.renderAll()
    this.showToast('已记录分支执行进展')
  }

  private async handleToggleWorkItem(
    branch: BranchNode,
    workItemId: string,
    status: BranchWorkStatus
  ): Promise<void> {
    const rpcRes = await this.callWorkerDetailed<{
      branch: BranchNode
      sandbox: CogniVeinDocument
      workItem: BranchWorkItem
    }>('cognivein.branch.toggleWorkItem', {
      sandboxId: this.doc.id,
      branchId: branch.id,
      workItemId,
      status
    })
    if (rpcRes.ok && rpcRes.data.sandbox) {
      this.applyHostSandboxResult(rpcRes.data.sandbox)
    } else if (!rpcRes.ok && !rpcRes.offline) {
      this.showToast(this.formatGateRpcError(rpcRes.code, rpcRes.message))
      return
    } else {
      if (this.isWriteLocked) return
      const now = Date.now()
      this.doc = this.sync.update((draft) => {
        const target = draft.branches.find((b) => b.id === branch.id)
        const item = target?.workLog?.find((w) => w.id === workItemId)
        if (!target || !item) return
        item.status = status
        item.timestamp = now
        target.updatedAt = now
      })
    }
    this.renderAll()
    this.showToast(`工作项状态已切换为「${WORK_STATUS_META[status].label}」`)
  }

  private async handleAddArtifact(
    branch: BranchNode,
    input: { kind: BranchArtifactKind; label: string; ref: string; note?: string }
  ): Promise<void> {
    const rpcRes = await this.callWorkerDetailed<{
      branch: BranchNode
      sandbox: CogniVeinDocument
      artifact: BranchArtifact
    }>('cognivein.branch.addArtifact', {
      sandboxId: this.doc.id,
      branchId: branch.id,
      kind: input.kind,
      label: input.label,
      ref: input.ref,
      note: input.note
    })
    if (rpcRes.ok && rpcRes.data.sandbox) {
      this.applyHostSandboxResult(rpcRes.data.sandbox)
      await this.confirmBaselineWhenClean()
    } else if (!rpcRes.ok && !rpcRes.offline) {
      this.showToast(this.formatGateRpcError(rpcRes.code, rpcRes.message))
      return
    } else {
      if (this.isWriteLocked) return
      const now = Date.now()
      this.doc = this.sync.update((draft) => {
        const target = draft.branches.find((b) => b.id === branch.id)
        if (!target) return
        target.artifacts = target.artifacts ?? []
        target.artifacts.push({
          id: createId('a'),
          kind: input.kind,
          label: input.label,
          ref: input.ref,
          ...(input.note ? { note: input.note } : {})
        })
        target.updatedAt = now
      })
    }
    this.addArtifactFormOpen = false
    this.renderAll()
    this.showToast('已挂载分支关联产出物')
  }

  private async handleSendFollowup(
    branch: BranchNode,
    content: string,
    sendToBot: boolean
  ): Promise<void> {
    if (this.busyAction) return
    if (branch.strikeState?.phase === 'strike_3_halted' || branch.strikeState?.count === 3) {
      this.showToast(this.formatGateRpcError('STRIKE_3_HALTED', '分支已触发 Strike 3 熔断'))
      return
    }
    this.busyAction = true
    try {
      const rpcRes = await this.callWorkerDetailed<{
        branch: BranchNode
        sandbox: CogniVeinDocument
        sent: boolean
        sendError?: string
      }>('cognivein.branch.sendFollowup', {
        sandboxId: this.doc.id,
        branchId: branch.id,
        content,
        sendToBot
      })
      if (rpcRes.ok && rpcRes.data.sandbox) {
        this.applyHostSandboxResult(rpcRes.data.sandbox)
        this.renderAll()
        await this.confirmBaselineWhenClean()
        if (rpcRes.data.sendError) {
          this.showToast(`已记录追问，但发送 Bot 提示：${rpcRes.data.sendError}`)
        } else {
          this.showToast(
            rpcRes.data.sent ? `已向 @${branch.assigneeBot} 发送分支内追问` : '已在分支内记录追问'
          )
        }
        return
      }
      if (!rpcRes.ok && !rpcRes.offline) {
        this.showToast(this.formatGateRpcError(rpcRes.code, rpcRes.message))
        return
      }
      if (this.isWriteLocked) return
      const now = Date.now()
      this.doc = this.sync.update((draft) => {
        const target = draft.branches.find((b) => b.id === branch.id)
        if (!target) return
        target.replies.push({
          id: createId('r'),
          author: '我',
          role: 'owner',
          content,
          capturedAt: now,
          source: 'manual'
        })
        if (target.status === 'draft') target.status = 'discussing'
        target.updatedAt = now
      })
      this.renderAll()
      this.showToast('已在分支内记录追问（离线演示模式）')
    } finally {
      this.busyAction = false
    }
  }

  private async handleLockBranch(
    branch: BranchNode,
    conclusion: string,
    constraints: string[],
    rejectedOptions: string[]
  ): Promise<void> {
    if (branch.strikeState?.phase === 'strike_3_halted' || branch.strikeState?.count === 3) {
      this.showToast(
        this.formatGateRpcError('STRIKE_3_HALTED', '分支已触发 Strike 3 熔断，禁止拍板锁死')
      )
      return
    }
    if (!conclusion) {
      this.showToast('拍板锁死前请先填写拍板结论')
      return
    }
    const sentGen = this.docGeneration
    const rpcRes = await this.callWorkerDetailed<{
      branch: BranchNode
      sandbox: CogniVeinDocument
    }>('cognivein.branch.lock', {
      sandboxId: this.doc.id,
      branchId: branch.id,
      conclusion,
      constraints,
      rejectedOptions,
      lockedBy: '架构师'
    })
    if (!rpcRes.ok && !rpcRes.offline) {
      await this.refreshHostTrustedState(true)
      this.showToast(this.formatGateRpcError(rpcRes.code, rpcRes.message))
      return
    }
    let seal = ''
    if (rpcRes.ok && rpcRes.data.sandbox && rpcRes.data.branch) {
      this.applyHostSandboxResult(rpcRes.data.sandbox, sentGen)
      seal = rpcRes.data.branch.decision?.sealHash ?? ''
    } else {
      const now = Date.now()
      seal = computeSealHash(branch.id, conclusion, constraints)
      this.doc = this.sync.update((draft) => {
        const target = draft.branches.find((b) => b.id === branch.id)
        if (!target) return
        target.status = 'locked'
        target.decision = {
          conclusion,
          constraints,
          rejectedOptions,
          lockedBy: '架构师',
          lockedAt: now,
          sealHash: seal
        }
        target.updatedAt = now
      })
    }
    this.renderAll()
    this.showToast(`已拍板锁死 · 印章 #${seal}`)
  }

  private async handleReopenBranch(branch: BranchNode): Promise<void> {
    const rpcRes = await this.callWorkerDetailed<{
      branch: BranchNode
      sandbox: CogniVeinDocument
    }>('cognivein.branch.reopen', {
      sandboxId: this.doc.id,
      branchId: branch.id
    })
    if (!rpcRes.ok && !rpcRes.offline) {
      this.showToast(this.formatGateRpcError(rpcRes.code, rpcRes.message))
      return
    }
    if (rpcRes.ok && rpcRes.data.sandbox) {
      this.applyHostSandboxResult(rpcRes.data.sandbox)
    } else {
      if (this.isWriteLocked) return
      const now = Date.now()
      this.doc = this.sync.update((draft) => {
        const target = draft.branches.find((b) => b.id === branch.id)
        if (!target || target.status === 'merged') return
        target.status = 'discussing'
        target.updatedAt = now
      })
    }
    this.renderAll()
    this.showToast('已重新打开分支继续讨论')
  }

  private async handleMergeBranch(branch: BranchNode, deliverToMain: boolean): Promise<void> {
    if (branch.strikeState?.phase === 'strike_3_halted' || branch.strikeState?.count === 3) {
      this.showToast(
        this.formatGateRpcError('STRIKE_3_HALTED', '分支已触发 Strike 3 熔断，禁止合回主线')
      )
      return
    }
    if (!branch.decision) {
      this.showToast('请先拍板锁死后再合回主线')
      return
    }
    const sentGen = this.docGeneration
    const rpcRes = await this.callWorkerDetailed<{
      mergeNode: MainNode
      branch: BranchNode
      sandbox: CogniVeinDocument
      digest: string
      delivered: boolean
      deliveryError?: string
    }>('cognivein.branch.merge', {
      sandboxId: this.doc.id,
      branchId: branch.id,
      deliverToMain,
      mainBot: this.doc.mainTarget?.botName,
      mainChatId: this.doc.mainTarget?.chatId
    })

    if (!rpcRes.ok && !rpcRes.offline) {
      await this.refreshHostTrustedState(true)
      this.showToast(this.formatGateRpcError(rpcRes.code, rpcRes.message))
      return
    }

    let mergeNodeId: string
    if (rpcRes.ok && rpcRes.data.sandbox && rpcRes.data.mergeNode) {
      this.applyHostSandboxResult(rpcRes.data.sandbox, sentGen)
      mergeNodeId = rpcRes.data.mergeNode.id
      this.showToast(
        rpcRes.data.delivered
          ? '已一键合回主线并回传精简摘要给主线 Bot'
          : '已一键合回主线并生成合入节点'
      )
    } else {
      const now = Date.now()
      const newMergeId = createId('n_merge')
      const mergeNode: MainNode = {
        id: newMergeId,
        kind: 'merge',
        title: `⤢ 合入：${branch.title}`,
        summary: `已由 ${branch.assigneeBot} 拍板合入（印章 #${branch.decision.sealHash}）：${branch.decision.conclusion}`,
        mergedFromBranchId: branch.id,
        createdAt: now,
        updatedAt: now
      }
      this.doc = this.sync.update((draft) => {
        draft.mainNodes.push(mergeNode)
        const target = draft.branches.find((b) => b.id === branch.id)
        if (target) {
          target.status = 'merged'
          target.mergedMainNodeId = newMergeId
          target.updatedAt = now
        }
      })
      mergeNodeId = newMergeId
      this.showToast('已一键合回主线并生成合入菱形节点 ⤢')
    }

    this.selection = { kind: 'main', id: mergeNodeId }
    this.drawerMode = 'inspector'
    this.renderAll()
    this.canvas.focusTarget(this.selection)
  }

  private async handleArchiveSandbox(archiveSummary: string, tags: string[]): Promise<void> {
    const rpcRes = await this.callWorkerDetailed<{
      sandbox: CogniVeinDocument
      markdown: string
      filePath?: string
    }>('cognivein.sandbox.archive', {
      sandboxId: this.doc.id,
      archiveSummary,
      tags,
      writeFile: true
    })
    if (rpcRes.ok && rpcRes.data.sandbox) {
      this.applyHostSandboxResult(rpcRes.data.sandbox)
      this.renderAll()
      this.showToast(
        rpcRes.data.filePath ? `已归档并写入报告：${rpcRes.data.filePath}` : '已归档当前智脉沙盘'
      )
      return
    }
    if (!rpcRes.ok && !rpcRes.offline) {
      this.showToast(this.formatGateRpcError(rpcRes.code, rpcRes.message))
      return
    }
    if (this.isWriteLocked) return

    const now = Date.now()
    this.doc = this.sync.update((draft) => {
      draft.status = 'archived'
      draft.archive = {
        archivedAt: now,
        archiveSummary: archiveSummary || draft.goal,
        tags,
        stats: {
          mainNodeCount: draft.mainNodes.length,
          branchCount: draft.branches.length,
          mergedBranchCount: draft.branches.filter((b) => b.status === 'merged').length,
          lockedDecisionCount: draft.branches.filter((b) => Boolean(b.decision)).length,
          distilledRepliesCount: draft.branches.reduce((acc, b) => acc + b.replies.length, 0)
        }
      }
      draft.updatedAt = now
    })
    this.renderAll()
    this.showToast('已归档冻结当前沙盘（离线模式）')
  }

  private async handleExportMarkdown(archiveSummary: string): Promise<void> {
    const rpcRes = await this.callWorker<{ filename: string; markdown: string }>(
      'cognivein.sandbox.exportMarkdown',
      { sandboxId: this.doc.id }
    )
    const filename = rpcRes?.filename || `${this.doc.id}-decision-report.md`
    const markdown = rpcRes?.markdown || compileArchiveMarkdown(this.doc, archiveSummary)

    if (typeof loft !== 'undefined' && loft.files && typeof loft.files.saveAs === 'function') {
      try {
        const saved = await loft.files.saveAs({
          suggestedName: filename,
          mimeType: 'text/markdown;charset=utf-8',
          data: markdown
        })
        this.showToast(saved.status === 'saved' ? `已导出 ${filename}` : '已取消导出')
        return
      } catch {
        // Fall through to browser download / clipboard fallback
      }
    }

    try {
      const blob = new Blob([markdown], { type: 'text/markdown;charset=utf-8' })
      const url = URL.createObjectURL(blob)
      const a = document.createElement('a')
      a.href = url
      a.download = filename
      a.click()
      URL.revokeObjectURL(url)
      this.showToast(`已导出 Markdown 报告：${filename}`)
    } catch {
      this.showToast('已生成 Markdown 决策报告预览')
    }
  }

  public dispose(): void {
    if (this.disposed) return
    this.disposed = true
    this.externalDocGen += 1
    this.docGeneration += 1
    this.probeSeq += 1
    this.syncSeq += 1
    this.latestAppliedSyncSeq = Math.max(this.latestAppliedSyncSeq, this.syncSeq)
    this.pendingSaveConfirmationToast = null
    this.externalReplaceAwaitingHostConfirm = false
    this.hasPendingManualSync = false
    this.pendingManualSyncExternalGen = null
    this.activeTrustedReadSeq = null
    this.trustedReadInFlightExternalGen = null
    this.trustedReadInFlightDocGen = null
    this.stopLivePolling()
    this.clearTrustedReadRetryTimer()
    if (this.toastTimer !== null && typeof window !== 'undefined') {
      window.clearTimeout(this.toastTimer)
      this.toastTimer = null
    }
    for (const timer of this.activeRpcTimers) {
      if (typeof window !== 'undefined') window.clearTimeout(timer)
    }
    this.activeRpcTimers.clear()
    window.removeEventListener('keydown', this.handleKeyDown)
    for (const d of this.disposables) d.dispose()
    this.disposables.length = 0
    this.canvas?.dispose()
    this.sync?.dispose()
  }
}

function bootstrap(): void {
  if (typeof document === 'undefined') return
  const mount = () => {
    const root = document.getElementById('app') ?? document.body
    const app = new CogniVeinEditorApp(root)
    void app.mount()
  }
  if (document.readyState === 'loading') {
    document.addEventListener('DOMContentLoaded', mount, { once: true })
  } else {
    mount()
  }
}

bootstrap()

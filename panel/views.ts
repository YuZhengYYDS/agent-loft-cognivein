/**
 * CogniVein (智脉) Sidebar Panel — Safe DOM view builders for all 3 sidebar tabs.
 * STRICT XSS SAFETY: Never uses innerHTML anywhere. Every HTML and SVG node is constructed via
 * createElement / createElementNS / textContent / setAttribute.
 */

import { computeMiniGraphLayout, renderMiniGraphSvg } from './mini-graph.ts'
import {
  computeSandboxCompressionStats,
  computeSandboxGateHealth,
  computeVaultCompressionStats,
  deriveBranchGateSummary,
  extractArchiveFacets,
  filterBranches,
  formatBranchActivitySummary,
  formatGateStrikeBadge,
  formatRelativeTime,
  formatReviewTrackBadge,
  formatShortDate,
  getActiveSandboxes,
  getArchivedSandboxes,
  getBranchBots,
  getCurrentSandbox,
  getDefaultGateTargetBranchId,
  getEligibleBlindReviewBots,
  getForkCounts,
  getLiveMissionSandboxes,
  getManualActiveSandboxes,
  getSandboxById,
  getSandboxTags,
  inferReplyRole,
  isLiveMissionSandbox,
  searchArchivedSandboxes,
  truncateText,
  type PanelState
} from './state.ts'
import {
  ARTIFACT_KIND_META,
  BRANCH_STATUS_META,
  GATE_CHECK_STATUS_META,
  LANE_COLOR_LABELS,
  LANE_COLORS,
  LIVE_MISSION_STATUS_META,
  MAIN_NODE_KIND_META,
  RISK_LEVEL_META,
  STRIKE_PHASE_META,
  VERIFIER_STATUS_META,
  WORK_KIND_META,
  WORK_STATUS_META,
  type ArchiveConfirmDraft,
  type ArchiveSearchQuery,
  type ArtifactDraft,
  type BlindVerifyDraft,
  type BranchArtifactKind,
  type BranchNode,
  type BranchWorkKind,
  type BranchWorkStatus,
  type CogniVeinSandbox,
  type DeriveDraft,
  type FollowupDraft,
  type ForkDraft,
  type ForkFilter,
  type LaneColor,
  type LockDraft,
  type MainNode,
  type ManualReplyDraft,
  type MergeDraft,
  type NewMainNodeDraft,
  type NewSandboxDraft,
  type RepairDispatchMode,
  type SelectedGraphItem,
  type SidebarTab,
  type VerifyVerdict,
  type VerifyVerdictDraft,
  type WorkItemDraft
} from './types.ts'

const SVG_NS = 'http://www.w3.org/2000/svg'

export interface ViewActions {
  onSelectTab(tab: SidebarTab): void
  onRefresh(): void
  onRefreshLiveMissions(): void
  onPromoteLiveMission(sandboxId: string): void
  onRefreshBots(): void
  onOpenInEditor(sandboxId: string): void
  onSelectSandbox(sandboxId: string): void
  onDismissToast(toastId: number): void
  onSelectGraphItem(item: SelectedGraphItem): void
  onJumpToBranch(branchId: string): void
  onOpenBranchDetail(branchId: string): void
  onCloseBranchDetail(): void
  onToggleDetailBrief(): void
  onToggleWorkItem(branchId: string, workItemId: string, status: BranchWorkStatus): void
  onOpenWorkItemForm(branchId: string): void
  onCloseWorkItemForm(): void
  onUpdateWorkItemDraft(patch: Partial<WorkItemDraft>, rerender?: boolean): void
  onSubmitWorkItem(): void
  onOpenArtifactForm(branchId: string): void
  onCloseArtifactForm(): void
  onUpdateArtifactDraft(patch: Partial<ArtifactDraft>, rerender?: boolean): void
  onSubmitArtifact(): void
  onUpdateFollowupDraft(branchId: string, patch: Partial<FollowupDraft>, rerender?: boolean): void
  onSubmitFollowup(branchId: string): void

  // New sandbox form
  onToggleNewSandbox(open: boolean): void
  onUpdateNewSandboxDraft(patch: Partial<NewSandboxDraft>, rerender?: boolean): void
  onSubmitNewSandbox(): void

  // New main node form
  onToggleNewMainNode(open: boolean): void
  onUpdateNewMainNodeDraft(patch: Partial<NewMainNodeDraft>, rerender?: boolean): void
  onSubmitNewMainNode(): void

  // Fork form
  onOpenForkForm(parentMainNodeId?: string): void
  onCloseForkForm(): void
  onUpdateForkDraft(patch: Partial<ForkDraft>, rerender?: boolean): void
  onPreviewForkBrief(): void
  onSubmitFork(): void

  // Archive confirm form
  onToggleArchiveConfirm(open: boolean): void
  onUpdateArchiveConfirmDraft(patch: Partial<ArchiveConfirmDraft>, rerender?: boolean): void
  onSubmitArchive(): void

  // Forks tab controls & lifecycle
  onSelectForkFilter(filter: ForkFilter): void
  onToggleBriefPreview(branchId: string): void
  onToggleRepliesList(branchId: string): void
  onDispatchBranch(branchId: string): void
  onSyncBranchReply(branchId: string): void
  onOpenManualReplyForm(branchId: string): void
  onCloseManualReplyForm(): void
  onUpdateManualReplyDraft(patch: Partial<ManualReplyDraft>, rerender?: boolean): void
  onSubmitManualReply(): void
  onOpenLockForm(branchId: string): void
  onCloseLockForm(): void
  onUpdateLockDraft(patch: Partial<LockDraft>, rerender?: boolean): void
  onSubmitLock(): void
  onReopenBranch(branchId: string): void
  onOpenMergeForm(branchId: string): void
  onCloseMergeForm(): void
  onUpdateMergeDraft(patch: Partial<MergeDraft>, rerender?: boolean): void
  onLoadMergeBotChats(botName: string): void
  onSubmitMerge(): void

  // Archive vault controls
  onUpdateArchiveSearch(patch: Partial<ArchiveSearchQuery>): void
  onResetArchiveSearch(): void
  onViewArchive(archiveId: string | null): void
  onExportArchiveMarkdown(sandboxId: string): void
  onOpenDeriveForm(archiveId: string): void
  onCloseDeriveForm(): void
  onUpdateDeriveDraft(patch: Partial<DeriveDraft>, rerender?: boolean): void
  onSubmitDerive(): void

  // v0.3.0 Gate, 3-Strike Circuit Breaker & Cold-Start Blind Audit controls
  onRunBranchGate(
    branchId: string,
    opts?: { targetPath?: string; baseRef?: string; requireTools?: string[] }
  ): void
  onRunSandboxGate(): void
  onDispatchRepair(branchId: string, mode: RepairDispatchMode, escalateBotName?: string): void
  onResetBranchStrike(branchId: string, reason?: string): void
  onGenerateAuditBrief(branchId: string): void
  onToggleDetailAuditBrief(): void
  onCopyAuditBrief(branchId: string): void
  onOpenBlindVerifyForm(branchId: string): void
  onCloseBlindVerifyForm(): void
  onUpdateBlindVerifyDraft(patch: Partial<BlindVerifyDraft>, rerender?: boolean): void
  onSubmitBlindVerify(branchId: string): void
  onOpenVerifyVerdictForm(branchId: string): void
  onCloseVerifyVerdictForm(): void
  onUpdateVerifyVerdictDraft(patch: Partial<VerifyVerdictDraft>, rerender?: boolean): void
  onSubmitVerifyVerdict(branchId: string): void
}

/* -------------------------------------------------------------------------- */
/*  Safe DOM Helpers                                                          */
/* -------------------------------------------------------------------------- */

function el<K extends keyof HTMLElementTagNameMap>(
  doc: Document,
  tag: K,
  className?: string,
  text?: string
): HTMLElementTagNameMap[K] {
  const node = doc.createElement(tag)
  if (className) node.className = className
  if (text !== undefined) node.textContent = text
  return node
}

function clearElement(node: Element): void {
  while (node.firstChild) {
    node.removeChild(node.firstChild)
  }
}

function makeButton(
  doc: Document,
  label: string,
  className: string,
  onClick: () => void,
  opts?: { disabled?: boolean; title?: string; testId?: string; type?: 'button' | 'submit' }
): HTMLButtonElement {
  const btn = el(doc, 'button', className, label)
  btn.type = opts?.type ?? 'button'
  if (opts?.disabled) btn.disabled = true
  if (opts?.title) btn.title = opts.title
  if (opts?.testId) btn.setAttribute('data-testid', opts.testId)
  btn.addEventListener('click', (evt) => {
    evt.preventDefault()
    onClick()
  })
  return btn
}

function makeBrandSvg(doc: Document): SVGSVGElement {
  const svg = doc.createElementNS(SVG_NS, 'svg')
  svg.setAttribute('width', '14')
  svg.setAttribute('height', '14')
  svg.setAttribute('viewBox', '0 0 24 24')
  svg.setAttribute('fill', 'none')
  svg.setAttribute('stroke', 'currentColor')
  svg.setAttribute('stroke-width', '2.2')
  svg.setAttribute('stroke-linecap', 'round')
  svg.setAttribute('stroke-linejoin', 'round')
  svg.setAttribute('aria-hidden', 'true')

  const p1 = doc.createElementNS(SVG_NS, 'path')
  p1.setAttribute('d', 'M6 4v16')
  const p2 = doc.createElementNS(SVG_NS, 'path')
  p2.setAttribute('d', 'M6 8c4 0 5 4 10 4')
  const p3 = doc.createElementNS(SVG_NS, 'path')
  p3.setAttribute('d', 'M16 12c-5 0-6 4-10 4')
  const c1 = doc.createElementNS(SVG_NS, 'circle')
  c1.setAttribute('cx', '6')
  c1.setAttribute('cy', '5')
  c1.setAttribute('r', '2')
  const c2 = doc.createElementNS(SVG_NS, 'circle')
  c2.setAttribute('cx', '17')
  c2.setAttribute('cy', '12')
  c2.setAttribute('r', '2')
  const c3 = doc.createElementNS(SVG_NS, 'circle')
  c3.setAttribute('cx', '6')
  c3.setAttribute('cy', '19')
  c3.setAttribute('r', '2')

  svg.appendChild(p1)
  svg.appendChild(p2)
  svg.appendChild(p3)
  svg.appendChild(c1)
  svg.appendChild(c2)
  svg.appendChild(c3)
  return svg
}

function makeField(doc: Document, labelText: string, control: HTMLElement): HTMLDivElement {
  const wrap = el(doc, 'div', 'cv-field')
  wrap.appendChild(el(doc, 'label', 'cv-label', labelText))
  wrap.appendChild(control)
  return wrap
}

function appendSafeFormattedText(doc: Document, container: HTMLElement, content: string): void {
  const parts = content.split(/(`[^`\n]+`)/g)
  for (const part of parts) {
    if (!part) continue
    if (part.length >= 2 && part.startsWith('`') && part.endsWith('`')) {
      container.appendChild(el(doc, 'code', 'cv-inline-code', part.slice(1, -1)))
    } else if (typeof doc.createTextNode === 'function') {
      container.appendChild(doc.createTextNode(part))
    } else {
      container.appendChild(el(doc, 'span', undefined, part))
    }
  }
}

function nextWorkStatus(status: BranchWorkStatus): BranchWorkStatus {
  if (status === 'in_progress') return 'done'
  if (status === 'done') return 'blocked'
  return 'in_progress'
}

/* -------------------------------------------------------------------------- */
/*  Root Panel Renderer                                                       */
/* -------------------------------------------------------------------------- */

export function renderPanel(
  doc: Document,
  root: HTMLElement,
  state: PanelState,
  actions: ViewActions
): void {
  // Capture active element focus id + caret and body scrollTop so live updates never disrupt UX
  const activeEl = doc.activeElement as
    | (HTMLElement & { selectionStart?: number | null; selectionEnd?: number | null })
    | null
  const focusId = activeEl?.getAttribute?.('data-focus-id') ?? null
  const selStart = typeof activeEl?.selectionStart === 'number' ? activeEl.selectionStart : null
  const selEnd = typeof activeEl?.selectionEnd === 'number' ? activeEl.selectionEnd : null
  const prevTab = root.getAttribute?.('data-active-tab') ?? null
  const prevBodyEl =
    typeof root.querySelector === 'function'
      ? (root.querySelector('.cv-body') as HTMLElement | null)
      : null
  const prevScrollTop =
    prevBodyEl && typeof prevBodyEl.scrollTop === 'number' ? prevBodyEl.scrollTop : 0

  clearElement(root)
  root.className = 'cv-shell'
  root.setAttribute('data-theme', state.theme)
  root.setAttribute('data-active-tab', state.tab)

  const currentSandbox = getCurrentSandbox(state)
  const activeSandboxes = getActiveSandboxes(state)
  const archivedSandboxes = getArchivedSandboxes(state)
  const forkCounts = getForkCounts(currentSandbox)

  // Sticky Header + 3-Tab Switcher
  root.appendChild(
    renderHeader(doc, state, currentSandbox, forkCounts, archivedSandboxes.length, actions)
  )

  const body = el(doc, 'main', 'cv-body')

  // Inline Toast / Error Stack
  if (state.toasts.length > 0 || state.error) {
    const toastBox = el(doc, 'div', 'cv-toasts')
    if (state.error) {
      const errBanner = el(doc, 'div', 'cv-toast tone-error')
      errBanner.setAttribute('role', 'alert')
      errBanner.appendChild(el(doc, 'span', undefined, state.error))
      toastBox.appendChild(errBanner)
    }
    for (const toast of state.toasts) {
      const item = el(doc, 'div', `cv-toast tone-${toast.tone}`)
      item.setAttribute('role', 'status')
      item.appendChild(el(doc, 'span', undefined, toast.text))
      const closeBtn = makeButton(
        doc,
        '×',
        'cv-toast-close',
        () => actions.onDismissToast(toast.id),
        {
          title: '关闭提示'
        }
      )
      item.appendChild(closeBtn)
      toastBox.appendChild(item)
    }
    body.appendChild(toastBox)
  }

  if (state.loading && state.store.sandboxes.length === 0) {
    body.appendChild(el(doc, 'div', 'cv-loading', '正在同步智脉沙盘与 Bot 列表…'))
  } else if (state.tab === 'vein') {
    body.appendChild(renderVeinTab(doc, state, currentSandbox, activeSandboxes, actions))
  } else if (state.tab === 'forks') {
    body.appendChild(renderForksTab(doc, state, currentSandbox, actions))
  } else {
    body.appendChild(renderArchiveTab(doc, state, archivedSandboxes, actions))
  }

  root.appendChild(body)

  if (prevTab === state.tab && prevScrollTop > 0) {
    const sh = body.scrollHeight
    const ch = body.clientHeight
    if (typeof sh === 'number' && typeof ch === 'number' && sh > 0) {
      body.scrollTop = Math.min(prevScrollTop, Math.max(0, sh - ch))
    } else {
      body.scrollTop = prevScrollTop
    }
  }

  // Restore focus & caret if the previously focused input still exists
  if (focusId && typeof root.querySelector === 'function') {
    const nextTarget = root.querySelector(`[data-focus-id="${focusId}"]`) as
      | (HTMLElement & {
          focus?: () => void
          setSelectionRange?: (start: number, end: number) => void
        })
      | null
    if (nextTarget && typeof nextTarget.focus === 'function') {
      nextTarget.focus()
      if (
        selStart !== null &&
        selEnd !== null &&
        typeof nextTarget.setSelectionRange === 'function'
      ) {
        try {
          nextTarget.setSelectionRange(selStart, selEnd)
        } catch {
          // Ignore input types that disallow selection range
        }
      }
    }
  }
}

/* -------------------------------------------------------------------------- */
/*  Header & Tabs                                                             */
/* -------------------------------------------------------------------------- */

function renderHeader(
  doc: Document,
  state: PanelState,
  currentSandbox: CogniVeinSandbox | null,
  forkCounts: ReturnType<typeof getForkCounts>,
  archivedCount: number,
  actions: ViewActions
): HTMLElement {
  const header = el(doc, 'header', 'cv-header')

  const top = el(doc, 'div', 'cv-header-top')
  const brand = el(doc, 'div', 'cv-brand')
  const mark = el(doc, 'span', 'cv-brand-mark')
  mark.appendChild(makeBrandSvg(doc))
  brand.appendChild(mark)

  const brandText = el(doc, 'div', 'cv-brand-text')
  brandText.appendChild(el(doc, 'span', 'cv-brand-title', '智脉 · CogniVein'))
  const wsLabel = state.workspace
    ? `${state.workspace.displayName} · ${state.workspace.branch}`
    : '人机协作分叉沙盘'
  brandText.appendChild(el(doc, 'span', 'cv-brand-sub', wsLabel))
  brand.appendChild(brandText)
  top.appendChild(brand)

  const headerActions = el(doc, 'div', 'cv-header-actions')
  if (currentSandbox) {
    headerActions.appendChild(
      makeButton(
        doc,
        '全屏沙盘',
        'cv-btn cv-btn-xs',
        () => actions.onOpenInEditor(currentSandbox.id),
        {
          disabled: Boolean(state.busyAction),
          title: '在宽屏可视化编辑器中打开 .cognivein.json',
          testId: 'btn-open-editor'
        }
      )
    )
  }
  headerActions.appendChild(
    makeButton(
      doc,
      state.busyAction === 'refresh' ? '…' : '↻',
      'cv-btn cv-btn-ghost cv-btn-xs',
      () => actions.onRefresh(),
      {
        disabled: Boolean(state.busyAction),
        title: '刷新沙盘与 Bot 状态',
        testId: 'btn-refresh'
      }
    )
  )
  top.appendChild(headerActions)
  header.appendChild(top)

  // 3-Tab Segmented Bar
  const tabsNav = el(doc, 'nav', 'cv-tabs')
  tabsNav.setAttribute('role', 'tablist')
  tabsNav.setAttribute('aria-label', '智脉面板视图切换')

  const pendingForks = forkCounts.discussing + forkCounts.locked + forkCounts.draft
  const tabDefs: { id: SidebarTab; label: string; count?: number }[] = [
    { id: 'vein', label: '脉络', count: currentSandbox ? currentSandbox.mainNodes.length : 0 },
    { id: 'forks', label: '分叉', count: pendingForks > 0 ? pendingForks : forkCounts.all },
    { id: 'archive', label: '归档库', count: archivedCount }
  ]

  for (const def of tabDefs) {
    const isActive = state.tab === def.id
    const btn = el(doc, 'button', `cv-tab-btn${isActive ? ' is-active' : ''}`)
    btn.type = 'button'
    btn.setAttribute('role', 'tab')
    btn.setAttribute('aria-selected', String(isActive))
    btn.setAttribute('data-testid', `tab-${def.id}`)
    btn.appendChild(el(doc, 'span', undefined, def.label))
    if (typeof def.count === 'number') {
      btn.appendChild(el(doc, 'span', 'cv-tab-count', String(def.count)))
    }
    btn.addEventListener('click', () => actions.onSelectTab(def.id))
    tabsNav.appendChild(btn)
  }

  header.appendChild(tabsNav)
  return header
}

/* -------------------------------------------------------------------------- */
/*  Tab 1: 脉络 (Vein Overview)                                               */
/* -------------------------------------------------------------------------- */

function renderVeinTab(
  doc: Document,
  state: PanelState,
  currentSandbox: CogniVeinSandbox | null,
  activeSandboxes: CogniVeinSandbox[],
  actions: ViewActions
): HTMLElement {
  const container = el(doc, 'div', 'cv-tab-pane')
  container.style.display = 'flex'
  container.style.flexDirection = 'column'
  container.style.gap = '10px'

  const liveSandboxes = getLiveMissionSandboxes(state)
  const manualSandboxes = getManualActiveSandboxes(state)
  const isCurrentLive = isLiveMissionSandbox(currentSandbox)

  // 1. Switcher & Top Quick Actions Card
  const switcherCard = el(doc, 'section', 'cv-card cv-card-compact')
  const switcherRow = el(doc, 'div', 'cv-switcher-row')

  const select = el(doc, 'select', 'cv-select cv-switcher-select')
  select.setAttribute('aria-label', '切换活跃脉络')
  select.setAttribute('data-testid', 'sandbox-switcher')
  if (activeSandboxes.length === 0) {
    const opt = el(doc, 'option', undefined, '暂无活跃脉络')
    opt.value = ''
    select.appendChild(opt)
    select.disabled = true
  } else if (liveSandboxes.length > 0) {
    const liveGroup = el(doc, 'optgroup')
    liveGroup.label = '实时任务（自动同步）'
    for (const sb of liveSandboxes) {
      const lm = sb.liveMission
      const statusLabel = lm ? LIVE_MISSION_STATUS_META[lm.itemStatus].label : '实时'
      const opt = el(doc, 'option', undefined, `[${statusLabel}] ${sb.title}`)
      opt.value = sb.id
      if (currentSandbox && sb.id === currentSandbox.id) {
        opt.selected = true
      }
      liveGroup.appendChild(opt)
    }
    select.appendChild(liveGroup)

    if (manualSandboxes.length > 0) {
      const manualGroup = el(doc, 'optgroup')
      manualGroup.label = '本地沙盘'
      for (const sb of manualSandboxes) {
        const opt = el(doc, 'option', undefined, sb.title)
        opt.value = sb.id
        if (currentSandbox && sb.id === currentSandbox.id) {
          opt.selected = true
        }
        manualGroup.appendChild(opt)
      }
      select.appendChild(manualGroup)
    }
    select.addEventListener('change', () => {
      if (select.value) actions.onSelectSandbox(select.value)
    })
  } else {
    for (const sb of activeSandboxes) {
      const opt = el(doc, 'option', undefined, sb.title)
      opt.value = sb.id
      if (currentSandbox && sb.id === currentSandbox.id) {
        opt.selected = true
      }
      select.appendChild(opt)
    }
    select.addEventListener('change', () => {
      if (select.value) actions.onSelectSandbox(select.value)
    })
  }
  switcherRow.appendChild(select)

  switcherRow.appendChild(
    makeButton(
      doc,
      state.newSandboxDraft.open ? '取消' : '+ 新建',
      'cv-btn cv-btn-primary cv-btn-xs',
      () => actions.onToggleNewSandbox(!state.newSandboxDraft.open),
      { testId: 'btn-toggle-new-sandbox' }
    )
  )
  switcherCard.appendChild(switcherRow)

  if (state.newSandboxDraft.open) {
    switcherCard.appendChild(renderNewSandboxForm(doc, state, actions))
  }
  container.appendChild(switcherCard)

  // 1b. Grouped Live Missions (Auto-Synced) Card
  if (liveSandboxes.length > 0 || Boolean(state.liveMeta)) {
    const liveCard = el(doc, 'section', 'cv-card cv-card-compact cv-live-section')
    liveCard.setAttribute('data-testid', 'live-missions-section')

    const liveHead = el(doc, 'div', 'cv-section-header')
    const titleWrap = el(doc, 'div', 'cv-live-head-title')
    titleWrap.appendChild(el(doc, 'span', 'cv-section-title', '实时任务（自动同步）'))
    titleWrap.appendChild(el(doc, 'span', 'cv-tab-count', String(liveSandboxes.length)))
    liveHead.appendChild(titleWrap)

    const headRight = el(doc, 'div', 'cv-live-head-right')
    if (state.liveMeta?.lastSyncedAt) {
      headRight.appendChild(
        el(doc, 'span', 'cv-brand-sub', `更新于 ${formatRelativeTime(state.liveMeta.lastSyncedAt)}`)
      )
    }
    headRight.appendChild(
      makeButton(
        doc,
        state.busyAction === 'live.refresh' ? '同步中…' : '刷新',
        'cv-btn cv-btn-ghost cv-btn-xs',
        () => actions.onRefreshLiveMissions(),
        {
          disabled: Boolean(state.busyAction),
          title: '立即从 Agent Loft 同步活跃任务与运行中的 Worker',
          testId: 'btn-refresh-live-missions'
        }
      )
    )
    liveHead.appendChild(headRight)
    liveCard.appendChild(liveHead)

    if (state.liveMeta?.error) {
      const errNote = el(doc, 'div', 'cv-live-error-note', `同步受限：${state.liveMeta.error}`)
      errNote.setAttribute('data-testid', 'live-missions-error')
      liveCard.appendChild(errNote)
    }

    if (state.liveMeta?.truncated || state.liveMeta?.worktreesTruncated) {
      const truncText =
        state.liveMeta.truncated && state.liveMeta.worktreesTruncated
          ? '部分任务与工作区结果已截断，仅展示高优先级条目。'
          : state.liveMeta.truncated
            ? '任务列表已截断，仅展示部分高优先级实时任务。'
            : '工作区进程列表已截断，部分 Worker 可能未计入。'
      const truncNote = el(doc, 'div', 'cv-live-truncated-note', truncText)
      truncNote.setAttribute('data-testid', 'live-truncated-badge')
      liveCard.appendChild(truncNote)
    }

    if (liveSandboxes.length === 0) {
      liveCard.appendChild(
        el(
          doc,
          'div',
          'cv-brand-sub',
          state.liveMeta?.error
            ? '点击右上角「刷新」可重试同步实时任务。'
            : '当前暂无进行中的 Agent Loft 实时任务，正在显示本地沙盘。'
        )
      )
    } else {
      const liveList = el(doc, 'div', 'cv-live-list')
      for (const sb of liveSandboxes) {
        const lm = sb.liveMission
        const statusInfo = lm
          ? LIVE_MISSION_STATUS_META[lm.itemStatus]
          : LIVE_MISSION_STATUS_META.in_progress
        const isSelected = currentSandbox?.id === sb.id
        const itemCard = el(doc, 'div', `cv-live-item${isSelected ? ' is-selected' : ''}`)
        itemCard.setAttribute('data-testid', `live-mission-card-${lm?.itemNumber ?? sb.id}`)

        const metaRow = el(doc, 'div', 'cv-live-meta-row')
        metaRow.appendChild(
          el(doc, 'span', `cv-live-pill cv-live-pill-${statusInfo.tone}`, statusInfo.label)
        )
        if (lm) {
          metaRow.appendChild(el(doc, 'span', 'cv-chip', `@${lm.ownerBot}`))
          if (lm.activeWorkersCount > 0) {
            metaRow.appendChild(
              el(doc, 'span', 'cv-live-workers-badge', `⚡ ${lm.activeWorkersCount} 运行中`)
            )
          } else if (lm.totalWorkersCount > 0) {
            metaRow.appendChild(el(doc, 'span', 'cv-chip', `${lm.totalWorkersCount} Worker`))
          }
        }
        itemCard.appendChild(metaRow)

        itemCard.appendChild(el(doc, 'div', 'cv-live-item-title', sb.title))
        const subline =
          lm?.itemStatus === 'needs_you' && lm.questionGist
            ? `待拍板：${truncateText(lm.questionGist, 56)}`
            : lm?.itemStatus === 'waiting' && lm.waitText
              ? `等待：${truncateText(lm.waitText, 56)}`
              : ''
        if (subline) {
          itemCard.appendChild(el(doc, 'div', 'cv-live-item-sub', subline))
        }

        const itemActions = el(doc, 'div', 'cv-btn-row')
        if (!isSelected) {
          itemActions.appendChild(
            makeButton(doc, '查看', 'cv-btn cv-btn-xs', () => actions.onSelectSandbox(sb.id), {
              disabled: Boolean(state.busyAction),
              testId: `btn-live-select-${lm?.itemNumber ?? sb.id}`
            })
          )
        } else {
          itemActions.appendChild(el(doc, 'span', 'cv-chip', '当前查看中'))
        }
        itemActions.appendChild(
          makeButton(
            doc,
            '宽屏查看',
            'cv-btn cv-btn-primary cv-btn-xs',
            () => actions.onOpenInEditor(sb.id),
            {
              disabled: Boolean(state.busyAction),
              testId: `btn-live-open-${lm?.itemNumber ?? sb.id}`
            }
          )
        )
        itemActions.appendChild(
          makeButton(
            doc,
            '另存为可编辑沙盘',
            'cv-btn cv-btn-ghost cv-btn-xs',
            () => actions.onPromoteLiveMission(sb.id),
            {
              disabled: Boolean(state.busyAction),
              testId: `btn-live-promote-${lm?.itemNumber ?? sb.id}`
            }
          )
        )
        itemCard.appendChild(itemActions)
        liveList.appendChild(itemCard)
      }
      liveCard.appendChild(liveList)
    }

    container.appendChild(liveCard)
  }

  // 1c. Local Sandboxes quick label when live missions exist
  if (liveSandboxes.length > 0 && manualSandboxes.length > 0 && isCurrentLive) {
    const localCard = el(doc, 'section', 'cv-card cv-card-compact')
    localCard.setAttribute('data-testid', 'local-sandboxes-section')
    const localHead = el(doc, 'div', 'cv-section-header')
    localHead.appendChild(
      el(doc, 'span', 'cv-section-title', `本地沙盘 (${manualSandboxes.length})`)
    )
    localHead.appendChild(
      makeButton(
        doc,
        '切回本地沙盘',
        'cv-btn cv-btn-ghost cv-btn-xs',
        () => actions.onSelectSandbox(manualSandboxes[0].id),
        { disabled: Boolean(state.busyAction), testId: 'btn-switch-local-sandbox' }
      )
    )
    localCard.appendChild(localHead)
    container.appendChild(localCard)
  }

  if (!currentSandbox) {
    const empty = el(doc, 'div', 'cv-empty')
    empty.appendChild(el(doc, 'div', 'cv-empty-title', '尚未建立活跃协作脉络'))
    empty.appendChild(
      el(
        doc,
        'div',
        'cv-empty-desc',
        '创建一个脉络沙盘，把主线目标留在主干，把细节讨论拆成横向分叉派给不同 Bot。'
      )
    )
    empty.appendChild(
      makeButton(doc, '+ 一键新建脉络', 'cv-btn cv-btn-primary', () =>
        actions.onToggleNewSandbox(true)
      )
    )
    container.appendChild(empty)
    return container
  }

  // 2. Active Vein Overview & Quick Actions Card
  const heroCard = el(doc, 'section', 'cv-card')
  const heroHead = el(doc, 'div', 'cv-section-header')
  if (isCurrentLive && currentSandbox.liveMission) {
    const lm = currentSandbox.liveMission
    const statusInfo = LIVE_MISSION_STATUS_META[lm.itemStatus]
    heroHead.appendChild(el(doc, 'span', 'cv-section-title', `实时同步中 · Item #${lm.itemNumber}`))
    heroHead.appendChild(
      el(doc, 'span', `cv-live-pill cv-live-pill-${statusInfo.tone}`, statusInfo.label)
    )
  } else {
    heroHead.appendChild(el(doc, 'span', 'cv-section-title', '当前主线沙盘'))
    if (currentSandbox.mainTarget?.botName) {
      heroHead.appendChild(
        el(doc, 'span', 'cv-chip', `主线总控 @${currentSandbox.mainTarget.botName}`)
      )
    }
  }
  heroCard.appendChild(heroHead)

  heroCard.appendChild(el(doc, 'div', 'cv-vein-title', currentSandbox.title))
  if (currentSandbox.goal) {
    heroCard.appendChild(el(doc, 'div', 'cv-vein-goal', currentSandbox.goal))
  }

  if (currentSandbox.tags.length > 0) {
    const tagRow = el(doc, 'div', 'cv-chip-row')
    for (const tag of currentSandbox.tags) {
      tagRow.appendChild(el(doc, 'span', 'cv-chip', `#${tag}`))
    }
    heroCard.appendChild(tagRow)
  }

  // KPI Strip
  const counts = getForkCounts(currentSandbox)
  const kpiStrip = el(doc, 'div', 'cv-kpi-strip')
  const kpis: [string, string][] =
    isCurrentLive && currentSandbox.liveMission
      ? [
          [String(currentSandbox.liveMission.activeWorkersCount), '运行中 Worker'],
          [String(currentSandbox.liveMission.totalWorkersCount), '关联分派'],
          [String(currentSandbox.branches.length), '视图分支']
        ]
      : [
          [String(currentSandbox.mainNodes.length), '主线节点'],
          [String(counts.discussing + counts.draft), '进行中分叉'],
          [String(counts.locked), '待合入 🔒']
        ]
  for (const [val, label] of kpis) {
    const box = el(doc, 'div', 'cv-kpi-box')
    box.appendChild(el(doc, 'span', 'cv-kpi-val', val))
    box.appendChild(el(doc, 'span', 'cv-kpi-label', label))
    kpiStrip.appendChild(box)
  }
  heroCard.appendChild(kpiStrip)

  if (isCurrentLive) {
    const liveActionRow = el(doc, 'div', 'cv-btn-row')
    liveActionRow.appendChild(
      makeButton(
        doc,
        '宽屏查看',
        'cv-btn cv-btn-primary cv-btn-xs',
        () => actions.onOpenInEditor(currentSandbox.id),
        { disabled: Boolean(state.busyAction), testId: 'btn-vein-open-editor' }
      )
    )
    liveActionRow.appendChild(
      makeButton(
        doc,
        state.busyAction === 'live.refresh' ? '同步中…' : '立即刷新',
        'cv-btn cv-btn-xs',
        () => actions.onRefreshLiveMissions(),
        { disabled: Boolean(state.busyAction), testId: 'btn-hero-refresh-live' }
      )
    )
    liveActionRow.appendChild(
      makeButton(
        doc,
        '另存为可编辑沙盘',
        'cv-btn cv-btn-ghost cv-btn-xs',
        () => actions.onPromoteLiveMission(currentSandbox.id),
        { disabled: Boolean(state.busyAction), testId: 'btn-hero-promote-live' }
      )
    )
    heroCard.appendChild(liveActionRow)
  } else {
    // v0.3.0 Compact Gate Health Summary Strip (flex-wrap, zero overflow at 320px)
    const gateHealth = computeSandboxGateHealth(currentSandbox, state.verifiedAuditBranches)
    const gateTargetId = getDefaultGateTargetBranchId(currentSandbox, state.selectedItem)
    const gateStrip = el(doc, 'div', 'cv-gate-health-strip')
    gateStrip.setAttribute('data-testid', 'vein-gate-health-strip')

    const gatePills = el(doc, 'div', 'cv-gate-health-pills')
    const passPill = el(
      doc,
      'span',
      'cv-gate-badge cv-gate-badge-pass',
      `通过 ${gateHealth.passed}`
    )
    passPill.setAttribute('data-testid', 'gate-health-passed')
    gatePills.appendChild(passPill)

    const failPill = el(
      doc,
      'span',
      'cv-gate-badge cv-gate-badge-fail',
      `失败 ${gateHealth.failed}`
    )
    failPill.setAttribute('data-testid', 'gate-health-failed')
    gatePills.appendChild(failPill)

    const haltPill = el(
      doc,
      'span',
      'cv-gate-badge cv-gate-badge-blocked',
      `熔断 ${gateHealth.halted}`
    )
    haltPill.setAttribute('data-testid', 'gate-health-halted')
    gatePills.appendChild(haltPill)

    const auditPill = el(
      doc,
      'span',
      'cv-track-badge cv-track-cold_start_blind',
      `待盲审 ${gateHealth.pendingBlindAudit}`
    )
    auditPill.setAttribute('data-testid', 'gate-health-audit')
    gatePills.appendChild(auditPill)
    gateStrip.appendChild(gatePills)

    const gateQuickBtns = el(doc, 'div', 'cv-btn-row')
    gateQuickBtns.appendChild(
      makeButton(
        doc,
        state.busyAction?.startsWith('runGate:') ? '质检中…' : '🛡 跑门禁',
        'cv-btn cv-btn-xs',
        () => actions.onRunSandboxGate(),
        {
          disabled: Boolean(state.busyAction) || !gateTargetId,
          title: gateTargetId
            ? '对选中分叉（或首个活跃分叉）运行 0-Token 质检门禁（⌘⇧G）'
            : '暂无可质检分叉',
          testId: 'btn-vein-run-gate'
        }
      )
    )
    if (gateTargetId) {
      gateQuickBtns.appendChild(
        makeButton(
          doc,
          state.busyAction === `auditBrief:${gateTargetId}` ? '生成中…' : '📋 盲审简报',
          'cv-btn cv-btn-ghost cv-btn-xs',
          () => {
            actions.onOpenBranchDetail(gateTargetId)
            actions.onGenerateAuditBrief(gateTargetId)
          },
          {
            disabled: Boolean(state.busyAction),
            title: '生成冷启动盲审简报 AUDIT_INDEX.md',
            testId: 'btn-vein-gen-audit'
          }
        )
      )
    }
    gateStrip.appendChild(gateQuickBtns)
    heroCard.appendChild(gateStrip)

    // Quick Actions Row
    const quickRow = el(doc, 'div', 'cv-btn-row')
    quickRow.appendChild(
      makeButton(
        doc,
        state.forkDraft.open ? '收起拆分支' : '⑂ 拆分支',
        'cv-btn cv-btn-primary cv-btn-xs',
        () => (state.forkDraft.open ? actions.onCloseForkForm() : actions.onOpenForkForm()),
        { disabled: Boolean(state.busyAction), testId: 'btn-open-fork' }
      )
    )
    quickRow.appendChild(
      makeButton(
        doc,
        state.newMainNodeDraft.open ? '收起节点' : '+ 主线节点',
        'cv-btn cv-btn-xs',
        () => actions.onToggleNewMainNode(!state.newMainNodeDraft.open),
        { disabled: Boolean(state.busyAction), testId: 'btn-toggle-main-node' }
      )
    )
    quickRow.appendChild(
      makeButton(
        doc,
        '全屏编辑器',
        'cv-btn cv-btn-xs',
        () => actions.onOpenInEditor(currentSandbox.id),
        { disabled: Boolean(state.busyAction), testId: 'btn-vein-open-editor' }
      )
    )
    quickRow.appendChild(
      makeButton(
        doc,
        state.archiveConfirmDraft.open ? '取消归档' : '📦 归档脉络',
        'cv-btn cv-btn-xs',
        () => actions.onToggleArchiveConfirm(!state.archiveConfirmDraft.open),
        { disabled: Boolean(state.busyAction), testId: 'btn-toggle-archive' }
      )
    )
    heroCard.appendChild(quickRow)

    if (state.forkDraft.open) {
      heroCard.appendChild(renderForkForm(doc, state, currentSandbox, actions))
    }
    if (state.newMainNodeDraft.open) {
      heroCard.appendChild(renderNewMainNodeForm(doc, state, actions))
    }
    if (state.archiveConfirmDraft.open) {
      heroCard.appendChild(renderArchiveConfirmForm(doc, state, currentSandbox, actions))
    }
  }

  container.appendChild(heroCard)

  // 3. Compact SVG Mini-Graph Card
  const graphCard = el(doc, 'section', 'cv-card')
  const graphHeader = el(doc, 'div', 'cv-section-header')
  graphHeader.appendChild(el(doc, 'span', 'cv-section-title', '迷你分支脉络图'))
  graphHeader.appendChild(el(doc, 'span', 'cv-brand-sub', '点击节点查看详情'))
  graphCard.appendChild(graphHeader)

  const graphFrame = el(doc, 'div', 'cv-minigraph-frame')
  graphFrame.setAttribute('data-testid', 'mini-graph-frame')
  const layout = computeMiniGraphLayout(currentSandbox, { width: 336 })
  const svg = renderMiniGraphSvg(doc, layout, {
    selectedItem: state.selectedItem,
    onSelect: (item) => actions.onSelectGraphItem(item)
  })
  graphFrame.appendChild(svg)
  graphCard.appendChild(graphFrame)

  const legend = el(doc, 'div', 'cv-legend')
  for (const label of ['◎ 主线目标', '◆ 里程碑', '🔒 已拍板', '⤢ 已合入']) {
    legend.appendChild(el(doc, 'span', undefined, label))
  }
  graphCard.appendChild(legend)
  container.appendChild(graphCard)

  // 4. Node / Branch Inspector Card
  const inspector = renderInspectorCard(doc, state, currentSandbox, actions)
  if (inspector) {
    container.appendChild(inspector)
  }

  return container
}

function renderNewSandboxForm(doc: Document, state: PanelState, actions: ViewActions): HTMLElement {
  const form = el(doc, 'div', 'cv-form')
  form.setAttribute('data-testid', 'form-new-sandbox')

  const titleInput = el(doc, 'input', 'cv-input')
  titleInput.type = 'text'
  titleInput.placeholder = '例如：支付引擎重构架构方案'
  titleInput.value = state.newSandboxDraft.title
  titleInput.setAttribute('data-focus-id', 'new-sandbox-title')
  titleInput.setAttribute('data-testid', 'input-new-sandbox-title')
  titleInput.addEventListener('input', () =>
    actions.onUpdateNewSandboxDraft({ title: titleInput.value }, false)
  )
  form.appendChild(makeField(doc, '脉络标题', titleInput))

  const goalInput = el(doc, 'textarea', 'cv-textarea')
  goalInput.placeholder = '主线大目标（只留核心架构与最终验收目标）'
  goalInput.value = state.newSandboxDraft.goal
  goalInput.setAttribute('data-focus-id', 'new-sandbox-goal')
  goalInput.setAttribute('data-testid', 'input-new-sandbox-goal')
  goalInput.addEventListener('input', () =>
    actions.onUpdateNewSandboxDraft({ goal: goalInput.value }, false)
  )
  form.appendChild(makeField(doc, '主线目标', goalInput))

  const grid = el(doc, 'div', 'cv-form-grid-2')
  const botSelect = el(doc, 'select', 'cv-select')
  botSelect.setAttribute('data-testid', 'select-new-sandbox-bot')
  const emptyOpt = el(doc, 'option', undefined, '默认主线 Bot')
  emptyOpt.value = ''
  botSelect.appendChild(emptyOpt)
  for (const bot of state.bots) {
    const opt = el(doc, 'option', undefined, `@${bot.name} (${bot.agent})`)
    opt.value = bot.name
    if (bot.name === state.newSandboxDraft.mainBot) opt.selected = true
    botSelect.appendChild(opt)
  }
  botSelect.addEventListener('change', () =>
    actions.onUpdateNewSandboxDraft({ mainBot: botSelect.value }, false)
  )
  grid.appendChild(makeField(doc, '主线总控 Bot', botSelect))

  const tagsInput = el(doc, 'input', 'cv-input')
  tagsInput.type = 'text'
  tagsInput.placeholder = '架构, 支付'
  tagsInput.value = state.newSandboxDraft.tagsText
  tagsInput.setAttribute('data-focus-id', 'new-sandbox-tags')
  tagsInput.addEventListener('input', () =>
    actions.onUpdateNewSandboxDraft({ tagsText: tagsInput.value }, false)
  )
  grid.appendChild(makeField(doc, '标签 (逗号分隔)', tagsInput))
  form.appendChild(grid)

  const actionsRow = el(doc, 'div', 'cv-btn-row')
  actionsRow.appendChild(
    makeButton(
      doc,
      state.busyAction === 'sandbox.create' ? '创建中…' : '创建并切换',
      'cv-btn cv-btn-primary cv-btn-xs',
      () => actions.onSubmitNewSandbox(),
      { disabled: Boolean(state.busyAction), testId: 'btn-submit-new-sandbox' }
    )
  )
  actionsRow.appendChild(
    makeButton(doc, '取消', 'cv-btn cv-btn-ghost cv-btn-xs', () =>
      actions.onToggleNewSandbox(false)
    )
  )
  form.appendChild(actionsRow)
  return form
}

function renderNewMainNodeForm(
  doc: Document,
  state: PanelState,
  actions: ViewActions
): HTMLElement {
  const form = el(doc, 'div', 'cv-form')
  form.setAttribute('data-testid', 'form-new-main-node')

  const kindSelect = el(doc, 'select', 'cv-select')
  kindSelect.setAttribute('data-testid', 'select-main-node-kind')
  for (const [val, label] of [
    ['milestone', '里程碑 (milestone)'],
    ['note', '主线备注 (note)']
  ] as const) {
    const opt = el(doc, 'option', undefined, label)
    opt.value = val
    if (state.newMainNodeDraft.kind === val) opt.selected = true
    kindSelect.appendChild(opt)
  }
  kindSelect.addEventListener('change', () =>
    actions.onUpdateNewMainNodeDraft(
      { kind: kindSelect.value === 'note' ? 'note' : 'milestone' },
      false
    )
  )
  form.appendChild(makeField(doc, '节点类型', kindSelect))

  const titleInput = el(doc, 'input', 'cv-input')
  titleInput.type = 'text'
  titleInput.placeholder = '例如：完成接口协议冻结'
  titleInput.value = state.newMainNodeDraft.title
  titleInput.setAttribute('data-focus-id', 'new-main-title')
  titleInput.setAttribute('data-testid', 'input-main-node-title')
  titleInput.addEventListener('input', () =>
    actions.onUpdateNewMainNodeDraft({ title: titleInput.value }, false)
  )
  form.appendChild(makeField(doc, '节点标题', titleInput))

  const summaryInput = el(doc, 'textarea', 'cv-textarea')
  summaryInput.placeholder = '主线摘要（简短清晰，便于后续分叉自动汇总前情提要）'
  summaryInput.value = state.newMainNodeDraft.summary
  summaryInput.setAttribute('data-focus-id', 'new-main-summary')
  summaryInput.setAttribute('data-testid', 'input-main-node-summary')
  summaryInput.addEventListener('input', () =>
    actions.onUpdateNewMainNodeDraft({ summary: summaryInput.value }, false)
  )
  form.appendChild(makeField(doc, '摘要说明', summaryInput))

  const refsInput = el(doc, 'input', 'cv-input')
  refsInput.type = 'text'
  refsInput.placeholder = '可选：关联文件路径或 PR 编号'
  refsInput.value = state.newMainNodeDraft.refsText
  refsInput.setAttribute('data-focus-id', 'new-main-refs')
  refsInput.addEventListener('input', () =>
    actions.onUpdateNewMainNodeDraft({ refsText: refsInput.value }, false)
  )
  form.appendChild(makeField(doc, '关联引用 (可选)', refsInput))

  const row = el(doc, 'div', 'cv-btn-row')
  row.appendChild(
    makeButton(
      doc,
      state.busyAction === 'main.addNode' ? '写入中…' : '添加到主线',
      'cv-btn cv-btn-primary cv-btn-xs',
      () => actions.onSubmitNewMainNode(),
      { disabled: Boolean(state.busyAction), testId: 'btn-submit-main-node' }
    )
  )
  row.appendChild(
    makeButton(doc, '取消', 'cv-btn cv-btn-ghost cv-btn-xs', () =>
      actions.onToggleNewMainNode(false)
    )
  )
  form.appendChild(row)
  return form
}

function renderForkForm(
  doc: Document,
  state: PanelState,
  sandbox: CogniVeinSandbox,
  actions: ViewActions
): HTMLElement {
  const form = el(doc, 'div', 'cv-form')
  form.setAttribute('data-testid', 'form-fork')
  const draft = state.forkDraft

  const parentSelect = el(doc, 'select', 'cv-select')
  parentSelect.setAttribute('data-testid', 'select-fork-parent')
  for (const node of sandbox.mainNodes) {
    const opt = el(
      doc,
      'option',
      undefined,
      `${MAIN_NODE_KIND_META[node.kind].symbol} ${truncateText(node.title, 26)}`
    )
    opt.value = node.id
    if (node.id === draft.parentMainNodeId) opt.selected = true
    parentSelect.appendChild(opt)
  }
  parentSelect.addEventListener('change', () =>
    actions.onUpdateForkDraft({ parentMainNodeId: parentSelect.value }, false)
  )
  form.appendChild(makeField(doc, '分叉起点（主线节点）', parentSelect))

  const titleInput = el(doc, 'input', 'cv-input')
  titleInput.type = 'text'
  titleInput.placeholder = '例如：Redis 幂等锁与降级策略深聊'
  titleInput.value = draft.title
  titleInput.setAttribute('data-focus-id', 'fork-title')
  titleInput.setAttribute('data-testid', 'input-fork-title')
  titleInput.addEventListener('input', () =>
    actions.onUpdateForkDraft({ title: titleInput.value }, false)
  )
  form.appendChild(makeField(doc, '分支主题', titleInput))

  const qInput = el(doc, 'textarea', 'cv-textarea')
  qInput.placeholder = '希望 Bot 在独立深聊中攻克的具体问题与权衡点'
  qInput.value = draft.question
  qInput.setAttribute('data-focus-id', 'fork-question')
  qInput.setAttribute('data-testid', 'input-fork-question')
  qInput.addEventListener('input', () =>
    actions.onUpdateForkDraft({ question: qInput.value }, false)
  )
  form.appendChild(makeField(doc, '深聊议题', qInput))

  // Bot selector + refresh bots button
  const botRow = el(doc, 'div', 'cv-switcher-row')
  const botSelect = el(doc, 'select', 'cv-select cv-switcher-select')
  botSelect.setAttribute('data-testid', 'select-fork-bot')
  const botOptions = state.bots.length > 0 ? state.bots : []
  if (botOptions.length === 0) {
    const fallbackName = draft.assigneeBot || 'Sol6.2'
    const opt = el(doc, 'option', undefined, `@${fallbackName}`)
    opt.value = fallbackName
    opt.selected = true
    botSelect.appendChild(opt)
  } else {
    let hasSelected = false
    for (const bot of botOptions) {
      const opt = el(
        doc,
        'option',
        undefined,
        `@${bot.name}${bot.purpose ? ` · ${truncateText(bot.purpose, 14)}` : ''}`
      )
      opt.value = bot.name
      if (bot.name === draft.assigneeBot) {
        opt.selected = true
        hasSelected = true
      }
      botSelect.appendChild(opt)
    }
    if (!hasSelected && draft.assigneeBot) {
      const customOpt = el(doc, 'option', undefined, `@${draft.assigneeBot}`)
      customOpt.value = draft.assigneeBot
      customOpt.selected = true
      botSelect.appendChild(customOpt)
    }
  }
  botSelect.addEventListener('change', () =>
    actions.onUpdateForkDraft({ assigneeBot: botSelect.value }, false)
  )
  botRow.appendChild(botSelect)
  botRow.appendChild(
    makeButton(doc, '刷新 Bot', 'cv-btn cv-btn-xs', () => actions.onRefreshBots(), {
      disabled: Boolean(state.busyAction),
      testId: 'btn-refresh-bots'
    })
  )
  form.appendChild(makeField(doc, '派发目标 Bot', botRow))

  // Lane color swatches
  const swatchRow = el(doc, 'div', 'cv-swatch-row')
  for (const color of LANE_COLORS) {
    const swatch = el(
      doc,
      'button',
      `cv-swatch-btn cv-lane-${color}${draft.laneColor === color ? ' is-selected' : ''}`
    )
    swatch.type = 'button'
    swatch.title = LANE_COLOR_LABELS[color]
    swatch.setAttribute('aria-label', `分支泳道颜色 ${LANE_COLOR_LABELS[color]}`)
    swatch.addEventListener('click', () =>
      actions.onUpdateForkDraft({ laneColor: color as LaneColor }, true)
    )
    swatchRow.appendChild(swatch)
  }
  form.appendChild(makeField(doc, '分支泳道颜色', swatchRow))

  // Dispatch immediately & mode
  const dispatchGrid = el(doc, 'div', 'cv-form-grid-2')
  const checkWrap = el(doc, 'label', 'cv-checkbox-row')
  const check = el(doc, 'input')
  check.type = 'checkbox'
  check.checked = draft.dispatchNow
  check.setAttribute('data-testid', 'checkbox-fork-dispatch-now')
  check.addEventListener('change', () =>
    actions.onUpdateForkDraft({ dispatchNow: check.checked }, true)
  )
  checkWrap.appendChild(check)
  checkWrap.appendChild(el(doc, 'span', undefined, '创建后立即派发'))
  dispatchGrid.appendChild(checkWrap)

  const modeSelect = el(doc, 'select', 'cv-select')
  modeSelect.disabled = !draft.dispatchNow
  for (const [m, label] of [
    ['handoff', '独立深聊 (handoff)'],
    ['question', '问询回传 (question)']
  ] as const) {
    const opt = el(doc, 'option', undefined, label)
    opt.value = m
    if (draft.dispatchMode === m) opt.selected = true
    modeSelect.appendChild(opt)
  }
  modeSelect.addEventListener('change', () =>
    actions.onUpdateForkDraft(
      { dispatchMode: modeSelect.value === 'question' ? 'question' : 'handoff' },
      false
    )
  )
  dispatchGrid.appendChild(modeSelect)
  form.appendChild(dispatchGrid)

  // Preview context brief
  const briefRow = el(doc, 'div', 'cv-section-header')
  briefRow.appendChild(el(doc, 'span', 'cv-label', '前情提要 (Context Briefing)'))
  briefRow.appendChild(
    makeButton(
      doc,
      draft.briefLoading ? '编译中…' : '预览前情提要',
      'cv-btn cv-btn-xs',
      () => actions.onPreviewForkBrief(),
      { disabled: draft.briefLoading || Boolean(state.busyAction), testId: 'btn-preview-brief' }
    )
  )
  form.appendChild(briefRow)

  if (draft.previewBrief || draft.customBrief) {
    const briefArea = el(doc, 'textarea', 'cv-textarea cv-textarea-mono')
    briefArea.value = draft.customBrief || draft.previewBrief
    briefArea.setAttribute('data-focus-id', 'fork-brief')
    briefArea.setAttribute('data-testid', 'textarea-fork-brief')
    briefArea.addEventListener('input', () =>
      actions.onUpdateForkDraft({ customBrief: briefArea.value }, false)
    )
    form.appendChild(briefArea)
  }

  const submitRow = el(doc, 'div', 'cv-btn-row')
  submitRow.appendChild(
    makeButton(
      doc,
      state.busyAction === 'branch.fork'
        ? '处理中…'
        : draft.dispatchNow
          ? '创建并派发分叉'
          : '保存草稿分叉',
      'cv-btn cv-btn-primary cv-btn-xs',
      () => actions.onSubmitFork(),
      { disabled: Boolean(state.busyAction), testId: 'btn-submit-fork' }
    )
  )
  submitRow.appendChild(
    makeButton(doc, '取消', 'cv-btn cv-btn-ghost cv-btn-xs', () => actions.onCloseForkForm())
  )
  form.appendChild(submitRow)

  return form
}

function renderArchiveConfirmForm(
  doc: Document,
  state: PanelState,
  sandbox: CogniVeinSandbox,
  actions: ViewActions
): HTMLElement {
  const form = el(doc, 'div', 'cv-form')
  form.setAttribute('data-testid', 'form-archive-confirm')

  const stats = computeSandboxCompressionStats(sandbox)
  form.appendChild(
    el(
      doc,
      'div',
      'cv-brand-sub',
      `将冻结 ${stats.mainNodeCount} 个主线节点、${stats.branchCount} 条分叉（已合入 ${stats.mergedBranchCount}）并沉淀至归档库。`
    )
  )

  const summaryInput = el(doc, 'textarea', 'cv-textarea')
  summaryInput.placeholder = '归档总结（留空将自动基于主线目标与已合入结论生成）'
  summaryInput.value = state.archiveConfirmDraft.archiveSummary
  summaryInput.setAttribute('data-focus-id', 'archive-summary')
  summaryInput.setAttribute('data-testid', 'input-archive-summary')
  summaryInput.addEventListener('input', () =>
    actions.onUpdateArchiveConfirmDraft({ archiveSummary: summaryInput.value }, false)
  )
  form.appendChild(makeField(doc, '归档摘要', summaryInput))

  const tagsInput = el(doc, 'input', 'cv-input')
  tagsInput.type = 'text'
  tagsInput.placeholder = '归档标签（逗号分隔）'
  tagsInput.value = state.archiveConfirmDraft.tagsText
  tagsInput.setAttribute('data-focus-id', 'archive-tags')
  tagsInput.addEventListener('input', () =>
    actions.onUpdateArchiveConfirmDraft({ tagsText: tagsInput.value }, false)
  )
  form.appendChild(makeField(doc, '归档标签', tagsInput))

  const checkWrap = el(doc, 'label', 'cv-checkbox-row')
  const writeCheck = el(doc, 'input')
  writeCheck.type = 'checkbox'
  writeCheck.checked = state.archiveConfirmDraft.writeFile
  writeCheck.addEventListener('change', () =>
    actions.onUpdateArchiveConfirmDraft({ writeFile: writeCheck.checked }, false)
  )
  checkWrap.appendChild(writeCheck)
  checkWrap.appendChild(el(doc, 'span', undefined, '同时在归档目录写入本地 Markdown 决策报告'))
  form.appendChild(checkWrap)

  const row = el(doc, 'div', 'cv-btn-row')
  row.appendChild(
    makeButton(
      doc,
      state.busyAction === 'sandbox.archive' ? '归档中…' : '确认归档',
      'cv-btn cv-btn-primary cv-btn-xs',
      () => actions.onSubmitArchive(),
      { disabled: Boolean(state.busyAction), testId: 'btn-submit-archive' }
    )
  )
  row.appendChild(
    makeButton(doc, '取消', 'cv-btn cv-btn-ghost cv-btn-xs', () =>
      actions.onToggleArchiveConfirm(false)
    )
  )
  form.appendChild(row)
  return form
}

function renderInspectorCard(
  doc: Document,
  state: PanelState,
  sandbox: CogniVeinSandbox,
  actions: ViewActions
): HTMLElement | null {
  if (!state.selectedItem) return null

  const card = el(doc, 'section', 'cv-card cv-card-compact')
  card.setAttribute('data-testid', 'graph-inspector')

  if (state.selectedItem.kind === 'main') {
    const node = sandbox.mainNodes.find((n) => n.id === state.selectedItem?.id)
    if (!node) return null

    const head = el(doc, 'div', 'cv-section-header')
    head.appendChild(
      el(
        doc,
        'span',
        'cv-section-title',
        `${MAIN_NODE_KIND_META[node.kind].symbol} ${MAIN_NODE_KIND_META[node.kind].label}`
      )
    )
    head.appendChild(el(doc, 'span', 'cv-brand-sub', formatRelativeTime(node.updatedAt)))
    card.appendChild(head)

    card.appendChild(el(doc, 'div', 'cv-fork-title', node.title))
    if (node.summary) {
      card.appendChild(el(doc, 'div', 'cv-fork-question', node.summary))
    }

    if (node.refs && node.refs.length > 0) {
      const refsRow = el(doc, 'div', 'cv-chip-row')
      for (const ref of node.refs) {
        refsRow.appendChild(el(doc, 'span', 'cv-chip cv-chip-mono', ref))
      }
      card.appendChild(refsRow)
    }

    const btnRow = el(doc, 'div', 'cv-btn-row')
    if (!isLiveMissionSandbox(sandbox)) {
      btnRow.appendChild(
        makeButton(doc, '⑂ 从此节点拆分支', 'cv-btn cv-btn-primary cv-btn-xs', () =>
          actions.onOpenForkForm(node.id)
        )
      )
    } else {
      btnRow.appendChild(
        makeButton(doc, '另存为可编辑沙盘', 'cv-btn cv-btn-primary cv-btn-xs', () =>
          actions.onPromoteLiveMission(sandbox.id)
        )
      )
    }
    btnRow.appendChild(
      makeButton(doc, '取消选中', 'cv-btn cv-btn-ghost cv-btn-xs', () =>
        actions.onSelectGraphItem(null)
      )
    )
    card.appendChild(btnRow)
    return card
  }

  const branch = sandbox.branches.find((b) => b.id === state.selectedItem?.id)
  if (!branch) return null

  const head = el(doc, 'div', 'cv-section-header')
  const left = el(doc, 'div', 'cv-fork-title-wrap')
  left.appendChild(el(doc, 'span', `cv-lane-dot cv-lane-${branch.laneColor}`))
  left.appendChild(el(doc, 'span', 'cv-section-title', `分叉 · @${branch.assigneeBot}`))
  head.appendChild(left)
  head.appendChild(
    el(
      doc,
      'span',
      `cv-status-pill cv-status-${branch.status}`,
      `${BRANCH_STATUS_META[branch.status].symbol} ${BRANCH_STATUS_META[branch.status].label}`
    )
  )
  card.appendChild(head)

  card.appendChild(el(doc, 'div', 'cv-fork-title', branch.title))
  card.appendChild(el(doc, 'div', 'cv-fork-question', branch.question))

  // v0.3.0 Auto-wrapping Gate / Strike / Track status bar inside inspector preview
  card.appendChild(renderBranchGateBar(doc, state, sandbox, branch, actions, 'inspector'))

  // Concrete execution snapshot strip right inside the inspector preview
  const workLog = branch.workLog ?? []
  const activityBar = el(doc, 'div', 'cv-activity-strip')
  activityBar.appendChild(el(doc, 'span', undefined, formatBranchActivitySummary(branch)))
  card.appendChild(activityBar)

  if (workLog.length > 0) {
    const previewList = el(doc, 'div', 'cv-work-list')
    for (const item of workLog.slice(0, 2)) {
      const row = el(doc, 'div', 'cv-work-item')
      row.appendChild(
        el(
          doc,
          'div',
          'cv-work-title',
          `${WORK_STATUS_META[item.status].symbol} [${WORK_KIND_META[item.kind].label}] ${item.title}`
        )
      )
      if (item.evidence) {
        row.appendChild(el(doc, 'span', 'cv-evidence-chip', item.evidence))
      }
      previewList.appendChild(row)
    }
    card.appendChild(previewList)
  }

  if (branch.decision) {
    card.appendChild(
      el(
        doc,
        'div',
        'cv-chip cv-chip-mono',
        `🔒 #${branch.decision.sealHash} · ${truncateText(branch.decision.conclusion, 32)}`
      )
    )
  }

  const btnRow = el(doc, 'div', 'cv-btn-row')
  btnRow.appendChild(
    makeButton(
      doc,
      '查看执行实录与完整对话 →',
      'cv-btn cv-btn-primary cv-btn-xs',
      () => actions.onOpenBranchDetail(branch.id),
      { testId: `btn-inspector-detail-${branch.id}` }
    )
  )
  btnRow.appendChild(
    makeButton(doc, '取消选中', 'cv-btn cv-btn-ghost cv-btn-xs', () =>
      actions.onSelectGraphItem(null)
    )
  )
  card.appendChild(btnRow)
  return card
}

/* -------------------------------------------------------------------------- */
/*  Tab 2: 分叉 (Forks Management)                                            */
/* -------------------------------------------------------------------------- */

function renderForksTab(
  doc: Document,
  state: PanelState,
  sandbox: CogniVeinSandbox | null,
  actions: ViewActions
): HTMLElement {
  const container = el(doc, 'div', 'cv-tab-pane')
  container.style.display = 'flex'
  container.style.flexDirection = 'column'
  container.style.gap = '10px'

  if (!sandbox) {
    const empty = el(doc, 'div', 'cv-empty')
    empty.appendChild(el(doc, 'div', 'cv-empty-title', '请先选择或创建活跃脉络'))
    empty.appendChild(
      makeButton(doc, '前往脉络页', 'cv-btn cv-btn-primary cv-btn-xs', () =>
        actions.onSelectTab('vein')
      )
    )
    container.appendChild(empty)
    return container
  }

  // Expanded Branch Detail Panel drill-down when a branch is opened
  if (state.detailBranchId) {
    const detailBranch = sandbox.branches.find((b) => b.id === state.detailBranchId)
    if (detailBranch) {
      container.appendChild(renderBranchDetailPanel(doc, state, sandbox, detailBranch, actions))
      return container
    }
  }

  const counts = getForkCounts(sandbox)

  // Filter Bar + Quick New Fork Button
  const isLive = isLiveMissionSandbox(sandbox)
  const topCard = el(doc, 'section', 'cv-card cv-card-compact')
  const head = el(doc, 'div', 'cv-section-header')
  head.appendChild(
    el(doc, 'span', 'cv-section-title', `分叉管理 · ${truncateText(sandbox.title, 16)}`)
  )
  if (isLive) {
    head.appendChild(
      makeButton(
        doc,
        '另存为可编辑',
        'cv-btn cv-btn-xs',
        () => actions.onPromoteLiveMission(sandbox.id),
        { disabled: Boolean(state.busyAction), testId: 'btn-forks-promote-live' }
      )
    )
  } else {
    head.appendChild(
      makeButton(
        doc,
        state.forkDraft.open ? '收起' : '+ 拆分支',
        'cv-btn cv-btn-primary cv-btn-xs',
        () => (state.forkDraft.open ? actions.onCloseForkForm() : actions.onOpenForkForm()),
        { testId: 'btn-forks-new' }
      )
    )
  }
  topCard.appendChild(head)

  const filterBar = el(doc, 'div', 'cv-filter-bar')
  filterBar.setAttribute('role', 'group')
  filterBar.setAttribute('aria-label', '按分支状态筛选')

  const filterSpecs: { key: ForkFilter; label: string; count: number; alwaysShow: boolean }[] = [
    { key: 'all', label: '全部', count: counts.all, alwaysShow: true },
    { key: 'draft', label: '草稿', count: counts.draft, alwaysShow: true },
    { key: 'discussing', label: '深聊中', count: counts.discussing, alwaysShow: true },
    { key: 'locked', label: '已拍板待合入', count: counts.locked, alwaysShow: true },
    { key: 'merged', label: '已合入', count: counts.merged, alwaysShow: true },
    { key: 'abandoned', label: '已放弃', count: counts.abandoned, alwaysShow: false }
  ]

  for (const spec of filterSpecs) {
    if (!spec.alwaysShow && spec.count === 0 && state.forkFilter !== spec.key) continue
    const isActive = state.forkFilter === spec.key
    const pill = makeButton(
      doc,
      `${spec.label} (${spec.count})`,
      `cv-filter-pill${isActive ? ' is-active' : ''}`,
      () => actions.onSelectForkFilter(spec.key),
      { testId: `filter-fork-${spec.key}` }
    )
    filterBar.appendChild(pill)
  }
  topCard.appendChild(filterBar)

  if (state.forkDraft.open) {
    topCard.appendChild(renderForkForm(doc, state, sandbox, actions))
  }
  container.appendChild(topCard)

  // Filtered Fork Cards
  const branches = filterBranches(sandbox, state.forkFilter)
  if (branches.length === 0) {
    const empty = el(doc, 'div', 'cv-empty')
    empty.appendChild(
      el(
        doc,
        'div',
        'cv-empty-title',
        state.forkFilter === 'all' ? '当前脉络还没有横向分叉' : '该状态下暂无分叉'
      )
    )
    empty.appendChild(
      el(
        doc,
        'div',
        'cv-empty-desc',
        '从主线节点拆出横向分叉并派发给专业 Bot 深聊，拍板锁死后再一键合回主线。'
      )
    )
    container.appendChild(empty)
    return container
  }

  const mainById = new Map<string, MainNode>()
  for (const node of sandbox.mainNodes) {
    mainById.set(node.id, node)
  }

  for (const branch of branches) {
    container.appendChild(renderForkCard(doc, state, sandbox, branch, mainById, actions))
  }

  return container
}

function renderForkCard(
  doc: Document,
  state: PanelState,
  sandbox: CogniVeinSandbox,
  branch: BranchNode,
  mainById: Map<string, MainNode>,
  actions: ViewActions
): HTMLElement {
  const isFocused = state.expandedBranchId === branch.id
  const card = el(doc, 'article', `cv-card cv-fork-card${isFocused ? ' is-focused' : ''}`)
  card.setAttribute('data-lane', branch.laneColor)
  card.setAttribute('data-branch-id', branch.id)
  card.setAttribute('data-testid', `fork-card-${branch.id}`)

  // Header: lane dot + clickable title (opens Branch Detail Panel) + status pill
  const head = el(doc, 'div', 'cv-fork-head')
  const titleWrap = el(doc, 'div', 'cv-fork-title-wrap')
  titleWrap.appendChild(el(doc, 'span', `cv-lane-dot cv-lane-${branch.laneColor}`))
  const titleBtn = el(doc, 'button', 'cv-title-link cv-fork-title', branch.title)
  titleBtn.type = 'button'
  titleBtn.setAttribute('data-testid', `btn-open-detail-${branch.id}`)
  titleBtn.addEventListener('click', () => actions.onOpenBranchDetail(branch.id))
  titleWrap.appendChild(titleBtn)
  head.appendChild(titleWrap)

  const statusMeta = BRANCH_STATUS_META[branch.status]
  head.appendChild(
    el(
      doc,
      'span',
      `cv-status-pill cv-status-${branch.status}`,
      `${statusMeta.symbol} ${statusMeta.shortLabel}`
    )
  )
  card.appendChild(head)

  // Concrete execution summary strip on each fork list card
  const strip = el(doc, 'div', 'cv-activity-strip')
  strip.appendChild(el(doc, 'span', undefined, formatBranchActivitySummary(branch)))
  strip.appendChild(
    makeButton(
      doc,
      '执行实录 →',
      'cv-btn cv-btn-ghost cv-btn-xs',
      () => actions.onOpenBranchDetail(branch.id),
      { testId: `btn-detail-link-${branch.id}` }
    )
  )
  card.appendChild(strip)

  // v0.3.0 Auto-wrapping Gate / Strike / Track status bar on every fork card
  const gateSummary = deriveBranchGateSummary(branch)
  card.appendChild(renderBranchGateBar(doc, state, sandbox, branch, actions, 'fork'))

  // Meta Chips: Bot, Parent Node, Dispatch info, Updated time
  const metaRow = el(doc, 'div', 'cv-chip-row')
  metaRow.appendChild(el(doc, 'span', 'cv-chip', `@${branch.assigneeBot}`))
  const parentNode = mainById.get(branch.parentMainNodeId)
  if (parentNode) {
    metaRow.appendChild(el(doc, 'span', 'cv-chip', `源自 ${truncateText(parentNode.title, 14)}`))
  }
  if (branch.dispatch?.chatTitle || branch.dispatch?.chatId) {
    metaRow.appendChild(
      el(
        doc,
        'span',
        'cv-chip',
        `会话 ${truncateText(branch.dispatch.chatTitle || branch.dispatch.chatId || '', 12)}`
      )
    )
  }
  metaRow.appendChild(el(doc, 'span', 'cv-chip', formatRelativeTime(branch.updatedAt)))
  card.appendChild(metaRow)

  // Question
  card.appendChild(el(doc, 'div', 'cv-fork-question', branch.question))

  // Collapsible Context Brief preview
  const briefOpen = state.briefOpenBranchIds.includes(branch.id)
  const briefBar = el(doc, 'div', 'cv-btn-row')
  briefBar.appendChild(
    makeButton(
      doc,
      briefOpen ? '▾ 收起前情提要' : '▸ 查看前情提要',
      'cv-btn cv-btn-ghost cv-btn-xs',
      () => actions.onToggleBriefPreview(branch.id),
      { testId: `btn-toggle-brief-${branch.id}` }
    )
  )
  if (branch.replies.length > 0) {
    const repliesOpen = state.repliesOpenBranchIds.includes(branch.id)
    briefBar.appendChild(
      makeButton(
        doc,
        repliesOpen
          ? `▾ 收起回复 (${branch.replies.length})`
          : `▸ 讨论记录 (${branch.replies.length})`,
        'cv-btn cv-btn-ghost cv-btn-xs',
        () => actions.onToggleRepliesList(branch.id),
        { testId: `btn-toggle-replies-${branch.id}` }
      )
    )
  }
  card.appendChild(briefBar)

  if (briefOpen) {
    card.appendChild(el(doc, 'pre', 'cv-code-box', branch.contextBrief || '（尚未生成前情提要）'))
  }

  // Latest reply preview (or full replies list when expanded)
  if (branch.replies.length > 0) {
    const repliesOpen = state.repliesOpenBranchIds.includes(branch.id)
    const shownReplies = repliesOpen ? branch.replies : [branch.replies[branch.replies.length - 1]]
    for (const reply of shownReplies) {
      const replyBox = el(doc, 'div', 'cv-reply-box')
      const replyMeta = el(doc, 'div', 'cv-reply-meta')
      replyMeta.appendChild(
        el(
          doc,
          'span',
          undefined,
          `${reply.author} · ${reply.source === 'bot-cli' ? 'Bot 同步' : '手动记录'}`
        )
      )
      replyMeta.appendChild(el(doc, 'span', undefined, formatRelativeTime(reply.capturedAt)))
      replyBox.appendChild(replyMeta)
      replyBox.appendChild(
        el(
          doc,
          'div',
          'cv-reply-content',
          repliesOpen ? reply.content : truncateText(reply.content, 160)
        )
      )
      card.appendChild(replyBox)
    }
  }

  // Decision Lock Stamp (when locked or merged)
  if (branch.decision) {
    const sealBox = el(doc, 'div', `cv-seal-box${branch.status === 'merged' ? ' is-merged' : ''}`)
    sealBox.setAttribute('data-testid', `decision-seal-${branch.id}`)

    const sealHead = el(doc, 'div', 'cv-seal-head')
    sealHead.appendChild(
      el(
        doc,
        'span',
        undefined,
        branch.status === 'merged' ? '⤢ 已合入主线结论' : '🔒 已拍板锁死结论'
      )
    )
    sealHead.appendChild(el(doc, 'span', 'cv-chip cv-chip-mono', `#${branch.decision.sealHash}`))
    sealBox.appendChild(sealHead)

    sealBox.appendChild(el(doc, 'div', 'cv-reply-content', branch.decision.conclusion))

    if (branch.decision.constraints.length > 0) {
      sealBox.appendChild(el(doc, 'div', 'cv-label', '关键约束'))
      const ul = el(doc, 'ul', 'cv-seal-list')
      for (const c of branch.decision.constraints) {
        ul.appendChild(el(doc, 'li', undefined, c))
      }
      sealBox.appendChild(ul)
    }

    if (branch.decision.rejectedOptions.length > 0) {
      sealBox.appendChild(el(doc, 'div', 'cv-label', '已排除方案'))
      const ul = el(doc, 'ul', 'cv-seal-list')
      for (const r of branch.decision.rejectedOptions) {
        ul.appendChild(el(doc, 'li', undefined, r))
      }
      sealBox.appendChild(ul)
    }

    sealBox.appendChild(
      el(
        doc,
        'div',
        'cv-brand-sub',
        `拍板人：${branch.decision.lockedBy} · ${formatShortDate(branch.decision.lockedAt)}`
      )
    )
    card.appendChild(sealBox)
  }

  // Merged target main node chip
  if (branch.status === 'merged' && branch.mergedMainNodeId) {
    const mergedNode = mainById.get(branch.mergedMainNodeId)
    if (mergedNode) {
      card.appendChild(el(doc, 'div', 'cv-chip', `⤢ 合入节点：${mergedNode.title}`))
    }
  }

  // Contextual Lifecycle Actions
  const busy = Boolean(state.busyAction)
  const isLive = isLiveMissionSandbox(sandbox)
  const lockMergeDisabled = busy || !gateSummary.canLockOrMerge
  const lockMergeTitle = gateSummary.lockOrMergeDisabledReason ?? undefined
  const actionRow = el(doc, 'div', 'cv-btn-row')

  if (isLive) {
    actionRow.appendChild(
      makeButton(
        doc,
        '查看执行实录',
        'cv-btn cv-btn-primary cv-btn-xs',
        () => actions.onOpenBranchDetail(branch.id),
        { testId: `btn-live-detail-${branch.id}` }
      )
    )
    actionRow.appendChild(
      makeButton(
        doc,
        '另存为可编辑沙盘',
        'cv-btn cv-btn-ghost cv-btn-xs',
        () => actions.onPromoteLiveMission(sandbox.id),
        { disabled: busy }
      )
    )
  } else if (branch.status === 'draft') {
    actionRow.appendChild(
      makeButton(
        doc,
        state.busyAction === `dispatch:${branch.id}` ? '派发中…' : '🚀 一键派发',
        'cv-btn cv-btn-primary cv-btn-xs',
        () => actions.onDispatchBranch(branch.id),
        { disabled: busy, testId: `btn-dispatch-${branch.id}` }
      )
    )
    actionRow.appendChild(
      makeButton(doc, '🔒 拍板锁死', 'cv-btn cv-btn-xs', () => actions.onOpenLockForm(branch.id), {
        disabled: lockMergeDisabled,
        title: lockMergeTitle,
        testId: `btn-lock-${branch.id}`
      })
    )
  } else if (branch.status === 'discussing') {
    actionRow.appendChild(
      makeButton(
        doc,
        state.busyAction === `sync:${branch.id}` ? '同步中…' : '↻ 同步回复',
        'cv-btn cv-btn-primary cv-btn-xs',
        () => actions.onSyncBranchReply(branch.id),
        { disabled: busy, testId: `btn-sync-${branch.id}` }
      )
    )
    actionRow.appendChild(
      makeButton(doc, '🔒 拍板锁死', 'cv-btn cv-btn-xs', () => actions.onOpenLockForm(branch.id), {
        disabled: lockMergeDisabled,
        title: lockMergeTitle,
        testId: `btn-lock-${branch.id}`
      })
    )
    actionRow.appendChild(
      makeButton(
        doc,
        '+ 手动回复',
        'cv-btn cv-btn-ghost cv-btn-xs',
        () => actions.onOpenManualReplyForm(branch.id),
        { disabled: busy, testId: `btn-manual-reply-${branch.id}` }
      )
    )
    actionRow.appendChild(
      makeButton(
        doc,
        '重发',
        'cv-btn cv-btn-ghost cv-btn-xs',
        () => actions.onDispatchBranch(branch.id),
        { disabled: busy, testId: `btn-redispatch-${branch.id}` }
      )
    )
  } else if (branch.status === 'locked') {
    actionRow.appendChild(
      makeButton(
        doc,
        '⤢ 一键合回主线',
        'cv-btn cv-btn-primary cv-btn-xs',
        () => actions.onOpenMergeForm(branch.id),
        { disabled: lockMergeDisabled, title: lockMergeTitle, testId: `btn-merge-${branch.id}` }
      )
    )
    actionRow.appendChild(
      makeButton(doc, '解锁重聊', 'cv-btn cv-btn-xs', () => actions.onReopenBranch(branch.id), {
        disabled: busy,
        testId: `btn-reopen-${branch.id}`
      })
    )
  }

  if (actionRow.childNodes.length > 0) {
    card.appendChild(actionRow)
  }

  // Inline Manual Reply Form
  if (state.manualReplyDraft?.branchId === branch.id) {
    card.appendChild(renderManualReplyForm(doc, state, actions))
  }

  // Inline Decision Lock Form
  if (state.lockDraft?.branchId === branch.id) {
    card.appendChild(renderLockForm(doc, state, actions))
  }

  // Inline Merge Sheet
  if (state.mergeDraft?.branchId === branch.id) {
    card.appendChild(renderMergeForm(doc, state, sandbox, actions))
  }

  return card
}

function renderBranchDetailPanel(
  doc: Document,
  state: PanelState,
  sandbox: CogniVeinSandbox,
  branch: BranchNode,
  actions: ViewActions
): HTMLElement {
  const wrap = el(doc, 'div', 'cv-detail-wrap')
  wrap.setAttribute('data-testid', 'branch-detail-panel')
  wrap.setAttribute('data-branch-id', branch.id)

  const workLog = branch.workLog ?? []
  const artifacts = branch.artifacts ?? []
  const doneWorkCount = workLog.filter((w) => w.status === 'done').length
  const isLive = isLiveMissionSandbox(sandbox)
  const canEdit =
    !isLive &&
    sandbox.status === 'active' &&
    (branch.status === 'draft' || branch.status === 'discussing')
  const busy = Boolean(state.busyAction)
  const gateSummary = deriveBranchGateSummary(branch)
  const lockMergeDisabled = busy || !gateSummary.canLockOrMerge
  const lockMergeTitle = gateSummary.lockOrMergeDisabledReason ?? undefined

  // 1. Hero Header Card with Back Button & Quick Actions
  const hero = el(doc, 'section', 'cv-card cv-detail-hero')
  hero.setAttribute('data-lane', branch.laneColor)

  const topBar = el(doc, 'div', 'cv-section-header')
  topBar.appendChild(
    makeButton(
      doc,
      '← 返回分叉列表',
      'cv-btn cv-btn-ghost cv-btn-xs',
      () => actions.onCloseBranchDetail(),
      {
        testId: 'btn-detail-back'
      }
    )
  )
  const statusMeta = BRANCH_STATUS_META[branch.status]
  topBar.appendChild(
    el(
      doc,
      'span',
      `cv-status-pill cv-status-${branch.status}`,
      `${statusMeta.symbol} ${statusMeta.label}`
    )
  )
  hero.appendChild(topBar)

  hero.appendChild(el(doc, 'div', 'cv-vein-title', branch.title))
  const metaRow = el(doc, 'div', 'cv-chip-row')
  metaRow.appendChild(el(doc, 'span', 'cv-chip', `@${branch.assigneeBot}`))
  if (branch.dispatch?.chatTitle || branch.dispatch?.chatId) {
    metaRow.appendChild(
      el(
        doc,
        'span',
        'cv-chip',
        `会话 ${truncateText(branch.dispatch.chatTitle || branch.dispatch.chatId || '', 16)}`
      )
    )
  }
  metaRow.appendChild(el(doc, 'span', 'cv-chip', formatRelativeTime(branch.updatedAt)))
  hero.appendChild(metaRow)
  hero.appendChild(el(doc, 'div', 'cv-fork-question', branch.question))

  // Concrete 3-column summary KPI
  const kpi = el(doc, 'div', 'cv-kpi-strip')
  for (const [val, label] of [
    [`${doneWorkCount}/${workLog.length}`, '工作项完成'],
    [`${artifacts.length}`, '关联产出'],
    [`${branch.replies.length}`, '完整深聊轮数']
  ]) {
    const box = el(doc, 'div', 'cv-kpi-box')
    box.appendChild(el(doc, 'span', 'cv-kpi-val', val))
    box.appendChild(el(doc, 'span', 'cv-kpi-label', label))
    kpi.appendChild(box)
  }
  hero.appendChild(kpi)

  // Quick lifecycle buttons
  const quickRow = el(doc, 'div', 'cv-btn-row')
  if (isLive) {
    quickRow.appendChild(el(doc, 'span', 'cv-chip', '实时同步镜像（只读）'))
    quickRow.appendChild(
      makeButton(
        doc,
        '另存为可编辑沙盘',
        'cv-btn cv-btn-primary cv-btn-xs',
        () => actions.onPromoteLiveMission(sandbox.id),
        { disabled: busy, testId: 'btn-detail-promote-live' }
      )
    )
  } else if (branch.status === 'draft') {
    quickRow.appendChild(
      makeButton(
        doc,
        '🚀 派发 Bot',
        'cv-btn cv-btn-primary cv-btn-xs',
        () => actions.onDispatchBranch(branch.id),
        {
          disabled: busy,
          testId: `btn-detail-dispatch-${branch.id}`
        }
      )
    )
  } else if (branch.status === 'discussing') {
    quickRow.appendChild(
      makeButton(
        doc,
        '↻ 同步回复',
        'cv-btn cv-btn-primary cv-btn-xs',
        () => actions.onSyncBranchReply(branch.id),
        {
          disabled: busy,
          testId: `btn-detail-sync-${branch.id}`
        }
      )
    )
  }
  if (!isLive && (branch.status === 'draft' || branch.status === 'discussing')) {
    quickRow.appendChild(
      makeButton(doc, '🔒 拍板锁死', 'cv-btn cv-btn-xs', () => actions.onOpenLockForm(branch.id), {
        disabled: lockMergeDisabled,
        title: lockMergeTitle,
        testId: `btn-detail-lock-${branch.id}`
      })
    )
  }
  if (!isLive && branch.status === 'locked') {
    quickRow.appendChild(
      makeButton(
        doc,
        '⤢ 合回主线',
        'cv-btn cv-btn-primary cv-btn-xs',
        () => actions.onOpenMergeForm(branch.id),
        {
          disabled: lockMergeDisabled,
          title: lockMergeTitle,
          testId: `btn-detail-merge-${branch.id}`
        }
      )
    )
    quickRow.appendChild(
      makeButton(doc, '解锁重聊', 'cv-btn cv-btn-xs', () => actions.onReopenBranch(branch.id), {
        disabled: busy
      })
    )
  }
  quickRow.appendChild(
    makeButton(
      doc,
      '在宽屏沙盘查看',
      'cv-btn cv-btn-ghost cv-btn-xs',
      () => actions.onOpenInEditor(sandbox.id),
      {
        disabled: busy
      }
    )
  )
  hero.appendChild(quickRow)

  if (state.lockDraft?.branchId === branch.id) {
    hero.appendChild(renderLockForm(doc, state, actions))
  }
  if (state.mergeDraft?.branchId === branch.id) {
    hero.appendChild(renderMergeForm(doc, state, sandbox, actions))
  }
  wrap.appendChild(hero)

  // 2. Decision Seal Card (if locked / merged)
  if (branch.decision) {
    const sealCard = el(doc, 'section', 'cv-card cv-card-compact')
    const sealBox = el(doc, 'div', `cv-seal-box${branch.status === 'merged' ? ' is-merged' : ''}`)
    const sealHead = el(doc, 'div', 'cv-seal-head')
    sealHead.appendChild(
      el(
        doc,
        'span',
        undefined,
        branch.status === 'merged' ? '⤢ 已合入主线结论' : '🔒 已拍板锁死结论'
      )
    )
    sealHead.appendChild(el(doc, 'span', 'cv-chip cv-chip-mono', `#${branch.decision.sealHash}`))
    sealBox.appendChild(sealHead)
    sealBox.appendChild(el(doc, 'div', 'cv-reply-content', branch.decision.conclusion))
    if (branch.decision.constraints.length > 0) {
      const ul = el(doc, 'ul', 'cv-seal-list')
      for (const c of branch.decision.constraints) ul.appendChild(el(doc, 'li', undefined, c))
      sealBox.appendChild(ul)
    }
    sealCard.appendChild(sealBox)
    wrap.appendChild(sealCard)
  }

  // 2.5. v0.3.0 Dedicated 质检门禁 & 盲审 Section
  wrap.appendChild(renderBranchGateAuditSection(doc, state, sandbox, branch, actions))

  // 3. Block A: 具体干了什么 (Work Log Checklist)
  const workCard = el(doc, 'section', 'cv-card')
  workCard.setAttribute('data-testid', 'detail-work-log')
  const workHead = el(doc, 'div', 'cv-section-header')
  workHead.appendChild(
    el(doc, 'span', 'cv-section-title', `具体干了什么 (${doneWorkCount}/${workLog.length})`)
  )
  if (canEdit) {
    const open = state.workItemDraft?.branchId === branch.id
    workHead.appendChild(
      makeButton(
        doc,
        open ? '取消' : '+ 记录进展',
        'cv-btn cv-btn-xs',
        () => (open ? actions.onCloseWorkItemForm() : actions.onOpenWorkItemForm(branch.id)),
        { disabled: busy, testId: 'btn-detail-add-work' }
      )
    )
  }
  workCard.appendChild(workHead)

  if (workLog.length === 0) {
    workCard.appendChild(el(doc, 'div', 'cv-brand-sub', '暂无工作清单记录。'))
  } else {
    const list = el(doc, 'div', 'cv-work-list')
    for (const item of workLog) {
      const row = el(doc, 'div', 'cv-work-item')
      row.setAttribute('data-work-id', item.id)

      const head = el(doc, 'div', 'cv-work-head')
      const stMeta = WORK_STATUS_META[item.status]
      const stBtn = makeButton(
        doc,
        `${stMeta.symbol} ${stMeta.label}`,
        `cv-work-status-btn cv-work-status-${item.status}`,
        () => actions.onToggleWorkItem(branch.id, item.id, nextWorkStatus(item.status)),
        { disabled: !canEdit || busy, testId: `btn-toggle-work-${item.id}` }
      )
      head.appendChild(stBtn)
      head.appendChild(
        el(
          doc,
          'span',
          'cv-chip',
          `${WORK_KIND_META[item.kind].symbol} ${WORK_KIND_META[item.kind].label} · ${item.actor}`
        )
      )
      row.appendChild(head)
      row.appendChild(el(doc, 'div', 'cv-work-title', item.title))
      if (item.detail) row.appendChild(el(doc, 'div', 'cv-work-detail', item.detail))
      if (item.evidence)
        row.appendChild(el(doc, 'span', 'cv-evidence-chip', `证据 · ${item.evidence}`))
      list.appendChild(row)
    }
    workCard.appendChild(list)
  }

  if (canEdit && state.workItemDraft?.branchId === branch.id) {
    const draft = state.workItemDraft
    const form = el(doc, 'div', 'cv-form')
    form.setAttribute('data-testid', 'form-add-work-item')
    const grid = el(doc, 'div', 'cv-form-grid-2')

    const kindSel = el(doc, 'select', 'cv-select')
    for (const k of ['research', 'code', 'test', 'decision', 'note'] as BranchWorkKind[]) {
      const opt = el(
        doc,
        'option',
        undefined,
        `${WORK_KIND_META[k].symbol} ${WORK_KIND_META[k].label}`
      )
      opt.value = k
      if (draft.kind === k) opt.selected = true
      kindSel.appendChild(opt)
    }
    kindSel.addEventListener('change', () =>
      actions.onUpdateWorkItemDraft({ kind: kindSel.value as BranchWorkKind }, false)
    )

    const stSel = el(doc, 'select', 'cv-select')
    for (const st of ['done', 'in_progress', 'blocked'] as BranchWorkStatus[]) {
      const opt = el(
        doc,
        'option',
        undefined,
        `${WORK_STATUS_META[st].symbol} ${WORK_STATUS_META[st].label}`
      )
      opt.value = st
      if (draft.status === st) opt.selected = true
      stSel.appendChild(opt)
    }
    stSel.addEventListener('change', () =>
      actions.onUpdateWorkItemDraft({ status: stSel.value as BranchWorkStatus }, false)
    )
    grid.appendChild(makeField(doc, '类型', kindSel))
    grid.appendChild(makeField(doc, '状态', stSel))
    form.appendChild(grid)

    const titleIn = el(doc, 'input', 'cv-input')
    titleIn.placeholder = '具体做了什么（必填）'
    titleIn.value = draft.title
    titleIn.setAttribute('data-focus-id', 'work-item-title')
    titleIn.addEventListener('input', () =>
      actions.onUpdateWorkItemDraft({ title: titleIn.value }, false)
    )
    form.appendChild(makeField(doc, '进展标题', titleIn))

    const detailIn = el(doc, 'textarea', 'cv-textarea')
    detailIn.placeholder = '关键发现或做法（可选）'
    detailIn.value = draft.detail
    detailIn.setAttribute('data-focus-id', 'work-item-detail')
    detailIn.addEventListener('input', () =>
      actions.onUpdateWorkItemDraft({ detail: detailIn.value }, false)
    )
    form.appendChild(makeField(doc, '细节说明', detailIn))

    const evIn = el(doc, 'input', 'cv-input')
    evIn.placeholder = '证据：文件路径 / 测试结果 / commit（可选）'
    evIn.value = draft.evidence
    evIn.setAttribute('data-focus-id', 'work-item-evidence')
    evIn.addEventListener('input', () =>
      actions.onUpdateWorkItemDraft({ evidence: evIn.value }, false)
    )
    form.appendChild(makeField(doc, '具体证据', evIn))

    const row = el(doc, 'div', 'cv-btn-row')
    row.appendChild(
      makeButton(
        doc,
        '保存进展',
        'cv-btn cv-btn-primary cv-btn-xs',
        () => actions.onSubmitWorkItem(),
        {
          disabled: busy,
          testId: 'btn-submit-work-item'
        }
      )
    )
    row.appendChild(
      makeButton(doc, '取消', 'cv-btn cv-btn-ghost cv-btn-xs', () => actions.onCloseWorkItemForm())
    )
    form.appendChild(row)
    workCard.appendChild(form)
  }
  wrap.appendChild(workCard)

  // 4. Block B: 关联产出 (Artifacts)
  const artCard = el(doc, 'section', 'cv-card')
  artCard.setAttribute('data-testid', 'detail-artifacts')
  const artHead = el(doc, 'div', 'cv-section-header')
  artHead.appendChild(el(doc, 'span', 'cv-section-title', `关联产出 (${artifacts.length})`))
  if (canEdit) {
    const open = state.artifactDraft?.branchId === branch.id
    artHead.appendChild(
      makeButton(
        doc,
        open ? '取消' : '+ 添加产出',
        'cv-btn cv-btn-xs',
        () => (open ? actions.onCloseArtifactForm() : actions.onOpenArtifactForm(branch.id)),
        { disabled: busy, testId: 'btn-detail-add-artifact' }
      )
    )
  }
  artCard.appendChild(artHead)

  if (artifacts.length === 0) {
    artCard.appendChild(el(doc, 'div', 'cv-brand-sub', '暂无关联产出物。'))
  } else {
    const artList = el(doc, 'div', 'cv-artifact-list')
    for (const art of artifacts) {
      const row = el(doc, 'div', 'cv-artifact-item')
      const top = el(doc, 'div', 'cv-section-header')
      top.appendChild(
        el(doc, 'span', 'cv-work-title', `${ARTIFACT_KIND_META[art.kind].symbol} ${art.label}`)
      )
      top.appendChild(el(doc, 'span', 'cv-chip', ARTIFACT_KIND_META[art.kind].label))
      row.appendChild(top)
      row.appendChild(el(doc, 'div', 'cv-artifact-ref', art.ref))
      if (art.note) row.appendChild(el(doc, 'div', 'cv-brand-sub', art.note))
      artList.appendChild(row)
    }
    artCard.appendChild(artList)
  }

  if (canEdit && state.artifactDraft?.branchId === branch.id) {
    const draft = state.artifactDraft
    const form = el(doc, 'div', 'cv-form')
    form.setAttribute('data-testid', 'form-add-artifact')
    const kindSel = el(doc, 'select', 'cv-select')
    for (const k of ['file', 'test', 'pr', 'commit', 'doc', 'link'] as BranchArtifactKind[]) {
      const opt = el(
        doc,
        'option',
        undefined,
        `${ARTIFACT_KIND_META[k].symbol} ${ARTIFACT_KIND_META[k].label}`
      )
      opt.value = k
      if (draft.kind === k) opt.selected = true
      kindSel.appendChild(opt)
    }
    kindSel.addEventListener('change', () =>
      actions.onUpdateArtifactDraft({ kind: kindSel.value as BranchArtifactKind }, false)
    )
    form.appendChild(makeField(doc, '类型', kindSel))

    const labelIn = el(doc, 'input', 'cv-input')
    labelIn.placeholder = '产出名称（必填）'
    labelIn.value = draft.label
    labelIn.setAttribute('data-focus-id', 'artifact-label')
    labelIn.addEventListener('input', () =>
      actions.onUpdateArtifactDraft({ label: labelIn.value }, false)
    )
    form.appendChild(makeField(doc, '名称', labelIn))

    const refIn = el(doc, 'input', 'cv-input')
    refIn.placeholder = '路径或引用（如 editor/layout.ts）'
    refIn.value = draft.ref
    refIn.setAttribute('data-focus-id', 'artifact-ref')
    refIn.addEventListener('input', () =>
      actions.onUpdateArtifactDraft({ ref: refIn.value }, false)
    )
    form.appendChild(makeField(doc, '路径 / 引用', refIn))

    const noteIn = el(doc, 'input', 'cv-input')
    noteIn.placeholder = '说明（可选）'
    noteIn.value = draft.note
    noteIn.setAttribute('data-focus-id', 'artifact-note')
    noteIn.addEventListener('input', () =>
      actions.onUpdateArtifactDraft({ note: noteIn.value }, false)
    )
    form.appendChild(makeField(doc, '补充说明', noteIn))

    const row = el(doc, 'div', 'cv-btn-row')
    row.appendChild(
      makeButton(
        doc,
        '添加产出',
        'cv-btn cv-btn-primary cv-btn-xs',
        () => actions.onSubmitArtifact(),
        {
          disabled: busy,
          testId: 'btn-submit-artifact'
        }
      )
    )
    row.appendChild(
      makeButton(doc, '取消', 'cv-btn cv-btn-ghost cv-btn-xs', () => actions.onCloseArtifactForm())
    )
    form.appendChild(row)
    artCard.appendChild(form)
  }
  wrap.appendChild(artCard)

  // 5. Block C: 完整分支对话 (All turns in full, ZERO truncation!) + Inline Follow-Up Composer
  const threadCard = el(doc, 'section', 'cv-card')
  threadCard.setAttribute('data-testid', 'detail-full-thread')
  const threadHead = el(doc, 'div', 'cv-section-header')
  threadHead.appendChild(
    el(doc, 'span', 'cv-section-title', `完整分支对话 (${branch.replies.length} 轮)`)
  )
  threadHead.appendChild(el(doc, 'span', 'cv-brand-sub', '不污染主线'))
  threadCard.appendChild(threadHead)

  if (branch.replies.length === 0) {
    threadCard.appendChild(el(doc, 'div', 'cv-brand-sub', '暂无对话记录，可在下方直接追问此分支。'))
  } else {
    const threadList = el(doc, 'div', 'cv-thread-list')
    for (const reply of branch.replies) {
      const role = inferReplyRole(reply, branch.assigneeBot)
      const bubble = el(doc, 'div', `cv-chat-bubble role-${role}`)
      const meta = el(doc, 'div', 'cv-reply-meta')
      meta.appendChild(
        el(
          doc,
          'span',
          undefined,
          `${role === 'bot' ? `@${reply.author}` : reply.author} · ${role === 'owner' ? '我方' : role === 'bot' ? 'Bot' : '系统'}`
        )
      )
      meta.appendChild(el(doc, 'span', undefined, formatRelativeTime(reply.capturedAt)))
      bubble.appendChild(meta)

      const contentEl = el(doc, 'div', 'cv-reply-content')
      appendSafeFormattedText(doc, contentEl, reply.content)
      bubble.appendChild(contentEl)
      threadList.appendChild(bubble)
    }
    threadCard.appendChild(threadList)
  }

  if (canEdit) {
    const fDraft =
      state.followupDraft?.branchId === branch.id
        ? state.followupDraft
        : { branchId: branch.id, content: '', sendToBot: Boolean(branch.dispatch) }
    const composer = el(doc, 'div', 'cv-form')
    composer.setAttribute('data-testid', 'form-branch-followup')
    const fArea = el(doc, 'textarea', 'cv-textarea')
    fArea.placeholder = `分支内追问 @${branch.assigneeBot}（仅沉淀在本分支，不回主线）…`
    fArea.value = fDraft.content
    fArea.setAttribute('data-focus-id', `followup-${branch.id}`)
    fArea.setAttribute('data-testid', 'textarea-branch-followup')
    fArea.addEventListener('input', () =>
      actions.onUpdateFollowupDraft(branch.id, { content: fArea.value }, false)
    )
    composer.appendChild(fArea)

    const bottomRow = el(doc, 'div', 'cv-section-header')
    const chkWrap = el(doc, 'label', 'cv-checkbox-row')
    const chk = el(doc, 'input')
    chk.type = 'checkbox'
    chk.checked = fDraft.sendToBot
    chk.disabled = !branch.dispatch
    chk.addEventListener('change', () =>
      actions.onUpdateFollowupDraft(branch.id, { sendToBot: chk.checked }, false)
    )
    chkWrap.appendChild(chk)
    chkWrap.appendChild(
      el(doc, 'span', undefined, branch.dispatch ? `发给 @${branch.assigneeBot}` : '仅本地记录')
    )
    bottomRow.appendChild(chkWrap)

    bottomRow.appendChild(
      makeButton(
        doc,
        state.busyAction === `followup:${branch.id}` ? '发送中…' : '分支内追问 →',
        'cv-btn cv-btn-primary cv-btn-xs',
        () => actions.onSubmitFollowup(branch.id),
        { disabled: busy, testId: 'btn-submit-followup' }
      )
    )
    composer.appendChild(bottomRow)
    threadCard.appendChild(composer)
  }
  wrap.appendChild(threadCard)

  // 6. Collapsible Context Brief
  const briefCard = el(doc, 'section', 'cv-card cv-card-compact')
  const briefHead = el(doc, 'div', 'cv-section-header')
  briefHead.appendChild(el(doc, 'span', 'cv-section-title', '前情提要 (Context Brief)'))
  briefHead.appendChild(
    makeButton(
      doc,
      state.detailBriefOpen ? '▾ 收起' : '▸ 展开',
      'cv-btn cv-btn-ghost cv-btn-xs',
      () => actions.onToggleDetailBrief(),
      { testId: 'btn-detail-toggle-brief' }
    )
  )
  briefCard.appendChild(briefHead)
  if (state.detailBriefOpen) {
    briefCard.appendChild(
      el(doc, 'pre', 'cv-code-box', branch.contextBrief || '（尚未生成前情提要）')
    )
  }
  wrap.appendChild(briefCard)

  return wrap
}

/* -------------------------------------------------------------------------- */
/*  v0.3.0 Gate / Strike / Cold-Start Blind Audit View Builders               */
/* -------------------------------------------------------------------------- */

function renderBranchGateBar(
  doc: Document,
  state: PanelState,
  sandbox: CogniVeinSandbox,
  branch: BranchNode,
  actions: ViewActions,
  scope: 'fork' | 'inspector'
): HTMLElement {
  const wrap = el(doc, 'div')
  wrap.style.display = 'flex'
  wrap.style.flexDirection = 'column'
  wrap.style.gap = '5px'
  wrap.style.minWidth = '0'

  const activeSbId = state.store.activeSandboxId ?? state.store.sandboxes[0]?.id ?? ''
  const auditVerified = activeSbId
    ? state.verifiedAuditBranches?.[`${activeSbId}/${branch.id}`]
    : undefined
  const summary = deriveBranchGateSummary(branch, { isAuditVerified: auditVerified })
  const badge = formatGateStrikeBadge(branch)
  const track = formatReviewTrackBadge(branch)
  const busy = Boolean(state.busyAction)
  const isLive = isLiveMissionSandbox(sandbox)
  const isReadOnly = sandbox.status === 'archived' || isLive

  const bar = el(doc, 'div', 'cv-gate-bar')
  bar.setAttribute('data-testid', `${scope}-gate-bar-${branch.id}`)

  const badges = el(doc, 'div', 'cv-gate-badges')
  const gatePill = el(doc, 'span', `cv-gate-badge cv-gate-badge-${badge.tone}`, badge.shortText)
  gatePill.setAttribute('data-testid', `${scope}-gate-badge-${branch.id}`)
  badges.appendChild(gatePill)

  if (track) {
    const trackPill = el(doc, 'span', `cv-track-badge cv-track-${track.track}`, track.label)
    trackPill.setAttribute('data-testid', `${scope}-track-badge-${branch.id}`)
    badges.appendChild(trackPill)
  }

  if (branch.auditBrief) {
    const vMeta = VERIFIER_STATUS_META[branch.auditBrief.verifierStatus]
    const chipText = summary.isUnverifiedLegacyAudit
      ? '◔ 历史记录 · 未核验'
      : `${vMeta.symbol} ${vMeta.label}`
    badges.appendChild(el(doc, 'span', 'cv-chip', chipText))
  }
  bar.appendChild(badges)

  const btns = el(doc, 'div', 'cv-btn-row')
  btns.appendChild(
    makeButton(
      doc,
      state.busyAction === `runGate:${branch.id}` ? '质检中…' : '🛡 跑门禁',
      'cv-btn cv-btn-xs',
      () => actions.onRunBranchGate(branch.id),
      {
        disabled: busy || isReadOnly,
        title: isLive
          ? '实时任务镜像为只读，请先另存为可编辑沙盘后再运行门禁'
          : '运行 0-Token 质检门禁（Oxlint + typecheck + 防作弊 + 路径/架构检查）',
        testId:
          scope === 'inspector'
            ? `btn-inspector-run-gate-${branch.id}`
            : `btn-run-gate-${branch.id}`
      }
    )
  )

  if (summary.isHalted) {
    btns.appendChild(
      makeButton(
        doc,
        state.busyAction === `resetStrike:${branch.id}` ? '解除中…' : '🔓 解除熔断',
        'cv-btn cv-btn-danger cv-btn-xs',
        () => actions.onResetBranchStrike(branch.id),
        {
          disabled: busy || isReadOnly,
          title: isLive
            ? '实时任务镜像为只读，请先另存为可编辑沙盘后再解除熔断'
            : '人工复位 Strike 3 熔断并恢复质检与合入流程',
          testId:
            scope === 'inspector'
              ? `btn-inspector-reset-strike-${branch.id}`
              : `btn-reset-strike-${branch.id}`
        }
      )
    )
  }
  bar.appendChild(btns)
  wrap.appendChild(bar)

  if (summary.isHalted) {
    const banner = el(doc, 'div', 'cv-halt-banner')
    banner.setAttribute('data-testid', `${scope}-halt-banner-${branch.id}`)
    banner.appendChild(
      el(doc, 'span', 'cv-halt-title', '⛔ Strike 3/3 熔断已触发 · 拍板锁死与合回主线已禁用')
    )
    banner.appendChild(
      el(doc, 'span', undefined, summary.haltedReason || summary.lockOrMergeDisabledReason || '')
    )
    wrap.appendChild(banner)
  }

  return wrap
}

function renderBranchGateAuditSection(
  doc: Document,
  state: PanelState,
  sandbox: CogniVeinSandbox,
  branch: BranchNode,
  actions: ViewActions
): HTMLElement {
  const card = el(doc, 'section', 'cv-card')
  card.setAttribute('data-testid', 'detail-gate-audit')

  const summary = deriveBranchGateSummary(branch)
  const badge = formatGateStrikeBadge(branch)
  const track = formatReviewTrackBadge(branch)
  const report = branch.gateReport
  const audit = branch.auditBrief
  const busy = Boolean(state.busyAction)
  const isReadOnly = sandbox.status === 'archived' || isLiveMissionSandbox(sandbox)

  // Section Header
  const head = el(doc, 'div', 'cv-section-header')
  head.appendChild(el(doc, 'span', 'cv-section-title', '质检门禁 & 盲审'))
  head.appendChild(
    makeButton(
      doc,
      state.busyAction === `runGate:${branch.id}` ? '质检中…' : '🛡 跑门禁',
      'cv-btn cv-btn-primary cv-btn-xs',
      () => actions.onRunBranchGate(branch.id),
      {
        disabled: busy || isReadOnly,
        testId: 'btn-detail-run-gate'
      }
    )
  )
  card.appendChild(head)

  // Status + Track + Risk badges
  const badgeRow = el(doc, 'div', 'cv-gate-badges')
  badgeRow.appendChild(
    el(doc, 'span', `cv-gate-badge cv-gate-badge-${badge.tone}`, badge.shortText)
  )
  if (track) {
    badgeRow.appendChild(el(doc, 'span', `cv-track-badge cv-track-${track.track}`, track.label))
  }
  if (summary.riskLevel) {
    badgeRow.appendChild(el(doc, 'span', 'cv-chip', RISK_LEVEL_META[summary.riskLevel].label))
  }
  badgeRow.appendChild(
    el(
      doc,
      'span',
      'cv-chip',
      `${STRIKE_PHASE_META[summary.strikePhase].symbol} ${STRIKE_PHASE_META[summary.strikePhase].label}`
    )
  )
  card.appendChild(badgeRow)

  // Strike 1 / 2 / 3 Visual Ladder
  const ladder = el(doc, 'div', 'cv-strike-ladder')
  ladder.setAttribute('data-testid', 'detail-strike-ladder')
  const ladderDefs: { num: 1 | 2 | 3; label: string; desc: string }[] = [
    { num: 1, label: 'Strike 1', desc: '局部自愈' },
    { num: 2, label: 'Strike 2', desc: '冷启动升级' },
    { num: 3, label: 'Strike 3', desc: '熔断挂起' }
  ]
  for (const step of ladderDefs) {
    const reached = summary.strikeCount >= step.num
    const isStepHalted = step.num === 3 && summary.isHalted
    const cls = `cv-strike-step${isStepHalted ? ' is-halted' : reached ? ' is-reached' : ''}`
    const box = el(doc, 'div', cls)
    box.setAttribute('data-strike-step', String(step.num))
    box.setAttribute('data-reached', String(reached))
    box.appendChild(el(doc, 'span', 'cv-strike-step-num', `${reached ? '● ' : '○ '}${step.label}`))
    box.appendChild(el(doc, 'span', 'cv-strike-step-desc', step.desc))
    ladder.appendChild(box)
  }
  card.appendChild(ladder)

  // Circuit-breaker warning banner when halted
  if (summary.isHalted) {
    const haltBanner = el(doc, 'div', 'cv-halt-banner')
    haltBanner.setAttribute('data-testid', 'detail-halt-banner')
    haltBanner.appendChild(
      el(doc, 'span', 'cv-halt-title', '⛔ Strike 3/3 熔断挂起 · 自动修复、拍板与合入已拦截')
    )
    haltBanner.appendChild(el(doc, 'span', undefined, summary.haltedReason || ''))
    card.appendChild(haltBanner)
  }

  // Repair & Circuit-Breaker Action Row
  const strikeActions = el(doc, 'div', 'cv-btn-row')
  if (summary.strikeCount === 1 && !summary.isHalted) {
    strikeActions.appendChild(
      makeButton(
        doc,
        state.busyAction === `repair:${branch.id}` ? '派发中…' : '⚡ 局部自愈 (Strike 1)',
        'cv-btn cv-btn-xs',
        () => actions.onDispatchRepair(branch.id, 'strike1_local'),
        {
          disabled: busy || isReadOnly,
          title: '仅向作者 Bot 发送紧凑违规清单（禁止全量终端日志）',
          testId: 'btn-dispatch-repair-s1'
        }
      )
    )
  } else if (summary.strikeCount === 2 && !summary.isHalted) {
    const escalateCandidates = getEligibleBlindReviewBots(branch, state.bots)
    const escalateBot = escalateCandidates[0]?.name
    strikeActions.appendChild(
      makeButton(
        doc,
        state.busyAction === `repair:${branch.id}` ? '升级中…' : '🧊 冷启动升级 (Strike 2)',
        'cv-btn cv-btn-xs',
        () => actions.onDispatchRepair(branch.id, 'strike2_cold_escalate', escalateBot),
        {
          disabled: busy || isReadOnly,
          title: escalateBot
            ? `通过 --chat new 升级至独立 Bot @${escalateBot}（剥离 Strike 1 试错噪音）`
            : '通过 --chat new 开启干净冷启动升级会话',
          testId: 'btn-dispatch-repair-s2'
        }
      )
    )
  }
  if (summary.strikeCount > 0 || summary.isHalted) {
    strikeActions.appendChild(
      makeButton(
        doc,
        state.busyAction === `resetStrike:${branch.id}` ? '复位中…' : '🔓 解除熔断',
        summary.isHalted ? 'cv-btn cv-btn-danger cv-btn-xs' : 'cv-btn cv-btn-xs',
        () => actions.onResetBranchStrike(branch.id),
        {
          disabled: busy || isReadOnly,
          title: '人工清零 Strike 计数并恢复质检/合入',
          testId: 'btn-detail-reset-strike'
        }
      )
    )
  }
  if (strikeActions.childNodes.length > 0) {
    card.appendChild(strikeActions)
  }

  // Latest Gate Report Checks & Compact Violations
  if (!report) {
    card.appendChild(
      el(
        doc,
        'div',
        'cv-brand-sub',
        '尚未运行 0-Token 质检门禁。点击「跑门禁」运行 Oxlint、TypeScript、防作弊、注释噪音与路径/架构边界检查。'
      )
    )
  } else {
    const metaRow = el(doc, 'div', 'cv-chip-row')
    if (report.commitSha) {
      metaRow.appendChild(
        el(doc, 'span', 'cv-chip cv-chip-mono', `commit ${report.commitSha.slice(0, 8)}`)
      )
    }
    metaRow.appendChild(el(doc, 'span', 'cv-chip', `变更 ${report.changedFilesCount} 文件`))
    metaRow.appendChild(el(doc, 'span', 'cv-chip', `${report.durationMs}ms`))
    metaRow.appendChild(el(doc, 'span', 'cv-chip', formatRelativeTime(report.checkedAt)))
    card.appendChild(metaRow)

    if (report.riskReasons.length > 0) {
      const reasonsRow = el(doc, 'div', 'cv-check-summary')
      reasonsRow.textContent = `风险判定依据：${report.riskReasons.join('；')}`
      card.appendChild(reasonsRow)
    }

    // Per-check statuses list
    const checksList = el(doc, 'div', 'cv-check-list')
    checksList.setAttribute('data-testid', 'detail-gate-checks')
    for (const check of report.checks) {
      const row = el(doc, 'div', 'cv-check-row')
      row.setAttribute('data-check-id', check.id)
      const cHead = el(doc, 'div', 'cv-check-head')
      const stMeta = GATE_CHECK_STATUS_META[check.status]
      const tone = check.status === 'pass' ? 'pass' : check.status === 'fail' ? 'fail' : 'idle'
      cHead.appendChild(el(doc, 'span', 'cv-work-title', check.label || check.id))
      cHead.appendChild(
        el(
          doc,
          'span',
          `cv-gate-badge cv-gate-badge-${tone}`,
          `${stMeta.symbol} ${stMeta.label}${check.violationCount > 0 ? ` (${check.violationCount})` : ''}`
        )
      )
      row.appendChild(cHead)
      if (check.summary) {
        row.appendChild(el(doc, 'div', 'cv-check-summary', check.summary))
      }
      if (check.status === 'skip' && (check.skippedReason || check.installHint)) {
        row.appendChild(
          el(
            doc,
            'div',
            'cv-check-summary',
            [check.skippedReason, check.installHint].filter(Boolean).join(' · ')
          )
        )
      }
      checksList.appendChild(row)
    }
    card.appendChild(checksList)

    // Compact Violation Cards ({file:line, rule, fixHint})
    if (report.violations.length > 0) {
      const vHeader = el(doc, 'div', 'cv-section-header')
      vHeader.appendChild(
        el(
          doc,
          'span',
          'cv-label',
          `紧凑违规明细 (${report.violations.length}/${report.totalViolations})`
        )
      )
      card.appendChild(vHeader)

      const vList = el(doc, 'div', 'cv-violation-list')
      vList.setAttribute('data-testid', 'detail-gate-violations')
      for (const v of report.violations) {
        const vCard = el(
          doc,
          'div',
          `cv-violation-card${v.severity === 'error' ? ' is-error' : ''}`
        )
        const loc = `${v.file}:${v.line}${typeof v.column === 'number' ? `:${v.column}` : ''}`
        vCard.appendChild(el(doc, 'div', 'cv-violation-loc', `${loc} · ${v.rule}`))
        vCard.appendChild(el(doc, 'div', 'cv-violation-msg', v.message))
        if (v.fixHint) {
          vCard.appendChild(el(doc, 'div', 'cv-violation-hint', `修复建议：${v.fixHint}`))
        }
        vList.appendChild(vCard)
      }
      card.appendChild(vList)
    }
  }

  // Cold-Start Blind Audit (AUDIT_INDEX.md) & Anti-Self-Approval Cross-Bot Controls
  const auditBox = el(doc, 'div', 'cv-audit-section')
  auditBox.setAttribute('data-testid', 'detail-blind-audit')

  const auditHead = el(doc, 'div', 'cv-section-header')
  auditHead.appendChild(el(doc, 'span', 'cv-label', '冷启动盲审 (AUDIT_INDEX.md)'))
  if (audit) {
    const activeSbId = state.store.activeSandboxId ?? state.store.sandboxes[0]?.id ?? ''
    const isUnverifiedLegacy =
      audit.verifierStatus === 'passed' &&
      Boolean(activeSbId) &&
      state.verifiedAuditBranches?.[`${activeSbId}/${branch.id}`] === false
    const vMeta = VERIFIER_STATUS_META[audit.verifierStatus]
    auditHead.appendChild(
      el(
        doc,
        'span',
        'cv-chip',
        isUnverifiedLegacy ? '◔ 历史记录 · 未核验' : `${vMeta.symbol} ${vMeta.label}`
      )
    )
  }
  auditBox.appendChild(auditHead)

  const auditBtns = el(doc, 'div', 'cv-btn-row')
  auditBtns.appendChild(
    makeButton(
      doc,
      state.busyAction === `auditBrief:${branch.id}` ? '生成中…' : '📋 生成盲审简报',
      'cv-btn cv-btn-xs',
      () => actions.onGenerateAuditBrief(branch.id),
      {
        disabled: busy || isReadOnly,
        title: '编译剥离作者试错噪音的冷启动 AUDIT_INDEX.md',
        testId: 'btn-generate-audit-brief'
      }
    )
  )
  if (audit) {
    auditBtns.appendChild(
      makeButton(
        doc,
        state.detailAuditBriefOpen ? '▾ 收起 AUDIT_INDEX' : '▸ 预览 AUDIT_INDEX',
        'cv-btn cv-btn-ghost cv-btn-xs',
        () => actions.onToggleDetailAuditBrief(),
        { testId: 'btn-toggle-audit-brief' }
      )
    )
    auditBtns.appendChild(
      makeButton(
        doc,
        '复制简报',
        'cv-btn cv-btn-ghost cv-btn-xs',
        () => actions.onCopyAuditBrief(branch.id),
        { testId: 'btn-copy-audit-brief' }
      )
    )
  }
  auditBox.appendChild(auditBtns)

  if (audit) {
    const auditMeta = el(doc, 'div', 'cv-chip-row')
    auditMeta.appendChild(el(doc, 'span', 'cv-chip', `作者 @${audit.authorBot}`))
    if (audit.verifierBot) {
      auditMeta.appendChild(el(doc, 'span', 'cv-chip', `盲审官 @${audit.verifierBot}`))
    }
    if (audit.commitSha) {
      auditMeta.appendChild(
        el(doc, 'span', 'cv-chip cv-chip-mono', `#${audit.commitSha.slice(0, 8)}`)
      )
    }
    auditBox.appendChild(auditMeta)

    if (state.detailAuditBriefOpen) {
      const pre = el(doc, 'pre', 'cv-code-box', audit.briefMarkdown || '（空盲审简报）')
      pre.setAttribute('data-testid', 'audit-brief-preview')
      auditBox.appendChild(pre)
    }
  }

  // Anti-Self-Approval Cross-Bot Audit Dispatch Controls
  if (!isReadOnly) {
    const eligibleReviewers = getEligibleBlindReviewBots(branch, state.bots)
    const activeVerifierBot =
      state.blindVerifyDraft?.branchId === branch.id
        ? state.blindVerifyDraft.verifierBot
        : (eligibleReviewers[0]?.name ?? '')

    const verifyControls = el(doc, 'div', 'cv-field')
    verifyControls.setAttribute('data-testid', 'blind-verify-controls')
    verifyControls.appendChild(
      el(
        doc,
        'div',
        'cv-anti-self-note',
        `反自审保护：盲审候选已自动排除作者 @${branch.assigneeBot}（SELF_APPROVAL_BLOCKED）`
      )
    )

    const verifyRow = el(doc, 'div', 'cv-switcher-row')
    const reviewerSelect = el(doc, 'select', 'cv-select cv-switcher-select')
    reviewerSelect.setAttribute('aria-label', '选择跨 Bot 冷启动盲审官')
    reviewerSelect.setAttribute('data-testid', 'select-verifier-bot')

    if (eligibleReviewers.length === 0) {
      const opt = el(doc, 'option', undefined, '暂无可用的其他独立 Bot')
      opt.value = ''
      reviewerSelect.appendChild(opt)
      reviewerSelect.disabled = true
    } else {
      for (const bot of eligibleReviewers) {
        const opt = el(
          doc,
          'option',
          undefined,
          `@${bot.name}${bot.purpose ? ` · ${truncateText(bot.purpose, 12)}` : ''}`
        )
        opt.value = bot.name
        if (bot.name === activeVerifierBot) opt.selected = true
        reviewerSelect.appendChild(opt)
      }
      reviewerSelect.addEventListener('change', () => {
        actions.onUpdateBlindVerifyDraft(
          { branchId: branch.id, verifierBot: reviewerSelect.value },
          false
        )
      })
    }
    verifyRow.appendChild(reviewerSelect)

    verifyRow.appendChild(
      makeButton(
        doc,
        state.busyAction === `blindVerify:${branch.id}` ? '派发中…' : '🕵️ 派发盲审',
        'cv-btn cv-btn-primary cv-btn-xs',
        () => {
          const chosen = reviewerSelect.value || activeVerifierBot
          if (chosen) {
            actions.onUpdateBlindVerifyDraft({ branchId: branch.id, verifierBot: chosen }, false)
          }
          actions.onSubmitBlindVerify(branch.id)
        },
        {
          disabled: busy || eligibleReviewers.length === 0,
          title: '仅发送干净 AUDIT_INDEX.md 至独立盲审 Bot（--chat new）',
          testId: 'btn-dispatch-blind-verify'
        }
      )
    )
    verifyControls.appendChild(verifyRow)

    // Record Verify Verdict Toggle & Inline Form
    const verdictOpen = state.verifyVerdictDraft?.branchId === branch.id
    const verdictToggleRow = el(doc, 'div', 'cv-btn-row')
    verdictToggleRow.appendChild(
      makeButton(
        doc,
        verdictOpen ? '收起裁决表单' : '✓ 记录盲审裁决',
        'cv-btn cv-btn-xs',
        () =>
          verdictOpen
            ? actions.onCloseVerifyVerdictForm()
            : actions.onOpenVerifyVerdictForm(branch.id),
        {
          disabled: busy || eligibleReviewers.length === 0,
          testId: 'btn-open-verdict-form'
        }
      )
    )
    verifyControls.appendChild(verdictToggleRow)

    if (verdictOpen && state.verifyVerdictDraft) {
      const vDraft = state.verifyVerdictDraft
      const vForm = el(doc, 'div', 'cv-form')
      vForm.setAttribute('data-testid', 'form-verify-verdict')

      const vGrid = el(doc, 'div', 'cv-form-grid-2')
      const vBotSel = el(doc, 'select', 'cv-select')
      vBotSel.setAttribute('data-testid', 'select-verdict-bot')
      for (const bot of eligibleReviewers) {
        const opt = el(doc, 'option', undefined, `@${bot.name}`)
        opt.value = bot.name
        if (bot.name === vDraft.verifierBot) opt.selected = true
        vBotSel.appendChild(opt)
      }
      vBotSel.addEventListener('change', () =>
        actions.onUpdateVerifyVerdictDraft({ verifierBot: vBotSel.value }, false)
      )
      vGrid.appendChild(makeField(doc, '盲审 Bot', vBotSel))

      const vResultSel = el(doc, 'select', 'cv-select')
      vResultSel.setAttribute('data-testid', 'select-verdict-result')
      for (const [val, label] of [
        ['passed', '✓ 盲审通过 (passed)'],
        ['changes_requested', '↺ 退回修订 (changes_requested)']
      ] as const) {
        const opt = el(doc, 'option', undefined, label)
        opt.value = val
        if (vDraft.verdict === val) opt.selected = true
        vResultSel.appendChild(opt)
      }
      vResultSel.addEventListener('change', () =>
        actions.onUpdateVerifyVerdictDraft({ verdict: vResultSel.value as VerifyVerdict }, false)
      )
      vGrid.appendChild(makeField(doc, '盲审裁决', vResultSel))
      vForm.appendChild(vGrid)

      const vSummary = el(doc, 'textarea', 'cv-textarea')
      vSummary.placeholder = '输入盲审官的独立验收结论或退回修改项'
      vSummary.value = vDraft.summary
      vSummary.setAttribute('data-focus-id', 'verify-verdict-summary')
      vSummary.setAttribute('data-testid', 'textarea-verdict-summary')
      vSummary.addEventListener('input', () =>
        actions.onUpdateVerifyVerdictDraft({ summary: vSummary.value }, false)
      )
      vForm.appendChild(makeField(doc, '裁决说明', vSummary))

      const vRow = el(doc, 'div', 'cv-btn-row')
      vRow.appendChild(
        makeButton(
          doc,
          state.busyAction === `verdict:${branch.id}` ? '保存中…' : '提交盲审裁决',
          'cv-btn cv-btn-primary cv-btn-xs',
          () => actions.onSubmitVerifyVerdict(branch.id),
          { disabled: busy, testId: 'btn-submit-verdict' }
        )
      )
      vRow.appendChild(
        makeButton(doc, '取消', 'cv-btn cv-btn-ghost cv-btn-xs', () =>
          actions.onCloseVerifyVerdictForm()
        )
      )
      vForm.appendChild(vRow)
      verifyControls.appendChild(vForm)
    }

    auditBox.appendChild(verifyControls)
  }

  card.appendChild(auditBox)
  return card
}

function renderManualReplyForm(
  doc: Document,
  state: PanelState,
  actions: ViewActions
): HTMLElement {
  const draft = state.manualReplyDraft!
  const form = el(doc, 'div', 'cv-form')
  form.setAttribute('data-testid', 'form-manual-reply')

  const authorInput = el(doc, 'input', 'cv-input')
  authorInput.type = 'text'
  authorInput.value = draft.author
  authorInput.setAttribute('data-focus-id', 'manual-reply-author')
  authorInput.addEventListener('input', () =>
    actions.onUpdateManualReplyDraft({ author: authorInput.value }, false)
  )
  form.appendChild(makeField(doc, '记录人 / Bot', authorInput))

  const contentInput = el(doc, 'textarea', 'cv-textarea')
  contentInput.placeholder = '粘贴或记录关键讨论回复'
  contentInput.value = draft.content
  contentInput.setAttribute('data-focus-id', 'manual-reply-content')
  contentInput.setAttribute('data-testid', 'textarea-manual-reply')
  contentInput.addEventListener('input', () =>
    actions.onUpdateManualReplyDraft({ content: contentInput.value }, false)
  )
  form.appendChild(makeField(doc, '回复内容', contentInput))

  const row = el(doc, 'div', 'cv-btn-row')
  row.appendChild(
    makeButton(
      doc,
      '保存回复',
      'cv-btn cv-btn-primary cv-btn-xs',
      () => actions.onSubmitManualReply(),
      { disabled: Boolean(state.busyAction), testId: 'btn-submit-manual-reply' }
    )
  )
  row.appendChild(
    makeButton(doc, '取消', 'cv-btn cv-btn-ghost cv-btn-xs', () => actions.onCloseManualReplyForm())
  )
  form.appendChild(row)
  return form
}

function renderLockForm(doc: Document, state: PanelState, actions: ViewActions): HTMLElement {
  const draft = state.lockDraft!
  const form = el(doc, 'div', 'cv-form')
  form.setAttribute('data-testid', 'form-lock-decision')

  const conclusionArea = el(doc, 'textarea', 'cv-textarea')
  conclusionArea.placeholder = '浓缩后的最终拍板结论（将合入主线，务必干净无噪声）'
  conclusionArea.value = draft.conclusion
  conclusionArea.setAttribute('data-focus-id', 'lock-conclusion')
  conclusionArea.setAttribute('data-testid', 'textarea-lock-conclusion')
  conclusionArea.addEventListener('input', () =>
    actions.onUpdateLockDraft({ conclusion: conclusionArea.value }, false)
  )
  form.appendChild(makeField(doc, '拍板结论 (必填)', conclusionArea))

  const constraintsArea = el(doc, 'textarea', 'cv-textarea')
  constraintsArea.placeholder = '每行一条关键约束或前提条件'
  constraintsArea.value = draft.constraintsText
  constraintsArea.setAttribute('data-focus-id', 'lock-constraints')
  constraintsArea.setAttribute('data-testid', 'textarea-lock-constraints')
  constraintsArea.addEventListener('input', () =>
    actions.onUpdateLockDraft({ constraintsText: constraintsArea.value }, false)
  )
  form.appendChild(makeField(doc, '关键约束 (每行一条)', constraintsArea))

  const rejectedArea = el(doc, 'textarea', 'cv-textarea')
  rejectedArea.placeholder = '每行一条已排除的备选方案（防止后续反复讨论）'
  rejectedArea.value = draft.rejectedText
  rejectedArea.setAttribute('data-focus-id', 'lock-rejected')
  rejectedArea.setAttribute('data-testid', 'textarea-lock-rejected')
  rejectedArea.addEventListener('input', () =>
    actions.onUpdateLockDraft({ rejectedText: rejectedArea.value }, false)
  )
  form.appendChild(makeField(doc, '已排除方案 (每行一条)', rejectedArea))

  const lockedByInput = el(doc, 'input', 'cv-input')
  lockedByInput.type = 'text'
  lockedByInput.placeholder = '拍板人 (例如：用户 / neon4)'
  lockedByInput.value = draft.lockedBy
  lockedByInput.setAttribute('data-focus-id', 'lock-by')
  lockedByInput.addEventListener('input', () =>
    actions.onUpdateLockDraft({ lockedBy: lockedByInput.value }, false)
  )
  form.appendChild(makeField(doc, '拍板人', lockedByInput))

  const row = el(doc, 'div', 'cv-btn-row')
  row.appendChild(
    makeButton(
      doc,
      state.busyAction === `lock:${draft.branchId}` ? '锁死中…' : '🔒 确认拍板锁死',
      'cv-btn cv-btn-primary cv-btn-xs',
      () => actions.onSubmitLock(),
      { disabled: Boolean(state.busyAction), testId: 'btn-submit-lock' }
    )
  )
  row.appendChild(
    makeButton(doc, '取消', 'cv-btn cv-btn-ghost cv-btn-xs', () => actions.onCloseLockForm())
  )
  form.appendChild(row)
  return form
}

function renderMergeForm(
  doc: Document,
  state: PanelState,
  sandbox: CogniVeinSandbox,
  actions: ViewActions
): HTMLElement {
  const draft = state.mergeDraft!
  const form = el(doc, 'div', 'cv-form')
  form.setAttribute('data-testid', 'form-merge-branch')

  form.appendChild(
    el(
      doc,
      'div',
      'cv-brand-sub',
      '将在主线生成 ⤢ Merge Commit 节点并汇总干净的 Merge Digest，不带入分支多轮噪声。'
    )
  )

  const checkWrap = el(doc, 'label', 'cv-checkbox-row')
  const deliverCheck = el(doc, 'input')
  deliverCheck.type = 'checkbox'
  deliverCheck.checked = draft.deliverToMain
  deliverCheck.setAttribute('data-testid', 'checkbox-merge-deliver')
  deliverCheck.addEventListener('change', () =>
    actions.onUpdateMergeDraft({ deliverToMain: deliverCheck.checked }, true)
  )
  checkWrap.appendChild(deliverCheck)
  checkWrap.appendChild(el(doc, 'span', undefined, '同时推送干净结论给主线 Bot'))
  form.appendChild(checkWrap)

  if (draft.deliverToMain) {
    const botRow = el(doc, 'div', 'cv-switcher-row')
    const botSelect = el(doc, 'select', 'cv-select cv-switcher-select')
    botSelect.setAttribute('data-testid', 'select-merge-bot')
    const bots = state.bots.length > 0 ? state.bots.map((b) => b.name) : []
    const defaultName = draft.mainBot || sandbox.mainTarget?.botName || 'neon4'
    const allBotNames = Array.from(new Set([defaultName, ...bots])).filter(Boolean)
    for (const name of allBotNames) {
      const opt = el(doc, 'option', undefined, `@${name}`)
      opt.value = name
      if (name === draft.mainBot) opt.selected = true
      botSelect.appendChild(opt)
    }
    botSelect.addEventListener('change', () => {
      actions.onUpdateMergeDraft({ mainBot: botSelect.value, mainChatId: '' }, false)
    })
    botRow.appendChild(botSelect)
    botRow.appendChild(
      makeButton(
        doc,
        draft.chatsLoading ? '加载中…' : '拉取会话',
        'cv-btn cv-btn-xs',
        () => actions.onLoadMergeBotChats(botSelect.value),
        { disabled: draft.chatsLoading, testId: 'btn-load-merge-chats' }
      )
    )
    form.appendChild(makeField(doc, '主线目标 Bot', botRow))

    if (draft.chats.length > 0) {
      const chatSelect = el(doc, 'select', 'cv-select')
      chatSelect.setAttribute('data-testid', 'select-merge-chat')
      const defaultChatOpt = el(doc, 'option', undefined, '默认主线聊天 (Home)')
      defaultChatOpt.value = ''
      chatSelect.appendChild(defaultChatOpt)
      for (const chat of draft.chats) {
        const opt = el(
          doc,
          'option',
          undefined,
          `${chat.isHome ? '🏠 ' : ''}${truncateText(chat.title, 20)} (${chat.activeAgo})`
        )
        opt.value = chat.chatId
        if (chat.chatId === draft.mainChatId) opt.selected = true
        chatSelect.appendChild(opt)
      }
      chatSelect.addEventListener('change', () =>
        actions.onUpdateMergeDraft({ mainChatId: chatSelect.value }, false)
      )
      form.appendChild(makeField(doc, '目标主线会话 (可选)', chatSelect))
    }
  }

  const row = el(doc, 'div', 'cv-btn-row')
  row.appendChild(
    makeButton(
      doc,
      state.busyAction === `merge:${draft.branchId}` ? '合入中…' : '⤢ 确认合回主线',
      'cv-btn cv-btn-primary cv-btn-xs',
      () => actions.onSubmitMerge(),
      { disabled: Boolean(state.busyAction), testId: 'btn-submit-merge' }
    )
  )
  row.appendChild(
    makeButton(doc, '取消', 'cv-btn cv-btn-ghost cv-btn-xs', () => actions.onCloseMergeForm())
  )
  form.appendChild(row)
  return form
}

/* -------------------------------------------------------------------------- */
/*  Tab 3: 归档库 (Archive Vault)                                             */
/* -------------------------------------------------------------------------- */

function renderArchiveTab(
  doc: Document,
  state: PanelState,
  archives: CogniVeinSandbox[],
  actions: ViewActions
): HTMLElement {
  const container = el(doc, 'div', 'cv-tab-pane')
  container.style.display = 'flex'
  container.style.flexDirection = 'column'
  container.style.gap = '10px'

  // If viewing a specific archive in Read-Only Archive Viewer mode
  if (state.viewingArchiveId) {
    const viewing = getSandboxById(state, state.viewingArchiveId)
    if (viewing && viewing.status === 'archived') {
      container.appendChild(renderArchiveViewer(doc, state, viewing, actions))
      return container
    }
  }

  // 1. Vault Compression & Distillation Stats Card
  const vaultStats = computeVaultCompressionStats(archives)
  const statsCard = el(doc, 'section', 'cv-card')
  statsCard.setAttribute('data-testid', 'vault-compression-stats')
  const statsHead = el(doc, 'div', 'cv-section-header')
  statsHead.appendChild(el(doc, 'span', 'cv-section-title', '归档库 · 压缩沉淀统计'))
  statsHead.appendChild(
    el(doc, 'span', 'cv-chip', `${vaultStats.participatingBotsCount} 位参与 Bot`)
  )
  statsCard.appendChild(statsHead)

  const statsGrid = el(doc, 'div', 'cv-stats-grid')
  const tiles: { num: string; sub: string; accent?: boolean }[] = [
    {
      num: `${vaultStats.totalArchives}`,
      sub: `已归档脉络 · ${vaultStats.totalMainNodes} 主线节点`
    },
    {
      num: `${vaultStats.noiseReductionPercent}%`,
      sub: '主线上下文降噪率',
      accent: true
    },
    {
      num: `${vaultStats.totalDistilledReplies}`,
      sub: `沉淀讨论回复 · ${vaultStats.totalBranches} 分叉`
    },
    {
      num: `${vaultStats.totalMergedBranches} / ${vaultStats.totalLockedDecisions}`,
      sub: `已合入 / 已拍板 (合入率 ${vaultStats.mergeRatePercent}%)`
    }
  ]
  for (const tile of tiles) {
    const box = el(doc, 'div', 'cv-stat-tile')
    box.appendChild(el(doc, 'span', `cv-stat-num${tile.accent ? ' is-accent' : ''}`, tile.num))
    box.appendChild(el(doc, 'span', 'cv-stat-sub', tile.sub))
    statsGrid.appendChild(box)
  }
  statsCard.appendChild(statsGrid)
  container.appendChild(statsCard)

  // 2. Full-Text Search & Faceted Filters Card
  const facets = extractArchiveFacets(archives)
  const searchCard = el(doc, 'section', 'cv-card cv-card-compact')
  const searchInput = el(doc, 'input', 'cv-input')
  searchInput.type = 'search'
  searchInput.placeholder = '全文检索标题、结论、回复、印章…'
  searchInput.value = state.archiveSearch.keyword
  searchInput.setAttribute('data-focus-id', 'archive-search-keyword')
  searchInput.setAttribute('data-testid', 'input-archive-search')
  searchInput.addEventListener('input', () =>
    actions.onUpdateArchiveSearch({ keyword: searchInput.value })
  )
  searchCard.appendChild(searchInput)

  const filterGrid = el(doc, 'div', 'cv-form-grid-2')
  const tagSelect = el(doc, 'select', 'cv-select')
  tagSelect.setAttribute('aria-label', '按标签筛选归档')
  tagSelect.setAttribute('data-testid', 'select-archive-tag')
  const allTagOpt = el(doc, 'option', undefined, '全部标签')
  allTagOpt.value = ''
  tagSelect.appendChild(allTagOpt)
  for (const tag of facets.tags) {
    const opt = el(doc, 'option', undefined, `#${tag}`)
    opt.value = tag
    if (tag === state.archiveSearch.tag) opt.selected = true
    tagSelect.appendChild(opt)
  }
  tagSelect.addEventListener('change', () =>
    actions.onUpdateArchiveSearch({ tag: tagSelect.value })
  )
  filterGrid.appendChild(tagSelect)

  const botSelect = el(doc, 'select', 'cv-select')
  botSelect.setAttribute('aria-label', '按参与 Bot 筛选归档')
  botSelect.setAttribute('data-testid', 'select-archive-bot')
  const allBotOpt = el(doc, 'option', undefined, '全部 Bot')
  allBotOpt.value = ''
  botSelect.appendChild(allBotOpt)
  for (const bot of facets.bots) {
    const opt = el(doc, 'option', undefined, `@${bot}`)
    opt.value = bot
    if (bot === state.archiveSearch.bot) opt.selected = true
    botSelect.appendChild(opt)
  }
  botSelect.addEventListener('change', () =>
    actions.onUpdateArchiveSearch({ bot: botSelect.value })
  )
  filterGrid.appendChild(botSelect)
  searchCard.appendChild(filterGrid)

  const isFiltered = Boolean(
    state.archiveSearch.keyword.trim() || state.archiveSearch.tag || state.archiveSearch.bot
  )
  const matched = searchArchivedSandboxes(archives, state.archiveSearch)
  if (isFiltered) {
    const resetRow = el(doc, 'div', 'cv-section-header')
    resetRow.appendChild(
      el(doc, 'span', 'cv-brand-sub', `命中 ${matched.length} / ${archives.length} 份归档`)
    )
    resetRow.appendChild(
      makeButton(doc, '重置筛选', 'cv-btn cv-btn-ghost cv-btn-xs', () =>
        actions.onResetArchiveSearch()
      )
    )
    searchCard.appendChild(resetRow)
  }
  container.appendChild(searchCard)

  // 3. Archive Cards List
  if (archives.length === 0) {
    const empty = el(doc, 'div', 'cv-empty')
    empty.appendChild(el(doc, 'div', 'cv-empty-title', '归档库尚无沉淀项目'))
    empty.appendChild(
      el(
        doc,
        'div',
        'cv-empty-desc',
        '当一个脉络完成协作后，在「脉络」页点击「📦 归档脉络」，即可将全部决策冻结并沉淀在此。'
      )
    )
    container.appendChild(empty)
    return container
  }

  if (matched.length === 0) {
    const empty = el(doc, 'div', 'cv-empty')
    empty.appendChild(el(doc, 'div', 'cv-empty-title', '未找到匹配的归档记录'))
    empty.appendChild(
      makeButton(doc, '清除筛选条件', 'cv-btn cv-btn-xs', () => actions.onResetArchiveSearch())
    )
    container.appendChild(empty)
    return container
  }

  for (const sb of matched) {
    container.appendChild(renderArchiveCard(doc, state, sb, actions))
  }

  return container
}

function renderArchiveCard(
  doc: Document,
  state: PanelState,
  archive: CogniVeinSandbox,
  actions: ViewActions
): HTMLElement {
  const card = el(doc, 'article', 'cv-card')
  card.setAttribute('data-archive-id', archive.id)
  card.setAttribute('data-testid', `archive-card-${archive.id}`)

  const stats = computeSandboxCompressionStats(archive)
  const bots = getBranchBots(archive)
  const tags = getSandboxTags(archive)

  const head = el(doc, 'div', 'cv-section-header')
  head.appendChild(el(doc, 'span', 'cv-fork-title', archive.title))
  head.appendChild(
    el(
      doc,
      'span',
      'cv-brand-sub',
      formatShortDate(archive.archive?.archivedAt ?? archive.updatedAt)
    )
  )
  card.appendChild(head)

  const summary = archive.archive?.archiveSummary || archive.goal
  if (summary) {
    card.appendChild(el(doc, 'div', 'cv-fork-question', truncateText(summary, 140)))
  }

  // Per-archive compression summary strip
  const compRow = el(doc, 'div', 'cv-chip-row')
  compRow.appendChild(
    el(
      doc,
      'span',
      'cv-status-pill cv-status-merged',
      `${stats.distilledRepliesCount} 条讨论 → ${stats.mergedBranchCount} 合入 (${stats.noiseReductionPercent}% 降噪)`
    )
  )
  for (const bot of bots.slice(0, 3)) {
    compRow.appendChild(el(doc, 'span', 'cv-chip', `@${bot}`))
  }
  for (const tag of tags.slice(0, 3)) {
    compRow.appendChild(el(doc, 'span', 'cv-chip', `#${tag}`))
  }
  card.appendChild(compRow)

  const busy = Boolean(state.busyAction)
  const btnRow = el(doc, 'div', 'cv-btn-row')
  btnRow.appendChild(
    makeButton(
      doc,
      '只读回看',
      'cv-btn cv-btn-primary cv-btn-xs',
      () => actions.onViewArchive(archive.id),
      { testId: `btn-view-archive-${archive.id}` }
    )
  )
  btnRow.appendChild(
    makeButton(
      doc,
      state.busyAction === `export:${archive.id}` ? '导出中…' : '导出 Markdown',
      'cv-btn cv-btn-xs',
      () => actions.onExportArchiveMarkdown(archive.id),
      { disabled: busy, testId: `btn-export-md-${archive.id}` }
    )
  )
  btnRow.appendChild(
    makeButton(doc, '派生新脉络', 'cv-btn cv-btn-xs', () => actions.onOpenDeriveForm(archive.id), {
      disabled: busy,
      testId: `btn-derive-${archive.id}`
    })
  )
  card.appendChild(btnRow)

  if (state.deriveDraft?.archiveSandboxId === archive.id) {
    card.appendChild(renderDeriveForm(doc, state, actions))
  }

  return card
}

function renderArchiveViewer(
  doc: Document,
  state: PanelState,
  archive: CogniVeinSandbox,
  actions: ViewActions
): HTMLElement {
  const wrap = el(doc, 'div')
  wrap.style.display = 'flex'
  wrap.style.flexDirection = 'column'
  wrap.style.gap = '10px'
  wrap.setAttribute('data-testid', 'archive-readonly-viewer')

  const stats = computeSandboxCompressionStats(archive)
  const bots = getBranchBots(archive)
  const tags = getSandboxTags(archive)

  // Top Back & Meta Card
  const hero = el(doc, 'section', 'cv-card')
  const topBar = el(doc, 'div', 'cv-section-header')
  topBar.appendChild(
    makeButton(doc, '← 返回归档库', 'cv-btn cv-btn-ghost cv-btn-xs', () =>
      actions.onViewArchive(null)
    )
  )
  topBar.appendChild(el(doc, 'span', 'cv-status-pill cv-status-draft', '📦 只读归档'))
  hero.appendChild(topBar)

  hero.appendChild(el(doc, 'div', 'cv-vein-title', archive.title))
  if (archive.archive?.archiveSummary) {
    hero.appendChild(el(doc, 'div', 'cv-vein-goal', archive.archive.archiveSummary))
  } else if (archive.goal) {
    hero.appendChild(el(doc, 'div', 'cv-vein-goal', archive.goal))
  }

  const metaChips = el(doc, 'div', 'cv-chip-row')
  metaChips.appendChild(
    el(
      doc,
      'span',
      'cv-chip',
      `归档于 ${formatShortDate(archive.archive?.archivedAt ?? archive.updatedAt)}`
    )
  )
  for (const bot of bots) {
    metaChips.appendChild(el(doc, 'span', 'cv-chip', `@${bot}`))
  }
  for (const tag of tags) {
    metaChips.appendChild(el(doc, 'span', 'cv-chip', `#${tag}`))
  }
  hero.appendChild(metaChips)

  // Per-archive compression metrics
  const kpi = el(doc, 'div', 'cv-kpi-strip')
  for (const [v, l] of [
    [`${stats.mainNodeCount}`, '主线节点'],
    [`${stats.mergedBranchCount}/${stats.branchCount}`, '合入分叉'],
    [`${stats.noiseReductionPercent}%`, `降噪 (${stats.distilledRepliesCount}回复)`]
  ]) {
    const box = el(doc, 'div', 'cv-kpi-box')
    box.appendChild(el(doc, 'span', 'cv-kpi-val', v))
    box.appendChild(el(doc, 'span', 'cv-kpi-label', l))
    kpi.appendChild(box)
  }
  hero.appendChild(kpi)

  const busy = Boolean(state.busyAction)
  const actRow = el(doc, 'div', 'cv-btn-row')
  actRow.appendChild(
    makeButton(
      doc,
      state.busyAction === `export:${archive.id}` ? '导出中…' : '导出 Markdown',
      'cv-btn cv-btn-primary cv-btn-xs',
      () => actions.onExportArchiveMarkdown(archive.id),
      { disabled: busy, testId: 'btn-viewer-export-md' }
    )
  )
  actRow.appendChild(
    makeButton(
      doc,
      '一键派生新脉络',
      'cv-btn cv-btn-xs',
      () => actions.onOpenDeriveForm(archive.id),
      { disabled: busy, testId: 'btn-viewer-derive' }
    )
  )
  hero.appendChild(actRow)

  if (state.deriveDraft?.archiveSandboxId === archive.id) {
    hero.appendChild(renderDeriveForm(doc, state, actions))
  }
  wrap.appendChild(hero)

  // Read-only mini-graph snapshot
  const graphCard = el(doc, 'section', 'cv-card cv-card-compact')
  graphCard.appendChild(el(doc, 'span', 'cv-section-title', '归档分支拓扑（只读）'))
  const graphFrame = el(doc, 'div', 'cv-minigraph-frame')
  const layout = computeMiniGraphLayout(archive, { width: 336 })
  graphFrame.appendChild(renderMiniGraphSvg(doc, layout, { selectedItem: null, readOnly: true }))
  graphCard.appendChild(graphFrame)
  wrap.appendChild(graphCard)

  // Mainline Trajectory (Merge Digests & Milestones)
  const timelineCard = el(doc, 'section', 'cv-card')
  timelineCard.appendChild(
    el(doc, 'span', 'cv-section-title', `主线轨迹 (${archive.mainNodes.length})`)
  )
  const timeline = el(doc, 'div', 'cv-timeline')
  for (const node of archive.mainNodes) {
    const item = el(doc, 'div', 'cv-timeline-item')
    const rowHead = el(doc, 'div', 'cv-section-header')
    rowHead.appendChild(
      el(doc, 'span', 'cv-fork-title', `${MAIN_NODE_KIND_META[node.kind].symbol} ${node.title}`)
    )
    rowHead.appendChild(el(doc, 'span', 'cv-brand-sub', formatShortDate(node.createdAt)))
    item.appendChild(rowHead)
    if (node.summary) {
      item.appendChild(el(doc, 'div', 'cv-reply-content', node.summary))
    }
    timeline.appendChild(item)
  }
  timelineCard.appendChild(timeline)
  wrap.appendChild(timelineCard)

  // Locked & Merged Decisions Archive
  const lockedBranches = archive.branches.filter((b) => Boolean(b.decision))
  const decisionsCard = el(doc, 'section', 'cv-card')
  decisionsCard.appendChild(
    el(doc, 'span', 'cv-section-title', `已锁定分叉结论 (${lockedBranches.length})`)
  )
  if (lockedBranches.length === 0) {
    decisionsCard.appendChild(el(doc, 'div', 'cv-brand-sub', '该归档未包含拍板锁死记录。'))
  } else {
    for (const branch of lockedBranches) {
      const box = el(doc, 'div', `cv-seal-box${branch.status === 'merged' ? ' is-merged' : ''}`)
      const head = el(doc, 'div', 'cv-seal-head')
      head.appendChild(el(doc, 'span', undefined, `${branch.title} · @${branch.assigneeBot}`))
      head.appendChild(el(doc, 'span', 'cv-chip cv-chip-mono', `#${branch.decision!.sealHash}`))
      box.appendChild(head)
      box.appendChild(el(doc, 'div', 'cv-reply-content', branch.decision!.conclusion))
      if (branch.decision!.constraints.length > 0) {
        const ul = el(doc, 'ul', 'cv-seal-list')
        for (const c of branch.decision!.constraints) {
          ul.appendChild(el(doc, 'li', undefined, `约束：${c}`))
        }
        box.appendChild(ul)
      }
      box.appendChild(
        el(
          doc,
          'div',
          'cv-brand-sub',
          `原始回复 ${branch.replies.length} 条 · 拍板人 ${branch.decision!.lockedBy}`
        )
      )
      decisionsCard.appendChild(box)
    }
  }
  wrap.appendChild(decisionsCard)

  return wrap
}

function renderDeriveForm(doc: Document, state: PanelState, actions: ViewActions): HTMLElement {
  const draft = state.deriveDraft!
  const form = el(doc, 'div', 'cv-form')
  form.setAttribute('data-testid', 'form-derive-archive')

  const titleInput = el(doc, 'input', 'cv-input')
  titleInput.type = 'text'
  titleInput.value = draft.newTitle
  titleInput.setAttribute('data-focus-id', 'derive-title')
  titleInput.setAttribute('data-testid', 'input-derive-title')
  titleInput.addEventListener('input', () =>
    actions.onUpdateDeriveDraft({ newTitle: titleInput.value }, false)
  )
  form.appendChild(makeField(doc, '新脉络标题', titleInput))

  const goalInput = el(doc, 'textarea', 'cv-textarea')
  goalInput.value = draft.newGoal
  goalInput.placeholder = '留空将继承归档主线目标与已沉淀结论'
  goalInput.setAttribute('data-focus-id', 'derive-goal')
  goalInput.setAttribute('data-testid', 'input-derive-goal')
  goalInput.addEventListener('input', () =>
    actions.onUpdateDeriveDraft({ newGoal: goalInput.value }, false)
  )
  form.appendChild(makeField(doc, '新脉络目标 (可选)', goalInput))

  const row = el(doc, 'div', 'cv-btn-row')
  row.appendChild(
    makeButton(
      doc,
      state.busyAction === 'sandbox.forkFromArchive' ? '派生中…' : '确认派生新脉络',
      'cv-btn cv-btn-primary cv-btn-xs',
      () => actions.onSubmitDerive(),
      { disabled: Boolean(state.busyAction), testId: 'btn-submit-derive' }
    )
  )
  row.appendChild(
    makeButton(doc, '取消', 'cv-btn cv-btn-ghost cv-btn-xs', () => actions.onCloseDeriveForm())
  )
  form.appendChild(row)
  return form
}

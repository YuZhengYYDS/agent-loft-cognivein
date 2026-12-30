/**
 * Full-width interactive SVG Git-branching DAG canvas for CogniVein (智脉).
 * Strictly zero `innerHTML`: constructs all SVG & DOM elements via safe DOM APIs.
 */

import {
  computeFitViewport,
  computeGraphLayout,
  type BranchNodeLayout,
  type GraphLayout,
  type LayoutEdge,
  type MainNodeLayout,
  type SwimlaneLayout
} from './layout.ts'
import {
  BRANCH_STATUS_LABELS,
  formatBranchActivityFooter,
  getLanePalette,
  MAIN_NODE_KIND_LABELS,
  type BranchNode,
  type CogniVeinDocument,
  type SelectionTarget,
  type ThemeMode,
  type ViewportTransform
} from './types.ts'

const SVG_NS = 'http://www.w3.org/2000/svg'

function svgEl<K extends keyof SVGElementTagNameMap>(
  tag: K,
  attrs?: Record<string, string | number>
): SVGElementTagNameMap[K] {
  const el = document.createElementNS(SVG_NS, tag)
  if (attrs) {
    for (const [k, v] of Object.entries(attrs)) {
      el.setAttribute(k, String(v))
    }
  }
  return el
}

function charDisplayWidth(ch: string): number {
  const code = ch.charCodeAt(0)
  if (code <= 0x007f) return 1
  if (code >= 0xff61 && code <= 0xff9f) return 1
  if (ch === '·' || ch === '–' || ch === '•') return 0.72
  if (ch === '✓' || ch === '✕') return 1.1
  return 1.82
}

/**
 * CJK-aware pixel width estimator for compact SVG pills so badges never clip or overflow 268px cards.
 */
export function measureBadgeTextWidth(text: string, fontSize: number): number {
  let width = 0
  for (let i = 0; i < text.length; i += 1) {
    const ch = text[i]
    const code = ch.charCodeAt(0)
    if (ch === ' ') {
      width += fontSize * 0.34
    } else if (ch === '·' || ch === '.' || ch === ':' || ch === '/' || ch === '-') {
      width += fontSize * 0.46
    } else if (ch === '✓' || ch === '✕') {
      width += fontSize * 0.88
    } else if (code <= 0x007f) {
      width += ch >= 'A' && ch <= 'Z' ? fontSize * 0.67 : fontSize * 0.58
    } else if (code >= 0xff61 && code <= 0xff9f) {
      width += fontSize * 0.6
    } else {
      width += fontSize * 1.04
    }
  }
  return Math.ceil(width)
}

/**
 * Pixel-accurate badge text truncator aligned with measureBadgeTextWidth so valid labels never clip prematurely.
 */
function truncateBadgeLabel(text: string, maxPx: number, fontSize: number): string {
  if (measureBadgeTextWidth(text, fontSize) <= maxPx) return text
  const ellipsis = '…'
  const ellipsisW = measureBadgeTextWidth(ellipsis, fontSize)
  let out = ''
  for (let i = 0; i < text.length; i += 1) {
    const candidate = out + text[i]
    if (measureBadgeTextWidth(candidate, fontSize) + ellipsisW > maxPx) {
      break
    }
    out = candidate
  }
  return `${out.trimEnd()}${ellipsis}`
}

export type CanvasGateTone = 'pass' | 'fail' | 'blocked' | 'skip' | 'idle'
export type CanvasTrackTone = 'verified' | 'oracle' | 'blind'

export interface ResolvedBranchGateBadges {
  hasGateBand: boolean
  primary?: {
    label: string
    tone: CanvasGateTone
    status: string
  }
  track?: {
    label: string
    tone: CanvasTrackTone
    track: string
  }
}

/**
 * Resolves compact left (Oxlint/Gate/Strike) and right (Track/Blind-Verify) badges for a branch card.
 */
export function resolveBranchGateBadges(branch: BranchNode): ResolvedBranchGateBadges {
  const report = branch.gateReport
  const strike = branch.strikeState
  const brief = branch.auditBrief
  if (!report && !strike) {
    return { hasGateBand: false }
  }

  let primary: ResolvedBranchGateBadges['primary']
  if (strike?.phase === 'strike_3_halted' || strike?.count === 3) {
    primary = {
      label: '熔断 Strike 3/3',
      tone: 'blocked',
      status: 'blocked'
    }
  } else if (report?.status === 'blocked') {
    primary = {
      label: '门禁受阻',
      tone: 'blocked',
      status: 'blocked'
    }
  } else if (report?.status === 'fail' || (strike && strike.count > 0 && strike.phase !== 'ok')) {
    const n = strike && strike.count > 0 ? strike.count : 1
    primary = {
      label: `Gate FAIL · Strike ${n}/3`,
      tone: 'fail',
      status: 'fail'
    }
  } else if (report && report.oxlintStatus === 'skip') {
    primary = {
      label: 'Oxlint SKIP',
      tone: 'skip',
      status: 'skip'
    }
  } else if (report?.status === 'pass') {
    primary = {
      label: 'Oxlint / Gate PASS',
      tone: 'pass',
      status: 'pass'
    }
  } else {
    primary = {
      label: 'Gate 未质检',
      tone: 'idle',
      status: 'idle'
    }
  }

  let track: ResolvedBranchGateBadges['track']
  if (brief?.verifierStatus === 'passed') {
    track = {
      label: '已盲审 ✓',
      tone: 'verified',
      track: 'verified'
    }
  } else {
    const resolvedTrack = brief?.reviewTrack ?? report?.reviewTrack
    if (resolvedTrack === 'oracle_direct') {
      track = {
        label: 'Oracle-Direct',
        tone: 'oracle',
        track: 'oracle_direct'
      }
    } else if (resolvedTrack === 'cold_start_blind' || (strike && strike.count >= 1)) {
      track = {
        label: '冷启动盲审',
        tone: 'blind',
        track: 'cold_start_blind'
      }
    }
  }

  return {
    hasGateBand: true,
    primary,
    track
  }
}

/**
 * Deterministic CJK-aware text wrapper for SVG cards so text never clips or overflows.
 */
function wrapSvgText(input: string, maxUnits: number, maxLines: number): string[] {
  const clean = input.replace(/\s+/g, ' ').trim()
  if (!clean) return []
  const lines: string[] = []
  let current = ''
  let width = 0

  for (let i = 0; i < clean.length; i += 1) {
    const ch = clean[i]
    const w = charDisplayWidth(ch)
    if (width + w > maxUnits) {
      if (lines.length === maxLines - 1) {
        let trimmed = current
        while (trimmed.length > 0 && width + 1.4 > maxUnits) {
          const last = trimmed[trimmed.length - 1]
          width -= charDisplayWidth(last)
          trimmed = trimmed.slice(0, -1)
        }
        lines.push(`${trimmed.trimEnd()}…`)
        return lines
      }
      lines.push(current.trimEnd())
      current = ch === ' ' ? '' : ch
      width = ch === ' ' ? 0 : w
    } else {
      current += ch
      width += w
    }
  }
  if (current.trim().length > 0 && lines.length < maxLines) {
    lines.push(current.trimEnd())
  }
  return lines
}

function getThemeColors(theme: ThemeMode) {
  if (theme === 'dark') {
    return {
      cardBg: '#181B22',
      cardBgMerge: '#162126',
      cardStroke: 'rgba(255, 255, 255, 0.12)',
      cardStrokeSelected: '#2DD4BF',
      fg: '#F3F4F6',
      fgMuted: '#9CA3AF',
      fgSubtle: '#71717A',
      spine: '#CBD5E1',
      spineRail: 'rgba(203, 213, 225, 0.16)',
      spineBadgeBg: '#232834',
      spineBadgeText: '#E2E8F0',
      laneBorder: 'rgba(255, 255, 255, 0.08)',
      pillNeutralBg: 'rgba(148, 163, 184, 0.16)',
      pillNeutralText: '#CBD5E1',
      lockedBg: 'rgba(52, 211, 153, 0.18)',
      lockedText: '#6EE7B7',
      discussingBg: 'rgba(251, 191, 36, 0.18)',
      discussingText: '#FCD34D',
      mergedBg: 'rgba(45, 212, 191, 0.18)',
      mergedText: '#5EEAD4',
      abandonedBg: 'rgba(148, 163, 184, 0.14)',
      abandonedText: '#94A3B8',
      gatePassBg: 'rgba(16, 185, 129, 0.18)',
      gatePassText: '#6EE7B7',
      gatePassBorder: 'rgba(52, 211, 153, 0.34)',
      gateFailBg: 'rgba(245, 158, 11, 0.2)',
      gateFailText: '#FCD34D',
      gateFailBorder: 'rgba(251, 191, 36, 0.36)',
      gateBlockedBg: 'rgba(239, 68, 68, 0.22)',
      gateBlockedText: '#FCA5A5',
      gateBlockedBorder: 'rgba(248, 113, 113, 0.48)',
      gateSkipBg: 'rgba(148, 163, 184, 0.16)',
      gateSkipText: '#CBD5E1',
      gateSkipBorder: 'rgba(148, 163, 184, 0.3)',
      trackVerifiedBg: 'rgba(20, 184, 166, 0.22)',
      trackVerifiedText: '#5EEAD4',
      trackVerifiedBorder: 'rgba(45, 212, 191, 0.42)',
      trackOracleBg: 'rgba(56, 189, 248, 0.15)',
      trackOracleText: '#7DD3FC',
      trackOracleBorder: 'rgba(56, 189, 248, 0.3)',
      trackBlindBg: 'rgba(167, 139, 250, 0.18)',
      trackBlindText: '#C4B5FD',
      trackBlindBorder: 'rgba(167, 139, 250, 0.34)',
      diamondBg: '#111827',
      diamondStroke: '#2DD4BF',
      diamondIcon: '#5EEAD4'
    }
  }
  return {
    cardBg: '#FFFFFF',
    cardBgMerge: '#F2FBF9',
    cardStroke: 'rgba(24, 24, 27, 0.13)',
    cardStrokeSelected: '#0D9488',
    fg: '#18181B',
    fgMuted: '#575B66',
    fgSubtle: '#8B909C',
    spine: '#1E293B',
    spineRail: 'rgba(30, 41, 59, 0.14)',
    spineBadgeBg: '#1E293B',
    spineBadgeText: '#F8FAFC',
    laneBorder: 'rgba(24, 24, 27, 0.085)',
    pillNeutralBg: 'rgba(100, 116, 139, 0.12)',
    pillNeutralText: '#475569',
    lockedBg: 'rgba(16, 185, 129, 0.14)',
    lockedText: '#047857',
    discussingBg: 'rgba(217, 119, 6, 0.14)',
    discussingText: '#B45309',
    mergedBg: 'rgba(13, 148, 136, 0.14)',
    mergedText: '#0F766E',
    abandonedBg: 'rgba(100, 116, 139, 0.12)',
    abandonedText: '#64748B',
    gatePassBg: 'rgba(16, 185, 129, 0.13)',
    gatePassText: '#047857',
    gatePassBorder: 'rgba(5, 150, 105, 0.28)',
    gateFailBg: 'rgba(217, 119, 6, 0.14)',
    gateFailText: '#B45309',
    gateFailBorder: 'rgba(217, 119, 6, 0.32)',
    gateBlockedBg: 'rgba(220, 38, 38, 0.13)',
    gateBlockedText: '#B91C1C',
    gateBlockedBorder: 'rgba(220, 38, 38, 0.36)',
    gateSkipBg: 'rgba(100, 116, 139, 0.12)',
    gateSkipText: '#475569',
    gateSkipBorder: 'rgba(100, 116, 139, 0.24)',
    trackVerifiedBg: 'rgba(13, 148, 136, 0.14)',
    trackVerifiedText: '#0F766E',
    trackVerifiedBorder: 'rgba(13, 148, 136, 0.34)',
    trackOracleBg: 'rgba(2, 132, 199, 0.11)',
    trackOracleText: '#0369A1',
    trackOracleBorder: 'rgba(2, 132, 199, 0.24)',
    trackBlindBg: 'rgba(124, 58, 237, 0.11)',
    trackBlindText: '#6D28D9',
    trackBlindBorder: 'rgba(124, 58, 237, 0.26)',
    diamondBg: '#FFFFFF',
    diamondStroke: '#0D9488',
    diamondIcon: '#0F766E'
  }
}

export interface CanvasCallbacks {
  onSelect: (target: SelectionTarget) => void
  onOpenQuickFork?: (mainNodeId: string) => void
  onViewportChange?: (viewport: ViewportTransform) => void
  onEmptyCreateMain?: () => void
}

export class DagCanvasController {
  private readonly stage: HTMLDivElement
  private readonly svg: SVGSVGElement
  private readonly world: SVGGElement
  private readonly emptyOverlay: HTMLDivElement
  private readonly callbacks: CanvasCallbacks

  private doc: CogniVeinDocument | null = null
  private layout: GraphLayout | null = null
  private theme: ThemeMode = 'light'
  private selection: SelectionTarget = null
  private hovered: SelectionTarget = null

  private viewport: ViewportTransform = { x: 0, y: 0, scale: 1 }
  private hasAutoFitted = false
  private userInteracted = false
  private lastFittedWidth = 0
  private isPanning = false
  private panStartX = 0
  private panStartY = 0
  private panOriginX = 0
  private panOriginY = 0
  private pointerMoved = false
  private resizeObserver: ResizeObserver | null = null

  constructor(container: HTMLDivElement, callbacks: CanvasCallbacks) {
    this.stage = container
    this.callbacks = callbacks

    this.svg = svgEl('svg', { class: 'cv-svg', 'aria-label': '智脉可视化分支沙盘画布' })
    this.world = svgEl('g', { class: 'cv-world' })
    this.svg.appendChild(this.world)
    this.stage.appendChild(this.svg)

    this.emptyOverlay = document.createElement('div')
    this.emptyOverlay.className = 'cv-empty'
    this.emptyOverlay.style.display = 'none'
    const emptyCard = document.createElement('div')
    emptyCard.className = 'cv-empty-card'
    const emptyTitle = document.createElement('h3')
    emptyTitle.className = 'cv-empty-title'
    emptyTitle.textContent = '开始绘制你的第一条智脉主线'
    const emptyDesc = document.createElement('p')
    emptyDesc.className = 'cv-empty-desc'
    emptyDesc.textContent =
      '在主线添加目标或里程碑节点后，即可从任意节点横向拆出并行分支，派给不同 Bot 独立深聊、拍板锁死并一键合回主线。'
    const emptyBtn = document.createElement('button')
    emptyBtn.type = 'button'
    emptyBtn.className = 'cv-btn cv-btn--primary'
    emptyBtn.textContent = '+ 创建首个主线节点'
    emptyBtn.addEventListener('click', () => this.callbacks.onEmptyCreateMain?.())
    emptyCard.append(emptyTitle, emptyDesc, emptyBtn)
    this.emptyOverlay.appendChild(emptyCard)
    this.stage.appendChild(this.emptyOverlay)

    this.bindInteractions()
  }

  private bindInteractions(): void {
    this.stage.addEventListener('pointerdown', this.handlePointerDown)
    this.stage.addEventListener('pointermove', this.handlePointerMove)
    this.stage.addEventListener('pointerup', this.handlePointerUp)
    this.stage.addEventListener('pointercancel', this.handlePointerUp)
    this.stage.addEventListener('wheel', this.handleWheel, { passive: false })
    this.world.addEventListener('click', this.handleWorldClick)
    this.world.addEventListener('dblclick', this.handleWorldDblClick)
    this.world.addEventListener('pointerover', this.handleWorldPointerOver)
    this.world.addEventListener('pointerout', this.handleWorldPointerOut)

    if (typeof ResizeObserver !== 'undefined') {
      this.resizeObserver = new ResizeObserver(() => {
        if (!this.layout) return
        const rect = this.stage.getBoundingClientRect()
        if (
          !this.hasAutoFitted ||
          (!this.userInteracted &&
            rect.width > 0 &&
            Math.abs(rect.width - this.lastFittedWidth) > 20)
        ) {
          this.fitToCenter()
        }
      })
      this.resizeObserver.observe(this.stage)
    }
  }

  private resolveNodeFromEvent(event: Event): SelectionTarget {
    const target = event.target as Element | null
    const nodeEl = target?.closest('.cv-node[data-node-id]')
    if (!nodeEl) return null
    const kind = nodeEl.getAttribute('data-node-kind')
    const id = nodeEl.getAttribute('data-node-id')
    if ((kind === 'main' || kind === 'branch') && id) {
      return { kind, id }
    }
    return null
  }

  private handleWorldClick = (event: MouseEvent): void => {
    const hit = this.resolveNodeFromEvent(event)
    if (!hit) return
    event.stopPropagation()
    this.callbacks.onSelect(hit)
  }

  private handleWorldDblClick = (event: MouseEvent): void => {
    const hit = this.resolveNodeFromEvent(event)
    if (!hit || hit.kind !== 'main') return
    event.stopPropagation()
    this.callbacks.onSelect(hit)
    this.callbacks.onOpenQuickFork?.(hit.id)
  }

  private handleWorldPointerOver = (event: PointerEvent): void => {
    const hit = this.resolveNodeFromEvent(event)
    if (!hit) return
    if (this.hovered?.kind === hit.kind && this.hovered.id === hit.id) return
    this.hovered = hit
    this.updateLineageClasses()
  }

  private handleWorldPointerOut = (event: PointerEvent): void => {
    if (!this.hovered) return
    const related = (event.relatedTarget as Element | null)?.closest('.cv-node[data-node-id]')
    if (related) {
      const kind = related.getAttribute('data-node-kind')
      const id = related.getAttribute('data-node-id')
      if (kind === this.hovered.kind && id === this.hovered.id) return
    }
    this.hovered = null
    this.updateLineageClasses()
  }

  private handlePointerDown = (event: PointerEvent): void => {
    if (event.button !== 0) return
    const target = event.target as Element | null
    if (target && target.closest('.cv-node, .cv-legend, .cv-empty-card, button')) {
      return
    }
    this.isPanning = true
    this.pointerMoved = false
    this.panStartX = event.clientX
    this.panStartY = event.clientY
    this.panOriginX = this.viewport.x
    this.panOriginY = this.viewport.y
    this.stage.classList.add('is-panning')
    try {
      this.stage.setPointerCapture(event.pointerId)
    } catch {
      // Ignore synthetic pointer events without capture
    }
  }

  private handlePointerMove = (event: PointerEvent): void => {
    if (!this.isPanning) return
    const dx = event.clientX - this.panStartX
    const dy = event.clientY - this.panStartY
    if (Math.abs(dx) > 3 || Math.abs(dy) > 3) {
      this.pointerMoved = true
      this.userInteracted = true
    }
    this.setViewport({
      x: this.panOriginX + dx,
      y: this.panOriginY + dy,
      scale: this.viewport.scale
    })
  }

  private handlePointerUp = (event: PointerEvent): void => {
    if (!this.isPanning) return
    this.isPanning = false
    this.stage.classList.remove('is-panning')
    try {
      this.stage.releasePointerCapture(event.pointerId)
    } catch {
      // Ignore
    }
    if (!this.pointerMoved) {
      this.callbacks.onSelect(null)
    }
  }

  private handleWheel = (event: WheelEvent): void => {
    event.preventDefault()
    this.userInteracted = true
    const rect = this.stage.getBoundingClientRect()
    const pointerX = event.clientX - rect.left
    const pointerY = event.clientY - rect.top

    // Trackpad pinch (ctrlKey) or regular scroll wheel zoom
    const zoomFactor = event.ctrlKey
      ? Math.exp(-event.deltaY * 0.008)
      : Math.exp(-event.deltaY * 0.0014)
    this.zoomAt(this.viewport.scale * zoomFactor, pointerX, pointerY)
  }

  private zoomAt(nextScaleRaw: number, focalX: number, focalY: number): void {
    const nextScale = Math.max(0.28, Math.min(2.2, nextScaleRaw))
    const ratio = nextScale / this.viewport.scale
    const nextX = focalX - (focalX - this.viewport.x) * ratio
    const nextY = focalY - (focalY - this.viewport.y) * ratio
    this.setViewport({ x: nextX, y: nextY, scale: nextScale })
  }

  private setViewport(next: ViewportTransform): void {
    this.viewport = {
      x: Number(next.x.toFixed(2)),
      y: Number(next.y.toFixed(2)),
      scale: Number(next.scale.toFixed(4))
    }
    this.applyViewportTransform()
    this.callbacks.onViewportChange?.(this.viewport)
  }

  private applyViewportTransform(): void {
    const { x, y, scale } = this.viewport
    this.world.setAttribute('transform', `translate(${x} ${y}) scale(${scale})`)
    const minorStep = Math.max(12, 24 * scale)
    const majorStep = minorStep * 5
    this.stage.style.backgroundSize = `${minorStep}px ${minorStep}px, ${majorStep}px ${majorStep}px, ${majorStep}px ${majorStep}px`
    this.stage.style.backgroundPosition = `${x}px ${y}px, ${x}px ${y}px, ${x}px ${y}px`
  }

  public hasUserInteracted(): boolean {
    return this.userInteracted
  }

  public getViewport(): ViewportTransform {
    return { ...this.viewport }
  }

  public zoomIn(): void {
    this.userInteracted = true
    const rect = this.stage.getBoundingClientRect()
    this.zoomAt(this.viewport.scale * 1.18, rect.width / 2, rect.height / 2)
  }

  public zoomOut(): void {
    this.userInteracted = true
    const rect = this.stage.getBoundingClientRect()
    this.zoomAt(this.viewport.scale / 1.18, rect.width / 2, rect.height / 2)
  }

  public resetZoom(): void {
    this.userInteracted = true
    const rect = this.stage.getBoundingClientRect()
    this.zoomAt(1, rect.width / 2, rect.height / 2)
  }

  private measureStageViewport(reservedRightPx = 0): { vw: number; vh: number } {
    const rect = this.stage.getBoundingClientRect()
    const fallbackFullW =
      typeof window !== 'undefined' && window.innerWidth > 0 ? window.innerWidth : 1280
    const fallbackFullH =
      typeof window !== 'undefined' && window.innerHeight > 0 ? window.innerHeight : 760
    const vw = rect.width > 0 ? rect.width : Math.max(360, fallbackFullW - reservedRightPx)
    const vh = rect.height > 0 ? rect.height : Math.max(420, fallbackFullH - 52)
    return { vw, vh }
  }

  public fitToCenter(reservedRightPx = 0): void {
    if (!this.layout) return
    const { vw, vh } = this.measureStageViewport(reservedRightPx)
    const next = computeFitViewport({
      bounds: this.layout.bounds,
      viewportWidth: vw,
      viewportHeight: vh,
      padding: 40,
      minScale: 0.35,
      maxScale: 1.08
    })
    this.hasAutoFitted = true
    this.lastFittedWidth = vw
    this.setViewport(next)
  }

  public focusTarget(target: SelectionTarget, reservedRightPx = 0): void {
    if (!target || !this.layout) return
    const { vw, vh } = this.measureStageViewport(reservedRightPx)
    let cx = 0
    let cy = 0
    if (target.kind === 'main') {
      const m = this.layout.mainNodes.find((n) => n.id === target.id)
      if (!m) return
      cx = m.x + m.width / 2
      cy = m.y + m.height / 2
    } else {
      const b = this.layout.branchNodes.find((n) => n.id === target.id)
      if (!b) return
      cx = b.x + b.width / 2
      cy = b.y + b.height / 2
    }
    const scale = Math.max(0.75, Math.min(1.1, this.viewport.scale))
    this.setViewport({
      x: vw / 2 - cx * scale,
      y: vh / 2 - cy * scale,
      scale
    })
  }

  public render(doc: CogniVeinDocument, selection: SelectionTarget, theme: ThemeMode): void {
    this.doc = doc
    this.selection = selection
    this.theme = theme
    this.layout = computeGraphLayout(doc)

    const isEmpty = doc.mainNodes.length === 0 && doc.branches.length === 0
    this.emptyOverlay.style.display = isEmpty ? 'flex' : 'none'

    this.drawSvg()

    if (!this.hasAutoFitted && !isEmpty) {
      this.fitToCenter()
    } else {
      this.applyViewportTransform()
    }
  }

  private computeLineageHighlight(): {
    activeMainIds: Set<string>
    activeBranchIds: Set<string>
    hasFocus: boolean
  } {
    const focus = this.hovered ?? this.selection
    const activeMainIds = new Set<string>()
    const activeBranchIds = new Set<string>()
    if (!focus || !this.doc) {
      return { activeMainIds, activeBranchIds, hasFocus: false }
    }

    if (focus.kind === 'branch') {
      const branch = this.doc.branches.find((b) => b.id === focus.id)
      if (branch) {
        activeBranchIds.add(branch.id)
        if (branch.parentMainNodeId) activeMainIds.add(branch.parentMainNodeId)
        if (branch.mergedMainNodeId) activeMainIds.add(branch.mergedMainNodeId)
        for (const m of this.doc.mainNodes) {
          if (m.mergedFromBranchId === branch.id) activeMainIds.add(m.id)
        }
      }
    } else {
      activeMainIds.add(focus.id)
      const mainNode = this.doc.mainNodes.find((m) => m.id === focus.id)
      for (const b of this.doc.branches) {
        if (
          b.parentMainNodeId === focus.id ||
          b.mergedMainNodeId === focus.id ||
          mainNode?.mergedFromBranchId === b.id
        ) {
          activeBranchIds.add(b.id)
          if (b.parentMainNodeId) activeMainIds.add(b.parentMainNodeId)
          if (b.mergedMainNodeId) activeMainIds.add(b.mergedMainNodeId)
        }
      }
    }

    return { activeMainIds, activeBranchIds, hasFocus: true }
  }

  private updateLineageClasses(): void {
    const lineage = this.computeLineageHighlight()
    const nodes = this.world.querySelectorAll('.cv-node[data-node-id]')
    for (let i = 0; i < nodes.length; i += 1) {
      const nodeEl = nodes[i]
      const kind = nodeEl.getAttribute('data-node-kind')
      const id = nodeEl.getAttribute('data-node-id') ?? ''
      const isDimmed =
        lineage.hasFocus &&
        (kind === 'main' ? !lineage.activeMainIds.has(id) : !lineage.activeBranchIds.has(id))
      nodeEl.classList.toggle('is-dimmed', isDimmed)
    }
    const edges = this.world.querySelectorAll('.cv-edge[data-edge-kind]')
    for (let i = 0; i < edges.length; i += 1) {
      const edgeEl = edges[i]
      const kind = edgeEl.getAttribute('data-edge-kind')
      const fromId = edgeEl.getAttribute('data-from-id') ?? ''
      const toId = edgeEl.getAttribute('data-to-id') ?? ''
      const branchId = edgeEl.getAttribute('data-branch-id') ?? ''
      const isHighlighted =
        lineage.hasFocus &&
        (kind === 'spine'
          ? lineage.activeMainIds.has(fromId) || lineage.activeMainIds.has(toId)
          : Boolean(branchId && lineage.activeBranchIds.has(branchId)))
      const isDimmed = lineage.hasFocus && !isHighlighted
      edgeEl.classList.toggle('is-highlighted', isHighlighted)
      edgeEl.classList.toggle('is-dimmed', isDimmed)
    }
  }

  private drawSvg(): void {
    const layout = this.layout
    if (!layout) return
    const palette = getThemeColors(this.theme)
    const lineage = this.computeLineageHighlight()

    // Clear previous SVG children safely
    while (this.world.firstChild) {
      this.world.removeChild(this.world.firstChild)
    }

    // 1. Swimlane bands
    const lanesGroup = svgEl('g', { class: 'cv-layer-lanes' })
    for (const lane of layout.lanes) {
      lanesGroup.appendChild(this.buildSwimlaneBand(lane, layout, palette))
    }
    this.world.appendChild(lanesGroup)

    // 2. Mainline architectural spine rail
    const railGroup = svgEl('g', { class: 'cv-layer-rail' })
    railGroup.appendChild(this.buildMainSpineRail(layout, palette))
    this.world.appendChild(railGroup)

    // 3. Edges (spine + Bezier forks + Bezier merges)
    const edgesGroup = svgEl('g', { class: 'cv-layer-edges' })
    for (const edge of layout.edges) {
      edgesGroup.appendChild(this.buildEdgeElement(edge, palette, lineage))
    }
    this.world.appendChild(edgesGroup)

    // 4. Mainline nodes & merge diamonds
    const mainGroup = svgEl('g', { class: 'cv-layer-main' })
    for (const nodeLayout of layout.mainNodes) {
      mainGroup.appendChild(this.buildMainNodeElement(nodeLayout, palette, lineage))
    }
    this.world.appendChild(mainGroup)

    // 5. Branch cards
    const branchGroup = svgEl('g', { class: 'cv-layer-branches' })
    for (const branchLayout of layout.branchNodes) {
      branchGroup.appendChild(this.buildBranchNodeElement(branchLayout, palette, lineage))
    }
    this.world.appendChild(branchGroup)
  }

  private buildSwimlaneBand(
    lane: SwimlaneLayout,
    layout: GraphLayout,
    themeColors: ReturnType<typeof getThemeColors>
  ): SVGGElement {
    const g = svgEl('g', { 'data-lane': lane.laneColor })
    const lanePalette = getLanePalette(lane.laneColor, this.theme)
    const bandX = layout.spineStartX - 24
    const bandWidth = Math.max(480, layout.spineEndX - bandX)

    g.appendChild(
      svgEl('rect', {
        x: bandX,
        y: lane.y,
        width: bandWidth,
        height: lane.height,
        rx: 14,
        fill: lanePalette.tint,
        stroke: themeColors.laneBorder,
        'stroke-width': 1
      })
    )

    // Left color accent bar
    g.appendChild(
      svgEl('rect', {
        x: bandX,
        y: lane.y + 10,
        width: 4,
        height: Math.max(24, lane.height - 20),
        rx: 2,
        fill: lanePalette.stroke
      })
    )

    // Lane header badge on the left column
    const headerX = bandX + 16
    const headerY = lane.y + 16
    g.appendChild(
      svgEl('circle', {
        cx: headerX + 5,
        cy: headerY + 7,
        r: 4.5,
        fill: lanePalette.dot
      })
    )

    const botLabelText = lane.bots.length > 0 ? lane.bots.join(' / ') : lanePalette.label
    const title = svgEl('text', {
      x: headerX + 16,
      y: headerY + 11,
      fill: lanePalette.badgeText,
      'font-size': 12,
      'font-weight': 700,
      'font-family': 'var(--cv-font-sans)'
    })
    title.textContent = wrapSvgText(botLabelText, 14, 1)[0] ?? botLabelText
    g.appendChild(title)

    const sub = svgEl('text', {
      x: headerX + 16,
      y: headerY + 29,
      fill: themeColors.fgMuted,
      'font-size': 10.5,
      'font-weight': 500,
      'font-family': 'var(--cv-font-mono)'
    })
    sub.textContent = `${lanePalette.label} · ${lane.branchCount} 分支`
    g.appendChild(sub)

    return g
  }

  private buildMainSpineRail(
    layout: GraphLayout,
    themeColors: ReturnType<typeof getThemeColors>
  ): SVGGElement {
    const g = svgEl('g')
    const railX1 = layout.spineStartX - 24
    const railX2 = layout.spineEndX

    // Subtle full-span horizontal drafting guide behind the mainline spine
    g.appendChild(
      svgEl('line', {
        x1: railX1,
        y1: layout.mainSpineY,
        x2: railX2,
        y2: layout.mainSpineY,
        stroke: themeColors.spineRail,
        'stroke-width': 2,
        'stroke-dasharray': '5 6'
      })
    )

    // Left MAIN origin tag
    const tagW = 114
    const tagH = 28
    const tagX = railX1 + 12
    const tagY = layout.mainSpineY - tagH / 2
    g.appendChild(
      svgEl('rect', {
        x: tagX,
        y: tagY,
        width: tagW,
        height: tagH,
        rx: 7,
        fill: themeColors.spineBadgeBg
      })
    )
    const dot = svgEl('circle', {
      cx: tagX + 14,
      cy: layout.mainSpineY,
      r: 3.5,
      fill: '#2DD4BF'
    })
    g.appendChild(dot)

    const label = svgEl('text', {
      x: tagX + 25,
      y: layout.mainSpineY + 4,
      fill: themeColors.spineBadgeText,
      'font-size': 11,
      'font-weight': 700,
      'letter-spacing': '0.04em',
      'font-family': 'var(--cv-font-mono)'
    })
    label.textContent = 'MAIN 主线'
    g.appendChild(label)

    return g
  }

  private buildEdgeElement(
    edge: LayoutEdge,
    themeColors: ReturnType<typeof getThemeColors>,
    lineage: { activeMainIds: Set<string>; activeBranchIds: Set<string>; hasFocus: boolean }
  ): SVGGElement {
    const g = svgEl('g')
    const isSpine = edge.kind === 'spine'
    const lanePalette = edge.laneColor ? getLanePalette(edge.laneColor, this.theme) : null

    const isHighlighted =
      lineage.hasFocus &&
      (isSpine
        ? lineage.activeMainIds.has(edge.fromId) || lineage.activeMainIds.has(edge.toId)
        : Boolean(edge.branchId && lineage.activeBranchIds.has(edge.branchId)))

    const isDimmed = lineage.hasFocus && !isHighlighted

    const stroke = isSpine ? themeColors.spine : (lanePalette?.stroke ?? themeColors.spine)
    const strokeWidth = isSpine ? 2.6 : edge.kind === 'merge' ? 2.4 : 2.2

    const path = svgEl('path', {
      d: edge.path,
      class: `cv-edge${isHighlighted ? ' is-highlighted' : ''}${isDimmed ? ' is-dimmed' : ''}`,
      'data-edge-kind': edge.kind,
      'data-from-id': edge.fromId,
      'data-to-id': edge.toId,
      ...(edge.branchId ? { 'data-branch-id': edge.branchId } : {}),
      stroke,
      'stroke-width': strokeWidth,
      'stroke-linecap': 'round'
    })

    if (!isSpine && edge.status === 'draft') {
      path.setAttribute('stroke-dasharray', '6 5')
    } else if (!isSpine && edge.status === 'abandoned') {
      path.setAttribute('stroke-dasharray', '3 5')
      path.setAttribute('opacity', '0.5')
    }
    g.appendChild(path)

    // Fork / merge crisp anchor ports
    if (edge.kind === 'fork') {
      g.appendChild(
        svgEl('circle', {
          cx: edge.start.x,
          cy: edge.start.y,
          r: 4,
          fill: themeColors.cardBg,
          stroke,
          'stroke-width': 2.2
        })
      )
      g.appendChild(
        svgEl('circle', {
          cx: edge.end.x,
          cy: edge.end.y,
          r: 3.5,
          fill: stroke
        })
      )
    } else if (edge.kind === 'merge') {
      g.appendChild(
        svgEl('circle', {
          cx: edge.start.x,
          cy: edge.start.y,
          r: 3.5,
          fill: stroke
        })
      )
    }

    return g
  }

  private buildMainNodeElement(
    layout: MainNodeLayout,
    themeColors: ReturnType<typeof getThemeColors>,
    lineage: { activeMainIds: Set<string>; activeBranchIds: Set<string>; hasFocus: boolean }
  ): SVGGElement {
    const isSelected = this.selection?.kind === 'main' && this.selection.id === layout.id
    const isDimmed = lineage.hasFocus && !lineage.activeMainIds.has(layout.id)
    const isMerge = layout.node.kind === 'merge'

    const g = svgEl('g', {
      class: `cv-node${isDimmed ? ' is-dimmed' : ''}`,
      'data-node-kind': 'main',
      'data-node-id': layout.id
    })

    // Merge diamond marker positioned directly on the spine incoming port
    if (layout.mergeDiamond) {
      const { cx, cy, radius } = layout.mergeDiamond
      // Connector line from diamond right corner into merge card left edge
      g.appendChild(
        svgEl('line', {
          x1: cx + radius,
          y1: cy,
          x2: layout.x,
          y2: cy,
          stroke: themeColors.diamondStroke,
          'stroke-width': 2.4
        })
      )
      const diamondPts = `${cx},${cy - radius} ${cx + radius},${cy} ${cx},${cy + radius} ${cx - radius},${cy}`
      g.appendChild(
        svgEl('polygon', {
          points: diamondPts,
          fill: themeColors.diamondBg,
          stroke: isSelected ? themeColors.cardStrokeSelected : themeColors.diamondStroke,
          'stroke-width': isSelected ? 2.6 : 2.2
        })
      )
      const icon = svgEl('text', {
        x: cx,
        y: cy + 4.5,
        'text-anchor': 'middle',
        fill: themeColors.diamondIcon,
        'font-size': 13,
        'font-weight': 700,
        'font-family': 'var(--cv-font-sans)'
      })
      icon.textContent = '⤢'
      g.appendChild(icon)
    }

    // Selection halo
    if (isSelected) {
      g.appendChild(
        svgEl('rect', {
          x: layout.x - 4,
          y: layout.y - 4,
          width: layout.width + 8,
          height: layout.height + 8,
          rx: 15,
          fill: 'none',
          stroke: themeColors.cardStrokeSelected,
          'stroke-width': 2,
          opacity: 0.72
        })
      )
    }

    // Card surface
    const card = svgEl('rect', {
      class: 'cv-node-card',
      x: layout.x,
      y: layout.y,
      width: layout.width,
      height: layout.height,
      rx: 11,
      fill: isMerge ? themeColors.cardBgMerge : themeColors.cardBg,
      stroke: isSelected
        ? themeColors.cardStrokeSelected
        : isMerge
          ? themeColors.diamondStroke
          : themeColors.cardStroke,
      'stroke-width': isSelected ? 2 : isMerge ? 1.5 : 1.2
    })
    g.appendChild(card)

    // Architectural top hairline accent for goal/merge
    const topAccentColor =
      layout.node.kind === 'goal'
        ? themeColors.spine
        : layout.node.kind === 'merge'
          ? themeColors.diamondStroke
          : themeColors.fgSubtle
    g.appendChild(
      svgEl('rect', {
        x: layout.x + 12,
        y: layout.y,
        width: 44,
        height: 3,
        rx: 1.5,
        fill: topAccentColor
      })
    )

    // Kind pill
    const kindLabel = MAIN_NODE_KIND_LABELS[layout.node.kind]
    const pillBg = isMerge ? themeColors.mergedBg : themeColors.pillNeutralBg
    const pillFg = isMerge ? themeColors.mergedText : themeColors.pillNeutralText
    const pillWidth = kindLabel.length * 11 + 16
    g.appendChild(
      svgEl('rect', {
        x: layout.x + 14,
        y: layout.y + 12,
        width: pillWidth,
        height: 19,
        rx: 5,
        fill: pillBg
      })
    )
    const pillText = svgEl('text', {
      x: layout.x + 14 + pillWidth / 2,
      y: layout.y + 25,
      'text-anchor': 'middle',
      fill: pillFg,
      'font-size': 10,
      'font-weight': 700,
      'font-family': 'var(--cv-font-sans)'
    })
    pillText.textContent = kindLabel
    g.appendChild(pillText)

    // Right metadata chip (branch count or column index)
    const metaRight = svgEl('text', {
      x: layout.x + layout.width - 14,
      y: layout.y + 25,
      'text-anchor': 'end',
      fill: themeColors.fgMuted,
      'font-size': 10.5,
      'font-family': 'var(--cv-font-mono)'
    })
    metaRight.textContent =
      layout.childBranchCount > 0
        ? `⑂ ${layout.childBranchCount} 分支`
        : `#M${String(layout.columnIndex + 1).padStart(2, '0')}`
    g.appendChild(metaRight)

    // Title (up to 1 strong line, wrapped cleanly)
    const titleLines = wrapSvgText(layout.node.title, 24, 1)
    const titleEl = svgEl('text', {
      x: layout.x + 14,
      y: layout.y + 49,
      fill: themeColors.fg,
      'font-size': 13,
      'font-weight': 700,
      'font-family': 'var(--cv-font-sans)'
    })
    titleEl.textContent = titleLines[0] ?? layout.node.title
    g.appendChild(titleEl)

    // Summary (up to 2 lines)
    const summaryLines = wrapSvgText(layout.node.summary || '点击查看或编辑主线说明', 29, 2)
    summaryLines.forEach((line, idx) => {
      const t = svgEl('text', {
        x: layout.x + 14,
        y: layout.y + 68 + idx * 16,
        fill: themeColors.fgMuted,
        'font-size': 11,
        'font-family': 'var(--cv-font-sans)'
      })
      t.textContent = line
      g.appendChild(t)
    })

    // Spine left/right anchor dots
    if (!layout.mergeDiamond) {
      g.appendChild(
        svgEl('circle', {
          cx: layout.spinePortLeft.x,
          cy: layout.spinePortLeft.y,
          r: 3.5,
          fill: themeColors.spine
        })
      )
    }
    g.appendChild(
      svgEl('circle', {
        cx: layout.spinePortRight.x,
        cy: layout.spinePortRight.y,
        r: 3.5,
        fill: themeColors.spine
      })
    )

    return g
  }

  private buildBranchNodeElement(
    layout: BranchNodeLayout,
    themeColors: ReturnType<typeof getThemeColors>,
    lineage: { activeMainIds: Set<string>; activeBranchIds: Set<string>; hasFocus: boolean }
  ): SVGGElement {
    const branch = layout.branch
    const lanePalette = getLanePalette(layout.laneColor, this.theme)
    const isSelected = this.selection?.kind === 'branch' && this.selection.id === layout.id
    const isDimmed = lineage.hasFocus && !lineage.activeBranchIds.has(layout.id)
    const gateBadges = resolveBranchGateBadges(branch)

    const g = svgEl('g', {
      class: `cv-node${isDimmed ? ' is-dimmed' : ''}`,
      'data-node-kind': 'branch',
      'data-node-id': layout.id,
      'data-branch-status': branch.status,
      ...(gateBadges.primary ? { 'data-gate-status': gateBadges.primary.status } : {})
    })

    if (isSelected) {
      g.appendChild(
        svgEl('rect', {
          x: layout.x - 4,
          y: layout.y - 4,
          width: layout.width + 8,
          height: layout.height + 8,
          rx: 15,
          fill: 'none',
          stroke: lanePalette.stroke,
          'stroke-width': 2.2,
          opacity: 0.78
        })
      )
    }

    // Main branch card body
    g.appendChild(
      svgEl('rect', {
        class: 'cv-node-card',
        x: layout.x,
        y: layout.y,
        width: layout.width,
        height: layout.height,
        rx: 11,
        fill: themeColors.cardBg,
        stroke: isSelected ? lanePalette.stroke : themeColors.cardStroke,
        'stroke-width': isSelected ? 2 : 1.2
      })
    )

    // Left colored vertical stripe matching Bot swimlane
    g.appendChild(
      svgEl('rect', {
        x: layout.x,
        y: layout.y + 10,
        width: 4.5,
        height: layout.height - 20,
        rx: 2.25,
        fill: lanePalette.stroke
      })
    )

    // Top row: Bot pill on left, status badge on right
    const botText = wrapSvgText(branch.assigneeBot, 10, 1)[0] ?? branch.assigneeBot
    const botPillW = Math.max(54, Math.round(botText.length * 7.5 + 22))
    g.appendChild(
      svgEl('rect', {
        x: layout.x + 14,
        y: layout.y + 12,
        width: botPillW,
        height: 20,
        rx: 10,
        fill: lanePalette.badgeBg
      })
    )
    g.appendChild(
      svgEl('circle', {
        cx: layout.x + 23,
        cy: layout.y + 22,
        r: 3.2,
        fill: lanePalette.dot
      })
    )
    const botLabel = svgEl('text', {
      x: layout.x + 31,
      y: layout.y + 25.5,
      fill: lanePalette.badgeText,
      'font-size': 10.5,
      'font-weight': 700,
      'font-family': 'var(--cv-font-mono)'
    })
    botLabel.textContent = botText
    g.appendChild(botLabel)

    // Status pill with semantic styling
    const statusLabel = this.getStatusPillText(branch)
    const statusStyle = this.getStatusStyle(branch.status, themeColors)
    const statusPillW = Math.min(138, Math.max(66, Math.round(statusLabel.length * 8.2 + 24)))
    const statusX = layout.x + layout.width - 12 - statusPillW
    g.appendChild(
      svgEl('rect', {
        x: statusX,
        y: layout.y + 12,
        width: statusPillW,
        height: 20,
        rx: 10,
        fill: statusStyle.bg
      })
    )

    // Subtle pulsing indicator dot for active 'discussing' branches
    if (branch.status === 'discussing') {
      g.appendChild(
        svgEl('circle', {
          class: 'cv-pulse-ring',
          cx: statusX + 11,
          cy: layout.y + 22,
          r: 3.5,
          fill: statusStyle.fg
        })
      )
      g.appendChild(
        svgEl('circle', {
          cx: statusX + 11,
          cy: layout.y + 22,
          r: 3.2,
          fill: statusStyle.fg
        })
      )
    }

    const statusText = svgEl('text', {
      x: branch.status === 'discussing' ? statusX + 20 : statusX + statusPillW / 2,
      y: layout.y + 25.5,
      'text-anchor': branch.status === 'discussing' ? 'start' : 'middle',
      fill: statusStyle.fg,
      'font-size': 10,
      'font-weight': 700,
      'font-family': 'var(--cv-font-sans)'
    })
    statusText.textContent = statusLabel
    g.appendChild(statusText)

    // Branch title
    const titleLines = wrapSvgText(branch.title, 26, 1)
    const titleEl = svgEl('text', {
      x: layout.x + 15,
      y: layout.y + (gateBadges.hasGateBand ? 50 : 52),
      fill: themeColors.fg,
      'font-size': 13,
      'font-weight': 700,
      'font-family': 'var(--cv-font-sans)'
    })
    titleEl.textContent = titleLines[0] ?? branch.title
    g.appendChild(titleEl)

    // Question / locked conclusion preview:
    // Collapse to 1 clean line at y=68 when Gate/Strike badge band is active; keep 2 lines otherwise.
    const snippetSource = branch.decision?.conclusion || branch.question || '点击编辑分支议题'
    if (gateBadges.hasGateBand) {
      const snippetLine = wrapSvgText(snippetSource, 32, 1)[0] ?? ''
      if (snippetLine) {
        const t = svgEl('text', {
          x: layout.x + 15,
          y: layout.y + 68,
          fill: themeColors.fgMuted,
          'font-size': 11,
          'font-family': 'var(--cv-font-sans)'
        })
        t.textContent = snippetLine
        g.appendChild(t)
      }
      this.appendBranchGateBadgeBand(g, layout, gateBadges, themeColors)
    } else {
      const snippetLines = wrapSvgText(snippetSource, 32, 2)
      snippetLines.forEach((line, idx) => {
        const t = svgEl('text', {
          x: layout.x + 15,
          y: layout.y + 71 + idx * 15.5,
          fill: themeColors.fgMuted,
          'font-size': 11,
          'font-family': 'var(--cv-font-sans)'
        })
        t.textContent = line
        g.appendChild(t)
      })
    }

    // Footer separator hairline + metadata
    g.appendChild(
      svgEl('line', {
        x1: layout.x + 15,
        y1: layout.y + layout.height - 25,
        x2: layout.x + layout.width - 14,
        y2: layout.y + layout.height - 25,
        stroke: themeColors.laneBorder,
        'stroke-width': 1
      })
    )

    const replyInfo = svgEl('text', {
      x: layout.x + 15,
      y: layout.y + layout.height - 9,
      fill: themeColors.fgMuted,
      'font-size': 10,
      'font-family': 'var(--cv-font-mono)'
    })
    const footerSummary = formatBranchActivityFooter(branch)
    replyInfo.textContent = wrapSvgText(footerSummary, 29, 1)[0] ?? footerSummary
    g.appendChild(replyInfo)

    const rightHint = svgEl('text', {
      x: layout.x + layout.width - 14,
      y: layout.y + layout.height - 9,
      'text-anchor': 'end',
      fill: branch.decision ? themeColors.lockedText : themeColors.fgSubtle,
      'font-size': 10.5,
      'font-weight': branch.decision ? 700 : 500,
      'font-family': 'var(--cv-font-mono)'
    })
    rightHint.textContent = branch.decision
      ? `#${branch.decision.sealHash}`
      : branch.status === 'discussing'
        ? '待拍板 →'
        : '待派发'
    g.appendChild(rightHint)

    return g
  }

  private getGateToneStyle(
    tone: CanvasGateTone,
    themeColors: ReturnType<typeof getThemeColors>
  ): { bg: string; fg: string; border: string } {
    switch (tone) {
      case 'pass':
        return {
          bg: themeColors.gatePassBg,
          fg: themeColors.gatePassText,
          border: themeColors.gatePassBorder
        }
      case 'fail':
        return {
          bg: themeColors.gateFailBg,
          fg: themeColors.gateFailText,
          border: themeColors.gateFailBorder
        }
      case 'blocked':
        return {
          bg: themeColors.gateBlockedBg,
          fg: themeColors.gateBlockedText,
          border: themeColors.gateBlockedBorder
        }
      case 'skip':
      case 'idle':
      default:
        return {
          bg: themeColors.gateSkipBg,
          fg: themeColors.gateSkipText,
          border: themeColors.gateSkipBorder
        }
    }
  }

  private getTrackToneStyle(
    tone: CanvasTrackTone,
    themeColors: ReturnType<typeof getThemeColors>
  ): { bg: string; fg: string; border: string } {
    switch (tone) {
      case 'verified':
        return {
          bg: themeColors.trackVerifiedBg,
          fg: themeColors.trackVerifiedText,
          border: themeColors.trackVerifiedBorder
        }
      case 'oracle':
        return {
          bg: themeColors.trackOracleBg,
          fg: themeColors.trackOracleText,
          border: themeColors.trackOracleBorder
        }
      case 'blind':
      default:
        return {
          bg: themeColors.trackBlindBg,
          fg: themeColors.trackBlindText,
          border: themeColors.trackBlindBorder
        }
    }
  }

  private appendBranchGateBadgeBand(
    parent: SVGGElement,
    layout: BranchNodeLayout,
    badges: ResolvedBranchGateBadges,
    themeColors: ReturnType<typeof getThemeColors>
  ): void {
    const bandY = layout.y + 76
    const bandH = 18
    const leftX = layout.x + 15
    const rightEdge = layout.x + layout.width - 14
    const maxBandWidth = rightEdge - leftX
    const gap = 6
    const fontSize = 9.2

    const rightBadge = badges.track
    const leftBadge = badges.primary

    let rightW = 0
    if (rightBadge) {
      const measuredRight = measureBadgeTextWidth(rightBadge.label, fontSize) + 12
      rightW = Math.min(92, Math.max(52, measuredRight))
    }

    if (leftBadge) {
      const availLeftW = rightBadge ? Math.max(76, maxBandWidth - rightW - gap) : maxBandWidth
      const measuredLeft = measureBadgeTextWidth(leftBadge.label, fontSize) + 14
      const leftW = Math.min(availLeftW, Math.max(64, measuredLeft))
      const style = this.getGateToneStyle(leftBadge.tone, themeColors)

      const badgeG = svgEl('g', {
        class: `cv-gate-badge cv-gate-badge--${leftBadge.tone}`,
        'data-gate-status': leftBadge.status
      })
      badgeG.appendChild(
        svgEl('rect', {
          x: leftX,
          y: bandY,
          width: leftW,
          height: bandH,
          rx: 5,
          fill: style.bg,
          stroke: style.border,
          'stroke-width': 0.9
        })
      )
      const txt = svgEl('text', {
        x: leftX + leftW / 2,
        y: bandY + 12.2,
        'text-anchor': 'middle',
        fill: style.fg,
        'font-size': fontSize,
        'font-weight': 700,
        'font-family': 'var(--cv-font-mono)'
      })
      txt.textContent = truncateBadgeLabel(leftBadge.label, leftW - 10, fontSize)
      badgeG.appendChild(txt)
      parent.appendChild(badgeG)
    }

    if (rightBadge && rightW > 0) {
      const rx = rightEdge - rightW
      const style = this.getTrackToneStyle(rightBadge.tone, themeColors)
      const trackG = svgEl('g', {
        class: `cv-track-badge cv-track-badge--${rightBadge.tone}`,
        'data-review-track': rightBadge.track
      })
      trackG.appendChild(
        svgEl('rect', {
          x: rx,
          y: bandY,
          width: rightW,
          height: bandH,
          rx: 5,
          fill: style.bg,
          stroke: style.border,
          'stroke-width': 0.9
        })
      )
      const txt = svgEl('text', {
        x: rx + rightW / 2,
        y: bandY + 12.2,
        'text-anchor': 'middle',
        fill: style.fg,
        'font-size': fontSize,
        'font-weight': 650,
        'font-family': 'var(--cv-font-sans)'
      })
      txt.textContent = truncateBadgeLabel(rightBadge.label, rightW - 8, fontSize)
      trackG.appendChild(txt)
      parent.appendChild(trackG)
    }
  }

  private getStatusPillText(branch: BranchNodeLayout['branch']): string {
    switch (branch.status) {
      case 'locked':
        return '🔒 已拍板锁死'
      case 'merged':
        return '⤢ 已合回主线'
      case 'discussing':
        return '深聊中'
      case 'abandoned':
        return '已搁置'
      case 'draft':
      default:
        return BRANCH_STATUS_LABELS.draft
    }
  }

  private getStatusStyle(
    status: BranchNodeLayout['branch']['status'],
    themeColors: ReturnType<typeof getThemeColors>
  ): { bg: string; fg: string } {
    switch (status) {
      case 'locked':
        return { bg: themeColors.lockedBg, fg: themeColors.lockedText }
      case 'merged':
        return { bg: themeColors.mergedBg, fg: themeColors.mergedText }
      case 'discussing':
        return { bg: themeColors.discussingBg, fg: themeColors.discussingText }
      case 'abandoned':
        return { bg: themeColors.abandonedBg, fg: themeColors.abandonedText }
      case 'draft':
      default:
        return { bg: themeColors.pillNeutralBg, fg: themeColors.pillNeutralText }
    }
  }

  public dispose(): void {
    this.stage.removeEventListener('pointerdown', this.handlePointerDown)
    this.stage.removeEventListener('pointermove', this.handlePointerMove)
    this.stage.removeEventListener('pointerup', this.handlePointerUp)
    this.stage.removeEventListener('pointercancel', this.handlePointerUp)
    this.stage.removeEventListener('wheel', this.handleWheel)
    this.world.removeEventListener('click', this.handleWorldClick)
    this.world.removeEventListener('dblclick', this.handleWorldDblClick)
    this.world.removeEventListener('pointerover', this.handleWorldPointerOver)
    this.world.removeEventListener('pointerout', this.handleWorldPointerOut)
    this.resizeObserver?.disconnect()
    this.resizeObserver = null
  }
}

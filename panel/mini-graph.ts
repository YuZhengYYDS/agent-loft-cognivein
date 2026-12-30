/**
 * CogniVein (智脉) Sidebar Panel — Compact SVG Mini-Graph layout & safe SVG DOM renderer.
 * Designed for 320–420px right-sidebar width with deterministic geometry, smooth Bezier curves,
 * color-coded Bot fork lanes, lock badges, merge diamonds, and zero unsafe innerHTML.
 */

import { deriveBranchGateSummary, truncateText } from './state.ts'
import {
  BRANCH_STATUS_META,
  GATE_STATUS_META,
  MAIN_NODE_KIND_META,
  type BranchNode,
  type BranchStatus,
  type CogniVeinSandbox,
  type GateStatus,
  type LaneColor,
  type MainNodeKind,
  type SelectedGraphItem,
  type StrikeCount
} from './types.ts'

const SVG_NS = 'http://www.w3.org/2000/svg'

export interface MiniGraphMainNode {
  id: string
  kind: MainNodeKind
  title: string
  x: number
  y: number
  labelX: number
  maxLabelChars: number
  index: number
  mergedFromBranchId?: string
}

export interface MiniGraphBranchNode {
  id: string
  parentMainNodeId: string
  mergedMainNodeId?: string
  title: string
  assigneeBot: string
  status: BranchStatus
  laneColor: LaneColor
  laneIndex: number
  x: number
  y: number
  labelX: number
  maxLabelChars: number
  hasLock: boolean
  isMerged: boolean
  sealHash?: string
  gateStatus: GateStatus
  strikeCount: StrikeCount
  isHalted: boolean
}

export interface MiniGraphSpineSegment {
  fromId: string
  toId: string
  x1: number
  y1: number
  x2: number
  y2: number
}

export interface MiniGraphForkEdge {
  branchId: string
  fromMainId: string
  d: string
  laneColor: LaneColor
  status: BranchStatus
}

export interface MiniGraphMergeEdge {
  branchId: string
  toMainId: string
  d: string
  laneColor: LaneColor
}

export interface MiniGraphLayout {
  width: number
  height: number
  spineX: number
  laneBaseX: number
  laneStepX: number
  rowGap: number
  mainNodes: MiniGraphMainNode[]
  branches: MiniGraphBranchNode[]
  spineSegments: MiniGraphSpineSegment[]
  forkEdges: MiniGraphForkEdge[]
  mergeEdges: MiniGraphMergeEdge[]
}

export interface MiniGraphLayoutOptions {
  width?: number
  rowGap?: number
}

function cubicVerticalCurve(x1: number, y1: number, x2: number, y2: number): string {
  const dy = y2 - y1
  const c1y = Math.round(y1 + dy * 0.48)
  const c2y = Math.round(y1 + dy * 0.56)
  return `M ${x1} ${y1} C ${x1} ${c1y}, ${x2} ${c2y}, ${x2} ${y2}`
}

function estimateMaxLabelChars(width: number, labelX: number, reserveRight: number): number {
  const availPx = Math.max(48, width - labelX - reserveRight)
  // Average CJK + Latin mixed character width at 11px font size
  return Math.max(6, Math.floor(availPx / 9.5))
}

/**
 * Computes a deterministic, collision-free compact DAG layout for a sandbox.
 * Every main node and branch node receives a unique row (y) so labels and nodes never collide.
 */
export function computeMiniGraphLayout(
  sandbox: CogniVeinSandbox | null,
  options: MiniGraphLayoutOptions = {}
): MiniGraphLayout {
  const width = Math.max(260, Math.round(options.width ?? 336))
  const rowGap = Math.max(34, Math.round(options.rowGap ?? 40))
  const spineX = 24
  const laneBaseX = 52
  const topPad = 24
  const bottomPad = 24

  if (!sandbox || (sandbox.mainNodes.length === 0 && sandbox.branches.length === 0)) {
    return {
      width,
      height: 84,
      spineX,
      laneBaseX,
      laneStepX: 22,
      rowGap,
      mainNodes: [],
      branches: [],
      spineSegments: [],
      forkEdges: [],
      mergeEdges: []
    }
  }

  const mainNodesRaw = sandbox.mainNodes
  const mainIndexById = new Map<string, number>()
  mainNodesRaw.forEach((node, idx) => {
    mainIndexById.set(node.id, idx)
  })

  // Group branches under their parent main node (falling back to first main node if orphaned)
  const fallbackMainId = mainNodesRaw[0]?.id ?? ''
  const branchesByParent = new Map<string, BranchNode[]>()
  for (const branch of sandbox.branches) {
    const parentId = mainIndexById.has(branch.parentMainNodeId)
      ? branch.parentMainNodeId
      : fallbackMainId
    const bucket = branchesByParent.get(parentId)
    if (bucket) {
      bucket.push(branch)
    } else {
      branchesByParent.set(parentId, [branch])
    }
  }

  // Deterministic ordering within each parent group (createdAt asc, then id asc)
  for (const bucket of branchesByParent.values()) {
    bucket.sort((a, b) => {
      if (a.createdAt !== b.createdAt) return a.createdAt - b.createdAt
      return a.id.localeCompare(b.id)
    })
  }

  // Build ordered visual rows: each MainNode followed by branches forked from it.
  // If there are branches with no mainNodes at all, list those branches directly.
  type RowEntry =
    | { kind: 'main'; mainIdx: number; id: string }
    | { kind: 'branch'; branch: BranchNode; resolvedParentId: string }

  const rows: RowEntry[] = []
  if (mainNodesRaw.length === 0) {
    const sorted = sandbox.branches.slice().sort((a, b) => a.createdAt - b.createdAt)
    for (const branch of sorted) {
      rows.push({ kind: 'branch', branch, resolvedParentId: branch.parentMainNodeId })
    }
  } else {
    mainNodesRaw.forEach((node, mainIdx) => {
      rows.push({ kind: 'main', mainIdx, id: node.id })
      const children = branchesByParent.get(node.id)
      if (children) {
        for (const branch of children) {
          rows.push({ kind: 'branch', branch, resolvedParentId: node.id })
        }
      }
    })
  }

  // Map main node IDs and branch IDs to their row indices
  const mainRowIndex = new Map<string, number>()
  const branchRowIndex = new Map<string, number>()
  rows.forEach((row, idx) => {
    if (row.kind === 'main') {
      mainRowIndex.set(row.id, idx)
    } else {
      branchRowIndex.set(row.branch.id, idx)
    }
  })

  // Assign parallel lanes greedily based on vertical span [parentRow, endRow]
  const branchSpans: {
    branchId: string
    startRow: number
    endRow: number
  }[] = []

  for (const row of rows) {
    if (row.kind !== 'branch') continue
    const bRow = branchRowIndex.get(row.branch.id) ?? 0
    const pRow = mainRowIndex.get(row.resolvedParentId) ?? bRow
    const mRow =
      row.branch.mergedMainNodeId && mainRowIndex.has(row.branch.mergedMainNodeId)
        ? (mainRowIndex.get(row.branch.mergedMainNodeId) ?? bRow)
        : bRow
    const startRow = Math.min(pRow, bRow)
    const endRow = Math.max(bRow, mRow)
    branchSpans.push({ branchId: row.branch.id, startRow, endRow })
  }

  // Greedy interval coloring -> deterministic laneIndex (0-based)
  const laneOccupiedUntil: number[] = []
  const branchLaneMap = new Map<string, number>()
  for (const span of branchSpans) {
    let assigned = -1
    for (let lane = 0; lane < laneOccupiedUntil.length; lane += 1) {
      if (laneOccupiedUntil[lane] < span.startRow) {
        assigned = lane
        laneOccupiedUntil[lane] = span.endRow
        break
      }
    }
    if (assigned === -1) {
      assigned = laneOccupiedUntil.length
      laneOccupiedUntil.push(span.endRow)
    }
    branchLaneMap.set(span.branchId, assigned)
  }

  const maxLanes = Math.max(1, laneOccupiedUntil.length)
  // Keep lane columns compact so labels always have generous horizontal room at 320px width
  const maxLaneRailRight = Math.min(width - 160, 146)
  const rawStep = maxLanes <= 1 ? 22 : Math.floor((maxLaneRailRight - laneBaseX) / (maxLanes - 1))
  const laneStepX = Math.max(14, Math.min(24, rawStep))

  const laneXFor = (laneIndex: number): number => {
    const cappedLane = Math.min(laneIndex, Math.max(0, maxLanes - 1))
    return laneBaseX + cappedLane * laneStepX
  }

  // For each row, compute the rightmost crossing lane X so labels never collide with passing curves
  const rowMaxCrossingX = Array.from({ length: rows.length }, () => spineX)
  for (const span of branchSpans) {
    const lx = laneXFor(branchLaneMap.get(span.branchId) ?? 0)
    for (let r = span.startRow + 1; r < span.endRow; r += 1) {
      if (lx > rowMaxCrossingX[r]) {
        rowMaxCrossingX[r] = lx
      }
    }
  }

  const mainNodes: MiniGraphMainNode[] = []
  const mainPosById = new Map<string, { x: number; y: number }>()
  const branches: MiniGraphBranchNode[] = []
  const branchPosById = new Map<string, { x: number; y: number; laneColor: LaneColor }>()

  rows.forEach((row, rowIdx) => {
    const y = topPad + rowIdx * rowGap
    if (row.kind === 'main') {
      const node = mainNodesRaw[row.mainIdx]
      const labelX = Math.max(spineX + 18, rowMaxCrossingX[rowIdx] + 16)
      const mainItem: MiniGraphMainNode = {
        id: node.id,
        kind: node.kind,
        title: node.title,
        x: spineX,
        y,
        labelX,
        maxLabelChars: estimateMaxLabelChars(width, labelX, 16),
        index: row.mainIdx,
        mergedFromBranchId: node.mergedFromBranchId
      }
      mainNodes.push(mainItem)
      mainPosById.set(node.id, { x: spineX, y })
    } else {
      const branch = row.branch
      const laneIndex = branchLaneMap.get(branch.id) ?? 0
      const x = laneXFor(laneIndex)
      const labelX = Math.max(x + 16, rowMaxCrossingX[rowIdx] + 16)
      const gateSummary = deriveBranchGateSummary(branch)
      const branchItem: MiniGraphBranchNode = {
        id: branch.id,
        parentMainNodeId: row.resolvedParentId,
        mergedMainNodeId: branch.mergedMainNodeId,
        title: branch.title,
        assigneeBot: branch.assigneeBot,
        status: branch.status,
        laneColor: branch.laneColor,
        laneIndex,
        x,
        y,
        labelX,
        maxLabelChars: estimateMaxLabelChars(width, labelX, 58),
        hasLock: branch.status === 'locked' || Boolean(branch.decision),
        isMerged: branch.status === 'merged',
        sealHash: branch.decision?.sealHash,
        gateStatus: gateSummary.gateStatus,
        strikeCount: gateSummary.strikeCount,
        isHalted: gateSummary.isHalted
      }
      branches.push(branchItem)
      branchPosById.set(branch.id, { x, y, laneColor: branch.laneColor })
    }
  })

  // Mainline spine segments connecting consecutive main nodes
  const spineSegments: MiniGraphSpineSegment[] = []
  for (let i = 0; i < mainNodes.length - 1; i += 1) {
    const from = mainNodes[i]
    const to = mainNodes[i + 1]
    spineSegments.push({
      fromId: from.id,
      toId: to.id,
      x1: from.x,
      y1: from.y,
      x2: to.x,
      y2: to.y
    })
  }

  // Smooth cubic Bezier fork & merge edges
  const forkEdges: MiniGraphForkEdge[] = []
  const mergeEdges: MiniGraphMergeEdge[] = []

  for (const branch of branches) {
    const parentPos = mainPosById.get(branch.parentMainNodeId)
    if (parentPos) {
      forkEdges.push({
        branchId: branch.id,
        fromMainId: branch.parentMainNodeId,
        d: cubicVerticalCurve(parentPos.x, parentPos.y, branch.x, branch.y),
        laneColor: branch.laneColor,
        status: branch.status
      })
    }

    if (branch.mergedMainNodeId) {
      const targetPos = mainPosById.get(branch.mergedMainNodeId)
      if (targetPos) {
        mergeEdges.push({
          branchId: branch.id,
          toMainId: branch.mergedMainNodeId,
          d: cubicVerticalCurve(branch.x, branch.y, targetPos.x, targetPos.y),
          laneColor: branch.laneColor
        })
      }
    }
  }

  const height = Math.max(84, topPad + Math.max(0, rows.length - 1) * rowGap + bottomPad)

  return {
    width,
    height,
    spineX,
    laneBaseX,
    laneStepX,
    rowGap,
    mainNodes,
    branches,
    spineSegments,
    forkEdges,
    mergeEdges
  }
}

/* -------------------------------------------------------------------------- */
/*  Safe SVG DOM Renderer (Zero innerHTML; 100% createElementNS + textContent)*/
/* -------------------------------------------------------------------------- */

function svgEl<K extends keyof SVGElementTagNameMap>(
  doc: Document,
  tag: K,
  attrs?: Record<string, string | number>
): SVGElementTagNameMap[K] {
  const el = doc.createElementNS(SVG_NS, tag)
  if (attrs) {
    for (const [k, v] of Object.entries(attrs)) {
      el.setAttribute(k, String(v))
    }
  }
  return el
}

function laneStrokeVar(laneColor: LaneColor): string {
  return `var(--cv-lane-${laneColor})`
}

function laneSoftVar(laneColor: LaneColor): string {
  return `var(--cv-lane-${laneColor}-soft)`
}

export interface RenderMiniGraphOptions {
  selectedItem: SelectedGraphItem
  onSelect?: (item: SelectedGraphItem) => void
  readOnly?: boolean
}

export function renderMiniGraphSvg(
  doc: Document,
  layout: MiniGraphLayout,
  options: RenderMiniGraphOptions
): SVGSVGElement {
  const svg = svgEl(doc, 'svg', {
    class: 'cv-minigraph-svg',
    viewBox: `0 0 ${layout.width} ${layout.height}`,
    width: layout.width,
    height: layout.height,
    role: 'img',
    'aria-label': '智脉可视化迷你分支图'
  })

  // Subtle architectural spine rail backdrop
  if (layout.mainNodes.length > 0) {
    const first = layout.mainNodes[0]
    const last = layout.mainNodes[layout.mainNodes.length - 1]
    svg.appendChild(
      svgEl(doc, 'line', {
        class: 'cv-mg-spine-backdrop',
        x1: layout.spineX,
        y1: Math.max(8, first.y - 12),
        x2: layout.spineX,
        y2: Math.min(layout.height - 8, last.y + 12)
      })
    )
  }

  // Layer 1: Mainline spine segments
  const spineGroup = svgEl(doc, 'g', { class: 'cv-mg-layer-spine' })
  for (const seg of layout.spineSegments) {
    spineGroup.appendChild(
      svgEl(doc, 'line', {
        class: 'cv-mg-spine',
        x1: seg.x1,
        y1: seg.y1,
        x2: seg.x2,
        y2: seg.y2
      })
    )
  }
  svg.appendChild(spineGroup)

  // Layer 2: Fork & Merge cubic Bezier curves
  const edgeGroup = svgEl(doc, 'g', { class: 'cv-mg-layer-edges' })
  for (const edge of layout.forkEdges) {
    const isDashed = edge.status === 'draft' || edge.status === 'abandoned'
    const path = svgEl(doc, 'path', {
      class: `cv-mg-edge cv-mg-edge-fork cv-mg-status-${edge.status}`,
      d: edge.d,
      stroke: laneStrokeVar(edge.laneColor),
      fill: 'none',
      'data-branch-id': edge.branchId
    })
    if (isDashed) {
      path.setAttribute('stroke-dasharray', '4 3')
    }
    edgeGroup.appendChild(path)
  }

  for (const edge of layout.mergeEdges) {
    edgeGroup.appendChild(
      svgEl(doc, 'path', {
        class: 'cv-mg-edge cv-mg-edge-merge',
        d: edge.d,
        stroke: laneStrokeVar(edge.laneColor),
        fill: 'none',
        'data-branch-id': edge.branchId,
        'data-to-main': edge.toMainId
      })
    )
  }
  svg.appendChild(edgeGroup)

  // Helper to attach click + keyboard selection
  const attachSelection = (group: SVGGElement, item: SelectedGraphItem, ariaLabel: string) => {
    group.setAttribute('aria-label', ariaLabel)
    if (!options.onSelect) return
    group.setAttribute('role', 'button')
    group.setAttribute('tabindex', '0')
    group.addEventListener('click', () => {
      options.onSelect?.(item)
    })
    group.addEventListener('keydown', (evt) => {
      const key = (evt as KeyboardEvent).key
      if (key === 'Enter' || key === ' ') {
        evt.preventDefault()
        options.onSelect?.(item)
      }
    })
  }

  // Layer 3: Mainline nodes
  const mainGroup = svgEl(doc, 'g', { class: 'cv-mg-layer-main' })
  for (const node of layout.mainNodes) {
    const isSelected = options.selectedItem?.kind === 'main' && options.selectedItem.id === node.id
    const g = svgEl(doc, 'g', {
      class: `cv-mg-node cv-mg-main cv-mg-kind-${node.kind}${isSelected ? ' is-selected' : ''}`,
      'data-node-kind': 'main',
      'data-node-id': node.id
    })

    // Row hit area & subtle selection highlight
    g.appendChild(
      svgEl(doc, 'rect', {
        class: `cv-mg-row-hit${isSelected ? ' is-selected' : ''}`,
        x: 4,
        y: node.y - Math.floor(layout.rowGap / 2) + 2,
        width: layout.width - 8,
        height: layout.rowGap - 4,
        rx: 6
      })
    )

    if (isSelected) {
      g.appendChild(
        svgEl(doc, 'circle', {
          class: 'cv-mg-select-ring',
          cx: node.x,
          cy: node.y,
          r: 11
        })
      )
    }

    if (node.kind === 'merge') {
      // Merge diamond (⤢)
      g.appendChild(
        svgEl(doc, 'rect', {
          class: 'cv-mg-merge-diamond',
          x: node.x - 6,
          y: node.y - 6,
          width: 12,
          height: 12,
          rx: 2,
          transform: `rotate(45 ${node.x} ${node.y})`
        })
      )
      const glyph = svgEl(doc, 'text', {
        class: 'cv-mg-merge-glyph',
        x: node.x,
        y: node.y + 3.5,
        'text-anchor': 'middle'
      })
      glyph.textContent = '⤢'
      g.appendChild(glyph)
    } else if (node.kind === 'goal') {
      g.appendChild(
        svgEl(doc, 'circle', {
          class: 'cv-mg-goal-outer',
          cx: node.x,
          cy: node.y,
          r: 7.5
        })
      )
      g.appendChild(
        svgEl(doc, 'circle', {
          class: 'cv-mg-goal-inner',
          cx: node.x,
          cy: node.y,
          r: 3.5
        })
      )
    } else if (node.kind === 'note') {
      g.appendChild(
        svgEl(doc, 'rect', {
          class: 'cv-mg-note-box',
          x: node.x - 5,
          y: node.y - 5,
          width: 10,
          height: 10,
          rx: 2.5
        })
      )
    } else {
      g.appendChild(
        svgEl(doc, 'circle', {
          class: 'cv-mg-milestone-dot',
          cx: node.x,
          cy: node.y,
          r: 5.5
        })
      )
    }

    const label = svgEl(doc, 'text', {
      class: `cv-mg-label cv-mg-label-main${node.kind === 'merge' ? ' is-merge' : ''}`,
      x: node.labelX,
      y: node.y + 4
    })
    const prefix = node.kind === 'merge' ? '⤢ ' : node.kind === 'goal' ? '◎ ' : ''
    label.textContent = `${prefix}${truncateText(node.title, node.maxLabelChars)}`
    g.appendChild(label)

    const tooltip = svgEl(doc, 'title')
    tooltip.textContent = `${MAIN_NODE_KIND_META[node.kind].label}：${node.title}`
    g.appendChild(tooltip)

    attachSelection(
      g,
      { kind: 'main', id: node.id },
      `${MAIN_NODE_KIND_META[node.kind].label} ${node.title}`
    )
    mainGroup.appendChild(g)
  }
  svg.appendChild(mainGroup)

  // Layer 4: Branch nodes
  const branchGroup = svgEl(doc, 'g', { class: 'cv-mg-layer-branches' })
  for (const branch of layout.branches) {
    const isSelected =
      options.selectedItem?.kind === 'branch' && options.selectedItem.id === branch.id
    const colorStroke = laneStrokeVar(branch.laneColor)
    const colorSoft = laneSoftVar(branch.laneColor)

    const g = svgEl(doc, 'g', {
      class: `cv-mg-node cv-mg-branch cv-mg-status-${branch.status} cv-mg-gate-${branch.gateStatus}${isSelected ? ' is-selected' : ''}`,
      'data-node-kind': 'branch',
      'data-node-id': branch.id,
      'data-status': branch.status,
      'data-lane-color': branch.laneColor,
      'data-gate-status': branch.gateStatus,
      'data-strike-count': branch.strikeCount
    })

    g.appendChild(
      svgEl(doc, 'rect', {
        class: `cv-mg-row-hit${isSelected ? ' is-selected' : ''}`,
        x: 4,
        y: branch.y - Math.floor(layout.rowGap / 2) + 2,
        width: layout.width - 8,
        height: layout.rowGap - 4,
        rx: 6
      })
    )

    if (isSelected) {
      g.appendChild(
        svgEl(doc, 'circle', {
          class: 'cv-mg-select-ring',
          cx: branch.x,
          cy: branch.y,
          r: 10.5
        })
      )
    }

    // Active discussion pulse halo
    if (branch.status === 'discussing') {
      g.appendChild(
        svgEl(doc, 'circle', {
          class: 'cv-mg-pulse-ring',
          cx: branch.x,
          cy: branch.y,
          r: 9,
          stroke: colorStroke,
          fill: colorSoft
        })
      )
    }

    // Branch dot
    g.appendChild(
      svgEl(doc, 'circle', {
        class: 'cv-mg-branch-dot',
        cx: branch.x,
        cy: branch.y,
        r: 5.5,
        fill: branch.status === 'draft' ? 'var(--loft-card)' : colorStroke,
        stroke: colorStroke,
        'stroke-width': 2
      })
    )

    // Gate status indicator badge dot on branch node (PASS / FAIL / BLOCKED)
    if (branch.gateStatus !== 'idle') {
      g.appendChild(
        svgEl(doc, 'circle', {
          class: `cv-mg-gate-dot cv-mg-gate-dot-${branch.gateStatus}`,
          cx: branch.x + 5.5,
          cy: branch.y - 5.5,
          r: 2.8,
          'data-testid': `mg-gate-dot-${branch.id}`
        })
      )
    }

    // Branch title + bot caption
    const titleText = svgEl(doc, 'text', {
      class: 'cv-mg-label cv-mg-label-branch',
      x: branch.labelX,
      y: branch.y + 3.5
    })
    titleText.textContent = truncateText(branch.title, branch.maxLabelChars)
    g.appendChild(titleText)

    // Right-aligned compact status / Gate / Bot badge
    const badgeText = branch.isHalted
      ? '⛔ 熔断 3/3'
      : branch.gateStatus === 'blocked' && branch.status !== 'merged'
        ? '⚠ 门禁受阻'
        : branch.gateStatus === 'fail' && branch.status !== 'merged'
          ? `✕ S${Math.max(1, branch.strikeCount)}/3`
          : branch.status === 'locked'
            ? '🔒 待合入'
            : branch.status === 'merged'
              ? '⤢ 已合入'
              : branch.gateStatus === 'pass'
                ? `✓ @${truncateText(branch.assigneeBot, 6)}`
                : `@${truncateText(branch.assigneeBot, 7)}`
    const badgeToneClass =
      branch.isHalted || (branch.gateStatus === 'blocked' && branch.status !== 'merged')
        ? 'cv-mg-badge-blocked'
        : branch.gateStatus === 'fail' && branch.status !== 'merged'
          ? 'cv-mg-badge-fail'
          : branch.gateStatus === 'pass' && branch.status !== 'locked' && branch.status !== 'merged'
            ? 'cv-mg-badge-pass'
            : `cv-mg-badge-${branch.status}`
    const badge = svgEl(doc, 'text', {
      class: `cv-mg-badge-text ${badgeToneClass}`,
      x: layout.width - 10,
      y: branch.y + 3.5,
      'text-anchor': 'end'
    })
    badge.textContent = badgeText
    g.appendChild(badge)

    const gateStatusLabel = branch.isHalted
      ? 'Strike 3 · 熔断挂起'
      : GATE_STATUS_META[branch.gateStatus].label
    const gateTooltip =
      branch.gateStatus !== 'idle'
        ? ` · ${gateStatusLabel}${branch.strikeCount > 0 ? ` (Strike ${branch.strikeCount}/3)` : ''}`
        : ''
    const tooltip = svgEl(doc, 'title')
    tooltip.textContent = `${branch.title} · @${branch.assigneeBot} · ${BRANCH_STATUS_META[branch.status].label}${gateTooltip}${branch.sealHash ? ` (#${branch.sealHash})` : ''}`
    g.appendChild(tooltip)

    attachSelection(
      g,
      { kind: 'branch', id: branch.id },
      `分叉 ${branch.title} ${BRANCH_STATUS_META[branch.status].label}`
    )
    branchGroup.appendChild(g)
  }
  svg.appendChild(branchGroup)

  return svg
}

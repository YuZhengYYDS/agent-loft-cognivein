/**
 * Deterministic, overlap-free horizontal Git-branching DAG layout engine.
 * - Horizontal mainline spine running left-to-right
 * - Up to 6 color-coded Bot swimlanes stacked cleanly above and below mainline
 * - Sub-track interval collision avoidance inside every swimlane
 * - Smooth SVG cubic Bezier fork & merge curves aligned to exact node/diamond anchors
 */

import {
  LANE_COLORS,
  type BranchNode,
  type CogniVeinDocument,
  type LaneColor,
  type MainNode,
  type ViewportTransform
} from './types.ts'

export interface Rect {
  x: number
  y: number
  width: number
  height: number
}

export interface Point {
  x: number
  y: number
}

export interface MainNodeLayout extends Rect {
  id: string
  node: MainNode
  columnIndex: number
  spinePortLeft: Point
  spinePortRight: Point
  forkPortTop: Point
  forkPortBottom: Point
  /** Present when node.kind === 'merge' */
  mergeDiamond?: {
    cx: number
    cy: number
    radius: number
  }
  childBranchCount: number
}

export interface BranchNodeLayout extends Rect {
  id: string
  branch: BranchNode
  laneColor: LaneColor
  laneSide: 'above' | 'below'
  subTrack: number
  inPort: Point
  outPort: Point
}

export interface SwimlaneLayout {
  laneColor: LaneColor
  side: 'above' | 'below'
  bandOrder: number
  y: number
  height: number
  subTrackCount: number
  bots: string[]
  branchCount: number
}

export interface LayoutEdge {
  id: string
  kind: 'spine' | 'fork' | 'merge'
  fromId: string
  toId: string
  laneColor?: LaneColor
  branchId?: string
  status?: BranchNode['status']
  start: Point
  end: Point
  cp1: Point
  cp2: Point
  path: string
}

export interface GraphLayout {
  mainSpineY: number
  spineStartX: number
  spineEndX: number
  mainNodes: MainNodeLayout[]
  branchNodes: BranchNodeLayout[]
  lanes: SwimlaneLayout[]
  edges: LayoutEdge[]
  bounds: Rect
}

export const LAYOUT_CONSTANTS = {
  PADDING_X: 60,
  PADDING_Y: 56,
  LANE_HEADER_WIDTH: 142,
  MAIN_NODE_WIDTH: 244,
  MAIN_NODE_HEIGHT: 104,
  MERGE_NODE_WIDTH: 240,
  MERGE_NODE_HEIGHT: 104,
  MERGE_DIAMOND_RADIUS: 15,
  MERGE_DIAMOND_OFFSET: 26,
  MAIN_COL_GAP: 64,
  BRANCH_NODE_WIDTH: 268,
  BRANCH_NODE_HEIGHT: 124,
  BRANCH_FORK_LEAD_X: 84,
  BRANCH_MERGE_TAIL_X: 74,
  MAIN_BAND_HALF_HEIGHT: 80,
  LANE_GAP: 18,
  LANE_PADDING_Y: 18,
  SUBTRACK_GAP: 22,
  MIN_BRANCH_GAP_X: 36
} as const

function fmt(n: number): string {
  return Number.isFinite(n) ? Number(n.toFixed(2)).toString() : '0'
}

function buildCubicBezierPath(start: Point, cp1: Point, cp2: Point, end: Point): string {
  return `M ${fmt(start.x)} ${fmt(start.y)} C ${fmt(cp1.x)} ${fmt(cp1.y)}, ${fmt(cp2.x)} ${fmt(cp2.y)}, ${fmt(end.x)} ${fmt(end.y)}`
}

function buildLinePath(start: Point, end: Point): string {
  return `M ${fmt(start.x)} ${fmt(start.y)} L ${fmt(end.x)} ${fmt(end.y)}`
}

/**
 * Checks whether two axis-aligned rectangles overlap strictly (with optional clearance padding).
 */
export function rectsOverlap(a: Rect, b: Rect, clearance = 0): boolean {
  return !(
    a.x + a.width + clearance <= b.x ||
    b.x + b.width + clearance <= a.x ||
    a.y + a.height + clearance <= b.y ||
    b.y + b.height + clearance <= a.y
  )
}

interface LaneAssignment {
  laneColor: LaneColor
  side: 'above' | 'below'
  bandOrder: number
  branches: BranchNode[]
  bots: string[]
}

/**
 * Computes a complete deterministic, overlap-free layout for a CogniVeinDocument.
 */
export function computeGraphLayout(doc: CogniVeinDocument): GraphLayout {
  const C = LAYOUT_CONSTANTS
  const mainNodes = doc.mainNodes
  const branches = doc.branches

  if (mainNodes.length === 0 && branches.length === 0) {
    return {
      mainSpineY: C.PADDING_Y + C.MAIN_BAND_HALF_HEIGHT,
      spineStartX: C.PADDING_X,
      spineEndX: C.PADDING_X + 360,
      mainNodes: [],
      branchNodes: [],
      lanes: [],
      edges: [],
      bounds: {
        x: 0,
        y: 0,
        width: C.PADDING_X * 2 + 360,
        height: (C.PADDING_Y + C.MAIN_BAND_HALF_HEIGHT) * 2
      }
    }
  }

  // 1. Index mainline nodes and collect branch relationships
  const mainIndexById = new Map<string, number>()
  mainNodes.forEach((node, idx) => mainIndexById.set(node.id, idx))

  const branchesMergedIntoMain = new Map<string, BranchNode[]>()
  const childBranchCounts = new Map<string, number>()

  for (const branch of branches) {
    childBranchCounts.set(
      branch.parentMainNodeId,
      (childBranchCounts.get(branch.parentMainNodeId) ?? 0) + 1
    )
    if (branch.mergedMainNodeId && mainIndexById.has(branch.mergedMainNodeId)) {
      const list = branchesMergedIntoMain.get(branch.mergedMainNodeId) ?? []
      list.push(branch)
      branchesMergedIntoMain.set(branch.mergedMainNodeId, list)
    }
  }
  // Also link merge nodes that declare mergedFromBranchId if branch.mergedMainNodeId wasn't set
  const branchById = new Map(branches.map((b) => [b.id, b]))
  for (const node of mainNodes) {
    if (node.kind === 'merge' && node.mergedFromBranchId) {
      const src = branchById.get(node.mergedFromBranchId)
      if (src) {
        const list = branchesMergedIntoMain.get(node.id) ?? []
        if (!list.some((b) => b.id === src.id)) {
          list.push(src)
          branchesMergedIntoMain.set(node.id, list)
        }
      }
    }
  }

  // 2. Compute horizontal X coordinates for mainline nodes (left-to-right),
  //    guaranteeing that any merge node sits comfortably to the right of its merged branch(es).
  const mainStartX = C.PADDING_X + C.LANE_HEADER_WIDTH + 28
  const mainNodeX = new Map<string, number>()
  const mainNodeWidth = new Map<string, number>()
  const branchInitialX = new Map<string, number>()

  let cursorX = mainStartX
  for (let i = 0; i < mainNodes.length; i += 1) {
    const node = mainNodes[i]
    const width = node.kind === 'merge' ? C.MERGE_NODE_WIDTH : C.MAIN_NODE_WIDTH
    const extraLeftForDiamond =
      node.kind === 'merge' ? C.MERGE_DIAMOND_OFFSET + C.MERGE_DIAMOND_RADIUS : 0

    let proposedX = i === 0 ? cursorX : cursorX + C.MAIN_COL_GAP + extraLeftForDiamond

    // Ensure every branch merging into this node has already been placed with enough tail curve room
    const incomingBranches = branchesMergedIntoMain.get(node.id) ?? []
    for (const srcBranch of incomingBranches) {
      const parentX = mainNodeX.get(srcBranch.parentMainNodeId)
      const parentW = mainNodeWidth.get(srcBranch.parentMainNodeId) ?? C.MAIN_NODE_WIDTH
      if (parentX !== undefined) {
        const minBranchX = parentX + parentW * 0.55 + C.BRANCH_FORK_LEAD_X
        const requiredMergeX =
          minBranchX + C.BRANCH_NODE_WIDTH + C.BRANCH_MERGE_TAIL_X + extraLeftForDiamond
        if (requiredMergeX > proposedX) {
          proposedX = requiredMergeX
        }
      }
    }

    mainNodeX.set(node.id, proposedX)
    mainNodeWidth.set(node.id, width)
    cursorX = proposedX + width
  }

  // 3. Assign active color swimlanes cleanly alternating above & below mainline
  const colorOrder: LaneColor[] = []
  const branchesByColor = new Map<LaneColor, BranchNode[]>()
  for (const branch of branches) {
    if (!branchesByColor.has(branch.laneColor)) {
      branchesByColor.set(branch.laneColor, [])
      colorOrder.push(branch.laneColor)
    }
    branchesByColor.get(branch.laneColor)!.push(branch)
  }
  // Keep deterministic canonical ordering if multiple lanes exist, preserving first-appearance stability
  // while falling back to LANE_COLORS order only when needed
  const laneAssignments: LaneAssignment[] = colorOrder.map((laneColor, idx) => {
    const side: 'above' | 'below' = idx % 2 === 0 ? 'above' : 'below'
    const bandOrder = Math.floor(idx / 2) + 1
    const laneBranches = branchesByColor.get(laneColor) ?? []
    const bots = Array.from(new Set(laneBranches.map((b) => b.assigneeBot)))
    return {
      laneColor,
      side,
      bandOrder,
      branches: laneBranches,
      bots
    }
  })

  // 4. Compute preliminary horizontal X for every branch & assign collision-free sub-tracks inside each lane
  for (const branch of branches) {
    const parentX = mainNodeX.get(branch.parentMainNodeId)
    const parentW = mainNodeWidth.get(branch.parentMainNodeId) ?? C.MAIN_NODE_WIDTH
    const baseBranchX =
      parentX !== undefined ? parentX + parentW * 0.55 + C.BRANCH_FORK_LEAD_X : mainStartX + 120

    let targetX = baseBranchX
    const mergeTargetId =
      branch.mergedMainNodeId && mainNodeX.has(branch.mergedMainNodeId)
        ? branch.mergedMainNodeId
        : mainNodes.find((n) => n.kind === 'merge' && n.mergedFromBranchId === branch.id)?.id

    if (mergeTargetId) {
      const mergeX = mainNodeX.get(mergeTargetId)!
      const mergeDiamondX = mergeX - C.MERGE_DIAMOND_OFFSET
      const maxX = mergeDiamondX - C.BRANCH_MERGE_TAIL_X - C.BRANCH_NODE_WIDTH
      const idealCenterX = (baseBranchX + Math.max(baseBranchX, maxX)) / 2
      targetX = Math.max(baseBranchX, Math.min(idealCenterX, maxX))
    }

    branchInitialX.set(branch.id, targetX)
  }

  // Assign sub-tracks per lane using greedy interval packing (strictly overlap-free)
  const branchSubTrack = new Map<string, number>()
  const laneSubTrackCount = new Map<LaneColor, number>()

  for (const lane of laneAssignments) {
    const sorted = [...lane.branches].sort((a, b) => {
      const xa = branchInitialX.get(a.id) ?? 0
      const xb = branchInitialX.get(b.id) ?? 0
      if (xa !== xb) return xa - xb
      if (a.createdAt !== b.createdAt) return a.createdAt - b.createdAt
      return a.id.localeCompare(b.id)
    })

    // Each sub-track stores the rightmost occupied X coordinate
    const trackRightEdges: number[] = []
    for (const branch of sorted) {
      const x = branchInitialX.get(branch.id) ?? mainStartX
      let assigned = -1
      for (let t = 0; t < trackRightEdges.length; t += 1) {
        if (x >= trackRightEdges[t] + C.MIN_BRANCH_GAP_X) {
          assigned = t
          trackRightEdges[t] = x + C.BRANCH_NODE_WIDTH
          break
        }
      }
      if (assigned === -1) {
        assigned = trackRightEdges.length
        trackRightEdges.push(x + C.BRANCH_NODE_WIDTH)
      }
      branchSubTrack.set(branch.id, assigned)
    }
    laneSubTrackCount.set(lane.laneColor, Math.max(1, trackRightEdges.length))
  }

  // 5. Compute vertical band geometry:
  //    Above lanes stacked from top down to mainline; below lanes stacked from mainline down.
  const aboveLanes = laneAssignments
    .filter((l) => l.side === 'above')
    .sort((a, b) => b.bandOrder - a.bandOrder) // furthest from mainline at top
  const belowLanes = laneAssignments
    .filter((l) => l.side === 'below')
    .sort((a, b) => a.bandOrder - b.bandOrder) // closest to mainline first

  const computeLaneHeight = (laneColor: LaneColor): number => {
    const tracks = laneSubTrackCount.get(laneColor) ?? 1
    return C.LANE_PADDING_Y * 2 + tracks * C.BRANCH_NODE_HEIGHT + (tracks - 1) * C.SUBTRACK_GAP
  }

  const swimlaneLayouts: SwimlaneLayout[] = []
  const laneLayoutByColor = new Map<LaneColor, SwimlaneLayout>()

  let cursorY = C.PADDING_Y
  for (const lane of aboveLanes) {
    const height = computeLaneHeight(lane.laneColor)
    const layout: SwimlaneLayout = {
      laneColor: lane.laneColor,
      side: 'above',
      bandOrder: lane.bandOrder,
      y: cursorY,
      height,
      subTrackCount: laneSubTrackCount.get(lane.laneColor) ?? 1,
      bots: lane.bots,
      branchCount: lane.branches.length
    }
    swimlaneLayouts.push(layout)
    laneLayoutByColor.set(lane.laneColor, layout)
    cursorY += height + C.LANE_GAP
  }

  const mainSpineY = cursorY + C.MAIN_BAND_HALF_HEIGHT
  cursorY = mainSpineY + C.MAIN_BAND_HALF_HEIGHT + (belowLanes.length > 0 ? C.LANE_GAP : 0)

  for (const lane of belowLanes) {
    const height = computeLaneHeight(lane.laneColor)
    const layout: SwimlaneLayout = {
      laneColor: lane.laneColor,
      side: 'below',
      bandOrder: lane.bandOrder,
      y: cursorY,
      height,
      subTrackCount: laneSubTrackCount.get(lane.laneColor) ?? 1,
      bots: lane.bots,
      branchCount: lane.branches.length
    }
    swimlaneLayouts.push(layout)
    laneLayoutByColor.set(lane.laneColor, layout)
    cursorY += height + C.LANE_GAP
  }

  const totalHeight = Math.max(
    mainSpineY + C.MAIN_BAND_HALF_HEIGHT + C.PADDING_Y,
    cursorY - (belowLanes.length > 0 ? C.LANE_GAP : 0) + C.PADDING_Y
  )

  // 6. Finalize MainNodeLayout objects
  const mainNodeLayouts: MainNodeLayout[] = mainNodes.map((node, idx) => {
    const x = mainNodeX.get(node.id) ?? mainStartX
    const width = mainNodeWidth.get(node.id) ?? C.MAIN_NODE_WIDTH
    const height = node.kind === 'merge' ? C.MERGE_NODE_HEIGHT : C.MAIN_NODE_HEIGHT
    const y = mainSpineY - height / 2
    const mergeDiamond =
      node.kind === 'merge'
        ? {
            cx: x - C.MERGE_DIAMOND_OFFSET,
            cy: mainSpineY,
            radius: C.MERGE_DIAMOND_RADIUS
          }
        : undefined

    return {
      id: node.id,
      node,
      columnIndex: idx,
      x,
      y,
      width,
      height,
      spinePortLeft: mergeDiamond
        ? { x: mergeDiamond.cx - mergeDiamond.radius, y: mainSpineY }
        : { x, y: mainSpineY },
      spinePortRight: { x: x + width, y: mainSpineY },
      forkPortTop: { x: x + width * 0.55, y },
      forkPortBottom: { x: x + width * 0.55, y: y + height },
      mergeDiamond,
      childBranchCount: childBranchCounts.get(node.id) ?? 0
    }
  })

  const mainLayoutById = new Map(mainNodeLayouts.map((m) => [m.id, m]))

  // 7. Finalize BranchNodeLayout objects
  const branchNodeLayouts: BranchNodeLayout[] = branches.map((branch) => {
    const laneLayout = laneLayoutByColor.get(branch.laneColor)!
    const subTrack = branchSubTrack.get(branch.id) ?? 0
    const x = branchInitialX.get(branch.id) ?? mainStartX + 120
    const width = C.BRANCH_NODE_WIDTH
    const height = C.BRANCH_NODE_HEIGHT

    // For 'above' lanes, subTrack 0 sits closest to the mainline (bottom of lane band);
    // for 'below' lanes, subTrack 0 sits closest to the mainline (top of lane band).
    const y =
      laneLayout.side === 'above'
        ? laneLayout.y +
          laneLayout.height -
          C.LANE_PADDING_Y -
          height -
          subTrack * (height + C.SUBTRACK_GAP)
        : laneLayout.y + C.LANE_PADDING_Y + subTrack * (height + C.SUBTRACK_GAP)

    return {
      id: branch.id,
      branch,
      laneColor: branch.laneColor,
      laneSide: laneLayout.side,
      subTrack,
      x,
      y,
      width,
      height,
      inPort: { x, y: y + height / 2 },
      outPort: { x: x + width, y: y + height / 2 }
    }
  })

  const branchLayoutById = new Map(branchNodeLayouts.map((b) => [b.id, b]))

  // 8. Build edges: mainline spine + cubic Bezier forks + cubic Bezier merges
  const edges: LayoutEdge[] = []

  for (let i = 0; i < mainNodeLayouts.length - 1; i += 1) {
    const from = mainNodeLayouts[i]
    const to = mainNodeLayouts[i + 1]
    const start = from.spinePortRight
    const end = to.spinePortLeft
    const midX = (start.x + end.x) / 2
    edges.push({
      id: `edge_spine_${from.id}_${to.id}`,
      kind: 'spine',
      fromId: from.id,
      toId: to.id,
      start,
      end,
      cp1: { x: midX, y: start.y },
      cp2: { x: midX, y: end.y },
      path: buildLinePath(start, end)
    })
  }

  for (const bLayout of branchNodeLayouts) {
    const parent = mainLayoutById.get(bLayout.branch.parentMainNodeId)
    if (parent) {
      const start = bLayout.laneSide === 'above' ? parent.forkPortTop : parent.forkPortBottom
      const end = bLayout.inPort
      const dx = Math.max(48, Math.abs(end.x - start.x))
      const dy = end.y - start.y
      const cp1: Point = {
        x: start.x + dx * 0.14,
        y: start.y + dy * 0.72
      }
      const cp2: Point = {
        x: end.x - dx * 0.56,
        y: end.y
      }
      edges.push({
        id: `edge_fork_${parent.id}_${bLayout.id}`,
        kind: 'fork',
        fromId: parent.id,
        toId: bLayout.id,
        laneColor: bLayout.laneColor,
        branchId: bLayout.id,
        status: bLayout.branch.status,
        start,
        end,
        cp1,
        cp2,
        path: buildCubicBezierPath(start, cp1, cp2, end)
      })
    }

    const mergeNodeId =
      bLayout.branch.mergedMainNodeId && mainLayoutById.has(bLayout.branch.mergedMainNodeId)
        ? bLayout.branch.mergedMainNodeId
        : mainNodeLayouts.find(
            (m) => m.node.kind === 'merge' && m.node.mergedFromBranchId === bLayout.id
          )?.id

    if (mergeNodeId) {
      const target = mainLayoutById.get(mergeNodeId)!
      const start = bLayout.outPort
      const end: Point = target.mergeDiamond
        ? {
            x: target.mergeDiamond.cx,
            y:
              bLayout.laneSide === 'above'
                ? target.mergeDiamond.cy - target.mergeDiamond.radius
                : target.mergeDiamond.cy + target.mergeDiamond.radius
          }
        : {
            x: target.x,
            y: mainSpineY
          }
      const dx = Math.max(48, Math.abs(end.x - start.x))
      const dy = end.y - start.y
      const cp1: Point = {
        x: start.x + dx * 0.56,
        y: start.y
      }
      const cp2: Point = {
        x: end.x - dx * 0.14,
        y: end.y - dy * 0.72
      }
      edges.push({
        id: `edge_merge_${bLayout.id}_${target.id}`,
        kind: 'merge',
        fromId: bLayout.id,
        toId: target.id,
        laneColor: bLayout.laneColor,
        branchId: bLayout.id,
        status: bLayout.branch.status,
        start,
        end,
        cp1,
        cp2,
        path: buildCubicBezierPath(start, cp1, cp2, end)
      })
    }
  }

  // 9. Compute overall content bounds & full spine span
  let maxX = mainStartX + 360
  for (const m of mainNodeLayouts) {
    maxX = Math.max(maxX, m.x + m.width)
  }
  for (const b of branchNodeLayouts) {
    maxX = Math.max(maxX, b.x + b.width)
  }

  const spineStartX = C.PADDING_X
  const spineEndX = maxX + C.PADDING_X

  // Ensure canonical order of swimlanes from top to bottom
  swimlaneLayouts.sort((a, b) => a.y - b.y)

  // Suppress unused variable warning for branchLayoutById while keeping clean map lookup available
  void branchLayoutById
  void LANE_COLORS

  return {
    mainSpineY,
    spineStartX,
    spineEndX,
    mainNodes: mainNodeLayouts,
    branchNodes: branchNodeLayouts,
    lanes: swimlaneLayouts,
    edges,
    bounds: {
      x: 0,
      y: 0,
      width: spineEndX + 24,
      height: totalHeight
    }
  }
}

export interface FitViewportOptions {
  bounds: Rect
  viewportWidth: number
  viewportHeight: number
  padding?: number
  minScale?: number
  maxScale?: number
}

/**
 * Computes a centered pan+zoom transform that fits the DAG cleanly inside any viewport size.
 */
export function computeFitViewport(options: FitViewportOptions): ViewportTransform {
  const padding = options.padding ?? 44
  const minScale = options.minScale ?? 0.35
  const maxScale = options.maxScale ?? 1.12

  const vw =
    Number.isFinite(options.viewportWidth) && options.viewportWidth > 0
      ? options.viewportWidth
      : 1200
  const vh =
    Number.isFinite(options.viewportHeight) && options.viewportHeight > 0
      ? options.viewportHeight
      : 720
  const bw =
    Number.isFinite(options.bounds.width) && options.bounds.width > 0 ? options.bounds.width : 0
  const bh =
    Number.isFinite(options.bounds.height) && options.bounds.height > 0 ? options.bounds.height : 0

  if (bw <= 0 || bh <= 0) {
    return { x: 0, y: 0, scale: 1 }
  }

  const availW = Math.max(120, vw - padding * 2)
  const availH = Math.max(120, vh - padding * 2)
  const rawScale = Math.min(availW / bw, availH / bh)
  const scale = Math.max(minScale, Math.min(maxScale, rawScale))

  const scaledW = bw * scale
  const scaledH = bh * scale
  const x = (vw - scaledW) / 2 - options.bounds.x * scale
  const y = (vh - scaledH) / 2 - options.bounds.y * scale

  return {
    x: Number(x.toFixed(2)),
    y: Number(y.toFixed(2)),
    scale: Number(scale.toFixed(4))
  }
}

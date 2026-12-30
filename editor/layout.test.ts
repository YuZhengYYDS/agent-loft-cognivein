import { assert, describe, test } from 'agent-loft/testing'
import { computeFitViewport, computeGraphLayout, LAYOUT_CONSTANTS, rectsOverlap } from './layout.ts'
import {
  computeSealHash,
  createDefaultStarterDocument,
  formatBranchActivityFooter,
  LANE_COLORS,
  type BranchNode,
  type CogniVeinDocument,
  type MainNode
} from './types.ts'

function buildSixLaneStressDoc(): CogniVeinDocument {
  const now = 1_760_100_000_000
  const mainNodes: MainNode[] = [
    {
      id: 'm1',
      kind: 'goal',
      title: '顶层架构目标',
      summary: '统一插件运行时与可视化协作体验',
      createdAt: now,
      updatedAt: now
    },
    {
      id: 'm2',
      kind: 'milestone',
      title: '核心接口冻结',
      summary: '确定 6 条并行泳道与协议边界',
      createdAt: now + 1000,
      updatedAt: now + 1000
    },
    {
      id: 'm3',
      kind: 'merge',
      title: '⤢ 合入：青脉与靛脉结论',
      summary: '完成首轮并行探索合入',
      mergedFromBranchId: 'b_teal_1',
      createdAt: now + 2000,
      updatedAt: now + 2000
    },
    {
      id: 'm4',
      kind: 'merge',
      title: '⤢ 合入：翠脉性能拍板',
      summary: '完成第二轮合入',
      mergedFromBranchId: 'b_emerald_1',
      createdAt: now + 3000,
      updatedAt: now + 3000
    },
    {
      id: 'm5',
      kind: 'milestone',
      title: '全量回归验收',
      summary: '最终发布准备',
      createdAt: now + 4000,
      updatedAt: now + 4000
    }
  ]

  const bots = ['Sol6.2', 'Helium', 'Carbon', 'Hydrogen', 'neon4', 'Atlas']
  const branches: BranchNode[] = LANE_COLORS.map((color, idx) => ({
    id: `b_${color}_1`,
    parentMainNodeId: idx < 2 ? 'm2' : idx < 4 ? 'm3' : 'm4',
    mergedMainNodeId: color === 'teal' ? 'm3' : color === 'emerald' ? 'm4' : undefined,
    title: `泳道分支 ${idx + 1} (${color})`,
    question: `验证 ${color} 泳道无碰撞排布`,
    assigneeBot: bots[idx],
    laneColor: color,
    status:
      color === 'teal' || color === 'emerald' ? 'merged' : idx % 2 === 0 ? 'locked' : 'discussing',
    contextBrief: '# brief',
    replies: [],
    decision:
      color === 'teal' || color === 'emerald' || idx % 2 === 0
        ? {
            conclusion: `结论 ${idx + 1}`,
            constraints: ['零重叠'],
            rejectedOptions: [],
            lockedBy: '架构师',
            lockedAt: now + 1500 + idx * 100,
            sealHash: computeSealHash(`b_${color}_1`, `结论 ${idx + 1}`, ['零重叠'])
          }
        : undefined,
    createdAt: now + 1100 + idx * 50,
    updatedAt: now + 1500 + idx * 50
  }))

  // Add second overlapping-X branches into the same swimlanes to exercise sub-track packing
  branches.push(
    {
      id: 'b_teal_2',
      parentMainNodeId: 'm2',
      title: '同泳道并行子分支 A',
      question: '验证青脉泳道多分支自动分配子轨道',
      assigneeBot: 'Sol6.2',
      laneColor: 'teal',
      status: 'discussing',
      contextBrief: '# subtrack A',
      replies: [],
      createdAt: now + 1250,
      updatedAt: now + 1250
    },
    {
      id: 'b_indigo_2',
      parentMainNodeId: 'm2',
      title: '同泳道并行子分支 B',
      question: '验证靛脉泳道多分支自动分配子轨道',
      assigneeBot: 'Helium',
      laneColor: 'indigo',
      status: 'draft',
      contextBrief: '# subtrack B',
      replies: [],
      createdAt: now + 1260,
      updatedAt: now + 1260
    }
  )

  return {
    schemaVersion: 1,
    id: 'sb_stress_6lanes',
    title: '6 色泳道与多轮并行压力测试',
    goal: '验证确定性无碰撞布局',
    status: 'active',
    tags: ['test'],
    mainNodes,
    branches,
    createdAt: now,
    updatedAt: now + 5000
  }
}

describe('editor/layout — deterministic horizontal Git-branching DAG layout', () => {
  test('produces identical deterministic output across repeated calls', () => {
    const doc = createDefaultStarterDocument(1_760_000_000_000)
    const first = computeGraphLayout(doc)
    const second = computeGraphLayout(doc)
    assert.deepEqual(first, second)
  })

  test('guarantees zero overlapping bounding boxes across mainline + 6-color swimlanes + multi-track forks', () => {
    const doc = buildSixLaneStressDoc()
    const layout = computeGraphLayout(doc)

    assert.equal(layout.lanes.length, 6)
    const aboveLanes = layout.lanes.filter((l) => l.side === 'above')
    const belowLanes = layout.lanes.filter((l) => l.side === 'below')
    assert.equal(aboveLanes.length, 3)
    assert.equal(belowLanes.length, 3)

    // Verify sub-track expansion happened for teal & indigo
    const tealLane = layout.lanes.find((l) => l.laneColor === 'teal')!
    const indigoLane = layout.lanes.find((l) => l.laneColor === 'indigo')!
    assert.ok(tealLane.subTrackCount >= 2)
    assert.ok(indigoLane.subTrackCount >= 2)

    // Verify pairwise zero overlap across EVERY main node and branch node card
    const allRects = [
      ...layout.mainNodes.map((m) => ({
        id: m.id,
        x: m.x,
        y: m.y,
        width: m.width,
        height: m.height
      })),
      ...layout.branchNodes.map((b) => ({
        id: b.id,
        x: b.x,
        y: b.y,
        width: b.width,
        height: b.height
      }))
    ]

    for (let i = 0; i < allRects.length; i += 1) {
      for (let j = i + 1; j < allRects.length; j += 1) {
        assert.equal(
          rectsOverlap(allRects[i], allRects[j], 0),
          false,
          `Expected zero overlap between ${allRects[i].id} and ${allRects[j].id}`
        )
      }
    }

    // Verify swimlane bands themselves do not overlap each other or mainline cards
    for (let i = 0; i < layout.lanes.length; i += 1) {
      for (let j = i + 1; j < layout.lanes.length; j += 1) {
        const a = { x: 0, y: layout.lanes[i].y, width: 1000, height: layout.lanes[i].height }
        const b = { x: 0, y: layout.lanes[j].y, width: 1000, height: layout.lanes[j].height }
        assert.equal(rectsOverlap(a, b, 0), false, 'Swimlane bands must not overlap')
      }
    }
  })

  test('produces finite Bezier edges with exact node & merge-diamond anchor alignment', () => {
    const doc = buildSixLaneStressDoc()
    const layout = computeGraphLayout(doc)

    const mainById = new Map(layout.mainNodes.map((m) => [m.id, m]))
    const branchById = new Map(layout.branchNodes.map((b) => [b.id, b]))

    const forkEdges = layout.edges.filter((e) => e.kind === 'fork')
    const mergeEdges = layout.edges.filter((e) => e.kind === 'merge')
    const spineEdges = layout.edges.filter((e) => e.kind === 'spine')

    assert.equal(spineEdges.length, doc.mainNodes.length - 1)
    assert.equal(forkEdges.length, doc.branches.length)
    assert.equal(mergeEdges.length, 2)

    for (const edge of layout.edges) {
      for (const pt of [edge.start, edge.end, edge.cp1, edge.cp2]) {
        assert.equal(Number.isFinite(pt.x), true)
        assert.equal(Number.isFinite(pt.y), true)
      }
      assert.equal(edge.path.includes('NaN'), false)
      assert.equal(edge.path.includes('Infinity'), false)
    }

    for (const edge of forkEdges) {
      const parent = mainById.get(edge.fromId)!
      const branch = branchById.get(edge.toId)!
      const expectedStart = branch.laneSide === 'above' ? parent.forkPortTop : parent.forkPortBottom
      assert.deepEqual(edge.start, expectedStart)
      assert.deepEqual(edge.end, branch.inPort)
      assert.match(edge.path, /^M .+ C .+, .+, .+$/)
    }

    for (const edge of mergeEdges) {
      const branch = branchById.get(edge.fromId)!
      const mergeNode = mainById.get(edge.toId)!
      assert.ok(mergeNode.mergeDiamond, 'Merge target node must carry a merge diamond')
      assert.equal(mergeNode.mergeDiamond.cy, layout.mainSpineY)
      assert.deepEqual(edge.start, branch.outPort)
      assert.equal(edge.end.x, mergeNode.mergeDiamond.cx)
      assert.ok(
        mergeNode.mergeDiamond.cx > branch.outPort.x,
        'Merge diamond must sit strictly to the right of source branch card'
      )
    }
  })

  test('computes valid fit-to-viewport transform including empty graph edge case', () => {
    const emptyDoc: CogniVeinDocument = {
      schemaVersion: 1,
      id: 'sb_empty',
      title: '空沙盘',
      goal: '',
      status: 'active',
      tags: [],
      mainNodes: [],
      branches: [],
      createdAt: 1,
      updatedAt: 1
    }
    const emptyLayout = computeGraphLayout(emptyDoc)
    assert.equal(emptyLayout.mainNodes.length, 0)
    assert.equal(emptyLayout.branchNodes.length, 0)
    assert.equal(emptyLayout.edges.length, 0)

    const emptyFit = computeFitViewport({
      bounds: { x: 0, y: 0, width: 0, height: 0 },
      viewportWidth: 1280,
      viewportHeight: 800
    })
    assert.deepEqual(emptyFit, { x: 0, y: 0, scale: 1 })

    const starterLayout = computeGraphLayout(createDefaultStarterDocument(1_760_000_000_000))
    const fit = computeFitViewport({
      bounds: starterLayout.bounds,
      viewportWidth: 1440,
      viewportHeight: 900,
      padding: 40
    })
    assert.equal(Number.isFinite(fit.x), true)
    assert.equal(Number.isFinite(fit.y), true)
    assert.ok(fit.scale >= 0.35 && fit.scale <= 1.12)
  })

  test('starter document carries concrete workLog, artifacts, and multi-turn replies for every branch', () => {
    const doc = createDefaultStarterDocument(1_760_000_000_000)
    assert.ok(doc.branches.length >= 3)
    for (const branch of doc.branches) {
      assert.ok((branch.workLog?.length ?? 0) >= 3, `${branch.id} needs >= 3 workLog items`)
      assert.ok((branch.artifacts?.length ?? 0) >= 2, `${branch.id} needs >= 2 artifacts`)
      assert.ok(branch.replies.length >= 3, `${branch.id} needs >= 3 multi-turn replies`)
      const footer = formatBranchActivityFooter(branch)
      assert.ok(footer.includes('任务') && footer.includes('产出') && footer.includes('轮'))
    }
  })

  test('preserves exact 268x124 branch card geometry, zero overlaps, and Bezier anchor alignment with v0.3.0 gate-bearing branches', () => {
    assert.equal(LAYOUT_CONSTANTS.BRANCH_NODE_WIDTH, 268)
    assert.equal(LAYOUT_CONSTANTS.BRANCH_NODE_HEIGHT, 124)

    const doc = buildSixLaneStressDoc()
    const now = 1_760_100_005_000

    // Populate diverse v0.3.0 gateReport / strikeState / auditBrief across parallel swimlanes & sub-tracks
    doc.branches.forEach((b, idx) => {
      if (idx % 4 === 0) {
        b.gateReport = {
          version: '0.3',
          status: 'pass',
          oxlintStatus: 'pass',
          riskLevel: 'low',
          reviewTrack: 'oracle_direct',
          riskReasons: [],
          targetPath: '.',
          commitSha: `aaaa000${idx}`,
          changedFilesCount: 2,
          durationMs: 35,
          checkedAt: now,
          checks: [],
          violations: [],
          totalViolations: 0
        }
        b.strikeState = { count: 0, phase: 'ok', lastUpdatedAt: now, history: [] }
      } else if (idx % 4 === 1) {
        b.gateReport = {
          version: '0.3',
          status: 'fail',
          oxlintStatus: 'fail',
          riskLevel: 'high',
          reviewTrack: 'cold_start_blind',
          riskReasons: ['Oxlint error'],
          targetPath: '.',
          commitSha: `bbbb000${idx}`,
          changedFilesCount: 5,
          durationMs: 48,
          checkedAt: now,
          checks: [],
          violations: [],
          totalViolations: 2
        }
        b.strikeState = { count: 2, phase: 'strike_2_escalate', lastUpdatedAt: now, history: [] }
      } else if (idx % 4 === 2) {
        b.gateReport = {
          version: '0.3',
          status: 'blocked',
          oxlintStatus: 'fail',
          riskLevel: 'high',
          reviewTrack: 'cold_start_blind',
          riskReasons: ['Strike 3 halted'],
          targetPath: '.',
          commitSha: `cccc000${idx}`,
          changedFilesCount: 9,
          durationMs: 65,
          checkedAt: now,
          checks: [],
          violations: [],
          totalViolations: 5
        }
        b.strikeState = {
          count: 3,
          phase: 'strike_3_halted',
          haltedReason: '3 consecutive failures',
          lastUpdatedAt: now,
          history: []
        }
      }
      // idx % 4 === 3 intentionally kept gate-less (legacy 2-line branch)
    })

    const layout = computeGraphLayout(doc)
    assert.equal(layout.lanes.length, 6)
    for (const bNode of layout.branchNodes) {
      assert.equal(bNode.width, 268, `${bNode.id} width must stay 268`)
      assert.equal(bNode.height, 124, `${bNode.id} height must stay 124`)
      assert.equal(bNode.inPort.x, bNode.x)
      assert.equal(bNode.inPort.y, bNode.y + 62)
      assert.equal(bNode.outPort.x, bNode.x + 268)
      assert.equal(bNode.outPort.y, bNode.y + 62)
    }

    const allRects = [
      ...layout.mainNodes.map((m) => ({
        id: m.id,
        x: m.x,
        y: m.y,
        width: m.width,
        height: m.height
      })),
      ...layout.branchNodes.map((b) => ({
        id: b.id,
        x: b.x,
        y: b.y,
        width: b.width,
        height: b.height
      }))
    ]
    for (let i = 0; i < allRects.length; i += 1) {
      for (let j = i + 1; j < allRects.length; j += 1) {
        assert.equal(
          rectsOverlap(allRects[i], allRects[j], 0),
          false,
          `Zero overlap required between ${allRects[i].id} and ${allRects[j].id}`
        )
      }
    }

    const forkEdges = layout.edges.filter((e) => e.kind === 'fork')
    assert.equal(forkEdges.length, doc.branches.length)
    for (const edge of forkEdges) {
      assert.match(edge.path, /^M .+ C .+, .+, .+$/)
      assert.equal(edge.path.includes('NaN'), false)
    }
  })
})

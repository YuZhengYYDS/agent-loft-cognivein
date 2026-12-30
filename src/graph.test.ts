import { assert, test } from 'agent-loft/testing'
import {
  addArtifact,
  addNode,
  addReply,
  addWorkItem,
  archiveSandbox,
  compileContextBrief,
  compileMergeDigest,
  counts,
  createSandbox,
  exportArchiveMarkdown,
  exportMarkdown,
  forkBranch,
  forkFromArchive,
  lockBranch,
  mergeBranch,
  mergeDocuments,
  migrateLegacyStarterSandbox,
  reopenBranch,
  sealHash,
  syncDocument,
  toggleWorkItem,
  validateDocument,
  validateStore,
  welcome
} from './graph'
import type { AuditBriefRecord, BranchStrikeState, GateReport } from './types'

function setup() {
  const sandbox = createSandbox({
    title: '离线优先',
    goal: '保障弱网可用',
    mainBot: '总指挥',
    tags: ['端侧']
  })
  const milestone = addNode(sandbox, {
    kind: 'milestone',
    title: '存储',
    summary: '选定数据结构',
    refs: ['ADR-1']
  })
  const input = {
    parentMainNodeId: milestone.id,
    title: '缓存',
    question: '如何失效？',
    assigneeBot: 'Sol6.2'
  }
  const branch = forkBranch(sandbox, input)
  return { sandbox, milestone, input, branch }
}

const decision = {
  conclusion: '使用版本号',
  constraints: ['事务一致', '可离线'],
  rejectedOptions: ['定时清理']
}

test('brief ends at the fork point, carries locked and merged constraints, excludes raw replies', () => {
  const { sandbox, input, branch } = setup()
  addReply(sandbox, branch, 'A', '多轮噪声', 'manual')
  lockBranch(sandbox, branch, decision)
  mergeBranch(sandbox, branch)
  const second = forkBranch(sandbox, { ...input, title: '重试' })
  lockBranch(sandbox, second, { conclusion: '指数退避' })
  addNode(sandbox, { kind: 'note', title: '将来事件', summary: '后续再谈' })
  const brief = compileContextBrief(sandbox, input)
  for (const text of [
    '# 【智脉分叉任务】缓存',
    '主线目标（Main Goal）',
    '前情提要（Mainline Timeline up to Fork Point）',
    '已拍板锁定的前置结论（Locked Decisions）',
    '本分叉需深聊的具体问题（Branch Question）',
    '## 协作约定',
    '离线优先',
    '保障弱网可用',
    '如何失效？',
    '使用版本号',
    '可离线',
    '指数退避'
  ])
    assert(brief.includes(text), text)
  assert(brief.indexOf('1. 离线优先') < brief.indexOf('2. 存储'))
  assert(!/将来事件|合回 · 缓存|多轮噪声/.test(brief))
  assert.throws(() => forkBranch(sandbox, { ...input, parentMainNodeId: 'unknown' }), /父节点/)
})

test('seal is stable on re-lock and distinguishes both branch identity and constraint boundaries', () => {
  const { sandbox, branch } = setup()
  lockBranch(sandbox, branch, decision)
  const first = branch.decision!.sealHash
  assert.match(first, /^[0-9a-f]{8}$/)
  reopenBranch(sandbox, branch)
  assert.equal(branch.decision, undefined)
  lockBranch(sandbox, branch, { ...decision, lockedBy: '乙', rejectedOptions: ['其他方案'] })
  assert.equal(sandbox.branches[0].decision?.sealHash, first)
  assert.notEqual(first, sealHash('different', decision.conclusion, decision.constraints))
  assert.notEqual(first, sealHash(branch.id, decision.conclusion, ['事务一致可离线']))
  assert.notEqual(first, sealHash(branch.id, '使用时间戳', decision.constraints))
})

test('only locked branches merge and the digest contains no context or discussion', () => {
  const { sandbox, branch } = setup()
  assert.throws(() => mergeBranch(sandbox, branch))
  assert.throws(() => reopenBranch(sandbox, branch))
  assert.throws(() => lockBranch(sandbox, branch, { conclusion: ' ' }))
  addReply(sandbox, branch, 'A', '不能回传的原文', 'manual')
  lockBranch(sandbox, branch, decision)
  const before = structuredClone(branch)
  assert.throws(() => lockBranch(sandbox, branch, { conclusion: '覆盖' }))
  assert.throws(() => addReply(sandbox, branch, 'B', '继续', 'manual'))
  assert.deepEqual(before, branch)
  const { digest, mergeNode } = mergeBranch(sandbox, branch)
  assert.equal(mergeNode.mergedFromBranchId, branch.id)
  assert.equal(branch.mergedMainNodeId, mergeNode.id)
  assert.equal(digest, compileMergeDigest(branch))
  for (const part of [
    '## ⤢ 智脉结论合入：缓存',
    '负责 Bot：Sol6.2',
    '锁死印章：#',
    '原始议题：如何失效？',
    '### 拍板结论',
    '### 关键约束',
    '- 事务一致',
    '### 已排除方案',
    '- 定时清理',
    '无需拉回主线上下文'
  ]) {
    assert(digest.includes(part), part)
  }
  assert(!/不能回传|弱网/.test(digest + mergeNode.summary))
  assert.throws(() => mergeBranch(sandbox, branch))
  assert.throws(() => reopenBranch(sandbox, branch))
  assert.equal(sandbox.mainNodes.length, 3)
  validateDocument(sandbox)
})

test('abandoned branches are terminal and invalid graph mutations fail', () => {
  const { sandbox, branch } = setup()
  branch.status = 'abandoned'
  assert.throws(() => addReply(sandbox, branch, 'Bot', 'x', 'bot-cli'))
  assert.throws(() => lockBranch(sandbox, branch, decision))
  assert.throws(() => mergeBranch(sandbox, branch))
  assert.throws(() => addNode(sandbox, { kind: 'goal' as 'note', title: 'x', summary: '' }))
  assert.throws(() => compileMergeDigest(branch))
  assert.throws(() => forkFromArchive(sandbox, 'x'))
})

test('archive is immutable and a derived sandbox retains history but no live paths or chats', () => {
  const { sandbox, branch, input } = setup()
  sandbox.filePath = '/old.cognivein.json'
  sandbox.mainTarget!.chatId = 'old'
  branch.dispatch = { mode: 'question', chatId: 'chat', dispatchedAt: Date.now() }
  addReply(sandbox, branch, 'A', '嘈杂', 'manual')
  lockBranch(sandbox, branch, decision)
  mergeBranch(sandbox, branch)
  lockBranch(sandbox, forkBranch(sandbox, input), decision)
  archiveSandbox(sandbox, { tags: ['归档'], archiveSummary: '首版完成' })
  const original = structuredClone(sandbox)
  assert.deepEqual(sandbox.archive?.stats, {
    mainNodeCount: 3,
    branchCount: 2,
    mergedBranchCount: 1,
    lockedDecisionCount: 2,
    distilledRepliesCount: 1
  })
  const report = exportMarkdown(sandbox)
  for (const text of ['首版完成', '使用版本号', '定时清理', 'ADR-1', branch.decision!.sealHash])
    assert(report.includes(text))
  assert(!report.includes('嘈杂'))
  assert.throws(() => archiveSandbox(sandbox, {}))
  assert.throws(() => forkBranch(sandbox, input))
  assert.throws(() => reopenBranch(sandbox, sandbox.branches[1]))
  assert.throws(() => addNode(sandbox, { kind: 'note', title: 'x', summary: '' }))
  const copy = forkFromArchive(sandbox, '新沙盘', '新目标')
  assert.notEqual(copy.id, sandbox.id)
  assert.equal(copy.mainNodes[0].summary, '新目标')
  assert.equal(copy.status, 'active')
  assert.equal(copy.archive, undefined)
  assert.equal(copy.filePath, undefined)
  assert.equal(copy.mainTarget?.chatId, undefined)
  assert.equal(copy.branches[0].dispatch, undefined)
  assert.equal(copy.branches[0].decision?.sealHash, branch.decision!.sealHash)
  validateDocument(copy)
  copy.branches[0].replies[0].content = '更改'
  copy.tags.push('派生')
  reopenBranch(copy, copy.branches[1])
  assert.deepEqual(sandbox, original)
  assert.throws(() => syncDocument(sandbox, { ...sandbox, title: '改写' }))
})

test('three-way by-ID merge preserves additions, one-sided changes, newer conflicts, decisions and reply union', () => {
  const { sandbox: base, branch, input } = setup()
  addReply(base, branch, 'A', '已知', 'manual')
  const outside = structuredClone(base)
  const mine = structuredClone(base)
  outside.title = '外部标题'
  outside.tags = ['外部标签']
  mine.goal = '本地目标'
  mine.tags = ['本地标签']
  delete mine.mainTarget
  outside.mainNodes[0].title = '外部'
  mine.mainNodes[0].title = '本地'
  outside.mainNodes[0].updatedAt += 2
  mine.mainNodes[0].updatedAt += 1
  mine.mainNodes[1].summary = '只改这里'
  const theirs = addNode(outside, { kind: 'note', title: '外部新增', summary: '' })
  const ours = addNode(mine, { kind: 'note', title: '本地新增', summary: '' })
  addReply(outside, outside.branches[0], 'A', '外部追加', 'manual')
  lockBranch(outside, outside.branches[0], decision)
  addReply(mine, mine.branches[0], 'B', '本地追加', 'manual')
  mine.branches[0].title = '较新标题'
  mine.branches[0].updatedAt = outside.branches[0].updatedAt + 1
  forkBranch(mine, input)
  forkBranch(outside, input)
  mine.branches.reverse()
  mine.updatedAt = outside.updatedAt + 20
  const result = mergeDocuments(base, outside, mine)
  assert.equal(result.title, '外部标题')
  assert.equal(result.goal, '本地目标')
  assert.equal(result.mainTarget, undefined)
  assert.deepEqual(result.tags, ['本地标签'])
  assert.equal(result.mainNodes[0].title, '外部')
  assert.equal(result.mainNodes[1].summary, '只改这里')
  assert.deepEqual(result.mainNodes.slice(2), [theirs, ours])
  assert.equal(result.branches.length, 3)
  const combined = result.branches.find((b) => b.id === branch.id)!
  assert.equal(combined.title, '较新标题')
  assert.equal(combined.status, 'locked')
  assert.deepEqual(combined.decision, outside.branches[0].decision)
  assert.deepEqual(
    combined.replies.map((r) => r.content).sort(),
    ['已知', '外部追加', '本地追加'].sort()
  )
  combined.decision!.constraints.push('变化')
  assert.deepEqual(outside.branches[0].decision!.constraints, decision.constraints)
  validateDocument(result)
})

test('one-sided reopen removes a seal in three-way merge, but not via protected store sync', () => {
  const { sandbox: base, branch } = setup()
  lockBranch(base, branch, decision)
  const mine = structuredClone(base)
  reopenBranch(mine, mine.branches[0])
  assert.equal(mergeDocuments(base, base, mine).branches[0].decision, undefined)
  assert.throws(() => syncDocument(base, mine, base))
  assert.throws(() => mergeDocuments(base, { ...base, id: 'other' }, mine))
})

test('schema gate rejects duplicate IDs, unknown versions, dangling links, cycles and illegal paths', () => {
  const { sandbox, branch } = setup()
  lockBranch(sandbox, branch, decision)
  mergeBranch(sandbox, branch)
  assert.throws(() => validateDocument({ ...sandbox, id: '../../bad' }))
  assert.throws(() => validateDocument({ ...sandbox, schemaVersion: 2 as 1 }))
  assert.throws(() => validateDocument({ ...sandbox, branches: [] }))
  assert.throws(() => validateDocument({ ...sandbox, branches: [branch, branch] }))
  assert.throws(() =>
    validateStore({ activeSandboxId: 'missing', sandboxes: [sandbox], updatedAt: Date.now() })
  )
  branch.parentMainNodeId = branch.mergedMainNodeId!
  assert.throws(() => validateDocument(sandbox), /环路/)
})

test('workLog and artifacts persist, toggle, merge by ID, export in Markdown, and seed richly in welcome()', () => {
  const { sandbox: base, branch } = setup()
  const w1 = addWorkItem(base, branch, {
    kind: 'research',
    status: 'in_progress',
    title: '调研缓存失效边界',
    detail: '对比 TTL 与版本号校验',
    evidence: 'bench.md',
    actor: 'Sol6.2'
  })
  const a1 = addArtifact(base, branch, {
    label: '同步模块',
    kind: 'file',
    ref: 'editor/sync.ts',
    note: '核心实现'
  })
  assert.equal(branch.workLog?.length, 1)
  assert.equal(branch.artifacts?.length, 1)
  toggleWorkItem(base, branch, w1.id, 'done')
  assert.equal(branch.workLog![0].status, 'done')

  const outside = structuredClone(base)
  const mine = structuredClone(base)
  addWorkItem(outside, outside.branches[0], {
    kind: 'test',
    status: 'done',
    title: '外部跑通单测',
    evidence: '26/26 passed',
    actor: 'Sol6.2'
  })
  addArtifact(outside, outside.branches[0], {
    label: '单测报告',
    kind: 'test',
    ref: 'editor/sync.test.ts'
  })
  addWorkItem(mine, mine.branches[0], {
    kind: 'code',
    status: 'done',
    title: '本地实现防回环',
    evidence: 'commit abc1234',
    actor: '我'
  })
  addArtifact(mine, mine.branches[0], {
    label: '设计文档',
    kind: 'doc',
    ref: 'docs/CONTRACT.md'
  })
  mine.branches[0].updatedAt = outside.branches[0].updatedAt + 5
  const merged = mergeDocuments(base, outside, mine)
  const mb = merged.branches[0]
  assert.equal(mb.workLog?.length, 3)
  assert.equal(mb.artifacts?.length, 3)
  assert.ok(mb.artifacts!.some((a) => a.id === a1.id))
  validateDocument(merged)

  // Lock & merge auto-record decision milestones and export Markdown includes workLog & artifacts
  lockBranch(merged, mb, decision)
  mergeBranch(merged, mb)
  assert.ok(
    mb.workLog!.some((w) => w.kind === 'decision' && w.title.includes(mb.decision!.sealHash))
  )
  assert.ok(mb.workLog!.some((w) => w.kind === 'decision' && w.title.includes('结论合入主线节点')))
  const md = exportArchiveMarkdown(merged)
  assert.ok(md.includes('执行工作清单 & 产出物'))
  assert.ok(md.includes('调研缓存失效边界'))
  assert.ok(md.includes('editor/sync.ts'))

  // Welcome starter sandbox has rich workLog, artifacts & multi-turn replies on every branch
  const seeded = welcome('neon4')
  validateStore(seeded)
  const sb = seeded.sandboxes[0]
  assert.ok(sb.branches.length >= 3)
  for (const b of sb.branches) {
    assert.ok((b.workLog?.length ?? 0) >= 3, `${b.id} must have >=3 workLog items`)
    assert.ok((b.artifacts?.length ?? 0) >= 2, `${b.id} must have >=2 artifacts`)
    assert.ok(b.replies.length >= 3, `${b.id} must have >=3 multi-turn replies`)
  }
})

test('migrateLegacyStarterSandbox upgrades legacy 0.1.0 sb_cognivein_starter_01 while preserving user data', () => {
  const base = welcome('neon4').sandboxes[0]
  const legacyStarter = structuredClone(base)
  legacyStarter.id = 'sb_cognivein_starter_01'
  for (const b of legacyStarter.branches) {
    b.workLog = []
    b.artifacts = []
    b.replies = [b.replies[0]]
  }
  // Simulate user-added extra reply and custom decision on legacy starter
  legacyStarter.branches[2].replies.push({
    id: 'r_user_extra_01',
    author: '我',
    role: 'owner',
    content: '这是我在 0.1.0 里手动补充的追问',
    capturedAt: legacyStarter.updatedAt + 500,
    source: 'manual'
  })
  const originalSeal = legacyStarter.branches[1].decision!.sealHash

  const migrated = migrateLegacyStarterSandbox(legacyStarter)
  assert.notEqual(migrated, legacyStarter)
  // Pure: original input untouched
  assert.equal(legacyStarter.branches[0].workLog?.length, 0)
  validateDocument(migrated)

  for (const id of ['b_sync_01', 'b_canvas_02', 'b_archive_03']) {
    const b = migrated.branches.find((item) => item.id === id)!
    assert.ok((b.workLog?.length ?? 0) >= 3, `${id} should backfill workLog`)
    assert.ok((b.artifacts?.length ?? 0) >= 3, `${id} should backfill artifacts`)
    assert.ok(b.replies.length >= 4, `${id} should backfill multi-turn replies`)
  }
  // Preserves user-added extra reply and existing locked decision
  const archiveBranch = migrated.branches.find((b) => b.id === 'b_archive_03')!
  assert.ok(
    archiveBranch.replies.some((r) => r.id === 'r_user_extra_01' && r.content.includes('手动补充'))
  )
  assert.equal(
    migrated.branches.find((b) => b.id === 'b_canvas_02')!.decision?.sealHash,
    originalSeal
  )

  // Strictly idempotent on second call
  assert.equal(migrateLegacyStarterSandbox(migrated), migrated)

  // Never touches user-created sandboxes even if branch IDs match
  const userSandbox = structuredClone(legacyStarter)
  userSandbox.id = 'sb_user_custom_01'
  assert.equal(migrateLegacyStarterSandbox(userSandbox), userSandbox)
  assert.equal(userSandbox.branches[0].workLog?.length, 0)

  // Never overwrites a starter branch that already has user workLog/artifacts,
  // yet STILL independently backfills missing v0.3.0 gateReport & strikeState!
  const partiallyEdited = structuredClone(legacyStarter)
  partiallyEdited.branches[0].workLog = [
    {
      id: 'w_custom_1',
      kind: 'note',
      status: 'done',
      title: '用户自定义记录',
      actor: '我',
      timestamp: legacyStarter.updatedAt
    }
  ]
  delete partiallyEdited.branches[0].gateReport
  delete partiallyEdited.branches[0].strikeState
  const migratedPartial = migrateLegacyStarterSandbox(partiallyEdited)
  assert.deepEqual(migratedPartial.branches[0].workLog, partiallyEdited.branches[0].workLog)
  assert.ok(
    migratedPartial.branches[0].gateReport?.version === '0.3',
    'v0.2.x branch with workLog must still backfill gateReport'
  )
  assert.ok(
    migratedPartial.branches[0].strikeState?.phase === 'ok',
    'v0.2.x branch with workLog must still backfill strikeState'
  )
  assert.ok((migratedPartial.branches[1].workLog?.length ?? 0) >= 4)
})

test('v0.3.0 schema validation, 3-way merge of gateReport/strikeState/auditBrief, and counters', () => {
  const { sandbox: base, branch } = setup()
  const now = Date.now()
  const makeReport = (checkedAt: number, status: GateReport['status'] = 'pass'): GateReport => ({
    version: '0.3',
    status,
    oxlintStatus: status === 'pass' ? 'pass' : 'fail',
    riskLevel: status === 'pass' ? 'low' : 'high',
    reviewTrack: status === 'pass' ? 'oracle_direct' : 'cold_start_blind',
    riskReasons: status === 'pass' ? [] : ['Gate failed'],
    targetPath: '.',
    baseRef: 'main',
    commitSha: 'deadbeef',
    changedFilesCount: 2,
    durationMs: 42,
    checkedAt,
    checks: [
      {
        id: 'oxlint',
        label: 'Oxlint',
        status: status === 'pass' ? 'pass' : 'fail',
        durationMs: 20,
        summary: 'ok',
        violationCount: 0
      }
    ],
    violations: [],
    totalViolations: 0
  })
  const makeStrike = (
    count: BranchStrikeState['count'],
    phase: BranchStrikeState['phase'],
    at: number
  ): BranchStrikeState => ({
    count,
    phase,
    ...(phase === 'strike_3_halted' ? { haltedReason: 'halted after 3 failures' } : {}),
    lastUpdatedAt: at,
    history:
      count > 0
        ? [{ strike: count as 1 | 2 | 3, at, phase, summary: `strike ${count}`, violationCount: 1 }]
        : []
  })
  const makeBrief = (
    generatedAt: number,
    verifierStatus: AuditBriefRecord['verifierStatus'],
    verifierBot?: string
  ): AuditBriefRecord => ({
    generatedAt,
    commitSha: 'deadbeef',
    baseRef: 'main',
    riskLevel: 'high',
    reviewTrack: 'cold_start_blind',
    authorBot: 'Sol6.2',
    ...(verifierBot ? { verifierBot } : {}),
    verifierStatus,
    briefMarkdown: '# AUDIT_INDEX · 缓存\n',
    mandatoryCommands: ['node bin/cognivein-gate.mjs check --repo . --json']
  })

  branch.workspacePath = '/tmp/repo'
  branch.gateReport = makeReport(now, 'fail')
  branch.strikeState = makeStrike(1, 'strike_1_repair', now)
  branch.auditBrief = makeBrief(now, 'pending')
  validateDocument(base)

  // Validation rejects >30 violations, >12 KiB briefMarkdown, and invalid workspacePath
  const tooManyViolations = structuredClone(base)
  tooManyViolations.branches[0].gateReport!.violations = Array.from({ length: 31 }, (_, i) => ({
    checkId: 'oxlint',
    severity: 'error',
    file: `f${i}.ts`,
    line: 1,
    rule: 'r',
    message: 'm',
    fixHint: 'h'
  }))
  tooManyViolations.branches[0].gateReport!.totalViolations = 31
  assert.throws(() => validateDocument(tooManyViolations), /门禁报告/)

  const oversizedBrief = structuredClone(base)
  oversizedBrief.branches[0].auditBrief!.briefMarkdown = 'A'.repeat(13 * 1024)
  assert.throws(() => validateDocument(oversizedBrief), /盲审简报/)

  const badWorkspace = structuredClone(base)
  badWorkspace.branches[0].workspacePath = '/bad\0path'
  assert.throws(() => validateDocument(badWorkspace), /工作区路径/)

  // 3-way merge: newer gateReport wins; strike_3_halted is never silently dropped; recorded verdict beats pending on same commitSha
  const outside = structuredClone(base)
  const mine = structuredClone(base)
  outside.branches[0].gateReport = makeReport(now + 50, 'fail')
  outside.branches[0].strikeState = makeStrike(3, 'strike_3_halted', now + 50)
  outside.branches[0].auditBrief = makeBrief(now + 50, 'passed', 'Helium')
  outside.branches[0].updatedAt = now + 50

  mine.branches[0].gateReport = makeReport(now + 100, 'pass')
  mine.branches[0].strikeState = makeStrike(2, 'strike_2_escalate', now + 100)
  mine.branches[0].auditBrief = makeBrief(now + 100, 'pending')
  mine.branches[0].updatedAt = now + 100

  const merged = mergeDocuments(base, outside, mine)
  const mb = merged.branches[0]
  assert.equal(mb.gateReport?.checkedAt, now + 100)
  assert.equal(mb.strikeState?.phase, 'strike_3_halted', 'must never silently drop strike_3_halted')
  assert.equal(mb.strikeState?.history.length, 2)
  assert.equal(
    mb.auditBrief?.verifierStatus,
    'passed',
    'must preserve recorded verdict over pending for same commitSha'
  )
  assert.equal(mb.auditBrief?.verifierBot, 'Helium')

  // Explicit newer reset to ok DOES clear strike_3_halted
  const resetSide = structuredClone(base)
  resetSide.branches[0].strikeState = {
    count: 0,
    phase: 'ok',
    lastUpdatedAt: now + 200,
    history: outside.branches[0].strikeState!.history
  }
  resetSide.branches[0].updatedAt = now + 200
  const mergedAfterReset = mergeDocuments(base, outside, resetSide)
  assert.equal(mergedAfterReset.branches[0].strikeState?.phase, 'ok')

  // counts() exposes v0.3.0 gateFailedBranches, haltedBranches, pendingBlindAudits
  const countRes = counts({ activeSandboxId: outside.id, sandboxes: [outside], updatedAt: now })
  assert.equal(countRes.gateFailedBranches, 1)
  assert.equal(countRes.haltedBranches, 1)
  assert.equal(countRes.pendingBlindAudits, 0)

  // migrateLegacyStarterSandbox upgrades 0.2.x sb_cognivein_starter_01 (which already has workLog & artifacts)
  const starterV02 = structuredClone(welcome('neon4').sandboxes[0])
  starterV02.id = 'sb_cognivein_starter_01'
  for (const b of starterV02.branches) {
    delete b.gateReport
    delete b.strikeState
    delete b.auditBrief
  }
  const migratedV03 = migrateLegacyStarterSandbox(starterV02)
  assert.notEqual(migratedV03, starterV02)
  for (const id of ['b_sync_01', 'b_canvas_02', 'b_archive_03']) {
    const b = migratedV03.branches.find((item) => item.id === id)!
    assert.equal(b.gateReport?.version, '0.3', `${id} must backfill gateReport`)
    assert.equal(b.strikeState?.phase, 'ok', `${id} must backfill strikeState`)
  }
  assert.equal(migrateLegacyStarterSandbox(migratedV03), migratedV03, 'must remain idempotent')
})

test('P2-4: compileContextBrief stays exact under budget and safely caps oversized sandboxes at maxChars', () => {
  const { sandbox } = setup()
  const normal = compileContextBrief(sandbox, {
    parentMainNodeId: sandbox.mainNodes[0].id,
    title: '常规分叉',
    question: '验证正常简报不被截断',
    assigneeBot: 'Sol6.2'
  })
  assert.ok(normal.length < 16_000)
  assert.ok(normal.includes('验证正常简报不被截断'))

  // Add 35 large mainline nodes so uncompressed brief exceeds 16_000 chars
  for (let i = 0; i < 35; i += 1) {
    addNode(sandbox, {
      kind: 'milestone',
      title: `里程碑 #${i}`,
      summary: `详细上下文记录 ${i}：${'数据'.repeat(300)}`
    })
  }
  const cappedDefault = compileContextBrief(sandbox, {
    parentMainNodeId: sandbox.mainNodes[sandbox.mainNodes.length - 1].id,
    title: '超大沙盘分叉',
    question: '请给出核心建议',
    assigneeBot: 'Sol6.2'
  })
  assert.ok(
    cappedDefault.length <= 16_000,
    `Default cap must keep brief <= 16000 chars, got ${cappedDefault.length}`
  )
  assert.ok(cappedDefault.includes('请给出核心建议'))

  const cappedTight = compileContextBrief(
    sandbox,
    {
      parentMainNodeId: sandbox.mainNodes[sandbox.mainNodes.length - 1].id,
      title: '紧凑预算分叉',
      question: '紧凑问题',
      assigneeBot: 'Sol6.2'
    },
    1_200
  )
  assert.ok(
    cappedTight.length <= 1_200,
    `Custom maxChars=1200 must be respected, got ${cappedTight.length}`
  )
})

test('Round-8 P2: compileContextBrief uses priority-first budgeting, surrogate-safe truncation, explicit overflow error, and legacy v1 preservation', () => {
  // (a) 16,000-char goal + QUESTION_END -> retains QUESTION_END + collaboration rules + <= 16,000 chars
  const sbGoal = createSandbox({
    title: '超长主线目标测试',
    goal: 'G'.repeat(16_000),
    mainBot: 'neon4',
    tags: []
  })
  const briefGoal = compileContextBrief(sbGoal, {
    parentMainNodeId: sbGoal.mainNodes[0].id,
    title: '目标预算测试',
    question: '核心问题 QUESTION_END',
    assigneeBot: 'Sol6.2'
  })
  assert.ok(briefGoal.length <= 16_000)
  assert.ok(briefGoal.includes('QUESTION_END'), 'Must retain Branch Question despite 16k goal')
  assert.ok(briefGoal.includes('## 协作约定'), 'Must retain collaboration rules')
  assert.equal((briefGoal as string & { isWellFormed(): boolean }).isWellFormed(), true)

  // (b) 35 long nodes + 410-char decision + LOCKED_REQUIRED -> retains LOCKED_REQUIRED, fork-point node, and recent nodes
  const sbNodes = createSandbox({
    title: '多节点与锁定约束测试',
    goal: '主线目标',
    mainBot: 'neon4',
    tags: []
  })
  for (let i = 1; i <= 35; i += 1) {
    addNode(sbNodes, {
      kind: 'milestone',
      title: `节点 #${i}`,
      summary: `上下文详情 ${i}：${'详'.repeat(600)}`
    })
  }
  const lockedBr = forkBranch(sbNodes, {
    parentMainNodeId: sbNodes.mainNodes[0].id,
    title: '关键安全结论',
    question: '安全边界？',
    assigneeBot: 'Sol6.2'
  })
  lockBranch(sbNodes, lockedBr, {
    conclusion: '结'.repeat(410),
    constraints: ['LOCKED_REQUIRED'],
    rejectedOptions: []
  })
  const forkPointId = sbNodes.mainNodes[sbNodes.mainNodes.length - 1].id
  const briefNodes = compileContextBrief(sbNodes, {
    parentMainNodeId: forkPointId,
    title: '末节点分叉',
    question: '请检查最新节点与锁定约束',
    assigneeBot: 'Sol6.2'
  })
  assert.ok(briefNodes.length <= 16_000)
  assert.ok(briefNodes.includes('LOCKED_REQUIRED'), 'Must retain locked constraint verbatim')
  assert.ok(briefNodes.includes('节点 #35'), 'Must retain fork-point node (#35)')
  assert.ok(briefNodes.includes('节点 #34'), 'Must retain recent ancestor node (#34)')
  assert.ok(briefNodes.includes('请检查最新节点与锁定约束'))
  assert.equal((briefNodes as string & { isWellFormed(): boolean }).isWellFormed(), true)

  // (c) 15,900-char question + QUESTION_END exceeding cap -> fails explicitly instead of silently truncating question
  assert.throws(
    () =>
      compileContextBrief(sbNodes, {
        parentMainNodeId: forkPointId,
        title: '问题超长',
        question: `${'e'.repeat(15_900)}QUESTION_END`,
        assigneeBot: 'Sol6.2'
      }),
    (err: unknown) => (err as { code?: string })?.code === 'too_large'
  )

  // (d) Non-BMP emoji straddling truncation boundary -> isWellFormed() === true
  const sbEmoji = createSandbox({
    title: 'Emoji 边界测试',
    goal: `${'a'.repeat(399)}🚀${'b'.repeat(16_000)}`,
    mainBot: 'neon4',
    tags: []
  })
  for (let i = 1; i <= 25; i += 1) {
    addNode(sbEmoji, {
      kind: 'milestone',
      title: `Emoji 节点 ${i}`,
      summary: `${'x'.repeat(399)}🚀${'y'.repeat(500)}`
    })
  }
  const briefEmoji = compileContextBrief(sbEmoji, {
    parentMainNodeId: sbEmoji.mainNodes[sbEmoji.mainNodes.length - 1].id,
    title: 'Emoji 截断',
    question: '验证 UTF-16 完整性',
    assigneeBot: 'Sol6.2'
  })
  assert.ok(briefEmoji.length <= 16_000)
  assert.equal((briefEmoji as string & { isWellFormed(): boolean }).isWellFormed(), true)

  // (e) maxChars = 1 -> length <= 1 and well-formed
  const tiny = compileContextBrief(
    sbEmoji,
    {
      parentMainNodeId: sbEmoji.mainNodes[0].id,
      title: '极小预算',
      question: '短问',
      assigneeBot: 'Sol6.2'
    },
    1
  )
  assert.ok(tiny.length <= 1, `Expected length <= 1, got ${tiny.length}`)
  assert.equal((tiny as string & { isWellFormed(): boolean }).isWellFormed(), true)

  // (f) Legacy schemaVersion 1 draft with 21,666-char contextBrief passes validation verbatim
  const legacySb = createSandbox({ title: '旧版草稿', goal: '兼容', mainBot: 'neon4', tags: [] })
  const legacyBrief = '旧'.repeat(21_666)
  const legacyBranch = forkBranch(legacySb, {
    parentMainNodeId: legacySb.mainNodes[0].id,
    title: '旧版长草稿',
    question: '保留原文',
    assigneeBot: 'Sol6.2',
    customBrief: legacyBrief
  })
  validateDocument(legacySb)
  assert.equal(legacyBranch.contextBrief.length, 21_666)
  assert.equal(legacyBranch.contextBrief, legacyBrief)
})

test('Round-9 P2 compileContextBrief: reserves fork-point BEFORE expanding 2,400-char goal and preserves mandatory fields under 200-char title + 15.6K question/constraint', () => {
  // 1. 2,400-char goal + 3 x 600-char nodes + LATEST_MARKER + 410c conclusion + 13,999u LOCKED_REQUIRED + QUESTION_END
  const sbFork = createSandbox({
    title: 'Fork Point Reservation',
    goal: 'G'.repeat(2_400),
    mainBot: 'neon4',
    tags: []
  })
  addNode(sbFork, { kind: 'milestone', title: '节点 1', summary: '中'.repeat(600) })
  addNode(sbFork, { kind: 'milestone', title: '节点 2', summary: '文'.repeat(600) })
  const latestNode = addNode(sbFork, {
    kind: 'milestone',
    title: '节点 3',
    summary: `${'末'.repeat(580)}LATEST_MARKER`
  })
  const lb = forkBranch(sbFork, {
    parentMainNodeId: sbFork.mainNodes[0].id,
    title: '强约束分叉',
    question: '约束？',
    assigneeBot: 'Fiction'
  })
  lockBranch(sbFork, lb, {
    conclusion: 'c'.repeat(410),
    constraints: [`${'u'.repeat(13_999)}LOCKED_REQUIRED`],
    rejectedOptions: []
  })
  const briefFork = compileContextBrief(sbFork, {
    parentMainNodeId: latestNode.id,
    title: 'fork',
    question: 'QUESTION_END',
    assigneeBot: 'Fiction'
  })
  assert.ok(briefFork.length <= 16_000, `Expected <= 16000, got ${briefFork.length}`)
  assert.ok(
    briefFork.includes('LATEST_MARKER'),
    'Worker brief MUST preserve fork-point LATEST_MARKER'
  )
  assert.ok(briefFork.includes('LOCKED_REQUIRED'), 'Worker brief MUST preserve LOCKED_REQUIRED')
  assert.ok(briefFork.includes('QUESTION_END'), 'Worker brief MUST preserve QUESTION_END')
  assert.ok(
    briefFork.includes('供拍板并合回主线'),
    'Worker brief MUST preserve collaboration rules'
  )

  // 2. 200-char title + 15,650-char question QUESTION_END
  const sbLongTitleQ = createSandbox({
    title: 'T'.repeat(200),
    goal: 'goal',
    mainBot: 'neon4',
    tags: []
  })
  const briefQ = compileContextBrief(sbLongTitleQ, {
    parentMainNodeId: sbLongTitleQ.mainNodes[0].id,
    title: 'fork',
    question: `${'e'.repeat(15_650)}QUESTION_END`,
    assigneeBot: 'Fiction'
  })
  assert.ok(briefQ.length <= 16_000)
  assert.ok(briefQ.includes('QUESTION_END'))
  assert.ok(briefQ.includes('供拍板并合回主线'))

  // 3. 200-char title + 410c conclusion + 15,539u LOCKED_REQUIRED + QUESTION_END
  const sbLongTitleC = createSandbox({
    title: 'T'.repeat(200),
    goal: 'goal',
    mainBot: 'neon4',
    tags: []
  })
  const lbc = forkBranch(sbLongTitleC, {
    parentMainNodeId: sbLongTitleC.mainNodes[0].id,
    title: '约束',
    question: 'q',
    assigneeBot: 'Fiction'
  })
  lockBranch(sbLongTitleC, lbc, {
    conclusion: 'c'.repeat(410),
    constraints: [`${'u'.repeat(15_539)}LOCKED_REQUIRED`],
    rejectedOptions: []
  })
  const briefC = compileContextBrief(sbLongTitleC, {
    parentMainNodeId: sbLongTitleC.mainNodes[0].id,
    title: 'fork',
    question: 'QUESTION_END',
    assigneeBot: 'Fiction'
  })
  assert.ok(briefC.length <= 16_000)
  assert.ok(briefC.includes('LOCKED_REQUIRED'))
  assert.ok(briefC.includes('QUESTION_END'))
  assert.ok(briefC.includes('供拍板并合回主线'))

  // 4. Online-valid boundary drafts (test + 15,695 e, and 200 T + 15,675 e) compile cleanly <= 16,000 in Worker
  const sbOnline1 = createSandbox({ title: 'test', goal: 'goal', mainBot: 'neon4', tags: [] })
  const briefOnline1 = compileContextBrief(sbOnline1, {
    parentMainNodeId: sbOnline1.mainNodes[0].id,
    title: 'fork',
    question: `${'e'.repeat(15_695)}QUESTION_END`,
    assigneeBot: 'Fiction'
  })
  assert.ok(briefOnline1.length <= 16_000, `Expected <= 16000, got ${briefOnline1.length}`)
  assert.ok(briefOnline1.includes('QUESTION_END'))

  const sbOnline2 = createSandbox({
    title: 'T'.repeat(200),
    goal: 'goal',
    mainBot: 'neon4',
    tags: []
  })
  const briefOnline2 = compileContextBrief(sbOnline2, {
    parentMainNodeId: sbOnline2.mainNodes[0].id,
    title: 'fork',
    question: `${'e'.repeat(15_675)}QUESTION_END`,
    assigneeBot: 'Fiction'
  })
  assert.ok(briefOnline2.length <= 16_000, `Expected <= 16000, got ${briefOnline2.length}`)
  assert.ok(briefOnline2.includes('QUESTION_END'))
})

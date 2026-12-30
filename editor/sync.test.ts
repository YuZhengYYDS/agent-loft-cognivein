// @ts-expect-error Node built-in in tests
import { mkdtempSync, readFileSync, rmSync } from 'node:fs'
// @ts-expect-error Node built-in in tests
import { tmpdir } from 'node:os'
// @ts-expect-error Node built-in in tests
import { join } from 'node:path'
import { assert, describe, mockEditorHost, test } from 'agent-loft/testing'
import { writeSnapshot } from '../src/main.ts'
import {
  decodeDocumentWithStatus,
  encodeDocument,
  mergeDocuments,
  migrateLegacyStarterSandbox,
  startEditorSync
} from './sync.ts'
import {
  compileContextBrief,
  computeSealHash,
  createDefaultStarterDocument,
  FALLBACK_BOTS,
  normalizeDocument,
  pickInitialBranchSelection,
  type AuditBriefRecord,
  type BranchNode,
  type BranchStrikeState,
  type CogniVeinDocument,
  type GateReport
} from './types.ts'
import {
  CogniVeinEditorApp,
  computeSandboxGateSummary,
  filterIndependentVerifierBots,
  resolveGateTabBadge,
  resolveInitialInspectorState
} from './main.ts'
import { measureBadgeTextWidth, resolveBranchGateBadges } from './canvas.ts'

function makeBaseDoc(): CogniVeinDocument {
  return createDefaultStarterDocument(1_760_000_000_000)
}

function serialize(doc: CogniVeinDocument): string {
  const encoded = encodeDocument(doc)
  return encoded.kind === 'text' ? encoded.text : ''
}

describe('editor/sync — loft.document.session & 3-way merge', () => {
  test('loads initial document, persists local edits, and does not echo external change events', async () => {
    const initial = makeBaseDoc()
    const host = mockEditorHost({ text: serialize(initial) })
    const sync = await startEditorSync({ debounceMs: 10 })

    let externalEventCount = 0
    const disp = sync.onExternalChange(() => {
      externalEventCount += 1
    })

    assert.equal(sync.getValue().id, initial.id)
    assert.equal(sync.getValue().mainNodes.length, 4)
    assert.equal(sync.getValue().branches.length, 3)
    assert.equal(sync.readOnly, false)
    assert.equal(sync.isDirty(), false)

    sync.update((draft) => {
      draft.mainNodes.push({
        id: 'n_local_05',
        kind: 'milestone',
        title: '本地新增里程碑',
        summary: '验证本地写入持久化',
        createdAt: 1_760_000_100_000,
        updatedAt: 1_760_000_100_000
      })
    })
    assert.equal(sync.isDirty(), true)

    await host.flush()

    const saved = JSON.parse(host.text ?? '{}') as CogniVeinDocument
    assert.equal(saved.mainNodes.length, 5)
    assert.equal(saved.mainNodes[4].id, 'n_local_05')
    assert.equal(externalEventCount, 0)

    disp.dispose()
    sync.dispose()
    host.dispose()
  })

  test('ingests external replacement without triggering an echo write back to host', async () => {
    const initial = makeBaseDoc()
    const host = mockEditorHost({ text: serialize(initial) })
    const sync = await startEditorSync({ debounceMs: 10 })

    const received: CogniVeinDocument[] = []
    const disp = sync.onExternalChange((doc) => received.push(doc))

    const outside = makeBaseDoc()
    outside.title = '外部 Worker 更新后的标题'
    outside.updatedAt = initial.updatedAt + 5_000
    host.replace(serialize(outside))

    // Wait microtasks for session onReplace propagation
    await Promise.resolve()
    await host.flush()

    assert.equal(received.length, 1)
    assert.equal(received[0].title, '外部 Worker 更新后的标题')
    assert.equal(sync.getValue().title, '外部 Worker 更新后的标题')
    assert.equal(host.edits.length, 0)

    disp.dispose()
    sync.dispose()
    host.dispose()
  })

  test('performs concurrent non-overlapping ID-level 3-way merge across local + external writes', async () => {
    const base = makeBaseDoc()
    const host = mockEditorHost({ text: serialize(base) })
    const sync = await startEditorSync({ debounceMs: 500 })

    // Local edit: add a new mainline node AND lock branch b_archive_03
    sync.update((draft) => {
      draft.mainNodes.push({
        id: 'n_local_release',
        kind: 'milestone',
        title: '本地新增发布里程碑',
        summary: '编辑器侧新增节点',
        createdAt: base.updatedAt + 1000,
        updatedAt: base.updatedAt + 1000
      })
      const target = draft.branches.find((b) => b.id === 'b_archive_03')!
      target.status = 'locked'
      target.decision = {
        conclusion: '归档报告保留 5 项核心统计与印章摘要',
        constraints: ['单文件 UTF-8 Markdown'],
        rejectedOptions: ['导出二进制压缩包'],
        lockedBy: '架构师',
        lockedAt: base.updatedAt + 1200,
        sealHash: computeSealHash('b_archive_03', '归档报告保留 5 项核心统计与印章摘要', [
          '单文件 UTF-8 Markdown'
        ])
      }
      target.updatedAt = base.updatedAt + 1200
    })

    // Concurrent external write (e.g. sidebar panel / worker): add a parallel branch + archive meta
    const outside = makeBaseDoc()
    const newOutsideBranch: BranchNode = {
      id: 'b_panel_qa_04',
      parentMainNodeId: 'n_mile_04',
      title: '端到端冒烟与边界验证',
      question: '检查 6 色泳道与归档导出链路',
      assigneeBot: 'Hydrogen',
      laneColor: 'emerald',
      status: 'discussing',
      contextBrief: '# QA',
      replies: [],
      createdAt: base.updatedAt + 800,
      updatedAt: base.updatedAt + 800
    }
    outside.branches.push(newOutsideBranch)
    outside.tags.push('并发合并')
    outside.archive = {
      archivedAt: base.updatedAt + 900,
      archiveSummary: '外部侧边栏写入的归档预览',
      tags: ['并发合并'],
      stats: {
        mainNodeCount: outside.mainNodes.length,
        branchCount: outside.branches.length,
        mergedBranchCount: 1,
        lockedDecisionCount: 2,
        distilledRepliesCount: 5
      }
    }
    outside.updatedAt = base.updatedAt + 900

    host.replace(serialize(outside))
    await host.flush()

    const merged = JSON.parse(host.text ?? '{}') as CogniVeinDocument
    assert.ok(merged.mainNodes.some((n) => n.id === 'n_local_release'))
    assert.ok(merged.branches.some((b) => b.id === 'b_panel_qa_04'))
    assert.ok(merged.tags.includes('并发合并'))
    assert.equal(merged.archive?.archiveSummary, '外部侧边栏写入的归档预览')

    const lockedBranch = merged.branches.find((b) => b.id === 'b_archive_03')
    assert.equal(lockedBranch?.status, 'locked')
    assert.ok(lockedBranch?.decision?.sealHash)

    sync.dispose()
    host.dispose()
  })

  test('recovers cleanly on conflictNext race condition and resends merged document', async () => {
    const base = makeBaseDoc()
    const host = mockEditorHost({ text: serialize(base) })
    const sync = await startEditorSync({ debounceMs: 500 })

    const outside = makeBaseDoc()
    outside.mainNodes.push({
      id: 'n_worker_note',
      kind: 'note',
      title: 'Worker 写入的备忘',
      summary: '冲突前落盘',
      createdAt: base.updatedAt + 500,
      updatedAt: base.updatedAt + 500
    })
    outside.updatedAt = base.updatedAt + 500
    host.conflictNext(serialize(outside))

    sync.update((draft) => {
      draft.mainNodes.push({
        id: 'n_editor_note',
        kind: 'note',
        title: '编辑器写入的备忘',
        summary: '触发冲突后合并重发',
        createdAt: base.updatedAt + 700,
        updatedAt: base.updatedAt + 700
      })
    })

    await host.flush()

    const finalDoc = JSON.parse(host.text ?? '{}') as CogniVeinDocument
    assert.ok(finalDoc.mainNodes.some((n) => n.id === 'n_worker_note'))
    assert.ok(finalDoc.mainNodes.some((n) => n.id === 'n_editor_note'))
    assert.ok(host.edits.some((e) => e.refused === 'conflict'))

    sync.dispose()
    host.dispose()
  })

  test('resolves same-entity conflicts deterministically (newer updatedAt, reply union, decision preservation)', () => {
    const base = makeBaseDoc()

    const outside = makeBaseDoc()
    const outBranch = outside.branches.find((b) => b.id === 'b_archive_03')!
    outBranch.title = '外部旧标题'
    outBranch.replies.push({
      id: 'r_outside_02',
      author: 'Carbon',
      content: '外部同步来的新回复',
      capturedAt: base.updatedAt + 1000,
      source: 'bot-cli'
    })
    outBranch.updatedAt = base.updatedAt + 1000
    outside.updatedAt = base.updatedAt + 1000

    const mine = makeBaseDoc()
    const myBranch = mine.branches.find((b) => b.id === 'b_archive_03')!
    myBranch.title = '本地较新标题'
    myBranch.replies.push({
      id: 'r_local_03',
      author: '架构师',
      content: '本地手动补充的约束记录',
      capturedAt: base.updatedAt + 2000,
      source: 'manual'
    })
    myBranch.status = 'locked'
    myBranch.decision = {
      conclusion: '最终拍板结论',
      constraints: ['约束一'],
      rejectedOptions: ['方案二'],
      lockedBy: '架构师',
      lockedAt: base.updatedAt + 2000,
      sealHash: computeSealHash('b_archive_03', '最终拍板结论', ['约束一'])
    }
    myBranch.updatedAt = base.updatedAt + 2000
    mine.updatedAt = base.updatedAt + 2000

    const merged = mergeDocuments(base, outside, mine)
    const branch = merged.branches.find((b) => b.id === 'b_archive_03')!

    assert.equal(branch.title, '本地较新标题')
    assert.equal(branch.status, 'locked')
    assert.equal(branch.decision?.conclusion, '最终拍板结论')
    assert.ok(branch.replies.some((r) => r.id === 'r_outside_02'))
    assert.ok(branch.replies.some((r) => r.id === 'r_local_03'))
    assert.equal(
      branch.replies.length,
      base.branches.find((b) => b.id === 'b_archive_03')!.replies.length + 2
    )
  })

  test('merges workLog and artifacts by ID cleanly across concurrent edits and preserves backward compatibility', () => {
    const base = makeBaseDoc()
    const outside = makeBaseDoc()
    const outBranch = outside.branches.find((b) => b.id === 'b_archive_03')!
    outBranch.workLog = [
      ...(outBranch.workLog ?? []),
      {
        id: 'w_ext_01',
        kind: 'test',
        status: 'done',
        title: '外部新增回归测试',
        evidence: '26/26 passed',
        actor: 'Carbon',
        timestamp: base.updatedAt + 1200
      }
    ]
    outBranch.artifacts = [
      ...(outBranch.artifacts ?? []),
      { id: 'a_ext_01', label: '外部产出文档', kind: 'doc', ref: 'docs/ARCHIVE.md' }
    ]
    outBranch.updatedAt = base.updatedAt + 1200

    const mine = makeBaseDoc()
    const myBranch = mine.branches.find((b) => b.id === 'b_archive_03')!
    myBranch.workLog = [
      ...(myBranch.workLog ?? []),
      {
        id: 'w_loc_01',
        kind: 'code',
        status: 'done',
        title: '本地新增导出字段',
        evidence: 'editor/types.ts',
        actor: '架构师',
        timestamp: base.updatedAt + 1500
      }
    ]
    myBranch.artifacts = [
      ...(myBranch.artifacts ?? []),
      { id: 'a_loc_01', label: '本地产出文件', kind: 'file', ref: 'editor/main.ts' }
    ]
    myBranch.updatedAt = base.updatedAt + 1500

    const merged = mergeDocuments(base, outside, mine)
    const branch = merged.branches.find((b) => b.id === 'b_archive_03')!
    assert.ok(branch.workLog?.some((w) => w.id === 'w_ext_01'))
    assert.ok(branch.workLog?.some((w) => w.id === 'w_loc_01'))
    assert.ok(branch.artifacts?.some((a) => a.id === 'a_ext_01'))
    assert.ok(branch.artifacts?.some((a) => a.id === 'a_loc_01'))

    // Legacy v0.1.0 user-created JSON without workLog / artifacts decodes cleanly untouched
    const legacyUser = makeBaseDoc()
    legacyUser.id = 'sb_user_custom_01'
    for (const b of legacyUser.branches) {
      delete b.workLog
      delete b.artifacts
    }
    const decodedUser = decodeDocumentWithStatus({ kind: 'text', text: JSON.stringify(legacyUser) })
    assert.equal(decodedUser.recoveredFromMalformed, false)
    assert.equal(decodedUser.document.branches[0].workLog, undefined)
    assert.equal(decodedUser.document.branches[0].artifacts, undefined)

    // Legacy v0.1.0 built-in starter (`sb_cognivein_starter_01`) auto-migrates to rich workLog/artifacts/replies
    const legacyStarter = makeBaseDoc()
    for (const b of legacyStarter.branches) {
      b.workLog = []
      b.artifacts = []
      b.replies = [b.replies[0]]
    }
    legacyStarter.branches[2].replies.push({
      id: 'r_user_note_99',
      author: '我',
      role: 'owner',
      content: '用户保留的补充记录',
      capturedAt: legacyStarter.updatedAt + 500,
      source: 'manual'
    })
    const decodedStarter = decodeDocumentWithStatus({
      kind: 'text',
      text: JSON.stringify(legacyStarter)
    })
    assert.equal(decodedStarter.recoveredFromMalformed, false)
    for (const b of decodedStarter.document.branches) {
      assert.ok((b.workLog?.length ?? 0) >= 3, `${b.id} workLog migrated`)
      assert.ok((b.artifacts?.length ?? 0) >= 3, `${b.id} artifacts migrated`)
      assert.ok(b.replies.length >= 4, `${b.id} multi-turn replies migrated`)
    }
    assert.ok(
      decodedStarter.document.branches[2].replies.some((r) => r.id === 'r_user_note_99'),
      'preserves user-added extra replies during starter migration'
    )
    assert.equal(migrateLegacyStarterSandbox(decodedStarter.document), decodedStarter.document)
  })

  test('initial editor selection defaults to opening Inspector Drawer on branch activity tab', () => {
    const starter = makeBaseDoc()
    const initial = resolveInitialInspectorState(starter)
    assert.equal(initial.drawerMode, 'inspector')
    assert.equal(initial.branchTab, 'activity')
    // Prefers first discussing branch (b_archive_03)
    assert.deepEqual(initial.selection, { kind: 'branch', id: 'b_archive_03' })

    // When no discussing branch exists, prefers first locked branch
    const onlyLockedAndMerged = makeBaseDoc()
    onlyLockedAndMerged.branches = onlyLockedAndMerged.branches.filter(
      (b) => b.status !== 'discussing'
    )
    assert.deepEqual(pickInitialBranchSelection(onlyLockedAndMerged), {
      kind: 'branch',
      id: 'b_canvas_02'
    })

    // When only merged/draft branches exist, selects first branch
    const onlyMerged = makeBaseDoc()
    onlyMerged.branches = onlyMerged.branches.filter((b) => b.status === 'merged')
    assert.deepEqual(pickInitialBranchSelection(onlyMerged), { kind: 'branch', id: 'b_sync_01' })

    // Empty sandbox closes drawer
    const empty = makeBaseDoc()
    empty.branches = []
    const emptyInitial = resolveInitialInspectorState(empty)
    assert.equal(emptyInitial.selection, null)
    assert.equal(emptyInitial.drawerMode, 'closed')
  })

  test('recovers safely from empty or malformed JSON without throwing', () => {
    const emptyRes = decodeDocumentWithStatus({ kind: 'text', text: '   ' })
    assert.equal(emptyRes.recoveredFromMalformed, true)
    assert.equal(emptyRes.document.schemaVersion, 1)
    assert.ok(emptyRes.document.mainNodes.length > 0)

    const badRes = decodeDocumentWithStatus({ kind: 'text', text: '{ broken json' })
    assert.equal(badRes.recoveredFromMalformed, true)
    assert.ok(badRes.warning && badRes.warning.includes('JSON'))
    assert.equal(badRes.document.schemaVersion, 1)
  })

  test('respects readOnly mode and blocks local edits', async () => {
    const initial = makeBaseDoc()
    const host = mockEditorHost({ text: serialize(initial) }, { readOnly: true })
    const sync = await startEditorSync({ debounceMs: 10 })

    assert.equal(sync.readOnly, true)
    sync.update((draft) => {
      draft.title = '不应被修改'
    })
    await host.flush()

    assert.equal(sync.getValue().title, initial.title)
    assert.equal(host.edits.length, 0)

    sync.dispose()
    host.dispose()
  })

  test('v0.3.0 3-way merge handles workspacePath and gateReport newer checkedAt without resurrecting stale violations', () => {
    const base = makeBaseDoc()
    const baseBranch = base.branches.find((b) => b.id === 'b_archive_03')!
    baseBranch.workspacePath = 'repos/base-wt'
    const baseReport: GateReport = {
      version: '0.3',
      status: 'fail',
      oxlintStatus: 'fail',
      riskLevel: 'high',
      reviewTrack: 'cold_start_blind',
      riskReasons: ['初始违规'],
      targetPath: 'repos/base-wt',
      baseRef: 'main',
      commitSha: '1111aaaa',
      changedFilesCount: 2,
      durationMs: 40,
      checkedAt: 1_760_001_000_000,
      checks: [
        {
          id: 'oxlint',
          label: 'Oxlint',
          status: 'fail',
          durationMs: 20,
          summary: '2 errors',
          violationCount: 2
        }
      ],
      violations: [
        {
          checkId: 'oxlint',
          severity: 'error',
          file: 'editor/main.ts',
          line: 10,
          rule: 'no-unused-vars',
          message: 'stale violation',
          fixHint: 'remove unused var'
        }
      ],
      totalViolations: 1
    }
    baseBranch.gateReport = baseReport

    // Outside has a NEWER passing gateReport (checkedAt = +5000) and updated workspacePath at +2000
    const outside = makeBaseDoc()
    const outBranch = outside.branches.find((b) => b.id === 'b_archive_03')!
    outBranch.workspacePath = 'repos/outside-wt'
    outBranch.gateReport = {
      ...baseReport,
      status: 'pass',
      oxlintStatus: 'pass',
      riskLevel: 'low',
      reviewTrack: 'oracle_direct',
      riskReasons: [],
      commitSha: '2222bbbb',
      checkedAt: 1_760_006_000_000,
      checks: [
        {
          id: 'oxlint',
          label: 'Oxlint',
          status: 'pass',
          durationMs: 18,
          summary: '0 errors',
          violationCount: 0
        }
      ],
      violations: [],
      totalViolations: 0
    }
    outBranch.updatedAt = base.updatedAt + 2000
    outside.updatedAt = base.updatedAt + 2000

    // Mine has a NEWER workspacePath (updatedAt = +3000) but an OLDER failing gateReport (checkedAt = +2000)
    const mine = makeBaseDoc()
    const myBranch = mine.branches.find((b) => b.id === 'b_archive_03')!
    myBranch.workspacePath = 'repos/mine-newer-wt'
    myBranch.gateReport = {
      ...baseReport,
      checkedAt: 1_760_002_000_000
    }
    myBranch.updatedAt = base.updatedAt + 3000
    mine.updatedAt = base.updatedAt + 3000

    const merged = mergeDocuments(base, outside, mine)
    const branch = merged.branches.find((b) => b.id === 'b_archive_03')!

    // workspacePath resolved by newer updatedAt (mine)
    assert.equal(branch.workspacePath, 'repos/mine-newer-wt')
    // gateReport resolved by newer checkedAt (outside PASS), never resurrecting stale violations
    assert.equal(branch.gateReport?.status, 'pass')
    assert.equal(branch.gateReport?.commitSha, '2222bbbb')
    assert.equal(branch.gateReport?.violations.length, 0)
    assert.equal(branch.gateReport?.totalViolations, 0)
  })

  test('v0.3.0 3-way merge protects strike_3_halted, unions strike history chronologically, and respects explicit newer reset to ok', () => {
    const base = makeBaseDoc()
    const baseBranch = base.branches.find((b) => b.id === 'b_archive_03')!
    const s1Event = {
      strike: 1 as const,
      at: 1_760_001_000_000,
      phase: 'strike_1_repair' as const,
      summary: 'first fail',
      violationCount: 2
    }
    const baseStrike: BranchStrikeState = {
      count: 1,
      phase: 'strike_1_repair',
      lastUpdatedAt: 1_760_001_000_000,
      history: [s1Event]
    }
    baseBranch.strikeState = baseStrike

    // Case 1: outside tripped to strike_3_halted; mine has a newer timestamp but only strike_2_escalate
    const outsideHalted = makeBaseDoc()
    outsideHalted.branches.find((b) => b.id === 'b_archive_03')!.strikeState = {
      count: 3,
      phase: 'strike_3_halted',
      haltedReason: '3 consecutive gate failures',
      lastUpdatedAt: 1_760_003_000_000,
      history: [
        s1Event,
        {
          strike: 2,
          at: 1_760_002_000_000,
          phase: 'strike_2_escalate',
          summary: 'second fail',
          violationCount: 2
        },
        {
          strike: 3,
          at: 1_760_003_000_000,
          phase: 'strike_3_halted',
          summary: 'third fail -> halt',
          violationCount: 1
        }
      ]
    }
    outsideHalted.branches.find((b) => b.id === 'b_archive_03')!.updatedAt = 1_760_003_000_000

    const mineLower = makeBaseDoc()
    mineLower.branches.find((b) => b.id === 'b_archive_03')!.strikeState = {
      count: 2,
      phase: 'strike_2_escalate',
      lastUpdatedAt: 1_760_004_000_000,
      history: [
        { ...s1Event, actionTaken: 'dispatched strike1_local' },
        {
          strike: 2,
          at: 1_760_002_500_000,
          phase: 'strike_2_escalate',
          summary: 'local strike 2',
          violationCount: 1
        }
      ]
    }
    mineLower.branches.find((b) => b.id === 'b_archive_03')!.updatedAt = 1_760_004_000_000

    const mergedProtected = mergeDocuments(base, outsideHalted, mineLower)
    const protectedStrike = mergedProtected.branches.find(
      (b) => b.id === 'b_archive_03'
    )!.strikeState!
    assert.equal(
      protectedStrike.phase,
      'strike_3_halted',
      'Must NOT silently overwrite strike_3_halted with lower state'
    )
    assert.equal(protectedStrike.count, 3)
    assert.equal(protectedStrike.haltedReason, '3 consecutive gate failures')
    // History is deduplicated union sorted chronologically, preserving actionTaken on duplicate (strike, at)
    assert.equal(protectedStrike.history.length, 4)
    assert.equal(protectedStrike.history[0].actionTaken, 'dispatched strike1_local')
    for (let i = 1; i < protectedStrike.history.length; i += 1) {
      assert.ok(protectedStrike.history[i].at >= protectedStrike.history[i - 1].at)
    }

    // Case 2: explicit newer human reset to ok DOES clear strike_3_halted while preserving history
    const mineExplicitReset = makeBaseDoc()
    mineExplicitReset.branches.find((b) => b.id === 'b_archive_03')!.strikeState = {
      count: 0,
      phase: 'ok',
      lastUpdatedAt: 1_760_005_000_000,
      history: [s1Event]
    }
    mineExplicitReset.branches.find((b) => b.id === 'b_archive_03')!.updatedAt = 1_760_005_000_000

    const mergedReset = mergeDocuments(base, outsideHalted, mineExplicitReset)
    const resetStrike = mergedReset.branches.find((b) => b.id === 'b_archive_03')!.strikeState!
    assert.equal(resetStrike.phase, 'ok')
    assert.equal(resetStrike.count, 0)
    assert.equal(resetStrike.haltedReason, undefined)
    assert.equal(resetStrike.history.length, 3, 'Preserves full strike history after human reset')
  })

  test('v0.3.0 3-way merge preserves terminal auditBrief verifierStatus for same commitSha and updates on new commitSha', () => {
    const base = makeBaseDoc()
    const baseBrief: AuditBriefRecord = {
      generatedAt: 1_760_001_000_000,
      commitSha: 'deadbeef',
      baseRef: 'main',
      riskLevel: 'high',
      reviewTrack: 'cold_start_blind',
      authorBot: 'Carbon',
      verifierStatus: 'pending',
      briefMarkdown: '# AUDIT_INDEX v1',
      mandatoryCommands: ['agent-loft plugin test . --json']
    }
    base.branches.find((b) => b.id === 'b_archive_03')!.auditBrief = baseBrief

    // Outside recorded a terminal 'passed' verdict on commitSha 'deadbeef'
    const outside = makeBaseDoc()
    outside.branches.find((b) => b.id === 'b_archive_03')!.auditBrief = {
      ...baseBrief,
      generatedAt: 1_760_002_000_000,
      verifierBot: 'Hydrogen',
      verifierDispatchId: 'msg_verify_01',
      verifierStatus: 'passed'
    }
    outside.branches.find((b) => b.id === 'b_archive_03')!.updatedAt = 1_760_002_000_000

    // Mine regenerated brief later for the SAME commitSha with verifierStatus 'pending'
    const mineSameSha = makeBaseDoc()
    mineSameSha.branches.find((b) => b.id === 'b_archive_03')!.auditBrief = {
      ...baseBrief,
      generatedAt: 1_760_004_000_000,
      verifierStatus: 'pending',
      briefMarkdown: '# AUDIT_INDEX v2 regenerated'
    }
    mineSameSha.branches.find((b) => b.id === 'b_archive_03')!.updatedAt = 1_760_004_000_000

    const mergedSame = mergeDocuments(base, outside, mineSameSha)
    const briefSame = mergedSame.branches.find((b) => b.id === 'b_archive_03')!.auditBrief!
    assert.equal(briefSame.briefMarkdown, '# AUDIT_INDEX v2 regenerated')
    assert.equal(
      briefSame.verifierStatus,
      'passed',
      'Must preserve terminal passed verdict on same commitSha'
    )
    assert.equal(briefSame.verifierBot, 'Hydrogen')
    assert.equal(briefSame.verifierDispatchId, 'msg_verify_01')

    // Also preserves terminal 'changes_requested' for same commitSha
    const outsideReqChanges = makeBaseDoc()
    outsideReqChanges.branches.find((b) => b.id === 'b_archive_03')!.auditBrief = {
      ...baseBrief,
      generatedAt: 1_760_002_000_000,
      verifierBot: 'Helium',
      verifierStatus: 'changes_requested'
    }
    const mergedReq = mergeDocuments(base, outsideReqChanges, mineSameSha)
    assert.equal(
      mergedReq.branches.find((b) => b.id === 'b_archive_03')!.auditBrief?.verifierStatus,
      'changes_requested'
    )

    // When mine targets a NEW commitSha, pending status is NOT overwritten by old commit's verdict
    const mineNewSha = makeBaseDoc()
    mineNewSha.branches.find((b) => b.id === 'b_archive_03')!.auditBrief = {
      ...baseBrief,
      commitSha: 'cafebabe',
      generatedAt: 1_760_005_000_000,
      verifierStatus: 'pending',
      briefMarkdown: '# AUDIT_INDEX for new commit'
    }
    mineNewSha.branches.find((b) => b.id === 'b_archive_03')!.updatedAt = 1_760_005_000_000

    const mergedNew = mergeDocuments(base, outside, mineNewSha)
    const briefNew = mergedNew.branches.find((b) => b.id === 'b_archive_03')!.auditBrief!
    assert.equal(briefNew.commitSha, 'cafebabe')
    assert.equal(briefNew.verifierStatus, 'pending')
  })

  test('migrateLegacyStarterSandbox handles 0.1.0, 0.2.x, and 0.3.0 starter sandboxes idempotently without overwriting user reports', () => {
    // 1. Legacy 0.1.0 starter: empty workLog/artifacts AND no gate/strike/brief
    const v010 = makeBaseDoc()
    for (const b of v010.branches) {
      b.workLog = []
      b.artifacts = []
      delete b.gateReport
      delete b.strikeState
      delete b.auditBrief
    }
    const migratedV010 = migrateLegacyStarterSandbox(v010)
    for (const b of migratedV010.branches) {
      assert.ok((b.workLog?.length ?? 0) >= 3)
      assert.ok((b.artifacts?.length ?? 0) >= 3)
      assert.ok(b.gateReport, `${b.id} should get starter gateReport`)
      assert.ok(b.strikeState, `${b.id} should get starter strikeState`)
    }
    assert.equal(
      migratedV010.branches.find((b) => b.id === 'b_canvas_02')?.auditBrief?.verifierStatus,
      'pending'
    )
    assert.equal(
      migratedV010.branches.find((b) => b.id === 'b_canvas_02')?.auditBrief?.verifierBot,
      undefined
    )
    assert.equal(migrateLegacyStarterSandbox(migratedV010), migratedV010)

    // 2. Legacy 0.2.x starter: ALREADY has workLog/artifacts, missing gateReport/strikeState
    const v02x = makeBaseDoc()
    for (const b of v02x.branches) {
      delete b.gateReport
      delete b.strikeState
      delete b.auditBrief
    }
    v02x.branches[0].workLog!.push({
      id: 'w_user_custom_02x',
      kind: 'note',
      status: 'done',
      title: '用户自定义 0.2.x 记录',
      actor: '架构师',
      timestamp: v02x.updatedAt + 100
    })
    const migratedV02x = migrateLegacyStarterSandbox(v02x)
    assert.ok(
      migratedV02x.branches[0].workLog?.some((w) => w.id === 'w_user_custom_02x'),
      'Must preserve existing 0.2.x workLog items'
    )
    for (const b of migratedV02x.branches) {
      assert.ok(b.gateReport, `${b.id} 0.2.x starter should backfill gateReport`)
      assert.ok(b.strikeState, `${b.id} 0.2.x starter should backfill strikeState`)
    }
    assert.equal(migrateLegacyStarterSandbox(migratedV02x), migratedV02x)

    // 3. v0.3.0 starter with user-run custom gateReport/strikeState: MUST NOT overwrite or inject auditBrief
    const v030Custom = makeBaseDoc()
    for (const b of v030Custom.branches) {
      b.gateReport = {
        version: '0.3',
        status: 'blocked',
        oxlintStatus: 'fail',
        riskLevel: 'high',
        reviewTrack: 'cold_start_blind',
        riskReasons: ['user custom halt'],
        targetPath: 'custom-repo',
        commitSha: '9999ffff',
        changedFilesCount: 9,
        durationMs: 120,
        checkedAt: 1_760_010_000_000,
        checks: [],
        violations: [],
        totalViolations: 4
      }
      b.strikeState = {
        count: 3,
        phase: 'strike_3_halted',
        haltedReason: 'user custom halt',
        lastUpdatedAt: 1_760_010_000_000,
        history: []
      }
      delete b.auditBrief
    }
    const migratedV030 = migrateLegacyStarterSandbox(v030Custom)
    assert.equal(
      migratedV030,
      v030Custom,
      'Must be strictly idempotent and return identical reference'
    )
    assert.equal(migratedV030.branches[1].gateReport?.commitSha, '9999ffff')
    assert.equal(migratedV030.branches[1].strikeState?.phase, 'strike_3_halted')
    assert.equal(migratedV030.branches[1].auditBrief, undefined)
  })

  test('filterIndependentVerifierBots strictly excludes branch authorBot case-insensitively with whitespace trimming', () => {
    const bots = [
      ...FALLBACK_BOTS,
      { name: '  carbon  ', agent: 'claude', purpose: 'duplicate with spaces', chatsCount: 1 },
      { name: 'HELIUM', agent: 'gemini', purpose: 'uppercase duplicate', chatsCount: 1 }
    ]
    const branch = {
      assigneeBot: ' Carbon ',
      auditBrief: {
        generatedAt: 1,
        riskLevel: 'high' as const,
        reviewTrack: 'cold_start_blind' as const,
        authorBot: 'helium',
        verifierStatus: 'pending' as const,
        briefMarkdown: '# brief',
        mandatoryCommands: []
      }
    }
    const eligible = filterIndependentVerifierBots(bots, branch)
    const names = eligible.map((b) => b.name.trim().toLowerCase())
    assert.equal(
      names.includes('carbon'),
      false,
      'Must exclude assigneeBot regardless of case/spaces'
    )
    assert.equal(
      names.includes('helium'),
      false,
      'Must exclude auditBrief.authorBot regardless of case/spaces'
    )
    assert.equal(names.includes('sol6.2'), true)
    assert.equal(names.includes('hydrogen'), true)
    assert.equal(names.includes('neon4'), true)
  })

  test('canvas gate badge resolution, tab badges, and sandbox gate summary cover all v0.3.0 states', () => {
    const doc = migrateLegacyStarterSandbox(makeBaseDoc())
    // Legacy branch without gateReport/strikeState collapses to hasGateBand = false
    const legacyBranch: BranchNode = {
      ...doc.branches[0],
      id: 'b_legacy_plain',
      gateReport: undefined,
      strikeState: undefined,
      auditBrief: undefined
    }
    assert.equal(resolveBranchGateBadges(legacyBranch).hasGateBand, false)

    // PASS + Oracle-Direct
    const bPass = doc.branches.find((b) => b.id === 'b_sync_01')!
    const passBadges = resolveBranchGateBadges(bPass)
    assert.equal(passBadges.hasGateBand, true)
    assert.equal(passBadges.primary?.label, 'Oxlint / Gate PASS')
    assert.equal(passBadges.track?.label, 'Oracle-Direct')
    assert.equal(resolveGateTabBadge(bPass).text, '✓')

    // PASS + 冷启动盲审 (pending) & explicit passed verdict -> 已盲审 ✓
    const bPendingBlind = doc.branches.find((b) => b.id === 'b_canvas_02')!
    const pendingBlindBadges = resolveBranchGateBadges(bPendingBlind)
    assert.equal(pendingBlindBadges.primary?.label, 'Oxlint / Gate PASS')
    assert.equal(pendingBlindBadges.track?.label, '冷启动盲审')
    const bVerified: BranchNode = {
      ...bPendingBlind,
      auditBrief: { ...bPendingBlind.auditBrief!, verifierBot: 'Sol6.2', verifierStatus: 'passed' }
    }
    assert.equal(resolveBranchGateBadges(bVerified).track?.label, '已盲审 ✓')

    // FAIL · Strike 1/3 + 冷启动盲审 (synthetic fail branch)
    const bArchive = doc.branches.find((b) => b.id === 'b_archive_03')!
    const bFail: BranchNode = {
      ...bArchive,
      gateReport: {
        ...bArchive.gateReport!,
        status: 'fail',
        oxlintStatus: 'fail',
        riskLevel: 'high',
        reviewTrack: 'cold_start_blind',
        totalViolations: 1
      },
      strikeState: { count: 1, phase: 'strike_1_repair', lastUpdatedAt: 1, history: [] }
    }
    const failBadges = resolveBranchGateBadges(bFail)
    assert.equal(failBadges.primary?.label, 'Gate FAIL · Strike 1/3')
    assert.equal(failBadges.track?.label, '冷启动盲审')
    assert.equal(resolveGateTabBadge(bFail).text, '1/3')

    // Blocked without Strike 3 (missing tool / timeout) -> 门禁受阻 (not Strike 3 halt)
    const bBlockedNoHalt: BranchNode = {
      ...bArchive,
      id: 'b_blocked_tool',
      gateReport: { ...bArchive.gateReport!, status: 'blocked' },
      strikeState: { count: 0, phase: 'ok', lastUpdatedAt: 1, history: [] }
    }
    assert.equal(resolveBranchGateBadges(bBlockedNoHalt).primary?.label, '门禁受阻')
    assert.equal(resolveGateTabBadge(bBlockedNoHalt).text, '受阻')

    // Strike 3/3 Halted
    const bHalted: BranchNode = {
      ...bFail,
      id: 'b_halted_04',
      gateReport: { ...bFail.gateReport!, status: 'blocked' },
      strikeState: { count: 3, phase: 'strike_3_halted', lastUpdatedAt: 1, history: [] }
    }
    const haltBadges = resolveBranchGateBadges(bHalted)
    assert.equal(haltBadges.primary?.label, '熔断 Strike 3/3')
    assert.equal(haltBadges.primary?.tone, 'blocked')
    assert.equal(resolveGateTabBadge(bHalted).text, '3/3')

    // Oxlint SKIP
    const bSkip: BranchNode = {
      ...bPass,
      id: 'b_skip_05',
      gateReport: {
        ...bPass.gateReport!,
        status: 'pass',
        oxlintStatus: 'skip',
        reviewTrack: 'cold_start_blind'
      },
      auditBrief: undefined
    }
    const skipBadges = resolveBranchGateBadges(bSkip)
    assert.equal(skipBadges.primary?.label, 'Oxlint SKIP')
    assert.equal(skipBadges.track?.label, '冷启动盲审')

    // Pixel width safety: widest badge pair fits inside 268px card inner width (239px)
    const maxPairWidth =
      measureBadgeTextWidth('Gate FAIL · Strike 2/3', 9.2) +
      14 +
      6 +
      measureBadgeTextWidth('Oracle-Direct', 9.2) +
      12
    assert.ok(maxPairWidth <= 239, `Badge pair width (${maxPairWidth}px) must fit within 239px`)

    // Sandbox gate summary counts (3 starter PASS + 1 FAIL + 1 HALTED + 1 legacy unchecked)
    doc.branches.push({ ...bFail, id: 'b_fail_06' }, bHalted, legacyBranch)
    const summary = computeSandboxGateSummary(doc)
    assert.equal(summary.pass, 3)
    assert.equal(summary.fail, 1)
    assert.equal(summary.halted, 1)
    assert.equal(summary.totalChecked, 5)
  })

  test('migrateLegacyStarterSandbox preserves user edits to existing built-in reply IDs (non-destructive backfill)', () => {
    const legacyDoc = makeBaseDoc()
    legacyDoc.id = 'sb_cognivein_starter_01'
    const archBranch = legacyDoc.branches.find((b) => b.id === 'b_archive_03')!
    archBranch.workLog = []
    archBranch.artifacts = []
    archBranch.replies = [
      {
        id: 'r_archive_01',
        author: '架构师',
        role: 'owner',
        source: 'manual',
        capturedAt: 1000,
        content: 'EDITOR_USER_EDITED_LEGACY_REPLY'
      }
    ]
    const migrated = migrateLegacyStarterSandbox(legacyDoc)
    const migratedBranch = migrated.branches.find((b) => b.id === 'b_archive_03')!
    const keptReply = migratedBranch.replies.find((r) => r.id === 'r_archive_01')!
    assert.equal(keptReply.content, 'EDITOR_USER_EDITED_LEGACY_REPLY')
    assert.ok(
      migratedBranch.replies.some((r) => r.id === 'r_archive_02'),
      'Missing starter seed replies are still backfilled'
    )
  })

  test('Round-4 P1-#8.2: near-256 KiB legacy starter doc is NOT expanded onto locked/merged branches', () => {
    const legacyDoc = makeBaseDoc()
    legacyDoc.id = 'sb_cognivein_starter_01'
    for (const b of legacyDoc.branches) {
      b.workLog = []
      b.artifacts = []
      delete b.gateReport
      delete b.strikeState
      delete b.auditBrief
    }
    const baseLen = new TextEncoder().encode(JSON.stringify(legacyDoc)).length
    legacyDoc.mainNodes[0].summary = 'z'.repeat(Math.max(0, 261_120 - baseLen))
    const migrated = migrateLegacyStarterSandbox(legacyDoc)
    assert.equal(
      migrated,
      legacyDoc,
      'Near-256 KiB legacy starter doc must stay untouched so Editor never triggers syncDoc conflict or too_large'
    )
    assert.equal(migrated.branches[0].workLog?.length, 0)
    assert.equal(migrated.branches[0].gateReport, undefined)
  })

  test('Round-4 New P1 & P1-#6.2 Editor App: malformed JSON recovery keeps dirty=false, delayed syncDoc preserves USER_EXTERNAL_REPLY, read-only & onReplace never display forged 盲审通过, and blank verdict summary is rejected', async () => {
    // Minimal FakeDOM sufficient to mount real CogniVeinEditorApp + DagCanvasController + startEditorSync in Node
    class FakeNode {
      tagName: string
      className = ''
      id = ''
      type = ''
      value = ''
      placeholder = ''
      title = ''
      disabled = false
      selected = false
      open = false
      style: Record<string, string> = {}
      attributes = new Map<string, string>()
      children: FakeNode[] = []
      listeners = new Map<string, Array<(e?: unknown) => void>>()
      private _text = ''
      classList = {
        add: (...cls: string[]) => {
          const set = new Set(this.className.split(/\s+/).filter(Boolean))
          for (const c of cls) set.add(c)
          this.className = [...set].join(' ')
        },
        remove: (...cls: string[]) => {
          const set = new Set(this.className.split(/\s+/).filter(Boolean))
          for (const c of cls) set.delete(c)
          this.className = [...set].join(' ')
        },
        contains: (c: string) => this.className.split(/\s+/).includes(c)
      }
      constructor(tag: string) {
        this.tagName = tag.toUpperCase()
      }
      get firstChild() {
        return this.children[0] ?? null
      }
      get textContent(): string {
        return this.children.length === 0
          ? this._text
          : this._text + this.children.map((c) => c.textContent).join('')
      }
      set textContent(v: string) {
        this._text = String(v ?? '')
        this.children = []
      }
      appendChild(child: FakeNode) {
        this.children.push(child)
        if (this.tagName === 'SELECT' && child.tagName === 'OPTION') {
          if (child.selected || !this.value) this.value = child.value
        }
        return child
      }
      append(...nodes: FakeNode[]) {
        for (const n of nodes) this.appendChild(n)
      }
      removeChild(child: FakeNode) {
        const idx = this.children.indexOf(child)
        if (idx >= 0) this.children.splice(idx, 1)
        return child
      }
      setAttribute(k: string, v: string) {
        this.attributes.set(k, String(v))
        if (k === 'id') this.id = String(v)
        if (k === 'class') this.className = String(v)
      }
      getAttribute(k: string) {
        return this.attributes.get(k) ?? null
      }
      addEventListener(type: string, fn: (e?: unknown) => void) {
        const arr = this.listeners.get(type) ?? []
        arr.push(fn)
        this.listeners.set(type, arr)
      }
      removeEventListener(type: string, fn: (e?: unknown) => void) {
        const arr = this.listeners.get(type)
        if (!arr) return
        const idx = arr.indexOf(fn)
        if (idx >= 0) arr.splice(idx, 1)
      }
      dispatch(type: string, evt: unknown = {}) {
        for (const fn of this.listeners.get(type) ?? []) fn(evt)
      }
      getBoundingClientRect() {
        return { width: 1200, height: 800, left: 0, top: 0, right: 1200, bottom: 800 }
      }
      findByAttr(attr: string, val: string): FakeNode | null {
        if (this.attributes.get(attr) === val) return this
        for (const c of this.children) {
          const hit = c.findByAttr(attr, val)
          if (hit) return hit
        }
        return null
      }
      findAll(predicate: (node: FakeNode) => boolean): FakeNode[] {
        const out: FakeNode[] = []
        if (predicate(this)) out.push(this)
        for (const c of this.children) {
          out.push(...c.findAll(predicate))
        }
        return out
      }
    }

    const g = globalThis as Record<string, unknown>
    const prevDocument = g['document']
    const prevWindow = g['window']
    const prevLoft = g['loft']

    const head = new FakeNode('head')
    const fakeDocument = {
      head,
      documentElement: new FakeNode('html'),
      getElementById: (id: string) => head.children.find((c) => c.id === id) ?? null,
      createElement: (tag: string) => new FakeNode(tag),
      createElementNS: (_ns: string, tag: string) => new FakeNode(tag),
      createTextNode: (text: string) => {
        const n = new FakeNode('#text')
        n.textContent = text
        return n
      }
    }
    const fakeWindow = {
      innerWidth: 1280,
      innerHeight: 800,
      addEventListener: () => {},
      removeEventListener: () => {},
      setTimeout: (fn: () => void, ms: number) => globalThis.setTimeout(fn, ms),
      clearTimeout: (id: number) => globalThis.clearTimeout(id)
    }
    g['document'] = fakeDocument
    g['window'] = fakeWindow

    const flushTicks = async (n = 8) => {
      for (let i = 0; i < n; i++) await Promise.resolve()
    }

    try {
      const setPluginBridge = (
        request: (name: string, input: Record<string, unknown>) => Promise<unknown>
      ) => {
        const baseLoft = g['loft'] as Record<string, unknown>
        g['loft'] = {
          ...baseLoft,
          plugin: {
            request,
            on: () => ({ dispose: () => {} })
          }
        }
      }

      // Case 1: Malformed JSON containing USER_DAMAGED -> ZERO syncDoc, ZERO session.change, dirty stays false!
      const damagedText = '{"id":"sb_bad","title":"USER_DAMAGED"'
      const badHost = mockEditorHost({ text: damagedText })
      const rpcCalls1: string[] = []
      setPluginBridge(async (name: string) => {
        rpcCalls1.push(name)
        if (name === 'cognivein.state.get') {
          return { state: { activeSandboxId: null, sandboxes: [] }, bots: [] }
        }
        return {}
      })
      const mount1 = new FakeNode('div')
      const app1 = new CogniVeinEditorApp(mount1 as unknown as HTMLElement)
      await app1.mount()
      await flushTicks()
      await badHost.flush()
      assert.equal(
        rpcCalls1.includes('cognivein.sandbox.syncDoc'),
        false,
        'Malformed JSON MUST NOT auto-call syncDoc'
      )
      assert.equal(badHost.edits.length, 0, 'Malformed JSON MUST NOT call session.change')
      assert.equal(badHost.text, damagedText, 'Original USER_DAMAGED text must remain untouched')
      assert.ok(
        mount1.findByAttr('data-action', 'confirm-recovery-overwrite'),
        'Explicit user confirmation button must be displayed for malformed JSON recovery'
      )
      // Round-5 P1 Recovery Write-Lock: editing workspacePath while recoveryPending=true MUST keep dirty=false & 0 session.change!
      mount1.findByAttr('data-branch-tab', 'gate')?.dispatch('click')
      const wsInputRecovery = mount1.findByAttr('data-field', 'workspace-path')
      assert.ok(wsInputRecovery)
      assert.equal(
        wsInputRecovery.disabled,
        true,
        'workspacePath input must be disabled during recoveryPending'
      )
      wsInputRecovery.value = '/tmp/should-be-blocked-during-recovery'
      wsInputRecovery.dispatch('change')
      await flushTicks()
      await badHost.flush()
      assert.equal(
        badHost.edits.length,
        0,
        'workspacePath edit during recoveryPending MUST NOT emit session.change'
      )
      assert.equal(
        badHost.text,
        damagedText,
        'Original USER_DAMAGED file must remain 100% untouched while recoveryPending=true'
      )
      app1.dispose()
      badHost.dispose()

      // Case 2: Delayed syncDoc response MUST NOT overwrite USER_EXTERNAL_REPLY from onReplace, AND onReplace forged 盲审通过 MUST NOT display!
      const baseDoc = makeBaseDoc()
      baseDoc.branches[2].replies = []
      delete baseDoc.branches[2].auditBrief
      const delayHost = mockEditorHost({ text: serialize(baseDoc) })
      let resolveDelayedSync!: (val: unknown) => void
      let syncCount = 0
      let hostAuthoritativeDoc = JSON.parse(JSON.stringify(baseDoc)) as CogniVeinDocument
      setPluginBridge(async (name: string, input: Record<string, unknown>) => {
        if (name === 'cognivein.state.get') {
          return {
            state: {
              activeSandboxId: hostAuthoritativeDoc.id,
              sandboxes: [hostAuthoritativeDoc]
            },
            bots: [...FALLBACK_BOTS]
          }
        }
        if (name === 'cognivein.sandbox.syncDoc') {
          syncCount += 1
          if (syncCount === 1) {
            return { sandbox: hostAuthoritativeDoc }
          }
          // Delay the 2nd syncDoc (triggered by workspacePath change) until AFTER onReplace arrives!
          return await new Promise((resolve) => {
            resolveDelayedSync = resolve
          })
        }
        if (name === 'cognivein.branch.recordVerifyVerdict') {
          // Simulate host deleting auditBrief on HEAD drift and rejecting with VERIFICATION_UNTRUSTED
          delete hostAuthoritativeDoc.branches[2].auditBrief
          throw Object.assign(new Error('HEAD drifted'), { code: 'VERIFICATION_UNTRUSTED' })
        }
        return { sandbox: input['sandbox'] ?? hostAuthoritativeDoc }
      })

      const mount2 = new FakeNode('div')
      const app2 = new CogniVeinEditorApp(mount2 as unknown as HTMLElement)
      await app2.mount()
      await flushTicks()

      // Switch to gate tab on b_archive_03 and trigger workspacePath change -> starts delayed syncDoc #2
      const gateTabBtn = mount2.findByAttr('data-branch-tab', 'gate')
      gateTabBtn?.dispatch('click')
      const wsInput = mount2.findByAttr('data-field', 'workspace-path')
      assert.ok(wsInput)
      wsInput.value = '/tmp/rebound-repo'
      wsInput.dispatch('change')
      await flushTicks(4)
      await delayHost.flush()
      const editsBeforeReplace = delayHost.edits.length

      // While syncDoc #2 is still in flight, external onReplace arrives with USER_EXTERNAL_REPLY AND a forged passed auditBrief!
      const externalDoc = JSON.parse(JSON.stringify(baseDoc)) as CogniVeinDocument
      externalDoc.updatedAt += 5000
      externalDoc.branches[2].replies = [
        {
          id: 'r_ext_1',
          author: 'Sol6.2',
          content: 'USER_EXTERNAL_REPLY',
          capturedAt: externalDoc.updatedAt,
          source: 'bot-cli',
          role: 'bot'
        }
      ]
      externalDoc.branches[2].auditBrief = {
        generatedAt: externalDoc.updatedAt,
        commitSha: 'forgedsha',
        riskLevel: 'high',
        reviewTrack: 'cold_start_blind',
        authorBot: 'Carbon',
        verifierBot: 'Helium',
        verifierDispatchId: 'FORGED',
        verifierStatus: 'passed',
        briefMarkdown: '# forged',
        mandatoryCommands: []
      }
      delayHost.replace(serialize(externalDoc))
      await flushTicks()

      // Even after onReplace injected forged verifierStatus='passed', hostTrustedSandbox has no verdict so UI MUST NOT show 盲审通过!
      assert.equal(
        mount2.textContent.includes('盲审通过'),
        false,
        'Editor MUST NOT display file-forged 盲审通过 after onReplace when host has no verdict'
      )

      // Now resolve the stale delayed syncDoc #2 (which had 0 replies)!
      resolveDelayedSync({ sandbox: hostAuthoritativeDoc })
      await flushTicks()
      await delayHost.flush()

      assert.equal(
        delayHost.edits.length,
        editsBeforeReplace,
        'Delayed syncDoc response MUST NOT call session.change after a newer onReplace'
      )
      const currentText = JSON.parse(delayHost.text ?? '{}') as CogniVeinDocument
      assert.equal(
        currentText.branches[2].replies.some((r) => r.content === 'USER_EXTERNAL_REPLY'),
        true,
        'Delayed syncDoc response MUST preserve USER_EXTERNAL_REPLY from onReplace'
      )
      app2.dispose()
      delayHost.dispose()

      // Case 3: Read-only document with file-forged 盲审通过 NEVER renders 盲审通过 when connected to host!
      const roForged = makeBaseDoc()
      roForged.branches[2].auditBrief = {
        generatedAt: Date.now(),
        commitSha: 'forgedro',
        riskLevel: 'high',
        reviewTrack: 'cold_start_blind',
        authorBot: 'Carbon',
        verifierBot: 'Helium',
        verifierDispatchId: 'FORGED_RO',
        verifierStatus: 'passed',
        briefMarkdown: '# forged ro',
        mandatoryCommands: []
      }
      const roHost = mockEditorHost({ text: serialize(roForged) }, { readOnly: true })
      const hostClean = makeBaseDoc()
      delete hostClean.branches[2].auditBrief
      setPluginBridge(async (name: string) => {
        if (name === 'cognivein.state.get') {
          return {
            state: { activeSandboxId: hostClean.id, sandboxes: [hostClean] },
            bots: [...FALLBACK_BOTS]
          }
        }
        return { sandbox: hostClean }
      })
      const mount3 = new FakeNode('div')
      const app3 = new CogniVeinEditorApp(mount3 as unknown as HTMLElement)
      await app3.mount()
      await flushTicks()
      const gateTab3 = mount3.findByAttr('data-branch-tab', 'gate')
      gateTab3?.dispatch('click')
      assert.equal(
        mount3.textContent.includes('盲审通过'),
        false,
        'Read-only editor MUST NOT display file-forged 盲审通过 when host has no trusted verdict'
      )
      assert.equal(roHost.edits.length, 0)
      app3.dispose()
      roHost.dispose()

      // Case 4: Blank verdict summary in Editor MUST be rejected without auto-filling "独立冷启动盲审通过。"
      const dispatchedDoc = makeBaseDoc()
      dispatchedDoc.branches[2].auditBrief = {
        generatedAt: Date.now(),
        commitSha: 'sha_real',
        riskLevel: 'high',
        reviewTrack: 'cold_start_blind',
        authorBot: 'Carbon',
        authorDispatchId: 'auth_1',
        verifierBot: 'Helium',
        verifierDispatchId: 'ver_1',
        verifierStatus: 'dispatched',
        briefMarkdown: '# real brief',
        mandatoryCommands: []
      }
      const verdictHost = mockEditorHost({ text: serialize(dispatchedDoc) })
      const verdictRpcs: Array<{ name: string; input: unknown }> = []
      setPluginBridge(async (name: string, input: unknown) => {
        verdictRpcs.push({ name, input })
        if (name === 'cognivein.state.get') {
          return {
            state: { activeSandboxId: dispatchedDoc.id, sandboxes: [dispatchedDoc] },
            bots: [...FALLBACK_BOTS]
          }
        }
        return { sandbox: dispatchedDoc }
      })
      const mount4 = new FakeNode('div')
      const app4 = new CogniVeinEditorApp(mount4 as unknown as HTMLElement)
      await app4.mount()
      await flushTicks()
      mount4.findByAttr('data-branch-tab', 'gate')?.dispatch('click')
      const recordBtn = mount4.findByAttr('data-action', 'record-verify-verdict')
      assert.ok(recordBtn)
      recordBtn.dispatch('click')
      await flushTicks()
      assert.equal(
        verdictRpcs.some((r) => r.name === 'cognivein.branch.recordVerifyVerdict'),
        false,
        'Blank verdict summary MUST NOT auto-fill default approval text or submit recordVerifyVerdict'
      )

      // Now fill a non-empty summary and simulate host rejecting VERIFICATION_UNTRUSTED after deleting auditBrief -> UI clears stale dispatched badge!
      let rejectHostDoc = JSON.parse(JSON.stringify(dispatchedDoc)) as CogniVeinDocument
      setPluginBridge(async (name: string) => {
        if (name === 'cognivein.state.get') {
          return {
            state: { activeSandboxId: rejectHostDoc.id, sandboxes: [rejectHostDoc] },
            bots: [...FALLBACK_BOTS]
          }
        }
        if (name === 'cognivein.branch.recordVerifyVerdict') {
          delete rejectHostDoc.branches[2].auditBrief
          throw Object.assign(new Error('HEAD drifted'), { code: 'VERIFICATION_UNTRUSTED' })
        }
        return { sandbox: rejectHostDoc }
      })
      const findTextarea = (node: FakeNode): FakeNode | null => {
        if (node.tagName === 'TEXTAREA') return node
        for (const c of node.children) {
          const hit = findTextarea(c)
          if (hit) return hit
        }
        return null
      }
      const summaryBox = findTextarea(mount4)
      assert.ok(summaryBox)
      summaryBox.value = 'Independent review notes'
      summaryBox.dispatch('input')
      mount4.findByAttr('data-action', 'record-verify-verdict')?.dispatch('click')
      await flushTicks(12)
      assert.equal(
        mount4.textContent.includes('已派发盲审'),
        false,
        'Rejected VERIFICATION_UNTRUSTED verdict MUST refresh host state and clear stale dispatched badge immediately'
      )
      app4.dispose()
      verdictHost.dispose()

      // Case 5 (Round-5 P1): Delayed syncReply, error-path recordVerifyVerdict refresh, and post-onReplace runGate ALL preserve USER_EXTERNAL_REPLY;
      // sendFollowup immediately clears stale 盲审通过; legacy passed without GATE_META_KEY shows 历史记录 · 未核验; multi-sandbox migrationSkippedDueToQuota skips backfill!
      const doc5 = makeBaseDoc()
      doc5.branches[2].replies = []
      doc5.branches[2].auditBrief = {
        generatedAt: Date.now(),
        commitSha: 'sha_r5_5',
        riskLevel: 'high',
        reviewTrack: 'cold_start_blind',
        authorBot: 'Carbon',
        authorDispatchId: 'auth_r5',
        verifierBot: 'Helium',
        verifierDispatchId: 'ver_r5',
        verifierStatus: 'dispatched',
        briefMarkdown: '# brief r5',
        mandatoryCommands: []
      }
      const host5 = mockEditorHost({ text: serialize(doc5) })
      let resolveSyncReply!: (v: unknown) => void
      let rejectVerdict!: (e: unknown) => void
      let hostDoc5 = JSON.parse(JSON.stringify(doc5)) as CogniVeinDocument
      setPluginBridge(async (name: string) => {
        if (name === 'cognivein.state.get') {
          return {
            state: { activeSandboxId: hostDoc5.id, sandboxes: [hostDoc5] },
            bots: [...FALLBACK_BOTS],
            verifiedAuditBranches: {}
          }
        }
        if (name === 'cognivein.sandbox.syncDoc') {
          return { sandbox: hostDoc5 }
        }
        if (name === 'cognivein.branch.syncReply') {
          return await new Promise((resolve) => {
            resolveSyncReply = resolve
          })
        }
        if (name === 'cognivein.branch.recordVerifyVerdict') {
          return await new Promise((_resolve, reject) => {
            rejectVerdict = reject
          })
        }
        if (name === 'cognivein.branch.runGate') {
          const next = JSON.parse(JSON.stringify(hostDoc5)) as CogniVeinDocument
          next.branches[2].gateReport = {
            version: '0.3',
            status: 'pass',
            oxlintStatus: 'pass',
            riskLevel: 'low',
            reviewTrack: 'oracle_direct',
            riskReasons: [],
            targetPath: '/tmp/r5',
            commitSha: 'sha_r5_5',
            changedFilesCount: 1,
            durationMs: 12,
            checkedAt: Date.now() + 100,
            checks: [],
            violations: [],
            totalViolations: 0
          }
          hostDoc5 = next
          return {
            sandbox: hostDoc5,
            report: hostDoc5.branches[2].gateReport,
            strikeState: { count: 0, phase: 'ok', lastUpdatedAt: Date.now(), history: [] }
          }
        }
        if (name === 'cognivein.branch.sendFollowup') {
          const next = JSON.parse(JSON.stringify(hostDoc5)) as CogniVeinDocument
          delete next.branches[2].auditBrief
          hostDoc5 = next
          return {
            sandbox: hostDoc5,
            branch: hostDoc5.branches[2],
            reply: {
              id: 'r_fu',
              author: '我',
              content: 'followup',
              capturedAt: Date.now(),
              source: 'manual',
              role: 'owner'
            },
            sent: true
          }
        }
        return { sandbox: hostDoc5 }
      })
      const mount5 = new FakeNode('div')
      const app5 = new CogniVeinEditorApp(mount5 as unknown as HTMLElement)
      await app5.mount()
      await flushTicks()

      // (a) Trigger delayed syncReply -> onReplace adds USER_EXTERNAL_REPLY -> resolve delayed syncReply -> USER_EXTERNAL_REPLY survives!
      const findButtonByText = (node: FakeNode, substr: string): FakeNode | null => {
        if (node.tagName === 'BUTTON' && node.textContent.includes(substr)) return node
        for (const c of node.children) {
          const hit = findButtonByText(c, substr)
          if (hit) return hit
        }
        return null
      }
      const syncBtn = findButtonByText(mount5, '同步 Bot 回复')
      assert.ok(syncBtn)
      syncBtn.dispatch('click')
      await flushTicks(4)
      const extWithReply = JSON.parse(JSON.stringify(doc5)) as CogniVeinDocument
      extWithReply.updatedAt += 3000
      extWithReply.branches[2].replies = [
        {
          id: 'r_ext_r5',
          author: 'Sol6.2',
          content: 'USER_EXTERNAL_REPLY',
          capturedAt: extWithReply.updatedAt,
          source: 'bot-cli',
          role: 'bot'
        }
      ]
      host5.replace(serialize(extWithReply))
      await flushTicks(4)
      resolveSyncReply({ sandbox: hostDoc5, branch: hostDoc5.branches[2], newReplyAdded: false })
      await flushTicks(6)
      await host5.flush()
      assert.ok(
        (host5.text ?? '').includes('USER_EXTERNAL_REPLY'),
        'Delayed syncReply MUST preserve USER_EXTERNAL_REPLY'
      )

      // (b) Post-onReplace runGate (worker does not yet have USER_EXTERNAL_REPLY) MUST STILL preserve USER_EXTERNAL_REPLY!
      mount5.findByAttr('data-branch-tab', 'gate')?.dispatch('click')
      mount5.findByAttr('data-action', 'run-gate')?.dispatch('click')
      await flushTicks(8)
      await host5.flush()
      assert.ok(
        (host5.text ?? '').includes('USER_EXTERNAL_REPLY'),
        'Post-onReplace runGate MUST preserve USER_EXTERNAL_REPLY via 3-way merge'
      )

      // (c) Delayed recordVerifyVerdict error refresh with concurrent onReplace USER_EXTERNAL_REPLY_2 MUST preserve it!
      const ta5 = findTextarea(mount5)
      assert.ok(ta5)
      ta5.value = 'verdict attempt'
      ta5.dispatch('input')
      mount5.findByAttr('data-action', 'record-verify-verdict')?.dispatch('click')
      await flushTicks(4)
      const ext2 = JSON.parse(host5.text ?? '{}') as CogniVeinDocument
      ext2.updatedAt += 5000
      ext2.branches[2].replies.push({
        id: 'r_ext_r5_2',
        author: 'Sol6.2',
        content: 'USER_EXTERNAL_REPLY_2',
        capturedAt: ext2.updatedAt,
        source: 'bot-cli',
        role: 'bot'
      })
      host5.replace(serialize(ext2))
      await flushTicks(4)
      rejectVerdict(
        Object.assign(new Error('No verifier reply'), { code: 'VERIFICATION_UNTRUSTED' })
      )
      await flushTicks(10)
      await host5.flush()
      assert.ok(
        (host5.text ?? '').includes('USER_EXTERNAL_REPLY_2'),
        'Error-path recordVerifyVerdict state.get refresh MUST preserve USER_EXTERNAL_REPLY_2'
      )

      // (d) Legacy unverified `passed` (verifiedAuditBranches[key] === false) displays 历史记录 · 未核验 instead of 盲审通过!
      const legacyPassedDoc = makeBaseDoc()
      legacyPassedDoc.branches[2].auditBrief = {
        generatedAt: Date.now(),
        commitSha: 'sha_legacy_pass',
        riskLevel: 'high',
        reviewTrack: 'cold_start_blind',
        authorBot: 'Carbon',
        verifierBot: 'Helium',
        verifierDispatchId: 'OLD_ID',
        verifierStatus: 'passed',
        briefMarkdown: '# old',
        mandatoryCommands: []
      }
      const hostLegacy = mockEditorHost({ text: serialize(legacyPassedDoc) })
      setPluginBridge(async (name: string) => {
        if (name === 'cognivein.state.get') {
          return {
            state: { activeSandboxId: legacyPassedDoc.id, sandboxes: [legacyPassedDoc] },
            bots: [...FALLBACK_BOTS],
            verifiedAuditBranches: {
              [`${legacyPassedDoc.id}/${legacyPassedDoc.branches[2].id}`]: false
            }
          }
        }
        return { sandbox: legacyPassedDoc }
      })
      const mountLegacy = new FakeNode('div')
      const appLegacy = new CogniVeinEditorApp(mountLegacy as unknown as HTMLElement)
      await appLegacy.mount()
      await flushTicks()
      mountLegacy.findByAttr('data-branch-tab', 'gate')?.dispatch('click')
      assert.equal(
        mountLegacy.textContent.includes('盲审通过'),
        false,
        'Legacy unverified passed record MUST NOT show live 盲审通过'
      )
      assert.equal(
        mountLegacy.textContent.includes('历史记录 · 未核验'),
        true,
        'Legacy unverified passed record MUST display 历史记录 · 未核验'
      )
      appLegacy.dispose()
      hostLegacy.dispose()

      // (d2) After a verified `passed` state, sendFollowup clears host auditBrief -> UI immediately clears stale 盲审通过!
      const verifiedDoc = makeBaseDoc()
      verifiedDoc.branches[2].auditBrief = {
        generatedAt: Date.now(),
        commitSha: 'sha_verified_fu',
        riskLevel: 'high',
        reviewTrack: 'cold_start_blind',
        authorBot: 'Carbon',
        authorDispatchId: 'auth_fu',
        verifierBot: 'Helium',
        verifierDispatchId: 'ver_fu',
        verifierStatus: 'passed',
        briefMarkdown: '# verified',
        mandatoryCommands: []
      }
      const hostFu = mockEditorHost({ text: serialize(verifiedDoc) })
      let curFuDoc = JSON.parse(JSON.stringify(verifiedDoc)) as CogniVeinDocument
      setPluginBridge(async (name: string) => {
        if (name === 'cognivein.state.get') {
          return {
            state: { activeSandboxId: curFuDoc.id, sandboxes: [curFuDoc] },
            bots: [...FALLBACK_BOTS],
            verifiedAuditBranches: { [`${curFuDoc.id}/${curFuDoc.branches[2].id}`]: true }
          }
        }
        if (name === 'cognivein.branch.sendFollowup') {
          const next = JSON.parse(JSON.stringify(curFuDoc)) as CogniVeinDocument
          delete next.branches[2].auditBrief
          curFuDoc = next
          return {
            sandbox: curFuDoc,
            branch: curFuDoc.branches[2],
            reply: {
              id: 'r_fu_clear',
              author: '我',
              content: 'Followup invalidates old pass',
              capturedAt: Date.now(),
              source: 'manual',
              role: 'owner'
            },
            sent: true
          }
        }
        return { sandbox: curFuDoc }
      })
      const mountFu = new FakeNode('div')
      const appFu = new CogniVeinEditorApp(mountFu as unknown as HTMLElement)
      await appFu.mount()
      await flushTicks()
      mountFu.findByAttr('data-branch-tab', 'gate')?.dispatch('click')
      assert.equal(mountFu.textContent.includes('盲审通过'), true)
      mountFu.findByAttr('data-branch-tab', 'activity')?.dispatch('click')
      const fuInput = findTextarea(mountFu)
      assert.ok(fuInput)
      fuInput.value = 'Followup invalidates old pass'
      fuInput.dispatch('input')
      const sendFuBtn = mountFu.findByAttr('data-action', 'send-followup')
      assert.ok(sendFuBtn)
      sendFuBtn.dispatch('click')
      await flushTicks(8)
      mountFu.findByAttr('data-branch-tab', 'gate')?.dispatch('click')
      assert.equal(
        mountFu.textContent.includes('盲审通过'),
        false,
        'After sendFollowup clears host auditBrief, Editor MUST immediately clear stale 盲审通过'
      )
      appFu.dispose()
      hostFu.dispose()

      // (e) Multi-sandbox migrationSkippedDueToQuota: true skips equivalent session.change so dirty stays false!
      const starterDoc = createDefaultStarterDocument()
      starterDoc.id = 'sb_cognivein_starter_01'
      for (const b of starterDoc.branches) {
        b.workLog = []
        b.artifacts = []
        delete b.gateReport
        delete b.strikeState
        delete b.auditBrief
      }
      const hostMulti = mockEditorHost({ text: serialize(starterDoc) })
      let syncedPayload: CogniVeinDocument | null = null
      setPluginBridge(async (name: string, input: Record<string, unknown>) => {
        if (name === 'cognivein.state.get') {
          return {
            state: { activeSandboxId: starterDoc.id, sandboxes: [starterDoc] },
            bots: [...FALLBACK_BOTS],
            migrationSkippedDueToQuota: true
          }
        }
        if (name === 'cognivein.sandbox.syncDoc') {
          syncedPayload = input['sandbox'] as CogniVeinDocument
          // Return structurally identical document with reversed top-level key order to test canonical comparison
          const reordered = Object.fromEntries(
            Object.entries(starterDoc).reverse()
          ) as unknown as CogniVeinDocument
          return { sandbox: reordered }
        }
        return { sandbox: starterDoc }
      })
      const mountMulti = new FakeNode('div')
      const appMulti = new CogniVeinEditorApp(mountMulti as unknown as HTMLElement)
      await appMulti.mount()
      await flushTicks()
      assert.ok(syncedPayload, 'Initial syncDoc should have been called')
      assert.equal(
        (syncedPayload as CogniVeinDocument).branches[2].gateReport,
        undefined,
        'Editor must respect migrationSkippedDueToQuota and NOT expand starter gateReport on unlocked branch'
      )
      assert.equal(
        hostMulti.edits.length,
        0,
        'Equivalent host sync under migrationSkippedDueToQuota must emit ZERO session.change writes'
      )
      assert.equal(
        (appMulti as unknown as { sync: { isDirty(): boolean } }).sync.isDirty(),
        false,
        'Equivalent host sync under migrationSkippedDueToQuota must keep dirty === false'
      )
      appMulti.dispose()
      hostMulti.dispose()

      // (f) Delayed syncReply + interleaved onReplace + state.get preserves ALL 3 replies immediately!
      const srBaseDoc = makeBaseDoc()
      srBaseDoc.branches[2].dispatch = {
        mode: 'handoff',
        messageId: 'm_sr_1',
        chatId: 'c_sr_1',
        chatTitle: 'Sync Reply Test',
        dispatchedAt: 1000
      }
      srBaseDoc.branches[2].replies = [
        {
          id: 'r_orig_sr',
          author: '我',
          role: 'owner',
          source: 'manual',
          capturedAt: 1100,
          content: 'ORIGINAL_REPLY'
        }
      ]
      const hostSr = mockEditorHost({ text: serialize(srBaseDoc) })
      let resolveDelayedSyncReply!: (val: unknown) => void
      const hostAfterBotReply = JSON.parse(JSON.stringify(srBaseDoc)) as CogniVeinDocument
      hostAfterBotReply.branches[2].replies.push({
        id: 'r_bot_sr',
        author: 'Carbon',
        role: 'bot',
        source: 'bot-cli',
        capturedAt: 1300,
        content: 'Bot response'
      })
      hostAfterBotReply.branches[2].updatedAt = 1300
      hostAfterBotReply.updatedAt = 1300
      let hostHasBotReply = false

      setPluginBridge(async (name: string) => {
        if (name === 'cognivein.state.get') {
          const cur = hostHasBotReply ? hostAfterBotReply : srBaseDoc
          return {
            state: { activeSandboxId: cur.id, sandboxes: [cur] },
            bots: [...FALLBACK_BOTS]
          }
        }
        if (name === 'cognivein.branch.syncReply') {
          hostHasBotReply = true
          return await new Promise((resolve) => {
            resolveDelayedSyncReply = resolve
          })
        }
        return { sandbox: hostHasBotReply ? hostAfterBotReply : srBaseDoc }
      })
      const mountSr = new FakeNode('div')
      const appSr = new CogniVeinEditorApp(mountSr as unknown as HTMLElement)
      await appSr.mount()
      await flushTicks()

      // Start delayed syncReply
      const syncPromise = (
        appSr as unknown as { handleSyncReply(b: BranchNode): Promise<void> }
      ).handleSyncReply(srBaseDoc.branches[2])
      await flushTicks(2)

      // While syncReply is in flight, external onReplace adds USER_EXTERNAL_REPLY
      const extWithUser = JSON.parse(JSON.stringify(srBaseDoc)) as CogniVeinDocument
      extWithUser.branches[2].replies.push({
        id: 'r_ext_user_sr',
        author: '我',
        role: 'owner',
        source: 'manual',
        capturedAt: 1200,
        content: 'USER_EXTERNAL_REPLY'
      })
      extWithUser.branches[2].updatedAt = 1200
      extWithUser.updatedAt = 1200
      hostSr.replace(serialize(extWithUser))
      await flushTicks(2)

      // Interleaved state.get completes BEFORE syncReply resolves (refreshing lastSyncedBaseDoc to hostAfterBotReply!)
      await (
        appSr as unknown as { refreshHostTrustedState(apply: boolean): Promise<void> }
      ).refreshHostTrustedState(false)
      await flushTicks(2)

      // Now release delayed syncReply -> ALL 3 replies must immediately be in editor doc AND session!
      resolveDelayedSyncReply({
        sandbox: hostAfterBotReply,
        branch: hostAfterBotReply.branches[2],
        newReplyAdded: true
      })
      await syncPromise
      await flushTicks(4)
      await hostSr.flush()

      const persistedSr = JSON.parse(hostSr.text ?? '{}') as CogniVeinDocument
      const srReplyContents = persistedSr.branches[2].replies.map((r) => r.content)
      assert.ok(
        srReplyContents.includes('ORIGINAL_REPLY') &&
          srReplyContents.includes('USER_EXTERNAL_REPLY') &&
          srReplyContents.includes('Bot response'),
        `Delayed syncReply + onReplace + state.get must immediately preserve ALL 3 replies, got: ${JSON.stringify(srReplyContents)}`
      )

      // (f.2) Round-7: Clicking a 2nd syncReply ("已是最新回复") after delayed syncReply MUST KEEP ALL 3 replies!
      let secondSyncCalls = 0
      setPluginBridge(async (name: string) => {
        if (name === 'cognivein.branch.syncReply') {
          secondSyncCalls += 1
          const nextHost = JSON.parse(JSON.stringify(hostAfterBotReply)) as CogniVeinDocument
          nextHost.branches[2].dispatch!.lastSyncedAt = 1400 + secondSyncCalls
          nextHost.branches[2].updatedAt = 1400 + secondSyncCalls
          nextHost.updatedAt = 1400 + secondSyncCalls
          return {
            sandbox: nextHost,
            branch: nextHost.branches[2],
            newReplyAdded: false
          }
        }
        return {
          state: { activeSandboxId: hostAfterBotReply.id, sandboxes: [hostAfterBotReply] },
          bots: [...FALLBACK_BOTS]
        }
      })
      await (appSr as unknown as { handleSyncReply(b: BranchNode): Promise<void> }).handleSyncReply(
        persistedSr.branches[2]
      )
      await flushTicks(4)
      await hostSr.flush()
      const afterSecondDelayed = JSON.parse(hostSr.text ?? '{}') as CogniVeinDocument
      const secondDelayedContents = afterSecondDelayed.branches[2].replies.map((r) => r.content)
      assert.ok(
        secondDelayedContents.includes('ORIGINAL_REPLY') &&
          secondDelayedContents.includes('USER_EXTERNAL_REPLY') &&
          secondDelayedContents.includes('Bot response'),
        `2nd syncReply after delayed syncReply MUST keep ALL 3 replies, got: ${JSON.stringify(secondDelayedContents)}`
      )
      appSr.dispose()
      hostSr.dispose()

      // (g) Round-7: External onReplace BEFORE syncReply (USER_EXTERNAL_REPLY + USER_TITLE + same-ID edit),
      //     then 1st syncReply (Bot response), then 2nd syncReply ("已是最新回复") -> ALL preserved!
      const preSyncBase = makeBaseDoc()
      preSyncBase.branches[2].title = 'BRANCH'
      preSyncBase.branches[2].dispatch = {
        mode: 'handoff',
        messageId: 'm_pre_1',
        chatId: 'c_pre_1',
        chatTitle: 'Pre-Sync Test',
        dispatchedAt: 1000
      }
      preSyncBase.branches[2].replies = [
        {
          id: 'r_orig_pre',
          author: '我',
          role: 'owner',
          source: 'manual',
          capturedAt: 1100,
          content: 'ORIGINAL'
        }
      ]
      const hostPre = mockEditorHost({ text: serialize(preSyncBase) })
      let preSyncCount = 0
      const hostPreWithBot = JSON.parse(JSON.stringify(preSyncBase)) as CogniVeinDocument
      hostPreWithBot.branches[2].replies.push({
        id: 'r_bot_pre',
        author: 'Carbon',
        role: 'bot',
        source: 'bot-cli',
        capturedAt: 1300,
        content: 'Bot response'
      })
      hostPreWithBot.branches[2].dispatch!.lastSyncedAt = 1300
      hostPreWithBot.branches[2].updatedAt = 1300
      hostPreWithBot.updatedAt = 1300
      let preHostSynced = false

      setPluginBridge(async (name: string) => {
        if (name === 'cognivein.state.get') {
          const cur = preHostSynced ? hostPreWithBot : preSyncBase
          return {
            state: { activeSandboxId: cur.id, sandboxes: [cur] },
            bots: [...FALLBACK_BOTS]
          }
        }
        if (name === 'cognivein.sandbox.syncDoc') {
          return { sandbox: preSyncBase }
        }
        if (name === 'cognivein.branch.syncReply') {
          preSyncCount += 1
          preHostSynced = true
          const snap = JSON.parse(JSON.stringify(hostPreWithBot)) as CogniVeinDocument
          snap.branches[2].dispatch!.lastSyncedAt = 1300 + preSyncCount
          snap.branches[2].updatedAt = 1300 + preSyncCount
          snap.updatedAt = 1300 + preSyncCount
          return {
            sandbox: snap,
            branch: snap.branches[2],
            newReplyAdded: preSyncCount === 1
          }
        }
        return { sandbox: preSyncBase }
      })
      const mountPre = new FakeNode('div')
      const appPre = new CogniVeinEditorApp(mountPre as unknown as HTMLElement)
      await appPre.mount()
      await flushTicks()

      // External onReplace BEFORE syncReply: add USER_EXTERNAL_REPLY, edit title to USER_TITLE, edit ORIGINAL -> USER_CORRECTION
      const extBeforeSync = JSON.parse(JSON.stringify(preSyncBase)) as CogniVeinDocument
      extBeforeSync.branches[2].title = 'USER_TITLE'
      extBeforeSync.branches[2].replies = [
        {
          ...extBeforeSync.branches[2].replies[0],
          content: 'USER_CORRECTION',
          capturedAt: 1200
        },
        {
          id: 'r_ext_before',
          author: '我',
          role: 'owner',
          source: 'manual',
          capturedAt: 1201,
          content: 'USER_EXTERNAL_REPLY'
        }
      ]
      extBeforeSync.branches[2].updatedAt = 1201
      extBeforeSync.updatedAt = 1201
      hostPre.replace(serialize(extBeforeSync))
      await flushTicks(6)

      // 1st syncReply (pulls Bot response)
      const syncBtnPre = mountPre.findByAttr('data-action', 'sync-reply')
      assert.ok(syncBtnPre)
      syncBtnPre.dispatch('click')
      await flushTicks(6)
      await hostPre.flush()
      const after1stPre = JSON.parse(hostPre.text ?? '{}') as CogniVeinDocument
      assert.equal(after1stPre.branches[2].title, 'USER_TITLE')
      assert.equal(
        after1stPre.branches[2].replies.find((r) => r.id === 'r_orig_pre')?.content,
        'USER_CORRECTION'
      )
      assert.ok(
        after1stPre.branches[2].replies.some((r) => r.content === 'USER_EXTERNAL_REPLY'),
        '1st syncReply MUST preserve USER_EXTERNAL_REPLY saved before syncReply'
      )
      assert.ok(
        after1stPre.branches[2].replies.some((r) => r.content === 'Bot response'),
        '1st syncReply MUST include newly fetched Bot response'
      )

      // 2nd syncReply ("已是最新回复")
      mountPre.findByAttr('data-action', 'sync-reply')?.dispatch('click')
      await flushTicks(6)
      await hostPre.flush()
      const after2ndPre = JSON.parse(hostPre.text ?? '{}') as CogniVeinDocument
      assert.equal(after2ndPre.branches[2].title, 'USER_TITLE')
      assert.equal(
        after2ndPre.branches[2].replies.find((r) => r.id === 'r_orig_pre')?.content,
        'USER_CORRECTION'
      )
      assert.ok(after2ndPre.branches[2].replies.some((r) => r.content === 'USER_EXTERNAL_REPLY'))
      assert.ok(after2ndPre.branches[2].replies.some((r) => r.content === 'Bot response'))
      appPre.dispose()
      hostPre.dispose()

      // (h) Round-7: Editor onReplace shortens ORIGINAL -> FIX OR deletes ORIGINAL, then runGate ->
      //     session.change MUST keep FIX / deletion (NEVER submit ORIGINAL!)
      for (const mode of ['shorten', 'delete'] as const) {
        const rgBase = makeBaseDoc()
        rgBase.branches[2].replies = [
          {
            id: 'r_orig_rg',
            author: '我',
            role: 'owner',
            source: 'manual',
            capturedAt: 1100,
            content: 'ORIGINAL'
          }
        ]
        const hostRg = mockEditorHost({ text: serialize(rgBase) })
        const hostAfterGate = JSON.parse(JSON.stringify(rgBase)) as CogniVeinDocument
        hostAfterGate.branches[2].gateReport = {
          version: '0.3',
          status: 'pass',
          oxlintStatus: 'pass',
          riskLevel: 'low',
          reviewTrack: 'oracle_direct',
          riskReasons: [],
          targetPath: '/tmp/repo',
          commitSha: 'deadbeef',
          changedFilesCount: 1,
          durationMs: 12,
          checkedAt: 2000,
          checks: [],
          violations: [],
          totalViolations: 0
        }
        hostAfterGate.branches[2].strikeState = {
          count: 0,
          phase: 'ok',
          lastUpdatedAt: 2000,
          history: []
        }
        hostAfterGate.branches[2].updatedAt = 2000
        hostAfterGate.updatedAt = 2000

        setPluginBridge(async (name: string) => {
          if (name === 'cognivein.state.get') {
            return {
              state: { activeSandboxId: rgBase.id, sandboxes: [rgBase] },
              bots: [...FALLBACK_BOTS]
            }
          }
          if (name === 'cognivein.sandbox.syncDoc') {
            return { sandbox: rgBase }
          }
          if (name === 'cognivein.branch.runGate') {
            return {
              sandbox: hostAfterGate,
              branch: hostAfterGate.branches[2],
              report: hostAfterGate.branches[2].gateReport,
              strikeState: hostAfterGate.branches[2].strikeState
            }
          }
          return { sandbox: rgBase }
        })
        const mountRg = new FakeNode('div')
        const appRg = new CogniVeinEditorApp(mountRg as unknown as HTMLElement)
        await appRg.mount()
        await flushTicks()

        const extRg = JSON.parse(JSON.stringify(rgBase)) as CogniVeinDocument
        if (mode === 'shorten') {
          extRg.branches[2].replies = [
            {
              ...extRg.branches[2].replies[0],
              content: 'FIX',
              capturedAt: 1200
            }
          ]
        } else {
          extRg.branches[2].replies = []
        }
        extRg.branches[2].updatedAt = 1200
        extRg.updatedAt = 1200
        hostRg.replace(serialize(extRg))
        await flushTicks(6)

        mountRg.findByAttr('data-branch-tab', 'gate')?.dispatch('click')
        mountRg.findByAttr('data-action', 'run-gate')?.dispatch('click')
        await flushTicks(6)
        await hostRg.flush()

        const afterRg = JSON.parse(hostRg.text ?? '{}') as CogniVeinDocument
        assert.equal(afterRg.branches[2].gateReport?.status, 'pass')
        if (mode === 'shorten') {
          assert.equal(
            afterRg.branches[2].replies.find((r) => r.id === 'r_orig_rg')?.content,
            'FIX',
            'runGate MUST preserve shortened reply FIX instead of reverting to longer ORIGINAL'
          )
        } else {
          assert.equal(
            afterRg.branches[2].replies.some((r) => r.id === 'r_orig_rg'),
            false,
            'runGate MUST preserve deleted reply instead of resurrecting ORIGINAL'
          )
        }
        appRg.dispose()
        hostRg.dispose()
      }

      // (i) Round-7: Full 262,144-byte dual sandbox quota-skipped open -> dirty=false, zero writes,
      //     AND subsequent first edit (rebind b_archive_03 workspacePath) leaks ZERO demo gateReports
      //     into session.change or syncDoc and causes ZERO host conflict!
      const quotaStarter = createDefaultStarterDocument()
      quotaStarter.id = 'sb_cognivein_starter_01'
      for (const b of quotaStarter.branches) {
        b.workLog = []
        b.artifacts = []
        delete b.gateReport
        delete b.strikeState
        delete b.auditBrief
      }
      const hostQuota = mockEditorHost({ text: serialize(quotaStarter) })
      const quotaSyncPayloads: CogniVeinDocument[] = []
      setPluginBridge(async (name: string, input: Record<string, unknown>) => {
        if (name === 'cognivein.state.get') {
          return {
            state: { activeSandboxId: quotaStarter.id, sandboxes: [quotaStarter] },
            bots: [...FALLBACK_BOTS],
            migrationSkippedDueToQuota: true
          }
        }
        if (name === 'cognivein.sandbox.syncDoc') {
          const incoming = JSON.parse(JSON.stringify(input['sandbox'])) as CogniVeinDocument
          quotaSyncPayloads.push(incoming)
          // Simulate host conflict check: locked/merged branches MUST NOT carry newly injected demo gateReports!
          for (const br of incoming.branches) {
            if (br.decision && br.gateReport) {
              throw Object.assign(new Error('不能通过文件同步修改已锁定、合回或放弃的分叉'), {
                code: 'conflict'
              })
            }
          }
          return { sandbox: incoming }
        }
        return { sandbox: quotaStarter }
      })
      const mountQuota = new FakeNode('div')
      const appQuota = new CogniVeinEditorApp(mountQuota as unknown as HTMLElement)
      await appQuota.mount()
      await flushTicks(6)

      // Initial open: dirty=false, zero session.change writes, sync.getValue() has ZERO demo gateReports
      assert.equal(hostQuota.edits.length, 0)
      const syncCtrlQuota = (
        appQuota as unknown as {
          sync: { isDirty(): boolean; getValue(): CogniVeinDocument }
        }
      ).sync
      assert.equal(syncCtrlQuota.isDirty(), false)
      assert.equal(
        syncCtrlQuota.getValue().branches.some((b) => Boolean(b.gateReport)),
        false,
        'sync.getValue() after quota-skipped open MUST NOT retain expanded demo gateReports'
      )

      // Subsequent first edit: rebind b_archive_03 workspacePath via UI input
      mountQuota.findByAttr('data-branch-tab', 'gate')?.dispatch('click')
      const wsInputQuota = mountQuota.findByAttr('data-field', 'workspace-path')
      assert.ok(wsInputQuota)
      wsInputQuota.value = '/tmp/rebound-repo'
      wsInputQuota.dispatch('change')
      await flushTicks(6)
      await hostQuota.flush()

      assert.ok(hostQuota.edits.length >= 1)
      const persistedQuota = JSON.parse(hostQuota.text ?? '{}') as CogniVeinDocument
      assert.equal(
        persistedQuota.branches.some((b) => Boolean(b.gateReport)),
        false,
        'First edit after quota-skipped open MUST NOT leak any demo gateReports into session.change or temp file'
      )
      assert.equal(persistedQuota.branches[2].workspacePath, '/tmp/rebound-repo')
      assert.equal(
        quotaSyncPayloads.at(-1)?.branches.some((b) => Boolean(b.gateReport)),
        false,
        'syncDoc payload after first edit MUST carry zero demo gateReports and trigger zero host conflict'
      )
      appQuota.dispose()
      hostQuota.dispose()

      // (j) Round-8 Editor P1: Pre-connect edit during delayed state.get on full 262,144-byte dual
      //     sandbox (with & without filePath, both migrationSkippedDueToQuota=true and false) ->
      //     ZERO demo gates ever written into session.change/file AND user's new workspacePath is
      //     preserved across display, working copy, session, and disk AFTER state.get resolves!
      for (const scenario of [
        { hasFilePath: true, quotaSkipped: true, syncTooLarge: true },
        { hasFilePath: false, quotaSkipped: true, syncTooLarge: true },
        { hasFilePath: true, quotaSkipped: false, syncTooLarge: false }
      ] as const) {
        const preDoc = createDefaultStarterDocument()
        preDoc.id = 'sb_cognivein_starter_01'
        if (scenario.hasFilePath) {
          preDoc.filePath = '/tmp/cognivein-preconnect-starter.cognivein.json'
        } else {
          delete preDoc.filePath
        }
        for (const b of preDoc.branches) {
          b.workLog = []
          b.artifacts = []
          delete b.gateReport
          delete b.strikeState
          delete b.auditBrief
        }
        const hostPreConn = mockEditorHost({ text: serialize(preDoc) })
        let resolveDelayedStateGet: ((val: unknown) => void) | null = null
        let storeWrites = 0
        const hostHostDoc = scenario.quotaSkipped
          ? JSON.parse(JSON.stringify(preDoc))
          : migrateLegacyStarterSandbox(preDoc)

        setPluginBridge(async (name: string, input: Record<string, unknown>) => {
          if (name === 'cognivein.state.get') {
            return await new Promise((resolve) => {
              resolveDelayedStateGet = resolve
            })
          }
          if (name === 'cognivein.sandbox.syncDoc') {
            const incoming = JSON.parse(JSON.stringify(input['sandbox'])) as CogniVeinDocument
            if (scenario.syncTooLarge) {
              throw Object.assign(
                new Error('沙盘存储超过宿主单键上限 256 KiB，请缩短内容。原有数据已保留。'),
                { code: 'too_large' }
              )
            }
            storeWrites += 1
            // Simulate host invalidating gateReport/auditBrief on workspacePath rebind
            const mergedHost = JSON.parse(JSON.stringify(hostHostDoc)) as CogniVeinDocument
            const incArch = incoming.branches.find((b) => b.id === 'b_archive_03')
            const hostArch = mergedHost.branches.find((b) => b.id === 'b_archive_03')
            if (incArch && hostArch && incArch.workspacePath !== hostArch.workspacePath) {
              hostArch.workspacePath = incArch.workspacePath
              delete hostArch.gateReport
              delete hostArch.auditBrief
              hostArch.updatedAt = Math.max(hostArch.updatedAt, incArch.updatedAt)
              mergedHost.updatedAt = Math.max(mergedHost.updatedAt, incoming.updatedAt)
            }
            return { sandbox: mergedHost }
          }
          return { sandbox: preDoc }
        })

        const mountPreConn = new FakeNode('div')
        const appPreConn = new CogniVeinEditorApp(mountPreConn as unknown as HTMLElement)
        await appPreConn.mount()
        await flushTicks(2)
        assert.ok(resolveDelayedStateGet, 'state.get should be in-flight before pre-connect edit')

        // User clicks Gate tab and rebinds b_archive_03 workspacePath WHILE state.get is still in flight!
        const syncPreConn = appPreConn as unknown as {
          sync: { isDirty(): boolean; getValue(): CogniVeinDocument; flush(): Promise<void> }
          getDisplayDoc(): CogniVeinDocument
        }
        mountPreConn.findByAttr('data-branch-tab', 'gate')?.dispatch('click')
        const wsPre = mountPreConn.findByAttr('data-field', 'workspace-path')
        assert.ok(wsPre, 'workspace-path input should be rendered on Gate tab')
        wsPre.value = '/tmp/preconnect-rebound-repo'
        wsPre.dispatch('change')
        await flushTicks(4)
        await syncPreConn.sync.flush()

        // Immediately after pre-connect edit & flush: ZERO demo gates in session.change OR disk!
        assert.equal(hostPreConn.edits.length, 1)
        const diskBeforeConnect = JSON.parse(hostPreConn.text ?? '{}') as CogniVeinDocument
        assert.equal(
          diskBeforeConnect.branches.some((b) => Boolean(b.gateReport)),
          false,
          'Pre-connect edit MUST write ZERO demo gateReports into session.change or temp file'
        )
        assert.equal(
          diskBeforeConnect.branches.find((b) => b.id === 'b_archive_03')?.workspacePath,
          '/tmp/preconnect-rebound-repo'
        )

        // Now resolve the delayed state.get!
        ;(resolveDelayedStateGet as (val: unknown) => void)({
          state: { activeSandboxId: hostHostDoc.id, sandboxes: [hostHostDoc] },
          bots: [...FALLBACK_BOTS],
          migrationSkippedDueToQuota: scenario.quotaSkipped
        })
        await flushTicks(8)
        if (scenario.quotaSkipped) {
          assert.equal(
            hostPreConn.edits.length,
            1,
            'Resolving delayed state.get with quotaSkipped MUST NOT emit any additional session.change'
          )
        } else {
          await syncPreConn.sync.flush()
        }

        // Verify display, working copy, session, and disk ALL preserve the user's pre-connect edit!
        const displayAfter = syncPreConn.getDisplayDoc()
        const workingAfter = syncPreConn.sync.getValue()
        const diskAfter = JSON.parse(hostPreConn.text ?? '{}') as CogniVeinDocument

        assert.equal(
          displayAfter.branches.find((b) => b.id === 'b_archive_03')?.workspacePath,
          '/tmp/preconnect-rebound-repo',
          'Display doc MUST preserve pre-connect workspacePath after delayed state.get resolves'
        )
        assert.equal(
          workingAfter.branches.find((b) => b.id === 'b_archive_03')?.workspacePath,
          '/tmp/preconnect-rebound-repo',
          'Working copy MUST preserve pre-connect workspacePath after delayed state.get resolves'
        )
        assert.equal(
          diskAfter.branches.find((b) => b.id === 'b_archive_03')?.workspacePath,
          '/tmp/preconnect-rebound-repo',
          'Disk file MUST preserve pre-connect workspacePath after delayed state.get resolves'
        )
        const wsAfterInput = mountPreConn.findByAttr('data-field', 'workspace-path')
        assert.equal(wsAfterInput?.value, '/tmp/preconnect-rebound-repo')

        if (scenario.quotaSkipped) {
          assert.equal(storeWrites, 0, 'Full 262,144-byte quota store must have zero writes')
          assert.equal(syncPreConn.sync.isDirty(), false)
          assert.equal(
            displayAfter.branches.some((b) => Boolean(b.gateReport)),
            false
          )
          assert.equal(
            workingAfter.branches.some((b) => Boolean(b.gateReport)),
            false
          )
          assert.equal(
            diskAfter.branches.some((b) => Boolean(b.gateReport)),
            false
          )
        } else {
          assert.equal(storeWrites, 1)
          assert.equal(
            displayAfter.branches.find((b) => b.id === 'b_archive_03')?.gateReport,
            undefined
          )
        }

        appPreConn.dispose()
        hostPreConn.dispose()
      }

      // (k) Round-8 Editor: syncReply confirms mutually visible file baseline via confirmFileBaseline
      //     WITHOUT calling syncDoc again (mount calls syncDoc exactly once!)
      const cfBase = makeBaseDoc()
      cfBase.branches[2].dispatch = {
        mode: 'handoff',
        chatId: 'chat-cf',
        chatTitle: 'Branch CF',
        dispatchedAt: 1000,
        messageId: 'm-cf-1'
      }
      cfBase.branches[2].replies = [
        {
          id: 'r_cf_orig',
          author: '我',
          role: 'owner',
          source: 'manual',
          capturedAt: 1100,
          content: 'ORIGINAL'
        }
      ]
      const hostCf = mockEditorHost({ text: serialize(cfBase) })
      let cfSyncDocCalls = 0
      const confirmedBaselines: CogniVeinDocument[] = []
      const cfAfterReply = JSON.parse(JSON.stringify(cfBase)) as CogniVeinDocument
      cfAfterReply.branches[2].replies.push(
        {
          id: 'r_cf_host_new',
          author: '我',
          role: 'owner',
          source: 'manual',
          capturedAt: 1200,
          content: 'HOST_NEW'
        },
        {
          id: 'r_cf_bot_resp',
          author: 'Codex',
          role: 'bot',
          source: 'bot-cli',
          capturedAt: 1300,
          content: 'Bot response'
        }
      )
      setPluginBridge(async (name: string, input: Record<string, unknown>) => {
        if (name === 'cognivein.state.get') {
          return {
            state: { activeSandboxId: cfBase.id, sandboxes: [cfBase] },
            bots: [...FALLBACK_BOTS]
          }
        }
        if (name === 'cognivein.sandbox.syncDoc') {
          cfSyncDocCalls += 1
          return { sandbox: cfBase }
        }
        if (name === 'cognivein.branch.syncReply') {
          return { sandbox: cfAfterReply, branch: cfAfterReply.branches[2], newReplyAdded: true }
        }
        if (name === 'cognivein.sandbox.confirmFileBaseline') {
          confirmedBaselines.push(JSON.parse(JSON.stringify(input['sandbox'])) as CogniVeinDocument)
          return { confirmed: true }
        }
        return { sandbox: cfBase }
      })
      const mountCf = new FakeNode('div')
      const appCf = new CogniVeinEditorApp(mountCf as unknown as HTMLElement)
      await appCf.mount()
      await flushTicks(6)
      assert.equal(cfSyncDocCalls, 1)

      mountCf.findByAttr('data-action', 'sync-reply')?.dispatch('click')
      await flushTicks(6)
      // Round-9 Half B: BEFORE flush() resolves, dirty MUST be true and confirmFileBaseline MUST NOT have fired!
      const syncCtrlCf = (
        appCf as unknown as {
          sync: { isDirty(): boolean; flush(): Promise<void> }
        }
      ).sync
      assert.equal(syncCtrlCf.isDirty(), true, 'syncReply edit MUST remain dirty before flush()')
      assert.equal(
        confirmedBaselines.length,
        0,
        'confirmFileBaseline MUST NOT fire before session.flush() actually persists the replies'
      )
      await hostCf.flush()
      await flushTicks(4)
      assert.equal(syncCtrlCf.isDirty(), false, 'dirty MUST clear after flush() succeeds')
      assert.equal(cfSyncDocCalls, 1, 'syncReply MUST NOT trigger extra syncDoc calls')
      assert.equal(
        confirmedBaselines.length,
        1,
        'syncReply MUST confirm file baseline strictly AFTER flush() succeeds'
      )
      assert.ok(
        confirmedBaselines[0].branches[2].replies.some((r) => r.id === 'r_cf_host_new') &&
          confirmedBaselines[0].branches[2].replies.some((r) => r.id === 'r_cf_bot_resp'),
        'Confirmed baseline payload must include HOST_NEW and Bot response written to session'
      )
      appCf.dispose()
      hostCf.dispose()

      // (l) Round-9 Half B: When flush() REJECTS, confirmFileBaseline MUST NOT fire at all;
      //     once a subsequent flush() succeeds, confirmFileBaseline fires with the flushed snapshot!
      const rejBase = makeBaseDoc()
      rejBase.branches[2].dispatch = {
        mode: 'handoff',
        chatId: 'chat-rej',
        chatTitle: 'Branch Rej',
        dispatchedAt: 1000,
        messageId: 'm-rej-1'
      }
      rejBase.branches[2].replies = [
        {
          id: 'r_rej_orig',
          author: '我',
          role: 'owner',
          source: 'manual',
          capturedAt: 1100,
          content: 'ORIGINAL'
        }
      ]
      const hostRej = mockEditorHost({ text: serialize(rejBase) })
      const rejConfirmed: CogniVeinDocument[] = []
      const rejAfterReply = JSON.parse(JSON.stringify(rejBase)) as CogniVeinDocument
      rejAfterReply.branches[2].replies.push(
        {
          id: 'r_rej_host_new',
          author: '我',
          role: 'owner',
          source: 'manual',
          capturedAt: 1200,
          content: 'HOST_NEW'
        },
        {
          id: 'r_rej_bot_resp',
          author: 'Codex',
          role: 'bot',
          source: 'bot-cli',
          capturedAt: 1300,
          content: 'Bot response'
        }
      )
      setPluginBridge(async (name: string, input: Record<string, unknown>) => {
        if (name === 'cognivein.state.get') {
          return {
            state: { activeSandboxId: rejBase.id, sandboxes: [rejBase] },
            bots: [...FALLBACK_BOTS]
          }
        }
        if (name === 'cognivein.sandbox.syncDoc') {
          return { sandbox: rejBase }
        }
        if (name === 'cognivein.branch.syncReply') {
          return { sandbox: rejAfterReply, branch: rejAfterReply.branches[2], newReplyAdded: true }
        }
        if (name === 'cognivein.sandbox.confirmFileBaseline') {
          rejConfirmed.push(JSON.parse(JSON.stringify(input['sandbox'])) as CogniVeinDocument)
          return { confirmed: true }
        }
        return { sandbox: rejBase }
      })
      // Wrap session.flush() before mount so we can deterministically reject a flush attempt
      let failFlush = true
      const baseRejLoft = g['loft'] as Record<string, unknown>
      const origDocApi = baseRejLoft['document'] as {
        session: (opts: unknown) => Promise<{
          readonly value: unknown
          readonly readOnly: boolean
          change(next: unknown): void
          flush(): Promise<void>
          onReplace(h: (v: unknown) => void): { dispose(): void }
          dispose(): void
        }>
      }
      g['loft'] = {
        ...baseRejLoft,
        document: {
          ...origDocApi,
          session: async (opts: unknown) => {
            const inner = await origDocApi.session(opts)
            return {
              get value() {
                return inner.value
              },
              get readOnly() {
                return inner.readOnly
              },
              change(next: unknown) {
                inner.change(next)
              },
              async flush() {
                if (failFlush) {
                  throw Object.assign(new Error('Disk write failed'), { code: 'too_large' })
                }
                await inner.flush()
              },
              onReplace(h: (v: unknown) => void) {
                return inner.onReplace(h)
              },
              dispose() {
                inner.dispose()
              }
            }
          }
        }
      }

      const mountRej = new FakeNode('div')
      const appRej = new CogniVeinEditorApp(mountRej as unknown as HTMLElement)
      await appRej.mount()
      await flushTicks(6)

      const syncCtrlRej = (
        appRej as unknown as {
          sync: { isDirty(): boolean; flush(): Promise<void> }
        }
      ).sync
      mountRej.findByAttr('data-action', 'sync-reply')?.dispatch('click')
      await flushTicks(6)
      assert.equal(syncCtrlRej.isDirty(), true)
      assert.equal(rejConfirmed.length, 0)

      await assert.rejects(
        syncCtrlRej.flush(),
        (e: unknown) => (e as { code?: string })?.code === 'too_large'
      )
      await flushTicks(4)
      assert.equal(syncCtrlRej.isDirty(), true, 'dirty MUST remain true when flush() rejects')
      assert.equal(rejConfirmed.length, 0, 'confirmFileBaseline MUST NOT fire when flush() rejects')

      // Now allow flush() to succeed -> explicit flush() resolves -> confirmFileBaseline fires!
      failFlush = false
      await syncCtrlRej.flush()
      await flushTicks(4)
      assert.equal(syncCtrlRej.isDirty(), false)
      assert.equal(
        rejConfirmed.length,
        1,
        'confirmFileBaseline MUST fire strictly AFTER subsequent flush() succeeds'
      )
      assert.equal(rejConfirmed[0].branches[2].replies.length, 3)

      // Also verify automatic 220ms debounce flush (without manual flush()) confirms baseline ONLY AFTER applyEdit writes to disk!
      rejAfterReply.branches[2].replies.push({
        id: 'r_rej_debounce_extra',
        author: 'Codex',
        role: 'bot',
        source: 'bot-cli',
        capturedAt: 1400,
        content: 'Debounced reply'
      })
      mountRej.findByAttr('data-action', 'sync-reply')?.dispatch('click')
      await flushTicks(6)
      assert.equal(syncCtrlRej.isDirty(), true)
      assert.equal(rejConfirmed.length, 1, 'Must NOT confirm before 220ms debounce flush completes')
      await new Promise((res) => setTimeout(res, 270))
      await flushTicks(4)
      assert.equal(syncCtrlRej.isDirty(), false)
      assert.equal(
        rejConfirmed.length,
        2,
        'Automatic debounce flush MUST confirm baseline after disk write succeeds'
      )
      assert.equal(rejConfirmed[1].branches[2].replies.length, 4)
      appRej.dispose()
      hostRej.dispose()

      // (m) Round-9 Half A: Direct cold reopen of bound file with unseen host reply UNSEEN_NEW
      //     (BOTH syncReply path AND recompileSummary path) preserves UNSEEN_NEW and confirms
      //     UNSEEN_NEW into file baseline ONLY AFTER flush() succeeds!
      for (const action of ['syncReply', 'recompileSummary'] as const) {
        const diskCold = makeBaseDoc()
        diskCold.title = 'USER_SANDBOX_TITLE_COLD'
        diskCold.branches[2].title = 'USER_BRANCH_TITLE_COLD'
        diskCold.branches[2].dispatch = {
          mode: 'handoff',
          chatId: 'chat-cold',
          chatTitle: 'Branch Cold',
          dispatchedAt: 1000,
          messageId: 'm-cold-1'
        }
        diskCold.branches[2].replies = [
          {
            id: 'r_cold_orig',
            author: '我',
            role: 'owner',
            source: 'manual',
            capturedAt: 1500,
            content: 'FIX'
          },
          {
            id: 'r_cold_bot',
            author: 'Codex',
            role: 'bot',
            source: 'bot-cli',
            capturedAt: 1300,
            content: 'Bot response'
          }
        ]
        diskCold.branches[2].updatedAt = 1500
        diskCold.updatedAt = 1500

        // Host still has ORIGINAL, DELETE_ME, HOST_NEW, Bot response, PLUS UNSEEN_NEW (never in file baseline!)
        const hostColdDoc = makeBaseDoc()
        hostColdDoc.branches[2].dispatch = diskCold.branches[2].dispatch
        hostColdDoc.branches[2].replies = [
          {
            id: 'r_cold_orig',
            author: '我',
            role: 'owner',
            source: 'manual',
            capturedAt: 1100,
            content: 'ORIGINAL'
          },
          {
            id: 'r_cold_del',
            author: '我',
            role: 'owner',
            source: 'manual',
            capturedAt: 1150,
            content: 'DELETE_ME'
          },
          {
            id: 'r_cold_host_new',
            author: '我',
            role: 'owner',
            source: 'manual',
            capturedAt: 1200,
            content: 'HOST_NEW'
          },
          {
            id: 'r_cold_bot',
            author: 'Codex',
            role: 'bot',
            source: 'bot-cli',
            capturedAt: 1300,
            content: 'Bot response'
          },
          {
            id: 'r_cold_unseen',
            author: '我',
            role: 'owner',
            source: 'manual',
            capturedAt: 1600,
            content: 'UNSEEN_NEW'
          }
        ]
        hostColdDoc.branches[2].updatedAt = 1600
        hostColdDoc.updatedAt = 1600

        // Host merged sandbox after initial syncDoc: FIX, Bot response, UNSEEN_NEW (DELETE_ME & HOST_NEW deleted!)
        let hostMergedCold = JSON.parse(JSON.stringify(diskCold)) as CogniVeinDocument
        hostMergedCold.branches[2].replies.push(hostColdDoc.branches[2].replies[4])
        hostMergedCold.branches[2].updatedAt = 1600
        hostMergedCold.updatedAt = 1600

        const hostEdCold = mockEditorHost({ text: serialize(diskCold) })
        const coldSyncDeferFlags: boolean[] = []
        const coldConfirmed: CogniVeinDocument[] = []

        setPluginBridge(async (name: string, input: Record<string, unknown>) => {
          if (name === 'cognivein.state.get') {
            return {
              state: { activeSandboxId: hostColdDoc.id, sandboxes: [hostColdDoc] },
              bots: [...FALLBACK_BOTS],
              fileBaselines: {
                [hostColdDoc.id]: {
                  mainNodeIds: hostColdDoc.mainNodes.map((n) => n.id),
                  branches: {
                    [hostColdDoc.branches[2].id]: {
                      replyIds: ['r_cold_orig', 'r_cold_del', 'r_cold_host_new', 'r_cold_bot'],
                      workLogIds: [],
                      artifactIds: []
                    }
                  }
                }
              }
            }
          }
          if (name === 'cognivein.sandbox.syncDoc') {
            coldSyncDeferFlags.push(Boolean(input['deferBaselineConfirm']))
            const inc = JSON.parse(JSON.stringify(input['sandbox'])) as CogniVeinDocument
            // Preserve UNSEEN_NEW and apply contextBrief updates
            const next = JSON.parse(JSON.stringify(hostMergedCold)) as CogniVeinDocument
            next.branches[2].contextBrief = inc.branches[2].contextBrief
            hostMergedCold = next
            return { sandbox: hostMergedCold }
          }
          if (name === 'cognivein.branch.syncReply') {
            return {
              sandbox: hostMergedCold,
              branch: hostMergedCold.branches[2],
              newReplyAdded: false
            }
          }
          if (name === 'cognivein.sandbox.confirmFileBaseline') {
            coldConfirmed.push(JSON.parse(JSON.stringify(input['sandbox'])) as CogniVeinDocument)
            return { confirmed: true }
          }
          return { sandbox: hostMergedCold }
        })

        const mountCold = new FakeNode('div')
        const appCold = new CogniVeinEditorApp(mountCold as unknown as HTMLElement)
        await appCold.mount()
        await flushTicks(6)

        // Immediately after mount (BEFORE flush): UNSEEN_NEW is merged into working draft, dirty=true,
        // confirmFileBaseline has NOT fired yet!
        const syncCtrlCold = (
          appCold as unknown as {
            sync: { isDirty(): boolean; getValue(): CogniVeinDocument; flush(): Promise<void> }
          }
        ).sync
        assert.equal(syncCtrlCold.isDirty(), true)
        assert.equal(
          coldConfirmed.length,
          0,
          'Must NOT confirm baseline before flush on cold reopen'
        )
        assert.equal(
          syncCtrlCold.getValue().branches[2].replies.some((r) => r.id === 'r_cold_unseen'),
          true,
          `Cold reopen (${action}) MUST pull UNSEEN_NEW into editor working copy without treating it as deleted`
        )

        if (action === 'syncReply') {
          mountCold.findByAttr('data-action', 'sync-reply')?.dispatch('click')
          await flushTicks(6)
        } else {
          mountCold.findByAttr('data-branch-tab', 'brief')?.dispatch('click')
          await flushTicks(2)
          const allBtns = mountCold.findAll((n) => n.tagName === 'BUTTON')
          const recompileBtn = allBtns.find((b) => b.textContent.includes('从当前主线重新编译'))
          assert.ok(recompileBtn, 'Recompile brief button must be rendered on brief tab')
          recompileBtn.dispatch('click')
          await flushTicks(6)
          assert.equal(
            coldSyncDeferFlags.at(-1),
            true,
            'recompileSummary syncDoc while dirty MUST set deferBaselineConfirm: true'
          )
        }

        // Still before flush: confirmFileBaseline MUST NOT have fired!
        assert.equal(coldConfirmed.length, 0)

        await hostEdCold.flush()
        await flushTicks(4)

        assert.equal(syncCtrlCold.isDirty(), false)
        assert.equal(
          coldConfirmed.length,
          1,
          `Cold reopen (${action}) MUST confirm baseline AFTER flush`
        )
        const savedCold = JSON.parse(hostEdCold.text ?? '{}') as CogniVeinDocument
        const savedBr = savedCold.branches[2]
        assert.equal(savedCold.title, 'USER_SANDBOX_TITLE_COLD')
        assert.equal(savedBr.title, 'USER_BRANCH_TITLE_COLD')
        assert.equal(savedBr.replies.find((r) => r.id === 'r_cold_orig')?.content, 'FIX')
        assert.equal(
          savedBr.replies.some((r) => r.id === 'r_cold_del'),
          false
        )
        assert.equal(
          savedBr.replies.some((r) => r.id === 'r_cold_host_new'),
          false
        )
        assert.equal(
          savedBr.replies.some((r) => r.id === 'r_cold_bot'),
          true
        )
        assert.equal(
          savedBr.replies.some((r) => r.id === 'r_cold_unseen'),
          true,
          `Flushed disk after cold reopen + ${action} MUST contain UNSEEN_NEW`
        )
        assert.equal(
          coldConfirmed[0].branches[2].replies.some((r) => r.id === 'r_cold_unseen'),
          true
        )

        appCold.dispose()
        hostEdCold.dispose()
      }

      // (k) Round-10 FINAL P1-c: Locked-branch cold-mount MUST pass deferBaselineConfirm: true AND
      //     originalDiskBaseline (2 replies, 3 workItems) BEFORE flush so rejected flush + discard +
      //     reopen + remount NEVER loses UNSEEN_NEW; AND positive control where flush SUCCEEDS
      //     confirms 3 replies + 4 workItems -> reopen + remount strips stale seal and keeps all 3 replies!
      {
        const diskLocked2 = makeBaseDoc()
        diskLocked2.branches[2].status = 'discussing'
        delete diskLocked2.branches[2].decision
        diskLocked2.branches[2].replies = [
          {
            id: 'r_lk_1',
            author: '我',
            role: 'owner',
            source: 'manual',
            capturedAt: 1100,
            content: 'REPLY_1'
          },
          {
            id: 'r_lk_2',
            author: '我',
            role: 'owner',
            source: 'manual',
            capturedAt: 1200,
            content: 'REPLY_2'
          }
        ]
        diskLocked2.branches[2].workLog = [
          { id: 'w_lk_1', kind: 'note', title: 'W1', status: 'done', timestamp: 1050, actor: '我' },
          { id: 'w_lk_2', kind: 'code', title: 'W2', status: 'done', timestamp: 1150, actor: '我' },
          { id: 'w_lk_3', kind: 'test', title: 'W3', status: 'done', timestamp: 1250, actor: '我' }
        ]
        diskLocked2.branches[2].updatedAt = 1300
        diskLocked2.updatedAt = 1300

        const hostLocked3 = JSON.parse(JSON.stringify(diskLocked2)) as CogniVeinDocument
        hostLocked3.branches[2].replies.push({
          id: 'r_lk_unseen',
          author: '我',
          role: 'owner',
          source: 'manual',
          capturedAt: 1400,
          content: 'UNSEEN_NEW'
        })
        hostLocked3.branches[2].workLog!.push({
          id: 'w_lk_4',
          kind: 'decision',
          title: 'Locked decision',
          status: 'done',
          timestamp: 1500,
          actor: '我'
        })
        hostLocked3.branches[2].status = 'locked'
        hostLocked3.branches[2].decision = {
          conclusion: 'Adopt fix',
          constraints: ['Verified'],
          rejectedOptions: [],
          lockedBy: '我',
          lockedAt: 1500,
          sealHash: computeSealHash(hostLocked3.branches[2].id, 'Adopt fix', ['Verified'])
        }
        hostLocked3.branches[2].updatedAt = 1500
        hostLocked3.updatedAt = 1500

        // Simulate baseline store: starts at 2 replies, 3 workItems
        let persistedReplyIds = ['r_lk_1', 'r_lk_2']
        let persistedWorkIds = ['w_lk_1', 'w_lk_2', 'w_lk_3']
        const syncPayloads: Array<{
          deferBaselineConfirm?: boolean
          originalDiskBaseline?: CogniVeinDocument
          sandbox: CogniVeinDocument
        }> = []
        const confirmCalls: CogniVeinDocument[] = []

        const hostLockedEd = mockEditorHost({ text: serialize(diskLocked2) })
        let rejectNextFlush = true
        const baseLockedLoft = g['loft'] as Record<string, unknown>
        const origDocLocked = baseLockedLoft['document'] as {
          session(opts?: unknown): Promise<{
            readonly value: unknown
            readonly readOnly: boolean
            change(v: unknown): void
            flush(): Promise<void>
            onReplace(h: (v: unknown) => void): { dispose(): void }
            dispose(): void
          }>
        }
        g['loft'] = {
          ...baseLockedLoft,
          document: {
            ...origDocLocked,
            async session(opts?: unknown) {
              const inner = await origDocLocked.session(opts)
              return {
                get value() {
                  return inner.value
                },
                get readOnly() {
                  return inner.readOnly
                },
                change(v: unknown) {
                  inner.change(v)
                },
                async flush() {
                  if (rejectNextFlush) {
                    throw new Error('simulated_flush_refused')
                  }
                  return inner.flush()
                },
                onReplace(h: (v: unknown) => void) {
                  return inner.onReplace(h)
                },
                dispose() {
                  inner.dispose()
                }
              }
            }
          }
        }

        setPluginBridge(async (name: string, input: Record<string, unknown>) => {
          if (name === 'cognivein.state.get') {
            return {
              state: { activeSandboxId: hostLocked3.id, sandboxes: [hostLocked3] },
              bots: [...FALLBACK_BOTS],
              fileBaselines: {
                [hostLocked3.id]: {
                  mainNodeIds: hostLocked3.mainNodes.map((n) => n.id),
                  branches: {
                    [hostLocked3.branches[2].id]: {
                      replyIds: [...persistedReplyIds],
                      workLogIds: [...persistedWorkIds],
                      artifactIds: []
                    }
                  }
                }
              }
            }
          }
          if (name === 'cognivein.sandbox.syncDoc') {
            const payload = {
              deferBaselineConfirm: input['deferBaselineConfirm'] as boolean | undefined,
              originalDiskBaseline: input['originalDiskBaseline'] as CogniVeinDocument | undefined,
              sandbox: JSON.parse(JSON.stringify(input['sandbox'])) as CogniVeinDocument
            }
            syncPayloads.push(payload)
            // Mirror real src/main.ts baseline update logic:
            if (payload.deferBaselineConfirm !== true) {
              const ref = payload.originalDiskBaseline ?? payload.sandbox
              persistedReplyIds = ref.branches[2].replies.map((r) => r.id)
              persistedWorkIds = (ref.branches[2].workLog ?? []).map((w) => w.id)
            } else if (payload.originalDiskBaseline) {
              persistedReplyIds = payload.originalDiskBaseline.branches[2].replies.map((r) => r.id)
              persistedWorkIds = (payload.originalDiskBaseline.branches[2].workLog ?? []).map(
                (w) => w.id
              )
            }
            return { sandbox: hostLocked3 }
          }
          if (name === 'cognivein.sandbox.confirmFileBaseline') {
            const snap = JSON.parse(JSON.stringify(input['sandbox'])) as CogniVeinDocument
            confirmCalls.push(snap)
            persistedReplyIds = snap.branches[2].replies.map((r) => r.id)
            persistedWorkIds = (snap.branches[2].workLog ?? []).map((w) => w.id)
            return { confirmed: true }
          }
          return { sandbox: hostLocked3 }
        })

        // Step 2: Mount disk file (2 replies, discussing) while host has locked 3-reply branch
        const mountLocked = new FakeNode('div')
        const appLocked = new CogniVeinEditorApp(mountLocked as unknown as HTMLElement)
        await appLocked.mount()
        await flushTicks(8)

        assert.equal(syncPayloads.length, 1)
        assert.equal(
          syncPayloads[0].deferBaselineConfirm,
          true,
          'Initial syncDoc replacing a locked branch from host MUST set deferBaselineConfirm: true'
        )
        assert.equal(
          syncPayloads[0].originalDiskBaseline?.branches[2].replies.length,
          2,
          'originalDiskBaseline MUST contain ONLY the 2 original disk replies (never UNSEEN_NEW)'
        )
        assert.equal(
          syncPayloads[0].originalDiskBaseline?.branches[2].workLog?.length,
          3,
          'originalDiskBaseline MUST contain ONLY the 3 original disk workItems (never lock workItem)'
        )
        assert.deepEqual(persistedReplyIds, ['r_lk_1', 'r_lk_2'])
        assert.deepEqual(persistedWorkIds, ['w_lk_1', 'w_lk_2', 'w_lk_3'])
        assert.equal(confirmCalls.length, 0)

        const syncCtrlLocked = (
          appLocked as unknown as {
            sync: { isDirty(): boolean; getValue(): CogniVeinDocument; flush(): Promise<void> }
          }
        ).sync
        assert.equal(syncCtrlLocked.isDirty(), true)
        assert.equal(syncCtrlLocked.getValue().branches[2].status, 'locked')
        assert.equal(syncCtrlLocked.getValue().branches[2].replies.length, 3)

        // Step 3 (Failure path): flush rejects -> dirty stays true, confirm RPC count stays 0, baseline stays at 2!
        await assert.rejects(syncCtrlLocked.flush(), /simulated_flush_refused/)
        await flushTicks(4)
        assert.equal(syncCtrlLocked.isDirty(), true)
        assert.equal(confirmCalls.length, 0)
        assert.deepEqual(persistedReplyIds, ['r_lk_1', 'r_lk_2'])
        assert.deepEqual(persistedWorkIds, ['w_lk_1', 'w_lk_2', 'w_lk_3'])

        // Step 3 (Positive control): flush SUCCEEDS -> writes 3-reply locked branch to disk & confirms baseline!
        rejectNextFlush = false
        await syncCtrlLocked.flush()
        await flushTicks(6)
        assert.equal(syncCtrlLocked.isDirty(), false)
        assert.equal(confirmCalls.length, 1)
        assert.deepEqual(persistedReplyIds, ['r_lk_1', 'r_lk_2', 'r_lk_unseen'])
        assert.deepEqual(persistedWorkIds, ['w_lk_1', 'w_lk_2', 'w_lk_3', 'w_lk_4'])
        const flushedDiskDoc = JSON.parse(hostLockedEd.text ?? '{}') as CogniVeinDocument
        assert.equal(flushedDiskDoc.branches[2].status, 'locked')
        assert.equal(flushedDiskDoc.branches[2].replies.length, 3)

        appLocked.dispose()
        hostLockedEd.dispose()

        // Step 4 & 5 (Positive control unlock + remount): Host reopens branch (`updatedAt = 2000 > lockedAt 1500`)
        // -> remounting the flushed locked disk file strips stale seal cleanly and keeps all 3 replies!
        const hostReopened3 = JSON.parse(JSON.stringify(hostLocked3)) as CogniVeinDocument
        hostReopened3.branches[2].status = 'discussing'
        delete hostReopened3.branches[2].decision
        hostReopened3.branches[2].updatedAt = 2000
        hostReopened3.updatedAt = 2000

        const hostReopenEd = mockEditorHost({ text: serialize(flushedDiskDoc) })
        const reopenSyncPayloads: CogniVeinDocument[] = []
        setPluginBridge(async (name: string, input: Record<string, unknown>) => {
          if (name === 'cognivein.state.get') {
            return {
              state: { activeSandboxId: hostReopened3.id, sandboxes: [hostReopened3] },
              bots: [...FALLBACK_BOTS],
              fileBaselines: {
                [hostReopened3.id]: {
                  mainNodeIds: hostReopened3.mainNodes.map((n) => n.id),
                  branches: {
                    [hostReopened3.branches[2].id]: {
                      replyIds: [...persistedReplyIds],
                      workLogIds: [...persistedWorkIds],
                      artifactIds: []
                    }
                  }
                }
              }
            }
          }
          if (name === 'cognivein.sandbox.syncDoc') {
            reopenSyncPayloads.push(
              JSON.parse(JSON.stringify(input['sandbox'])) as CogniVeinDocument
            )
            return { sandbox: hostReopened3 }
          }
          if (name === 'cognivein.sandbox.confirmFileBaseline') {
            return { confirmed: true }
          }
          return { sandbox: hostReopened3 }
        })
        const mountReopen = new FakeNode('div')
        const appReopen = new CogniVeinEditorApp(mountReopen as unknown as HTMLElement)
        await appReopen.mount()
        await flushTicks(8)
        assert.equal(reopenSyncPayloads.length, 1)
        assert.equal(
          reopenSyncPayloads[0].branches[2].decision,
          undefined,
          'Remounting flushed locked file after host reopen MUST strip stale decision seal before syncDoc'
        )
        assert.equal(reopenSyncPayloads[0].branches[2].replies.length, 3)
        await hostReopenEd.flush()
        await flushTicks(4)
        const savedReopen = JSON.parse(hostReopenEd.text ?? '{}') as CogniVeinDocument
        assert.equal(savedReopen.branches[2].status, 'discussing')
        assert.equal(savedReopen.branches[2].decision, undefined)
        assert.equal(savedReopen.branches[2].replies.length, 3)

        appReopen.dispose()
        hostReopenEd.dispose()
      }

      app5.dispose()
      host5.dispose()
    } finally {
      g['document'] = prevDocument
      g['window'] = prevWindow
      g['loft'] = prevLoft
    }
  })

  test('v0.4.0 Live Mission Editor: renders live banner, blocks syncDoc/session writes, preserves selection during live updates, and wires refresh + promote', async () => {
    const liveDocBase: CogniVeinDocument = {
      schemaVersion: 1,
      id: 'live_item_42',
      title: '#42 · 实时任务编排',
      goal: '自动跟踪活跃任务与 Worker',
      status: 'active',
      tags: ['实时任务', '进行中', 'neon4'],
      mainNodes: [
        {
          id: 'n_item_42_goal',
          kind: 'goal',
          title: '#42 · 实时任务编排',
          summary: '[进行中] 负责 @neon4',
          createdAt: 1000,
          updatedAt: 2000
        }
      ],
      branches: [
        {
          id: 'b_item_42_root',
          parentMainNodeId: 'n_item_42_goal',
          title: '实时任务编排',
          question: '自动跟踪活跃任务与 Worker',
          assigneeBot: 'neon4',
          laneColor: 'teal',
          status: 'discussing',
          contextBrief: '# brief',
          replies: [],
          workLog: [
            {
              id: 'w_root_1',
              kind: 'note',
              status: 'in_progress',
              title: '主控同步中',
              actor: 'neon4',
              timestamp: 2000
            }
          ],
          createdAt: 1000,
          updatedAt: 2000
        },
        {
          id: 'b_item_42_d_worker1',
          parentMainNodeId: 'n_item_42_goal',
          title: 'Worker 1 实现 live-missions',
          question: '实现 live-missions.ts',
          assigneeBot: 'gemini',
          laneColor: 'indigo',
          status: 'discussing',
          contextBrief: '# worker brief',
          replies: [
            {
              id: 'r_w1_1',
              author: 'gemini',
              role: 'bot',
              source: 'bot-cli',
              capturedAt: 2100,
              content: '正在编写单元测试'
            }
          ],
          workLog: [
            {
              id: 'w_w1_1',
              kind: 'code',
              status: 'in_progress',
              title: '执行工具 edit_file',
              actor: 'gemini',
              timestamp: 2100
            }
          ],
          createdAt: 1500,
          updatedAt: 2100
        }
      ],
      liveMission: {
        readonly: true,
        itemNumber: 42,
        itemUid: 'uid_42',
        ownerBot: 'neon4',
        itemStatus: 'in_progress',
        activeWorkersCount: 1,
        totalWorkersCount: 1,
        syncedAt: 2100,
        source: 'agent-loft-live'
      },
      createdAt: 1000,
      updatedAt: 2100
    }

    // 1. normalizeDocument preserves liveMission metadata cleanly
    const normalized = normalizeDocument(liveDocBase)
    assert.equal(normalized.liveMission?.readonly, true)
    assert.equal(normalized.liveMission?.itemNumber, 42)
    assert.equal(normalized.liveMission?.source, 'agent-loft-live')

    // 2. Mount CogniVeinEditorApp with live_item_42 and verify live banner, zero syncDoc, zero session writes, live refresh & promote
    class LiveFakeNode {
      tagName: string
      className = ''
      textContent = ''
      title = ''
      id = ''
      type = ''
      value = ''
      href = ''
      target = ''
      rel = ''
      disabled = false
      checked = false
      selected = false
      style: Record<string, string> = {}
      attributes = new Map<string, string>()
      children: LiveFakeNode[] = []
      listeners = new Map<string, Array<(evt: unknown) => void>>()
      classList = {
        set: new Set<string>(),
        add: (...cls: string[]) => cls.forEach((c) => this.classList.set.add(c)),
        remove: (...cls: string[]) => cls.forEach((c) => this.classList.set.delete(c)),
        contains: (c: string) => this.classList.set.has(c)
      }
      constructor(tag: string) {
        this.tagName = tag.toUpperCase()
      }
      get firstChild(): LiveFakeNode | null {
        return this.children[0] ?? null
      }
      appendChild(child: LiveFakeNode) {
        this.children.push(child)
        return child
      }
      append(...nodes: LiveFakeNode[]) {
        for (const n of nodes) this.children.push(n)
      }
      removeChild(child: LiveFakeNode) {
        const idx = this.children.indexOf(child)
        if (idx >= 0) this.children.splice(idx, 1)
        return child
      }
      setAttribute(k: string, v: string) {
        this.attributes.set(k, v)
      }
      getAttribute(k: string) {
        return this.attributes.get(k) ?? null
      }
      addEventListener(type: string, fn: (evt: unknown) => void) {
        const arr = this.listeners.get(type) ?? []
        arr.push(fn)
        this.listeners.set(type, arr)
      }
      removeEventListener() {}
      dispatch(type: string, evt: unknown = {}) {
        for (const fn of this.listeners.get(type) ?? []) fn(evt)
      }
      getBoundingClientRect() {
        return { width: 1200, height: 800, left: 0, top: 0, right: 1200, bottom: 800 }
      }
      findByAttr(attr: string, val: string): LiveFakeNode | null {
        if (this.attributes.get(attr) === val) return this
        for (const c of this.children) {
          const hit = c.findByAttr(attr, val)
          if (hit) return hit
        }
        return null
      }
      collectText(): string {
        return [this.textContent, ...this.children.map((c) => c.collectText())].join(' ')
      }
    }

    const g = globalThis as Record<string, unknown>
    const prevDocument = g['document']
    const prevWindow = g['window']
    const prevLoft = g['loft']

    const head = new LiveFakeNode('head')
    g['document'] = {
      head,
      documentElement: new LiveFakeNode('html'),
      getElementById: (id: string) => head.children.find((c) => c.id === id) ?? null,
      createElement: (tag: string) => new LiveFakeNode(tag),
      createElementNS: (_ns: string, tag: string) => new LiveFakeNode(tag),
      createTextNode: (text: string) => {
        const n = new LiveFakeNode('#text')
        n.textContent = text
        return n
      }
    }
    g['window'] = {
      innerWidth: 1280,
      innerHeight: 800,
      addEventListener: () => {},
      removeEventListener: () => {},
      setTimeout: (fn: () => void, ms: number) => globalThis.setTimeout(fn, ms),
      clearTimeout: (id: number) => globalThis.clearTimeout(id),
      setInterval: (fn: () => void, ms: number) => globalThis.setInterval(fn, ms),
      clearInterval: (id: number) => globalThis.clearInterval(id)
    }

    const flushTicks = async (n = 8) => {
      for (let i = 0; i < n; i++) await Promise.resolve()
    }

    try {
      let currentHostLiveDoc = JSON.parse(JSON.stringify(liveDocBase)) as CogniVeinDocument
      const liveHost = mockEditorHost({ text: serialize(liveDocBase) })
      const rpcCalls: Array<{ name: string; input: Record<string, unknown> }> = []
      const baseLoft = g['loft'] as Record<string, unknown>
      g['loft'] = {
        ...baseLoft,
        plugin: {
          on: () => ({ dispose: () => {} }),
          request: async (name: string, input: Record<string, unknown>) => {
            rpcCalls.push({ name, input })
            if (name === 'cognivein.state.get' || name === 'cognivein.refreshLiveMissions') {
              return {
                state: { activeSandboxId: currentHostLiveDoc.id, sandboxes: [currentHostLiveDoc] },
                bots: [...FALLBACK_BOTS],
                liveMeta: {
                  activeMissionsCount: 1,
                  runningWorkersCount: 1,
                  needsYouCount: 0,
                  lastSyncedAt: currentHostLiveDoc.updatedAt,
                  syncing: false
                }
              }
            }
            if (name === 'cognivein.promoteLiveMission') {
              return {
                sandbox: { ...currentHostLiveDoc, id: 'sb_promoted_42', liveMission: undefined }
              }
            }
            if (name === 'cognivein.sandbox.openInEditor') {
              return { opened: true, filePath: 'cognivein-sb_promoted_42.cognivein.json' }
            }
            return {}
          }
        }
      }

      const mount = new LiveFakeNode('div')
      const app = new CogniVeinEditorApp(mount as unknown as HTMLElement, {
        livePollIntervalMs: 0
      })
      await app.mount()
      await flushTicks()

      // Must NOT syncDoc or mutate session on read-only live mirror
      assert.equal(
        rpcCalls.some((c) => c.name === 'cognivein.sandbox.syncDoc'),
        false,
        'Editor MUST NOT call syncDoc for live_item_* read-only mirror'
      )
      assert.equal(liveHost.edits.length, 0, 'Editor MUST NOT emit session.change on live mirror')

      // Live banner displayed with Item #42 status, refresh & promote buttons
      const banner = mount.findByAttr('data-testid', 'live-mission-banner')
      assert.ok(banner)
      assert.equal(banner.style.display, 'flex')
      assert.ok(banner.collectText().includes('实时同步中 · Item #42 · 进行中'))

      // Destructive topbar buttons hidden cleanly
      assert.equal(mount.findByAttr('data-action', 'new-main')?.style.display, 'none')
      assert.equal(mount.findByAttr('data-action', 'fork-branch')?.style.display, 'none')
      assert.equal(mount.findByAttr('data-action', 'archive')?.style.display, 'none')

      // Default Inspector tab stays 'activity' (执行实录) with initial branch selected
      assert.equal(app.getBranchTab(), 'activity')
      const initialSel = app.getSelection()
      assert.deepEqual(initialSel, { kind: 'branch', id: 'b_item_42_root' })

      // Live update via pollLiveMissionState updates doc cleanly while preserving selection and 0 session writes
      currentHostLiveDoc = JSON.parse(JSON.stringify(liveDocBase)) as CogniVeinDocument
      currentHostLiveDoc.branches[0].workLog!.push({
        id: 'w_root_2',
        kind: 'test',
        status: 'done',
        title: '新增实时测试全部通过',
        actor: 'neon4',
        timestamp: 3000
      })
      currentHostLiveDoc.updatedAt = 3000
      await app.pollLiveMissionState()
      assert.equal(app.getDoc().branches[0].workLog?.length, 2)
      assert.deepEqual(app.getSelection(), initialSel, 'Live refresh must preserve selected branch')
      assert.equal(liveHost.edits.length, 0, 'Live poll must NEVER write back to session')

      // Clicking Refresh calls cognivein.refreshLiveMissions
      mount.findByAttr('data-action', 'refresh-live-mission')?.dispatch('click')
      await flushTicks()
      assert.ok(rpcCalls.some((c) => c.name === 'cognivein.refreshLiveMissions'))

      // Clicking Promote calls cognivein.promoteLiveMission + cognivein.sandbox.openInEditor
      mount.findByAttr('data-action', 'promote-live-mission')?.dispatch('click')
      await flushTicks()
      assert.ok(
        rpcCalls.some(
          (c) =>
            c.name === 'cognivein.promoteLiveMission' && c.input['sandboxId'] === 'live_item_42'
        )
      )
      assert.ok(
        rpcCalls.some(
          (c) =>
            c.name === 'cognivein.sandbox.openInEditor' && c.input['sandboxId'] === 'sb_promoted_42'
        )
      )

      app.dispose()
      liveHost.dispose()
    } finally {
      g['document'] = prevDocument
      g['window'] = prevWindow
      g['loft'] = prevLoft
    }
  })

  test('v0.4.0 Round-2: active periodic poll, timeout recovery, removed/truncated states, monotonic syncSeq, strict read-only controls + Cmd+S guard, promote open-failure, and legacy live_item_ ID compatibility', async () => {
    class R2FakeNode {
      tagName: string
      className = ''
      textContent = ''
      title = ''
      id = ''
      type = ''
      value = ''
      href = ''
      target = ''
      rel = ''
      label = ''
      placeholder = ''
      open = false
      disabled = false
      readOnly = false
      checked = false
      selected = false
      style: Record<string, string> = {}
      attributes = new Map<string, string>()
      children: R2FakeNode[] = []
      listeners = new Map<string, Array<(evt: unknown) => void>>()
      classList = {
        set: new Set<string>(),
        add: (...cls: string[]) => cls.forEach((c) => this.classList.set.add(c)),
        remove: (...cls: string[]) => cls.forEach((c) => this.classList.set.delete(c)),
        contains: (c: string) => this.classList.set.has(c)
      }
      constructor(tag: string) {
        this.tagName = tag.toUpperCase()
      }
      get firstChild(): R2FakeNode | null {
        return this.children[0] ?? null
      }
      appendChild(child: R2FakeNode) {
        this.children.push(child)
        return child
      }
      append(...nodes: R2FakeNode[]) {
        for (const n of nodes) this.children.push(n)
      }
      removeChild(child: R2FakeNode) {
        const idx = this.children.indexOf(child)
        if (idx >= 0) this.children.splice(idx, 1)
        return child
      }
      setAttribute(k: string, v: string) {
        this.attributes.set(k, v)
      }
      getAttribute(k: string) {
        return this.attributes.get(k) ?? null
      }
      addEventListener(type: string, fn: (evt: unknown) => void) {
        const arr = this.listeners.get(type) ?? []
        arr.push(fn)
        this.listeners.set(type, arr)
      }
      removeEventListener() {}
      dispatch(type: string, evt: unknown = {}) {
        for (const fn of this.listeners.get(type) ?? []) fn(evt)
      }
      getBoundingClientRect() {
        return { width: 1200, height: 800, left: 0, top: 0, right: 1200, bottom: 800 }
      }
      findByAttr(attr: string, val: string): R2FakeNode | null {
        if (this.attributes.get(attr) === val) return this
        for (const c of this.children) {
          const hit = c.findByAttr(attr, val)
          if (hit) return hit
        }
        return null
      }
      findByClass(cls: string): R2FakeNode | null {
        if (this.className.split(/\s+/).includes(cls)) return this
        for (const c of this.children) {
          const hit = c.findByClass(cls)
          if (hit) return hit
        }
        return null
      }
      collectText(): string {
        return [this.textContent, ...this.children.map((c) => c.collectText())].join(' ')
      }
    }

    const makeLiveDoc = (overrides?: Partial<CogniVeinDocument>): CogniVeinDocument => ({
      schemaVersion: 1,
      id: 'live_item_42',
      title: '#42 · 进行中任务',
      goal: '验证轮询、超时恢复与只读控制',
      status: 'active',
      tags: ['实时任务'],
      mainNodes: [
        {
          id: 'n_item_42_goal',
          kind: 'goal',
          title: '#42 · 进行中任务',
          summary: '[进行中]',
          createdAt: 1000,
          updatedAt: 2000
        }
      ],
      branches: [
        {
          id: 'b_item_42_root',
          parentMainNodeId: 'n_item_42_goal',
          title: '任务根分支',
          question: '自动同步状态',
          assigneeBot: 'neon4',
          laneColor: 'teal',
          status: 'discussing',
          contextBrief: '# brief',
          replies: [],
          workLog: [],
          createdAt: 1000,
          updatedAt: 2000
        }
      ],
      liveMission: {
        readonly: true,
        itemNumber: 42,
        ownerBot: 'neon4',
        itemStatus: 'in_progress',
        activeWorkersCount: 1,
        totalWorkersCount: 1,
        syncedAt: 2000,
        source: 'agent-loft-live'
      },
      createdAt: 1000,
      updatedAt: 2000,
      ...overrides
    })

    const localManualDoc: CogniVeinDocument = {
      schemaVersion: 1,
      id: 'sb_local_1',
      title: '本地可编辑沙盘',
      goal: '本地目标',
      status: 'active',
      tags: [],
      mainNodes: [
        {
          id: 'n_local_goal',
          kind: 'goal',
          title: '本地目标',
          summary: '本地主线',
          createdAt: 1000,
          updatedAt: 1500
        }
      ],
      branches: [],
      createdAt: 1000,
      updatedAt: 1500
    }

    const g = globalThis as Record<string, unknown>
    const prevDocument = g['document']
    const prevWindow = g['window']
    const prevLoft = g['loft']

    const waitMs = (ms: number) => new Promise((r) => setTimeout(r, ms))
    const flushTicks = async (n = 10) => {
      for (let i = 0; i < n; i++) await Promise.resolve()
    }

    const setupEnv = (
      initialDoc: CogniVeinDocument,
      requestHandler: (name: string, input: Record<string, unknown>) => Promise<unknown>,
      envOpts?: { onSessionFlush?: () => Promise<void> | void }
    ) => {
      const head = new R2FakeNode('head')
      const keydownListeners: Array<(evt: unknown) => void> = []
      g['document'] = {
        head,
        documentElement: new R2FakeNode('html'),
        getElementById: (id: string) => head.children.find((c) => c.id === id) ?? null,
        createElement: (tag: string) => new R2FakeNode(tag),
        createElementNS: (_ns: string, tag: string) => new R2FakeNode(tag),
        createTextNode: (text: string) => {
          const n = new R2FakeNode('#text')
          n.textContent = text
          return n
        }
      }
      g['window'] = {
        innerWidth: 1280,
        innerHeight: 800,
        addEventListener: (type: string, fn: (evt: unknown) => void) => {
          if (type === 'keydown') keydownListeners.push(fn)
        },
        removeEventListener: (type: string, fn: (evt: unknown) => void) => {
          if (type === 'keydown') {
            const idx = keydownListeners.indexOf(fn)
            if (idx >= 0) keydownListeners.splice(idx, 1)
          }
        },
        setTimeout: (fn: () => void, ms: number) => globalThis.setTimeout(fn, ms),
        clearTimeout: (id: number) => globalThis.clearTimeout(id),
        setInterval: (fn: () => void, ms: number) => globalThis.setInterval(fn, ms),
        clearInterval: (id: number) => globalThis.clearInterval(id)
      }

      const host = mockEditorHost({ text: serialize(initialDoc) })
      let sessionFlushCalls = 0
      const baseLoft = g['loft'] as {
        document: {
          session: (opts: unknown) => Promise<{
            flush(): Promise<void>
            [k: string]: unknown
          }>
        }
        [k: string]: unknown
      }
      const pluginListeners = new Map<string, Array<(payload: unknown) => void>>()
      g['loft'] = {
        ...baseLoft,
        document: {
          ...baseLoft.document,
          async session(opts: unknown) {
            const inner = await baseLoft.document.session(opts)
            return {
              ...inner,
              get value() {
                return inner['value']
              },
              get readOnly() {
                return inner['readOnly']
              },
              async flush() {
                sessionFlushCalls += 1
                await inner.flush()
                if (envOpts?.onSessionFlush) {
                  await envOpts.onSessionFlush()
                }
              }
            }
          }
        },
        plugin: {
          on: (event: string, fn: (payload: unknown) => void) => {
            const list = pluginListeners.get(event) ?? []
            list.push(fn)
            pluginListeners.set(event, list)
            return {
              dispose: () => {
                const cur = pluginListeners.get(event)
                if (!cur) return
                const idx = cur.indexOf(fn)
                if (idx >= 0) cur.splice(idx, 1)
              }
            }
          },
          request: requestHandler
        }
      }
      return {
        host,
        getSessionFlushCalls: () => sessionFlushCalls,
        emitPluginEvent: (event: string, payload: unknown) => {
          for (const fn of pluginListeners.get(event) ?? []) fn(payload)
        },
        dispatchKeyDown: (evt: Record<string, unknown>) => {
          for (const fn of keydownListeners) fn({ preventDefault() {}, ...evt })
        }
      }
    }

    try {
      // (1) Periodic poll actively calls refreshLiveMissions({ force: false }) and updates in_progress -> needs_you with ZERO host events
      {
        const initial = makeLiveDoc()
        let currentDoc = JSON.parse(JSON.stringify(initial)) as CogniVeinDocument
        const calls: Array<{ name: string; input: Record<string, unknown> }> = []
        const env = setupEnv(initial, async (name, input) => {
          calls.push({ name, input })
          if (name === 'cognivein.state.get' || name === 'cognivein.refreshLiveMissions') {
            return {
              state: { activeSandboxId: currentDoc.id, sandboxes: [currentDoc, localManualDoc] },
              bots: [...FALLBACK_BOTS],
              liveMeta: {
                activeMissionsCount: 1,
                runningWorkersCount: 0,
                needsYouCount: currentDoc.liveMission?.itemStatus === 'needs_you' ? 1 : 0,
                lastSyncedAt: currentDoc.updatedAt,
                syncing: false,
                truncated: true
              }
            }
          }
          return {}
        })

        const mount = new R2FakeNode('div')
        const app = new CogniVeinEditorApp(mount as unknown as HTMLElement, {
          livePollIntervalMs: 25,
          livePollTimeoutMs: 500
        })
        await app.mount()
        await flushTicks()

        // Mutate host state without firing any cognivein.updated event
        currentDoc = JSON.parse(JSON.stringify(initial)) as CogniVeinDocument
        currentDoc.liveMission!.itemStatus = 'needs_you'
        currentDoc.liveMission!.questionGist = '是否合并 PR？'
        currentDoc.liveMission!.syncedAt = 5000
        currentDoc.updatedAt = 5000

        await waitMs(80)
        await flushTicks()

        assert.ok(
          calls.some(
            (c) => c.name === 'cognivein.refreshLiveMissions' && c.input['force'] === false
          ),
          'Periodic poll MUST call cognivein.refreshLiveMissions({ force: false })'
        )
        assert.equal(app.getDoc().liveMission?.itemStatus, 'needs_you')
        const banner = mount.findByAttr('data-testid', 'live-mission-banner')
        assert.ok(banner?.collectText().includes('待拍板'))
        assert.ok(
          mount.findByAttr('data-testid', 'live-truncated-badge')?.collectText().includes('截断'),
          'Truncation metadata must surface gently in live banner'
        )
        assert.equal(env.host.edits.length, 0)

        app.dispose()
        env.host.dispose()
      }

      // (2) Single timeout during manual refresh or poll keeps Editor recoverable (NOT offline-demo), refresh button enabled, and recovers on next tick
      {
        const initial = makeLiveDoc()
        let shouldHang = false
        let currentDoc = JSON.parse(JSON.stringify(initial)) as CogniVeinDocument
        const env = setupEnv(initial, async (name) => {
          if (name === 'cognivein.refreshLiveMissions' && shouldHang) {
            return await new Promise(() => {
              // Hang intentionally to trigger timeout
            })
          }
          if (name === 'cognivein.state.get' || name === 'cognivein.refreshLiveMissions') {
            return {
              state: { activeSandboxId: currentDoc.id, sandboxes: [currentDoc, localManualDoc] },
              bots: [...FALLBACK_BOTS],
              liveMeta: {
                activeMissionsCount: 1,
                runningWorkersCount: 1,
                needsYouCount: 0,
                lastSyncedAt: currentDoc.updatedAt,
                syncing: false
              }
            }
          }
          return {}
        })

        const mount = new R2FakeNode('div')
        const app = new CogniVeinEditorApp(mount as unknown as HTMLElement, {
          livePollIntervalMs: 0,
          livePollTimeoutMs: 35,
          liveRefreshTimeoutMs: 35
        })
        await app.mount()
        await flushTicks()
        assert.equal(app.getConnectionMode(), 'connected')

        // Trigger timeout on manual refresh
        shouldHang = true
        mount.findByAttr('data-action', 'refresh-live-mission')?.dispatch('click')
        await waitMs(70)
        await flushTicks()

        assert.notEqual(
          app.getConnectionMode(),
          'offline-demo',
          'Single timeout MUST NOT lock live mission editor into offline-demo'
        )
        const bannerAfterTimeout = mount.findByAttr('data-testid', 'live-mission-banner')
        assert.ok(bannerAfterTimeout?.collectText().includes('连接超时，保留上次快照 · 可重试'))
        const refreshBtn = mount.findByAttr('data-action', 'refresh-live-mission')
        assert.ok(refreshBtn)
        assert.equal(refreshBtn.disabled, false, 'Refresh button MUST stay enabled after timeout')

        // Restore host and run next poll tick -> automatic recovery!
        shouldHang = false
        currentDoc = JSON.parse(JSON.stringify(initial)) as CogniVeinDocument
        currentDoc.liveMission!.itemStatus = 'needs_you'
        currentDoc.liveMission!.syncedAt = 8000
        currentDoc.updatedAt = 8000
        await app.pollLiveMissionState()
        await flushTicks()

        assert.equal(app.getConnectionMode(), 'connected')
        assert.equal(app.getDoc().liveMission?.itemStatus, 'needs_you')
        assert.ok(
          mount
            .findByAttr('data-testid', 'live-mission-banner')
            ?.collectText()
            .includes('实时同步中 · Item #42 · 待拍板')
        )

        app.dispose()
        env.host.dispose()
      }

      // (3) Mission removed from successful refresh -> explicit removed banner, NO false success toast, switcher kept, promote disabled
      {
        const initial = makeLiveDoc()
        let hostSandboxes: CogniVeinDocument[] = [initial, localManualDoc]
        let promoteCalls = 0
        const env = setupEnv(initial, async (name) => {
          if (name === 'cognivein.state.get' || name === 'cognivein.refreshLiveMissions') {
            return {
              state: { activeSandboxId: hostSandboxes[0]?.id ?? null, sandboxes: hostSandboxes },
              bots: [...FALLBACK_BOTS],
              liveMeta: {
                activeMissionsCount: hostSandboxes.filter((s) => s.liveMission?.readonly).length,
                runningWorkersCount: 0,
                needsYouCount: 0,
                lastSyncedAt: 9000,
                syncing: false
              }
            }
          }
          if (name === 'cognivein.promoteLiveMission') {
            promoteCalls += 1
            return { ok: false, error: 'not_found' }
          }
          return {}
        })

        const mount = new R2FakeNode('div')
        const app = new CogniVeinEditorApp(mount as unknown as HTMLElement, {
          livePollIntervalMs: 0
        })
        await app.mount()
        await flushTicks()

        // Remove live_item_42 from active list, leaving only localManualDoc
        hostSandboxes = [localManualDoc]
        mount.findByAttr('data-action', 'refresh-live-mission')?.dispatch('click')
        await flushTicks()

        const bannerText =
          mount.findByAttr('data-testid', 'live-mission-banner')?.collectText() ?? ''
        assert.ok(
          bannerText.includes('任务已结束或移出活跃列表（上次快照）'),
          `Expected removed banner text, got: ${bannerText}`
        )
        assert.equal(
          bannerText.includes('实时同步中'),
          false,
          'Removed mission MUST NOT claim 实时同步中'
        )
        const toastText = mount.findByClass('cv-toast')?.textContent ?? ''
        assert.equal(
          toastText.includes('已刷新实时任务状态'),
          false,
          'Removed mission MUST NOT toast 已刷新实时任务状态'
        )
        const switcher = mount.findByAttr('data-testid', 'editor-live-switcher')
        assert.ok(switcher, 'Switcher MUST stay visible when another local or live sandbox exists')
        const promoteBtn = mount.findByAttr('data-action', 'promote-live-mission')
        assert.ok(promoteBtn)
        assert.equal(
          promoteBtn.disabled,
          true,
          'Promote button MUST be disabled when mission removed'
        )
        promoteBtn.dispatch('click')
        await flushTicks()
        assert.equal(
          promoteCalls,
          0,
          'Clicking disabled promote on removed mission must not call RPC'
        )

        app.dispose()
        env.host.dispose()
      }

      // (4) Monotonic syncSeq: stale out-of-order poll response NEVER rolls back newer manual refresh
      {
        const initial = makeLiveDoc({ title: '#42 · 初始标题' })
        const stalePollRef: { resolve: ((val: unknown) => void) | null } = { resolve: null }
        let refreshCount = 0
        const env = setupEnv(initial, async (name, input) => {
          if (name === 'cognivein.state.get') {
            return {
              state: { activeSandboxId: initial.id, sandboxes: [initial] },
              bots: [...FALLBACK_BOTS],
              liveMeta: {
                activeMissionsCount: 1,
                runningWorkersCount: 1,
                needsYouCount: 0,
                lastSyncedAt: 2000,
                syncing: false
              }
            }
          }
          if (name === 'cognivein.refreshLiveMissions') {
            refreshCount += 1
            if (input['force'] === false && refreshCount === 1) {
              return await new Promise((resolve) => {
                stalePollRef.resolve = resolve
              })
            }
            const newer = makeLiveDoc({
              title: '#42 · 最新手动刷新标题',
              updatedAt: 9000,
              liveMission: {
                ...initial.liveMission!,
                syncedAt: 9000
              }
            })
            return {
              state: { activeSandboxId: newer.id, sandboxes: [newer] },
              bots: [...FALLBACK_BOTS],
              liveMeta: {
                activeMissionsCount: 1,
                runningWorkersCount: 1,
                needsYouCount: 0,
                lastSyncedAt: 9000,
                syncing: false
              }
            }
          }
          return {}
        })

        const mount = new R2FakeNode('div')
        const app = new CogniVeinEditorApp(mount as unknown as HTMLElement, {
          livePollIntervalMs: 0
        })
        await app.mount()
        await flushTicks()

        // Start stale poll (seq 1)
        const stalePollPromise = app.pollLiveMissionState()
        await flushTicks()
        assert.ok(stalePollRef.resolve, 'Stale poll should be in-flight')

        // Manual refresh completes first (seq 2)
        mount.findByAttr('data-action', 'refresh-live-mission')?.dispatch('click')
        await flushTicks()
        assert.equal(app.getDoc().title, '#42 · 最新手动刷新标题')
        assert.equal(app.getDoc().liveMission?.syncedAt, 9000)

        // Deliver stale poll response AFTER manual refresh
        const staleDoc = makeLiveDoc({
          title: '#42 · 过期旧轮询标题',
          updatedAt: 1500,
          liveMission: { ...initial.liveMission!, syncedAt: 1500 }
        })
        stalePollRef.resolve({
          state: { activeSandboxId: staleDoc.id, sandboxes: [staleDoc] },
          bots: [...FALLBACK_BOTS],
          liveMeta: {
            activeMissionsCount: 1,
            runningWorkersCount: 1,
            needsYouCount: 0,
            lastSyncedAt: 1500,
            syncing: false
          }
        })
        await stalePollPromise
        await flushTicks()

        assert.equal(
          app.getDoc().title,
          '#42 · 最新手动刷新标题',
          'Late poll response MUST NOT roll back newer manual refresh title'
        )
        assert.equal(
          app.getDoc().liveMission?.syncedAt,
          9000,
          'Late poll response MUST NOT roll back newer syncedAt'
        )

        app.dispose()
        env.host.dispose()
      }

      // (5) Read-only live mirror: Overview inputs readOnly/disabled, Gate/Audit buttons disabled, Cmd+S does 0 session.flush() calls, and promoteLiveMission open failure reported accurately
      {
        const initial = makeLiveDoc()
        let promoteResponse: Record<string, unknown> = {
          ok: true,
          sandbox: { ...initial, id: 'sb_promoted_open_fail', liveMission: undefined },
          opened: false,
          openError: 'editor_window_busy'
        }
        const env = setupEnv(initial, async (name) => {
          if (name === 'cognivein.state.get') {
            return {
              state: { activeSandboxId: initial.id, sandboxes: [initial] },
              bots: [...FALLBACK_BOTS],
              liveMeta: {
                activeMissionsCount: 1,
                runningWorkersCount: 1,
                needsYouCount: 0,
                lastSyncedAt: 2000,
                syncing: false
              }
            }
          }
          if (name === 'cognivein.promoteLiveMission') {
            return promoteResponse
          }
          if (name === 'cognivein.sandbox.openInEditor') {
            return { opened: false, error: 'legacy_open_failed' }
          }
          return {}
        })

        const mount = new R2FakeNode('div')
        const app = new CogniVeinEditorApp(mount as unknown as HTMLElement, {
          livePollIntervalMs: 0
        })
        await app.mount()
        await flushTicks()

        // Gate tab: run-gate and generate-audit-brief MUST be disabled
        const gateTabBtn = mount.findByAttr('data-branch-tab', 'gate')
        gateTabBtn?.dispatch('click')
        await flushTicks()
        const runGateBtn = mount.findByAttr('data-action', 'run-gate')
        const genBriefBtn = mount.findByAttr('data-action', 'generate-audit-brief')
        assert.ok(runGateBtn)
        assert.equal(runGateBtn.disabled, true, 'run-gate MUST be disabled on live mirror')
        assert.ok(genBriefBtn)
        assert.equal(
          genBriefBtn.disabled,
          true,
          'generate-audit-brief MUST be disabled on live mirror'
        )

        // Overview drawer: title/goal inputs MUST be readOnly + disabled
        mount.findByClass('cv-doc-title')?.dispatch('click')
        await flushTicks()
        const overviewTitle = mount.findByAttr('data-role', 'overview-title-input')
        const overviewGoal = mount.findByAttr('data-role', 'overview-goal-input')
        const overviewSave = mount.findByAttr('data-action', 'save-overview')
        assert.ok(overviewTitle)
        assert.equal(overviewTitle.readOnly, true)
        assert.equal(overviewTitle.disabled, true)
        assert.ok(overviewGoal)
        assert.equal(overviewGoal.readOnly, true)
        assert.equal(overviewGoal.disabled, true)
        assert.equal(overviewSave?.disabled, true)

        // Cmd+S MUST NOT call session.flush() and MUST show read-only notice
        env.dispatchKeyDown({ metaKey: true, key: 's' })
        await flushTicks()
        assert.equal(
          env.getSessionFlushCalls(),
          0,
          'Cmd+S on read-only live mirror MUST make ZERO session.flush() calls'
        )
        const cmdSToast = mount.findByClass('cv-toast')?.textContent ?? ''
        assert.ok(cmdSToast.includes('实时任务镜像为只读'))
        assert.equal(cmdSToast.includes('文档已保存同步'), false)

        // promoteLiveMission returning opened: false reports open failure cleanly
        mount.findByAttr('data-action', 'promote-live-mission')?.dispatch('click')
        await flushTicks()
        const promoteToast1 = mount.findByClass('cv-toast')?.textContent ?? ''
        assert.ok(promoteToast1.includes('但打开新文件失败'))
        assert.ok(promoteToast1.includes('editor_window_busy'))

        // Legacy promoteLiveMission shape followed by openInEditor { opened: false } also reports failure cleanly
        promoteResponse = {
          sandbox: { ...initial, id: 'sb_promoted_legacy_fail', liveMission: undefined }
        }
        mount.findByAttr('data-action', 'promote-live-mission')?.dispatch('click')
        await flushTicks()
        const promoteToast2 = mount.findByClass('cv-toast')?.textContent ?? ''
        assert.ok(promoteToast2.includes('但打开新文件失败'))
        assert.ok(promoteToast2.includes('legacy_open_failed'))

        app.dispose()
        env.host.dispose()
      }

      // (6) Legacy manual sandbox with id 'live_item_legacy' (NO liveMission) stays 100% normal & editable
      {
        const legacyDoc: CogniVeinDocument = {
          ...localManualDoc,
          id: 'live_item_legacy',
          title: '旧手工沙盘 live_item_legacy'
        }
        const env = setupEnv(legacyDoc, async (name) => {
          if (name === 'cognivein.state.get') {
            return {
              state: { activeSandboxId: legacyDoc.id, sandboxes: [legacyDoc] },
              bots: [...FALLBACK_BOTS]
            }
          }
          if (name === 'cognivein.sandbox.syncDoc') {
            return { sandbox: legacyDoc }
          }
          return {}
        })

        const mount = new R2FakeNode('div')
        const app = new CogniVeinEditorApp(mount as unknown as HTMLElement, {
          livePollIntervalMs: 0
        })
        await app.mount()
        await flushTicks()

        const banner = mount.findByAttr('data-testid', 'live-mission-banner')
        assert.equal(
          banner?.style.display,
          'none',
          'Legacy live_item_legacy must NOT show live banner'
        )
        assert.notEqual(mount.findByAttr('data-action', 'new-main')?.style.display, 'none')
        assert.notEqual(mount.findByAttr('data-action', 'fork-branch')?.style.display, 'none')
        assert.notEqual(mount.findByAttr('data-action', 'archive')?.style.display, 'none')

        mount.findByClass('cv-doc-title')?.dispatch('click')
        await flushTicks()
        assert.equal(mount.findByAttr('data-role', 'overview-title-input')?.disabled, false)
        assert.equal(mount.findByAttr('data-role', 'overview-title-input')?.readOnly, false)

        env.dispatchKeyDown({ metaKey: true, key: 's' })
        await flushTicks()
        assert.equal(
          env.getSessionFlushCalls(),
          1,
          'Cmd+S on legacy manual live_item_legacy sandbox MUST flush normally'
        )

        app.dispose()
        env.host.dispose()
      }

      // (7) Round-3 P1-2: Unpersisted manual file `live_item_77` with locked `b_item_77_root` opened while live mirror #77 exists
      //     MUST exclude live mirror from Host lookup and preserve locked decision across mount, syncDoc, and Cmd+S!
      {
        const manualCollisionDoc: CogniVeinDocument = {
          schemaVersion: 1,
          id: 'live_item_77',
          title: '未入库手工文件 live_item_77',
          goal: '验证不被只读镜像清空锁定决策',
          status: 'active',
          tags: ['manual'],
          mainNodes: [
            {
              id: 'n_item_77_goal',
              kind: 'goal',
              title: '目标 77',
              summary: '手工主线目标',
              createdAt: 1000,
              updatedAt: 2000
            }
          ],
          branches: [
            {
              id: 'b_item_77_root',
              parentMainNodeId: 'n_item_77_goal',
              title: '已锁定手工分叉',
              question: '人工拍板方案',
              assigneeBot: 'Helium',
              laneColor: 'teal',
              status: 'locked',
              contextBrief: '# brief',
              replies: [],
              decision: {
                conclusion: '坚持采用方案 A',
                constraints: ['不可被实时镜像覆盖'],
                rejectedOptions: ['方案 B'],
                lockedBy: '架构师',
                lockedAt: 2500,
                sealHash: 'a1b2c3d4'
              },
              createdAt: 1000,
              updatedAt: 2500
            }
          ],
          createdAt: 1000,
          updatedAt: 2500
        }

        const collidingLiveMirror: CogniVeinDocument = {
          ...makeLiveDoc({
            id: 'live_item_77',
            title: '#77 · 实时任务镜像',
            updatedAt: 9000,
            liveMission: {
              readonly: true,
              itemNumber: 77,
              itemUid: 'uid_77',
              ownerBot: 'neon4',
              itemStatus: 'in_progress',
              activeWorkersCount: 1,
              totalWorkersCount: 1,
              syncedAt: 9000,
              source: 'agent-loft-live'
            }
          }),
          mainNodes: [
            {
              id: 'n_item_77_goal',
              kind: 'goal',
              title: '#77 · 实时任务镜像',
              summary: '实时镜像目标',
              createdAt: 1000,
              updatedAt: 9000
            }
          ],
          branches: [
            {
              id: 'b_item_77_root',
              parentMainNodeId: 'n_item_77_goal',
              title: '实时任务 77 根分支',
              question: '实时同步',
              assigneeBot: 'neon4',
              laneColor: 'teal',
              status: 'discussing',
              contextBrief: '# live',
              replies: [],
              createdAt: 1000,
              updatedAt: 9000
            }
          ]
        }

        let syncedPayload: CogniVeinDocument | null = null
        let registeredManual: CogniVeinDocument | null = null
        const env = setupEnv(manualCollisionDoc, async (name, input) => {
          if (name === 'cognivein.state.get') {
            return {
              state: {
                activeSandboxId: collidingLiveMirror.id,
                sandboxes: registeredManual
                  ? [collidingLiveMirror, registeredManual]
                  : [collidingLiveMirror]
              },
              bots: [...FALLBACK_BOTS]
            }
          }
          if (name === 'cognivein.sandbox.syncDoc') {
            const incoming = input['sandbox'] as CogniVeinDocument
            syncedPayload = JSON.parse(JSON.stringify(incoming)) as CogniVeinDocument
            registeredManual = JSON.parse(JSON.stringify(incoming)) as CogniVeinDocument
            return { sandbox: incoming }
          }
          return {}
        })

        const mount = new R2FakeNode('div')
        const app = new CogniVeinEditorApp(mount as unknown as HTMLElement, {
          livePollIntervalMs: 0
        })
        await app.mount()
        await flushTicks()

        assert.ok(syncedPayload, 'Unpersisted manual file MUST syncDoc into Host store')
        const syncedBr = (syncedPayload as CogniVeinDocument).branches.find(
          (b) => b.id === 'b_item_77_root'
        )!
        assert.equal(
          syncedBr.status,
          'locked',
          'Live mirror with newer discussing root MUST NOT clear locked status during initial syncDoc'
        )
        assert.equal(syncedBr.decision?.conclusion, '坚持采用方案 A')
        assert.equal(app.getDoc().branches[0].status, 'locked')
        assert.equal(app.getDoc().branches[0].decision?.sealHash, 'a1b2c3d4')

        // Cmd+S flushes cleanly and preserves locked decision on disk
        env.dispatchKeyDown({ metaKey: true, key: 's' })
        await flushTicks()
        assert.equal(env.getSessionFlushCalls(), 1)
        assert.ok(env.host.text)
        const diskAfterFlush = JSON.parse(env.host.text) as CogniVeinDocument
        assert.equal(diskAfterFlush.branches[0].status, 'locked')
        assert.equal(diskAfterFlush.branches[0].decision?.conclusion, '坚持采用方案 A')

        app.dispose()
        env.host.dispose()
      }

      // (8) Round-3 P2-2: Stale unavailable/unknown_method rejection from superseded poll MUST NOT flip to offline-demo or stop polling
      {
        const initial = makeLiveDoc()
        let pollAttempts = 0
        const hooks: { rejectStalePoll: ((err: unknown) => void) | null } = {
          rejectStalePoll: null
        }
        let phase: 'block_first_poll' | 'normal' = 'block_first_poll'

        const env = setupEnv(initial, async (name, input) => {
          if (name === 'cognivein.state.get') {
            return {
              state: { activeSandboxId: initial.id, sandboxes: [initial] },
              bots: [...FALLBACK_BOTS],
              liveMeta: {
                activeMissionsCount: 1,
                runningWorkersCount: 1,
                needsYouCount: 0,
                lastSyncedAt: 2000,
                syncing: false
              }
            }
          }
          if (name === 'cognivein.refreshLiveMissions') {
            if (input['force'] === true) {
              return {
                state: {
                  activeSandboxId: initial.id,
                  sandboxes: [makeLiveDoc({ title: '#42 · 手动刷新成功', updatedAt: 8000 })]
                },
                liveMeta: {
                  activeMissionsCount: 1,
                  runningWorkersCount: 1,
                  needsYouCount: 0,
                  lastSyncedAt: 8000,
                  syncing: false
                }
              }
            }
            pollAttempts += 1
            if (phase === 'block_first_poll' && pollAttempts === 1) {
              return await new Promise((_resolve, reject) => {
                hooks.rejectStalePoll = reject
              })
            }
            return {
              state: {
                activeSandboxId: initial.id,
                sandboxes: [makeLiveDoc({ title: '#42 · 后续周期正常同步', updatedAt: 9500 })]
              },
              liveMeta: {
                activeMissionsCount: 1,
                runningWorkersCount: 1,
                needsYouCount: 0,
                lastSyncedAt: 9500,
                syncing: false
              }
            }
          }
          return {}
        })

        const mount = new R2FakeNode('div')
        const app = new CogniVeinEditorApp(mount as unknown as HTMLElement, {
          livePollIntervalMs: 35,
          livePollTimeoutMs: 5000
        })
        await app.mount()
        await flushTicks()

        // Start poll #1 manually so it's definitely in flight
        const stalePollPromise = app.pollLiveMissionState()
        await flushTicks()
        assert.ok(hooks.rejectStalePoll, 'Poll #1 must be in flight')

        // Manual refresh succeeds BEFORE poll #1 rejects
        phase = 'normal'
        mount.findByAttr('data-action', 'refresh-live-mission')?.dispatch('click')
        await flushTicks()
        assert.equal(app.getDoc().title, '#42 · 手动刷新成功')
        assert.equal(app.getConnectionMode(), 'connected')

        // Now reject superseded poll #1 with `unavailable`
        hooks.rejectStalePoll(Object.assign(new Error('host unavailable'), { code: 'unavailable' }))
        await stalePollPromise
        await flushTicks()

        assert.equal(
          app.getConnectionMode(),
          'connected',
          'Stale unavailable rejection MUST NOT flip connectionMode to offline-demo'
        )

        // Wait for next periodic poll tick — polling MUST still be active!
        const attemptsBeforeWait = pollAttempts
        await waitMs(80)
        assert.ok(
          pollAttempts > attemptsBeforeWait,
          'Periodic live polling MUST continue after stale unavailable rejection'
        )
        assert.equal(app.getDoc().title, '#42 · 后续周期正常同步')

        app.dispose()
        env.host.dispose()
      }

      // (9) Round-3 P2-2: External onReplace with manual doc invalidates in-flight live poll;
      //     itemUid mismatch refuses to hijack; non-fatal promote openError with opened:true does not report failure
      {
        const initial = makeLiveDoc({
          id: 'live_item_77',
          title: '#77 · 原始实时任务 U1',
          liveMission: {
            readonly: true,
            itemNumber: 77,
            itemUid: 'U1',
            ownerBot: 'neon4',
            itemStatus: 'in_progress',
            activeWorkersCount: 1,
            totalWorkersCount: 1,
            syncedAt: 2000,
            source: 'agent-loft-live'
          }
        })
        const pollHooks: { resolveLateLivePoll: ((v: unknown) => void) | null } = {
          resolveLateLivePoll: null
        }
        let pollStep = 0
        const env = setupEnv(initial, async (name) => {
          if (name === 'cognivein.state.get') {
            return {
              state: { activeSandboxId: initial.id, sandboxes: [initial] },
              bots: [...FALLBACK_BOTS],
              liveMeta: {
                activeMissionsCount: 1,
                runningWorkersCount: 1,
                needsYouCount: 0,
                lastSyncedAt: 2000,
                syncing: false
              }
            }
          }
          if (name === 'cognivein.refreshLiveMissions') {
            pollStep += 1
            if (pollStep === 1) {
              // Return a live mirror with SAME itemNumber 77 but DIFFERENT itemUid U2!
              return {
                state: {
                  activeSandboxId: 'live_item_77',
                  sandboxes: [
                    makeLiveDoc({
                      id: 'live_item_77',
                      title: '#77 · 异 UID 新任务 U2',
                      updatedAt: 5000,
                      liveMission: {
                        readonly: true,
                        itemNumber: 77,
                        itemUid: 'U2',
                        ownerBot: 'neon4',
                        itemStatus: 'in_progress',
                        activeWorkersCount: 1,
                        totalWorkersCount: 1,
                        syncedAt: 5000,
                        source: 'agent-loft-live'
                      }
                    })
                  ]
                },
                liveMeta: {
                  activeMissionsCount: 1,
                  runningWorkersCount: 1,
                  needsYouCount: 0,
                  lastSyncedAt: 5000,
                  syncing: false
                }
              }
            }
            return await new Promise((resolve) => {
              pollHooks.resolveLateLivePoll = resolve
            })
          }
          if (name === 'cognivein.promoteLiveMission') {
            return {
              ok: true,
              sandbox: { ...initial, id: 'sb_promoted_warn', liveMission: undefined },
              opened: true,
              openError: '路径记录未持久化：disk_busy'
            }
          }
          return {}
        })

        const mount = new R2FakeNode('div')
        const app = new CogniVeinEditorApp(mount as unknown as HTMLElement, {
          livePollIntervalMs: 0
        })
        await app.mount()
        await flushTicks()

        // First: non-fatal promote warning (opened: true + openError) shows success+hint, NEVER 另存失败
        mount.findByAttr('data-action', 'promote-live-mission')?.dispatch('click')
        await flushTicks()
        const warnToast = mount.findByClass('cv-toast')?.textContent ?? ''
        assert.ok(warnToast.includes('已另存为可编辑沙盘'))
        assert.ok(warnToast.includes('disk_busy'))
        assert.equal(warnToast.includes('另存失败'), false)

        // Second: poll #1 returns same itemNumber 77 with DIFFERENT itemUid U2 -> MUST NOT hijack U1!
        await app.pollLiveMissionState()
        await flushTicks()
        assert.equal(
          app.getDoc().title,
          '#77 · 原始实时任务 U1',
          'Incoming live mirror with different itemUid MUST NOT replace U1'
        )
        assert.ok(
          mount
            .findByAttr('data-testid', 'live-banner-status')
            ?.textContent.includes('任务已结束或移出活跃列表')
        )

        // Third: start poll #2, then external onReplace replaces file with manual doc (same id, no liveMission)
        const latePollPromise = app.pollLiveMissionState()
        await flushTicks()
        assert.ok(pollHooks.resolveLateLivePoll, 'Poll #2 must be in flight')

        const manualReplacement: CogniVeinDocument = {
          ...localManualDoc,
          id: 'live_item_77',
          title: '外部替换为手工文档'
        }
        env.host.replace(serialize(manualReplacement))
        await flushTicks()
        assert.equal(app.getDoc().liveMission, undefined)
        assert.equal(app.getDoc().title, '外部替换为手工文档')

        // Now resolve late live poll #2 -> MUST NOT flip manual doc back into read-only live mirror!
        pollHooks.resolveLateLivePoll({
          state: { activeSandboxId: initial.id, sandboxes: [initial] },
          liveMeta: {
            activeMissionsCount: 1,
            runningWorkersCount: 1,
            needsYouCount: 0,
            lastSyncedAt: 6000,
            syncing: false
          }
        })
        await latePollPromise
        await flushTicks()

        assert.equal(
          app.getDoc().liveMission,
          undefined,
          'Late live poll after onReplace MUST NOT flip manual document back to read-only live mode'
        )
        assert.equal(app.getDoc().title, '外部替换为手工文档')

        app.dispose()
        env.host.dispose()
      }

      // (10) Round-4 P2-3: Unified bridgeSeq guard prevents stale unavailable rejection from
      //      refreshHostTrustedState (after onReplace) OR initial manual probe (after onReplace -> live)
      //      from flipping editor to offline-demo or killing live polling
      {
        // Path A: onReplace triggers refreshHostTrustedState -> push/poll succeeds -> stale refreshHostTrustedState rejects unavailable
        const liveV1 = makeLiveDoc({ id: 'live_item_77', title: '#77 · 初始版本', updatedAt: 1000 })
        const liveV2 = makeLiveDoc({
          id: 'live_item_77',
          title: '#77 · 外部替换版本',
          updatedAt: 2000
        })
        const liveV3 = makeLiveDoc({
          id: 'live_item_77',
          title: '#77 · 推送刷新版本',
          updatedAt: 3000
        })
        const liveV4 = makeLiveDoc({
          id: 'live_item_77',
          title: '#77 · 下一周期轮询成功',
          updatedAt: 4000
        })

        let stateGetCalls = 0
        let pollRefreshCalls = 0
        const hooks: { rejectStaleTrustedRefresh: ((err: unknown) => void) | null } = {
          rejectStaleTrustedRefresh: null
        }

        const envA = setupEnv(liveV1, async (name) => {
          if (name === 'cognivein.state.get') {
            stateGetCalls += 1
            if (stateGetCalls === 1) {
              return {
                state: { activeSandboxId: liveV1.id, sandboxes: [liveV1] },
                bots: [...FALLBACK_BOTS],
                liveMeta: {
                  activeMissionsCount: 1,
                  runningWorkersCount: 1,
                  needsYouCount: 0,
                  lastSyncedAt: 1000,
                  syncing: false
                }
              }
            }
            if (stateGetCalls === 2) {
              // Triggered by onReplace -> refreshHostTrustedState: suspend!
              return await new Promise((_resolve, reject) => {
                hooks.rejectStaleTrustedRefresh = reject
              })
            }
            // Push-triggered state.get succeeds with liveV3!
            return {
              state: { activeSandboxId: liveV3.id, sandboxes: [liveV3] },
              bots: [...FALLBACK_BOTS],
              liveMeta: {
                activeMissionsCount: 1,
                runningWorkersCount: 1,
                needsYouCount: 0,
                lastSyncedAt: 3000,
                syncing: false
              }
            }
          }
          if (name === 'cognivein.refreshLiveMissions') {
            pollRefreshCalls += 1
            return {
              state: { activeSandboxId: liveV4.id, sandboxes: [liveV4] },
              liveMeta: {
                activeMissionsCount: 1,
                runningWorkersCount: 1,
                needsYouCount: 0,
                lastSyncedAt: 4000,
                syncing: false
              }
            }
          }
          return {}
        })

        const mountA = new R2FakeNode('div')
        const appA = new CogniVeinEditorApp(mountA as unknown as HTMLElement, {
          livePollIntervalMs: 35,
          livePollTimeoutMs: 5000
        })
        await appA.mount()
        await flushTicks()

        // External onReplace with liveV2 triggers refreshHostTrustedState (call #2)
        envA.host.replace(serialize(liveV2))
        await flushTicks()
        assert.ok(hooks.rejectStaleTrustedRefresh, 'refreshHostTrustedState must be in flight')

        // Worker push arrives and newer state.get succeeds with liveV3
        envA.emitPluginEvent('cognivein.updated', { updatedAt: 3000 })
        await flushTicks()
        assert.equal(appA.getDoc().title, '#77 · 推送刷新版本')
        assert.equal(appA.getConnectionMode(), 'connected')

        // Now reject old refreshHostTrustedState with unavailable
        hooks.rejectStaleTrustedRefresh(
          Object.assign(new Error('stale unavailable'), { code: 'unavailable' })
        )
        await flushTicks()
        assert.equal(
          appA.getConnectionMode(),
          'connected',
          'Stale refreshHostTrustedState rejection MUST NOT flip to offline-demo'
        )

        const beforePoll = pollRefreshCalls
        await waitMs(80)
        assert.ok(
          pollRefreshCalls > beforePoll,
          'Live polling MUST continue after stale refreshHostTrustedState unavailable rejection'
        )
        assert.equal(appA.getDoc().title, '#77 · 下一周期轮询成功')

        appA.dispose()
        envA.host.dispose()

        // Path B: Initial mount on MANUAL doc has probeWorkerConnection in flight -> onReplace switches to LIVE -> push succeeds -> old manual probe rejects unavailable
        const manualInit: CogniVeinDocument = { ...localManualDoc, id: 'sb_manual_probe' }
        const liveReplaced = makeLiveDoc({
          id: 'live_item_78',
          title: '#78 · 外部切换实时镜像',
          updatedAt: 5000
        })
        const liveAfterPush = makeLiveDoc({
          id: 'live_item_78',
          title: '#78 · 推送已更新',
          updatedAt: 6000
        })
        let manualProbeCalls = 0
        let pathBPollCalls = 0
        const hooksB: { rejectManualProbe: ((err: unknown) => void) | null } = {
          rejectManualProbe: null
        }

        const envB = setupEnv(manualInit, async (name) => {
          if (name === 'cognivein.state.get') {
            manualProbeCalls += 1
            if (manualProbeCalls === 1) {
              return await new Promise((_resolve, reject) => {
                hooksB.rejectManualProbe = reject
              })
            }
            return {
              state: { activeSandboxId: liveAfterPush.id, sandboxes: [liveAfterPush] },
              bots: [...FALLBACK_BOTS],
              liveMeta: {
                activeMissionsCount: 1,
                runningWorkersCount: 1,
                needsYouCount: 0,
                lastSyncedAt: 6000,
                syncing: false
              }
            }
          }
          if (name === 'cognivein.refreshLiveMissions') {
            pathBPollCalls += 1
            return {
              state: { activeSandboxId: liveAfterPush.id, sandboxes: [liveAfterPush] },
              liveMeta: {
                activeMissionsCount: 1,
                runningWorkersCount: 1,
                needsYouCount: 0,
                lastSyncedAt: 6500,
                syncing: false
              }
            }
          }
          return {}
        })

        const mountB = new R2FakeNode('div')
        const appB = new CogniVeinEditorApp(mountB as unknown as HTMLElement, {
          livePollIntervalMs: 35,
          livePollTimeoutMs: 5000
        })
        await appB.mount()
        await flushTicks()
        assert.ok(hooksB.rejectManualProbe, 'Initial manual probe must be in flight')

        // Replace manual doc with live mirror while initial manual probe is pending
        envB.host.replace(serialize(liveReplaced))
        await flushTicks()
        envB.emitPluginEvent('cognivein.updated', { updatedAt: 6000 })
        await flushTicks()
        assert.equal(appB.getDoc().title, '#78 · 推送已更新')
        assert.equal(appB.getConnectionMode(), 'connected')

        // Now reject old manual probe with unavailable
        hooksB.rejectManualProbe(
          Object.assign(new Error('old manual probe unavailable'), { code: 'unavailable' })
        )
        await flushTicks()
        assert.equal(
          appB.getConnectionMode(),
          'connected',
          'Stale manual probe unavailable rejection after onReplace->live MUST NOT flip to offline-demo'
        )
        const beforeB = pathBPollCalls
        await waitMs(80)
        assert.ok(
          pathBPollCalls > beforeB,
          'Live polling MUST remain active after stale manual probe'
        )

        appB.dispose()
        envB.host.dispose()
      }

      // (11) Round-4 P2-4: Old live file with different itemUid MUST be classified as removed &
      //      disable Promote EVEN WHEN liveMeta.error is simultaneously set (e.g. worktree ps failed)
      {
        const oldFileU1 = makeLiveDoc({
          id: 'live_item_77',
          title: '#77 · 旧任务 U1',
          liveMission: {
            readonly: true,
            itemNumber: 77,
            itemUid: 'U1',
            ownerBot: 'neon4',
            itemStatus: 'in_progress',
            activeWorkersCount: 1,
            totalWorkersCount: 1,
            syncedAt: 2000,
            source: 'agent-loft-live'
          }
        })
        const promoteCalls: Array<Record<string, unknown>> = []
        const env = setupEnv(oldFileU1, async (name, input) => {
          if (name === 'cognivein.state.get' || name === 'cognivein.refreshLiveMissions') {
            return {
              state: {
                activeSandboxId: 'live_item_77',
                sandboxes: [
                  makeLiveDoc({
                    id: 'live_item_77',
                    title: '#77 · 异 UID 新任务 U2',
                    updatedAt: 5000,
                    liveMission: {
                      readonly: true,
                      itemNumber: 77,
                      itemUid: 'U2',
                      ownerBot: 'neon4',
                      itemStatus: 'in_progress',
                      activeWorkersCount: 1,
                      totalWorkersCount: 1,
                      syncedAt: 5000,
                      source: 'agent-loft-live'
                    }
                  })
                ]
              },
              bots: [...FALLBACK_BOTS],
              liveMeta: {
                activeMissionsCount: 1,
                runningWorkersCount: 1,
                needsYouCount: 0,
                lastSyncedAt: 5000,
                syncing: false,
                error: 'worktree ps failed'
              }
            }
          }
          if (name === 'cognivein.promoteLiveMission') {
            promoteCalls.push(input)
            return { ok: true }
          }
          return {}
        })

        const mount = new R2FakeNode('div')
        const app = new CogniVeinEditorApp(mount as unknown as HTMLElement, {
          livePollIntervalMs: 0
        })
        await app.mount()
        await flushTicks()

        const statusText = mount.findByAttr('data-testid', 'live-banner-status')?.textContent ?? ''
        assert.ok(
          statusText.includes('任务已结束或移出活跃列表'),
          'UID mismatch MUST classify view as removed even when liveMeta.error is set'
        )
        const promoteBtn = mount.findByAttr('data-action', 'promote-live-mission')
        assert.ok(promoteBtn)
        assert.equal(promoteBtn.disabled, true, 'Promote button MUST be disabled on UID mismatch')
        promoteBtn.dispatch('click')
        await flushTicks()
        assert.equal(promoteCalls.length, 0, 'Disabled promote button MUST NOT invoke promote RPC')

        app.dispose()
        env.host.dispose()
      }

      // (12) Round-5 P2-1A: Manual doc initial probe pending -> onReplace (updated manual doc) ->
      //      old probe resolves (discarded) -> fresh probe connects -> overview edit + Cmd+S syncs to Worker & disk
      {
        const manualV1: CogniVeinDocument = {
          ...localManualDoc,
          id: 'sb_r5_manual_replace',
          title: '初始手工标题 V1',
          updatedAt: 1000
        }
        const manualV2: CogniVeinDocument = {
          ...localManualDoc,
          id: 'sb_r5_manual_replace',
          title: '外部更新标题 V2',
          updatedAt: 2000
        }
        let stateGetCalls = 0
        const syncedTitles: string[] = []
        const hooks: { resolveOldProbe: ((v: unknown) => void) | null } = {
          resolveOldProbe: null
        }
        const env = setupEnv(manualV1, async (name, input) => {
          if (name === 'cognivein.state.get') {
            stateGetCalls += 1
            if (stateGetCalls === 1) {
              return await new Promise((resolve) => {
                hooks.resolveOldProbe = resolve
              })
            }
            return {
              state: { activeSandboxId: manualV2.id, sandboxes: [manualV2] },
              bots: [...FALLBACK_BOTS]
            }
          }
          if (name === 'cognivein.sandbox.syncDoc') {
            const sb = input['sandbox'] as CogniVeinDocument
            syncedTitles.push(sb.title)
            return { sandbox: sb }
          }
          return {}
        })

        const mount = new R2FakeNode('div')
        const app = new CogniVeinEditorApp(mount as unknown as HTMLElement, {
          livePollIntervalMs: 0
        })
        await app.mount()
        await flushTicks()
        assert.equal(app.getConnectionMode(), 'connecting')
        assert.ok(hooks.resolveOldProbe, 'Initial probe must be in flight')

        // External onReplace updates the same-ID manual doc while connecting
        env.host.replace(serialize(manualV2))
        await flushTicks()

        // Deliver old probe response after onReplace
        hooks.resolveOldProbe({
          state: { activeSandboxId: manualV1.id, sandboxes: [manualV1] },
          bots: [...FALLBACK_BOTS]
        })
        await flushTicks()

        assert.equal(
          app.getConnectionMode(),
          'connected',
          'Fresh probe after onReplace MUST transition manual doc to connected'
        )
        assert.ok(stateGetCalls >= 2, 'onReplace during connecting must launch fresh state.get')
        assert.equal(syncedTitles.length, 1, 'Fresh probe must sync replaced manual doc')
        assert.equal(syncedTitles[0], '外部更新标题 V2')

        // Edit overview title, save overview, press Cmd+S
        mount.findByClass('cv-doc-title')?.dispatch('click')
        await flushTicks()
        const titleInput = mount.findByAttr('data-role', 'overview-title-input')
        assert.ok(titleInput)
        titleInput.value = '用户最终编辑标题 V3'
        mount.findByAttr('data-action', 'save-overview')?.dispatch('click')
        await flushTicks()
        env.dispatchKeyDown({ metaKey: true, key: 's' })
        await waitMs(20)
        await flushTicks(20)

        assert.equal(syncedTitles.length, 2, 'Overview edit must trigger 2nd syncDoc to Worker')
        assert.equal(syncedTitles[1], '用户最终编辑标题 V3')
        assert.equal(app.getDoc().title, '用户最终编辑标题 V3')
        assert.ok(env.host.text?.includes('用户最终编辑标题 V3'), 'Disk must receive edited title')
        assert.equal(mount.findByClass('cv-toast')?.textContent, '文档已保存同步')

        app.dispose()
        env.host.dispose()
      }

      // (13) Round-5 P2-1B: Live doc initial probe pending -> onReplace (manual doc) ->
      //      old probe resolves -> connects & syncs; AND edit + Cmd+S while connecting does NOT
      //      falsely claim 文档已保存同步, then flushes safely when host push restores connected!
      {
        const liveInit = makeLiveDoc({
          id: 'live_item_77',
          title: '#77 · 初挂实时文档',
          updatedAt: 1000
        })
        const manualReplaced: CogniVeinDocument = {
          ...localManualDoc,
          id: 'sb_replaced_manual',
          title: '替换后的手工文档',
          branches: [
            {
              id: 'br_locked_host',
              parentMainNodeId: 'mn_1',
              title: '分支',
              question: '问题',
              contextBrief: '前情提要',
              status: 'discussing',
              assigneeBot: 'Helium',
              laneColor: 'teal',
              replies: [],
              createdAt: 1000,
              updatedAt: 1000
            }
          ],
          updatedAt: 2000
        }
        const hostWithLockedBranch: CogniVeinDocument = {
          ...manualReplaced,
          branches: [
            {
              ...manualReplaced.branches[0],
              status: 'locked',
              decision: {
                conclusion: '宿主已锁死结论',
                constraints: ['不可覆盖'],
                rejectedOptions: [],
                lockedBy: 'human',
                sealHash: 'seal_r5_locked_01',
                lockedAt: 2500
              },
              updatedAt: 2500
            }
          ],
          updatedAt: 2500
        }

        let stateGetCalls = 0
        const syncedDocs: CogniVeinDocument[] = []
        const hooks: {
          resolveLiveProbe: ((v: unknown) => void) | null
          resolveManualProbe: ((v: unknown) => void) | null
        } = { resolveLiveProbe: null, resolveManualProbe: null }

        const env = setupEnv(liveInit, async (name, input) => {
          if (name === 'cognivein.state.get') {
            stateGetCalls += 1
            if (stateGetCalls === 1) {
              return await new Promise((resolve) => {
                hooks.resolveLiveProbe = resolve
              })
            }
            if (stateGetCalls === 2) {
              return await new Promise((resolve) => {
                hooks.resolveManualProbe = resolve
              })
            }
            return {
              state: {
                activeSandboxId: hostWithLockedBranch.id,
                sandboxes: [hostWithLockedBranch]
              },
              bots: [...FALLBACK_BOTS]
            }
          }
          if (name === 'cognivein.sandbox.syncDoc') {
            const sb = input['sandbox'] as CogniVeinDocument
            syncedDocs.push(JSON.parse(JSON.stringify(sb)) as CogniVeinDocument)
            return { sandbox: sb }
          }
          return {}
        })

        const mount = new R2FakeNode('div')
        const app = new CogniVeinEditorApp(mount as unknown as HTMLElement, {
          livePollIntervalMs: 0
        })
        await app.mount()
        await flushTicks()
        assert.equal(app.getConnectionMode(), 'connecting')
        assert.ok(hooks.resolveLiveProbe)

        // Replace live doc with manual doc while initial live probe is pending
        env.host.replace(serialize(manualReplaced))
        await flushTicks()
        assert.ok(hooks.resolveManualProbe, 'Replacement manual doc must launch fresh probe')

        // Old live probe resolves -> discarded; new manual probe still pending (still connecting!)
        hooks.resolveLiveProbe({
          state: { activeSandboxId: liveInit.id, sandboxes: [liveInit] },
          bots: [...FALLBACK_BOTS]
        })
        await flushTicks()
        assert.equal(app.getConnectionMode(), 'connecting')

        // Edit overview title + Save + Cmd+S while STILL connecting
        mount.findByClass('cv-doc-title')?.dispatch('click')
        await flushTicks()
        const titleInput = mount.findByAttr('data-role', 'overview-title-input')
        assert.ok(titleInput)
        titleInput.value = '连接前保存的新标题'
        mount.findByAttr('data-action', 'save-overview')?.dispatch('click')
        await flushTicks()
        env.dispatchKeyDown({ metaKey: true, key: 's' })
        await waitMs(20)
        await flushTicks(20)

        assert.equal(syncedDocs.length, 0, 'Must not call syncDoc before connected')
        const connectingToast = mount.findByClass('cv-toast')?.textContent ?? ''
        assert.equal(
          connectingToast.includes('文档已保存同步'),
          false,
          'Cmd+S while connecting MUST NOT falsely claim 文档已保存同步'
        )
        assert.ok(
          connectingToast.includes('等待连接宿主后同步'),
          `Expected pending sync toast, got: ${connectingToast}`
        )

        // Host push arrives and restores connected -> pending edit MUST flush via safe sync path
        // preserving host locked branch!
        env.emitPluginEvent('cognivein.updated', { updatedAt: 3000 })
        await flushTicks()
        await flushTicks()

        assert.equal(app.getConnectionMode(), 'connected')
        assert.equal(syncedDocs.length, 1, 'Host push must flush pending manual edit via syncDoc')
        assert.equal(syncedDocs[0].title, '连接前保存的新标题')
        assert.equal(
          syncedDocs[0].branches[0].decision?.conclusion,
          '宿主已锁死结论',
          'Flushed syncDoc MUST preserve host locked branch instead of blindly overwriting it'
        )

        // Resolving superseded probe #2 late must not trigger duplicate syncDoc
        hooks.resolveManualProbe({
          state: { activeSandboxId: hostWithLockedBranch.id, sandboxes: [hostWithLockedBranch] },
          bots: [...FALLBACK_BOTS]
        })
        await flushTicks(20)
        assert.equal(syncedDocs.length, 1, 'Superseded probe #2 must not send duplicate syncDoc')

        app.dispose()
        env.host.dispose()
      }

      // (14) Round-5 P2-2: Known file itemUid 'U1' MUST survive U2 -> UID-less intermediate response ->
      //      U2 refresh, keep promote disabled, and ALWAYS preserve expectedItemUid: 'U1'
      {
        const diskFileU1 = makeLiveDoc({
          id: 'live_item_77',
          title: '#77 · 磁盘镜像 U1',
          liveMission: {
            readonly: true,
            itemNumber: 77,
            itemUid: 'U1',
            ownerBot: 'neon4',
            itemStatus: 'in_progress',
            activeWorkersCount: 1,
            totalWorkersCount: 1,
            syncedAt: 2000,
            source: 'agent-loft-live'
          }
        })
        const workerU2 = makeLiveDoc({
          id: 'live_item_77',
          title: '#77 · 异任务 U2',
          updatedAt: 5000,
          liveMission: {
            readonly: true,
            itemNumber: 77,
            itemUid: 'U2',
            ownerBot: 'neon4',
            itemStatus: 'in_progress',
            activeWorkersCount: 1,
            totalWorkersCount: 1,
            syncedAt: 5000,
            source: 'agent-loft-live'
          }
        })
        const workerUidLess = makeLiveDoc({
          id: 'live_item_77',
          title: '#77 · 暂缺 UID 响应',
          updatedAt: 6000,
          liveMission: {
            readonly: true,
            itemNumber: 77,
            ownerBot: 'neon4',
            itemStatus: 'in_progress',
            activeWorkersCount: 1,
            totalWorkersCount: 1,
            syncedAt: 6000,
            source: 'agent-loft-live'
          }
        })
        const workerU1Restored = makeLiveDoc({
          id: 'live_item_77',
          title: '#77 · 恢复匹配 U1',
          updatedAt: 7000,
          liveMission: {
            readonly: true,
            itemNumber: 77,
            itemUid: 'U1',
            ownerBot: 'neon4',
            itemStatus: 'in_progress',
            activeWorkersCount: 1,
            totalWorkersCount: 1,
            syncedAt: 7000,
            source: 'agent-loft-live'
          }
        })

        let currentWorkerDoc: CogniVeinDocument = workerU2
        let currentLiveError: string | undefined = 'worktree ps failed'
        const promoteCalls: Array<Record<string, unknown>> = []

        const env = setupEnv(diskFileU1, async (name, input) => {
          if (name === 'cognivein.state.get' || name === 'cognivein.refreshLiveMissions') {
            return {
              state: { activeSandboxId: currentWorkerDoc.id, sandboxes: [currentWorkerDoc] },
              bots: [...FALLBACK_BOTS],
              liveMeta: {
                activeMissionsCount: 1,
                runningWorkersCount: 1,
                needsYouCount: 0,
                lastSyncedAt: currentWorkerDoc.updatedAt,
                syncing: false,
                ...(currentLiveError ? { error: currentLiveError } : {})
              }
            }
          }
          if (name === 'cognivein.promoteLiveMission') {
            promoteCalls.push(input)
            const expectedUid = input['expectedItemUid']
            const workerUid = currentWorkerDoc.liveMission?.itemUid
            if (expectedUid && expectedUid !== workerUid) {
              throw Object.assign(new Error('实时任务身份已变更（UID 不匹配）'), {
                code: 'ITEM_UID_MISMATCH'
              })
            }
            return {
              ok: true,
              sandbox: { ...currentWorkerDoc, id: 'sb_promoted_u1', liveMission: undefined },
              opened: true
            }
          }
          return {}
        })

        const mount = new R2FakeNode('div')
        const app = new CogniVeinEditorApp(mount as unknown as HTMLElement, {
          livePollIntervalMs: 0
        })
        await app.mount()
        await flushTicks()

        // Step 1: U1 file vs U2 worker -> mismatch detected, promote disabled
        assert.equal(app.getDoc().liveMission?.itemUid, 'U1')
        assert.equal(mount.findByAttr('data-action', 'promote-live-mission')?.disabled, true)

        // Step 2: Intermediate UID-less response arrives -> MUST NOT erase U1 or re-enable promote!
        currentWorkerDoc = workerUidLess
        currentLiveError = undefined
        await app.pollLiveMissionState()
        await flushTicks()

        assert.equal(
          app.getDoc().liveMission?.itemUid,
          'U1',
          'UID-less intermediate response MUST NOT erase pinned file itemUid U1'
        )
        assert.equal(
          app.getDoc().title,
          '#77 · 磁盘镜像 U1',
          'UID-less intermediate response MUST NOT overwrite pinned U1 document'
        )
        const promoteBtnAfterUidLess = mount.findByAttr('data-action', 'promote-live-mission')
        assert.equal(
          promoteBtnAfterUidLess?.disabled,
          true,
          'Promote MUST stay disabled when incoming live response lacks itemUid for pinned U1 file'
        )
        promoteBtnAfterUidLess?.dispatch('click')
        await flushTicks()
        assert.equal(promoteCalls.length, 0, 'Clicking disabled promote must make 0 RPCs')

        // Step 3: Worker refreshes back to U2 -> promote still disabled & direct handler still blocked
        currentWorkerDoc = workerU2
        await app.pollLiveMissionState()
        await flushTicks()
        assert.equal(mount.findByAttr('data-action', 'promote-live-mission')?.disabled, true)
        await (
          app as unknown as { handlePromoteLiveMission: () => Promise<void> }
        ).handlePromoteLiveMission()
        assert.equal(promoteCalls.length, 0)

        // Step 4: Even if liveSyncStatus were forced to synced (defense-in-depth check), direct
        //         handlePromoteLiveMission STILL sends expectedItemUid: 'U1' and gets ITEM_UID_MISMATCH
        ;(app as unknown as { liveSyncStatus: string }).liveSyncStatus = 'synced'
        await (
          app as unknown as { handlePromoteLiveMission: () => Promise<void> }
        ).handlePromoteLiveMission()
        await flushTicks()
        assert.equal(promoteCalls.length, 1)
        assert.equal(
          promoteCalls[0]['expectedItemUid'],
          'U1',
          'Promote RPC MUST ALWAYS carry pinned expectedItemUid U1'
        )
        assert.ok(mount.findByClass('cv-toast')?.textContent.includes('UID 不匹配'))

        // Step 5: Worker returns matching U1 -> live updates and promote resume cleanly with expectedItemUid: 'U1'
        currentWorkerDoc = workerU1Restored
        await app.pollLiveMissionState()
        await flushTicks()
        assert.equal(app.getDoc().title, '#77 · 恢复匹配 U1')
        const promoteBtnRestored = mount.findByAttr('data-action', 'promote-live-mission')
        assert.equal(promoteBtnRestored?.disabled, false)
        promoteBtnRestored?.dispatch('click')
        await flushTicks()
        assert.equal(promoteCalls.length, 2)
        assert.equal(promoteCalls[1]['expectedItemUid'], 'U1')

        app.dispose()
        env.host.dispose()
      }

      // (15) Round-6 P2-1 & P2-2: Bounded manual sync retry on persistent storage rejection AND real 256 KiB too_large
      //      across both manual-to-manual and live-to-manual onReplace paths; Cmd+S NEVER displays 文档已保存同步
      //      before host syncDoc confirms!
      for (const mountKind of ['manual', 'live'] as const) {
        for (const failureMode of ['storage_reject', 'too_large'] as const) {
          const initDoc: CogniVeinDocument =
            mountKind === 'manual'
              ? {
                  ...localManualDoc,
                  id: `sb_r6_${mountKind}_${failureMode}`,
                  title: '旧主存储标题',
                  updatedAt: 1000
                }
              : makeLiveDoc({
                  id: 'live_item_77',
                  title: '#77 · 初挂实时镜像',
                  updatedAt: 1000
                })
          const replacedDoc: CogniVeinDocument = {
            ...localManualDoc,
            id: `sb_r6_${mountKind}_${failureMode}`,
            title: '旧主存储标题',
            goal: failureMode === 'too_large' ? 'x'.repeat(263_000) : '正常目标',
            updatedAt: 2000
          }
          let storedMainTitle = '旧主存储标题'
          let storageRejecting = true
          let stateGetCalls = 0
          const syncDocPayloads: CogniVeinDocument[] = []
          const hooks: {
            resolveProbe1: ((v: unknown) => void) | null
            resolveProbe2: ((v: unknown) => void) | null
            pausedSyncResolve: ((v: unknown) => void) | null
            pausedSyncReject: ((e: unknown) => void) | null
          } = {
            resolveProbe1: null,
            resolveProbe2: null,
            pausedSyncResolve: null,
            pausedSyncReject: null
          }
          let pauseNextSyncDoc = false

          const env = setupEnv(initDoc, async (name, input) => {
            if (name === 'cognivein.state.get') {
              stateGetCalls += 1
              if (stateGetCalls === 1) {
                return await new Promise((resolve) => {
                  hooks.resolveProbe1 = resolve
                })
              }
              if (stateGetCalls === 2) {
                return await new Promise((resolve) => {
                  hooks.resolveProbe2 = resolve
                })
              }
              return {
                state: {
                  activeSandboxId: replacedDoc.id,
                  sandboxes: [{ ...replacedDoc, title: storedMainTitle }]
                },
                bots: [...FALLBACK_BOTS]
              }
            }
            if (name === 'cognivein.sandbox.syncDoc') {
              const sb = JSON.parse(JSON.stringify(input['sandbox'])) as CogniVeinDocument
              syncDocPayloads.push(sb)
              if (pauseNextSyncDoc) {
                pauseNextSyncDoc = false
                return await new Promise((resolve, reject) => {
                  hooks.pausedSyncResolve = resolve
                  hooks.pausedSyncReject = reject
                })
              }
              if (failureMode === 'too_large' && storageRejecting) {
                const payloadBytes = new TextEncoder().encode(JSON.stringify(sb)).byteLength
                assert.ok(
                  payloadBytes > 256 * 1024,
                  `Expected real >256 KiB payload, got ${payloadBytes}`
                )
                throw Object.assign(new Error('存储空间超出 256 KiB 配额上限'), {
                  code: 'too_large'
                })
              }
              if (storageRejecting) {
                throw Object.assign(new Error('storage_write_rejected'), {
                  code: 'storage_error'
                })
              }
              storedMainTitle = sb.title
              return { sandbox: sb }
            }
            return {}
          })

          const mount = new R2FakeNode('div')
          const app = new CogniVeinEditorApp(mount as unknown as HTMLElement, {
            livePollIntervalMs: 0
          })
          await app.mount()
          await flushTicks()
          assert.equal(app.getConnectionMode(), 'connecting')
          assert.ok(hooks.resolveProbe1)

          // External onReplace arrives while probe #1 is pending -> launches probe #2
          env.host.replace(serialize(replacedDoc))
          await flushTicks()
          assert.ok(hooks.resolveProbe2)

          // Deliver stale probe #1 -> discarded; still connecting
          hooks.resolveProbe1({
            state: { activeSandboxId: initDoc.id, sandboxes: [initDoc] },
            bots: [...FALLBACK_BOTS]
          })
          await flushTicks()
          assert.equal(app.getConnectionMode(), 'connecting')

          // Edit overview title, save overview, and press Cmd+S while still connecting
          mount.findByClass('cv-doc-title')?.dispatch('click')
          await flushTicks()
          const titleInput = mount.findByAttr('data-role', 'overview-title-input')
          assert.ok(titleInput)
          titleInput.value = '用户新标题 R6'
          mount.findByAttr('data-action', 'save-overview')?.dispatch('click')
          await flushTicks()
          env.dispatchKeyDown({ metaKey: true, key: 's' })
          await waitMs(20)
          await flushTicks(20)

          assert.equal(syncDocPayloads.length, 0)
          assert.ok(env.host.text?.includes('用户新标题 R6'), 'Disk must hold edited title')
          assert.equal(
            mount.findByClass('cv-toast')?.textContent,
            '已保存到磁盘，等待连接宿主后同步'
          )

          // Release probe #2 -> initial reconnect triggers EXACTLY 1 syncDoc (which fails)
          hooks.resolveProbe2({
            state: {
              activeSandboxId: replacedDoc.id,
              sandboxes: [{ ...replacedDoc, title: storedMainTitle }]
            },
            bots: [...FALLBACK_BOTS]
          })
          await flushTicks(30)

          assert.equal(app.getConnectionMode(), 'connected')
          assert.equal(
            syncDocPayloads.length,
            1,
            `${mountKind}/${failureMode}: initial reconnect MUST trigger exactly 1 syncDoc`
          )
          assert.equal(storedMainTitle, '旧主存储标题')
          assert.equal(
            (app as unknown as { hasPendingManualSync: boolean }).hasPendingManualSync,
            true,
            `${mountKind}/${failureMode}: pending flag must stay true after syncDoc failure`
          )

          // Subsequent background host push while already connected MUST trigger 0 additional syncDoc calls
          env.emitPluginEvent('cognivein.updated', { updatedAt: 4000 })
          await flushTicks(30)
          assert.equal(
            syncDocPayloads.length,
            1,
            `${mountKind}/${failureMode}: background host push MUST trigger 0 retries for failed version`
          )

          // Explicit Cmd+S while pausing the retry syncDoc in flight -> MUST NOT show 文档已保存同步!
          pauseNextSyncDoc = true
          env.dispatchKeyDown({ metaKey: true, key: 's' })
          await waitMs(20)
          await flushTicks(20)

          assert.equal(
            syncDocPayloads.length,
            2,
            `${mountKind}/${failureMode}: explicit Cmd+S MUST trigger exactly 1 retry syncDoc`
          )
          assert.ok(hooks.pausedSyncReject, 'Retry syncDoc must be paused in flight')
          const inFlightRetryToast = mount.findByClass('cv-toast')?.textContent ?? ''
          assert.equal(
            inFlightRetryToast.includes('文档已保存同步'),
            false,
            `${mountKind}/${failureMode}: Cmd+S MUST NOT show 文档已保存同步 while syncDoc is in flight`
          )
          assert.ok(
            inFlightRetryToast.includes('正在同步到宿主'),
            `${mountKind}/${failureMode}: Expected syncing toast while paused, got: ${inFlightRetryToast}`
          )
          assert.equal(storedMainTitle, '旧主存储标题')
          assert.equal(
            (app as unknown as { hasPendingManualSync: boolean }).hasPendingManualSync,
            true
          )

          // Reject paused retry -> MUST stop after 1 attempt (no loop!), never show 文档已保存同步
          hooks.pausedSyncReject(
            Object.assign(
              new Error(
                failureMode === 'too_large'
                  ? '存储空间超出 256 KiB 配额上限'
                  : 'storage_write_rejected'
              ),
              { code: failureMode === 'too_large' ? 'too_large' : 'storage_error' }
            )
          )
          await flushTicks(40)

          assert.equal(
            syncDocPayloads.length,
            2,
            `${mountKind}/${failureMode}: failed Cmd+S retry MUST stop after 1 attempt (zero loop)`
          )
          const failedRetryToast = mount.findByClass('cv-toast')?.textContent ?? ''
          assert.equal(
            failedRetryToast.includes('文档已保存同步'),
            false,
            `${mountKind}/${failureMode}: rejected Cmd+S MUST NEVER show 文档已保存同步`
          )
          assert.equal(
            (app as unknown as { hasPendingManualSync: boolean }).hasPendingManualSync,
            true
          )

          // Recover storage and press Cmd+S once (pausing first to verify in-flight -> confirmed transition)
          storageRejecting = false
          pauseNextSyncDoc = true
          hooks.pausedSyncResolve = null
          hooks.pausedSyncReject = null
          env.dispatchKeyDown({ metaKey: true, key: 's' })
          await waitMs(20)
          await flushTicks(20)

          assert.equal(syncDocPayloads.length, 3)
          const resolveRecovered = hooks.pausedSyncResolve as ((v: unknown) => void) | null
          assert.ok(resolveRecovered)
          assert.equal(
            (mount.findByClass('cv-toast')?.textContent ?? '').includes('文档已保存同步'),
            false
          )
          assert.equal(storedMainTitle, '旧主存储标题')

          const recoveredPayload = syncDocPayloads[2]
          storedMainTitle = recoveredPayload.title
          resolveRecovered({ sandbox: recoveredPayload })
          await flushTicks(30)

          assert.equal(syncDocPayloads.length, 3, 'Recovery Cmd+S must issue exactly 1 syncDoc')
          assert.equal(storedMainTitle, '用户新标题 R6')
          assert.ok(env.host.text?.includes('用户新标题 R6'))
          assert.equal(
            (app as unknown as { hasPendingManualSync: boolean }).hasPendingManualSync,
            false,
            'Pending flag must clear once host syncDoc confirms'
          )
          assert.equal(mount.findByClass('cv-toast')?.textContent, '文档已保存同步')

          app.dispose()
          env.host.dispose()
        }
      }

      // (16) Round-6 P2-1 & P2-2: Normal connected path — host push while initial syncDoc is in flight
      //      coalesces cleanly (1 syncDoc total), and Cmd+S while normal edit syncDoc is paused in flight
      //      waits for confirmation (never shows 文档已保存同步 early, handles both resolve & reject)
      {
        const normalDoc: CogniVeinDocument = {
          ...localManualDoc,
          id: 'sb_r6_coalesce_normal',
          title: '初始正常标题',
          updatedAt: 1000
        }
        let storedTitle = '初始正常标题'
        const syncCalls: CogniVeinDocument[] = []
        const syncHooks: {
          resolve: ((v: unknown) => void) | null
          reject: ((e: unknown) => void) | null
        } = { resolve: null, reject: null }
        const takeResolve = (): ((v: unknown) => void) | null => {
          const fn = syncHooks.resolve
          syncHooks.resolve = null
          syncHooks.reject = null
          return fn
        }
        const takeReject = (): ((e: unknown) => void) | null => {
          const fn = syncHooks.reject
          syncHooks.resolve = null
          syncHooks.reject = null
          return fn
        }
        let pauseEverySync = true

        const env = setupEnv(normalDoc, async (name, input) => {
          if (name === 'cognivein.state.get') {
            return {
              state: {
                activeSandboxId: normalDoc.id,
                sandboxes: [{ ...normalDoc, title: storedTitle }]
              },
              bots: [...FALLBACK_BOTS]
            }
          }
          if (name === 'cognivein.sandbox.syncDoc') {
            const sb = JSON.parse(JSON.stringify(input['sandbox'])) as CogniVeinDocument
            syncCalls.push(sb)
            if (pauseEverySync) {
              return await new Promise((resolve, reject) => {
                syncHooks.resolve = resolve
                syncHooks.reject = reject
              })
            }
            storedTitle = sb.title
            return { sandbox: sb }
          }
          return {}
        })

        const mount = new R2FakeNode('div')
        const app = new CogniVeinEditorApp(mount as unknown as HTMLElement, {
          livePollIntervalMs: 0
        })
        await app.mount()
        await flushTicks(20)

        // Probe finished state.get and initial syncDoc #1 is paused in flight
        assert.equal(app.getConnectionMode(), 'connected')
        assert.equal(syncCalls.length, 1)
        assert.ok(syncHooks.resolve)

        // Host push arrives while initial syncDoc #1 is still in flight -> MUST coalesce (still 1 syncDoc!)
        env.emitPluginEvent('cognivein.updated', { updatedAt: 2000 })
        await flushTicks(20)
        assert.equal(
          syncCalls.length,
          1,
          'Host push while initial syncDoc is in flight MUST coalesce without duplicate syncDoc'
        )

        // Resolve initial syncDoc #1
        storedTitle = syncCalls[0].title
        const resolve1 = takeResolve()
        assert.ok(resolve1)
        resolve1({ sandbox: syncCalls[0] })
        await flushTicks(20)
        assert.equal(syncCalls.length, 1)

        // Edit overview title while connected -> syncDoc #2 starts and pauses in flight
        mount.findByClass('cv-doc-title')?.dispatch('click')
        await flushTicks()
        const titleInput = mount.findByAttr('data-role', 'overview-title-input')
        assert.ok(titleInput)
        titleInput.value = '正常编辑待确认标题'
        mount.findByAttr('data-action', 'save-overview')?.dispatch('click')
        await flushTicks(20)
        assert.equal(syncCalls.length, 2)
        assert.ok(syncHooks.resolve)

        // Press Cmd+S while syncDoc #2 is paused in flight -> coalesces (still 2!), shows syncing toast
        env.dispatchKeyDown({ metaKey: true, key: 's' })
        await waitMs(20)
        await flushTicks(20)
        assert.equal(
          syncCalls.length,
          2,
          'Cmd+S while edit syncDoc is in flight MUST coalesce instead of duplicating'
        )
        const pausedToast = mount.findByClass('cv-toast')?.textContent ?? ''
        assert.equal(pausedToast.includes('文档已保存同步'), false)
        assert.ok(pausedToast.includes('正在同步到宿主'))
        assert.equal(storedTitle, '初始正常标题')
        assert.equal(
          (app as unknown as { hasPendingManualSync: boolean }).hasPendingManualSync,
          true
        )

        // Resolve syncDoc #2 with success -> updates toast to 文档已保存同步 & clears pending flag
        storedTitle = syncCalls[1].title
        const resolve2 = takeResolve()
        assert.ok(resolve2)
        resolve2({ sandbox: syncCalls[1] })
        await flushTicks(20)
        assert.equal(storedTitle, '正常编辑待确认标题')
        assert.equal(
          (app as unknown as { hasPendingManualSync: boolean }).hasPendingManualSync,
          false
        )
        assert.equal(mount.findByClass('cv-toast')?.textContent, '文档已保存同步')

        // Second normal edit whose syncDoc #3 rejects while Cmd+S is awaiting it
        mount.findByClass('cv-doc-title')?.dispatch('click')
        await flushTicks()
        const titleInput2 = mount.findByAttr('data-role', 'overview-title-input')
        assert.ok(titleInput2)
        titleInput2.value = '会失败的第二次编辑'
        mount.findByAttr('data-action', 'save-overview')?.dispatch('click')
        await flushTicks(20)
        assert.equal(syncCalls.length, 3)
        assert.ok(syncHooks.reject)

        env.dispatchKeyDown({ metaKey: true, key: 's' })
        await waitMs(20)
        await flushTicks(20)
        assert.equal(syncCalls.length, 3)
        assert.equal(
          (mount.findByClass('cv-toast')?.textContent ?? '').includes('文档已保存同步'),
          false
        )

        const reject3 = takeReject()
        assert.ok(reject3)
        reject3(Object.assign(new Error('host_write_failed'), { code: 'storage_error' }))
        await flushTicks(20)
        assert.equal(syncCalls.length, 3)
        assert.equal(
          (mount.findByClass('cv-toast')?.textContent ?? '').includes('文档已保存同步'),
          false
        )
        assert.equal(
          (app as unknown as { hasPendingManualSync: boolean }).hasPendingManualSync,
          true
        )
        assert.equal(storedTitle, '正常编辑待确认标题')

        pauseEverySync = false
        app.dispose()
        env.host.dispose()
      }

      // (17) Round-6 P2-3 Layer 3: Same-item UID-less session.onReplace MUST preserve pinnedLiveItemUid ('U1'),
      //      keep promote disabled, and always send expectedItemUid: 'U1' (rejected when Worker refreshes to U2);
      //      legacy UID-less file remains compatible and switching to another item updates pinned UID normally.
      {
        const diskU1 = makeLiveDoc({
          id: 'live_item_77',
          title: '#77 · 已知 U1 快照',
          liveMission: {
            readonly: true,
            itemNumber: 77,
            itemUid: 'U1',
            ownerBot: 'neon4',
            itemStatus: 'in_progress',
            activeWorkersCount: 1,
            totalWorkersCount: 1,
            syncedAt: 2000,
            source: 'agent-loft-live'
          }
        })
        const diskUidLess77 = makeLiveDoc({
          id: 'live_item_77',
          title: '#77 · 缺 UID 替换快照',
          updatedAt: 3000,
          liveMission: {
            readonly: true,
            itemNumber: 77,
            ownerBot: 'neon4',
            itemStatus: 'in_progress',
            activeWorkersCount: 1,
            totalWorkersCount: 1,
            syncedAt: 3000,
            source: 'agent-loft-live'
          }
        })
        const workerU2 = makeLiveDoc({
          id: 'live_item_77',
          title: '#77 · Alternate U2',
          updatedAt: 4000,
          liveMission: {
            readonly: true,
            itemNumber: 77,
            itemUid: 'U2',
            ownerBot: 'neon4',
            itemStatus: 'waiting',
            activeWorkersCount: 1,
            totalWorkersCount: 1,
            syncedAt: 4000,
            source: 'agent-loft-live'
          }
        })
        const diskItem88 = makeLiveDoc({
          id: 'live_item_88',
          title: '#88 · 另一实时任务',
          updatedAt: 5000,
          liveMission: {
            readonly: true,
            itemNumber: 88,
            itemUid: 'U88',
            ownerBot: 'neon4',
            itemStatus: 'needs_you',
            activeWorkersCount: 1,
            totalWorkersCount: 1,
            syncedAt: 5000,
            source: 'agent-loft-live'
          }
        })

        let workerLiveDocs: CogniVeinDocument[] = [diskU1]
        const promoteCalls: Array<Record<string, unknown>> = []
        const env = setupEnv(diskU1, async (name, input) => {
          if (name === 'cognivein.state.get' || name === 'cognivein.refreshLiveMissions') {
            return {
              state: { activeSandboxId: workerLiveDocs[0].id, sandboxes: workerLiveDocs },
              bots: [...FALLBACK_BOTS],
              liveMeta: {
                activeMissionsCount: workerLiveDocs.length,
                runningWorkersCount: 1,
                needsYouCount: 0,
                lastSyncedAt: Date.now(),
                syncing: false
              }
            }
          }
          if (name === 'cognivein.promoteLiveMission') {
            promoteCalls.push(input)
            const expectedUid = input['expectedItemUid']
            const target = workerLiveDocs.find((d) => d.id === input['sandboxId'])
            const currentUid = target?.liveMission?.itemUid
            if (expectedUid && expectedUid !== currentUid) {
              throw Object.assign(new Error('实时任务身份已变更（UID 不匹配）'), {
                code: 'ITEM_UID_MISMATCH'
              })
            }
            return {
              ok: true,
              sandbox: { ...target!, id: 'sb_promoted_any', liveMission: undefined },
              opened: true
            }
          }
          return {}
        })

        const mount = new R2FakeNode('div')
        const app = new CogniVeinEditorApp(mount as unknown as HTMLElement, {
          livePollIntervalMs: 0
        })
        await app.mount()
        await flushTicks()
        assert.equal(mount.findByAttr('data-action', 'promote-live-mission')?.disabled, false)

        // Same-item UID-less onReplace arrives while Worker has U2
        workerLiveDocs = [workerU2]
        env.host.replace(serialize(diskUidLess77))
        await flushTicks(20)

        assert.equal(
          (app as unknown as { pinnedLiveItemUid?: string }).pinnedLiveItemUid,
          'U1',
          'Same-item UID-less onReplace MUST retain pinnedLiveItemUid U1'
        )
        const promoteBtnAfterReplace = mount.findByAttr('data-action', 'promote-live-mission')
        assert.equal(
          promoteBtnAfterReplace?.disabled,
          true,
          'Promote button MUST stay disabled after same-item UID-less onReplace'
        )
        promoteBtnAfterReplace?.dispatch('click')
        await flushTicks()
        assert.equal(promoteCalls.length, 0, 'Clicking disabled promote must invoke 0 RPCs')

        // Defense-in-depth: even if status were bypassed, promote RPC still carries expectedItemUid: 'U1' -> rejected!
        ;(app as unknown as { liveSyncStatus: string }).liveSyncStatus = 'synced'
        await (
          app as unknown as { handlePromoteLiveMission: () => Promise<void> }
        ).handlePromoteLiveMission()
        await flushTicks()
        assert.equal(promoteCalls.length, 1)
        assert.equal(promoteCalls[0]['expectedItemUid'], 'U1')
        assert.ok(mount.findByClass('cv-toast')?.textContent.includes('UID 不匹配'))

        // Switching to a DIFFERENT live item (#88/U88) via onReplace updates pinnedLiveItemUid normally
        workerLiveDocs = [diskItem88]
        env.host.replace(serialize(diskItem88))
        await flushTicks(20)
        assert.equal((app as unknown as { pinnedLiveItemUid?: string }).pinnedLiveItemUid, 'U88')
        assert.equal(mount.findByAttr('data-action', 'promote-live-mission')?.disabled, false)

        app.dispose()
        env.host.dispose()

        // Legacy compatibility: file with NO itemUid + UID-less onReplace + UID-less Worker stays enabled
        const legacyPromoteCalls: Array<Record<string, unknown>> = []
        const envLegacy = setupEnv(diskUidLess77, async (name, input) => {
          if (name === 'cognivein.state.get' || name === 'cognivein.refreshLiveMissions') {
            return {
              state: { activeSandboxId: diskUidLess77.id, sandboxes: [diskUidLess77] },
              bots: [...FALLBACK_BOTS],
              liveMeta: {
                activeMissionsCount: 1,
                runningWorkersCount: 1,
                needsYouCount: 0,
                lastSyncedAt: Date.now(),
                syncing: false
              }
            }
          }
          if (name === 'cognivein.promoteLiveMission') {
            legacyPromoteCalls.push(input)
            return {
              ok: true,
              sandbox: { ...diskUidLess77, id: 'sb_promoted_legacy', liveMission: undefined },
              opened: true
            }
          }
          return {}
        })
        const mountLegacy = new R2FakeNode('div')
        const appLegacy = new CogniVeinEditorApp(mountLegacy as unknown as HTMLElement, {
          livePollIntervalMs: 0
        })
        await appLegacy.mount()
        await flushTicks()
        envLegacy.host.replace(serialize({ ...diskUidLess77, title: '#77 · 旧版无 UID 更新' }))
        await flushTicks(20)
        const legacyPromoteBtn = mountLegacy.findByAttr('data-action', 'promote-live-mission')
        assert.equal(legacyPromoteBtn?.disabled, false)
        legacyPromoteBtn?.dispatch('click')
        await flushTicks()
        assert.equal(legacyPromoteCalls.length, 1)
        assert.equal('expectedItemUid' in legacyPromoteCalls[0], false)

        appLegacy.dispose()
        envLegacy.host.dispose()
      }

      // (17) P1-1: volatile liveMission.syncedAt change skips SVG/drawer rebuild, preserves drawer scrollTop & switcher DOM node
      {
        const liveDocA = makeLiveDoc({
          id: 'live_item_91',
          title: '#91 · 渲染缓存测试',
          updatedAt: 5000,
          liveMission: {
            readonly: true,
            itemNumber: 91,
            itemUid: 'U91',
            ownerBot: 'neon4',
            itemStatus: 'in_progress',
            activeWorkersCount: 1,
            totalWorkersCount: 1,
            syncedAt: 5000,
            source: 'agent-loft-live'
          }
        })
        const liveDocB = makeLiveDoc({
          id: 'live_item_92',
          title: '#92 · 另一实时任务',
          updatedAt: 4000,
          liveMission: {
            readonly: true,
            itemNumber: 92,
            itemUid: 'U92',
            ownerBot: 'Sol6.2',
            itemStatus: 'waiting',
            activeWorkersCount: 0,
            totalWorkersCount: 0,
            syncedAt: 4000,
            source: 'agent-loft-live'
          }
        })
        let syncedAtTick = 5000
        let currentLiveDocA = liveDocA
        const env = setupEnv(liveDocA, async (name) => {
          if (name === 'cognivein.state.get' || name === 'cognivein.refreshLiveMissions') {
            syncedAtTick += 5000
            const nextDocA: CogniVeinDocument = {
              ...currentLiveDocA,
              liveMission: {
                ...currentLiveDocA.liveMission!,
                syncedAt: syncedAtTick
              }
            }
            return {
              state: {
                activeSandboxId: nextDocA.id,
                sandboxes: [nextDocA, liveDocB]
              },
              bots: [...FALLBACK_BOTS],
              liveMeta: {
                activeMissionsCount: 2,
                runningWorkersCount: 1,
                needsYouCount: 0,
                lastSyncedAt: syncedAtTick,
                syncing: false
              }
            }
          }
          return {}
        })
        const mount = new R2FakeNode('div')
        const app = new CogniVeinEditorApp(mount as unknown as HTMLElement, {
          livePollIntervalMs: 0
        })
        await app.mount()
        await flushTicks(20)

        const canvasCtrl = (app as unknown as { canvas: { render: (...args: unknown[]) => void } })
          .canvas
        let canvasRenderCount = 0
        const origCanvasRender = canvasCtrl.render.bind(canvasCtrl)
        canvasCtrl.render = (...args: unknown[]) => {
          canvasRenderCount += 1
          return origCanvasRender(...args)
        }

        const drawerBody = (app as unknown as { drawerBodyEl: { scrollTop: number } }).drawerBodyEl
        drawerBody.scrollTop = 240
        const switcherBefore = mount.findByAttr('data-testid', 'editor-live-switcher')
        assert.ok(
          switcherBefore,
          'Switcher select must be rendered when multiple live missions exist'
        )

        // Poll with ONLY syncedAt bumped -> ZERO canvas.render calls, scrollTop untouched, SAME switcher DOM node!
        await app.pollLiveMissionState()
        assert.equal(
          canvasRenderCount,
          0,
          'Volatile syncedAt change MUST NOT trigger canvas/SVG re-render'
        )
        assert.equal(
          drawerBody.scrollTop,
          240,
          'Drawer scrollTop must stay untouched on syncedAt bump'
        )
        assert.equal(
          mount.findByAttr('data-testid', 'editor-live-switcher'),
          switcherBefore,
          'Live switcher <select> DOM node must be reused when options are unchanged'
        )

        // Genuine content change -> canvas re-renders AND drawer scrollTop is preserved!
        currentLiveDocA = {
          ...liveDocA,
          title: '#91 · 渲染缓存测试（内容已变）',
          updatedAt: 9000
        }
        await app.pollLiveMissionState()
        assert.equal(canvasRenderCount, 1, 'Genuine content change must re-render canvas once')
        assert.equal(
          drawerBody.scrollTop,
          240,
          'Drawer scrollTop must be restored across renderDrawer() on same context'
        )

        app.dispose()
        env.host.dispose()
      }

      // (18) Sol6.2 R6 P2-1: Cmd+S locks target (externalDocGen, docGeneration, manualEditVersion) BEFORE flush()
      //      and NEVER reports 文档已保存同步 when V2 edit occurs while V1 flush() or confirmFileBaseline is pending!
      for (const completionOrder of ['v1_flush_first', 'v2_host_ack_first'] as const) {
        for (const delayKind of ['session_flush', 'confirm_baseline'] as const) {
          const baseManual: CogniVeinDocument = {
            ...localManualDoc,
            id: `sb_r6_p21_${completionOrder}_${delayKind}`,
            title: 'V0 初始标题',
            goal: '初始目标',
            updatedAt: 1000
          }
          let storedHostTitle = 'V0 初始标题'
          let failSyncDoc = true
          let pauseV2SyncDoc = false
          let pauseNextFlush = false
          let pauseNextBaseline = false
          let releaseFlush: (() => void) | null = null
          let releaseBaseline: (() => void) | null = null
          let resolveV2Sync: ((val: unknown) => void) | null = null
          let v2SandboxPayload: CogniVeinDocument | null = null

          const env = setupEnv(
            baseManual,
            async (name, input) => {
              if (name === 'cognivein.state.get') {
                return {
                  state: {
                    activeSandboxId: baseManual.id,
                    sandboxes: [{ ...baseManual, title: storedHostTitle }]
                  },
                  bots: [...FALLBACK_BOTS]
                }
              }
              if (name === 'cognivein.sandbox.confirmFileBaseline') {
                if (pauseNextBaseline) {
                  pauseNextBaseline = false
                  await new Promise<void>((r) => {
                    releaseBaseline = r
                  })
                }
                return { confirmed: true }
              }
              if (name === 'cognivein.sandbox.syncDoc') {
                const sb = JSON.parse(JSON.stringify(input['sandbox'])) as CogniVeinDocument
                if (failSyncDoc) {
                  throw Object.assign(new Error('storage_write_rejected'), {
                    code: 'storage_error'
                  })
                }
                if (pauseV2SyncDoc) {
                  pauseV2SyncDoc = false
                  v2SandboxPayload = sb
                  return await new Promise((resolve) => {
                    resolveV2Sync = resolve
                  })
                }
                storedHostTitle = sb.title
                return { sandbox: sb }
              }
              return {}
            },
            {
              onSessionFlush: async () => {
                if (pauseNextFlush) {
                  pauseNextFlush = false
                  await new Promise<void>((r) => {
                    releaseFlush = r
                  })
                }
              }
            }
          )

          const mount = new R2FakeNode('div')
          const app = new CogniVeinEditorApp(mount as unknown as HTMLElement, {
            livePollIntervalMs: 0
          })
          // Allow initial probe sync to succeed cleanly
          failSyncDoc = false
          await app.mount()
          await flushTicks(25)

          // Edit overview title to V1 while host rejects syncDoc
          mount.findByClass('cv-doc-title')?.dispatch('click')
          await flushTicks()
          failSyncDoc = true
          const editOverview = (title: string) => {
            const input = mount.findByAttr('data-role', 'overview-title-input')
            assert.ok(input)
            input.value = title
            mount.findByAttr('data-action', 'save-overview')?.dispatch('click')
          }

          editOverview('V1 标题')
          await flushTicks(25)

          // Press Cmd+S on V1 with either session.flush() or confirmFileBaseline paused!
          if (delayKind === 'session_flush') {
            pauseNextFlush = true
          } else {
            ;(app as unknown as { pendingBaselineConfirm: boolean }).pendingBaselineConfirm = true
            pauseNextBaseline = true
          }
          env.dispatchKeyDown({ metaKey: true, key: 's' })
          await flushTicks(10)

          // While V1 flush/baseline is still pending, recover host & edit overview to V2 (do NOT press Cmd+S!)
          failSyncDoc = false
          pauseV2SyncDoc = true
          editOverview('V2 标题')
          await flushTicks(10)
          assert.ok(resolveV2Sync, `${completionOrder}/${delayKind}: V2 syncDoc must be in flight`)

          const releaseV1Disk = () => {
            if (delayKind === 'session_flush') releaseFlush?.()
            else releaseBaseline?.()
          }
          const releaseV2Host = () => {
            storedHostTitle = v2SandboxPayload!.title
            resolveV2Sync!({ sandbox: v2SandboxPayload })
          }

          const toastEl = mount.findByClass('cv-toast')
          if (completionOrder === 'v1_flush_first') {
            releaseV1Disk()
            await flushTicks(15)
            assert.notEqual(
              toastEl?.textContent,
              '文档已保存同步',
              `${completionOrder}/${delayKind}: stale V1 disk flush must never report synced`
            )
            releaseV2Host()
            await flushTicks(20)
          } else {
            releaseV2Host()
            await flushTicks(15)
            releaseV1Disk()
            await flushTicks(20)
          }

          assert.notEqual(
            toastEl?.textContent,
            '文档已保存同步',
            `${completionOrder}/${delayKind}: NEVER report 文档已保存同步 when disk=V1 and store=V2!`
          )
          assert.equal(storedHostTitle, 'V2 标题')
          const diskParsed = JSON.parse(env.host.text ?? '{}') as CogniVeinDocument
          assert.equal(
            diskParsed.title,
            'V1 标题',
            `${completionOrder}/${delayKind}: disk still holds V1 before V2 flush`
          )
          assert.equal(
            (app as unknown as { sync: { isDirty(): boolean } }).sync.isDirty(),
            true,
            `${completionOrder}/${delayKind}: sync.isDirty() must still be true for unflushed V2`
          )

          // Positive control: explicit Cmd+S on V2 flushes V2 to disk AND confirms host -> shows 文档已保存同步!
          env.dispatchKeyDown({ metaKey: true, key: 's' })
          await flushTicks(25)
          assert.equal((JSON.parse(env.host.text ?? '{}') as CogniVeinDocument).title, 'V2 标题')
          assert.equal((app as unknown as { sync: { isDirty(): boolean } }).sync.isDirty(), false)
          assert.equal(toastEl?.textContent, '文档已保存同步')

          app.dispose()
          env.host.dispose()
        }
      }

      // (19) Sol6.2 R6 P2-2: Mounting fallback mirror carrying identityUnverified + unverifiedExpectedUid
      //      immediately pins U1, disables promote, blocks direct click, stays blocked on U2, recovers on U1!
      {
        const fallbackUnverifiedDoc = makeLiveDoc({
          id: 'live_item_77',
          title: '#77 · Original U1',
          updatedAt: 5000,
          liveMission: {
            readonly: true,
            itemNumber: 77,
            identityUnverified: true,
            unverifiedExpectedUid: 'U1',
            ownerBot: 'neon4',
            itemStatus: 'in_progress',
            activeWorkersCount: 0,
            totalWorkersCount: 0,
            syncedAt: 5000,
            source: 'agent-loft-live'
          }
        })
        const workerU2Doc = makeLiveDoc({
          id: 'live_item_77',
          title: '#77 · Alternate U2',
          updatedAt: 6000,
          liveMission: {
            readonly: true,
            itemNumber: 77,
            itemUid: 'U2',
            ownerBot: 'neon4',
            itemStatus: 'in_progress',
            activeWorkersCount: 0,
            totalWorkersCount: 0,
            syncedAt: 6000,
            source: 'agent-loft-live'
          }
        })
        const workerU1Doc = makeLiveDoc({
          id: 'live_item_77',
          title: '#77 · Original U1 恢复',
          updatedAt: 7000,
          liveMission: {
            readonly: true,
            itemNumber: 77,
            itemUid: 'U1',
            ownerBot: 'neon4',
            itemStatus: 'in_progress',
            activeWorkersCount: 0,
            totalWorkersCount: 0,
            syncedAt: 7000,
            source: 'agent-loft-live'
          }
        })
        let activeWorkerDocs: CogniVeinDocument[] = [workerU2Doc]
        const promoteRequests: Array<Record<string, unknown>> = []

        const env = setupEnv(fallbackUnverifiedDoc, async (name, input) => {
          if (name === 'cognivein.state.get' || name === 'cognivein.refreshLiveMissions') {
            return {
              state: { activeSandboxId: 'live_item_77', sandboxes: activeWorkerDocs },
              bots: [...FALLBACK_BOTS],
              liveMeta: {
                activeMissionsCount: activeWorkerDocs.length,
                runningWorkersCount: 0,
                needsYouCount: 0,
                lastSyncedAt: Date.now(),
                syncing: false
              }
            }
          }
          if (name === 'cognivein.promoteLiveMission') {
            promoteRequests.push(input)
            return {
              ok: true,
              sandbox: { ...workerU1Doc, id: 'sb_promoted_u1', liveMission: undefined },
              opened: true
            }
          }
          return {}
        })

        const mount = new R2FakeNode('div')
        const app = new CogniVeinEditorApp(mount as unknown as HTMLElement, {
          livePollIntervalMs: 0
        })
        await app.mount()
        await flushTicks(20)

        assert.equal((app as unknown as { pinnedLiveItemUid?: string }).pinnedLiveItemUid, 'U1')
        const promoteBtn = mount.findByAttr('data-action', 'promote-live-mission')
        assert.equal(
          promoteBtn?.disabled,
          true,
          'Promote MUST be disabled immediately when mounting identityUnverified fallback mirror'
        )
        // Direct click / handler invocation MUST emit 0 promote RPCs!
        promoteBtn?.dispatch('click')
        await (
          app as unknown as { handlePromoteLiveMission: () => Promise<void> }
        ).handlePromoteLiveMission()
        assert.equal(promoteRequests.length, 0)

        // Worker serves U2 -> still disabled, 0 RPCs
        await app.pollLiveMissionState()
        assert.equal(mount.findByAttr('data-action', 'promote-live-mission')?.disabled, true)

        // Worker recovers matching U1 -> re-enables and sends expectedItemUid: 'U1'
        activeWorkerDocs = [workerU1Doc]
        await app.pollLiveMissionState()
        const recoveredBtn = mount.findByAttr('data-action', 'promote-live-mission')
        assert.equal(recoveredBtn?.disabled, false)
        recoveredBtn?.dispatch('click')
        await flushTicks(20)
        assert.equal(promoteRequests.length, 1)
        assert.equal(promoteRequests[0]['expectedItemUid'], 'U1')

        app.dispose()
        env.host.dispose()
      }

      // (20) Round-8 P2: Editor compileContextBrief parity (<= 16,000 chars, priority-first, surrogate-safe)
      {
        const hugeDoc = makeBaseDoc()
        hugeDoc.goal = 'G'.repeat(16_000)
        for (let i = 1; i <= 35; i += 1) {
          hugeDoc.mainNodes.push({
            id: `n_ed_${i}`,
            kind: 'milestone',
            title: `编辑器节点 #${i}`,
            summary: `${'编'.repeat(399)}🚀${'详'.repeat(250)}`,
            createdAt: 1000 + i,
            updatedAt: 1000 + i
          })
        }
        hugeDoc.branches.push({
          id: 'b_ed_locked',
          parentMainNodeId: hugeDoc.mainNodes[0].id,
          title: '已锁死约束',
          question: '约束',
          assigneeBot: 'Sol6.2',
          laneColor: 'teal',
          status: 'locked',
          contextBrief: '',
          replies: [],
          decision: {
            conclusion: '结'.repeat(420),
            constraints: ['LOCKED_REQUIRED'],
            rejectedOptions: [],
            lockedBy: '我',
            lockedAt: 2000,
            sealHash: 'abcd1234'
          },
          createdAt: 1500,
          updatedAt: 2000
        })
        const lastMainId = hugeDoc.mainNodes[hugeDoc.mainNodes.length - 1].id
        const edBrief = compileContextBrief(
          hugeDoc,
          lastMainId,
          '编辑器分叉',
          '核心问题 ED_QUESTION_END'
        )
        assert.ok(edBrief.length <= 16_000, `Editor brief must be <= 16000, got ${edBrief.length}`)
        assert.ok(edBrief.includes('ED_QUESTION_END'))
        assert.ok(edBrief.includes('LOCKED_REQUIRED'))
        assert.ok(edBrief.includes('编辑器节点 #35'))
        assert.equal((edBrief as string & { isWellFormed(): boolean }).isWellFormed(), true)
      }

      // (21) Round-8 P2: External onReplace v0 with different title/goal does NOT falsely report synced;
      //      Cmd+S triggers syncDoc and post-syncDoc updatedAt disk flush transitions toast to 文档已保存同步!
      {
        const docA = makeBaseDoc()
        docA.id = 'sb_r8_sync'
        docA.title = 'Old Stored Title'
        docA.goal = 'Old Stored Goal'
        docA.updatedAt = 5000
        let hostStored: CogniVeinDocument = JSON.parse(JSON.stringify(docA)) as CogniVeinDocument
        let syncDocCalls = 0

        const env = setupEnv(docA, async (name, input) => {
          if (name === 'cognivein.state.get') {
            return {
              state: {
                activeSandboxId: hostStored.id,
                sandboxes: [JSON.parse(JSON.stringify(hostStored))]
              },
              bots: [...FALLBACK_BOTS]
            }
          }
          if (name === 'cognivein.sandbox.syncDoc') {
            syncDocCalls += 1
            const incoming = input['sandbox'] as CogniVeinDocument
            hostStored = {
              ...(JSON.parse(JSON.stringify(incoming)) as CogniVeinDocument),
              updatedAt: incoming.updatedAt + 500
            }
            return { sandbox: JSON.parse(JSON.stringify(hostStored)) }
          }
          return {}
        })

        const mount = new R2FakeNode('div')
        const app = new CogniVeinEditorApp(mount as unknown as HTMLElement, {
          livePollIntervalMs: 0
        })
        await app.mount()
        await flushTicks(20)
        await (app as unknown as { sync: { flush(): Promise<void> } }).sync.flush()
        await flushTicks(10)
        const syncBeforeReplace = syncDocCalls

        // Deliver external replacement with SAME id but DIFFERENT title & goal!
        const replacedDoc = JSON.parse(JSON.stringify(docA)) as CogniVeinDocument
        replacedDoc.title = 'Externally Replaced Title'
        replacedDoc.goal = 'Externally Replaced Goal'
        replacedDoc.updatedAt = 6000
        env.host.replace(JSON.stringify(replacedDoc, null, 2))
        await flushTicks(25)

        // Single Cmd+S MUST trigger syncDoc (NOT falsely claim 文档已保存同步 with 0 syncDoc calls!)
        // AND after post-syncDoc updatedAt disk flush completes, toast MUST transition to 文档已保存同步!
        env.dispatchKeyDown({ metaKey: true, key: 's' })
        await flushTicks(20)
        assert.equal(
          syncDocCalls,
          syncBeforeReplace + 1,
          'Cmd+S after onReplace with differing content MUST call syncDoc'
        )
        assert.equal(hostStored.title, 'Externally Replaced Title')
        // Wait past 220ms write-back debounce so post-syncDoc updatedAt disk flush fires onFlush
        await new Promise((r) => setTimeout(r, 320))
        await flushTicks(15)
        const toastEl = mount.findByClass('cv-toast')
        assert.equal(
          toastEl?.textContent,
          '文档已保存同步',
          'Single Cmd+S MUST transition to 文档已保存同步 after post-syncDoc disk write-back flush'
        )
        assert.equal((app as unknown as { sync: { isDirty(): boolean } }).sync.isDirty(), false)

        app.dispose()
        env.host.dispose()
      }

      // (22) Round-8 P2: Switcher snaps back to live_item_77 when editor.open fails for local B or live 88
      {
        const live77 = makeLiveDoc({
          id: 'live_item_77',
          title: '#77 · Active Current',
          updatedAt: 5000,
          liveMission: {
            readonly: true,
            itemNumber: 77,
            itemUid: 'U77',
            ownerBot: 'neon4',
            itemStatus: 'in_progress',
            activeWorkersCount: 0,
            totalWorkersCount: 0,
            syncedAt: 5000,
            source: 'agent-loft-live'
          }
        })
        const live88 = makeLiveDoc({
          id: 'live_item_88',
          title: '#88 · Other Live',
          updatedAt: 5000,
          liveMission: {
            readonly: true,
            itemNumber: 88,
            itemUid: 'U88',
            ownerBot: 'neon4',
            itemStatus: 'in_progress',
            activeWorkersCount: 0,
            totalWorkersCount: 0,
            syncedAt: 5000,
            source: 'agent-loft-live'
          }
        })
        const localB = makeBaseDoc()
        localB.id = 'sb_local_b'
        localB.title = 'Local B'

        const env = setupEnv(live77, async (name) => {
          if (name === 'cognivein.state.get') {
            return {
              state: { activeSandboxId: 'live_item_77', sandboxes: [live77, live88, localB] },
              bots: [...FALLBACK_BOTS],
              liveMeta: {
                activeMissionsCount: 2,
                runningWorkersCount: 0,
                needsYouCount: 0,
                lastSyncedAt: Date.now(),
                syncing: false
              }
            }
          }
          if (name === 'cognivein.sandbox.openInEditor') {
            return { opened: false, error: '宿主拒绝打开目标文档' }
          }
          return {}
        })

        const mount = new R2FakeNode('div')
        const app = new CogniVeinEditorApp(mount as unknown as HTMLElement, {
          livePollIntervalMs: 0
        })
        await app.mount()
        await flushTicks(20)

        const switcher = mount.findByAttr('data-testid', 'editor-live-switcher') as R2FakeNode
        assert.ok(switcher)
        for (const failedTarget of ['sb_local_b', 'live_item_88']) {
          switcher.value = failedTarget
          switcher.dispatch('change')
          await flushTicks(20)
          assert.equal(
            switcher.value,
            'live_item_77',
            `Switcher MUST snap back to live_item_77 after failed switch to ${failedTarget}`
          )
          // Verify DOM node reuse still preserves live_item_77 on subsequent poll
          await app.pollLiveMissionState()
          assert.equal(mount.findByAttr('data-testid', 'editor-live-switcher'), switcher)
          assert.equal(switcher.value, 'live_item_77')
        }

        app.dispose()
        env.host.dispose()
      }

      // (23) Round-9 P2: Editor brief reserves fork-point before 2,400-char goal, online default fork
      //      omits customBrief to use canonical Worker brief, and online business error NEVER falls back to demo_chat_*
      {
        // (a) Direct editor compileContextBrief: 2,400-char goal + 3x600-char nodes + LATEST_MARKER + 13,999u constraint
        const docFork = makeBaseDoc()
        docFork.goal = 'G'.repeat(2_400)
        docFork.branches = []
        docFork.mainNodes = [
          {
            id: 'n_root',
            kind: 'goal',
            title: '初始目标',
            summary: 'root',
            refs: [],
            createdAt: 1000,
            updatedAt: 1000
          },
          {
            id: 'n_1',
            kind: 'milestone',
            title: '节点 1',
            summary: '中'.repeat(600),
            refs: [],
            createdAt: 1100,
            updatedAt: 1100
          },
          {
            id: 'n_2',
            kind: 'milestone',
            title: '节点 2',
            summary: '文'.repeat(600),
            refs: [],
            createdAt: 1200,
            updatedAt: 1200
          },
          {
            id: 'n_3',
            kind: 'milestone',
            title: '节点 3',
            summary: `${'末'.repeat(580)}LATEST_MARKER`,
            refs: [],
            createdAt: 1300,
            updatedAt: 1300
          }
        ]
        docFork.branches.push({
          id: 'b_locked',
          parentMainNodeId: 'n_root',
          title: '强约束',
          question: '约束？',
          assigneeBot: 'Fiction',
          laneColor: 'teal',
          status: 'locked',
          contextBrief: 'b',
          replies: [],
          decision: {
            conclusion: 'c'.repeat(410),
            constraints: [`${'u'.repeat(13_999)}LOCKED_REQUIRED`],
            rejectedOptions: [],
            lockedBy: 'human',
            lockedAt: 1400,
            sealHash: 'abcd1234'
          },
          createdAt: 1350,
          updatedAt: 1400
        })
        const edBrief = compileContextBrief(docFork, 'n_3', 'fork', 'QUESTION_END')
        assert.ok(edBrief.length <= 16_000, `Expected <= 16000, got ${edBrief.length}`)
        assert.ok(
          edBrief.includes('LATEST_MARKER'),
          'Editor brief MUST preserve fork-point LATEST_MARKER'
        )
        assert.ok(edBrief.includes('LOCKED_REQUIRED'), 'Editor brief MUST preserve LOCKED_REQUIRED')
        assert.ok(edBrief.includes('QUESTION_END'), 'Editor brief MUST preserve QUESTION_END')
        assert.ok(
          edBrief.includes('一键合回主线'),
          'Editor brief MUST preserve collaboration rules'
        )

        // (b) Connected default fork omits customBrief & online business errors (too_large / UNSETTLED_RECEIPTS_LIMIT) stop cleanly without demo_chat_*
        const docOnline = makeBaseDoc()
        docOnline.title = 'T'.repeat(200)
        docOnline.goal = 'goal'
        docOnline.branches = []
        let forkMode: 'ok' | 'too_large' | 'receipts_limit' = 'ok'
        const forkPayloads: Array<Record<string, unknown>> = []
        const envF = setupEnv(docOnline, async (name, input) => {
          if (name === 'cognivein.state.get') {
            return {
              state: { activeSandboxId: docOnline.id, sandboxes: [docOnline] },
              bots: [{ name: 'Fiction', agent: 'codex', purpose: 'test', chatsCount: 0 }]
            }
          }
          if (name === 'cognivein.sandbox.syncDoc') {
            return { sandbox: docOnline }
          }
          if (name === 'cognivein.branch.fork') {
            forkPayloads.push(input)
            if (forkMode === 'too_large') {
              throw Object.assign(new Error('分叉问题超过上限'), { code: 'too_large' })
            }
            if (forkMode === 'receipts_limit') {
              throw Object.assign(new Error('未决回执达到上限'), {
                code: 'UNSETTLED_RECEIPTS_LIMIT'
              })
            }
            const nextDoc = JSON.parse(JSON.stringify(docOnline)) as CogniVeinDocument
            const newBr: BranchNode = {
              id: 'b_worker_ok',
              parentMainNodeId: String(input['parentMainNodeId']),
              title: String(input['title']),
              question: String(input['question']),
              assigneeBot: String(input['assigneeBot']),
              laneColor: 'teal',
              status: 'discussing',
              contextBrief: 'WORKER_CANONICAL_BRIEF',
              replies: [],
              createdAt: 5000,
              updatedAt: 5000
            }
            nextDoc.branches.push(newBr)
            return { sandbox: nextDoc, branch: newBr, dispatched: true }
          }
          return {}
        })

        const mountF = new R2FakeNode('div')
        const appF = new CogniVeinEditorApp(mountF as unknown as HTMLElement, {
          livePollIntervalMs: 0
        })
        await appF.mount()
        await flushTicks(20)
        // Open fork composer
        ;(appF as unknown as { drawerMode: string; renderDrawer(): void }).drawerMode = 'fork'
        ;(appF as unknown as { renderDrawer(): void }).renderDrawer()
        const collectNodes = (root: R2FakeNode, pred: (n: R2FakeNode) => boolean): R2FakeNode[] => {
          const out: R2FakeNode[] = []
          const walk = (node: R2FakeNode) => {
            if (pred(node)) out.push(node)
            for (const c of node.children) walk(c)
          }
          walk(root)
          return out
        }
        const inputs = collectNodes(
          mountF,
          (n) => n.tagName === 'INPUT' && n.className === 'cv-input'
        )
        const areas = collectNodes(
          mountF,
          (n) => n.tagName === 'TEXTAREA' && n.className === 'cv-textarea'
        )
        const submit = collectNodes(
          mountF,
          (n) => n.tagName === 'BUTTON' && n.textContent.includes('创建横向分支')
        )[0]
        assert.ok(inputs[0] && areas[0] && submit)

        // First: online business errors MUST NOT create demo_chat_* branches!
        for (const errMode of ['too_large', 'receipts_limit'] as const) {
          forkMode = errMode
          inputs[0].value = 'fork'
          inputs[0].dispatch('input')
          areas[0].value = `${'e'.repeat(15_900)}QUESTION_END`
          areas[0].dispatch('input')
          submit.dispatch('click')
          await flushTicks(20)
          const curDoc = (appF as unknown as { doc: CogniVeinDocument }).doc
          assert.equal(
            curDoc.branches.length,
            0,
            `${errMode}: online business error MUST NOT synthesize offline branch`
          )
          assert.equal(
            JSON.stringify(curDoc).includes('demo_chat_'),
            false,
            `${errMode}: MUST NEVER create demo_chat_*`
          )
        }

        // Second: healthy online default fork MUST omit customBrief so Worker compiles canonical brief!
        forkMode = 'ok'
        forkPayloads.length = 0
        areas[0].value = `${'e'.repeat(15_650)}QUESTION_END`
        areas[0].dispatch('input')
        submit.dispatch('click')
        await flushTicks(20)
        assert.equal(forkPayloads.length, 1)
        assert.equal(
          'customBrief' in forkPayloads[0],
          false,
          'Connected default fork MUST omit customBrief so Worker compiles canonical brief'
        )
        appF.dispose()
        envF.host.dispose()
      }

      // (24) Round-9 P2: Format-only compact JSON onReplace with delayed state.get -> single Cmd+S
      //      shows unconfirmed first, then automatically settles toast to 文档已保存同步 once state.get confirms (0 syncDoc calls!)
      {
        const docFmt = makeBaseDoc()
        docFmt.id = 'sb_r9_fmt_only'
        docFmt.updatedAt = 5000
        let fmtSyncDocCalls = 0
        const waitGate: { release: (() => void) | null } = { release: null }
        let delayStateGet = false

        const envFmt = setupEnv(docFmt, async (name) => {
          if (name === 'cognivein.state.get') {
            if (delayStateGet) {
              await new Promise<void>((resolveWait) => {
                waitGate.release = resolveWait
              })
            }
            return {
              state: { activeSandboxId: docFmt.id, sandboxes: [docFmt] },
              bots: [...FALLBACK_BOTS]
            }
          }
          if (name === 'cognivein.sandbox.syncDoc') {
            fmtSyncDocCalls += 1
            return { sandbox: docFmt }
          }
          return {}
        })

        const mountFmt = new R2FakeNode('div')
        const appFmt = new CogniVeinEditorApp(mountFmt as unknown as HTMLElement, {
          livePollIntervalMs: 0
        })
        await appFmt.mount()
        await flushTicks(20)
        await (appFmt as unknown as { sync: { flush(): Promise<void> } }).sync.flush()
        await flushTicks(10)
        const syncBefore = fmtSyncDocCalls

        // Deliver format-only compact JSON onReplace while delaying state.get!
        delayStateGet = true
        envFmt.host.replace(JSON.stringify(docFmt))
        await flushTicks(15)

        // Press Cmd+S ONCE before state.get resolves
        envFmt.dispatchKeyDown({ metaKey: true, key: 's' })
        await flushTicks(15)
        assert.equal(
          mountFmt.findByClass('cv-toast')?.textContent,
          '已保存到磁盘，尚未确认同步到宿主',
          'Before delayed state.get resolves, Cmd+S must show disk-saved/unconfirmed toast'
        )
        assert.equal(fmtSyncDocCalls, syncBefore, 'Format-only replace must NOT call syncDoc')

        // Now resolve delayed state.get -> toast MUST immediately settle to 文档已保存同步 with 0 syncDoc calls!
        assert.ok(waitGate.release, 'Delayed state.get must be awaiting release')
        waitGate.release()
        await flushTicks(20)
        assert.equal(
          mountFmt.findByClass('cv-toast')?.textContent,
          '文档已保存同步',
          'Once delayed trusted read confirms canonical match, toast MUST settle to 文档已保存同步'
        )
        assert.equal(
          fmtSyncDocCalls,
          syncBefore,
          'Still 0 syncDoc calls after delayed state.get confirms'
        )
        appFmt.dispose()
        envFmt.host.dispose()
      }

      // (25) Round-10 P2-3: Guard delayed state.get Cmd+S settlement against concurrent cognivein.updated push
      //      (A) Concurrent mutation on SAME sandbox A -> MUST re-read & NOT display 文档已保存同步!
      //      (B) Concurrent mutation on OTHER sandbox B only -> fresh read confirms A & settles 文档已保存同步!
      {
        const docA = makeBaseDoc()
        docA.id = 'sb_r10_concurrent_a'
        docA.updatedAt = 5000
        let hostDocA = JSON.parse(JSON.stringify(docA)) as CogniVeinDocument
        let stateGetCalls = 0
        const waitGate: { release: (() => void) | null } = { release: null }
        const releaseGate = () => {
          const fn = waitGate.release
          assert.ok(fn, 'Delayed state.get must be awaiting release')
          waitGate.release = null
          fn()
        }
        let delayNextStateGet = false

        const envC = setupEnv(docA, async (name) => {
          if (name === 'cognivein.state.get') {
            stateGetCalls += 1
            // Snapshot hostDocA BEFORE awaiting delayed gate-meta, reproducing real worker race
            const snapA = JSON.parse(JSON.stringify(hostDocA)) as CogniVeinDocument
            if (delayNextStateGet) {
              delayNextStateGet = false
              await new Promise<void>((resolveWait) => {
                waitGate.release = resolveWait
              })
            }
            return {
              state: { activeSandboxId: docA.id, sandboxes: [snapA] },
              bots: [...FALLBACK_BOTS]
            }
          }
          if (name === 'cognivein.bots.list') {
            return { bots: [...FALLBACK_BOTS] }
          }
          return {}
        })

        const mountC = new R2FakeNode('div')
        const appC = new CogniVeinEditorApp(mountC as unknown as HTMLElement, {
          livePollIntervalMs: 0
        })
        await appC.mount()
        await flushTicks(20)
        await (appC as unknown as { sync: { flush(): Promise<void> } }).sync.flush()
        await flushTicks(10)

        // Subcase A: Sidebar mutates sandbox A (adds node #2) while delayed state.get is in flight
        delayNextStateGet = true
        envC.host.replace(JSON.stringify(docA))
        await flushTicks(15)
        envC.dispatchKeyDown({ metaKey: true, key: 's' })
        await flushTicks(15)
        assert.equal(
          mountC.findByClass('cv-toast')?.textContent,
          '已保存到磁盘，尚未确认同步到宿主'
        )
        const stateGetsBeforeRelease = stateGetCalls
        hostDocA = JSON.parse(JSON.stringify(docA)) as CogniVeinDocument
        hostDocA.mainNodes.push({
          id: 'main_concurrent_2',
          kind: 'milestone',
          title: 'Sidebar Added Node',
          summary: 'Mutated on host during state.get',
          createdAt: 6000,
          updatedAt: 6000
        })
        hostDocA.updatedAt = 6000
        envC.emitPluginEvent('cognivein.updated', { reason: 'main.addNode' })
        await flushTicks(10)
        releaseGate()
        await flushTicks(30)

        assert.ok(
          stateGetCalls > stateGetsBeforeRelease,
          'Concurrent push during state.get MUST trigger a fresh state.get re-read'
        )
        assert.notEqual(
          mountC.findByClass('cv-toast')?.textContent,
          '文档已保存同步',
          'MUST NOT falsely settle to 文档已保存同步 when host sandbox A diverged concurrently'
        )

        appC.dispose()
        envC.host.dispose()

        // Subcase B: Fresh app — concurrent push where ONLY another sandbox B changed (host A still matches disk)
        let stateGetCallsB = 0
        let syncDocCallsB = 0
        let delayNextStateGetB = false
        const waitGateB: { release: (() => void) | null } = { release: null }
        const envCB = setupEnv(docA, async (name) => {
          if (name === 'cognivein.state.get') {
            stateGetCallsB += 1
            if (delayNextStateGetB) {
              delayNextStateGetB = false
              await new Promise<void>((resolveWait) => {
                waitGateB.release = resolveWait
              })
            }
            return {
              state: { activeSandboxId: docA.id, sandboxes: [docA] },
              bots: [...FALLBACK_BOTS]
            }
          }
          if (name === 'cognivein.sandbox.syncDoc') {
            syncDocCallsB += 1
            return { sandbox: docA }
          }
          if (name === 'cognivein.bots.list') {
            return { bots: [...FALLBACK_BOTS] }
          }
          return {}
        })
        const mountCB = new R2FakeNode('div')
        const appCB = new CogniVeinEditorApp(mountCB as unknown as HTMLElement, {
          livePollIntervalMs: 0
        })
        await appCB.mount()
        await flushTicks(20)
        await (appCB as unknown as { sync: { flush(): Promise<void> } }).sync.flush()
        await flushTicks(10)
        const syncBeforeB = syncDocCallsB

        delayNextStateGetB = true
        envCB.host.replace(JSON.stringify(docA))
        await flushTicks(15)
        envCB.dispatchKeyDown({ metaKey: true, key: 's' })
        await flushTicks(15)
        assert.equal(
          mountCB.findByClass('cv-toast')?.textContent,
          '已保存到磁盘，尚未确认同步到宿主'
        )
        const stateGetsBeforeReleaseB = stateGetCallsB
        envCB.emitPluginEvent('cognivein.updated', { reason: 'other_sandbox_b_edited' })
        await flushTicks(10)
        const releaseB = waitGateB.release
        assert.ok(releaseB, 'Subcase B delayed state.get must be awaiting release')
        waitGateB.release = null
        releaseB()
        await flushTicks(30)

        assert.ok(stateGetCallsB > stateGetsBeforeReleaseB)
        assert.equal(
          mountCB.findByClass('cv-toast')?.textContent,
          '文档已保存同步',
          'When only another sandbox B mutated concurrently, fresh read MUST still settle A cleanly'
        )
        assert.equal(syncDocCallsB, syncBeforeB, 'Subcase B must settle with 0 extra syncDoc calls')

        appCB.dispose()
        envCB.host.dispose()
      }

      // (26) Round-10 P2-4a: Editor compileContextBrief off-by-1 newline fixed (<= 16,000 for ALL 3 inputs)
      //      AND offline draft -> reconnect syncDoc -> dispatch sends <= 16,000!
      {
        const makeFreshBriefDoc = (title: string, goal: string): CogniVeinDocument => {
          const d = makeBaseDoc()
          d.title = title
          d.goal = goal
          d.mainNodes = [
            {
              id: 'm_goal',
              kind: 'goal',
              title,
              summary: goal,
              createdAt: 1000,
              updatedAt: 1000
            }
          ]
          d.branches = []
          return d
        }

        const doc1 = makeFreshBriefDoc('T'.repeat(200), 'goal')
        const b1 = compileContextBrief(
          doc1,
          doc1.mainNodes[0].id,
          'fork',
          `${'e'.repeat(15_650)}QUESTION_END`
        )
        assert.ok(b1.length <= 16_000, `200 T + 15,650 e MUST be <= 16000, got ${b1.length}`)
        assert.ok(b1.includes('QUESTION_END'))

        const doc2 = makeFreshBriefDoc('T'.repeat(200), 'goal')
        doc2.branches.push({
          id: 'br_locked_r10',
          parentMainNodeId: doc2.mainNodes[0].id,
          title: '约束',
          question: 'q',
          assigneeBot: 'Fiction',
          laneColor: 'teal',
          status: 'locked',
          contextBrief: 'b',
          replies: [],
          decision: {
            conclusion: 'c'.repeat(410),
            constraints: [`${'u'.repeat(15_539)}LOCKED_REQUIRED`],
            rejectedOptions: [],
            lockedBy: 'Fiction',
            lockedAt: 1000,
            sealHash: 'abcd1234'
          },
          createdAt: 1000,
          updatedAt: 1000
        })
        const b2 = compileContextBrief(doc2, doc2.mainNodes[0].id, 'fork', 'QUESTION_END')
        assert.ok(b2.length <= 16_000, `200 T + 15,539 u MUST be <= 16000, got ${b2.length}`)
        assert.ok(b2.includes('LOCKED_REQUIRED'))
        assert.ok(b2.includes('QUESTION_END'))

        const doc3 = makeFreshBriefDoc('test', 'goal')
        const b3 = compileContextBrief(
          doc3,
          doc3.mainNodes[0].id,
          'fork',
          `${'e'.repeat(15_671)}QUESTION_END`
        )
        assert.ok(b3.length <= 16_000, `test + 15,671 e MUST be <= 16000, got ${b3.length}`)
        assert.ok(b3.includes('QUESTION_END'))

        // Offline draft -> reconnect syncDoc -> dispatch sends <= 16,000
        const docOff = makeFreshBriefDoc('test', 'goal')
        docOff.id = 'sb_r10_offline_brief'
        const compiledOff = compileContextBrief(
          docOff,
          docOff.mainNodes[0].id,
          'fork',
          `${'e'.repeat(15_671)}QUESTION_END`
        )
        assert.ok(compiledOff.length <= 16_000)
        docOff.branches.push({
          id: 'br_off_1',
          parentMainNodeId: docOff.mainNodes[0].id,
          title: 'fork',
          question: `${'e'.repeat(15_671)}QUESTION_END`,
          assigneeBot: 'Fiction',
          laneColor: 'teal',
          status: 'draft',
          contextBrief: compiledOff,
          replies: [],
          createdAt: 1000,
          updatedAt: 1000
        })
        let dispatchedBrief = ''
        const envOff = setupEnv(docOff, async (name, input) => {
          if (name === 'cognivein.state.get') {
            return {
              state: { activeSandboxId: docOff.id, sandboxes: [docOff] },
              bots: [...FALLBACK_BOTS]
            }
          }
          if (name === 'cognivein.sandbox.syncDoc') {
            return { sandbox: input['doc'] ?? docOff }
          }
          if (name === 'cognivein.branch.dispatch') {
            dispatchedBrief = String(input['customBrief'] ?? docOff.branches[0].contextBrief)
            return {
              sandbox: docOff,
              branch: { ...docOff.branches[0], status: 'discussing' }
            }
          }
          return {}
        })
        const mountOff = new R2FakeNode('div')
        const appOff = new CogniVeinEditorApp(mountOff as unknown as HTMLElement, {
          livePollIntervalMs: 0
        })
        await appOff.mount()
        await flushTicks(20)
        await (
          appOff as unknown as {
            handleDispatchBranch(branch: CogniVeinDocument['branches'][number]): Promise<void>
          }
        ).handleDispatchBranch(docOff.branches[0])
        await flushTicks(15)
        assert.ok(dispatchedBrief.length > 0 && dispatchedBrief.length <= 16_000)
        appOff.dispose()
        envOff.host.dispose()
      }

      // (27) Round-10 P2-4b: "从当前主线重新编译" uses Worker previewBrief when connected AND catches
      //      too_large cleanly without throwing or overwriting saved brief!
      {
        const docRec = makeBaseDoc()
        docRec.id = 'sb_r10_recompile'
        docRec.title = 'test'
        docRec.goal = 'goal'
        const originalBrief = 'ORIGINAL_SAVED_BRIEF_256'
        docRec.branches.push({
          id: 'br_rec_1',
          parentMainNodeId: docRec.mainNodes[0].id,
          title: 'fork',
          question: `${'e'.repeat(15_695)}QUESTION_END`,
          assigneeBot: 'Fiction',
          laneColor: 'teal',
          status: 'draft',
          contextBrief: originalBrief,
          replies: [],
          createdAt: 1000,
          updatedAt: 1000
        })

        let previewMode: 'ok' | 'too_large' = 'ok'
        let previewCalls = 0
        const workerCompiledBrief = `WORKER_COMPILED_15951_${'x'.repeat(100)}`
        const envRec = setupEnv(docRec, async (name) => {
          if (name === 'cognivein.state.get') {
            return {
              state: { activeSandboxId: docRec.id, sandboxes: [docRec] },
              bots: [...FALLBACK_BOTS]
            }
          }
          if (name === 'cognivein.branch.previewBrief') {
            previewCalls += 1
            if (previewMode === 'too_large') {
              throw Object.assign(new Error('分叉问题、锁定约束与协作约定超过前情提要上限'), {
                code: 'too_large'
              })
            }
            return { brief: workerCompiledBrief }
          }
          if (name === 'cognivein.sandbox.syncDoc') {
            return { sandbox: docRec }
          }
          return {}
        })

        const mountRec = new R2FakeNode('div')
        const appRec = new CogniVeinEditorApp(mountRec as unknown as HTMLElement, {
          livePollIntervalMs: 0
        })
        await appRec.mount()
        await flushTicks(20)
        // Open branch brief tab so "从当前主线重新编译" button renders
        ;(
          appRec as unknown as { selection: unknown; drawerMode: string; branchTab: string }
        ).selection = {
          kind: 'branch',
          id: 'br_rec_1'
        }
        ;(appRec as unknown as { drawerMode: string }).drawerMode = 'inspector'
        ;(appRec as unknown as { branchTab: string }).branchTab = 'brief'
        ;(appRec as unknown as { renderDrawer(): void }).renderDrawer()

        const collectRecNodes = (
          root: R2FakeNode,
          pred: (n: R2FakeNode) => boolean
        ): R2FakeNode[] => {
          const out: R2FakeNode[] = []
          const walk = (node: R2FakeNode) => {
            if (pred(node)) out.push(node)
            for (const c of node.children) walk(c)
          }
          walk(root)
          return out
        }
        const findRecompileBtn = () =>
          collectRecNodes(
            mountRec,
            (n) => n.tagName === 'BUTTON' && n.textContent.includes('从当前主线重新编译')
          )[0]

        // Subcase A: Online-valid 15,695 e draft succeeds via Worker previewBrief!
        const btnA = findRecompileBtn()
        assert.ok(btnA, 'Recompile button must render on brief tab')
        btnA.dispatch('click')
        await flushTicks(20)
        assert.equal(
          previewCalls,
          1,
          'Online recompile MUST call Worker cognivein.branch.previewBrief'
        )
        assert.equal(
          appRec.getDoc().branches.find((b) => b.id === 'br_rec_1')?.contextBrief,
          workerCompiledBrief
        )
        assert.equal(
          mountRec.findByClass('cv-toast')?.textContent,
          '已根据最新主线与已锁死结论重新编译前情提要'
        )

        // Subcase B: Worker rejects with too_large -> caught cleanly, original brief preserved, visible error toast!
        previewMode = 'too_large'
        const btnB = findRecompileBtn()
        assert.ok(btnB)
        btnB.dispatch('click')
        await flushTicks(20)
        assert.equal(previewCalls, 2)
        assert.equal(
          appRec.getDoc().branches.find((b) => b.id === 'br_rec_1')?.contextBrief,
          workerCompiledBrief,
          'Failed recompile MUST preserve existing saved brief unchanged'
        )
        assert.ok(
          mountRec.findByClass('cv-toast')?.textContent.includes('前情提要重新编译失败'),
          `Expected visible error toast, got ${mountRec.findByClass('cv-toast')?.textContent}`
        )

        // Subcase C: Offline mode with over-budget locked constraint (15,899 u) -> caught cleanly, original brief preserved!
        ;(appRec as unknown as { setConnectionMode(m: string): void }).setConnectionMode(
          'offline-demo'
        )
        appRec.getDoc().branches.push({
          id: 'br_locked_huge',
          parentMainNodeId: docRec.mainNodes[0].id,
          title: '超大约束',
          question: 'q',
          assigneeBot: 'Fiction',
          laneColor: 'indigo',
          status: 'locked',
          contextBrief: 'b',
          replies: [],
          decision: {
            conclusion: 'c'.repeat(410),
            constraints: [`${'u'.repeat(15_899)}LOCKED_REQUIRED`],
            rejectedOptions: [],
            lockedBy: 'Fiction',
            lockedAt: 1000,
            sealHash: 'deadbeef'
          },
          createdAt: 1000,
          updatedAt: 1000
        })
        ;(appRec as unknown as { renderDrawer(): void }).renderDrawer()
        const btnC = findRecompileBtn()
        assert.ok(btnC)
        btnC.dispatch('click')
        await flushTicks(20)
        assert.equal(
          appRec.getDoc().branches.find((b) => b.id === 'br_rec_1')?.contextBrief,
          workerCompiledBrief,
          'Offline too_large recompile MUST preserve existing brief unchanged'
        )
        assert.ok(
          mountRec.findByClass('cv-toast')?.textContent.includes('前情提要重新编译失败'),
          'Offline too_large recompile MUST show visible error toast'
        )

        appRec.dispose()
        envRec.host.dispose()
      }

      // (28) Round-11 P2-1: normalizeDocument preserves identityConflict:true AND editor conflict lock blocks U1/U2 auto-binding across all 4 entry paths (update push, active poll, pre-mount recovery, onReplace)
      {
        const makeConflictLiveDoc = (): CogniVeinDocument => ({
          ...makeBaseDoc(),
          id: 'live_item_77',
          title: '#77 · Conflict Mirror',
          liveMission: {
            readonly: true,
            itemNumber: 77,
            identityUnverified: true,
            identityConflict: true,
            ownerBot: 'neon4',
            itemStatus: 'in_progress',
            activeWorkersCount: 0,
            totalWorkersCount: 0,
            syncedAt: 5000,
            source: 'agent-loft-live'
          }
        })
        const makeRecoveredLiveDoc = (uid: 'U1' | 'U2'): CogniVeinDocument => ({
          ...makeBaseDoc(),
          id: 'live_item_77',
          title: `#77 · Recovered ${uid}`,
          liveMission: {
            readonly: true,
            itemNumber: 77,
            itemUid: uid,
            ownerBot: 'neon4',
            itemStatus: 'in_progress',
            activeWorkersCount: 0,
            totalWorkersCount: 0,
            syncedAt: 6000,
            source: 'agent-loft-live'
          }
        })

        // 1. normalizeDocument retains identityConflict: true
        const normConflict = normalizeDocument(makeConflictLiveDoc())
        assert.equal(normConflict.liveMission?.identityConflict, true)
        assert.equal(normConflict.liveMission?.identityUnverified, true)

        // 2. Test all 4 entry paths for BOTH U1 and U2 recovery
        for (const recoveredUid of ['U1', 'U2'] as const) {
          for (const entryPath of ['push', 'poll', 'premount', 'onReplace'] as const) {
            let promoteCalls = 0
            let currentHostLive: CogniVeinDocument =
              entryPath === 'premount'
                ? makeRecoveredLiveDoc(recoveredUid)
                : {
                    ...makeConflictLiveDoc(),
                    liveMission: {
                      ...makeConflictLiveDoc().liveMission!,
                      identityConflict: undefined
                    }
                  }
            const initialDoc =
              entryPath === 'onReplace' ? makeRecoveredLiveDoc('U1') : makeConflictLiveDoc()

            const envCf = setupEnv(initialDoc, async (name) => {
              if (name === 'cognivein.state.get' || name === 'cognivein.refreshLiveMissions') {
                return {
                  state: { activeSandboxId: currentHostLive.id, sandboxes: [currentHostLive] },
                  liveMeta: {
                    activeMissionsCount: 1,
                    runningWorkersCount: 0,
                    needsYouCount: 0,
                    lastSyncedAt: 6000,
                    syncing: false
                  }
                }
              }
              if (name === 'cognivein.promoteLiveMission') {
                promoteCalls += 1
                return { ok: true }
              }
              return {}
            })

            const mountCf = new R2FakeNode('div')
            const appCf = new CogniVeinEditorApp(mountCf as unknown as HTMLElement, {
              livePollIntervalMs: 0
            })
            await appCf.mount()
            await flushTicks(20)

            if (entryPath === 'onReplace') {
              currentHostLive = makeRecoveredLiveDoc(recoveredUid)
              envCf.host.replace(JSON.stringify(makeConflictLiveDoc()))
              await flushTicks(20)
              envCf.emitPluginEvent('cognivein.updated', { reason: 'live.refresh' })
              await flushTicks(20)
            } else if (entryPath === 'push') {
              currentHostLive = makeRecoveredLiveDoc(recoveredUid)
              envCf.emitPluginEvent('cognivein.updated', { reason: 'live.refresh' })
              await flushTicks(20)
            } else if (entryPath === 'poll') {
              currentHostLive = makeRecoveredLiveDoc(recoveredUid)
              await appCf.pollLiveMissionState()
              await flushTicks(20)
            }

            assert.equal(
              (appCf as unknown as { pinnedLiveItemUid?: string }).pinnedLiveItemUid,
              undefined,
              `${entryPath}/${recoveredUid}: conflict mirror MUST NEVER auto-bind ${recoveredUid}`
            )
            assert.equal(
              (appCf as unknown as { liveMissionIdentityConflict: boolean })
                .liveMissionIdentityConflict,
              true,
              `${entryPath}/${recoveredUid}: conflict lock MUST remain true`
            )
            const promoteBtn = mountCf.findByAttr('data-action', 'promote-live-mission')
            assert.ok(promoteBtn, `${entryPath}/${recoveredUid}: promote button must exist`)
            assert.equal(
              promoteBtn.disabled,
              true,
              `${entryPath}/${recoveredUid}: promote button MUST stay disabled`
            )
            await (
              appCf as unknown as { handlePromoteLiveMission(): Promise<void> }
            ).handlePromoteLiveMission()
            await flushTicks(10)
            assert.equal(
              promoteCalls,
              0,
              `${entryPath}/${recoveredUid}: direct promote MUST send 0 RPCs`
            )

            // Positive control: explicitly opening a verified normal mirror WITHOUT identityConflict promotes cleanly!
            if (entryPath === 'push') {
              envCf.host.replace(JSON.stringify(makeRecoveredLiveDoc(recoveredUid)))
              await flushTicks(20)
              assert.equal(
                (appCf as unknown as { liveMissionIdentityConflict: boolean })
                  .liveMissionIdentityConflict,
                false
              )
              const enabledBtn = mountCf.findByAttr('data-action', 'promote-live-mission')
              assert.equal(enabledBtn?.disabled, false)
              await (
                appCf as unknown as { handlePromoteLiveMission(): Promise<void> }
              ).handlePromoteLiveMission()
              await flushTicks(10)
              assert.equal(promoteCalls, 1, 'Verified normal mirror MUST promote cleanly')
            }

            appCf.dispose()
            envCf.host.dispose()
          }
        }
      }

      // (29) Round-11 P2-2: Stale gen-1 state.get resolving after gen-2 format-only Cmd+S AND gen-2 real-edit Cmd+S MUST NOT clear gen-2's pendingSaveConfirmationToast
      {
        const docBase = makeBaseDoc()
        docBase.id = 'sb_r11_stale_gen'
        docBase.updatedAt = 5000

        // Subcase A: Gen-2 format-only Cmd+S
        {
          let stateGetCalls = 0
          const releases: Array<() => void> = []
          const envS1 = setupEnv(docBase, async (name) => {
            if (name === 'cognivein.state.get') {
              stateGetCalls += 1
              if (stateGetCalls === 2 || stateGetCalls === 3) {
                await new Promise<void>((r) => releases.push(r))
              }
              return {
                state: { activeSandboxId: docBase.id, sandboxes: [docBase] },
                bots: [...FALLBACK_BOTS]
              }
            }
            if (name === 'cognivein.bots.list') return { bots: [...FALLBACK_BOTS] }
            return {}
          })
          const mountS1 = new R2FakeNode('div')
          const appS1 = new CogniVeinEditorApp(mountS1 as unknown as HTMLElement, {
            livePollIntervalMs: 0
          })
          await appS1.mount()
          await flushTicks(20)
          await (appS1 as unknown as { sync: { flush(): Promise<void> } }).sync.flush()
          await flushTicks(10)

          // Gen-1 format-only external replace -> starts delayed state.get #2
          envS1.host.replace(JSON.stringify(docBase))
          await flushTicks(15)
          // Unrelated B push arrives while gen-1 read is in flight
          envS1.emitPluginEvent('cognivein.updated', { reason: 'main.addNode' })
          await flushTicks(10)
          // Gen-2 format-only external replace -> starts delayed state.get #3
          envS1.host.replace(JSON.stringify(docBase, null, 4))
          await flushTicks(15)
          // User presses Cmd+S on Gen-2
          envS1.dispatchKeyDown({ metaKey: true, key: 's' })
          await flushTicks(15)
          assert.equal(releases.length, 2, 'Both gen-1 and gen-2 state.get must be pending')
          // Release STALE gen-1 read FIRST, then gen-2 read!
          releases[0]()
          await flushTicks(15)
          releases[1]()
          await flushTicks(25)
          assert.equal(
            mountS1.findByClass('cv-toast')?.textContent,
            '文档已保存同步',
            'Stale gen-1 state.get MUST NOT clear gen-2 format-only save confirmation toast'
          )
          appS1.dispose()
          envS1.host.dispose()
        }

        // Subcase B: Gen-2 real-edit Cmd+S (stale gen-1 resolves during final write-back debounce!)
        {
          let stateGetCalls = 0
          let releaseGen1: (() => void) | null = null
          let hostDoc = JSON.parse(JSON.stringify(docBase)) as CogniVeinDocument
          const envS2 = setupEnv(docBase, async (name, input) => {
            if (name === 'cognivein.state.get') {
              stateGetCalls += 1
              if (stateGetCalls === 2) {
                await new Promise<void>((r) => {
                  releaseGen1 = r
                })
              }
              return {
                state: { activeSandboxId: docBase.id, sandboxes: [hostDoc] },
                bots: [...FALLBACK_BOTS]
              }
            }
            if (name === 'cognivein.sandbox.syncDoc') {
              const incoming = (input as { sandbox: CogniVeinDocument }).sandbox
              hostDoc = { ...JSON.parse(JSON.stringify(incoming)), updatedAt: 9999 }
              return { sandbox: hostDoc }
            }
            if (name === 'cognivein.bots.list') return { bots: [...FALLBACK_BOTS] }
            return {}
          })
          const mountS2 = new R2FakeNode('div')
          const appS2 = new CogniVeinEditorApp(mountS2 as unknown as HTMLElement, {
            livePollIntervalMs: 0
          })
          await appS2.mount()
          await flushTicks(20)
          await (appS2 as unknown as { sync: { flush(): Promise<void> } }).sync.flush()
          await flushTicks(10)

          // Gen-1 format-only replace -> delays state.get #2
          envS2.host.replace(JSON.stringify(docBase))
          await flushTicks(15)
          assert.ok(releaseGen1, 'Gen-1 state.get must be awaiting release')

          // Gen-2 real edit replace (title & goal changed) -> syncDoc dirties session for debounced write-back
          const docEdited = {
            ...JSON.parse(JSON.stringify(docBase)),
            title: 'Edited Title',
            goal: 'Edited Goal'
          }
          envS2.host.replace(JSON.stringify(docEdited))
          await flushTicks(15)
          envS2.dispatchKeyDown({ metaKey: true, key: 's' })
          await flushTicks(20)
          // Simulate push + release stale gen-1 while debounced write-back flush is still pending!
          envS2.emitPluginEvent('cognivein.updated', { reason: 'sandbox.syncDoc' })
          await flushTicks(5)
          ;(releaseGen1 as () => void)()
          await flushTicks(15)
          // Wait for 220ms debounced write-back flush to finish
          await new Promise((r) => setTimeout(r, 320))
          await flushTicks(20)
          assert.equal(
            mountS2.findByClass('cv-toast')?.textContent,
            '文档已保存同步',
            'Stale gen-1 state.get MUST NOT clear gen-2 real-edit debounced write-back toast'
          )
          appS2.dispose()
          envS2.host.dispose()
        }
      }

      // (30) Round-11 P2-3: 3 consecutive B-only pushes interrupting A's reads recover cleanly (0 syncDoc), while 1-3 A mutations NEVER falsely report 文档已保存同步
      {
        const docA = makeBaseDoc()
        docA.id = 'sb_r11_triple_push'
        docA.updatedAt = 5000

        // Subcase A: 3 consecutive B-only pushes during A's 3 immediate reads -> trailing re-verification settles 文档已保存同步 with 0 syncDoc calls!
        {
          let stateGetCalls = 0
          let syncDocCalls = 0
          const pendingReads: Array<() => void> = []
          const env3B = setupEnv(docA, async (name) => {
            if (name === 'cognivein.state.get') {
              stateGetCalls += 1
              if (stateGetCalls >= 2 && stateGetCalls <= 4) {
                await new Promise<void>((r) => pendingReads.push(r))
              }
              return {
                state: { activeSandboxId: docA.id, sandboxes: [docA] },
                bots: [...FALLBACK_BOTS]
              }
            }
            if (name === 'cognivein.sandbox.syncDoc') {
              syncDocCalls += 1
              return { sandbox: docA }
            }
            if (name === 'cognivein.bots.list') return { bots: [...FALLBACK_BOTS] }
            return {}
          })
          const mount3B = new R2FakeNode('div')
          const app3B = new CogniVeinEditorApp(mount3B as unknown as HTMLElement, {
            livePollIntervalMs: 0
          })
          await app3B.mount()
          await flushTicks(20)
          await (app3B as unknown as { sync: { flush(): Promise<void> } }).sync.flush()
          await flushTicks(10)
          const syncBefore3B = syncDocCalls

          env3B.host.replace(JSON.stringify(docA))
          await flushTicks(15)
          env3B.dispatchKeyDown({ metaKey: true, key: 's' })
          await flushTicks(15)

          // Interrupt reads #1, #2, #3 (depths 0, 1, 2) with B-only pushes!
          for (let i = 0; i < 3; i += 1) {
            assert.equal(pendingReads.length, i + 1, `Expected read #${i + 1} in flight`)
            env3B.emitPluginEvent('cognivein.updated', { reason: 'main.addNode' })
            await flushTicks(5)
            pendingReads[i]()
            await flushTicks(15)
          }

          // Wait past 150ms bounded trailing debounce -> 4th read verifies A cleanly!
          await new Promise((r) => setTimeout(r, 240))
          await flushTicks(25)
          assert.ok(
            stateGetCalls >= 5,
            `Expected trailing re-verification read, got ${stateGetCalls}`
          )
          assert.equal(
            syncDocCalls,
            syncBefore3B,
            'B-only pushes MUST NOT cause any extra syncDoc calls'
          )
          assert.equal(
            mount3B.findByClass('cv-toast')?.textContent,
            '文档已保存同步',
            'A MUST settle cleanly to 文档已保存同步 after 3 consecutive B-only pushes stop'
          )
          app3B.dispose()
          env3B.host.dispose()
        }

        // Subcase B: Explicit Cmd+S also immediately re-triggers trusted read when externalReplaceAwaitingHostConfirm is true
        {
          let stateGetCalls = 0
          let syncDocCalls = 0
          const pendingReads: Array<() => void> = []
          const envCmdS = setupEnv(docA, async (name) => {
            if (name === 'cognivein.state.get') {
              stateGetCalls += 1
              if (stateGetCalls >= 2 && stateGetCalls <= 4) {
                await new Promise<void>((r) => pendingReads.push(r))
              }
              return {
                state: { activeSandboxId: docA.id, sandboxes: [docA] },
                bots: [...FALLBACK_BOTS]
              }
            }
            if (name === 'cognivein.sandbox.syncDoc') {
              syncDocCalls += 1
              return { sandbox: docA }
            }
            if (name === 'cognivein.bots.list') return { bots: [...FALLBACK_BOTS] }
            return {}
          })
          const mountCmdS = new R2FakeNode('div')
          const appCmdS = new CogniVeinEditorApp(mountCmdS as unknown as HTMLElement, {
            livePollIntervalMs: 0
          })
          await appCmdS.mount()
          await flushTicks(20)
          await (appCmdS as unknown as { sync: { flush(): Promise<void> } }).sync.flush()
          await flushTicks(10)
          const syncBeforeCmdS = syncDocCalls

          envCmdS.host.replace(JSON.stringify(docA))
          await flushTicks(15)
          envCmdS.dispatchKeyDown({ metaKey: true, key: 's' })
          await flushTicks(15)
          for (let i = 0; i < 3; i += 1) {
            envCmdS.emitPluginEvent('cognivein.updated', { reason: 'main.addNode' })
            await flushTicks(5)
            pendingReads[i]()
            await flushTicks(15)
          }
          // Immediately press Cmd+S BEFORE the 150ms timer fires -> MUST trigger fresh read right away!
          envCmdS.dispatchKeyDown({ metaKey: true, key: 's' })
          await flushTicks(30)
          assert.equal(
            syncDocCalls,
            syncBeforeCmdS,
            'Explicit Cmd+S recovery MUST NOT cause extra syncDoc calls'
          )
          assert.equal(
            mountCmdS.findByClass('cv-toast')?.textContent,
            '文档已保存同步',
            'Explicit Cmd+S MUST immediately re-verify against host and settle cleanly'
          )
          appCmdS.dispose()
          envCmdS.host.dispose()
        }

        // Subcase C: 3 concurrent mutations to sandbox A itself -> MUST NEVER falsely display 文档已保存同步!
        {
          let stateGetCalls = 0
          let hostA = JSON.parse(JSON.stringify(docA)) as CogniVeinDocument
          const pendingReads: Array<() => void> = []
          const env3A = setupEnv(docA, async (name) => {
            if (name === 'cognivein.state.get') {
              stateGetCalls += 1
              const snap = JSON.parse(JSON.stringify(hostA)) as CogniVeinDocument
              if (stateGetCalls >= 2 && stateGetCalls <= 4) {
                await new Promise<void>((r) => pendingReads.push(r))
              }
              return {
                state: { activeSandboxId: docA.id, sandboxes: [snap] },
                bots: [...FALLBACK_BOTS]
              }
            }
            if (name === 'cognivein.bots.list') return { bots: [...FALLBACK_BOTS] }
            return {}
          })
          const mount3A = new R2FakeNode('div')
          const app3A = new CogniVeinEditorApp(mount3A as unknown as HTMLElement, {
            livePollIntervalMs: 0
          })
          await app3A.mount()
          await flushTicks(20)
          await (app3A as unknown as { sync: { flush(): Promise<void> } }).sync.flush()
          await flushTicks(10)

          env3A.host.replace(JSON.stringify(docA))
          await flushTicks(15)
          env3A.dispatchKeyDown({ metaKey: true, key: 's' })
          await flushTicks(15)
          for (let i = 0; i < 3; i += 1) {
            hostA = JSON.parse(JSON.stringify(hostA)) as CogniVeinDocument
            hostA.mainNodes.push({
              id: `main_r11_mut_${i}`,
              kind: 'milestone',
              title: `Mutated A #${i}`,
              summary: 'Host A mutated',
              createdAt: 6000 + i,
              updatedAt: 6000 + i
            })
            hostA.updatedAt = 6000 + i
            env3A.emitPluginEvent('cognivein.updated', { reason: 'main.addNode' })
            await flushTicks(5)
            pendingReads[i]()
            await flushTicks(15)
          }
          await new Promise((r) => setTimeout(r, 240))
          await flushTicks(25)
          assert.notEqual(
            mount3A.findByClass('cv-toast')?.textContent,
            '文档已保存同步',
            'Real host mutations on A MUST NEVER falsely settle to 文档已保存同步'
          )
          app3A.dispose()
          env3A.host.dispose()
        }
      }

      // (31) Round-12 P2-1: Conflict/removed/mismatched live canvas allows explicit switcher re-selection of same-ID recovered live_item_77 (U1 & U2, with & without local B) without unlocking conflict file
      {
        const makeConflict77 = (): CogniVeinDocument => ({
          ...makeBaseDoc(),
          id: 'live_item_77',
          title: '#77 · Conflict Mirror',
          liveMission: {
            readonly: true,
            itemNumber: 77,
            identityUnverified: true,
            identityConflict: true,
            ownerBot: 'neon4',
            itemStatus: 'in_progress',
            activeWorkersCount: 0,
            totalWorkersCount: 0,
            syncedAt: 5000,
            source: 'agent-loft-live'
          }
        })
        const makeRecovered77 = (uid: 'U1' | 'U2'): CogniVeinDocument => ({
          ...makeBaseDoc(),
          id: 'live_item_77',
          title: `#77 · Recovered ${uid}`,
          liveMission: {
            readonly: true,
            itemNumber: 77,
            itemUid: uid,
            ownerBot: 'neon4',
            itemStatus: 'in_progress',
            activeWorkersCount: 0,
            totalWorkersCount: 0,
            syncedAt: 6000,
            source: 'agent-loft-live'
          }
        })
        const localB: CogniVeinDocument = {
          ...makeBaseDoc(),
          id: 'sb_local_b',
          title: 'Local Sandbox B'
        }

        for (const recoveredUid of ['U1', 'U2'] as const) {
          for (const includeLocalB of [true, false] as const) {
            const openCalls: string[] = []
            let promoteCalls = 0
            let hostSandboxes: CogniVeinDocument[] = includeLocalB ? [localB] : []
            const envSw = setupEnv(makeConflict77(), async (name, input) => {
              if (name === 'cognivein.state.get' || name === 'cognivein.refreshLiveMissions') {
                return {
                  state: { activeSandboxId: 'live_item_77', sandboxes: hostSandboxes },
                  liveMeta: {
                    activeMissionsCount: hostSandboxes.some((s) => Boolean(s.liveMission)) ? 1 : 0,
                    runningWorkersCount: 0,
                    needsYouCount: 0,
                    lastSyncedAt: 6000,
                    syncing: false
                  }
                }
              }
              if (name === 'cognivein.sandbox.openInEditor') {
                openCalls.push(String((input as { sandboxId?: string })?.sandboxId ?? ''))
                return { opened: true }
              }
              if (name === 'cognivein.promoteLiveMission') {
                promoteCalls += 1
                return { ok: true }
              }
              return {}
            })
            const mountSw = new R2FakeNode('div')
            const appSw = new CogniVeinEditorApp(mountSw as unknown as HTMLElement, {
              livePollIntervalMs: 0
            })
            await appSw.mount()
            await flushTicks(20)

            // Worker pushes recovered U1/U2
            hostSandboxes = includeLocalB
              ? [makeRecovered77(recoveredUid), localB]
              : [makeRecovered77(recoveredUid)]
            envSw.emitPluginEvent('cognivein.updated', { reason: 'live.refresh' })
            await flushTicks(25)

            const switcher = mountSw.findByAttr('data-testid', 'editor-live-switcher')
            assert.ok(
              switcher,
              `Recovered ${recoveredUid} (localB=${includeLocalB}): switcher must be rendered`
            )
            assert.equal(
              switcher!.value,
              '',
              'Initial switcher value on conflict mirror must be ""'
            )

            // Explicitly choose live_item_77 from switcher -> MUST invoke openInEditor!
            switcher!.value = 'live_item_77'
            switcher!.dispatch('change')
            await flushTicks(25)
            assert.deepEqual(
              openCalls,
              ['live_item_77'],
              `Recovered ${recoveredUid} (localB=${includeLocalB}): explicit switcher selection MUST call openInEditor('live_item_77')`
            )
            // Conflict file itself remains locked (never unlocked in place)
            const promoteBtn = mountSw.findByAttr('data-action', 'promote-live-mission')
            assert.equal(promoteBtn?.disabled, true, 'Conflict file MUST stay promote-locked')
            assert.equal(promoteCalls, 0)

            appSw.dispose()
            envSw.host.dispose()
          }
        }

        // Negative control: normal synced live_item_77 selecting its own ID still short-circuits (0 openInEditor RPCs)
        {
          const openCalls: string[] = []
          const synced77 = makeRecovered77('U1')
          const envNormal = setupEnv(synced77, async (name, input) => {
            if (name === 'cognivein.state.get' || name === 'cognivein.refreshLiveMissions') {
              return {
                state: { activeSandboxId: 'live_item_77', sandboxes: [synced77, localB] },
                liveMeta: {
                  activeMissionsCount: 1,
                  runningWorkersCount: 0,
                  needsYouCount: 0,
                  lastSyncedAt: 6000,
                  syncing: false
                }
              }
            }
            if (name === 'cognivein.sandbox.openInEditor') {
              openCalls.push(String((input as { sandboxId?: string })?.sandboxId ?? ''))
              return { opened: true }
            }
            return {}
          })
          const mountNormal = new R2FakeNode('div')
          const appNormal = new CogniVeinEditorApp(mountNormal as unknown as HTMLElement, {
            livePollIntervalMs: 0
          })
          await appNormal.mount()
          await flushTicks(20)
          const switcher = mountNormal.findByAttr('data-testid', 'editor-live-switcher')
          assert.ok(switcher)
          switcher!.value = 'live_item_77'
          switcher!.dispatch('change')
          await flushTicks(20)
          assert.deepEqual(
            openCalls,
            [],
            'Synced live mirror selecting same ID MUST continue to short-circuit (0 RPCs)'
          )
          appNormal.dispose()
          envNormal.host.dispose()
        }
      }

      // (32) Round-12 P2-2: dispose() aborts ALL in-flight trusted reads, trailing timers & renders across all Sol6.2 timing points
      {
        const docA = makeBaseDoc()
        docA.id = 'sb_r12_dispose_reads'
        docA.updatedAt = 5000

        // Timing A: 3rd push arrived, 3rd read in flight -> dispose() -> deliver 3rd read -> 0 4th reads, 0 toasts
        {
          let stateGetCalls = 0
          const pendingReads: Array<() => void> = []
          const envD1 = setupEnv(docA, async (name) => {
            if (name === 'cognivein.state.get') {
              stateGetCalls += 1
              if (stateGetCalls >= 2 && stateGetCalls <= 4) {
                await new Promise<void>((r) => pendingReads.push(r))
              }
              return {
                state: { activeSandboxId: docA.id, sandboxes: [docA] },
                bots: [...FALLBACK_BOTS]
              }
            }
            if (name === 'cognivein.bots.list') return { bots: [...FALLBACK_BOTS] }
            return {}
          })
          const mountD1 = new R2FakeNode('div')
          const appD1 = new CogniVeinEditorApp(mountD1 as unknown as HTMLElement, {
            livePollIntervalMs: 0
          })
          await appD1.mount()
          await flushTicks(20)
          await (appD1 as unknown as { sync: { flush(): Promise<void> } }).sync.flush()
          await flushTicks(10)

          envD1.host.replace(JSON.stringify(docA))
          await flushTicks(15)
          envD1.dispatchKeyDown({ metaKey: true, key: 's' })
          await flushTicks(15)
          // Interrupt reads #1 & #2 and deliver them
          for (let i = 0; i < 2; i += 1) {
            envD1.emitPluginEvent('cognivein.updated', { reason: 'main.addNode' })
            await flushTicks(5)
            pendingReads[i]()
            await flushTicks(15)
          }
          // 3rd read in flight + 3rd push arrived -> dispose BEFORE delivering 3rd read!
          assert.equal(pendingReads.length, 3)
          envD1.emitPluginEvent('cognivein.updated', { reason: 'main.addNode' })
          await flushTicks(5)
          const toastEl = mountD1.findByClass('cv-toast')!
          toastEl.textContent = ''
          const callsBeforeDispose = stateGetCalls
          appD1.dispose()
          pendingReads[2]()
          await new Promise((r) => setTimeout(r, 220))
          await flushTicks(20)
          assert.equal(
            stateGetCalls,
            callsBeforeDispose,
            'Timing A: dispose() MUST prevent scheduling 4th read after 3rd read resolves'
          )
          assert.equal(toastEl.textContent, '', 'Timing A: disposed instance MUST NOT write toast')
          envD1.host.dispose()
        }

        // Timing B: 4th read snapshot taken -> dispose() -> mutate A -> deliver 4th read -> 0 toasts
        {
          let stateGetCalls = 0
          let hostA = JSON.parse(JSON.stringify(docA)) as CogniVeinDocument
          const pendingReads: Array<() => void> = []
          const envD2 = setupEnv(docA, async (name) => {
            if (name === 'cognivein.state.get') {
              stateGetCalls += 1
              const snap = JSON.parse(JSON.stringify(hostA)) as CogniVeinDocument
              if (stateGetCalls >= 2 && stateGetCalls <= 5) {
                await new Promise<void>((r) => pendingReads.push(r))
              }
              return {
                state: { activeSandboxId: docA.id, sandboxes: [snap] },
                bots: [...FALLBACK_BOTS]
              }
            }
            if (name === 'cognivein.bots.list') return { bots: [...FALLBACK_BOTS] }
            return {}
          })
          const mountD2 = new R2FakeNode('div')
          const appD2 = new CogniVeinEditorApp(mountD2 as unknown as HTMLElement, {
            livePollIntervalMs: 0
          })
          await appD2.mount()
          await flushTicks(20)
          await (appD2 as unknown as { sync: { flush(): Promise<void> } }).sync.flush()
          await flushTicks(10)

          envD2.host.replace(JSON.stringify(docA))
          await flushTicks(15)
          envD2.dispatchKeyDown({ metaKey: true, key: 's' })
          await flushTicks(15)
          for (let i = 0; i < 3; i += 1) {
            envD2.emitPluginEvent('cognivein.updated', { reason: 'main.addNode' })
            await flushTicks(5)
            pendingReads[i]()
            await flushTicks(15)
          }
          // Wait for 150ms trailing timer to launch 4th read (snapshot taken before mutation)
          await new Promise((r) => setTimeout(r, 200))
          await flushTicks(15)
          assert.equal(pendingReads.length, 4, 'Expected 4th read in flight')
          const toastEl = mountD2.findByClass('cv-toast')!
          toastEl.textContent = ''
          appD2.dispose()
          // Mutate A after dispose, then deliver 4th read's stale pre-mutation snapshot
          hostA = JSON.parse(JSON.stringify(hostA)) as CogniVeinDocument
          hostA.mainNodes.push({
            id: 'main_r12_after_dispose',
            kind: 'milestone',
            title: 'Mutated A after dispose',
            summary: 'after dispose',
            createdAt: 7000,
            updatedAt: 7000
          })
          pendingReads[3]()
          await flushTicks(20)
          assert.equal(toastEl.textContent, '', 'Timing B: disposed instance MUST NOT write toast')
          envD2.host.dispose()
        }

        // Timing C: 4th read in flight -> mutate B + push -> dispose() -> deliver 4th read -> 0 5th reads, 0 toasts
        {
          let stateGetCalls = 0
          const pendingReads: Array<() => void> = []
          const envD3 = setupEnv(docA, async (name) => {
            if (name === 'cognivein.state.get') {
              stateGetCalls += 1
              if (stateGetCalls >= 2 && stateGetCalls <= 5) {
                await new Promise<void>((r) => pendingReads.push(r))
              }
              return {
                state: { activeSandboxId: docA.id, sandboxes: [docA] },
                bots: [...FALLBACK_BOTS]
              }
            }
            if (name === 'cognivein.bots.list') return { bots: [...FALLBACK_BOTS] }
            return {}
          })
          const mountD3 = new R2FakeNode('div')
          const appD3 = new CogniVeinEditorApp(mountD3 as unknown as HTMLElement, {
            livePollIntervalMs: 0
          })
          await appD3.mount()
          await flushTicks(20)
          await (appD3 as unknown as { sync: { flush(): Promise<void> } }).sync.flush()
          await flushTicks(10)

          envD3.host.replace(JSON.stringify(docA))
          await flushTicks(15)
          envD3.dispatchKeyDown({ metaKey: true, key: 's' })
          await flushTicks(15)
          for (let i = 0; i < 3; i += 1) {
            envD3.emitPluginEvent('cognivein.updated', { reason: 'main.addNode' })
            await flushTicks(5)
            pendingReads[i]()
            await flushTicks(15)
          }
          await new Promise((r) => setTimeout(r, 200))
          await flushTicks(15)
          assert.equal(pendingReads.length, 4, 'Expected 4th read in flight')
          envD3.emitPluginEvent('cognivein.updated', { reason: 'main.addNode' })
          await flushTicks(5)
          const toastEl = mountD3.findByClass('cv-toast')!
          toastEl.textContent = ''
          const callsBeforeDispose = stateGetCalls
          appD3.dispose()
          pendingReads[3]()
          await new Promise((r) => setTimeout(r, 220))
          await flushTicks(20)
          assert.equal(
            stateGetCalls,
            callsBeforeDispose,
            'Timing C: dispose() MUST prevent launching 5th read'
          )
          assert.equal(toastEl.textContent, '', 'Timing C: disposed instance MUST NOT write toast')
          envD3.host.dispose()
        }

        // Alive control: 4th read in flight -> mutate A + push while alive -> fires 5th read, 0 文档已保存同步 toast
        {
          let stateGetCalls = 0
          let hostA = JSON.parse(JSON.stringify(docA)) as CogniVeinDocument
          const pendingReads: Array<() => void> = []
          const envAlive = setupEnv(docA, async (name) => {
            if (name === 'cognivein.state.get') {
              stateGetCalls += 1
              const snap = JSON.parse(JSON.stringify(hostA)) as CogniVeinDocument
              if (stateGetCalls >= 2 && stateGetCalls <= 5) {
                await new Promise<void>((r) => pendingReads.push(r))
              }
              return {
                state: { activeSandboxId: docA.id, sandboxes: [snap] },
                bots: [...FALLBACK_BOTS]
              }
            }
            if (name === 'cognivein.bots.list') return { bots: [...FALLBACK_BOTS] }
            return {}
          })
          const mountAlive = new R2FakeNode('div')
          const appAlive = new CogniVeinEditorApp(mountAlive as unknown as HTMLElement, {
            livePollIntervalMs: 0
          })
          await appAlive.mount()
          await flushTicks(20)
          await (appAlive as unknown as { sync: { flush(): Promise<void> } }).sync.flush()
          await flushTicks(10)

          envAlive.host.replace(JSON.stringify(docA))
          await flushTicks(15)
          envAlive.dispatchKeyDown({ metaKey: true, key: 's' })
          await flushTicks(15)
          for (let i = 0; i < 3; i += 1) {
            envAlive.emitPluginEvent('cognivein.updated', { reason: 'main.addNode' })
            await flushTicks(5)
            pendingReads[i]()
            await flushTicks(15)
          }
          await new Promise((r) => setTimeout(r, 200))
          await flushTicks(15)
          assert.equal(pendingReads.length, 4)
          hostA = JSON.parse(JSON.stringify(hostA)) as CogniVeinDocument
          hostA.mainNodes.push({
            id: 'main_r12_alive_mut',
            kind: 'milestone',
            title: 'Alive Mutation',
            summary: 'alive',
            createdAt: 7100,
            updatedAt: 7100
          })
          envAlive.emitPluginEvent('cognivein.updated', { reason: 'main.addNode' })
          await flushTicks(5)
          pendingReads[3]()
          await flushTicks(25)
          assert.ok(stateGetCalls >= 6, 'Alive control MUST launch 5th read after push')
          assert.notEqual(
            mountAlive.findByClass('cv-toast')?.textContent,
            '文档已保存同步',
            'Alive control MUST NOT falsely show 文档已保存同步 when A mutated'
          )
          appAlive.dispose()
          envAlive.host.dispose()
        }
      }

      // (33) Round-13 P2: real end-to-end editor switcher wired to real writeSnapshot keeps locked disk mirror byte-identical (open succeed & reject) and re-mounting keeps promote disabled
      {
        const makeMirror77 = (
          title: string,
          extraMeta: Partial<NonNullable<CogniVeinDocument['liveMission']>>
        ): CogniVeinDocument => ({
          ...makeBaseDoc(),
          id: 'live_item_77',
          title,
          liveMission: {
            readonly: true,
            itemNumber: 77,
            ownerBot: 'neon4',
            itemStatus: 'in_progress',
            activeWorkersCount: 0,
            totalWorkersCount: 0,
            syncedAt: 5000,
            source: 'agent-loft-live',
            ...extraMeta
          }
        })

        for (const mode of ['unverified-U1-to-U2', 'conflict-to-U3'] as const) {
          for (const rejectHostOpen of [false, true] as const) {
            const dir = mkdtempSync(join(tmpdir(), `cognivein-r13-e2e-${mode}-`))
            try {
              const docU1 = makeMirror77('#77 · U1', { itemUid: 'U1' })
              const docU2 = makeMirror77('#77 · U2', { itemUid: 'U2' })
              const docU3 = makeMirror77('#77 · U3', { itemUid: 'U3' })
              const docUidLess = makeMirror77('#77 · UID-less', {})

              // Seed initial verified mirrors on disk using real writeSnapshot
              if (mode === 'unverified-U1-to-U2') {
                await writeSnapshot(
                  dir,
                  'cognivein-live_item_77',
                  '.cognivein.json',
                  () => JSON.stringify(docU1, null, 2) + '\n',
                  undefined,
                  { overwriteLiveMirror: true }
                )
              } else {
                await writeSnapshot(
                  dir,
                  'cognivein-live_item_77',
                  '.cognivein.json',
                  () => JSON.stringify(docU2, null, 2) + '\n',
                  undefined,
                  { overwriteLiveMirror: true }
                )
                await writeSnapshot(
                  dir,
                  'cognivein-live_item_77',
                  '.cognivein.json',
                  () => JSON.stringify(docU1, null, 2) + '\n',
                  undefined,
                  { overwriteLiveMirror: true }
                )
              }

              // Write UID-less fallback mirror -> produces locked unverified/conflict file on disk
              const lockedPath = await writeSnapshot(
                dir,
                'cognivein-live_item_77',
                '.cognivein.json',
                () => JSON.stringify(docUidLess, null, 2) + '\n',
                undefined,
                { overwriteLiveMirror: true }
              )
              const lockedBytesBefore = readFileSync(lockedPath, 'utf8')
              const lockedDocBefore = JSON.parse(lockedBytesBefore) as CogniVeinDocument
              assert.equal(lockedDocBefore.liveMission?.identityUnverified, true)
              if (mode === 'unverified-U1-to-U2') {
                assert.equal(lockedDocBefore.liveMission?.unverifiedExpectedUid, 'U1')
              } else {
                assert.equal(lockedDocBefore.liveMission?.identityConflict, true)
              }

              const recoveredTarget = mode === 'unverified-U1-to-U2' ? docU2 : docU3
              let openedTargetPath: string | null = null
              let resolveOpenDone: (() => void) | null = null
              const openDone = new Promise<void>((r) => {
                resolveOpenDone = r
              })
              const envE2E = setupEnv(lockedDocBefore, async (name, input) => {
                if (name === 'cognivein.state.get' || name === 'cognivein.refreshLiveMissions') {
                  return {
                    state: { activeSandboxId: 'live_item_77', sandboxes: [recoveredTarget] },
                    liveMeta: {
                      activeMissionsCount: 1,
                      runningWorkersCount: 0,
                      needsYouCount: 0,
                      lastSyncedAt: 6000,
                      syncing: false
                    }
                  }
                }
                if (name === 'cognivein.sandbox.openInEditor') {
                  try {
                    assert.equal((input as { sandboxId?: string })?.sandboxId, 'live_item_77')
                    openedTargetPath = await writeSnapshot(
                      dir,
                      'cognivein-live_item_77',
                      '.cognivein.json',
                      () => JSON.stringify(recoveredTarget, null, 2) + '\n',
                      undefined,
                      { overwriteLiveMirror: true }
                    )
                    if (rejectHostOpen) {
                      return {
                        opened: false,
                        filePath: openedTargetPath,
                        error: 'host refused open'
                      }
                    }
                    return { opened: true, filePath: openedTargetPath }
                  } finally {
                    resolveOpenDone?.()
                  }
                }
                return {}
              })

              const mountE2E = new R2FakeNode('div')
              const appE2E = new CogniVeinEditorApp(mountE2E as unknown as HTMLElement, {
                livePollIntervalMs: 0
              })
              await appE2E.mount()
              await flushTicks(25)

              const switcher = mountE2E.findByAttr('data-testid', 'editor-live-switcher')
              assert.ok(switcher, `${mode}: switcher must render on locked mirror`)
              assert.equal(switcher!.value, '')
              switcher!.value = 'live_item_77'
              switcher!.dispatch('change')
              await openDone
              await flushTicks(25)

              assert.ok(openedTargetPath, `${mode}: writeSnapshot must have produced target path`)
              assert.notEqual(
                openedTargetPath,
                lockedPath,
                `${mode} (reject=${rejectHostOpen}): recovered UID target MUST use separate file path`
              )
              assert.equal(
                readFileSync(lockedPath, 'utf8'),
                lockedBytesBefore,
                `${mode} (reject=${rejectHostOpen}): original locked mirror on disk MUST stay 100% byte-identical`
              )
              const targetOnDisk = JSON.parse(
                readFileSync(openedTargetPath!, 'utf8')
              ) as CogniVeinDocument
              assert.equal(targetOnDisk.liveMission?.itemUid, recoveredTarget.liveMission?.itemUid)
              assert.equal(
                mountE2E.findByAttr('data-action', 'promote-live-mission')?.disabled,
                true,
                'Current mounted locked canvas MUST stay promote-disabled'
              )

              appE2E.dispose()
              envE2E.host.dispose()

              // Re-mount the original locked file from disk -> MUST still show promote disabled!
              const remountBytes = readFileSync(lockedPath, 'utf8')
              const remountDoc = JSON.parse(remountBytes) as CogniVeinDocument
              const envRemount = setupEnv(remountDoc, async (name) => {
                if (name === 'cognivein.state.get' || name === 'cognivein.refreshLiveMissions') {
                  return {
                    state: { activeSandboxId: 'live_item_77', sandboxes: [recoveredTarget] },
                    liveMeta: {
                      activeMissionsCount: 1,
                      runningWorkersCount: 0,
                      needsYouCount: 0,
                      lastSyncedAt: 6000,
                      syncing: false
                    }
                  }
                }
                return {}
              })
              const mountRemount = new R2FakeNode('div')
              const appRemount = new CogniVeinEditorApp(mountRemount as unknown as HTMLElement, {
                livePollIntervalMs: 0
              })
              await appRemount.mount()
              await flushTicks(25)
              assert.equal(
                mountRemount.findByAttr('data-action', 'promote-live-mission')?.disabled,
                true,
                `${mode} (reject=${rejectHostOpen}): re-mounted locked file MUST stay promote-disabled`
              )
              appRemount.dispose()
              envRemount.host.dispose()
            } finally {
              rmSync(dir, { recursive: true, force: true })
            }
          }
        }
      }
    } finally {
      g['document'] = prevDocument
      g['window'] = prevWindow
      g['loft'] = prevLoft
    }
  })
})

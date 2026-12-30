import type {
  AuditBriefRecord,
  BranchArtifact,
  BranchArtifactKind,
  BranchNode,
  BranchReply,
  BranchStrikeState,
  BranchWorkItem,
  BranchWorkKind,
  BranchWorkStatus,
  CogniVeinSandbox as Sandbox,
  CogniVeinStoreState,
  GateCheckId,
  GateCheckStatus,
  GateReport,
  GateReviewTrack,
  GateRiskLevel,
  GateStatus,
  GateViolationSeverity,
  MainNode,
  SandboxArchiveMeta,
  StrikePhase,
  VerifierStatus
} from './types'
import { GATE_MAX_VIOLATIONS, type Input, type Updated } from './protocol'

const colors = ['teal', 'indigo', 'emerald', 'violet', 'amber', 'rose'] as const
const workKinds: readonly BranchWorkKind[] = ['research', 'code', 'test', 'decision', 'note']
const workStatuses: readonly BranchWorkStatus[] = ['done', 'in_progress', 'blocked']
const artifactKinds: readonly BranchArtifactKind[] = ['file', 'pr', 'commit', 'test', 'doc', 'link']
const replyRoles = ['owner', 'bot', 'system'] as const
const gateStatuses: readonly GateStatus[] = ['idle', 'pass', 'fail', 'blocked']
const gateCheckIds: readonly GateCheckId[] = [
  'oxlint',
  'oxfmt',
  'typecheck',
  'anti_gaming',
  'comment_noise',
  'path_hygiene',
  'arch_boundaries'
]
const gateCheckStatuses: readonly GateCheckStatus[] = ['pass', 'fail', 'skip']
const gateRiskLevels: readonly GateRiskLevel[] = ['low', 'high']
const gateReviewTracks: readonly GateReviewTrack[] = ['oracle_direct', 'cold_start_blind']
const gateSeverities: readonly GateViolationSeverity[] = ['error', 'warning']
const strikePhases: readonly StrikePhase[] = [
  'ok',
  'strike_1_repair',
  'strike_2_escalate',
  'strike_3_halted'
]
const verifierStatuses: readonly VerifierStatus[] = [
  'not_needed',
  'pending',
  'dispatched',
  'passed',
  'changes_requested'
]
const AUDIT_BRIEF_MAX_BYTES = 12 * 1024
const id = (prefix: string) => `${prefix}_${crypto.randomUUID()}`
const clean = (values: string[] = []) => values.map((value) => value.trim()).filter(Boolean)
const bullets = (values: string[]) =>
  values.length ? values.map((v) => `- ${v}`).join('\n') : '- 无'
const line = (s: string) => s.replace(/\s+/g, ' ').trim()
const isText = (s: unknown): s is string => typeof s === 'string' && !!s.trim()
const isId = (s: unknown) => isText(s) && /^[a-zA-Z0-9_.~-]+$/.test(s)
const time = (n: number) => Number.isSafeInteger(n) && n >= 0 && n < 8.64e15
const strings = (xs: unknown) => Array.isArray(xs) && xs.every((x) => typeof x === 'string')
const optionalText = (s: unknown) => s === undefined || typeof s === 'string'

export function check(valid: unknown, message: string, code = 'invalid_params'): asserts valid {
  if (!valid) throw Object.assign(new Error(message), { code })
}

export function required(value: string, label: string) {
  check(isText(value), `${label}不能为空`)
  return value.trim()
}

export function same(a: unknown, b: unknown): boolean {
  if (a === b) return true
  if (
    !a ||
    !b ||
    typeof a !== 'object' ||
    typeof b !== 'object' ||
    Array.isArray(a) !== Array.isArray(b)
  )
    return false
  const keys = Object.keys(a)
  return (
    keys.length === Object.keys(b).length &&
    keys.every((k) => Object.hasOwn(b, k) && same(Reflect.get(a, k), Reflect.get(b, k)))
  )
}

// Validate the entire graph before admitting file data or rewriting an existing store.
// The seal format allows both SHA and FNV producers, so imported seals remain intact.
export function validateDocument(s: Sandbox) {
  check(
    s &&
      s.schemaVersion === 1 &&
      isId(s.id) &&
      isText(s.title) &&
      typeof s.goal === 'string' &&
      time(s.createdAt) &&
      time(s.updatedAt) &&
      strings(s.tags) &&
      optionalText(s.filePath) &&
      Array.isArray(s.branches) &&
      Array.isArray(s.mainNodes) &&
      s.mainNodes[0]?.kind === 'goal',
    '沙盘文档格式或版本无效，请检查原始数据'
  )
  if (s.mainTarget !== undefined) {
    check(
      s.mainTarget &&
        isText(s.mainTarget.botName) &&
        optionalText(s.mainTarget.chatId) &&
        optionalText(s.mainTarget.chatTitle),
      '主线目标 Bot 无效'
    )
  }
  if (s.liveMission !== undefined) {
    const lm = s.liveMission
    check(
      lm &&
        lm.readonly === true &&
        Number.isSafeInteger(lm.itemNumber) &&
        lm.itemNumber >= 0 &&
        optionalText(lm.itemUid) &&
        (lm.identityUnverified === undefined || typeof lm.identityUnverified === 'boolean') &&
        (lm.identityConflict === undefined || typeof lm.identityConflict === 'boolean') &&
        optionalText(lm.unverifiedExpectedUid) &&
        isText(lm.ownerBot) &&
        (lm.itemStatus === 'in_progress' ||
          lm.itemStatus === 'waiting' ||
          lm.itemStatus === 'needs_you') &&
        optionalText(lm.chatTitle) &&
        optionalText(lm.waitText) &&
        optionalText(lm.questionGist) &&
        optionalText(lm.prUrl) &&
        Number.isSafeInteger(lm.activeWorkersCount) &&
        lm.activeWorkersCount >= 0 &&
        Number.isSafeInteger(lm.totalWorkersCount) &&
        lm.totalWorkersCount >= 0 &&
        time(lm.syncedAt) &&
        lm.source === 'agent-loft-live',
      '实时任务元数据无效'
    )
  }
  const positions = new Map<string, number>()
  const merges = new Map<string, string>()
  for (const [index, node] of s.mainNodes.entries()) {
    check(
      node &&
        isId(node.id) &&
        !positions.has(node.id) &&
        isText(node.title) &&
        typeof node.summary === 'string' &&
        (node.refs === undefined || strings(node.refs)) &&
        time(node.createdAt) &&
        time(node.updatedAt) &&
        (index === 0 || ['milestone', 'note', 'merge'].includes(node.kind)),
      '主线节点无效或 ID 重复'
    )
    positions.set(node.id, index)
    if (node.kind === 'merge') {
      check(
        node.mergedFromBranchId && !merges.has(node.mergedFromBranchId),
        '合回节点必须有唯一来源'
      )
      merges.set(node.mergedFromBranchId, node.id)
    } else check(node.mergedFromBranchId === undefined, '非合回节点不能标记来源')
  }
  const seen = new Set<string>()
  for (const b of s.branches) {
    check(
      b &&
        isId(b.id) &&
        !seen.has(b.id) &&
        positions.has(b.parentMainNodeId) &&
        isText(b.title) &&
        isText(b.question) &&
        isText(b.assigneeBot) &&
        colors.includes(b.laneColor) &&
        typeof b.contextBrief === 'string' &&
        time(b.createdAt) &&
        time(b.updatedAt) &&
        ['draft', 'discussing', 'locked', 'merged', 'abandoned'].includes(b.status) &&
        Array.isArray(b.replies),
      '分叉格式、父节点或 ID 无效'
    )
    seen.add(b.id)
    const replyIds = new Set<string>()
    for (const reply of b.replies) {
      check(
        reply &&
          isId(reply.id) &&
          !replyIds.has(reply.id) &&
          isText(reply.content) &&
          isText(reply.author) &&
          time(reply.capturedAt) &&
          ['manual', 'bot-cli'].includes(reply.source) &&
          (reply.role === undefined || (replyRoles as readonly string[]).includes(reply.role)),
        '回复无效或 ID 重复'
      )
      replyIds.add(reply.id)
    }
    if (b.workLog !== undefined) {
      check(Array.isArray(b.workLog), '工作清单格式无效')
      const workIds = new Set<string>()
      for (const item of b.workLog) {
        check(
          item &&
            isId(item.id) &&
            !workIds.has(item.id) &&
            workKinds.includes(item.kind) &&
            workStatuses.includes(item.status) &&
            isText(item.title) &&
            optionalText(item.detail) &&
            optionalText(item.evidence) &&
            isText(item.actor) &&
            time(item.timestamp),
          '工作项无效或 ID 重复'
        )
        workIds.add(item.id)
      }
    }
    if (b.artifacts !== undefined) {
      check(Array.isArray(b.artifacts), '产出物格式无效')
      const artIds = new Set<string>()
      for (const art of b.artifacts) {
        check(
          art &&
            isId(art.id) &&
            !artIds.has(art.id) &&
            isText(art.label) &&
            artifactKinds.includes(art.kind) &&
            isText(art.ref) &&
            optionalText(art.note),
          '产出物无效或 ID 重复'
        )
        artIds.add(art.id)
      }
    }
    if (b.dispatch !== undefined) {
      const d = b.dispatch
      check(
        d &&
          ['handoff', 'question'].includes(d.mode) &&
          time(d.dispatchedAt) &&
          (d.lastSyncedAt === undefined || time(d.lastSyncedAt)) &&
          optionalText(d.chatId) &&
          optionalText(d.chatTitle) &&
          optionalText(d.messageId),
        '派发信息无效'
      )
    }
    if (b.workspacePath !== undefined) {
      check(
        typeof b.workspacePath === 'string' && !/[\0\r\n]/.test(b.workspacePath),
        '分支工作区路径无效'
      )
    }
    if (b.gateReport !== undefined) {
      const g = b.gateReport
      check(
        g &&
          g.version === '0.3' &&
          gateStatuses.includes(g.status) &&
          gateCheckStatuses.includes(g.oxlintStatus) &&
          gateRiskLevels.includes(g.riskLevel) &&
          gateReviewTracks.includes(g.reviewTrack) &&
          strings(g.riskReasons) &&
          typeof g.targetPath === 'string' &&
          optionalText(g.baseRef) &&
          optionalText(g.commitSha) &&
          Number.isSafeInteger(g.changedFilesCount) &&
          g.changedFilesCount >= 0 &&
          Number.isSafeInteger(g.durationMs) &&
          g.durationMs >= 0 &&
          time(g.checkedAt) &&
          Array.isArray(g.checks) &&
          Array.isArray(g.violations) &&
          g.violations.length <= GATE_MAX_VIOLATIONS &&
          Number.isSafeInteger(g.totalViolations) &&
          g.totalViolations >= g.violations.length,
        '0-Token 门禁报告格式无效'
      )
      for (const c of g.checks) {
        check(
          c &&
            gateCheckIds.includes(c.id) &&
            typeof c.label === 'string' &&
            gateCheckStatuses.includes(c.status) &&
            Number.isSafeInteger(c.durationMs) &&
            c.durationMs >= 0 &&
            typeof c.summary === 'string' &&
            Number.isSafeInteger(c.violationCount) &&
            c.violationCount >= 0 &&
            optionalText(c.toolVersion) &&
            optionalText(c.skippedReason) &&
            optionalText(c.installHint),
          '门禁单项检查结果无效'
        )
      }
      for (const v of g.violations) {
        check(
          v &&
            gateCheckIds.includes(v.checkId) &&
            gateSeverities.includes(v.severity) &&
            typeof v.file === 'string' &&
            Number.isSafeInteger(v.line) &&
            v.line >= 0 &&
            (v.column === undefined || (Number.isSafeInteger(v.column) && v.column >= 0)) &&
            typeof v.rule === 'string' &&
            typeof v.message === 'string' &&
            typeof v.fixHint === 'string',
          '门禁违规项格式无效'
        )
      }
    }
    if (b.strikeState !== undefined) {
      const st = b.strikeState
      check(
        st &&
          Number.isSafeInteger(st.count) &&
          st.count >= 0 &&
          st.count <= 3 &&
          strikePhases.includes(st.phase) &&
          optionalText(st.haltedReason) &&
          time(st.lastUpdatedAt) &&
          Array.isArray(st.history),
        '3-Strike 熔断状态格式无效'
      )
      for (const ev of st.history) {
        check(
          ev &&
            (ev.strike === 1 || ev.strike === 2 || ev.strike === 3) &&
            time(ev.at) &&
            strikePhases.includes(ev.phase) &&
            typeof ev.summary === 'string' &&
            Number.isSafeInteger(ev.violationCount) &&
            ev.violationCount >= 0 &&
            optionalText(ev.commitSha) &&
            optionalText(ev.actionTaken),
          '3-Strike 历史记录无效'
        )
      }
    }
    if (b.auditBrief !== undefined) {
      const ab = b.auditBrief
      check(
        ab &&
          time(ab.generatedAt) &&
          optionalText(ab.commitSha) &&
          optionalText(ab.baseRef) &&
          gateRiskLevels.includes(ab.riskLevel) &&
          gateReviewTracks.includes(ab.reviewTrack) &&
          isText(ab.authorBot) &&
          optionalText(ab.authorDispatchId) &&
          optionalText(ab.verifierBot) &&
          optionalText(ab.verifierDispatchId) &&
          verifierStatuses.includes(ab.verifierStatus) &&
          typeof ab.briefMarkdown === 'string' &&
          new TextEncoder().encode(ab.briefMarkdown).length <= AUDIT_BRIEF_MAX_BYTES &&
          strings(ab.mandatoryCommands),
        '盲审简报格式或体积无效'
      )
    }
    if (b.status === 'locked' || b.status === 'merged') {
      const d = b.decision
      check(
        d &&
          isText(d.conclusion) &&
          strings(d.constraints) &&
          strings(d.rejectedOptions) &&
          isText(d.lockedBy) &&
          time(d.lockedAt) &&
          /^[a-f0-9]{8}$/i.test(d.sealHash),
        '拍板信息无效'
      )
    } else check(b.decision === undefined, '未锁定的分叉不能携带拍板信息')
    if (b.status === 'merged') {
      check(
        b.mergedMainNodeId &&
          merges.get(b.id) === b.mergedMainNodeId &&
          positions.get(b.mergedMainNodeId)! > positions.get(b.parentMainNodeId)!,
        '合回关系无效或形成环路'
      )
      merges.delete(b.id)
    } else check(b.mergedMainNodeId === undefined, '未合回的分叉不能标记合回节点')
  }
  check(!merges.size, '合回来源分叉不存在')
  if (s.status === 'archived') {
    const a = s.archive
    check(
      a &&
        time(a.archivedAt) &&
        typeof a.archiveSummary === 'string' &&
        strings(a.tags) &&
        optionalText(a.markdownPath) &&
        a.stats &&
        Object.keys(stats(s)).every(
          (key) => Number.isSafeInteger(Reflect.get(a.stats, key)) && Reflect.get(a.stats, key) >= 0
        ),
      '归档信息无效'
    )
  } else check(s.status === 'active' && s.archive === undefined, '沙盘状态无效')
}

export function validateStore(value: unknown): asserts value is CogniVeinStoreState {
  const state = value as CogniVeinStoreState
  check(
    state && time(state.updatedAt) && Array.isArray(state.sandboxes),
    '存储格式无效，已保留原始数据'
  )
  const ids = new Set<string>()
  for (const s of state.sandboxes) {
    validateDocument(s)
    check(!ids.has(s.id), '沙盘 ID 重复')
    ids.add(s.id)
  }
  check(state.activeSandboxId === null || ids.has(state.activeSandboxId), '当前沙盘不存在')
}

export function active(s: Sandbox) {
  check(s.status === 'active', '已归档的沙盘只读，请先派生新沙盘', 'conflict')
}

export function editable(s: Sandbox, b: BranchNode) {
  active(s)
  check(b.status === 'draft' || b.status === 'discussing', '仅草稿或讨论中的分叉可修改', 'conflict')
}

export function tick(s: Sandbox, b?: BranchNode) {
  const t = Math.max(Date.now(), s.updatedAt + 1, (b?.updatedAt ?? 0) + 1)
  if (b) b.updatedAt = t
  return (s.updatedAt = t)
}

export function createSandbox(input: Input<'cognivein.sandbox.create'>): Sandbox {
  const now = Date.now()
  const title = required(input.title, '沙盘标题')
  const goal = required(input.goal, '主线目标')
  return {
    schemaVersion: 1,
    id: id('sb'),
    title,
    goal,
    status: 'active',
    ...(input.mainBot?.trim() && { mainTarget: { botName: input.mainBot.trim() } }),
    tags: clean(input.tags),
    branches: [],
    createdAt: now,
    updatedAt: now,
    mainNodes: [{ id: id('n'), kind: 'goal', title, summary: goal, createdAt: now, updatedAt: now }]
  }
}

export function welcome(mainBot: string): CogniVeinStoreState {
  const now = Date.now()
  const t0 = now - 7_200_000
  const t1 = now - 5_400_000
  const t2 = now - 3_600_000
  const t3 = now - 1_800_000

  const syncConclusion =
    '采用按实体 ID 键控的 3-Way 文档合并策略：主线节点与分支节点按 id 增量合并，冲突时按 updatedAt 裁决，replies/workLog/artifacts 按 id 取并集，decision 优先保留已锁死印章，并通过 session.onReplace 杜绝写回回环。'
  const syncConstraints = [
    '禁止按数组下标合并 mainNodes 或 branches，避免并发增删导致错位',
    '所有编辑器写入统一经过 loft.document.session 防抖队列，单飞发送',
    '外部写入触发 onReplace 时只更新视图状态，不反向调用 session.change'
  ]
  const syncRejected = [
    '整份文档 Last-Write-Wins 覆盖：会直接丢弃侧边栏或 Worker 并行写入的回复与归档元数据',
    '引入第三方 CRDT 同步库：违反零构建、零外部依赖与单文件轻量化约束'
  ]
  const syncSeal = sealHash('b_sync_01', syncConclusion, syncConstraints)

  const canvasConclusion =
    '采用水平主线脊柱 + 上下交替 6 色 Bot 泳道的确定性布局算法：同泳道多分支通过区间碰撞检测自动分配子轨道，fork/merge 边使用 SVG 三次贝塞尔曲线并锚定合入菱形 ⤢，主题切换通过 --loft-* 变量与 loft.on("theme") 实时重绘。'
  const canvasConstraints = [
    '零外部 CDN / 零打包器，纯原生 TypeScript + SVG DOM 安全渲染（禁止不安全 innerHTML）',
    '所有主线节点与分支卡片包围盒必须严格零重叠，合入节点始终位于来源分支右侧',
    '明暗双主题均满足高对比度可读性，支持拖拽平移、滚轮缩放与一键适应居中'
  ]
  const canvasRejected = [
    '力导向物理模拟布局：每次打开位置漂移，破坏建筑制图般的稳定空间记忆',
    '纯纵向时间轴堆叠：多 Bot 并行深聊时无法直观呈现横向开分支与收敛合回的心智模型'
  ]
  const canvasSeal = sealHash('b_canvas_02', canvasConclusion, canvasConstraints)

  const s: Sandbox = {
    schemaVersion: 1,
    id: 'sb_cognivein_welcome_01',
    title: '智脉 CogniVein 多 Bot 协作引擎架构设计',
    goal: '在不污染主线上下文的前提下，建立像 Git 分支一样清晰的人机协作闭环：主线沉淀大方案与里程碑，横向分叉派给专长 Bot 带前情提要独立深聊，拍板锁死后一键合回主线并归档沉淀。',
    status: 'active',
    ...(mainBot?.trim() && {
      mainTarget: { botName: mainBot.trim(), chatTitle: '主线架构总指挥' }
    }),
    tags: ['架构设计', '人机协作', '本地优先', 'v0.2'],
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
          '确立 .cognivein.json 单一数据契约与标准化 RPC 接口，实现编辑器、侧边栏面板与后台 Worker 解耦协作。',
        createdAt: t1,
        updatedAt: t1,
        refs: ['docs/CONTRACT.md#3', 'src/protocol.ts']
      },
      {
        id: 'n_merge_03',
        kind: 'merge',
        title: '⤢ 合入：ID 级 3-Way 并发合并与防回环协议',
        summary: `已由 Sol6.2 深聊拍板并合回主线（印章 #${syncSeal}）：按实体 ID 执行 3-Way 合并，replies/workLog/artifacts 取并集，彻底杜绝并发写冲突与回环。`,
        mergedFromBranchId: 'b_sync_01',
        createdAt: t2,
        updatedAt: t2,
        refs: ['editor/sync.ts', 'src/graph.ts']
      },
      {
        id: 'n_mile_04',
        kind: 'milestone',
        title: '里程碑二：可视化分支执行实录与归档 Vault 验收',
        summary: '完成分支执行清单、产出物证据链、完整多轮对话抽屉与 Markdown 决策报告归档规范。',
        createdAt: t3,
        updatedAt: t3,
        refs: ['editor/main.ts', 'panel/views.ts']
      }
    ],
    branches: [],
    createdAt: t0,
    updatedAt: now
  }

  const b1: BranchNode = {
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
      messageId: 'msg_welcome_sync_01',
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
          '对比了 Last-Write-Wins、数组下标 diff 与实体 ID 3-Way 合并在并发新增分支和同步回复场景下的丢数风险。',
        evidence: 'docs/CONTRACT.md#3',
        actor: 'Sol6.2',
        timestamp: t1 + 420_000
      },
      {
        id: 'w_sync_02',
        kind: 'code',
        status: 'done',
        title: '实现 mergeDocuments 实体 ID 3-Way 合并与防回环队列',
        detail:
          '按 id 合并 mainNodes/branches，对 replies/workLog/artifacts 取并集，通过 onReplace 抑制反向 session.change。',
        evidence: 'editor/sync.ts + src/graph.ts',
        actor: 'Sol6.2',
        timestamp: t1 + 1_100_000
      },
      {
        id: 'w_sync_03',
        kind: 'test',
        status: 'done',
        title: '验证冲突重试（conflictNext）与损坏 JSON 容错恢复',
        detail: '模拟并发写入冲突、过期快照重放与残缺 JSON 文本，确认零覆盖、零回环、零白屏。',
        evidence: 'editor/sync.test.ts · 7/7 passed',
        actor: 'Sol6.2',
        timestamp: t2 - 240_000
      },
      {
        id: 'w_sync_04',
        kind: 'decision',
        status: 'done',
        title: `拍板锁死并合入主线节点 #${syncSeal}`,
        detail: '结论已压缩为 3 条硬约束合入主线，15 轮底层讨论完整保留在本分支实录中。',
        evidence: `seal #${syncSeal} → n_merge_03`,
        actor: '架构师',
        timestamp: t2
      }
    ],
    artifacts: [
      {
        id: 'a_sync_01',
        label: '3-Way 同步合并核心实现',
        kind: 'file',
        ref: 'editor/sync.ts',
        note: '包含 session 防抖与冲突恢复'
      },
      {
        id: 'a_sync_02',
        label: '并发合并与防回环测试集',
        kind: 'test',
        ref: 'editor/sync.test.ts',
        note: '7/7 用例全部通过'
      },
      {
        id: 'a_sync_03',
        label: 'Worker 文档状态机与合并契约',
        kind: 'file',
        ref: 'src/graph.ts',
        note: '单键 256 KiB 校验与只读锁保护'
      }
    ],
    replies: [
      {
        id: 'r_sync_01',
        author: '架构师',
        role: 'owner',
        source: 'manual',
        capturedAt: t1 + 240_000,
        content:
          '侧边栏点击「同步 Bot 回复」的同时，我可能在全屏画布拖节点或改标题。怎么确保双方都不会把对方的改动覆盖掉？'
      },
      {
        id: 'r_sync_02',
        author: 'Sol6.2',
        role: 'bot',
        source: 'bot-cli',
        capturedAt: t1 + 780_000,
        content:
          '建议严格以实体 id 为主键做 3-Way 合并：\n1. 先比对 outside/mine 相对 base 的增量，独立新增的节点和分支直接保留；\n2. 同 ID 字段冲突按 updatedAt 裁决，但 replies / workLog / artifacts 必须按 id 取并集，绝不丢记录；\n3. 已锁死 decision 具有最高保护优先级，防止旧标签页把锁死印章冲掉。'
      },
      {
        id: 'r_sync_03',
        author: '架构师',
        role: 'owner',
        source: 'manual',
        capturedAt: t1 + 1_320_000,
        content:
          '如果磁盘文件刚被外部编辑器写坏（半截 JSON），打开画布会不会直接白屏报错？另外 onReplace 会不会触发二次写回？'
      },
      {
        id: 'r_sync_04',
        author: 'Sol6.2',
        role: 'bot',
        source: 'bot-cli',
        capturedAt: t2 - 360_000,
        content:
          '已在 `decodeDocumentWithStatus` 加入容错恢复：空文件或损坏 JSON 会展示顶部提示条并载入安全模板，且绝不自动覆写原文件。`onReplace` 更新本地 `lastSerialized` 快照，只刷 UI 不调用 `session.change`，实测 0 次回环写回。'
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
  b1.contextBrief = compileContextBrief(s, b1)
  const welcomeV03 = buildStarterV03Seeds(now)
  b1.gateReport = structuredClone(welcomeV03.b_sync_01.gateReport)
  b1.strikeState = structuredClone(welcomeV03.b_sync_01.strikeState)
  s.branches.push(b1)

  const b2: BranchNode = {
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
      messageId: 'msg_welcome_canvas_02',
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
        title: '评估力导向图与确定性水平泳道布局的空间稳定性',
        detail:
          '力导向布局在增删节点时会导致整体坐标漂移；确定性上下交替泳道可保持稳定空间记忆，且合入菱形天然落在分支右侧。',
        evidence: '6 泳道 / 12 节点压测对比',
        actor: 'Helium',
        timestamp: t2 + 480_000
      },
      {
        id: 'w_canvas_02',
        kind: 'code',
        status: 'done',
        title: '实现区间碰撞子轨道排布与三次贝塞尔分叉/合入曲线',
        detail:
          '为每条 Bot 泳道引入 greedy interval packing 子轨道分配，卡片包围盒间保留 >= 36px 水平净距。',
        evidence: 'editor/layout.ts + editor/canvas.ts',
        actor: 'Helium',
        timestamp: t2 + 1_100_000
      },
      {
        id: 'w_canvas_03',
        kind: 'test',
        status: 'done',
        title: '完成 6 色泳道零重叠压力测试与明暗主题双端截图验收',
        detail:
          '全量成对包围盒碰撞检测 0 重叠，确认 --loft-* 主题切换实时重绘且零 innerHTML 注入。',
        evidence: 'editor/layout.test.ts · 5/5 passed',
        actor: 'Helium',
        timestamp: t3 - 240_000
      },
      {
        id: 'w_canvas_04',
        kind: 'decision',
        status: 'done',
        title: `拍板锁死画布布局方案 #${canvasSeal}（待合入主线）`,
        detail: '已锁定确定性泳道 + 纯 SVG DOM 方案，等待点击「一键合回主线」。',
        evidence: `seal #${canvasSeal}`,
        actor: '架构师',
        timestamp: t3 - 120_000
      }
    ],
    artifacts: [
      {
        id: 'a_canvas_01',
        label: '确定性 DAG 泳道布局引擎',
        kind: 'file',
        ref: 'editor/layout.ts',
        note: '支持子轨道碰撞避让与自动居中'
      },
      {
        id: 'a_canvas_02',
        label: '纯 SVG DOM 安全画布渲染器',
        kind: 'file',
        ref: 'editor/canvas.ts',
        note: '零 innerHTML + 建筑点阵网格'
      },
      {
        id: 'a_canvas_03',
        label: '6 泳道零重叠回归测试',
        kind: 'test',
        ref: 'editor/layout.test.ts',
        note: '覆盖 6 色泳道与空画布边界'
      }
    ],
    replies: [
      {
        id: 'r_canvas_01',
        author: '架构师',
        role: 'owner',
        source: 'manual',
        capturedAt: t2 + 300_000,
        content:
          '同一个 Bot 如果从主线同一节点连续拆出 2~3 条子分支，卡片会不会叠在一起？另外文字在 CJK 中英混排时会不会超出卡片右边界？'
      },
      {
        id: 'r_canvas_02',
        author: 'Helium',
        role: 'bot',
        source: 'bot-cli',
        capturedAt: t2 + 780_000,
        content:
          '主线居中水平延展，Bot 泳道按上下交替排布能显著降低纵向跨度；同泳道内引入区间碰撞子轨道（greedy interval packing），任意分支密度下都能严格保证卡片与曲线零重叠。文字渲染采用按东亚字符宽度加权的 `wrapSvgText` 断行器，超出自动省略。'
      },
      {
        id: 'r_canvas_03',
        author: '架构师',
        role: 'owner',
        source: 'manual',
        capturedAt: t2 + 1_200_000,
        content: '浅色和深色主题切换时的质感如何保证？我不想写死一套深色背景导致浅色模式突兀。'
      },
      {
        id: 'r_canvas_04',
        author: 'Helium',
        role: 'bot',
        source: 'bot-cli',
        capturedAt: t3 - 360_000,
        content:
          '全部卡片与抽屉面板优先消费 Agent Loft 的 `--loft-*` CSS 变量，并监听 `loft.on("theme")` 即时切换明暗两套 6 色泳道色板。背景采用随缩放比例联动的建筑制图点阵网格，在 Light 暖纸白与 Dark 深灰蓝下都有清晰的层次对比。'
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
  b2.contextBrief = compileContextBrief(s, b2)
  b2.gateReport = structuredClone(welcomeV03.b_canvas_02.gateReport)
  b2.strikeState = structuredClone(welcomeV03.b_canvas_02.strikeState)
  b2.auditBrief = structuredClone(welcomeV03.b_canvas_02.auditBrief)
  s.branches.push(b2)

  const b3: BranchNode = {
    id: 'b_archive_03',
    parentMainNodeId: 'n_mile_04',
    title: '归档 Vault 结构与 Markdown 决策报告规范',
    question:
      '沙盘完结归档后，Markdown 决策报告应沉淀哪些核心字段、工作清单与统计指标，才能兼顾轻量可读与「基于归档再开新沙盘」的复用能力？',
    assigneeBot: 'Carbon',
    laneColor: 'amber',
    status: 'discussing',
    contextBrief: '',
    dispatch: {
      mode: 'question',
      messageId: 'msg_welcome_archive_03',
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
        title: '盘点归档后高频检索维度（关键词 / 标签 / 参与 Bot / 印章）',
        detail: '验证了按多关键词 AND、标签与参与 Bot 联合过滤在 100+ 历史归档下的毫秒级检索体验。',
        evidence: 'panel/state.ts · searchArchivedSandboxes',
        actor: 'Carbon',
        timestamp: t3 + 360_000
      },
      {
        id: 'w_archive_02',
        kind: 'code',
        status: 'done',
        title: '实现 Markdown 报告导出（含执行工作清单与产出物清单）',
        detail:
          '导出的单文件 UTF-8 Markdown 既保留 5 项降噪指标与 8 位锁死印章，也附带每条分支的执行清单与产出证据，但不堆砌原始聊天噪声。',
        evidence: 'src/graph.ts · exportMarkdown',
        actor: 'Carbon',
        timestamp: t3 + 900_000
      },
      {
        id: 'w_archive_03',
        kind: 'note',
        status: 'in_progress',
        title: '敲定「从归档派生新沙盘」的最小上下文继承边界',
        detail:
          '正在确认派生新脉络时是否默认继承已锁死决策印章，同时剥离旧 chatId 与本地 filePath。',
        evidence: '待本轮深聊收敛后拍板',
        actor: 'Carbon',
        timestamp: now - 180_000
      }
    ],
    artifacts: [
      {
        id: 'a_archive_01',
        label: '归档检索与降噪统计纯函数',
        kind: 'file',
        ref: 'panel/state.ts',
        note: '覆盖关键词/标签/Bot 三维筛选'
      },
      {
        id: 'a_archive_02',
        label: '侧边栏归档库只读回看视图',
        kind: 'file',
        ref: 'panel/views.ts',
        note: '支持一键另存 Markdown 与派生续篇'
      }
    ],
    replies: [
      {
        id: 'r_archive_01',
        author: '架构师',
        role: 'owner',
        source: 'manual',
        capturedAt: t3 + 180_000,
        content:
          '归档报告如果把 30 轮对话原文全贴进去会太臃肿，但只贴一句结论又看不出分支具体做了哪些调研和产出，怎么平衡？'
      },
      {
        id: 'r_archive_02',
        author: 'Carbon',
        role: 'bot',
        source: 'bot-cli',
        capturedAt: t3 + 720_000,
        content:
          '建议采用「三层信息密度」结构：\n- 顶层：5 项降噪指标 + 主线演进时间线；\n- 中层：每条分支附带 8 位印章 `#sealHash`、拍板结论、关键约束与已排除方案；\n- 证据层：紧凑列出该分支的「执行工作清单」与「关联产出物（文件/测试/PR）」，原始多轮对话留在 `.cognivein.json` 中按需点开，不污染报告正文。'
      },
      {
        id: 'r_archive_03',
        author: '架构师',
        role: 'owner',
        source: 'manual',
        capturedAt: now - 420_000,
        content:
          '这个分层很清晰！再确认下：从归档库点「派生新脉络」时，会不会误把消息发到上一期已经关闭的 Bot 聊天里？'
      },
      {
        id: 'r_archive_04',
        author: 'Carbon',
        role: 'bot',
        source: 'bot-cli',
        capturedAt: now - 180_000,
        content:
          '完全不会：`forkFromArchive` 会深度克隆历史主线和已锁死结论，同时强制清除所有分支的 `dispatch`（chatId/messageId）、旧 `filePath` 和 `mainTarget.chatId`，确保新沙盘只继承知识沉淀、绝不误触旧会话。确认无异议后即可拍板锁死。'
      }
    ],
    createdAt: t3 + 90_000,
    updatedAt: now - 120_000
  }
  b3.contextBrief = compileContextBrief(s, b3)
  b3.gateReport = structuredClone(welcomeV03.b_archive_03.gateReport)
  b3.strikeState = structuredClone(welcomeV03.b_archive_03.strikeState)
  s.branches.push(b3)

  return { activeSandboxId: s.id, sandboxes: [s], updatedAt: s.updatedAt }
}

const LEGACY_STARTER_SANDBOX_ID = 'sb_cognivein_starter_01'

interface StarterV03Seed {
  gateReport: GateReport
  strikeState: BranchStrikeState
  auditBrief?: AuditBriefRecord
}

function buildStarterV03Seeds(anchor: number): Record<string, StarterV03Seed> {
  const t2 = anchor - 3_600_000
  const t3 = anchor - 1_800_000
  const makePassChecks = (checkedAt: number) =>
    (
      [
        {
          id: 'oxlint' as const,
          label: 'Oxlint',
          status: 'pass' as const,
          durationMs: 42,
          summary: '0 error(s), 0 warning(s)',
          violationCount: 0
        },
        {
          id: 'typecheck' as const,
          label: 'TypeScript',
          status: 'pass' as const,
          durationMs: 185,
          summary: 'tsc --noEmit passed (0 errors)',
          violationCount: 0
        },
        {
          id: 'anti_gaming' as const,
          label: 'Anti-Gaming',
          status: 'pass' as const,
          durationMs: 6,
          summary: 'No test skips, weakened assertions, or new suppressions detected',
          violationCount: 0
        },
        {
          id: 'comment_noise' as const,
          label: 'Comment Noise',
          status: 'pass' as const,
          durationMs: 4,
          summary: 'No leftover debug markers or noisy AI narration',
          violationCount: 0
        },
        {
          id: 'path_hygiene' as const,
          label: 'Path Hygiene',
          status: 'pass' as const,
          durationMs: 2,
          summary: 'Zero hardcoded home paths, secrets, or forbidden artifacts',
          violationCount: 0
        },
        {
          id: 'arch_boundaries' as const,
          label: 'Arch Boundaries',
          status: 'pass' as const,
          durationMs: 9,
          summary: 'All isolated frame, offline safety, and pinned-base boundaries intact',
          violationCount: 0
        },
        {
          id: 'oxfmt' as const,
          label: 'Oxfmt',
          status: 'skip' as const,
          durationMs: 1,
          summary: 'Optional formatter skipped',
          violationCount: 0,
          skippedReason: 'Optional check'
        }
      ] as GateReport['checks']
    ).map((c) => ({ ...c, durationMs: checkedAt > 0 ? c.durationMs : 1 }))

  return {
    b_sync_01: {
      gateReport: {
        version: '0.3',
        status: 'pass',
        oxlintStatus: 'pass',
        riskLevel: 'low',
        reviewTrack: 'oracle_direct',
        riskReasons: [],
        targetPath: '.',
        baseRef: 'main',
        commitSha: '46780030',
        changedFilesCount: 3,
        durationMs: 249,
        checkedAt: t2 - 180_000,
        checks: makePassChecks(t2 - 180_000),
        violations: [],
        totalViolations: 0
      },
      strikeState: {
        count: 0,
        phase: 'ok',
        lastUpdatedAt: t2 - 180_000,
        history: []
      }
    },
    b_canvas_02: {
      gateReport: {
        version: '0.3',
        status: 'pass',
        oxlintStatus: 'pass',
        riskLevel: 'high',
        reviewTrack: 'cold_start_blind',
        riskReasons: ['Touches isolated frame layout & rendering surface'],
        targetPath: '.',
        baseRef: 'main',
        commitSha: '2649a2bb',
        changedFilesCount: 4,
        durationMs: 268,
        checkedAt: t3 - 180_000,
        checks: makePassChecks(t3 - 180_000),
        violations: [],
        totalViolations: 0
      },
      strikeState: {
        count: 0,
        phase: 'ok',
        lastUpdatedAt: t3 - 180_000,
        history: []
      },
      auditBrief: {
        generatedAt: t3 - 150_000,
        commitSha: '2649a2bb',
        baseRef: 'main',
        riskLevel: 'high',
        reviewTrack: 'cold_start_blind',
        authorBot: 'Helium',
        authorDispatchId: 'msg_starter_canvas_02',
        verifierStatus: 'pending',
        briefMarkdown:
          [
            '# AUDIT_INDEX · 宽屏 SVG 贝塞尔布局与 6 色 Bot 泳道算法',
            '- **Pinned Commit**: `2649a2bb`\n- **Base Ref**: `main`\n- **Author Bot**: `Helium`\n- **Risk Level**: `high`\n- **Review Track**: `cold_start_blind`',
            '## Changed Files\n\n- `editor/layout.ts`\n- `editor/canvas.ts`\n- `editor/layout.test.ts`',
            '## 0-Token Gate Summary\n\n| Check | Status | Violations | Duration | Summary |\n| --- | --- | ---: | ---: | --- |\n| `oxlint` | `pass` | 0 | 42ms | 0 error(s), 0 warning(s) |\n| `typecheck` | `pass` | 0 | 185ms | tsc --noEmit passed (0 errors) |\n| `arch_boundaries` | `pass` | 0 | 9ms | All isolated frame, offline safety, and pinned-base boundaries intact |',
            '## Mandatory Verification Commands\n\n- `node bin/cognivein-gate.mjs check --repo . --json`\n- `agent-loft plugin validate . --json`\n- `agent-loft plugin test . --json`'
          ].join('\n\n') + '\n',
        mandatoryCommands: [
          'node bin/cognivein-gate.mjs check --repo . --json',
          'agent-loft plugin validate . --json',
          'agent-loft plugin test . --json'
        ]
      }
    },
    b_archive_03: {
      gateReport: {
        version: '0.3',
        status: 'pass',
        oxlintStatus: 'pass',
        riskLevel: 'low',
        reviewTrack: 'oracle_direct',
        riskReasons: [],
        targetPath: '.',
        baseRef: 'main',
        commitSha: '9c10d4e2',
        changedFilesCount: 2,
        durationMs: 215,
        checkedAt: anchor - 150_000,
        checks: makePassChecks(anchor - 150_000),
        violations: [],
        totalViolations: 0
      },
      strikeState: {
        count: 0,
        phase: 'ok',
        lastUpdatedAt: anchor - 150_000,
        history: []
      }
    }
  }
}

interface StarterBranchBackfill {
  workLog: BranchWorkItem[]
  artifacts: BranchArtifact[]
  replies: BranchReply[]
  builtinReplyIds: ReadonlySet<string>
}

function buildStarterBranchBackfill(
  anchor: number,
  syncSeal: string,
  canvasSeal: string
): Record<string, StarterBranchBackfill> {
  const t1 = anchor - 5_400_000
  const t2 = anchor - 3_600_000
  const t3 = anchor - 1_800_000
  return {
    b_sync_01: {
      builtinReplyIds: new Set(['r_sync_01', 'r_sync_02', 'r_sync_03', 'r_sync_04']),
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
          source: 'manual',
          capturedAt: t1 + 240_000,
          content:
            '侧边栏点击「同步回复」的同时，我可能在全屏画布拖节点或改标题。怎么确保双方都不会把对方的改动覆盖掉？'
        },
        {
          id: 'r_sync_02',
          author: 'Sol6.2',
          role: 'bot',
          source: 'bot-cli',
          capturedAt: t1 + 900_000,
          content:
            '建议严格以实体 id 为主键做 3-Way 合并：\n1. 先比对 outside/mine 相对 base 的增量，双方独立新增的主线节点与分支直接保留；\n2. 同 ID 冲突按 updatedAt 较新者裁决，但 `replies`、`workLog`、`artifacts` 必须按 id 取并集；\n3. 已拍板的 `decision` 锁死印章优先保留，绝不因旧标签页延迟写入被清空。'
        },
        {
          id: 'r_sync_03',
          author: '架构师',
          role: 'owner',
          source: 'manual',
          capturedAt: t2 - 540_000,
          content:
            '如果磁盘文件刚被外部工具写坏（空文件或半截 JSON），打开画布会不会直接白屏报错？另外 `onReplace` 会不会触发写回死循环？'
        },
        {
          id: 'r_sync_04',
          author: 'Sol6.2',
          role: 'bot',
          source: 'bot-cli',
          capturedAt: t2 - 360_000,
          content:
            '已在 `decodeDocumentWithStatus` 加入容错恢复：遇到损坏 JSON 时仅在顶部提示并载入安全模板，不覆盖原文件。收到 `session.onReplace` 时同步刷新 `lastSerialized` 并仅重绘 UI，实测外部替换后 `host.edits.length === 0`，彻底杜绝回环。'
        }
      ]
    },
    b_canvas_02: {
      builtinReplyIds: new Set(['r_canvas_01', 'r_canvas_02', 'r_canvas_03', 'r_canvas_04']),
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
          source: 'manual',
          capturedAt: t2 + 300_000,
          content:
            '同一个 Bot 从同一主线节点连续拆出 2~3 条子分支时，卡片会不会叠在一起？中文标题和长路径在卡片里怎么避免被裁切？'
        },
        {
          id: 'r_canvas_02',
          author: 'Helium',
          role: 'bot',
          source: 'bot-cli',
          capturedAt: t2 + 780_000,
          content:
            '主线居中水平延展，Bot 泳道按上下交替排布能显著降低纵向跨度；同泳道内引入区间碰撞子轨道（greedy interval packing），任意分支密度下都能严格保证卡片与曲线零重叠。文字层使用 `wrapSvgText` 按 CJK 字符宽度精确折行与省略。'
        },
        {
          id: 'r_canvas_03',
          author: '架构师',
          role: 'owner',
          source: 'manual',
          capturedAt: t2 + 1_140_000,
          content:
            '浅色模式和深色模式都要保持克制的高级感，切换主题时画布上的泳道色板能实时跟着变吗？'
        },
        {
          id: 'r_canvas_04',
          author: 'Helium',
          role: 'bot',
          source: 'bot-cli',
          capturedAt: t3 - 360_000,
          content:
            '完全实时同步：背景采用随平移缩放联动的建筑制图点阵，所有卡片、徽章与抽屉优先消费 `--loft-*` 变量并监听 `loft.on("theme")` 即时切换 Light/Dark 两套 6 色泳道色板，已做无头浏览器双主题截图核验。'
        }
      ]
    },
    b_archive_03: {
      builtinReplyIds: new Set(['r_archive_01', 'r_archive_02', 'r_archive_03', 'r_archive_04']),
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
          timestamp: anchor - 180_000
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
          source: 'manual',
          capturedAt: t3 + 180_000,
          content:
            '归档报告如果把 20 轮对话全贴进去会很臃肿，但如果只有一句总结，回头复盘时又看不到当时做了哪些实验和测试，怎么拿捏信息密度？'
        },
        {
          id: 'r_archive_02',
          author: 'Carbon',
          role: 'bot',
          source: 'bot-cli',
          capturedAt: t3 + 720_000,
          content:
            '建议归档报告采用三段分层结构：\n1. 顶部元数据与 5 项降噪统计（主线/分支/合入/锁死/沉淀回复数）；\n2. 主线脉络摘要；\n3. 每条分支附上紧凑的「执行工作清单 & 产出物」+ 8 位印章决策卡，原始多轮深聊留在 `.cognivein.json` 供随时点开。'
        },
        {
          id: 'r_archive_03',
          author: '架构师',
          role: 'owner',
          source: 'manual',
          capturedAt: anchor - 420_000,
          content:
            '如果下个月基于这份归档点击「派生新脉络」，会不会误把新消息发回旧的已关闭 Bot 会话里？'
        },
        {
          id: 'r_archive_04',
          author: 'Carbon',
          role: 'bot',
          source: 'bot-cli',
          capturedAt: anchor - 180_000,
          content:
            '不会：`forkFromArchive` 会深度拷贝历史主线和锁死印章作为新脉络的起点知识，但会彻底清空所有 `dispatch`（chatId/messageId）、旧 `filePath` 和 `mainTarget.chatId`。确认这个边界后我就可以整理最终约束供您拍板。'
        }
      ]
    }
  }
}

/**
 * Pure deterministic upgrade helper for legacy 0.1.0 and 0.2.x `sb_cognivein_starter_01` sandboxes.
 * Independently checks each built-in starter branch for:
 *  1) empty workLog & artifacts (0.1.0 backfill), and
 *  2) missing v0.3.0 gateReport / strikeState / demo auditBrief (0.1.0 & 0.2.x backfill),
 * preserving all user edits and any non-starter sandboxes untouched.
 */
export function migrateLegacyStarterSandbox(sandbox: Sandbox): Sandbox {
  if (!sandbox || sandbox.id !== LEGACY_STARTER_SANDBOX_ID) return sandbox
  const syncBranch = sandbox.branches.find((b) => b.id === 'b_sync_01')
  const canvasBranch = sandbox.branches.find((b) => b.id === 'b_canvas_02')
  const anchor = sandbox.updatedAt > 7_200_000 ? sandbox.updatedAt : 1766899200000
  const seeds = buildStarterBranchBackfill(
    anchor,
    syncBranch?.decision?.sealHash || '46780030',
    canvasBranch?.decision?.sealHash || '2649a2bb'
  )
  const v03Seeds = buildStarterV03Seeds(anchor)
  let changed = false
  const nextBranches = sandbox.branches.map((branch) => {
    const seed = seeds[branch.id]
    const v03Seed = v03Seeds[branch.id]
    if (!seed && !v03Seed) return branch

    const hadExistingGateOrStrike = Boolean(branch.gateReport || branch.strikeState)
    const needsWorkBackfill = Boolean(
      seed && (branch.workLog?.length ?? 0) === 0 && (branch.artifacts?.length ?? 0) === 0
    )
    const needsGateBackfill = Boolean(v03Seed && !branch.gateReport)
    const needsStrikeBackfill = Boolean(v03Seed && !branch.strikeState)
    const needsAuditBackfill = Boolean(
      v03Seed?.auditBrief && !branch.auditBrief && !hadExistingGateOrStrike
    )

    if (!needsWorkBackfill && !needsGateBackfill && !needsStrikeBackfill && !needsAuditBackfill) {
      return branch
    }
    changed = true
    const next = structuredClone(branch)
    if (needsWorkBackfill && seed) {
      const existingReplyIds = new Set(branch.replies.map((r) => r.id))
      const missingSeedReplies = seed.replies.filter((r) => !existingReplyIds.has(r.id))
      next.workLog = structuredClone(seed.workLog)
      next.artifacts = structuredClone(seed.artifacts)
      next.replies = [
        ...structuredClone(branch.replies),
        ...structuredClone(missingSeedReplies)
      ].sort((a, b) => a.capturedAt - b.capturedAt || a.id.localeCompare(b.id))
    }
    if (needsGateBackfill && v03Seed) {
      next.gateReport = structuredClone(v03Seed.gateReport)
    }
    if (needsStrikeBackfill && v03Seed) {
      next.strikeState = structuredClone(v03Seed.strikeState)
    }
    if (needsAuditBackfill && v03Seed?.auditBrief) {
      next.auditBrief = structuredClone(v03Seed.auditBrief)
    }
    return next
  })
  if (!changed) return sandbox
  return {
    ...structuredClone(sandbox),
    branches: nextBranches
  }
}

export function addNode(s: Sandbox, input: Omit<Input<'cognivein.main.addNode'>, 'sandboxId'>) {
  active(s)
  check(input.kind === 'milestone' || input.kind === 'note', '只能添加里程碑或笔记')
  const title = required(input.title, '主线节点标题')
  check(typeof input.summary === 'string', '节点摘要无效')
  const now = tick(s)
  const node: MainNode = {
    id: id('n'),
    title,
    kind: input.kind,
    summary: input.summary.trim(),
    createdAt: now,
    updatedAt: now,
    ...(input.refs && { refs: clean(input.refs) })
  }
  s.mainNodes.push(node)
  return node
}

type Brief = Pick<BranchNode, 'parentMainNodeId' | 'title' | 'question' | 'assigneeBot'>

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

export function compileContextBrief(s: Sandbox, input: Brief, maxChars = DEFAULT_MAX_BRIEF_CHARS) {
  const index = s.mainNodes.findIndex((n) => n.id === input.parentMainNodeId)
  check(index >= 0, '分叉父节点不存在')
  const titleText = required(input.title, '分叉标题')
  const questionText = required(input.question, '分叉问题')
  const assigneeText = required(input.assigneeBot, '负责 Bot')
  const timelineLines = s.mainNodes
    .slice(0, index + 1)
    .map((n, i) => `${i + 1}. ${line(n.title)}：${line(n.summary)}`)
  const lockedBranches = s.branches.filter(
    (b) => (b.status === 'locked' || b.status === 'merged') && Boolean(b.decision)
  )
  const formatDecision = (b: BranchNode, maxConclusionChars?: number) => {
    const d = b.decision!
    const prefix = `${line(b.title)}（#${d.sealHash}）：`
    const constraintsSuffix = d.constraints.length
      ? `；约束：${d.constraints.map(line).join('、')}`
      : ''
    const rawConclusion = line(d.conclusion)
    const conclusion =
      maxConclusionChars !== undefined && rawConclusion.length > maxConclusionChars
        ? truncateCodePoints(rawConclusion, Math.max(16, maxConclusionChars))
        : rawConclusion
    return `${prefix}${conclusion}${constraintsSuffix}`
  }
  const decisionLines = lockedBranches.map((b) => formatDecision(b))
  const fullGoalLine = `${s.title}：${s.goal}`
  const assemble = (goalLine: string, timelineStr: string, decisionsList: string[]) =>
    [
      `# 【智脉分叉任务】${titleText}`,
      '## 主线目标（Main Goal）',
      goalLine,
      '## 前情提要（Mainline Timeline up to Fork Point）',
      timelineStr,
      '## 已拍板锁定的前置结论（Locked Decisions）',
      bullets(decisionsList),
      '## 本分叉需深聊的具体问题（Branch Question）',
      questionText,
      '## 协作约定',
      `请 ${assigneeText} 只聚焦本分叉议题，遵守已锁定的结论。最后给出明确建议、关键约束和方案取舍，供拍板并合回主线。`
    ].join('\n\n')

  const full = assemble(fullGoalLine, timelineLines.join('\n'), decisionLines)
  const cap =
    Number.isFinite(maxChars) && maxChars > 0 ? Math.floor(maxChars) : DEFAULT_MAX_BRIEF_CHARS
  if (full.length <= cap) return full

  // Direct low-level helper calls with tiny caps (e.g. maxChars=1) return a safe bounded prefix.
  if (cap < 256) {
    return truncateCodePoints(full, cap)
  }

  // Priority 1: Always preserve Branch Question + Collaboration Rules + Locked Constraints FIRST!
  const minimalDecisions = lockedBranches.map((b) => formatDecision(b, 80))
  const minGoalLine = truncateCodePoints(fullGoalLine, 80)
  const mandatoryFrame = assemble(minGoalLine, '', minimalDecisions)
  if (mandatoryFrame.length > cap) {
    check(
      false,
      `分叉问题、锁定约束与协作约定超过前情提要上限（${cap} 字符），无法安全截断，请精简分叉问题或前置约束后重试`,
      'too_large'
    )
  }

  // Priority 2: Reserve the fork-point node (most recent timeline anchor) BEFORE expanding goal
  // or conclusions, so a large Main Goal never crowds out the fork-point marker.
  const forkRaw = timelineLines[timelineLines.length - 1] ?? ''
  const roomAfterMandatory = Math.max(0, cap - mandatoryFrame.length)
  const reservedForkLen = forkRaw ? Math.min(forkRaw.length, Math.min(800, roomAfterMandatory)) : 0
  const reservedForkLine = reservedForkLen > 0 ? truncateCodePoints(forkRaw, reservedForkLen) : ''

  const overheadWithoutContent = assemble('', '', []).length
  const totalContentBudget = Math.max(0, cap - overheadWithoutContent)

  // Expand Main Goal ONLY from remaining room after mandatory fields + reserved fork-point
  const maxGoalShare = Math.min(
    fullGoalLine.length,
    2_400,
    Math.max(80, Math.floor(totalContentBudget * 0.25))
  )
  let goalStr = minGoalLine
  const roomAfterFork = Math.max(
    0,
    cap - assemble(goalStr, reservedForkLine, minimalDecisions).length
  )
  if (maxGoalShare > goalStr.length && roomAfterFork > 0) {
    const candidateGoal = truncateCodePoints(
      fullGoalLine,
      Math.min(maxGoalShare, goalStr.length + roomAfterFork)
    )
    if (assemble(candidateGoal, reservedForkLine, minimalDecisions).length <= cap) {
      goalStr = candidateGoal
    }
  }

  // Decisions: keep ALL locked constraints verbatim; expand conclusions from remaining room
  const decisionsJoinLen = (list: string[]) => bullets(list).length
  const remainingAfterGoalAndFork = Math.max(
    0,
    cap - assemble(goalStr, reservedForkLine, []).length
  )
  const extraTimelineRaw = Math.max(0, timelineLines.join('\n').length - reservedForkLine.length)
  const extraTimelineReserve = Math.min(
    extraTimelineRaw,
    Math.floor(Math.max(0, remainingAfterGoalAndFork - decisionsJoinLen(minimalDecisions)) * 0.5)
  )
  const decisionBudget = Math.max(
    decisionsJoinLen(minimalDecisions),
    remainingAfterGoalAndFork - extraTimelineReserve
  )
  let compactDecisions = decisionLines
  if (decisionsJoinLen(compactDecisions) > decisionBudget && lockedBranches.length > 0) {
    const fixedDecisionParts = lockedBranches.reduce((sum, b) => {
      const d = b.decision!
      const pLen = `${line(b.title)}（#${d.sealHash}）：`.length
      const cLen = d.constraints.length ? `；约束：${d.constraints.map(line).join('、')}`.length : 0
      return sum + pLen + cLen + 3
    }, 0)
    const conclusionRoom = Math.max(lockedBranches.length * 16, decisionBudget - fixedDecisionParts)
    const perConclusionMax = Math.max(
      16,
      Math.floor(conclusionRoom / Math.max(1, lockedBranches.length))
    )
    compactDecisions = lockedBranches.map((b) => formatDecision(b, perConclusionMax))
    if (decisionsJoinLen(compactDecisions) > decisionBudget) {
      compactDecisions = minimalDecisions
    }
  }

  // Dynamic redistribution: give ALL remaining budget to recent-first timeline (always keeping fork-point!)
  const remainingForTimeline = Math.max(0, cap - assemble(goalStr, '', compactDecisions).length)
  const buildRecentTimeline = (budget: number): string => {
    if (timelineLines.length === 0 || budget <= 0) return ''
    const perNodeMax = Math.max(120, Math.min(600, Math.floor(budget * 0.45)))
    const forkLine = truncateCodePoints(
      timelineLines[timelineLines.length - 1],
      Math.min(budget, Math.max(reservedForkLine.length, perNodeMax, 240))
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
    return keptReversed.join('\n')
  }

  let compactTimeline = buildRecentTimeline(remainingForTimeline)
  let compact = assemble(goalStr, compactTimeline, compactDecisions)

  // If goal can be expanded into any leftover room without exceeding cap, keep as much goal as fits
  if (goalStr.length < fullGoalLine.length && compact.length < cap) {
    const extraRoom = cap - compact.length
    const expandedGoal = truncateCodePoints(
      fullGoalLine,
      Math.min(fullGoalLine.length, goalStr.length + extraRoom)
    )
    const candidate = assemble(expandedGoal, compactTimeline, compactDecisions)
    if (candidate.length <= cap) {
      goalStr = expandedGoal
      compact = candidate
    }
  }

  // Final strict budget enforcement: trim goal or timeline, NEVER question/lockedConstraints/rules
  if (compact.length > cap) {
    const excess = compact.length - cap
    if (goalStr.length > 80) {
      goalStr = truncateCodePoints(goalStr, Math.max(80, goalStr.length - excess))
      compact = assemble(goalStr, compactTimeline, compactDecisions)
    }
  }
  if (compact.length > cap) {
    const tlBudget = Math.max(0, cap - assemble(goalStr, '', compactDecisions).length)
    compactTimeline = buildRecentTimeline(tlBudget)
    compact = assemble(goalStr, compactTimeline, compactDecisions)
  }
  return compact
}

export function forkBranch(s: Sandbox, input: Omit<Input<'cognivein.branch.fork'>, 'sandboxId'>) {
  active(s)
  const compiled = compileContextBrief(s, input)
  const laneColor = input.laneColor ?? colors[s.branches.length % colors.length]
  check(colors.includes(laneColor), '分叉颜色无效')
  const now = tick(s)
  const branch: BranchNode = {
    id: id('b'),
    parentMainNodeId: input.parentMainNodeId,
    title: input.title.trim(),
    question: input.question.trim(),
    assigneeBot: input.assigneeBot.trim(),
    laneColor,
    status: 'draft',
    contextBrief: input.customBrief?.trim() || compiled,
    replies: [],
    createdAt: now,
    updatedAt: now
  }
  s.branches.push(branch)
  return branch
}

export function addReply(
  s: Sandbox,
  b: BranchNode,
  author: string,
  content: string,
  source: BranchReply['source'],
  role?: BranchReply['role']
) {
  editable(s, b)
  author = required(author, '回复人')
  content = required(content, '回复内容')
  if (role !== undefined) check((replyRoles as readonly string[]).includes(role), '回复角色无效')
  if (source === 'bot-cli' && b.replies.some((r) => r.source === source && r.content === content))
    return false
  const last = b.replies[b.replies.length - 1]
  if (last && last.content === content && last.author === author && last.source === source)
    return false
  const reply: BranchReply = {
    id: id('r'),
    author,
    content,
    capturedAt: tick(s, b),
    source,
    ...(role && { role })
  }
  b.replies.push(reply)
  b.status = 'discussing'
  return true
}

export function recordWorkMilestone(
  s: Sandbox,
  b: BranchNode,
  input: {
    kind: BranchWorkKind
    status: BranchWorkStatus
    title: string
    detail?: string
    evidence?: string
    actor: string
  }
): BranchWorkItem {
  check(workKinds.includes(input.kind), '工作项类型无效')
  check(workStatuses.includes(input.status), '工作项状态无效')
  const title = required(input.title, '工作项标题')
  const actor = required(input.actor, '执行人')
  const detail = input.detail?.trim()
  const evidence = input.evidence?.trim()
  const workItem: BranchWorkItem = {
    id: id('w'),
    kind: input.kind,
    status: input.status,
    title,
    ...(detail && { detail }),
    ...(evidence && { evidence }),
    actor,
    timestamp: tick(s, b)
  }
  b.workLog ??= []
  b.workLog.push(workItem)
  return workItem
}

export function addWorkItem(
  s: Sandbox,
  b: BranchNode,
  input: Omit<Input<'cognivein.branch.addWorkItem'>, 'sandboxId' | 'branchId'>
): BranchWorkItem {
  editable(s, b)
  return recordWorkMilestone(s, b, {
    kind: input.kind,
    status: input.status,
    title: input.title,
    detail: input.detail,
    evidence: input.evidence,
    actor: input.actor?.trim() || '我'
  })
}

export function toggleWorkItem(
  s: Sandbox,
  b: BranchNode,
  workItemId: string,
  status: BranchWorkStatus
): BranchWorkItem {
  editable(s, b)
  check(workStatuses.includes(status), '工作项状态无效')
  const item = b.workLog?.find((w) => w.id === workItemId)
  check(item, '找不到指定工作项')
  item.status = status
  item.timestamp = tick(s, b)
  return item
}

export function addArtifact(
  s: Sandbox,
  b: BranchNode,
  input: Omit<Input<'cognivein.branch.addArtifact'>, 'sandboxId' | 'branchId'>
): BranchArtifact {
  editable(s, b)
  check(artifactKinds.includes(input.kind), '产出物类型无效')
  const label = required(input.label, '产出物名称')
  const ref = required(input.ref, '产出物路径或引用')
  const note = input.note?.trim()
  const artifact: BranchArtifact = {
    id: id('a'),
    label,
    kind: input.kind,
    ref,
    ...(note && { note })
  }
  b.artifacts ??= []
  b.artifacts.push(artifact)
  tick(s, b)
  return artifact
}

// FNV-1a over a UTF-8 JSON tuple keeps field and list boundaries unambiguous.
export function sealHash(branchId: string, conclusion: string, constraints: string[]) {
  let hash = 0x811c9dc5
  for (const byte of new TextEncoder().encode(
    JSON.stringify([branchId, conclusion, constraints])
  )) {
    hash = Math.imul(hash ^ byte, 0x01000193)
  }
  return (hash >>> 0).toString(16).padStart(8, '0')
}

function assertNotStrikeHalted(b: BranchNode) {
  if (b.strikeState?.phase === 'strike_3_halted') {
    const reason =
      b.strikeState.haltedReason ||
      '分支已触发 3-Strike 熔断，禁止拍板锁死或合回主线，请先人工排查并重置熔断。'
    throw Object.assign(new Error(reason), { code: 'STRIKE_3_HALTED' })
  }
}

export function lockBranch(
  s: Sandbox,
  b: BranchNode,
  input: Omit<Input<'cognivein.branch.lock'>, 'branchId' | 'sandboxId'>
) {
  editable(s, b)
  assertNotStrikeHalted(b)
  const conclusion = required(input.conclusion, '拍板结论')
  const constraints = clean(input.constraints)
  const rejectedOptions = clean(input.rejectedOptions)
  const lockedBy = input.lockedBy?.trim() || '我'
  const seal = sealHash(b.id, conclusion, constraints)
  b.decision = {
    conclusion,
    constraints,
    rejectedOptions,
    lockedBy,
    lockedAt: tick(s, b),
    sealHash: seal
  }
  b.status = 'locked'
  recordWorkMilestone(s, b, {
    kind: 'decision',
    status: 'done',
    title: `拍板锁死 #${seal}`,
    detail: line(conclusion).slice(0, 120),
    evidence: `seal #${seal}`,
    actor: lockedBy
  })
}

export function reopenBranch(s: Sandbox, b: BranchNode) {
  active(s)
  check(b.status === 'locked', '仅已锁定且尚未合回的分叉可重新讨论', 'conflict')
  delete b.decision
  b.status = 'discussing'
  tick(s, b)
}

export function compileMergeDigest(b: BranchNode) {
  const d = b.decision
  check(d && (b.status === 'locked' || b.status === 'merged'), '请先拍板锁定分叉', 'conflict')
  return [
    `## ⤢ 智脉结论合入：${b.title}`,
    `- 负责 Bot：${b.assigneeBot} · 锁死印章：#${d.sealHash}\n- 原始议题：${b.question}`,
    '### 拍板结论',
    d.conclusion,
    '### 关键约束',
    bullets(d.constraints),
    '### 已排除方案',
    bullets(d.rejectedOptions),
    '> （本结论已由智脉压缩沉淀，原始多轮讨论保留在分支归档中，无需拉回主线上下文。）'
  ].join('\n\n')
}

export function mergeBranch(s: Sandbox, b: BranchNode) {
  active(s)
  assertNotStrikeHalted(b)
  check(b.status === 'locked' && b.decision, '只能合回已锁定且尚未合回的分叉', 'conflict')
  const digest = compileMergeDigest(b)
  const now = tick(s, b)
  const mergeNode: MainNode = {
    id: id('n'),
    kind: 'merge',
    title: `合回 · ${b.title}`,
    summary: b.decision.conclusion,
    mergedFromBranchId: b.id,
    createdAt: now,
    updatedAt: now
  }
  s.mainNodes.push(mergeNode)
  b.status = 'merged'
  b.mergedMainNodeId = mergeNode.id
  recordWorkMilestone(s, b, {
    kind: 'decision',
    status: 'done',
    title: '结论合入主线节点',
    detail: `已生成主线合入节点「${mergeNode.title}」`,
    evidence: `${mergeNode.id} · #${b.decision.sealHash}`,
    actor: b.decision.lockedBy
  })
  return { mergeNode, digest }
}

function stats(s: Sandbox): SandboxArchiveMeta['stats'] {
  return {
    mainNodeCount: s.mainNodes.length,
    branchCount: s.branches.length,
    mergedBranchCount: s.branches.filter((b) => b.status === 'merged').length,
    lockedDecisionCount: s.branches.filter((b) => b.decision).length,
    distilledRepliesCount: s.branches.reduce((total, b) => total + b.replies.length, 0)
  }
}

export function archiveSandbox(
  s: Sandbox,
  input: Omit<Input<'cognivein.sandbox.archive'>, 'sandboxId'>
) {
  active(s)
  const tags = clean(input.tags ?? s.tags)
  s.archive = {
    archiveSummary: input.archiveSummary?.trim() || s.goal,
    tags,
    stats: stats(s),
    archivedAt: tick(s)
  }
  s.tags = [...tags]
  s.status = 'archived'
}

export function forkFromArchive(s: Sandbox, title: string, goal?: string): Sandbox {
  check(s.status === 'archived', '只能从已归档沙盘派生', 'conflict')
  // IDs are scoped to a sandbox. Retain historical links and seals but never reuse a live chat or file.
  const copy = structuredClone(s)
  delete copy.archive
  delete copy.filePath
  copy.status = 'active'
  copy.id = id('sb')
  copy.title = required(title, '新沙盘标题')
  copy.goal = goal?.trim() || s.goal
  copy.createdAt = tick(copy)
  const root = copy.mainNodes[0]
  root.title = copy.title
  root.summary = copy.goal
  root.updatedAt = copy.updatedAt
  for (const b of copy.branches) {
    delete b.dispatch
    delete b.gateReport
    delete b.strikeState
    delete b.auditBrief
  }
  if (copy.mainTarget) copy.mainTarget = { botName: copy.mainTarget.botName }
  return copy
}

export function exportMarkdown(s: Sandbox) {
  const a = s.archive
  const counts = a?.stats ?? stats(s)
  const parts = [`# 智脉决策报告 · ${s.title}`, '## 主线目标', s.goal]
  if (a)
    parts.push('## 项目归档', a.archiveSummary, `归档时间：${new Date(a.archivedAt).toISOString()}`)
  const tags = a?.tags ?? s.tags
  if (tags.length) parts.push(`标签：${tags.join(' · ')}`)
  parts.push(
    `主线节点 ${counts.mainNodeCount} · 分叉 ${counts.branchCount} · 已合回 ${counts.mergedBranchCount} · 已拍板 ${counts.lockedDecisionCount} · 已提炼回复 ${counts.distilledRepliesCount}`,
    '## 主线时间线'
  )
  for (const [index, node] of s.mainNodes.entries()) {
    parts.push(`### ${index + 1}. ${node.title}`, node.summary)
    if (node.refs?.length) parts.push(bullets(node.refs))
  }
  parts.push('## 分叉与决策')
  const labels = {
    draft: '草稿',
    discussing: '讨论中',
    locked: '已拍板',
    merged: '已合回',
    abandoned: '已放弃'
  }
  const workKindLabels: Record<BranchWorkKind, string> = {
    research: '调研',
    code: '代码',
    test: '测试',
    decision: '决策',
    note: '记录'
  }
  const workStatusMarks: Record<BranchWorkStatus, string> = {
    done: '✓',
    in_progress: '●',
    blocked: '!'
  }
  const artifactKindLabels: Record<BranchArtifactKind, string> = {
    file: '文件',
    pr: 'PR',
    commit: '提交',
    test: '测试',
    doc: '文档',
    link: '链接'
  }
  for (const b of s.branches) {
    parts.push(`### ${b.title}（${labels[b.status]}）`, `${b.assigneeBot} · ${b.question}`)
    if (b.workLog?.length || b.artifacts?.length) {
      const workLines: string[] = []
      if (b.workLog?.length) {
        workLines.push(
          ...b.workLog.map(
            (w) =>
              `- [${workStatusMarks[w.status]}] **${workKindLabels[w.kind]}** ${w.title}` +
              (w.evidence ? ` (\`${w.evidence}\`)` : '') +
              (w.detail ? ` — ${line(w.detail)}` : '')
          )
        )
      }
      if (b.artifacts?.length) {
        workLines.push(
          ...b.artifacts.map(
            (art) =>
              `- 产出 · [${artifactKindLabels[art.kind]}] **${art.label}**：\`${art.ref}\`` +
              (art.note ? `（${line(art.note)}）` : '')
          )
        )
      }
      parts.push('#### 执行工作清单 & 产出物', workLines.join('\n'))
    }
    const d = b.decision
    if (d)
      parts.push(
        `**拍板结论** · #${d.sealHash} · ${d.lockedBy} · ${new Date(d.lockedAt).toISOString()}`,
        d.conclusion,
        '#### 关键约束',
        bullets(d.constraints),
        '#### 已排除方案',
        bullets(d.rejectedOptions)
      )
  }
  return parts.join('\n\n') + '\n'
}

export const exportArchiveMarkdown = exportMarkdown

export function counts(state: CogniVeinStoreState): Updated {
  const selected = state.sandboxes.find((s) => s.id === state.activeSandboxId)
  const branches = selected?.status === 'active' ? selected.branches : []
  return {
    activeSandboxId: state.activeSandboxId,
    activeBranches: branches.filter((b) => b.status === 'draft' || b.status === 'discussing')
      .length,
    lockedPendingMerge: branches.filter((b) => b.status === 'locked').length,
    archivedCount: state.sandboxes.filter((s) => s.status === 'archived').length,
    updatedAt: state.updatedAt,
    gateFailedBranches: branches.filter(
      (b) => b.gateReport?.status === 'fail' || b.gateReport?.status === 'blocked'
    ).length,
    haltedBranches: branches.filter((b) => b.strikeState?.phase === 'strike_3_halted').length,
    pendingBlindAudits: branches.filter(
      (b) =>
        b.auditBrief?.verifierStatus === 'pending' || b.auditBrief?.verifierStatus === 'dispatched'
    ).length
  }
}

function mergeById<T extends { id: string; updatedAt: number }>(
  base: T[],
  outside: T[],
  mine: T[],
  conflict: (newer: T, older: T) => T
): T[] {
  const originals = new Map(base.map((item) => [item.id, item]))
  const items = new Map(outside.map((item) => [item.id, item]))
  for (const local of mine) {
    const remote = items.get(local.id)
    const old = originals.get(local.id)
    if (!remote || same(remote, old)) items.set(local.id, local)
    else if (!same(local, old) && !same(local, remote)) {
      items.set(
        local.id,
        local.updatedAt > remote.updatedAt ? conflict(local, remote) : conflict(remote, local)
      )
    }
  }
  return [...items.values()]
}

function combineBranches(newer: BranchNode, older: BranchNode): BranchNode {
  const replies = new Map(older.replies.map((r) => [r.id, r]))
  for (const r of newer.replies) replies.set(r.id, r)
  const result: BranchNode = {
    ...newer,
    replies: [...replies.values()].sort((a, b) => a.capturedAt - b.capturedAt)
  }
  if (older.workLog?.length || newer.workLog?.length) {
    const work = new Map((older.workLog ?? []).map((w) => [w.id, w]))
    for (const w of newer.workLog ?? []) {
      const prev = work.get(w.id)
      if (!prev || w.timestamp >= prev.timestamp) work.set(w.id, w)
    }
    result.workLog = [...work.values()].sort((a, b) => a.timestamp - b.timestamp)
  }
  if (older.artifacts?.length || newer.artifacts?.length) {
    const arts = new Map((older.artifacts ?? []).map((a) => [a.id, a]))
    for (const a of newer.artifacts ?? []) arts.set(a.id, a)
    result.artifacts = [...arts.values()]
  }
  if (!newer.decision && older.decision) {
    result.decision = older.decision
    result.status = older.status
    if (older.mergedMainNodeId) result.mergedMainNodeId = older.mergedMainNodeId
  }
  if (!newer.dispatch && older.dispatch) result.dispatch = older.dispatch
  if (result.workspacePath === undefined && older.workspacePath !== undefined) {
    result.workspacePath = older.workspacePath
  }
  if (older.gateReport && newer.gateReport) {
    result.gateReport =
      older.gateReport.checkedAt > newer.gateReport.checkedAt ? older.gateReport : newer.gateReport
  } else if (!newer.gateReport && older.gateReport) {
    result.gateReport = older.gateReport
  }
  if (older.strikeState && newer.strikeState) {
    const primary =
      older.strikeState.lastUpdatedAt > newer.strikeState.lastUpdatedAt
        ? older.strikeState
        : newer.strikeState
    const secondary = primary === older.strikeState ? newer.strikeState : older.strikeState
    const historyMap = new Map<string, BranchStrikeState['history'][number]>()
    for (const ev of secondary.history) historyMap.set(`${ev.strike}:${ev.at}`, ev)
    for (const ev of primary.history) historyMap.set(`${ev.strike}:${ev.at}`, ev)
    const history = [...historyMap.values()].sort((a, b) => a.at - b.at || a.strike - b.strike)
    const explicitNewerReset =
      primary.phase === 'ok' && primary.lastUpdatedAt > secondary.lastUpdatedAt
    if (secondary.phase === 'strike_3_halted' && !explicitNewerReset) {
      result.strikeState = {
        ...secondary,
        lastUpdatedAt: Math.max(primary.lastUpdatedAt, secondary.lastUpdatedAt),
        history
      }
    } else {
      result.strikeState = {
        ...primary,
        history
      }
    }
  } else if (!newer.strikeState && older.strikeState) {
    result.strikeState = older.strikeState
  }
  if (older.auditBrief && newer.auditBrief) {
    const primary =
      older.auditBrief.generatedAt > newer.auditBrief.generatedAt
        ? older.auditBrief
        : newer.auditBrief
    const secondary = primary === older.auditBrief ? newer.auditBrief : older.auditBrief
    const isVerdict = (st: VerifierStatus) => st === 'passed' || st === 'changes_requested'
    const isPending = (st: VerifierStatus) => st === 'pending' || st === 'dispatched'
    const sameCommit = (primary.commitSha ?? '') === (secondary.commitSha ?? '')
    if (sameCommit && isVerdict(secondary.verifierStatus) && isPending(primary.verifierStatus)) {
      result.auditBrief = {
        ...primary,
        verifierStatus: secondary.verifierStatus,
        ...(secondary.verifierBot ? { verifierBot: secondary.verifierBot } : {}),
        ...(secondary.verifierDispatchId
          ? { verifierDispatchId: secondary.verifierDispatchId }
          : {})
      }
    } else {
      result.auditBrief = primary
    }
  } else if (!newer.auditBrief && older.auditBrief) {
    result.auditBrief = older.auditBrief
  }
  return result
}

// History is append-only. With no common snapshot on first sync, compare timestamps
// and give ties to the existing store (outside), never to a stale open tab.
export function mergeDocuments(
  base: Sandbox | undefined,
  outside: Sandbox,
  mine: Sandbox
): Sandbox {
  check(outside.id === mine.id && (!base || base.id === mine.id), '不同沙盘不能合并', 'conflict')
  const doc = { ...outside }
  for (const key of [
    'title',
    'goal',
    'mainTarget',
    'tags',
    'archive',
    'status',
    'filePath'
  ] as const) {
    if (base && same(mine[key], base[key])) continue
    if ((base && same(outside[key], base[key])) || mine.updatedAt > outside.updatedAt) {
      if (mine[key] === undefined) delete doc[key]
      else Object.assign(doc, { [key]: mine[key] })
    }
  }
  doc.updatedAt = Math.max(mine.updatedAt, outside.updatedAt)
  doc.mainNodes = mergeById(base?.mainNodes ?? [], outside.mainNodes, mine.mainNodes, (n) => n)
  doc.branches = mergeById(base?.branches ?? [], outside.branches, mine.branches, combineBranches)
  return structuredClone(doc)
}

export function syncDocument(
  saved: Sandbox,
  incoming: Sandbox,
  base?: Sandbox,
  mergeWithBase?: (outside: Sandbox, mine: Sandbox) => Sandbox
) {
  if (same(saved, incoming)) return saved
  active(saved)
  // Protect host-owned trust fields (dispatch, gateReport, strikeState, auditBrief) from untrusted editor document syncs.
  const savedBranchById = new Map(saved.branches.map((b) => [b.id, b]))
  const haltedBranchIds = new Set(
    saved.branches.filter((b) => b.strikeState?.phase === 'strike_3_halted').map((b) => b.id)
  )
  // Reject any incoming attempt to lock, merge, or add merge main nodes for strike_3_halted branches BEFORE merge
  for (const incBranch of incoming.branches) {
    if (!haltedBranchIds.has(incBranch.id)) continue
    const hostBranch = savedBranchById.get(incBranch.id)!
    const addedDecision = !hostBranch.decision && Boolean(incBranch.decision)
    const promotedToLockedOrMerged =
      hostBranch.status !== incBranch.status &&
      (incBranch.status === 'locked' || incBranch.status === 'merged')
    const addedMergeRef = !hostBranch.mergedMainNodeId && Boolean(incBranch.mergedMainNodeId)
    if (addedDecision || promotedToLockedOrMerged || addedMergeRef) {
      check(
        false,
        '分支已触发 3-Strike 熔断，禁止通过文件同步拍板锁死或合回主线',
        'STRIKE_3_HALTED'
      )
    }
  }
  const savedMergeNodeIds = new Set(
    saved.mainNodes.filter((n) => n.kind === 'merge').map((n) => n.id)
  )
  for (const incNode of incoming.mainNodes) {
    if (
      incNode.kind === 'merge' &&
      !savedMergeNodeIds.has(incNode.id) &&
      incNode.mergedFromBranchId &&
      haltedBranchIds.has(incNode.mergedFromBranchId)
    ) {
      check(false, '分支已触发 3-Strike 熔断，禁止通过文件同步插入主线合入节点', 'STRIKE_3_HALTED')
    }
  }

  const sanitizedIncoming = structuredClone(incoming)
  for (const incBranch of sanitizedIncoming.branches) {
    const hostBranch = savedBranchById.get(incBranch.id)
    if (hostBranch) {
      if (hostBranch.dispatch) incBranch.dispatch = structuredClone(hostBranch.dispatch)
      else delete incBranch.dispatch
      if (hostBranch.gateReport) incBranch.gateReport = structuredClone(hostBranch.gateReport)
      else delete incBranch.gateReport
      if (hostBranch.strikeState) incBranch.strikeState = structuredClone(hostBranch.strikeState)
      else delete incBranch.strikeState
      if (hostBranch.auditBrief) incBranch.auditBrief = structuredClone(hostBranch.auditBrief)
      else delete incBranch.auditBrief
    } else {
      // Newly added branch via editor document cannot forge host dispatch/gate/strike/audit trust metadata
      delete incBranch.dispatch
      delete incBranch.gateReport
      delete incBranch.strikeState
      delete incBranch.auditBrief
    }
  }
  if (same(saved, sanitizedIncoming)) return saved
  // Delayed retries can predate the last response we returned to this tab.
  // They are not edits based on that response, even when the store hasn't moved.
  const ancestor = base && sanitizedIncoming.updatedAt >= base.updatedAt ? base : undefined
  const merged = mergeWithBase
    ? mergeWithBase(saved, sanitizedIncoming)
    : mergeDocuments(ancestor, saved, sanitizedIncoming)
  const branches = new Map(merged.branches.map((b) => [b.id, b]))
  const nodes = new Map(merged.mainNodes.map((n) => [n.id, n]))
  for (const b of saved.branches) {
    const next = branches.get(b.id)!
    // Ensure host-authoritative trust fields always survive 3-way merge intact
    if (b.dispatch) next.dispatch = structuredClone(b.dispatch)
    else delete next.dispatch
    if (b.gateReport) next.gateReport = structuredClone(b.gateReport)
    else delete next.gateReport
    if (b.strikeState) next.strikeState = structuredClone(b.strikeState)
    else delete next.strikeState
    if (b.auditBrief) next.auditBrief = structuredClone(b.auditBrief)
    else delete next.auditBrief

    // Invalidate stale gateReport & auditBrief whenever workspacePath is rebound via syncDoc
    if ((b.workspacePath ?? '') !== (next.workspacePath ?? '')) {
      delete next.gateReport
      delete next.auditBrief
    }

    // Invalidate stale auditBrief whenever assigneeBot changes via syncDoc
    if (b.assigneeBot.trim().toLowerCase() !== next.assigneeBot.trim().toLowerCase()) {
      delete next.auditBrief
    }

    // Re-verify post-merge that strike_3_halted branches never gained decision/locked/merged state
    if (b.strikeState?.phase === 'strike_3_halted') {
      const addedDecision = !b.decision && Boolean(next.decision)
      const promoted =
        b.status !== next.status && (next.status === 'locked' || next.status === 'merged')
      const addedMergeRef = !b.mergedMainNodeId && Boolean(next.mergedMainNodeId)
      if (addedDecision || promoted || addedMergeRef) {
        check(
          false,
          '分支已触发 3-Strike 熔断，禁止通过文件同步拍板锁死或合回主线',
          'STRIKE_3_HALTED'
        )
      }
    }

    if (b.decision || b.status === 'abandoned') {
      check(same(b, next), '不能通过文件同步修改已锁定、合回或放弃的分叉', 'conflict')
    }
    if (b.dispatch) {
      check(
        next.assigneeBot === b.assigneeBot &&
          next.dispatch?.chatId === b.dispatch.chatId &&
          next.dispatch?.messageId === b.dispatch.messageId,
        '不能通过同步更换派发目标',
        'conflict'
      )
    }
    // Never resurrect the old seal from a tab that predates an explicit reopen.
    if (!b.decision && next.decision && next.decision.lockedAt < b.updatedAt) {
      check(false, '拍板信息已过期，请重新同步', 'conflict')
    }
  }
  for (const n of saved.mainNodes) {
    if (n.kind === 'merge') check(same(n, nodes.get(n.id)), '合回节点不可修改', 'conflict')
  }
  for (const n of merged.mainNodes) {
    if (
      n.kind === 'merge' &&
      !savedMergeNodeIds.has(n.id) &&
      n.mergedFromBranchId &&
      haltedBranchIds.has(n.mergedFromBranchId)
    ) {
      check(false, '分支已触发 3-Strike 熔断，禁止通过文件同步插入主线合入节点', 'STRIKE_3_HALTED')
    }
  }
  validateDocument(merged)
  return merged
}

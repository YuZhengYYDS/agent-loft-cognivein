/**
 * CogniVein (智脉) Sidebar Panel — Comprehensive unit, geometry, protocol & XSS safety tests.
 * Executed via: `agent-loft plugin test . --json`
 */

import { assert, describe, test } from 'agent-loft/testing'
import { mountSidebarPanel } from './main.ts'
import { computeMiniGraphLayout, renderMiniGraphSvg } from './mini-graph.ts'
import {
  applyHydration,
  applyStoreUpdate,
  computeSandboxCompressionStats,
  computeSandboxGateHealth,
  computeVaultCompressionStats,
  createInitialState,
  deriveBranchGateSummary,
  extractArchiveFacets,
  filterBranches,
  formatGateStrikeBadge,
  formatRelativeTime,
  formatReviewTrackBadge,
  getActiveSandboxes,
  getEligibleBlindReviewBots,
  getForkCounts,
  getLiveMissionSandboxes,
  getManualActiveSandboxes,
  isLiveMissionSandbox,
  isSelfApprovalCandidate,
  parseMultilineList,
  parseTagList,
  searchArchivedSandboxes
} from './state.ts'
import { PANEL_STYLE_ID, PANEL_STYLES } from './styles.ts'
import type {
  AuditBriefRecord,
  BotInfo,
  BranchNode,
  BranchStrikeState,
  CogniVeinSandbox,
  CogniVeinStoreState,
  CogniVeinUpdatedEvent,
  GateReport,
  PanelHostBridge,
  RepairDispatchMode,
  SaveAsRequest,
  ThemeScheme,
  VerifyVerdict
} from './types.ts'

/* -------------------------------------------------------------------------- */
/*  Test Fixtures                                                             */
/* -------------------------------------------------------------------------- */

const BASE_TIME = 1_760_000_000_000

function createSampleBots(): BotInfo[] {
  return [
    { name: 'neon4', agent: 'gemini', purpose: '主线总指挥', chatsCount: 3 },
    { name: 'Sol6.2', agent: 'claude', purpose: '后端与协议设计', chatsCount: 5 },
    { name: 'Helium', agent: 'gemini', purpose: '可视化与架构设计', chatsCount: 2 }
  ]
}

function createSampleActiveSandbox(overrides?: Partial<CogniVeinSandbox>): CogniVeinSandbox {
  return {
    schemaVersion: 1,
    id: 'sb_active_1',
    title: '智脉插件架构主线',
    goal: '打造主线清晰、横向分叉深聊、拍板锁死合入的协作沙盘',
    status: 'active',
    mainTarget: { botName: 'neon4', chatTitle: '主线规划室' },
    tags: ['plugin', 'architecture'],
    mainNodes: [
      {
        id: 'n_goal',
        kind: 'goal',
        title: '确立 v1.0 冻结协议',
        summary: '完成数据结构、RPC 协议与四分支文件边界',
        createdAt: BASE_TIME,
        updatedAt: BASE_TIME
      },
      {
        id: 'n_m1',
        kind: 'milestone',
        title: '完成存储与图算法核心',
        summary: '实现确定性 mergeDocuments 与印章哈希',
        createdAt: BASE_TIME + 10_000,
        updatedAt: BASE_TIME + 10_000
      },
      {
        id: 'n_merge_1',
        kind: 'merge',
        title: '合入：RPC 边界方案',
        summary: '采用单一 plugin.request 协议与 cognivein.updated 推送',
        mergedFromBranchId: 'b_merged',
        createdAt: BASE_TIME + 40_000,
        updatedAt: BASE_TIME + 40_000
      }
    ],
    branches: [
      {
        id: 'b_merged',
        parentMainNodeId: 'n_goal',
        mergedMainNodeId: 'n_merge_1',
        title: 'RPC 协议边界深聊',
        question: 'Worker 与 Panel 之间是否采用单一 RPC 协议？',
        assigneeBot: 'Sol6.2',
        laneColor: 'teal',
        status: 'merged',
        contextBrief: '# 【智脉分叉任务】RPC 协议边界深聊',
        dispatch: {
          mode: 'handoff',
          chatId: 'chat_rpc',
          chatTitle: 'RPC 协议深聊',
          dispatchedAt: BASE_TIME + 5_000,
          lastSyncedAt: BASE_TIME + 20_000
        },
        replies: [
          {
            id: 'r_1',
            author: 'Sol6.2',
            content: '建议统一走 loft.plugin.request + cognivein.updated 推送',
            capturedAt: BASE_TIME + 18_000,
            source: 'bot-cli'
          }
        ],
        decision: {
          conclusion: '全部操作走 19 个规范 RPC，状态变更广播 cognivein.updated',
          constraints: ['严禁绕过 Worker 写文件', '面板保存自身草稿状态'],
          rejectedOptions: ['轮询 storage.get'],
          lockedBy: '用户',
          lockedAt: BASE_TIME + 30_000,
          sealHash: 'a1b2c3d4'
        },
        createdAt: BASE_TIME + 4_000,
        updatedAt: BASE_TIME + 40_000
      },
      {
        id: 'b_locked',
        parentMainNodeId: 'n_m1',
        title: '侧边栏迷你图布局',
        question: '如何在 320px 宽度内避免分支标签与连线重叠？',
        assigneeBot: 'Helium',
        laneColor: 'indigo',
        status: 'locked',
        contextBrief: '# 【智脉分叉任务】侧边栏迷你图布局',
        replies: [
          {
            id: 'r_2',
            author: 'Helium',
            content: '每个主线与分叉独占一行 y 坐标，贝塞尔曲线垂直连接',
            capturedAt: BASE_TIME + 45_000,
            source: 'bot-cli'
          },
          {
            id: 'r_3',
            author: '用户',
            content: '确认该方案在 320px 下零横向滚动',
            capturedAt: BASE_TIME + 46_000,
            source: 'manual'
          }
        ],
        decision: {
          conclusion: '行式确定性泳道布局 + 自适应列宽，保证零水平溢出',
          constraints: ['SVG viewBox 固定 336px 宽', '禁止使用 innerHTML'],
          rejectedOptions: ['力导向图'],
          lockedBy: '用户',
          lockedAt: BASE_TIME + 50_000,
          sealHash: 'e5f60718'
        },
        createdAt: BASE_TIME + 25_000,
        updatedAt: BASE_TIME + 50_000
      },
      {
        id: 'b_discussing',
        parentMainNodeId: 'n_m1',
        title: '归档库全文检索策略',
        question: '是否支持多关键词 AND、标签与 Bot 联合筛选？',
        assigneeBot: 'Sol6.2',
        laneColor: 'emerald',
        status: 'discussing',
        contextBrief: '# 【智脉分叉任务】归档库全文检索策略',
        dispatch: {
          mode: 'question',
          chatId: 'chat_search',
          chatTitle: '检索策略',
          dispatchedAt: BASE_TIME + 55_000
        },
        replies: [],
        createdAt: BASE_TIME + 52_000,
        updatedAt: BASE_TIME + 55_000
      },
      {
        id: 'b_draft',
        parentMainNodeId: 'n_goal',
        title: '暗色主题微调草稿',
        question: '对比六色泳道在暗色/浅色主题下的可读性',
        assigneeBot: 'Helium',
        laneColor: 'amber',
        status: 'draft',
        contextBrief: '',
        replies: [],
        createdAt: BASE_TIME + 60_000,
        updatedAt: BASE_TIME + 60_000
      },
      {
        id: 'b_abandoned',
        parentMainNodeId: 'n_goal',
        title: '已放弃的旧方案',
        question: '使用外链 CDN 图标库',
        assigneeBot: 'neon4',
        laneColor: 'rose',
        status: 'abandoned',
        contextBrief: '',
        replies: [],
        createdAt: BASE_TIME + 2_000,
        updatedAt: BASE_TIME + 3_000
      }
    ],
    createdAt: BASE_TIME,
    updatedAt: BASE_TIME + 60_000,
    ...overrides
  }
}

function createSampleArchivedSandboxes(): CogniVeinSandbox[] {
  return [
    {
      schemaVersion: 1,
      id: 'sb_arch_pay',
      title: '支付幂等网关改造',
      goal: '消除分布式扣款重复提交风险',
      status: 'archived',
      mainTarget: { botName: 'neon4' },
      tags: ['payment', 'redis'],
      mainNodes: [
        {
          id: 'n_pay_1',
          kind: 'goal',
          title: '幂等网关改造目标',
          summary: '保证 99.99% 扣款幂等一致',
          createdAt: BASE_TIME - 500_000,
          updatedAt: BASE_TIME - 500_000
        },
        {
          id: 'n_pay_2',
          kind: 'merge',
          title: '合入：Redis Token + 数据库唯一键双保险',
          summary: '采用两阶段幂等令牌与唯一索引兜底',
          mergedFromBranchId: 'b_pay_1',
          createdAt: BASE_TIME - 400_000,
          updatedAt: BASE_TIME - 400_000
        }
      ],
      branches: [
        {
          id: 'b_pay_1',
          parentMainNodeId: 'n_pay_1',
          mergedMainNodeId: 'n_pay_2',
          title: 'Redis 锁超时降级',
          question: 'Redis 抖动时如何保证不丢单不重单？',
          assigneeBot: 'Sol6.2',
          laneColor: 'teal',
          status: 'merged',
          contextBrief: '前情提要：支付系统高并发扣款',
          replies: [
            {
              id: 'rp_1',
              author: 'Sol6.2',
              content: '主库唯一键作为最终防线，Redis 作为前置限流缓存',
              capturedAt: BASE_TIME - 450_000,
              source: 'bot-cli'
            },
            {
              id: 'rp_2',
              author: 'Sol6.2',
              content: 'TTL 设为 30s 并携带幂等追踪 ID',
              capturedAt: BASE_TIME - 440_000,
              source: 'bot-cli'
            },
            {
              id: 'rp_3',
              author: '用户',
              content: '同意双保险方案',
              capturedAt: BASE_TIME - 430_000,
              source: 'manual'
            }
          ],
          decision: {
            conclusion: '采用 Redis Token + MySQL 唯一索引双保险方案',
            constraints: ['Redis 不可用时平滑降级到 DB 唯一约束'],
            rejectedOptions: ['纯内存幂等表'],
            lockedBy: '用户',
            lockedAt: BASE_TIME - 420_000,
            sealHash: '99887766'
          },
          createdAt: BASE_TIME - 480_000,
          updatedAt: BASE_TIME - 400_000
        }
      ],
      archive: {
        archivedAt: BASE_TIME - 300_000,
        archiveSummary: '完成支付幂等双保险架构设计并上线零重复扣款',
        tags: ['fintech', 'redis'],
        stats: {
          mainNodeCount: 2,
          branchCount: 1,
          mergedBranchCount: 1,
          lockedDecisionCount: 1,
          distilledRepliesCount: 3
        }
      },
      createdAt: BASE_TIME - 500_000,
      updatedAt: BASE_TIME - 300_000
    },
    {
      schemaVersion: 1,
      id: 'sb_arch_ui',
      title: '可视化编辑器设计规范',
      goal: '统一 Studio Loft 暗色与浅色视觉 Token',
      status: 'archived',
      mainTarget: { botName: 'Helium' },
      tags: ['design', 'studio-loft'],
      mainNodes: [
        {
          id: 'n_ui_1',
          kind: 'goal',
          title: '设计 Token 统一',
          summary: '全部使用 --loft-* 变量',
          createdAt: BASE_TIME - 200_000,
          updatedAt: BASE_TIME - 200_000
        }
      ],
      branches: [
        {
          id: 'b_ui_1',
          parentMainNodeId: 'n_ui_1',
          title: '高对比色板评估',
          question: '六色泳道在亮色模式下如何保持 AAA 对比度？',
          assigneeBot: 'Helium',
          laneColor: 'violet',
          status: 'locked',
          contextBrief: '前情提要：Studio Loft 规范',
          replies: [
            {
              id: 'ru_1',
              author: 'Helium',
              content: '亮色模式使用 600-700 阶色值，暗色模式使用 300-400 阶色值',
              capturedAt: BASE_TIME - 180_000,
              source: 'bot-cli'
            }
          ],
          decision: {
            conclusion: '分主题映射六色泳道变量，严禁硬编码背景与前景色',
            constraints: ['遵循 WCAG AA+'],
            rejectedOptions: ['固定霓虹配色'],
            lockedBy: '用户',
            lockedAt: BASE_TIME - 150_000,
            sealHash: 'ccddeeff'
          },
          createdAt: BASE_TIME - 190_000,
          updatedAt: BASE_TIME - 150_000
        }
      ],
      archive: {
        archivedAt: BASE_TIME - 100_000,
        archiveSummary: '产出 Studio Loft 亮暗双主题变量映射规范',
        tags: ['theme'],
        stats: {
          mainNodeCount: 1,
          branchCount: 1,
          mergedBranchCount: 0,
          lockedDecisionCount: 1,
          distilledRepliesCount: 1
        }
      },
      createdAt: BASE_TIME - 200_000,
      updatedAt: BASE_TIME - 100_000
    }
  ]
}

/* -------------------------------------------------------------------------- */
/*  Strict Fake DOM (Traps & forbids ANY innerHTML assignment for XSS safety) */
/* -------------------------------------------------------------------------- */

class FakeElement {
  readonly tagName: string
  readonly namespaceURI: string | null
  readonly ownerDocument: FakeDocument
  parentNode: FakeElement | null = null
  childNodes: FakeElement[] = []
  attributes = new Map<string, string>()
  listeners = new Map<string, ((evt: unknown) => void)[]>()
  style: Record<string, string> = {}
  value = ''
  checked = false
  disabled = false
  selected = false
  type = ''
  placeholder = ''
  title = ''
  private _textContent = ''

  constructor(doc: FakeDocument, tagName: string, namespaceURI: string | null = null) {
    this.ownerDocument = doc
    this.tagName = tagName.toLowerCase()
    this.namespaceURI = namespaceURI
  }

  get innerHTML(): string {
    return ''
  }

  set innerHTML(_val: string) {
    this.ownerDocument.innerHtmlWriteCount += 1
    throw new Error(`XSS SAFETY VIOLATION: innerHTML assignment forbidden on <${this.tagName}>`)
  }

  get id(): string {
    return this.attributes.get('id') ?? ''
  }

  set id(v: string) {
    this.attributes.set('id', v)
  }

  get className(): string {
    return this.attributes.get('class') ?? ''
  }

  set className(v: string) {
    this.attributes.set('class', v)
  }

  get firstChild(): FakeElement | null {
    return this.childNodes[0] ?? null
  }

  get textContent(): string {
    if (this.childNodes.length === 0) return this._textContent
    return this._textContent + this.childNodes.map((c) => c.textContent).join('')
  }

  set textContent(v: string) {
    this._textContent = String(v ?? '')
    this.childNodes = []
  }

  setAttribute(name: string, val: string): void {
    this.attributes.set(name, String(val))
  }

  getAttribute(name: string): string | null {
    return this.attributes.get(name) ?? null
  }

  appendChild(child: FakeElement): FakeElement {
    child.parentNode = this
    this.childNodes.push(child)
    if (this.tagName === 'select' && child.tagName === 'option' && child.selected) {
      this.value = child.value
    }
    return child
  }

  removeChild(child: FakeElement): FakeElement {
    const idx = this.childNodes.indexOf(child)
    if (idx >= 0) {
      this.childNodes.splice(idx, 1)
      child.parentNode = null
    }
    return child
  }

  addEventListener(event: string, fn: (evt: unknown) => void): void {
    const list = this.listeners.get(event) ?? []
    list.push(fn)
    this.listeners.set(event, list)
  }

  dispatch(event: string, extra?: Record<string, unknown>): void {
    const list = this.listeners.get(event) ?? []
    const evtObj = {
      preventDefault() {},
      stopPropagation() {},
      target: this,
      ...extra
    }
    for (const fn of list) {
      fn(evtObj)
    }
  }

  click(): void {
    if (this.disabled) return
    this.dispatch('click')
  }

  focus(): void {
    this.ownerDocument.activeElement = this
  }

  findAll(predicate: (el: FakeElement) => boolean): FakeElement[] {
    const out: FakeElement[] = []
    const walk = (node: FakeElement) => {
      if (predicate(node)) out.push(node)
      for (const child of node.childNodes) walk(child)
    }
    walk(this)
    return out
  }

  findByTestId(testId: string): FakeElement | null {
    return this.findAll((n) => n.getAttribute('data-testid') === testId)[0] ?? null
  }

  scrollTop = 0
  scrollHeight = 0
  clientHeight = 0

  querySelector(selector: string): FakeElement | null {
    const attrMatch = selector.match(/^\[([^=\]]+)="([^"]*)"\]$/)
    if (attrMatch) {
      const [, attr, val] = attrMatch
      return this.findAll((n) => n.getAttribute(attr) === val)[0] ?? null
    }
    const classMatch = selector.match(/^\.([a-zA-Z0-9_-]+)$/)
    if (classMatch) {
      const cls = classMatch[1]
      return this.findAll((n) => n.className.split(/\s+/).includes(cls))[0] ?? null
    }
    return null
  }
}

class FakeDocument {
  innerHtmlWriteCount = 0
  activeElement: FakeElement | null = null
  visibilityState: 'visible' | 'hidden' = 'visible'
  private readonly docListeners = new Map<string, Array<(evt: unknown) => void>>()
  readonly documentElement: FakeElement
  readonly head: FakeElement
  readonly body: FakeElement

  constructor(initialTheme: ThemeScheme = 'dark') {
    this.documentElement = new FakeElement(this, 'html')
    this.documentElement.className = initialTheme
    this.head = new FakeElement(this, 'head')
    this.body = new FakeElement(this, 'body')
    this.documentElement.appendChild(this.head)
    this.documentElement.appendChild(this.body)
  }

  addEventListener(event: string, fn: (evt: unknown) => void): void {
    const list = this.docListeners.get(event) ?? []
    list.push(fn)
    this.docListeners.set(event, list)
  }

  removeEventListener(event: string, fn: (evt: unknown) => void): void {
    const list = this.docListeners.get(event)
    if (!list) return
    const idx = list.indexOf(fn)
    if (idx >= 0) list.splice(idx, 1)
  }

  dispatchEvent(event: string): void {
    const list = this.docListeners.get(event)
    if (!list) return
    for (const fn of list.slice()) {
      fn({ type: event })
    }
  }

  listenerCount(event: string): number {
    return (this.docListeners.get(event) ?? []).length
  }

  createElement(tag: string): FakeElement {
    return new FakeElement(this, tag, null)
  }

  createElementNS(ns: string, tag: string): FakeElement {
    return new FakeElement(this, tag, ns)
  }

  getElementById(id: string): FakeElement | null {
    return this.documentElement.findAll((n) => n.id === id)[0] ?? null
  }
}

/* -------------------------------------------------------------------------- */
/*  Mocked Worker + Frame Bridge (Implements docs/CONTRACT.md §4 RPCs)        */
/* -------------------------------------------------------------------------- */

interface MockBridgeHarness {
  bridge: PanelHostBridge
  requests: { name: string; input: unknown }[]
  savedFiles: SaveAsRequest[]
  saveAsNextStatus: 'saved' | 'cancelled'
  nextGateMode: 'pass_low' | 'pass_high' | 'fail'
  emitTheme(scheme: ThemeScheme): void
  emitUpdated(evt: CogniVeinUpdatedEvent): void
  getStore(): CogniVeinStoreState
  setStore(next: CogniVeinStoreState): void
}

function buildMockGateReport(
  branch: BranchNode,
  mode: 'pass_low' | 'pass_high' | 'fail',
  strikeCount: 0 | 1 | 2 | 3
): GateReport {
  const isHalted = strikeCount >= 3
  const isFail = mode === 'fail'
  const isHigh = mode === 'pass_high' || isFail || strikeCount >= 1
  return {
    version: '0.3',
    status: isHalted ? 'blocked' : isFail ? 'fail' : 'pass',
    oxlintStatus: isFail ? 'fail' : 'pass',
    riskLevel: isHigh ? 'high' : 'low',
    reviewTrack: isHigh ? 'cold_start_blind' : 'oracle_direct',
    riskReasons: isHigh ? [isFail ? '0-Token 门禁存在未通过项' : '触及高风险协议/核心模块'] : [],
    targetPath: branch.workspacePath || '.',
    baseRef: 'main',
    commitSha: 'abcdef1234567890',
    changedFilesCount: isHigh ? 9 : 2,
    durationMs: 42,
    checkedAt: BASE_TIME + 145_000,
    checks: [
      {
        id: 'oxlint',
        label: 'Oxlint',
        status: isFail ? 'fail' : 'pass',
        durationMs: 12,
        summary: isFail ? '发现 1 项 Oxlint 违规' : '0 errors, 0 warnings',
        violationCount: isFail ? 1 : 0
      },
      {
        id: 'typecheck',
        label: 'TypeScript',
        status: 'pass',
        durationMs: 15,
        summary: 'tsc --noEmit 通过',
        violationCount: 0
      },
      {
        id: 'anti_gaming',
        label: '防作弊检查',
        status: 'pass',
        durationMs: 5,
        summary: '未发现跳过测试或禁用规则作弊',
        violationCount: 0
      },
      {
        id: 'comment_noise',
        label: '注释噪音过滤',
        status: 'pass',
        durationMs: 3,
        summary: '无 AI 叙述噪音注释',
        violationCount: 0
      },
      {
        id: 'path_hygiene',
        label: '路径安全检查',
        status: 'pass',
        durationMs: 4,
        summary: '无硬编码本机路径',
        violationCount: 0
      },
      {
        id: 'arch_boundaries',
        label: '架构边界检查',
        status: 'pass',
        durationMs: 3,
        summary: '零外部 URL，零不安全 innerHTML',
        violationCount: 0
      }
    ],
    violations: isFail
      ? [
          {
            checkId: 'oxlint',
            severity: 'error',
            file: 'panel/very/deeply/nested/example-component-module.ts',
            line: 48,
            column: 12,
            rule: 'unicorn(no-new-array)',
            message: 'Do not use new Array(singleArgument).',
            fixHint: 'Use Array.from({ length: n }, () => value) instead.'
          }
        ]
      : [],
    totalViolations: isFail ? 1 : 0
  }
}

function createMockBridge(initialStore?: CogniVeinStoreState): MockBridgeHarness {
  const bots = createSampleBots()
  let store: CogniVeinStoreState = initialStore ?? {
    activeSandboxId: 'sb_active_1',
    sandboxes: [createSampleActiveSandbox(), ...createSampleArchivedSandboxes()],
    updatedAt: BASE_TIME + 60_000
  }

  const requests: { name: string; input: unknown }[] = []
  const savedFiles: SaveAsRequest[] = []
  const themeHandlers = new Set<(payload: { colorScheme: ThemeScheme }) => unknown>()
  const eventHandlers = new Map<string, Set<(payload: unknown) => unknown>>()

  const harness: MockBridgeHarness = {
    requests,
    savedFiles,
    saveAsNextStatus: 'saved',
    nextGateMode: 'pass_low',
    getStore: () => store,
    setStore: (next) => {
      store = next
    },
    emitTheme(colorScheme) {
      for (const h of themeHandlers) h({ colorScheme })
    },
    emitUpdated(evt) {
      const set = eventHandlers.get('cognivein.updated')
      if (!set) return
      for (const h of set) h(evt)
    },
    bridge: {
      locale: 'zh-CN',
      on(event, handler) {
        if (event === 'theme') themeHandlers.add(handler)
        return {
          dispose() {
            themeHandlers.delete(handler)
          }
        }
      },
      plugin: {
        on(event, handler) {
          let set = eventHandlers.get(event)
          if (!set) {
            set = new Set()
            eventHandlers.set(event, set)
          }
          set.add(handler)
          return {
            dispose() {
              set?.delete(handler)
            }
          }
        },
        async request(name, input) {
          requests.push({ name, input })
          const params = (input ?? {}) as Record<string, unknown>

          if (name === 'cognivein.state.get') {
            return {
              state: structuredClone(store),
              bots: structuredClone(bots),
              workspace: {
                workspaceId: 'ws_1',
                displayName: 'agent-loft-cognivein',
                branch: 'feat/sidebar-panel'
              }
            }
          }

          if (name === 'cognivein.bots.list') {
            return { bots: structuredClone(bots), source: 'live-cli' }
          }

          if (name === 'cognivein.bots.chats') {
            return {
              chats: [
                {
                  chatId: 'chat_home_1',
                  title: '主线总控室',
                  activeAgo: '2m ago',
                  isHome: true
                },
                {
                  chatId: 'chat_arch_2',
                  title: '架构评审',
                  activeAgo: '1h ago'
                }
              ]
            }
          }

          if (name === 'cognivein.sandbox.create') {
            const now = BASE_TIME + 100_000
            const sb: CogniVeinSandbox = {
              schemaVersion: 1,
              id: `sb_created_${store.sandboxes.length + 1}`,
              title: String(params.title),
              goal: String(params.goal),
              status: 'active',
              mainTarget: params.mainBot ? { botName: String(params.mainBot) } : undefined,
              tags: Array.isArray(params.tags) ? (params.tags as string[]) : [],
              mainNodes: [
                {
                  id: `n_goal_${store.sandboxes.length + 1}`,
                  kind: 'goal',
                  title: String(params.title),
                  summary: String(params.goal),
                  createdAt: now,
                  updatedAt: now
                }
              ],
              branches: [],
              createdAt: now,
              updatedAt: now
            }
            store = {
              activeSandboxId: sb.id,
              sandboxes: [sb, ...store.sandboxes],
              updatedAt: now
            }
            return { sandbox: structuredClone(sb), state: structuredClone(store) }
          }

          if (name === 'cognivein.sandbox.select') {
            store = { ...store, activeSandboxId: String(params.sandboxId) }
            return { state: structuredClone(store) }
          }

          if (name === 'cognivein.main.addNode') {
            const sb = store.sandboxes.find((s) => s.id === params.sandboxId)!
            const now = BASE_TIME + 110_000
            const node = {
              id: `n_added_${sb.mainNodes.length + 1}`,
              kind: (params.kind === 'note' ? 'note' : 'milestone') as 'milestone' | 'note',
              title: String(params.title),
              summary: String(params.summary),
              refs: Array.isArray(params.refs) ? (params.refs as string[]) : undefined,
              createdAt: now,
              updatedAt: now
            }
            sb.mainNodes.push(node)
            sb.updatedAt = now
            return { node: structuredClone(node), sandbox: structuredClone(sb) }
          }

          if (name === 'cognivein.branch.previewBrief') {
            return {
              brief: `# 【智脉分叉任务】${String(params.title)}\n## 本分叉需深聊的具体问题\n${String(params.question)}`
            }
          }

          if (name === 'cognivein.branch.fork') {
            const sb = store.sandboxes.find((s) => s.id === params.sandboxId)!
            const now = BASE_TIME + 120_000
            const dispatched = Boolean(params.dispatchNow)
            const branch: BranchNode = {
              id: `b_new_${sb.branches.length + 1}`,
              parentMainNodeId: String(params.parentMainNodeId),
              title: String(params.title),
              question: String(params.question),
              assigneeBot: String(params.assigneeBot),
              laneColor: (params.laneColor as BranchNode['laneColor']) || 'teal',
              status: dispatched ? 'discussing' : 'draft',
              contextBrief: String(params.customBrief || '# 编译前情提要'),
              dispatch: dispatched
                ? {
                    mode: params.dispatchMode === 'question' ? 'question' : 'handoff',
                    chatId: 'chat_fork_new',
                    chatTitle: String(params.title),
                    dispatchedAt: now
                  }
                : undefined,
              replies: [],
              createdAt: now,
              updatedAt: now
            }
            sb.branches.push(branch)
            sb.updatedAt = now
            return { branch: structuredClone(branch), sandbox: structuredClone(sb), dispatched }
          }

          if (name === 'cognivein.branch.dispatch') {
            const sb = store.sandboxes.find((s) => s.id === params.sandboxId)!
            const br = sb.branches.find((b) => b.id === params.branchId)!
            br.status = 'discussing'
            br.dispatch = {
              mode: 'handoff',
              chatId: 'chat_dispatched',
              chatTitle: br.title,
              dispatchedAt: BASE_TIME + 125_000
            }
            br.updatedAt = BASE_TIME + 125_000
            return { branch: structuredClone(br), sandbox: structuredClone(sb), dispatched: true }
          }

          if (name === 'cognivein.branch.syncReply') {
            const sb = store.sandboxes.find((s) => s.id === params.sandboxId)!
            const br = sb.branches.find((b) => b.id === params.branchId)!
            br.replies.push({
              id: `r_sync_${br.replies.length + 1}`,
              author: br.assigneeBot,
              content: '已完成细节分析，建议落地该方案',
              capturedAt: BASE_TIME + 130_000,
              source: 'bot-cli'
            })
            br.updatedAt = BASE_TIME + 130_000
            return {
              branch: structuredClone(br),
              sandbox: structuredClone(sb),
              newReplyAdded: true
            }
          }

          if (name === 'cognivein.branch.addManualReply') {
            const sb = store.sandboxes.find((s) => s.id === params.sandboxId)!
            const br = sb.branches.find((b) => b.id === params.branchId)!
            br.replies.push({
              id: `r_manual_${br.replies.length + 1}`,
              author: String(params.author),
              content: String(params.content),
              capturedAt: BASE_TIME + 132_000,
              source: 'manual'
            })
            br.updatedAt = BASE_TIME + 132_000
            return { branch: structuredClone(br), sandbox: structuredClone(sb) }
          }

          if (name === 'cognivein.branch.addWorkItem') {
            const sb = store.sandboxes.find((s) => s.id === params.sandboxId)!
            const br = sb.branches.find((b) => b.id === params.branchId)!
            const workItem = {
              id: `w_${(br.workLog?.length ?? 0) + 1}`,
              kind: params.kind as 'research' | 'code' | 'test' | 'decision' | 'note',
              status: params.status as 'done' | 'in_progress' | 'blocked',
              title: String(params.title),
              ...(params.detail ? { detail: String(params.detail) } : {}),
              ...(params.evidence ? { evidence: String(params.evidence) } : {}),
              actor: String(params.actor || '我'),
              timestamp: BASE_TIME + 133_000
            }
            br.workLog = [...(br.workLog ?? []), workItem]
            br.updatedAt = BASE_TIME + 133_000
            return { branch: structuredClone(br), sandbox: structuredClone(sb), workItem }
          }

          if (name === 'cognivein.branch.toggleWorkItem') {
            const sb = store.sandboxes.find((s) => s.id === params.sandboxId)!
            const br = sb.branches.find((b) => b.id === params.branchId)!
            const workItem = br.workLog!.find((w) => w.id === params.workItemId)!
            workItem.status = params.status as 'done' | 'in_progress' | 'blocked'
            workItem.timestamp = BASE_TIME + 133_500
            br.updatedAt = BASE_TIME + 133_500
            return { branch: structuredClone(br), sandbox: structuredClone(sb), workItem }
          }

          if (name === 'cognivein.branch.addArtifact') {
            const sb = store.sandboxes.find((s) => s.id === params.sandboxId)!
            const br = sb.branches.find((b) => b.id === params.branchId)!
            const artifact = {
              id: `a_${(br.artifacts?.length ?? 0) + 1}`,
              label: String(params.label),
              kind: params.kind as 'file' | 'pr' | 'commit' | 'test' | 'doc' | 'link',
              ref: String(params.ref),
              ...(params.note ? { note: String(params.note) } : {})
            }
            br.artifacts = [...(br.artifacts ?? []), artifact]
            br.updatedAt = BASE_TIME + 133_800
            return { branch: structuredClone(br), sandbox: structuredClone(sb), artifact }
          }

          if (name === 'cognivein.branch.sendFollowup') {
            const sb = store.sandboxes.find((s) => s.id === params.sandboxId)!
            const br = sb.branches.find((b) => b.id === params.branchId)!
            const reply = {
              id: `r_follow_${br.replies.length + 1}`,
              author: '我',
              role: 'owner' as const,
              content: String(params.content),
              capturedAt: BASE_TIME + 134_000,
              source: 'manual' as const
            }
            br.replies.push(reply)
            br.updatedAt = BASE_TIME + 134_000
            return {
              branch: structuredClone(br),
              sandbox: structuredClone(sb),
              reply,
              sent: Boolean(params.sendToBot && br.dispatch)
            }
          }

          if (name === 'cognivein.branch.lock') {
            const sb = store.sandboxes.find((s) => s.id === params.sandboxId)!
            const br = sb.branches.find((b) => b.id === params.branchId)!
            br.status = 'locked'
            br.decision = {
              conclusion: String(params.conclusion),
              constraints: Array.isArray(params.constraints)
                ? (params.constraints as string[])
                : [],
              rejectedOptions: Array.isArray(params.rejectedOptions)
                ? (params.rejectedOptions as string[])
                : [],
              lockedBy: String(params.lockedBy || '用户'),
              lockedAt: BASE_TIME + 135_000,
              sealHash: 'deadbeef'
            }
            br.updatedAt = BASE_TIME + 135_000
            return { branch: structuredClone(br), sandbox: structuredClone(sb) }
          }

          if (name === 'cognivein.branch.reopen') {
            const sb = store.sandboxes.find((s) => s.id === params.sandboxId)!
            const br = sb.branches.find((b) => b.id === params.branchId)!
            br.status = 'discussing'
            br.updatedAt = BASE_TIME + 138_000
            return { branch: structuredClone(br), sandbox: structuredClone(sb) }
          }

          if (name === 'cognivein.branch.merge') {
            const sb = store.sandboxes.find((s) => s.id === params.sandboxId)!
            const br = sb.branches.find((b) => b.id === params.branchId)!
            const mergeNode = {
              id: `n_merge_${sb.mainNodes.length + 1}`,
              kind: 'merge' as const,
              title: `合入：${br.title}`,
              summary: br.decision?.conclusion ?? '',
              mergedFromBranchId: br.id,
              createdAt: BASE_TIME + 140_000,
              updatedAt: BASE_TIME + 140_000
            }
            sb.mainNodes.push(mergeNode)
            br.status = 'merged'
            br.mergedMainNodeId = mergeNode.id
            br.updatedAt = BASE_TIME + 140_000
            return {
              mergeNode: structuredClone(mergeNode),
              branch: structuredClone(br),
              sandbox: structuredClone(sb),
              digest: `## ⤢ 智脉结论合入：${br.title}`,
              delivered: Boolean(params.deliverToMain)
            }
          }

          if (name === 'cognivein.branch.runGate') {
            const sb = store.sandboxes.find((s) => s.id === params.sandboxId)!
            const br = sb.branches.find((b) => b.id === params.branchId)!
            const prevStrike: BranchStrikeState = br.strikeState ?? {
              count: 0,
              phase: 'ok',
              lastUpdatedAt: BASE_TIME + 140_000,
              history: []
            }
            let nextStrike: BranchStrikeState
            if (prevStrike.phase === 'strike_3_halted') {
              nextStrike = prevStrike
            } else if (harness.nextGateMode === 'fail') {
              const nextCount = Math.min(3, prevStrike.count + 1) as 1 | 2 | 3
              const nextPhase =
                nextCount === 1
                  ? 'strike_1_repair'
                  : nextCount === 2
                    ? 'strike_2_escalate'
                    : 'strike_3_halted'
              nextStrike = {
                count: nextCount,
                phase: nextPhase,
                haltedReason:
                  nextCount === 3
                    ? '连续 3 次 0-Token 门禁失败，自动触发 Strike 3 熔断'
                    : undefined,
                lastUpdatedAt: BASE_TIME + 145_000,
                history: [
                  ...prevStrike.history,
                  {
                    strike: nextCount,
                    at: BASE_TIME + 145_000,
                    phase: nextPhase,
                    summary: `Strike ${nextCount} 违规`,
                    violationCount: 1,
                    commitSha: 'abcdef1234567890'
                  }
                ]
              }
            } else {
              nextStrike = {
                count: 0,
                phase: 'ok',
                lastUpdatedAt: BASE_TIME + 145_000,
                history: prevStrike.history
              }
            }
            const report = buildMockGateReport(br, harness.nextGateMode, nextStrike.count)
            br.gateReport = report
            br.strikeState = nextStrike
            br.updatedAt = BASE_TIME + 145_000
            return {
              sandbox: structuredClone(sb),
              branch: structuredClone(br),
              report: structuredClone(report),
              strikeState: structuredClone(nextStrike)
            }
          }

          if (name === 'cognivein.branch.dispatchRepair') {
            const sb = store.sandboxes.find((s) => s.id === params.sandboxId)!
            const br = sb.branches.find((b) => b.id === params.branchId)!
            if (br.strikeState?.phase === 'strike_3_halted') {
              const err = new Error('Branch is halted at Strike 3') as Error & { code: string }
              err.code = 'STRIKE_3_HALTED'
              throw err
            }
            const mode = params.mode as RepairDispatchMode
            const targetBot =
              mode === 'strike2_cold_escalate'
                ? String(params.escalateBotName || 'Helium')
                : br.assigneeBot
            return {
              sandbox: structuredClone(sb),
              branch: structuredClone(br),
              dispatched: true,
              mode,
              targetBot,
              compactPrompt: `Compact repair for ${br.title}`,
              note: `已向 @${targetBot} 派发 ${mode}`
            }
          }

          if (name === 'cognivein.branch.resetStrike') {
            const sb = store.sandboxes.find((s) => s.id === params.sandboxId)!
            const br = sb.branches.find((b) => b.id === params.branchId)!
            br.strikeState = {
              count: 0,
              phase: 'ok',
              lastUpdatedAt: BASE_TIME + 146_000,
              history: br.strikeState?.history ?? []
            }
            if (br.gateReport?.status === 'blocked') {
              br.gateReport = { ...br.gateReport, status: 'idle' }
            }
            br.updatedAt = BASE_TIME + 146_000
            return {
              sandbox: structuredClone(sb),
              branch: structuredClone(br)
            }
          }

          if (name === 'cognivein.branch.generateAuditBrief') {
            const sb = store.sandboxes.find((s) => s.id === params.sandboxId)!
            const br = sb.branches.find((b) => b.id === params.branchId)!
            const riskLevel = br.gateReport?.riskLevel ?? 'high'
            const reviewTrack = br.gateReport?.reviewTrack ?? 'cold_start_blind'
            const auditBrief: AuditBriefRecord = {
              generatedAt: BASE_TIME + 147_000,
              commitSha: br.gateReport?.commitSha ?? 'abcdef1234567890',
              baseRef: br.gateReport?.baseRef ?? 'main',
              riskLevel,
              reviewTrack,
              authorBot: br.assigneeBot,
              verifierStatus: riskLevel === 'high' ? 'pending' : 'not_needed',
              briefMarkdown: [
                `# AUDIT_INDEX · ${br.title}`,
                `- Commit: abcdef1234567890`,
                `- Author: ${br.assigneeBot}`,
                `## Changed Files`,
                `- panel/views.ts`,
                `## 0-Token Gate Summary`,
                `| Check | Status |`,
                `| oxlint | pass |`
              ].join('\n'),
              mandatoryCommands: [
                'node bin/cognivein-gate.mjs check --json',
                'agent-loft plugin test . --json'
              ]
            }
            br.auditBrief = auditBrief
            br.updatedAt = BASE_TIME + 147_000
            return {
              sandbox: structuredClone(sb),
              branch: structuredClone(br),
              auditBrief: structuredClone(auditBrief)
            }
          }

          if (name === 'cognivein.branch.dispatchBlindVerify') {
            const sb = store.sandboxes.find((s) => s.id === params.sandboxId)!
            const br = sb.branches.find((b) => b.id === params.branchId)!
            const verifierBot = String(params.verifierBot || '').trim()
            if (verifierBot.toLowerCase() === br.assigneeBot.trim().toLowerCase()) {
              const err = new Error('Author bot cannot self-approve') as Error & { code: string }
              err.code = 'SELF_APPROVAL_BLOCKED'
              throw err
            }
            const brief: AuditBriefRecord = br.auditBrief ?? {
              generatedAt: BASE_TIME + 148_000,
              commitSha: 'abcdef1234567890',
              riskLevel: 'high',
              reviewTrack: 'cold_start_blind',
              authorBot: br.assigneeBot,
              verifierStatus: 'dispatched',
              briefMarkdown: `# AUDIT_INDEX · ${br.title}`,
              mandatoryCommands: ['agent-loft plugin test . --json']
            }
            brief.verifierBot = verifierBot
            brief.verifierDispatchId = 'msg_blind_verify_1'
            brief.verifierStatus = 'dispatched'
            br.auditBrief = brief
            br.updatedAt = BASE_TIME + 148_000
            return {
              sandbox: structuredClone(sb),
              branch: structuredClone(br),
              dispatched: true,
              auditBrief: structuredClone(brief),
              note: `已向 @${verifierBot} 派发冷启动盲审`
            }
          }

          if (name === 'cognivein.branch.recordVerifyVerdict') {
            const sb = store.sandboxes.find((s) => s.id === params.sandboxId)!
            const br = sb.branches.find((b) => b.id === params.branchId)!
            const verifierBot = String(params.verifierBot || '').trim()
            if (verifierBot.toLowerCase() === br.assigneeBot.trim().toLowerCase()) {
              const err = new Error('Author bot cannot self-approve verdict') as Error & {
                code: string
              }
              err.code = 'SELF_APPROVAL_BLOCKED'
              throw err
            }
            const verdict = params.verdict as VerifyVerdict
            const brief: AuditBriefRecord = br.auditBrief ?? {
              generatedAt: BASE_TIME + 149_000,
              riskLevel: 'high',
              reviewTrack: 'cold_start_blind',
              authorBot: br.assigneeBot,
              verifierStatus: verdict,
              briefMarkdown: `# AUDIT_INDEX · ${br.title}`,
              mandatoryCommands: []
            }
            brief.verifierBot = verifierBot
            brief.verifierStatus = verdict
            br.auditBrief = brief
            br.updatedAt = BASE_TIME + 149_000
            return {
              sandbox: structuredClone(sb),
              branch: structuredClone(br)
            }
          }

          if (name === 'cognivein.sandbox.openInEditor') {
            return {
              opened: true,
              filePath: `.cognivein/${String(params.sandboxId)}.cognivein.json`
            }
          }

          if (name === 'cognivein.sandbox.archive') {
            const sb = store.sandboxes.find((s) => s.id === params.sandboxId)!
            sb.status = 'archived'
            sb.archive = {
              archivedAt: BASE_TIME + 150_000,
              archiveSummary: String(params.archiveSummary || sb.goal),
              tags: Array.isArray(params.tags) ? (params.tags as string[]) : sb.tags,
              stats: {
                mainNodeCount: sb.mainNodes.length,
                branchCount: sb.branches.length,
                mergedBranchCount: sb.branches.filter((b) => b.status === 'merged').length,
                lockedDecisionCount: sb.branches.filter((b) => Boolean(b.decision)).length,
                distilledRepliesCount: sb.branches.reduce((acc, b) => acc + b.replies.length, 0)
              }
            }
            store.activeSandboxId = store.sandboxes.find((s) => s.status === 'active')?.id ?? null
            return {
              sandbox: structuredClone(sb),
              markdown: `# ${sb.title}\n\n${sb.goal}`,
              filePath: params.writeFile ? `/tmp/archives/${sb.id}.md` : undefined,
              state: structuredClone(store)
            }
          }

          if (name === 'cognivein.sandbox.exportMarkdown') {
            const sb = store.sandboxes.find((s) => s.id === params.sandboxId)!
            return {
              filename: `${sb.id}.md`,
              markdown: `# 智脉决策报告：${sb.title}\n\n目标：${sb.goal}`
            }
          }

          if (name === 'cognivein.sandbox.forkFromArchive') {
            const src = store.sandboxes.find((s) => s.id === params.archiveSandboxId)!
            const now = BASE_TIME + 160_000
            const derived: CogniVeinSandbox = {
              schemaVersion: 1,
              id: `sb_derived_${store.sandboxes.length + 1}`,
              title: String(params.newTitle),
              goal: String(params.newGoal || src.goal),
              status: 'active',
              tags: [...src.tags],
              mainNodes: [
                {
                  id: 'n_derived_goal',
                  kind: 'goal',
                  title: String(params.newTitle),
                  summary: `派生自归档 ${src.title}`,
                  createdAt: now,
                  updatedAt: now
                }
              ],
              branches: [],
              createdAt: now,
              updatedAt: now
            }
            store = {
              activeSandboxId: derived.id,
              sandboxes: [derived, ...store.sandboxes],
              updatedAt: now
            }
            return { sandbox: structuredClone(derived), state: structuredClone(store) }
          }

          throw new Error(`Unexpected RPC method: ${name}`)
        }
      },
      files: {
        async saveAs(options) {
          savedFiles.push(options)
          return { status: harness.saveAsNextStatus }
        }
      }
    }
  }

  return harness
}

async function flushMicrotasks(): Promise<void> {
  for (let i = 0; i < 6; i += 1) {
    await Promise.resolve()
  }
}

/* -------------------------------------------------------------------------- */
/*  1. State Selectors, Reducers & Statistics Tests                           */
/* -------------------------------------------------------------------------- */

describe('panel/state.ts — selectors, search, stats & draft preservation', () => {
  test('computes fork lifecycle counts and filters with priority ordering', () => {
    const sb = createSampleActiveSandbox()
    const counts = getForkCounts(sb)
    assert.deepEqual(counts, {
      all: 5,
      draft: 1,
      discussing: 1,
      locked: 1,
      merged: 1,
      abandoned: 1
    })

    const allOrdered = filterBranches(sb, 'all')
    assert.deepEqual(
      allOrdered.map((b) => b.status),
      ['locked', 'discussing', 'draft', 'merged', 'abandoned']
    )

    assert.equal(filterBranches(sb, 'draft').length, 1)
    assert.equal(filterBranches(sb, 'discussing')[0].id, 'b_discussing')
    assert.equal(filterBranches(sb, 'locked')[0].id, 'b_locked')
    assert.equal(filterBranches(sb, 'merged')[0].id, 'b_merged')
    assert.equal(filterBranches(sb, 'abandoned')[0].id, 'b_abandoned')
    assert.deepEqual(getForkCounts(null), {
      all: 0,
      draft: 0,
      discussing: 0,
      locked: 0,
      merged: 0,
      abandoned: 0
    })
  })

  test('Archive Vault full-text search filters by keyword, tag, bot and combinations', () => {
    const archives = createSampleArchivedSandboxes()
    const facets = extractArchiveFacets(archives)
    assert.deepEqual(facets.tags, ['design', 'fintech', 'payment', 'redis', 'studio-loft', 'theme'])
    assert.deepEqual(facets.bots, ['Helium', 'neon4', 'Sol6.2'])

    // Multi-word keyword matching across title + decision + reply (case-insensitive)
    const byKeyword = searchArchivedSandboxes(archives, {
      keyword: '  redis   唯一索引  ',
      tag: '',
      bot: ''
    })
    assert.deepEqual(
      byKeyword.map((s) => s.id),
      ['sb_arch_pay']
    )

    // Match by decision sealHash
    const bySeal = searchArchivedSandboxes(archives, {
      keyword: 'CCDDEEFF',
      tag: '',
      bot: ''
    })
    assert.deepEqual(
      bySeal.map((s) => s.id),
      ['sb_arch_ui']
    )

    // Filter by archive meta tag + Bot
    const byTagAndBot = searchArchivedSandboxes(archives, {
      keyword: '',
      tag: 'fintech',
      bot: 'Sol6.2'
    })
    assert.deepEqual(
      byTagAndBot.map((s) => s.id),
      ['sb_arch_pay']
    )

    // Combined filter that yields empty set
    const noMatch = searchArchivedSandboxes(archives, {
      keyword: '支付',
      tag: 'theme',
      bot: 'Helium'
    })
    assert.deepEqual(noMatch, [])
  })

  test('computes sandbox and vault compression/distillation statistics accurately', () => {
    const archives = createSampleArchivedSandboxes()
    const payStats = computeSandboxCompressionStats(archives[0])
    assert.equal(payStats.mainNodeCount, 2)
    assert.equal(payStats.branchCount, 1)
    assert.equal(payStats.mergedBranchCount, 1)
    assert.equal(payStats.lockedDecisionCount, 1)
    assert.equal(payStats.distilledRepliesCount, 3)
    // 1 branch + 3 replies = 4 source items distilled into 1 merged decision -> 75% noise reduction
    assert.equal(payStats.noiseReductionPercent, 75)

    const vault = computeVaultCompressionStats(archives)
    assert.equal(vault.totalArchives, 2)
    assert.equal(vault.totalMainNodes, 3)
    assert.equal(vault.totalBranches, 2)
    assert.equal(vault.totalMergedBranches, 1)
    assert.equal(vault.totalLockedDecisions, 2)
    assert.equal(vault.totalDistilledReplies, 4)
    assert.equal(vault.mergeRatePercent, 50)
    assert.equal(vault.participatingBotsCount, 3)
    // 2 branches + 4 replies = 6 source items distilled into 1 merge commit -> 83% noise reduction
    assert.equal(vault.noiseReductionPercent, 83)

    const emptyVault = computeVaultCompressionStats([])
    assert.equal(emptyVault.totalArchives, 0)
    assert.equal(emptyVault.noiseReductionPercent, 0)
  })

  test('applyHydration preserves tab, filters, search query, and open drafts across refreshes', () => {
    let state = createInitialState('dark')
    state = {
      ...state,
      tab: 'forks',
      forkFilter: 'locked',
      archiveSearch: { keyword: 'redis', tag: 'fintech', bot: 'Sol6.2' },
      viewingArchiveId: 'sb_arch_pay',
      lockDraft: {
        branchId: 'b_locked',
        conclusion: '正在编写中的拍板结论草稿',
        constraintsText: '约束 A',
        rejectedText: '方案 B',
        lockedBy: '用户'
      },
      forkDraft: {
        ...state.forkDraft,
        open: true,
        parentMainNodeId: 'n_m1',
        title: '草稿分叉标题',
        question: '草稿问题'
      }
    }

    const hydrated = applyHydration(state, {
      state: {
        activeSandboxId: 'sb_active_1',
        sandboxes: [createSampleActiveSandbox(), ...createSampleArchivedSandboxes()],
        updatedAt: BASE_TIME + 99_000
      },
      bots: createSampleBots(),
      workspace: { displayName: 'demo', branch: 'main' }
    })

    assert.equal(hydrated.loading, false)
    assert.equal(hydrated.tab, 'forks')
    assert.equal(hydrated.forkFilter, 'locked')
    assert.deepEqual(hydrated.archiveSearch, { keyword: 'redis', tag: 'fintech', bot: 'Sol6.2' })
    assert.equal(hydrated.viewingArchiveId, 'sb_arch_pay')
    assert.equal(hydrated.lockDraft?.conclusion, '正在编写中的拍板结论草稿')
    assert.equal(hydrated.forkDraft.open, true)
    assert.equal(hydrated.forkDraft.title, '草稿分叉标题')
  })

  test('parses multiline bullet lists, tags, and relative timestamps cleanly', () => {
    assert.deepEqual(parseMultilineList('- 约束一\n• 约束二\n\n  * 约束一  \n约束三'), [
      '约束一',
      '约束二',
      '约束三'
    ])
    assert.deepEqual(parseTagList('#架构, 支付、redis，#架构\n性能'), [
      '架构',
      '支付',
      'redis',
      '性能'
    ])
    assert.equal(formatRelativeTime(BASE_TIME, BASE_TIME + 10_000), '刚刚')
    assert.equal(formatRelativeTime(BASE_TIME, BASE_TIME + 180_000), '3 分钟前')
  })
})

/* -------------------------------------------------------------------------- */
/*  2. Mini-Graph Deterministic Geometry & Safe SVG Rendering Tests           */
/* -------------------------------------------------------------------------- */

describe('panel/mini-graph.ts — deterministic DAG layout & SVG safety', () => {
  test('handles empty sandbox gracefully', () => {
    const emptyLayout = computeMiniGraphLayout(null)
    assert.equal(emptyLayout.mainNodes.length, 0)
    assert.equal(emptyLayout.branches.length, 0)
    assert.equal(emptyLayout.width, 336)
    assert.ok(emptyLayout.height >= 84)
  })

  test('produces deterministic, collision-free coordinates within 320-420px sidebar bounds', () => {
    const sb = createSampleActiveSandbox()
    const layoutA = computeMiniGraphLayout(sb, { width: 320 })
    const layoutB = computeMiniGraphLayout(sb, { width: 320 })
    assert.deepEqual(layoutA, layoutB)

    assert.equal(layoutA.mainNodes.length, 3)
    assert.equal(layoutA.branches.length, 5)
    assert.equal(layoutA.spineSegments.length, 2)
    assert.equal(layoutA.forkEdges.length, 5)
    assert.equal(layoutA.mergeEdges.length, 1)
    assert.match(layoutA.forkEdges[0].d, /^M \d+ \d+ C /)
    assert.match(layoutA.mergeEdges[0].d, /^M \d+ \d+ C /)
    assert.equal(layoutA.mergeEdges[0].toMainId, 'n_merge_1')

    // Every node (main + branch) has a unique strictly increasing y coordinate -> zero overlap
    const allY = [...layoutA.mainNodes.map((n) => n.y), ...layoutA.branches.map((b) => b.y)]
    assert.equal(new Set(allY).size, allY.length)

    // Every x coordinate and label start stays strictly within sidebar width
    for (const b of layoutA.branches) {
      assert.ok(b.x > layoutA.spineX && b.x < layoutA.width - 80)
      assert.ok(b.labelX > b.x && b.labelX < layoutA.width - 40)
    }

    const lockedNode = layoutA.branches.find((b) => b.id === 'b_locked')
    assert.equal(lockedNode?.hasLock, true)
    assert.equal(lockedNode?.sealHash, 'e5f60718')
  })

  test('scales 6+ parallel branches and orphaned parentMainNodeId cleanly without overflow', () => {
    const sb = createSampleActiveSandbox()
    sb.branches.push(
      {
        id: 'b_extra_1',
        parentMainNodeId: 'n_nonexistent_parent',
        title: '孤立父节点兜底分叉',
        question: '验证孤立节点不会崩图',
        assigneeBot: 'Sol6.2',
        laneColor: 'violet',
        status: 'discussing',
        contextBrief: '',
        replies: [],
        createdAt: BASE_TIME + 70_000,
        updatedAt: BASE_TIME + 70_000
      },
      {
        id: 'b_extra_2',
        parentMainNodeId: 'n_goal',
        title: '高并发压测分叉',
        question: '多分支并行泳道压缩验证',
        assigneeBot: 'Helium',
        laneColor: 'rose',
        status: 'discussing',
        contextBrief: '',
        replies: [],
        createdAt: BASE_TIME + 71_000,
        updatedAt: BASE_TIME + 71_000
      }
    )

    const layout = computeMiniGraphLayout(sb, { width: 320 })
    assert.equal(layout.branches.length, 7)
    const orphan = layout.branches.find((b) => b.id === 'b_extra_1')
    assert.equal(orphan?.parentMainNodeId, 'n_goal')
    for (const b of layout.branches) {
      assert.ok(b.x >= layout.laneBaseX)
      assert.ok(b.x < layout.width - 100)
      assert.ok(b.labelX < layout.width - 40)
    }
  })

  test('renders SVG strictly via createElementNS without innerHTML and handles selection', () => {
    const doc = new FakeDocument('dark')
    const sb = createSampleActiveSandbox()
    const layout = computeMiniGraphLayout(sb, { width: 336 })
    const selections: unknown[] = []

    const svg = renderMiniGraphSvg(doc as unknown as Document, layout, {
      selectedItem: { kind: 'branch', id: 'b_locked' },
      onSelect: (item) => selections.push(item)
    }) as unknown as FakeElement

    assert.equal(doc.innerHtmlWriteCount, 0)
    assert.equal(svg.namespaceURI, 'http://www.w3.org/2000/svg')

    // Verify merge diamond and lock badge exist
    const mergeDiamond = svg.findAll((el) => el.className.includes('cv-mg-merge-diamond'))
    assert.equal(mergeDiamond.length, 1)
    assert.match(svg.textContent, /🔒 待合入/)

    // Trigger click and keyboard Enter on nodes
    const branchNode = svg.findAll((el) => el.getAttribute('data-node-id') === 'b_discussing')[0]
    assert.ok(branchNode)
    branchNode.click()
    const mainNode = svg.findAll((el) => el.getAttribute('data-node-id') === 'n_m1')[0]
    assert.ok(mainNode)
    mainNode.dispatch('keydown', { key: 'Enter' })

    assert.deepEqual(selections, [
      { kind: 'branch', id: 'b_discussing' },
      { kind: 'main', id: 'n_m1' }
    ])
  })
})

/* -------------------------------------------------------------------------- */
/*  3. Full Protocol & Sidebar Panel Lifecycle Tests                          */
/* -------------------------------------------------------------------------- */

describe('panel/main.ts + panel/views.ts — full RPC lifecycle & theme/push sync', () => {
  test('hydrates, switches tabs, runs fork/dispatch/sync/lock/merge/archive/export/derive', async () => {
    const doc = new FakeDocument('dark')
    const root = doc.createElement('div')
    doc.body.appendChild(root)

    const harness = createMockBridge()
    const controller = mountSidebarPanel(root as unknown as HTMLElement, harness.bridge, {
      doc: doc as unknown as Document,
      initialTheme: 'dark'
    })
    await flushMicrotasks()

    // Styles injected once without innerHTML
    const styleEl = doc.getElementById(PANEL_STYLE_ID)
    assert.ok(styleEl)
    assert.ok(styleEl.textContent.includes('--loft-background'))
    assert.equal(PANEL_STYLES.includes('http://'), false)
    assert.equal(PANEL_STYLES.includes('https://'), false)

    // Initial hydration called cognivein.state.get
    assert.equal(harness.requests[0].name, 'cognivein.state.get')
    assert.equal(controller.getState().loading, false)
    assert.equal(root.getAttribute('data-theme'), 'dark')

    // Theme change updates root attribute immediately
    harness.emitTheme('light')
    assert.equal(controller.getState().theme, 'light')
    assert.equal(root.getAttribute('data-theme'), 'light')

    // Open in full-screen custom editor
    const openEditorBtn = root.findByTestId('btn-open-editor')
    assert.ok(openEditorBtn)
    openEditorBtn.click()
    await flushMicrotasks()
    assert.ok(harness.requests.some((r) => r.name === 'cognivein.sandbox.openInEditor'))

    // Create a new mainline milestone
    controller.actions.onToggleNewMainNode(true)
    controller.actions.onUpdateNewMainNodeDraft({
      kind: 'milestone',
      title: '完成侧边栏交互',
      summary: '三页签 + 迷你图全部就绪'
    })
    controller.actions.onSubmitNewMainNode()
    await flushMicrotasks()
    assert.ok(harness.requests.some((r) => r.name === 'cognivein.main.addNode'))

    // Open Fork form, preview brief, and fork a new draft branch
    controller.actions.onOpenForkForm('n_m1')
    controller.actions.onUpdateForkDraft({
      title: '导出格式讨论',
      question: 'Markdown 导出是否附带印章哈希？',
      assigneeBot: 'Sol6.2',
      dispatchNow: false
    })
    controller.actions.onPreviewForkBrief()
    await flushMicrotasks()
    assert.ok(harness.requests.some((r) => r.name === 'cognivein.branch.previewBrief'))
    assert.match(controller.getState().forkDraft.previewBrief, /导出格式讨论/)

    controller.actions.onSubmitFork()
    await flushMicrotasks()
    assert.ok(harness.requests.some((r) => r.name === 'cognivein.branch.fork'))
    const createdBranchId = controller.getState().selectedItem?.id
    assert.ok(createdBranchId)

    // Switch to Tab 2 (Forks) and run full lifecycle: dispatch -> sync -> manual reply -> lock -> reopen -> lock -> load chats -> merge
    const forksTabBtn = root.findByTestId('tab-forks')
    assert.ok(forksTabBtn)
    forksTabBtn.click()
    assert.equal(controller.getState().tab, 'forks')

    controller.actions.onDispatchBranch(createdBranchId)
    await flushMicrotasks()
    assert.ok(harness.requests.some((r) => r.name === 'cognivein.branch.dispatch'))

    controller.actions.onSyncBranchReply(createdBranchId)
    await flushMicrotasks()
    assert.ok(harness.requests.some((r) => r.name === 'cognivein.branch.syncReply'))

    controller.actions.onOpenManualReplyForm(createdBranchId)
    controller.actions.onUpdateManualReplyDraft({ author: '用户', content: '补充测试结论' })
    controller.actions.onSubmitManualReply()
    await flushMicrotasks()
    assert.ok(harness.requests.some((r) => r.name === 'cognivein.branch.addManualReply'))

    controller.actions.onOpenLockForm(createdBranchId)
    controller.actions.onUpdateLockDraft({
      conclusion: '导出 Markdown 必须包含印章哈希与约束列表',
      constraintsText: '纯本地导出\nUTF-8 编码',
      rejectedText: '云端导出',
      lockedBy: '用户'
    })
    controller.actions.onSubmitLock()
    await flushMicrotasks()
    const lockCall = harness.requests.find((r) => r.name === 'cognivein.branch.lock')
    assert.ok(lockCall)
    assert.deepEqual((lockCall.input as Record<string, unknown>).constraints, [
      '纯本地导出',
      'UTF-8 编码'
    ])

    // Reopen then lock again
    controller.actions.onReopenBranch(createdBranchId)
    await flushMicrotasks()
    assert.ok(harness.requests.some((r) => r.name === 'cognivein.branch.reopen'))

    controller.actions.onOpenLockForm(createdBranchId)
    controller.actions.onUpdateLockDraft({ conclusion: '最终拍板导出规范' })
    controller.actions.onSubmitLock()
    await flushMicrotasks()

    // Merge with Bot chat lookup
    controller.actions.onOpenMergeForm(createdBranchId)
    controller.actions.onUpdateMergeDraft({ deliverToMain: true, mainBot: 'neon4' })
    controller.actions.onLoadMergeBotChats('neon4')
    await flushMicrotasks()
    assert.ok(harness.requests.some((r) => r.name === 'cognivein.bots.chats'))
    assert.equal(controller.getState().mergeDraft?.chats.length, 2)

    controller.actions.onUpdateMergeDraft({ mainChatId: 'chat_home_1' })
    controller.actions.onSubmitMerge()
    await flushMicrotasks()
    const mergeCall = harness.requests.find((r) => r.name === 'cognivein.branch.merge')
    assert.ok(mergeCall)
    assert.equal((mergeCall.input as Record<string, unknown>).deliverToMain, true)
    assert.equal((mergeCall.input as Record<string, unknown>).mainChatId, 'chat_home_1')

    // Archive current vein -> switches to Archive tab in Read-Only Archive Viewer
    controller.actions.onSelectTab('vein')
    controller.actions.onToggleArchiveConfirm(true)
    controller.actions.onUpdateArchiveConfirmDraft({
      archiveSummary: '第一期协作圆满收官',
      tagsText: 'v1, milestone'
    })
    controller.actions.onSubmitArchive()
    await flushMicrotasks()
    assert.ok(harness.requests.some((r) => r.name === 'cognivein.sandbox.archive'))
    assert.equal(controller.getState().tab, 'archive')
    assert.equal(controller.getState().viewingArchiveId, 'sb_active_1')
    assert.ok(root.findByTestId('archive-readonly-viewer'))

    // Export Markdown via files.saveAs (saved + cancelled)
    harness.saveAsNextStatus = 'saved'
    controller.actions.onExportArchiveMarkdown('sb_active_1')
    await flushMicrotasks()
    assert.ok(harness.requests.some((r) => r.name === 'cognivein.sandbox.exportMarkdown'))
    assert.equal(harness.savedFiles.length, 1)
    assert.equal(harness.savedFiles[0].suggestedName, 'sb_active_1.md')
    assert.equal(harness.savedFiles[0].mimeType, 'text/markdown;charset=utf-8')

    harness.saveAsNextStatus = 'cancelled'
    controller.actions.onExportArchiveMarkdown('sb_active_1')
    await flushMicrotasks()
    assert.equal(harness.savedFiles.length, 2)
    assert.match(
      controller.getState().toasts[controller.getState().toasts.length - 1].text,
      /已取消导出/
    )

    // Derive new vein from archive -> switches to Vein tab on new active sandbox
    controller.actions.onOpenDeriveForm('sb_active_1')
    controller.actions.onUpdateDeriveDraft({ newTitle: '智脉 v2 迭代' })
    controller.actions.onSubmitDerive()
    await flushMicrotasks()
    assert.ok(harness.requests.some((r) => r.name === 'cognivein.sandbox.forkFromArchive'))
    assert.equal(controller.getState().tab, 'vein')
    assert.equal(controller.getState().store.activeSandboxId?.startsWith('sb_derived_'), true)

    // Create another sandbox via inline form, switch sandboxes & refresh bots
    controller.actions.onToggleNewSandbox(true)
    controller.actions.onUpdateNewSandboxDraft({
      title: '全新脉络测试',
      goal: '验证创建流程',
      mainBot: 'neon4',
      tagsText: 'qa'
    })
    controller.actions.onSubmitNewSandbox()
    await flushMicrotasks()
    assert.ok(harness.requests.some((r) => r.name === 'cognivein.sandbox.create'))

    const prevActiveId = controller
      .getState()
      .store.sandboxes.find(
        (s) => s.status === 'active' && s.id !== controller.getState().store.activeSandboxId
      )?.id
    assert.ok(prevActiveId)
    controller.actions.onSelectSandbox(prevActiveId)
    await flushMicrotasks()
    assert.ok(harness.requests.some((r) => r.name === 'cognivein.sandbox.select'))
    assert.equal(controller.getState().store.activeSandboxId, prevActiveId)

    controller.actions.onRefreshBots()
    await flushMicrotasks()
    assert.ok(harness.requests.some((r) => r.name === 'cognivein.bots.list'))
    assert.equal(doc.innerHtmlWriteCount, 0)

    controller.destroy()
  })

  test('refreshes smoothly on cognivein.updated push while preserving tab, search & open draft', async () => {
    const doc = new FakeDocument('dark')
    const root = doc.createElement('div')
    doc.body.appendChild(root)

    const harness = createMockBridge()
    const controller = mountSidebarPanel(root as unknown as HTMLElement, harness.bridge, {
      doc: doc as unknown as Document
    })
    await flushMicrotasks()

    // User opens Archive search, then switches to Forks with an open lock draft
    controller.actions.onUpdateArchiveSearch({ keyword: '支付', tag: 'redis', bot: 'Sol6.2' })
    controller.actions.onSelectTab('forks')
    controller.actions.onSelectForkFilter('discussing')
    controller.actions.onOpenLockForm('b_discussing')
    controller.actions.onUpdateLockDraft({ conclusion: '尚未提交的草稿结论' })

    const beforeCount = harness.requests.filter((r) => r.name === 'cognivein.state.get').length

    // Worker pushes cognivein.updated
    harness.emitUpdated({
      activeSandboxId: 'sb_active_1',
      activeBranches: 2,
      lockedPendingMerge: 1,
      archivedCount: 2,
      updatedAt: BASE_TIME + 200_000
    })
    await flushMicrotasks()

    const afterCount = harness.requests.filter((r) => r.name === 'cognivein.state.get').length
    assert.equal(afterCount, beforeCount + 1)

    const st = controller.getState()
    assert.equal(st.tab, 'forks')
    assert.equal(st.forkFilter, 'discussing')
    assert.deepEqual(st.archiveSearch, { keyword: '支付', tag: 'redis', bot: 'Sol6.2' })
    assert.equal(st.lockDraft?.branchId, 'b_discussing')
    assert.equal(st.lockDraft?.conclusion, '尚未提交的草稿结论')
    assert.equal(st.lastEventAt, BASE_TIME + 200_000)

    controller.destroy()
  })

  test('opens Branch Detail Panel with workLog, artifacts, full thread & inline followup actions', async () => {
    const doc = new FakeDocument('dark')
    const root = doc.createElement('div')
    doc.body.appendChild(root)

    const harness = createMockBridge()
    const controller = mountSidebarPanel(root as unknown as HTMLElement, harness.bridge, {
      doc: doc as unknown as Document,
      initialTheme: 'dark'
    })
    await flushMicrotasks()

    // Drill into b_discussing detail panel
    controller.actions.onOpenBranchDetail('b_discussing')
    assert.equal(controller.getState().tab, 'forks')
    assert.equal(controller.getState().detailBranchId, 'b_discussing')
    assert.ok(root.findByTestId('branch-detail-panel'))
    assert.ok(root.findByTestId('detail-work-log'))
    assert.ok(root.findByTestId('detail-artifacts'))
    assert.ok(root.findByTestId('detail-full-thread'))

    // Add work item, toggle its status, add artifact, send branch follow-up
    controller.actions.onOpenWorkItemForm('b_discussing')
    controller.actions.onUpdateWorkItemDraft({
      kind: 'research',
      status: 'in_progress',
      title: '核查关键词分词性能',
      evidence: 'panel/state.ts'
    })
    controller.actions.onSubmitWorkItem()
    await flushMicrotasks()
    assert.ok(harness.requests.some((r) => r.name === 'cognivein.branch.addWorkItem'))
    assert.ok(root.textContent.includes('核查关键词分词性能'))

    const addedWorkId = controller
      .getState()
      .store.sandboxes[0].branches.find((b) => b.id === 'b_discussing')!.workLog![0].id
    controller.actions.onToggleWorkItem('b_discussing', addedWorkId, 'done')
    await flushMicrotasks()
    assert.ok(harness.requests.some((r) => r.name === 'cognivein.branch.toggleWorkItem'))

    controller.actions.onOpenArtifactForm('b_discussing')
    controller.actions.onUpdateArtifactDraft({
      kind: 'file',
      label: '状态检索器',
      ref: 'panel/state.ts',
      note: '纯函数'
    })
    controller.actions.onSubmitArtifact()
    await flushMicrotasks()
    assert.ok(harness.requests.some((r) => r.name === 'cognivein.branch.addArtifact'))
    assert.ok(root.textContent.includes('状态检索器'))

    controller.actions.onUpdateFollowupDraft('b_discussing', {
      content: '是否需要支持模糊拼音检索？',
      sendToBot: true
    })
    controller.actions.onSubmitFollowup('b_discussing')
    await flushMicrotasks()
    assert.ok(harness.requests.some((r) => r.name === 'cognivein.branch.sendFollowup'))
    assert.ok(root.textContent.includes('是否需要支持模糊拼音检索？'))

    // Back to forks list
    controller.actions.onCloseBranchDetail()
    assert.equal(controller.getState().detailBranchId, null)
    assert.equal(doc.innerHtmlWriteCount, 0)

    controller.destroy()
  })
})

/* -------------------------------------------------------------------------- */
/*  4. Strict XSS & Untrusted Content Rendering Safety Tests                  */
/* -------------------------------------------------------------------------- */

describe('XSS & DOM safety — untrusted payloads render strictly as literal text', () => {
  test('never invokes innerHTML and preserves malicious payloads as literal textContent', async () => {
    const xssImg = '<img src=x onerror="alert(1)">'
    const xssSvg = '<svg onload="alert(2)">'
    const xssScript = '"><script>window.__pwned=true</script>'

    const maliciousActive = createSampleActiveSandbox({
      title: `主线 ${xssImg}`,
      goal: `目标 ${xssSvg}`,
      tags: [xssScript]
    })
    maliciousActive.mainNodes[0].title = `节点 ${xssImg}`
    maliciousActive.mainNodes[0].summary = `摘要 ${xssScript}`
    maliciousActive.branches[0].title = `分叉 ${xssSvg}`
    maliciousActive.branches[0].question = `问题 ${xssImg}`
    maliciousActive.branches[0].assigneeBot = `Bot${xssScript}`
    maliciousActive.branches[0].replies[0].content = `回复 ${xssImg}`
    maliciousActive.branches[0].decision!.conclusion = `结论 ${xssSvg}`

    const maliciousArchive = createSampleArchivedSandboxes()[0]
    maliciousArchive.title = `归档 ${xssImg}`
    maliciousArchive.archive!.archiveSummary = `总结 ${xssScript}`

    const doc = new FakeDocument('light')
    const root = doc.createElement('div')
    doc.body.appendChild(root)

    const harness = createMockBridge({
      activeSandboxId: maliciousActive.id,
      sandboxes: [maliciousActive, maliciousArchive],
      updatedAt: BASE_TIME + 300_000
    })

    const controller = mountSidebarPanel(root as unknown as HTMLElement, harness.bridge, {
      doc: doc as unknown as Document,
      initialTheme: 'light'
    })
    await flushMicrotasks()

    // Tab 1 (Vein + Mini-Graph + Inspector)
    controller.actions.onSelectGraphItem({ kind: 'main', id: maliciousActive.mainNodes[0].id })
    assert.equal(doc.innerHtmlWriteCount, 0)
    assert.ok(root.textContent.includes(xssImg))
    assert.equal(root.findAll((el) => el.tagName === 'img').length, 0)
    assert.equal(root.findAll((el) => el.tagName === 'script').length, 0)

    // Tab 2 (Forks + Expanded Brief & Replies)
    controller.actions.onSelectTab('forks')
    controller.actions.onToggleBriefPreview(maliciousActive.branches[0].id)
    controller.actions.onToggleRepliesList(maliciousActive.branches[0].id)
    assert.equal(doc.innerHtmlWriteCount, 0)
    assert.ok(root.textContent.includes(xssSvg))
    assert.ok(root.textContent.includes(xssScript))
    assert.equal(root.findAll((el) => el.tagName === 'img').length, 0)
    assert.equal(root.findAll((el) => el.tagName === 'script').length, 0)

    // Tab 3 (Archive List + Read-Only Archive Viewer)
    controller.actions.onSelectTab('archive')
    assert.equal(doc.innerHtmlWriteCount, 0)
    assert.ok(root.textContent.includes(xssImg))

    controller.actions.onViewArchive(maliciousArchive.id)
    assert.equal(doc.innerHtmlWriteCount, 0)
    assert.ok(root.textContent.includes(xssScript))
    assert.equal(root.findAll((el) => el.tagName === 'img').length, 0)
    assert.equal(root.findAll((el) => el.tagName === 'script').length, 0)

    controller.destroy()
  })
})

/* -------------------------------------------------------------------------- */
/*  5. v0.3.0 Gate, 3-Strike Circuit Breaker & Blind Audit Tests              */
/* -------------------------------------------------------------------------- */

describe('v0.3.0 — 0-Token Gate, 3-Strike Circuit Breaker & Cold-Start Blind Audit UI', () => {
  test('aggregates Gate Health across PASS/FAIL/BLOCKED/Pending Blind Audit and stays legacy-compatible', () => {
    const legacy = createSampleActiveSandbox()
    // Legacy v0.1/v0.2 branches have no gateReport/strikeState/auditBrief
    const legacyHealth = computeSandboxGateHealth(legacy)
    assert.equal(legacyHealth.totalBranches, 4) // excludes b_abandoned
    assert.equal(legacyHealth.passed, 0)
    assert.equal(legacyHealth.failed, 0)
    assert.equal(legacyHealth.halted, 0)
    assert.equal(legacyHealth.idle, 4)
    assert.equal(legacyHealth.pendingBlindAudit, 0)
    assert.equal(deriveBranchGateSummary(legacy.branches[0]).canLockOrMerge, true)
    assert.equal(formatGateStrikeBadge(legacy.branches[0]).tone, 'idle')
    assert.equal(formatReviewTrackBadge(legacy.branches[0]), null)

    // Populate v0.3.0 states across branches
    const v03 = createSampleActiveSandbox()
    v03.branches[0].gateReport = buildMockGateReport(v03.branches[0], 'pass_low', 0)
    v03.branches[1].gateReport = buildMockGateReport(v03.branches[1], 'pass_high', 0)
    v03.branches[1].auditBrief = {
      generatedAt: BASE_TIME + 10_000,
      riskLevel: 'high',
      reviewTrack: 'cold_start_blind',
      authorBot: v03.branches[1].assigneeBot,
      verifierStatus: 'pending',
      briefMarkdown: '# AUDIT_INDEX',
      mandatoryCommands: []
    }
    v03.branches[2].gateReport = buildMockGateReport(v03.branches[2], 'fail', 1)
    v03.branches[2].strikeState = {
      count: 1,
      phase: 'strike_1_repair',
      lastUpdatedAt: BASE_TIME + 12_000,
      history: []
    }
    v03.branches[3].gateReport = buildMockGateReport(v03.branches[3], 'fail', 3)
    v03.branches[3].strikeState = {
      count: 3,
      phase: 'strike_3_halted',
      haltedReason: '3 consecutive failures',
      lastUpdatedAt: BASE_TIME + 15_000,
      history: []
    }

    const health = computeSandboxGateHealth(v03)
    assert.equal(health.passed, 2)
    assert.equal(health.failed, 1)
    assert.equal(health.halted, 1)
    assert.equal(health.oracleDirect, 1)
    assert.equal(health.pendingBlindAudit, 3) // b_locked (pending) + b_discussing (high/fail) + b_draft (high/blocked)

    assert.equal(formatGateStrikeBadge(v03.branches[0]).label, 'Oxlint / Gate PASS')
    assert.equal(formatReviewTrackBadge(v03.branches[0])?.label, 'Oracle-Direct')
    assert.equal(formatGateStrikeBadge(v03.branches[2]).label, 'FAIL · Strike 1/3')
    assert.equal(formatReviewTrackBadge(v03.branches[1])?.label, '冷启动盲审')
    assert.equal(formatGateStrikeBadge(v03.branches[3]).label, '熔断 3/3')

    const haltedSummary = deriveBranchGateSummary(v03.branches[3])
    assert.equal(haltedSummary.isHalted, true)
    assert.equal(haltedSummary.canLockOrMerge, false)
    assert.ok(haltedSummary.lockOrMergeDisabledReason?.includes('Strike 3'))
  })

  test('filters anti-self-approval reviewer candidates across case and whitespace variants', () => {
    const bots: BotInfo[] = [
      { name: 'Sol6.2', agent: 'claude', purpose: 'Backend', chatsCount: 3 },
      { name: '  sol6.2  ', agent: 'claude', purpose: 'Duplicate casing', chatsCount: 1 },
      { name: 'Helium', agent: 'gemini', purpose: 'Visual', chatsCount: 2 },
      { name: 'Carbon', agent: 'gemini', purpose: 'Panel', chatsCount: 2 },
      { name: 'neon4', agent: 'gemini', purpose: 'Commander', chatsCount: 4 }
    ]
    const branch = {
      assigneeBot: 'Sol6.2',
      auditBrief: {
        generatedAt: BASE_TIME,
        riskLevel: 'high' as const,
        reviewTrack: 'cold_start_blind' as const,
        authorBot: '  SOL6.2 ',
        verifierStatus: 'pending' as const,
        briefMarkdown: '# AUDIT_INDEX',
        mandatoryCommands: []
      }
    }

    assert.equal(isSelfApprovalCandidate(branch, 'Sol6.2'), true)
    assert.equal(isSelfApprovalCandidate(branch, '  sol6.2  '), true)
    assert.equal(isSelfApprovalCandidate(branch, 'SOL6.2'), true)
    assert.equal(isSelfApprovalCandidate(branch, 'Carbon'), false)

    const eligible = getEligibleBlindReviewBots(branch, bots)
    assert.deepEqual(
      eligible.map((b) => b.name),
      ['Helium', 'Carbon', 'neon4']
    )
  })

  test('mini-graph reflects PASS / FAIL / BLOCKED gate indicators cleanly via createElementNS', () => {
    const sb = createSampleActiveSandbox()
    sb.branches[0].gateReport = buildMockGateReport(sb.branches[0], 'pass_low', 0)
    sb.branches[2].gateReport = buildMockGateReport(sb.branches[2], 'fail', 2)
    sb.branches[2].strikeState = {
      count: 2,
      phase: 'strike_2_escalate',
      lastUpdatedAt: BASE_TIME + 12_000,
      history: []
    }
    sb.branches[3].gateReport = buildMockGateReport(sb.branches[3], 'fail', 3)
    sb.branches[3].strikeState = {
      count: 3,
      phase: 'strike_3_halted',
      haltedReason: 'Tripped',
      lastUpdatedAt: BASE_TIME + 14_000,
      history: []
    }

    const layout = computeMiniGraphLayout(sb, { width: 320 })
    const doc = new FakeDocument('dark')
    const svg = renderMiniGraphSvg(doc as unknown as Document, layout, {
      selectedItem: null
    }) as unknown as FakeElement

    assert.equal(doc.innerHtmlWriteCount, 0)
    assert.ok(svg.findByTestId('mg-gate-dot-b_merged'))
    assert.ok(svg.findByTestId('mg-gate-dot-b_discussing'))
    assert.ok(svg.findByTestId('mg-gate-dot-b_draft'))
    assert.equal(svg.findByTestId('mg-gate-dot-b_locked'), null)
    assert.ok(svg.textContent.includes('✕ S2/3'))
    assert.ok(svg.textContent.includes('⛔ 熔断 3/3'))
  })

  test('runs full v0.3.0 Sidebar Gate, 3-Strike Circuit Breaker, Reset, Blind Audit & Anti-Self-Approval RPCs', async () => {
    const doc = new FakeDocument('dark')
    const root = doc.createElement('div')
    doc.body.appendChild(root)

    const harness = createMockBridge()
    const controller = mountSidebarPanel(root as unknown as HTMLElement, harness.bridge, {
      doc: doc as unknown as Document,
      initialTheme: 'dark'
    })
    await flushMicrotasks()

    // Overview Tab displays Gate Health Summary Strip & quick Run Gate button
    assert.ok(root.findByTestId('vein-gate-health-strip'))
    assert.ok(root.findByTestId('btn-vein-run-gate'))

    // Run Gate PASS (Oracle-Direct) on b_discussing
    harness.nextGateMode = 'pass_low'
    controller.actions.onSelectTab('forks')
    const runGateBtn = root.findByTestId('btn-run-gate-b_discussing')
    assert.ok(runGateBtn)
    runGateBtn.click()
    await flushMicrotasks()

    assert.ok(harness.requests.some((r) => r.name === 'cognivein.branch.runGate'))
    assert.ok(
      root.findByTestId('fork-gate-badge-b_discussing')?.textContent.includes('Oxlint / Gate PASS')
    )
    assert.ok(
      root.findByTestId('fork-track-badge-b_discussing')?.textContent.includes('Oracle-Direct')
    )

    // Now drive b_discussing through 3 consecutive FAILs -> Strike 1 -> Strike 2 -> Strike 3 (BLOCKED)
    harness.nextGateMode = 'fail'
    controller.actions.onRunBranchGate('b_discussing')
    await flushMicrotasks()
    assert.ok(
      root.findByTestId('fork-gate-badge-b_discussing')?.textContent.includes('FAIL · Strike 1/3')
    )

    // Open Branch Detail Panel -> check per-check results, violation card, Strike 1 repair dispatch
    controller.actions.onOpenBranchDetail('b_discussing')
    assert.ok(root.findByTestId('detail-gate-audit'))
    assert.ok(root.findByTestId('detail-strike-ladder'))
    assert.ok(root.findByTestId('detail-gate-checks'))
    assert.ok(root.findByTestId('detail-gate-violations'))
    assert.ok(root.textContent.includes('unicorn(no-new-array)'))

    const s1Btn = root.findByTestId('btn-dispatch-repair-s1')
    assert.ok(s1Btn)
    s1Btn.click()
    await flushMicrotasks()
    assert.ok(
      harness.requests.some(
        (r) =>
          r.name === 'cognivein.branch.dispatchRepair' &&
          (r.input as Record<string, unknown>).mode === 'strike1_local'
      )
    )

    // Strike 2 failure -> Cold-start escalation button visible & callable
    controller.actions.onRunBranchGate('b_discussing')
    await flushMicrotasks()
    const s2Btn = root.findByTestId('btn-dispatch-repair-s2')
    assert.ok(s2Btn)
    s2Btn.click()
    await flushMicrotasks()
    assert.ok(
      harness.requests.some(
        (r) =>
          r.name === 'cognivein.branch.dispatchRepair' &&
          (r.input as Record<string, unknown>).mode === 'strike2_cold_escalate'
      )
    )

    // Strike 3 failure -> Circuit breaker trips! Lock button MUST be disabled and Halt banner shown
    controller.actions.onRunBranchGate('b_discussing')
    await flushMicrotasks()
    assert.ok(root.findByTestId('detail-halt-banner'))
    const detailLockBtn = root.findByTestId('btn-detail-lock-b_discussing')
    assert.ok(detailLockBtn)
    assert.equal(detailLockBtn.disabled, true)

    // Attempted repair while halted is blocked with STRIKE_3_HALTED toast
    controller.actions.onDispatchRepair('b_discussing', 'strike1_local')
    assert.match(
      controller.getState().toasts[controller.getState().toasts.length - 1].text,
      /STRIKE_3_HALTED/
    )

    // Check Fork Card view also disables Lock button and shows Reset Strike button
    controller.actions.onCloseBranchDetail()
    const forkLockBtn = root.findByTestId('btn-lock-b_discussing')
    assert.ok(forkLockBtn)
    assert.equal(forkLockBtn.disabled, true)
    const forkResetBtn = root.findByTestId('btn-reset-strike-b_discussing')
    assert.ok(forkResetBtn)

    // Reset Strike -> restores Lock button and allows PASS gate run
    forkResetBtn.click()
    await flushMicrotasks()
    assert.ok(harness.requests.some((r) => r.name === 'cognivein.branch.resetStrike'))
    assert.equal(root.findByTestId('btn-lock-b_discussing')?.disabled, false)

    harness.nextGateMode = 'pass_high'
    controller.actions.onRunBranchGate('b_discussing')
    await flushMicrotasks()

    // Cold-Start Blind Audit in Branch Detail: generate AUDIT_INDEX.md, verify dropdown excludes assigneeBot ('Sol6.2')
    controller.actions.onOpenBranchDetail('b_discussing')
    const genAuditBtn = root.findByTestId('btn-generate-audit-brief')
    assert.ok(genAuditBtn)
    genAuditBtn.click()
    await flushMicrotasks()
    assert.ok(harness.requests.some((r) => r.name === 'cognivein.branch.generateAuditBrief'))
    assert.ok(root.findByTestId('audit-brief-preview')?.textContent.includes('# AUDIT_INDEX'))

    const verifierSelect = root.findByTestId('select-verifier-bot')
    assert.ok(verifierSelect)
    const verifierOptions = verifierSelect.childNodes.map((o) => o.value)
    assert.equal(verifierOptions.includes('Sol6.2'), false)
    assert.ok(verifierOptions.includes('Helium'))
    assert.ok(verifierOptions.includes('neon4'))

    // Attempt self-approval via action with whitespace/case variant -> blocked with SELF_APPROVAL_BLOCKED
    controller.actions.onUpdateBlindVerifyDraft(
      { branchId: 'b_discussing', verifierBot: '  sol6.2  ' },
      false
    )
    controller.actions.onSubmitBlindVerify('b_discussing')
    assert.match(
      controller.getState().toasts[controller.getState().toasts.length - 1].text,
      /SELF_APPROVAL_BLOCKED/
    )

    // Dispatch valid distinct blind reviewer ('Helium') and record verdict
    controller.actions.onUpdateBlindVerifyDraft(
      { branchId: 'b_discussing', verifierBot: 'Helium' },
      false
    )
    controller.actions.onSubmitBlindVerify('b_discussing')
    await flushMicrotasks()
    const blindVerifyReq = harness.requests.find(
      (r) => r.name === 'cognivein.branch.dispatchBlindVerify'
    )
    assert.ok(blindVerifyReq)
    const blindPayload = blindVerifyReq.input as {
      expectedCheckedAt?: number
      expectedCommitSha?: string
      expectedBriefGeneratedAt?: number
      expectedWorkspacePath?: string
      expectedHasGateReport?: boolean
    }
    assert.equal(
      typeof blindPayload.expectedCheckedAt,
      'number',
      'Sidebar dispatchBlindVerify must bind expectedCheckedAt to guard against stale UI state'
    )
    assert.equal(
      typeof blindPayload.expectedBriefGeneratedAt,
      'number',
      'Sidebar dispatchBlindVerify must bind expectedBriefGeneratedAt'
    )
    assert.equal(
      typeof blindPayload.expectedWorkspacePath,
      'string',
      'Sidebar dispatchBlindVerify must bind expectedWorkspacePath'
    )
    assert.equal(
      blindPayload.expectedHasGateReport,
      true,
      'Sidebar dispatchBlindVerify must bind expectedHasGateReport'
    )
    const repairReq = harness.requests.find((r) => r.name === 'cognivein.branch.dispatchRepair')
    assert.ok(repairReq)
    const repairPayload = repairReq.input as {
      expectedCheckedAt?: number
      expectedStage?: string
      expectedWorkspacePath?: string
      expectedHasGateReport?: boolean
    }
    assert.equal(
      typeof repairPayload.expectedCheckedAt,
      'number',
      'Sidebar dispatchRepair must bind expectedCheckedAt'
    )
    assert.equal(
      repairPayload.expectedStage,
      'strike_1_repair',
      'Sidebar dispatchRepair must bind expectedStage'
    )
    assert.equal(
      typeof repairPayload.expectedWorkspacePath,
      'string',
      'Sidebar dispatchRepair must bind expectedWorkspacePath'
    )
    assert.equal(
      repairPayload.expectedHasGateReport,
      true,
      'Sidebar dispatchRepair must bind expectedHasGateReport'
    )

    // Preserve verifyVerdictDraft across cognivein.updated refresh
    controller.actions.onOpenVerifyVerdictForm('b_discussing')
    controller.actions.onUpdateVerifyVerdictDraft({
      verifierBot: 'Helium',
      verdict: 'passed',
      summary: '盲审通过，零回归风险'
    })
    harness.emitUpdated({
      activeSandboxId: 'sb_active_1',
      activeBranches: 2,
      lockedPendingMerge: 1,
      archivedCount: 2,
      updatedAt: BASE_TIME + 250_000,
      gateFailedBranches: 0,
      haltedBranches: 0,
      pendingBlindAudits: 1
    })
    await flushMicrotasks()
    assert.equal(controller.getState().verifyVerdictDraft?.summary, '盲审通过，零回归风险')
    assert.equal(controller.getState().lastGateEventSummary?.pendingBlindAudits, 1)

    controller.actions.onSubmitVerifyVerdict('b_discussing')
    await flushMicrotasks()
    assert.ok(harness.requests.some((r) => r.name === 'cognivein.branch.recordVerifyVerdict'))
    assert.ok(root.textContent.includes('盲审通过'))
    assert.equal(doc.innerHtmlWriteCount, 0)

    controller.destroy()
  })

  test('renders untrusted XSS payloads in v0.3 gate violations and audit brief strictly as literal text', async () => {
    const xssPayload = '<img src=x onerror="alert(99)">'
    const sb = createSampleActiveSandbox()
    const br = sb.branches[2]
    br.gateReport = buildMockGateReport(br, 'fail', 3)
    br.gateReport.violations[0].message = `违规 ${xssPayload}`
    br.gateReport.violations[0].fixHint = `建议 ${xssPayload}`
    br.strikeState = {
      count: 3,
      phase: 'strike_3_halted',
      haltedReason: `熔断 ${xssPayload}`,
      lastUpdatedAt: BASE_TIME + 15_000,
      history: []
    }
    br.auditBrief = {
      generatedAt: BASE_TIME + 16_000,
      riskLevel: 'high',
      reviewTrack: 'cold_start_blind',
      authorBot: br.assigneeBot,
      verifierStatus: 'pending',
      briefMarkdown: `# AUDIT_INDEX\n${xssPayload}`,
      mandatoryCommands: []
    }

    const doc = new FakeDocument('light')
    const root = doc.createElement('div')
    doc.body.appendChild(root)
    const harness = createMockBridge({
      activeSandboxId: sb.id,
      sandboxes: [sb],
      updatedAt: BASE_TIME + 20_000
    })

    const controller = mountSidebarPanel(root as unknown as HTMLElement, harness.bridge, {
      doc: doc as unknown as Document,
      initialTheme: 'light'
    })
    await flushMicrotasks()

    controller.actions.onOpenBranchDetail(br.id)
    controller.actions.onToggleDetailAuditBrief()
    assert.equal(doc.innerHtmlWriteCount, 0)
    assert.ok(root.textContent.includes(xssPayload))
    assert.equal(root.findAll((el) => el.tagName === 'img').length, 0)

    controller.destroy()
  })

  test('distinguishes gateReport blocked (missing tool/timeout) from strike_3_halted circuit breaker', () => {
    const sb = createSampleActiveSandbox()
    const br = sb.branches[1]
    br.gateReport = {
      ...buildMockGateReport(br, 'fail', 0),
      status: 'blocked'
    }
    br.strikeState = {
      count: 0,
      phase: 'ok',
      lastUpdatedAt: BASE_TIME + 5000,
      history: []
    }
    const summary = deriveBranchGateSummary(br)
    assert.equal(summary.gateStatus, 'blocked')
    assert.equal(summary.isHalted, false)
    assert.equal(summary.canLockOrMerge, true)
    const badge = formatGateStrikeBadge(br)
    assert.equal(badge.label, '门禁受阻')
    assert.equal(badge.tone, 'blocked')

    // Mini-graph renders ⚠ 门禁受阻 (not ⛔ 熔断 3/3) for non-halted blocked branches
    const doc = new FakeDocument()
    const layout = computeMiniGraphLayout(sb, { width: 320 })
    const svg = renderMiniGraphSvg(doc as unknown as Document, layout, {
      selectedItem: null,
      onSelect: () => {}
    })
    assert.ok(svg.textContent.includes('⚠ 门禁受阻'))
    assert.ok(!svg.textContent.includes('⛔ 熔断 3/3'))

    // Verify verdict draft invalidates automatically when commitSha or verifierDispatchId changes on refresh
    const sbWithDispatch = createSampleActiveSandbox()
    const targetBr = sbWithDispatch.branches[1]
    targetBr.auditBrief = {
      generatedAt: BASE_TIME + 6000,
      commitSha: 'sha_commit_A',
      riskLevel: 'high',
      reviewTrack: 'cold_start_blind',
      authorBot: targetBr.assigneeBot,
      verifierBot: 'Carbon',
      verifierDispatchId: 'msg_dispatch_A',
      verifierStatus: 'dispatched',
      briefMarkdown: '# A',
      mandatoryCommands: []
    }
    const baseStore: CogniVeinStoreState = {
      activeSandboxId: sbWithDispatch.id,
      sandboxes: [sbWithDispatch],
      updatedAt: BASE_TIME + 6000
    }
    const basePanel = applyHydration(createInitialState(), {
      state: baseStore,
      bots: createSampleBots(),
      workspace: null
    })
    const withPinnedDraft = {
      ...basePanel,
      verifyVerdictDraft: {
        sandboxId: sbWithDispatch.id,
        branchId: targetBr.id,
        commitSha: 'sha_commit_A',
        verifierDispatchId: 'msg_dispatch_A',
        verifierBot: 'Carbon',
        verdict: 'passed' as const,
        summary: 'I reviewed A'
      }
    }
    // Same commit & dispatch keeps draft intact
    const kept = applyStoreUpdate(withPinnedDraft, baseStore)
    assert.equal(kept.verifyVerdictDraft?.summary, 'I reviewed A')

    // New commit & dispatch invalidates stale draft immediately
    const driftedStore = structuredClone(baseStore)
    const driftedBr = driftedStore.sandboxes[0].branches[1]
    driftedBr.auditBrief!.commitSha = 'sha_commit_B'
    driftedBr.auditBrief!.verifierDispatchId = 'msg_dispatch_B'
    const cleared = applyStoreUpdate(withPinnedDraft, driftedStore)
    assert.equal(cleared.verifyVerdictDraft, null)

    // Round-5 P2: legacy unverified `passed` record (verifiedAuditBranches[key] === false) renders as 历史记录 · 未核验
    const legacySb = createSampleActiveSandbox()
    const legacyBr = legacySb.branches[2]
    legacyBr.auditBrief = {
      generatedAt: BASE_TIME + 7000,
      commitSha: 'sha_legacy',
      riskLevel: 'high',
      reviewTrack: 'cold_start_blind',
      authorBot: legacyBr.assigneeBot,
      verifierBot: 'Carbon',
      verifierDispatchId: 'OLD_MSG',
      verifierStatus: 'passed',
      briefMarkdown: '# legacy',
      mandatoryCommands: []
    }
    const legacyHealth = computeSandboxGateHealth(legacySb, {
      [`${legacySb.id}/${legacyBr.id}`]: false
    })
    assert.equal(
      legacyHealth.blindAuditPassed,
      0,
      'Unverified legacy passed record must NOT count toward live blindAuditPassed'
    )
    const legacySummary = deriveBranchGateSummary(legacyBr, { isAuditVerified: false })
    assert.equal(legacySummary.isUnverifiedLegacyAudit, true)
    assert.equal(legacySummary.isPendingBlindAudit, true)
  })
})

/* -------------------------------------------------------------------------- */
/*  6. v0.4.0 Live Mission Sync Grouping & Read-Only Sidebar Tests            */
/* -------------------------------------------------------------------------- */

describe('v0.4.0 — Sidebar Live Mission Grouping, Refresh, Promote & Zero-innerHTML', () => {
  test('groups live missions ahead of local sandboxes, triggers refreshLiveMissions & promoteLiveMission, and guards read-only actions', async () => {
    const manualSb = createSampleActiveSandbox({
      id: 'sb_manual_local',
      title: '手工本地架构沙盘',
      updatedAt: BASE_TIME + 99_000
    })
    const liveWorking: CogniVeinSandbox = {
      schemaVersion: 1,
      id: 'live_item_42',
      title: '#42 · 实现 v0.4.0 Live Mission Sync',
      goal: '点击状态栏打开真实活跃任务',
      status: 'active',
      tags: ['实时任务', '进行中', 'neon4'],
      mainNodes: [
        {
          id: 'n_item_42_goal',
          kind: 'goal',
          title: '#42 · 实现 v0.4.0 Live Mission Sync',
          summary: '[进行中] 负责 @neon4',
          createdAt: BASE_TIME,
          updatedAt: BASE_TIME + 5000
        }
      ],
      branches: [
        {
          id: 'b_item_42_root',
          parentMainNodeId: 'n_item_42_goal',
          title: '实现 v0.4.0 Live Mission Sync',
          question: '点击状态栏打开真实活跃任务',
          assigneeBot: 'neon4',
          laneColor: 'teal',
          status: 'discussing',
          contextBrief: '# brief',
          replies: [],
          workLog: [
            {
              id: 'w_42_1',
              kind: 'code',
              status: 'in_progress',
              title: '执行工具 edit_file · live-missions.ts',
              actor: 'gemini',
              timestamp: BASE_TIME + 5000
            }
          ],
          createdAt: BASE_TIME,
          updatedAt: BASE_TIME + 5000
        }
      ],
      liveMission: {
        readonly: true,
        itemNumber: 42,
        itemUid: 'uid_42',
        ownerBot: 'neon4',
        itemStatus: 'in_progress',
        activeWorkersCount: 2,
        totalWorkersCount: 3,
        syncedAt: BASE_TIME + 5000,
        source: 'agent-loft-live'
      },
      createdAt: BASE_TIME,
      updatedAt: BASE_TIME + 5000
    }
    const liveNeedsYou: CogniVeinSandbox = {
      ...structuredClone(liveWorking),
      id: 'live_item_55',
      title: '#55 · 确认发布节奏',
      liveMission: {
        readonly: true,
        itemNumber: 55,
        ownerBot: 'Sol6.2',
        itemStatus: 'needs_you',
        questionGist: '是否立即发布 v0.4.0？',
        activeWorkersCount: 0,
        totalWorkersCount: 1,
        syncedAt: BASE_TIME + 4000,
        source: 'agent-loft-live'
      }
    }

    // Selector tests: live missions stay in worker-ranked order ahead of manual sandboxes
    const storeState: CogniVeinStoreState = {
      activeSandboxId: 'live_item_42',
      sandboxes: [liveWorking, liveNeedsYou, manualSb],
      updatedAt: BASE_TIME + 99_000
    }
    assert.equal(isLiveMissionSandbox(liveWorking), true)
    assert.equal(isLiveMissionSandbox(manualSb), false)
    assert.deepEqual(
      getLiveMissionSandboxes({ store: storeState }).map((s) => s.id),
      ['live_item_42', 'live_item_55']
    )
    assert.deepEqual(
      getManualActiveSandboxes({ store: storeState }).map((s) => s.id),
      ['sb_manual_local']
    )
    assert.deepEqual(
      getActiveSandboxes({ store: storeState }).map((s) => s.id),
      ['live_item_42', 'live_item_55', 'sb_manual_local']
    )

    // Mount sidebar panel with live missions + manual sandbox
    const dom = new FakeDocument()
    const root = dom.createElement('div')
    const rpcCalls: Array<{ name: string; input: unknown }> = []
    let promotedSb: CogniVeinSandbox | null = null

    const bridge: PanelHostBridge = {
      on: () => ({ dispose() {} }),
      plugin: {
        on: () => ({ dispose() {} }),
        async request(name: string, input?: unknown) {
          rpcCalls.push({ name, input })
          if (name === 'cognivein.state.get' || name === 'cognivein.refreshLiveMissions') {
            return {
              state: {
                activeSandboxId: promotedSb ? promotedSb.id : storeState.activeSandboxId,
                sandboxes: promotedSb
                  ? [liveWorking, liveNeedsYou, promotedSb, manualSb]
                  : storeState.sandboxes,
                updatedAt: BASE_TIME + 100_000
              },
              bots: createSampleBots(),
              workspace: { displayName: 'agent-loft-cognivein', branch: 'feat/v040-live-missions' },
              liveMeta: {
                activeMissionsCount: 2,
                runningWorkersCount: 2,
                needsYouCount: 1,
                lastSyncedAt: BASE_TIME + 5000,
                syncing: false
              }
            }
          }
          if (name === 'cognivein.promoteLiveMission') {
            promotedSb = {
              ...structuredClone(liveWorking),
              id: 'sb_promoted_42'
            }
            delete promotedSb.liveMission
            return {
              sandbox: promotedSb,
              state: {
                activeSandboxId: promotedSb.id,
                sandboxes: [liveWorking, liveNeedsYou, promotedSb, manualSb],
                updatedAt: BASE_TIME + 101_000
              }
            }
          }
          if (name === 'cognivein.sandbox.openInEditor') {
            return { opened: true, filePath: 'cognivein-live_item_42.cognivein.json' }
          }
          throw new Error(`unexpected rpc: ${name}`)
        }
      }
    }

    const controller = mountSidebarPanel(root as unknown as HTMLElement, bridge, {
      doc: dom as unknown as Document,
      initialTheme: 'dark'
    })
    await flushMicrotasks()

    assert.equal(
      dom.innerHtmlWriteCount,
      0,
      'Sidebar live mission rendering MUST use zero innerHTML'
    )
    const liveSection = root.findByTestId('live-missions-section')
    assert.ok(liveSection, 'Live Missions grouped section must render')
    assert.ok(liveSection.textContent.includes('实时任务（自动同步）'))
    assert.ok(root.findByTestId('live-mission-card-42')?.textContent.includes('进行中'))
    assert.ok(root.findByTestId('live-mission-card-42')?.textContent.includes('⚡ 2 运行中'))
    assert.ok(root.findByTestId('live-mission-card-55')?.textContent.includes('待拍板'))
    assert.ok(root.findByTestId('local-sandboxes-section')?.textContent.includes('本地沙盘'))

    // Read-only live mission hides destructive edit buttons in hero card
    assert.equal(root.findByTestId('btn-open-fork'), null)
    assert.equal(root.findByTestId('btn-toggle-archive'), null)
    assert.equal(root.findByTestId('btn-vein-run-gate'), null)

    // Refresh button triggers cognivein.refreshLiveMissions
    const refreshLiveBtn = root.findByTestId('btn-refresh-live-missions')
    assert.ok(refreshLiveBtn)
    refreshLiveBtn.click()
    await flushMicrotasks()
    assert.ok(rpcCalls.some((c) => c.name === 'cognivein.refreshLiveMissions'))

    // Wide-screen view button opens live mission in editor
    const openLiveBtn = root.findByTestId('btn-live-open-42')
    assert.ok(openLiveBtn)
    openLiveBtn.click()
    await flushMicrotasks()
    assert.ok(
      rpcCalls.some(
        (c) =>
          c.name === 'cognivein.sandbox.openInEditor' &&
          (c.input as { sandboxId: string }).sandboxId === 'live_item_42'
      )
    )

    // Promote button clones live mission into editable local sandbox and restores edit buttons
    const promoteBtn = root.findByTestId('btn-live-promote-42')
    assert.ok(promoteBtn)
    promoteBtn.click()
    await flushMicrotasks()
    assert.ok(
      rpcCalls.some(
        (c) =>
          c.name === 'cognivein.promoteLiveMission' &&
          (c.input as { sandboxId: string }).sandboxId === 'live_item_42'
      )
    )
    assert.equal(controller.getState().store.activeSandboxId, 'sb_promoted_42')
    assert.ok(
      root.findByTestId('btn-open-fork'),
      'Promoted editable sandbox restores manual edit controls'
    )

    controller.destroy()
  })

  test('v0.4.0 Round-2: monotonic stateSeq prevents push rollback, 0-live error/truncation banner + retry, strict liveMission.readonly detection, disabled gate/audit controls, and promote open-failure notice', async () => {
    const manualSb = createSampleActiveSandbox({
      id: 'sb_manual_local',
      title: '本地手工沙盘',
      updatedAt: BASE_TIME + 50_000
    })
    const legacyNamedSb = createSampleActiveSandbox({
      id: 'live_item_legacy',
      title: '旧版手工命名的 live_item_legacy 沙盘',
      updatedAt: BASE_TIME + 60_000
    })
    const liveSb: CogniVeinSandbox = {
      schemaVersion: 1,
      id: 'live_item_42',
      title: '#42 · 实时任务镜像',
      goal: '只读实时镜像测试',
      status: 'active',
      tags: ['实时任务'],
      mainNodes: [
        {
          id: 'n_item_42_goal',
          kind: 'goal',
          title: '#42 · 实时任务镜像',
          summary: '[进行中]',
          createdAt: BASE_TIME,
          updatedAt: BASE_TIME + 2000
        }
      ],
      branches: [
        {
          id: 'b_item_42_root',
          parentMainNodeId: 'n_item_42_goal',
          title: '实时任务根分支',
          question: '测试只读控制',
          assigneeBot: 'neon4',
          laneColor: 'teal',
          status: 'discussing',
          contextBrief: '# brief',
          replies: [],
          workLog: [],
          createdAt: BASE_TIME,
          updatedAt: BASE_TIME + 2000
        }
      ],
      liveMission: {
        readonly: true,
        itemNumber: 42,
        ownerBot: 'neon4',
        itemStatus: 'in_progress',
        activeWorkersCount: 1,
        totalWorkersCount: 1,
        syncedAt: BASE_TIME + 2000,
        source: 'agent-loft-live'
      },
      createdAt: BASE_TIME,
      updatedAt: BASE_TIME + 2000
    }

    // 1. Strict liveMission.readonly detection: legacy live_item_legacy (no liveMission) is a normal local sandbox!
    assert.equal(isLiveMissionSandbox(liveSb), true)
    assert.equal(isLiveMissionSandbox(legacyNamedSb), false)
    const mixedStore: CogniVeinStoreState = {
      activeSandboxId: 'live_item_legacy',
      sandboxes: [liveSb, legacyNamedSb, manualSb],
      updatedAt: BASE_TIME + 60_000
    }
    assert.deepEqual(
      getLiveMissionSandboxes({ store: mixedStore }).map((s) => s.id),
      ['live_item_42']
    )
    assert.deepEqual(
      getManualActiveSandboxes({ store: mixedStore }).map((s) => s.id),
      ['live_item_legacy', 'sb_manual_local']
    )

    // 2. Sidebar renders live error banner + truncation notice + retry button even with 0 live missions AND keeps live_item_legacy editable
    {
      const dom = new FakeDocument()
      const root = dom.createElement('div')
      let refreshCount = 0
      const bridge: PanelHostBridge = {
        on: () => ({ dispose() {} }),
        plugin: {
          on: () => ({ dispose() {} }),
          async request(name: string) {
            if (name === 'cognivein.refreshLiveMissions') refreshCount += 1
            return {
              state: {
                activeSandboxId: 'live_item_legacy',
                sandboxes: [legacyNamedSb],
                updatedAt: BASE_TIME + 60_000
              },
              bots: createSampleBots(),
              workspace: { displayName: 'ws', branch: 'main' },
              liveMeta: {
                activeMissionsCount: 0,
                runningWorkersCount: 0,
                needsYouCount: 0,
                lastSyncedAt: null,
                syncing: false,
                error: 'bot item list 全部失败',
                truncated: true,
                worktreesTruncated: true
              }
            }
          }
        }
      }
      const ctrl = mountSidebarPanel(root as unknown as HTMLElement, bridge, {
        doc: dom as unknown as Document,
        initialTheme: 'dark'
      })
      await flushMicrotasks()

      const liveSec = root.findByTestId('live-missions-section')
      assert.ok(
        liveSec,
        'Live missions section MUST render even with 0 live missions when liveMeta exists'
      )
      assert.ok(
        root.findByTestId('live-missions-error')?.textContent.includes('bot item list 全部失败'),
        'Inline error notice MUST render when liveMeta.error is set'
      )
      assert.ok(
        root.findByTestId('live-truncated-badge')?.textContent.includes('截断'),
        'Truncation badge MUST render when liveMeta.truncated/worktreesTruncated is set'
      )
      const retryBtn = root.findByTestId('btn-refresh-live-missions')
      assert.ok(retryBtn, 'Refresh retry button MUST be present even with 0 live missions')
      retryBtn.click()
      await flushMicrotasks()
      assert.equal(refreshCount, 1)

      // live_item_legacy remains 100% editable (shows fork, archive, run-gate buttons)
      assert.ok(root.findByTestId('btn-open-fork'))
      assert.ok(root.findByTestId('btn-toggle-archive'))
      assert.ok(root.findByTestId('btn-vein-run-gate'))

      ctrl.destroy()
    }

    // 3. Monotonic stateSeq: delayed push-triggered state.get NEVER rolls back newer user sandbox selection;
    //    Read-only live mirror disables gate/audit/lock buttons across inspector, fork cards, and branch detail;
    //    promoteLiveMission open failure shows warning toast cleanly
    {
      const dom = new FakeDocument()
      const root = dom.createElement('div')
      const hookRefs: {
        pushHandler: ((evt: unknown) => void) | null
        resolveDelayedPushGet: ((val: unknown) => void) | null
      } = {
        pushHandler: null,
        resolveDelayedPushGet: null
      }
      let stateGetCount = 0
      const rpcCalls: string[] = []

      const bridge: PanelHostBridge = {
        on: () => ({ dispose() {} }),
        plugin: {
          on: (event: string, fn: (evt: unknown) => void) => {
            if (event === 'cognivein.updated') hookRefs.pushHandler = fn
            return { dispose() {} }
          },
          async request(name: string, input?: unknown) {
            rpcCalls.push(name)
            if (name === 'cognivein.state.get') {
              stateGetCount += 1
              if (stateGetCount === 2) {
                return await new Promise((resolve) => {
                  hookRefs.resolveDelayedPushGet = resolve
                })
              }
              return {
                state: {
                  activeSandboxId: 'live_item_42',
                  sandboxes: [liveSb, manualSb],
                  updatedAt: BASE_TIME + 70_000
                },
                bots: createSampleBots(),
                workspace: { displayName: 'ws', branch: 'main' },
                liveMeta: {
                  activeMissionsCount: 1,
                  runningWorkersCount: 1,
                  needsYouCount: 0,
                  lastSyncedAt: BASE_TIME + 70_000,
                  syncing: false
                }
              }
            }
            if (name === 'cognivein.sandbox.select') {
              const targetId = (input as { sandboxId: string }).sandboxId
              return {
                state: {
                  activeSandboxId: targetId,
                  sandboxes: [liveSb, manualSb],
                  updatedAt: BASE_TIME + 75_000
                }
              }
            }
            if (name === 'cognivein.promoteLiveMission') {
              const promoted = { ...structuredClone(liveSb), id: 'sb_promoted_no_open' }
              delete promoted.liveMission
              return {
                ok: true,
                sandbox: promoted,
                state: {
                  activeSandboxId: promoted.id,
                  sandboxes: [liveSb, promoted, manualSb],
                  updatedAt: BASE_TIME + 80_000
                },
                opened: false,
                openError: 'open_failed_in_panel'
              }
            }
            throw new Error(`unexpected rpc: ${name}`)
          }
        }
      }

      const ctrl = mountSidebarPanel(root as unknown as HTMLElement, bridge, {
        doc: dom as unknown as Document,
        initialTheme: 'dark'
      })
      await flushMicrotasks()
      assert.equal(ctrl.getState().store.activeSandboxId, 'live_item_42')

      // Check read-only gate/audit/lock controls on live mirror across inspector, fork card, and branch detail!
      ctrl.actions.onSelectGraphItem({ kind: 'branch', id: 'b_item_42_root' })
      const inspGateBtn = root.findByTestId('btn-inspector-run-gate-b_item_42_root')
      assert.ok(inspGateBtn)
      assert.equal(
        inspGateBtn.disabled,
        true,
        'Inspector run-gate button MUST be disabled on live mirror'
      )

      ctrl.selectTab('forks')
      const forkGateBtn = root.findByTestId('btn-run-gate-b_item_42_root')
      assert.ok(forkGateBtn)
      assert.equal(
        forkGateBtn.disabled,
        true,
        'Fork card run-gate button MUST be disabled on live mirror'
      )

      ctrl.actions.onOpenBranchDetail('b_item_42_root')
      assert.equal(
        root.findByTestId('btn-detail-run-gate')?.disabled,
        true,
        'Detail run-gate button MUST be disabled on live mirror'
      )
      assert.equal(
        root.findByTestId('btn-generate-audit-brief')?.disabled,
        true,
        'Detail generate-audit-brief button MUST be disabled on live mirror'
      )
      assert.equal(
        root.findByTestId('blind-verify-controls'),
        null,
        'Blind verify controls MUST be hidden on live mirror'
      )
      assert.equal(
        root.findByTestId('btn-detail-lock-b_item_42_root'),
        null,
        'Detail lock button MUST be hidden on live mirror'
      )

      // Direct controller guard ensures 0 mutating gate RPCs sent on live mirror
      ctrl.actions.onRunBranchGate('b_item_42_root')
      ctrl.actions.onGenerateAuditBrief('b_item_42_root')
      await flushMicrotasks()
      assert.equal(rpcCalls.includes('cognivein.branch.runGate'), false)
      assert.equal(rpcCalls.includes('cognivein.branch.generateAuditBrief'), false)

      // Back to Vein tab -> fire push event so state.get (#2) is in-flight
      ctrl.selectTab('vein')
      assert.ok(hookRefs.pushHandler)
      hookRefs.pushHandler({ updatedAt: BASE_TIME + 72_000 })
      await flushMicrotasks()
      assert.ok(hookRefs.resolveDelayedPushGet, 'Push-triggered state.get should be in-flight')

      // User clicks switch to local sandbox BEFORE push state.get resolves
      const switchLocalBtn = root.findByTestId('btn-switch-local-sandbox')
      assert.ok(switchLocalBtn)
      switchLocalBtn.click()
      await flushMicrotasks()
      assert.equal(ctrl.getState().store.activeSandboxId, 'sb_manual_local')

      // Now deliver stale push-triggered state.get pointing back to live_item_42
      hookRefs.resolveDelayedPushGet({
        state: {
          activeSandboxId: 'live_item_42',
          sandboxes: [liveSb, manualSb],
          updatedAt: BASE_TIME + 71_000
        },
        bots: createSampleBots(),
        workspace: { displayName: 'ws', branch: 'main' },
        liveMeta: {
          activeMissionsCount: 1,
          runningWorkersCount: 1,
          needsYouCount: 0,
          lastSyncedAt: BASE_TIME + 71_000,
          syncing: false
        }
      })
      await flushMicrotasks()

      assert.equal(
        ctrl.getState().store.activeSandboxId,
        'sb_manual_local',
        'Delayed push-triggered state.get MUST NOT roll back newer user local sandbox selection'
      )

      // Promote live mission returning opened: false surfaces warning toast cleanly
      ctrl.actions.onPromoteLiveMission('live_item_42')
      await flushMicrotasks()
      const lastToast = ctrl.getState().toasts[ctrl.getState().toasts.length - 1]
      assert.ok(lastToast)
      assert.equal(lastToast.tone, 'warning')
      assert.ok(lastToast.text.includes('但打开新文件失败'))
      assert.ok(lastToast.text.includes('open_failed_in_panel'))

      ctrl.destroy()
    }

    // 4. Round-3 P2-2: Delayed promoteLiveMission RPC STILL surfaces openError warning toast
    //    even when a concurrent push-triggered state.get resolves FIRST!
    {
      const dom = new FakeDocument()
      const root = dom.createElement('div')
      const hooks: {
        pushHandler: ((evt: unknown) => void) | null
        resolveDelayedPromote: ((val: unknown) => void) | null
      } = {
        pushHandler: null,
        resolveDelayedPromote: null
      }
      const promoted = { ...structuredClone(liveSb), id: 'sb_promoted_delayed_race' }
      delete promoted.liveMission

      const bridge: PanelHostBridge = {
        on: () => ({ dispose() {} }),
        plugin: {
          on: (event: string, fn: (evt: unknown) => void) => {
            if (event === 'cognivein.updated') hooks.pushHandler = fn
            return { dispose() {} }
          },
          async request(name: string) {
            if (name === 'cognivein.state.get') {
              return {
                state: {
                  activeSandboxId: promoted.id,
                  sandboxes: [liveSb, promoted, manualSb],
                  updatedAt: BASE_TIME + 90_000
                },
                bots: createSampleBots(),
                workspace: { displayName: 'ws', branch: 'main' },
                liveMeta: {
                  activeMissionsCount: 1,
                  runningWorkersCount: 1,
                  needsYouCount: 0,
                  lastSyncedAt: BASE_TIME + 90_000,
                  syncing: false
                }
              }
            }
            if (name === 'cognivein.promoteLiveMission') {
              return await new Promise((resolve) => {
                hooks.resolveDelayedPromote = resolve
              })
            }
            throw new Error(`unexpected rpc: ${name}`)
          }
        }
      }

      const ctrl = mountSidebarPanel(root as unknown as HTMLElement, bridge, {
        doc: dom as unknown as Document,
        initialTheme: 'dark'
      })
      await flushMicrotasks()

      // Start promote RPC (stays pending)
      ctrl.actions.onPromoteLiveMission('live_item_42')
      await flushMicrotasks()
      assert.ok(hooks.resolveDelayedPromote, 'promoteLiveMission RPC should be in-flight')

      // Concurrent push-triggered state.get arrives and resolves FIRST (advancing latestAppliedStateSeq)
      assert.ok(hooks.pushHandler)
      hooks.pushHandler({ updatedAt: BASE_TIME + 91_000 })
      await flushMicrotasks()
      assert.equal(ctrl.getState().store.activeSandboxId, promoted.id)

      // Now delayed promoteLiveMission resolves with opened:false + openError
      hooks.resolveDelayedPromote({
        ok: true,
        sandbox: promoted,
        state: {
          activeSandboxId: promoted.id,
          sandboxes: [liveSb, promoted, manualSb],
          updatedAt: BASE_TIME + 90_000
        },
        opened: false,
        openError: 'delayed_open_failed_still_visible'
      })
      await flushMicrotasks()

      const toast = ctrl.getState().toasts[ctrl.getState().toasts.length - 1]
      assert.ok(toast, 'Delayed promoteLiveMission warning toast MUST NOT be swallowed')
      assert.equal(toast.tone, 'warning')
      assert.ok(toast.text.includes('但打开新文件失败'))
      assert.ok(toast.text.includes('delayed_open_failed_still_visible'))

      // Also verify opened:true + non-fatal openError surfaces warning toast cleanly
      ctrl.actions.onPromoteLiveMission('live_item_42')
      await flushMicrotasks()
      assert.ok(hooks.resolveDelayedPromote)
      hooks.resolveDelayedPromote({
        ok: true,
        sandbox: promoted,
        opened: true,
        openError: '路径记录未持久化：storage_err'
      })
      await flushMicrotasks()
      const warnToast = ctrl.getState().toasts[ctrl.getState().toasts.length - 1]
      assert.equal(warnToast.tone, 'warning')
      assert.ok(warnToast.text.includes('已另存为可编辑本地沙盘'))
      assert.ok(warnToast.text.includes('storage_err'))

      ctrl.destroy()
    }

    // 5. Round-4 P2-1: Sidebar card subline strictly follows itemStatus (needs_you -> questionGist,
    //    waiting -> waitText, in_progress -> neither) so stale questionGist never overrides waiting
    {
      const dom = new FakeDocument()
      const root = dom.createElement('div')
      const waitingWithStaleQuestion: CogniVeinSandbox = {
        ...structuredClone(liveSb),
        id: 'live_item_51',
        title: '#51 · 等待中任务',
        liveMission: {
          readonly: true,
          itemNumber: 51,
          itemUid: 'u51',
          ownerBot: 'neon4',
          itemStatus: 'waiting',
          questionGist: 'STALE_QUESTION_SHOULD_NOT_SHOW',
          waitText: '等待 CI 绿灯',
          activeWorkersCount: 0,
          totalWorkersCount: 0,
          syncedAt: BASE_TIME + 95_000,
          source: 'agent-loft-live'
        }
      }
      const inProgressWithStaleQuestion: CogniVeinSandbox = {
        ...structuredClone(liveSb),
        id: 'live_item_52',
        title: '#52 · 进行中任务',
        liveMission: {
          readonly: true,
          itemNumber: 52,
          itemUid: 'u52',
          ownerBot: 'neon4',
          itemStatus: 'in_progress',
          questionGist: 'STALE_IN_PROGRESS_QUESTION',
          waitText: 'STALE_IN_PROGRESS_WAIT',
          activeWorkersCount: 1,
          totalWorkersCount: 1,
          syncedAt: BASE_TIME + 96_000,
          source: 'agent-loft-live'
        }
      }

      const bridge: PanelHostBridge = {
        on: () => ({ dispose() {} }),
        plugin: {
          on: () => ({ dispose() {} }),
          async request(name: string) {
            if (name === 'cognivein.state.get') {
              return {
                state: {
                  activeSandboxId: waitingWithStaleQuestion.id,
                  sandboxes: [waitingWithStaleQuestion, inProgressWithStaleQuestion, manualSb],
                  updatedAt: BASE_TIME + 96_000
                },
                bots: createSampleBots(),
                workspace: { displayName: 'ws', branch: 'main' },
                liveMeta: {
                  activeMissionsCount: 2,
                  runningWorkersCount: 1,
                  needsYouCount: 0,
                  lastSyncedAt: BASE_TIME + 96_000,
                  syncing: false
                }
              }
            }
            return {}
          }
        }
      }

      const ctrl = mountSidebarPanel(root as unknown as HTMLElement, bridge, {
        doc: dom as unknown as Document,
        initialTheme: 'dark'
      })
      await flushMicrotasks()

      const card51 = root.findByTestId('live-mission-card-51')
      assert.ok(card51)
      const text51 = card51.textContent
      assert.ok(text51.includes('等待：等待 CI 绿灯'), 'Waiting card MUST show waitText')
      assert.equal(
        text51.includes('STALE_QUESTION_SHOULD_NOT_SHOW'),
        false,
        'Stale questionGist MUST NOT override waiting reason'
      )

      const card52 = root.findByTestId('live-mission-card-52')
      assert.ok(card52)
      const text52 = card52.textContent
      assert.equal(text52.includes('STALE_IN_PROGRESS_QUESTION'), false)
      assert.equal(text52.includes('STALE_IN_PROGRESS_WAIT'), false)

      ctrl.destroy()
    }
  })

  test('P1-3: hidden sidebar defers hydrate until visibilitychange, cleans up listener on destroy, and renderPanel preserves .cv-body scrollTop', async () => {
    const dom = new FakeDocument('dark')
    const root = dom.createElement('div')
    dom.body.appendChild(root)

    let stateGetCalls = 0
    let onUpdatedHandler: ((evt: unknown) => void) | null = null
    const sampleSb = createSampleActiveSandbox()

    const bridge: PanelHostBridge = {
      on: () => ({ dispose() {} }),
      plugin: {
        on(event: string, fn: (payload: unknown) => void) {
          if (event === 'cognivein.updated') onUpdatedHandler = fn
          return {
            dispose() {
              if (onUpdatedHandler === fn) onUpdatedHandler = null
            }
          }
        },
        async request(name: string) {
          if (name === 'cognivein.state.get') {
            stateGetCalls += 1
            return {
              state: {
                activeSandboxId: sampleSb.id,
                sandboxes: [sampleSb],
                updatedAt: BASE_TIME + stateGetCalls * 1000
              },
              bots: createSampleBots(),
              workspace: { displayName: 'ws', branch: 'main' }
            }
          }
          return {}
        }
      }
    }

    const ctrl = mountSidebarPanel(root as unknown as HTMLElement, bridge, {
      doc: dom as unknown as Document,
      initialTheme: 'dark'
    })
    await flushMicrotasks()
    assert.equal(stateGetCalls, 1)
    assert.equal(dom.listenerCount('visibilitychange'), 1)

    // Scroll .cv-body while visible, then simulate live push while visible -> scrollTop preserved!
    const bodyBefore = root.querySelector('.cv-body')
    assert.ok(bodyBefore)
    bodyBefore!.scrollTop = 180
    onUpdatedHandler!({ updatedAt: BASE_TIME + 5000 })
    await flushMicrotasks()
    assert.equal(stateGetCalls, 2)
    const bodyAfterVisiblePush = root.querySelector('.cv-body')
    assert.equal(bodyAfterVisiblePush?.scrollTop, 180, '.cv-body scrollTop must survive re-render')

    // Hide sidebar -> 3 cognivein.updated pushes must NOT call state.get!
    dom.visibilityState = 'hidden'
    onUpdatedHandler!({ updatedAt: BASE_TIME + 6000 })
    onUpdatedHandler!({ updatedAt: BASE_TIME + 7000 })
    onUpdatedHandler!({ updatedAt: BASE_TIME + 8000 })
    await flushMicrotasks()
    assert.equal(
      stateGetCalls,
      2,
      'Hidden sidebar must NOT hydrate on background cognivein.updated pushes'
    )

    // Become visible again -> triggers exactly 1 catch-up hydrate!
    dom.visibilityState = 'visible'
    dom.dispatchEvent('visibilitychange')
    await flushMicrotasks()
    assert.equal(stateGetCalls, 3, 'Becoming visible must trigger 1 catch-up hydrate')

    // Destroy cleans up visibilitychange listener cleanly
    ctrl.destroy()
    assert.equal(dom.listenerCount('visibilitychange'), 0)
  })
})

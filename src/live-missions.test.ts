import type { JsonValue } from 'agent-loft/worker'
import { assert, describe, test } from 'agent-loft/testing'
import { mockHost, mountWorker } from 'agent-loft/testing'
// @ts-expect-error Node built-in
import { mkdtempSync, readdirSync, readFileSync, rmSync, symlinkSync, writeFileSync } from 'node:fs'
// @ts-expect-error Node built-in
import { tmpdir } from 'node:os'
// @ts-expect-error Node built-in
import { join } from 'node:path'
import { createBotBridge, parseLiveBotItem, type BotBridge, type RunCli } from './bot-bridge'
import { validateDocument, validateStore } from './graph'
import {
  deduplicateLiveItems,
  isLiveMissionSandbox,
  projectLiveMissions,
  promoteLiveSandbox
} from './live-missions'
import { registerWorker, STORE_KEY, writeSnapshot } from './main'
import { COGNIVEIN_ERROR_CODES } from './protocol'
import type {
  BotInfo,
  CogniVeinSandbox,
  CogniVeinStoreState,
  LiveBotItem,
  LiveWorktreeInfo
} from './types'

const commands = [
  'cognivein.openCanvas',
  'cognivein.newSandbox',
  'cognivein.archiveActive',
  'cognivein.runGate',
  'cognivein.generateAuditBrief'
]
const events = ['agent.status.changed', 'workspace.changed']

declare const process: { env: Record<string, string | undefined> }

function createTempDir(): string {
  return mkdtempSync(join(tmpdir(), 'cognivein-v040-'))
}

function makeLocalHost(workspaceDir: string, initialStorage?: Record<string, JsonValue>) {
  return mockHost({
    capabilities: [
      'storage:own',
      'settings:own',
      'workspace:read',
      'workspace:write',
      'agent:read',
      'notifications:show'
    ],
    storage: initialStorage ?? {},
    settings: {
      defaultMainBot: 'neon4',
      archiveDir: workspaceDir,
      autoWriteArchiveFile: true,
      defaultDispatchMode: 'handoff'
    },
    results: {
      'workspace.readContext': {
        workspaceId: 'ws_local',
        displayName: 'agent-loft-cognivein',
        branch: 'feat/v040-live-missions',
        terminals: []
      },
      'workspace.list': {
        workspaces: [
          {
            id: 'ws_local',
            name: 'agent-loft-cognivein',
            kind: 'worktree',
            branch: 'feat/v040-live-missions',
            path: workspaceDir,
            hostId: 'local'
          }
        ],
        truncated: false
      },
      'editor.open': { opened: true },
      'statusBar.update': { ok: true },
      'notifications.show': { delivered: true }
    }
  })
}

describe('v0.4.0 — Read-Only CLI Bridge (bot list, bot item list/show, worktree ps)', () => {
  test('parses integer number + uid, filters paused bots, parses show events & worktree ps, and handles failures gracefully', async () => {
    const calls: string[][] = []
    const mockRun: RunCli = async (args) => {
      calls.push(args)
      if (args[0] === 'bot' && args[1] === 'list') {
        return JSON.stringify({
          ok: true,
          result: {
            bots: [
              {
                name: 'neon4',
                agent: 'gemini',
                paused: false,
                specialty: '主线总控',
                chats: { count: 4 }
              },
              {
                name: 'pausedBot',
                agent: 'codex',
                paused: true,
                specialty: '暂停中',
                chats: { count: 1 }
              },
              {
                name: 'remoteBot',
                agent: 'claude',
                paused: false,
                server: 'remote-1',
                chats: { count: 2 }
              }
            ]
          }
        })
      }
      if (args[0] === 'bot' && args[1] === 'item' && args[2] === 'list') {
        return JSON.stringify({
          ok: true,
          result: {
            items: [
              {
                number: 42,
                uid: 'item_uid_42',
                title: '实现 v0.4.0 实时任务同步',
                status: 'in_progress',
                doneMeans: '点击状态栏直达活跃任务',
                owner: { name: 'neon4' },
                chat: { title: 'CogniVein 开发群' },
                links: [
                  {
                    kind: 'dispatch',
                    ref: 'ctx_abc123',
                    title: 'Worker 实现 live-missions',
                    state: 'working',
                    agent: 'gemini',
                    startedAt: 1_700_000_100_000,
                    pr: {
                      number: 18,
                      url: 'https://example.invalid/org/repo/pull/18',
                      state: 'OPEN',
                      checks: 'passing',
                      worktreeId: 'wt_42'
                    }
                  }
                ],
                updatedAt: 1_700_000_200_000,
                lastActivityAt: 1_700_000_300_000,
                createdAt: 1_700_000_000_000
              }
            ]
          }
        })
      }
      if (args[0] === 'bot' && args[1] === 'item' && args[2] === 'show') {
        return JSON.stringify({
          ok: true,
          result: {
            item: {
              number: 42,
              uid: 'item_uid_42',
              title: '实现 v0.4.0 实时任务同步',
              status: 'in_progress',
              owner: { name: 'neon4' },
              events: [
                {
                  id: 'ev1',
                  kind: 'comment',
                  author: 'neon4',
                  text: '已启动子任务同步',
                  at: 1_700_000_250_000
                }
              ],
              links: [
                {
                  kind: 'dispatch',
                  ref: 'ctx_abc123',
                  title: 'Worker 实现 live-missions',
                  state: 'working',
                  agent: 'gemini'
                }
              ]
            }
          }
        })
      }
      if (args[0] === 'worktree' && args[1] === 'ps') {
        return JSON.stringify({
          ok: true,
          result: {
            worktrees: [
              {
                worktreeId: 'wt_42',
                hostId: 'local',
                repo: 'agent-loft-cognivein',
                branch: 'feat/v040-live-missions',
                bot: 'neon4',
                displayName: 'v040-live-missions',
                status: 'active',
                linkedItems: [42],
                agents: [
                  {
                    paneKey: 'pane_1',
                    loftSessionId: 'ctx_abc123',
                    state: 'working',
                    agentType: 'gemini',
                    taskTitle: 'Worker 实现 live-missions',
                    toolName: 'edit_file',
                    lastAssistantMessage: '正在更新 src/live-missions.ts',
                    updatedAt: 1_700_000_350_000
                  }
                ]
              }
            ]
          }
        })
      }
      throw new Error(`unexpected args: ${args.join(' ')}`)
    }

    const bridge = createBotBridge(mockRun)
    const activeBots = await bridge.listActiveBots!()
    assert.deepEqual(
      activeBots.map((b) => b.name),
      ['neon4'],
      'Paused and remote bots must be excluded'
    )

    const items = await bridge.listBotItems!('neon4', ['in_progress', 'waiting', 'needs_you'], 15)
    assert.equal(items.length, 1)
    assert.equal(items[0].number, 42)
    assert.equal(items[0].uid, 'item_uid_42')
    assert.equal(items[0].links?.[0].pr?.number, 18)

    // Legacy items() helper also reads number + uid properly
    const legacyItems = await bridge.items!('neon4')
    assert.equal(legacyItems.length, 1)
    assert.equal(legacyItems[0].id, 'item_uid_42')

    const detailed = await bridge.showBotItem!(42)
    assert.ok(detailed)
    assert.equal(detailed.events?.length, 1)

    const worktrees = await bridge.listLiveWorktrees!('24h', 30)
    assert.equal(worktrees.length, 1)
    assert.equal(worktrees[0].agents[0].toolName, 'edit_file')
    assert.ok(
      calls.some((c) => c.includes('--status') && c.includes('in_progress,waiting,needs_you')),
      'listBotItems must pass --status filter'
    )

    // Graceful failure on invalid JSON or CLI error
    const brokenBridge = createBotBridge(async () => 'NOT_JSON')
    await assert.rejects(() => brokenBridge.listBotItems!('neon4'), /JSON/)
    const errBridge = createBotBridge(async () =>
      JSON.stringify({ ok: false, error: { code: 'TIMEOUT', message: 'cli timed out' } })
    )
    await assert.rejects(() => errBridge.listLiveWorktrees!(), /TIMEOUT/)
  })
})

describe('v0.4.0 — Pure Live Mission Projection, Deduplication & Priority Ordering', () => {
  test('deduplicates across bots, ranks in_progress+working > needs_you > in_progress > waiting, enriches from worktree ps, and passes validateDocument', () => {
    const now = 1_700_001_000_000
    const rawItems: LiveBotItem[] = [
      // Waiting item (no dispatches yet)
      {
        number: 10,
        uid: 'u10',
        title: '等待外部 CI 审核',
        status: 'waiting',
        wait: { text: '等待上游仓库合入 PR #99', at: now - 5000 },
        owner: { name: 'Carbon' },
        updatedAt: now - 1000
      },
      // in_progress with NO active workers
      {
        number: 20,
        uid: 'u20',
        title: '文档重构（暂无运行中 Worker）',
        status: 'in_progress',
        owner: { name: 'Helium' },
        updatedAt: now - 2000
      },
      // needs_you item (no dispatches yet)
      {
        number: 30,
        uid: 'u30',
        title: '确认发布版本号策略',
        status: 'needs_you',
        question: {
          gist: 'v0.4.0 是否保持零新增权限？',
          text: '请确认是否保持 6 项权限不变，仅升级版本号。',
          decisions: ['保持 6 项不变', '新增权限']
        },
        owner: { name: 'neon4' },
        updatedAt: now - 3000
      },
      // Duplicate of #42 (sparser payload from another bot)
      {
        number: 42,
        uid: 'u42',
        title: 'v0.4.0 实时任务引擎',
        status: 'in_progress',
        owner: { name: 'Sol6.2' },
        updatedAt: now - 4000
      },
      // Richer #42 with working + completed dispatches + timeline events + PR
      {
        number: 42,
        uid: 'u42',
        title: 'v0.4.0 实时任务引擎',
        status: 'in_progress',
        doneMeans: '所有单测通过并可在宽屏画布实时查看',
        owner: { name: 'neon4' },
        chat: { title: '智脉研发' },
        events: [
          {
            id: 'e1',
            kind: 'comment',
            author: 'neon4',
            text: '开始并行派发前端与后端 Worker',
            at: now - 20_000
          }
        ],
        links: [
          {
            kind: 'dispatch',
            ref: 'ctx_run_1',
            title: '实现 live-missions 投影器',
            state: 'working',
            agent: 'gemini',
            startedAt: now - 15_000
          },
          {
            kind: 'dispatch',
            ref: 'ctx_done_2',
            title: '审查 bot-bridge 契约',
            state: 'completed',
            agent: 'codex',
            startedAt: now - 18_000,
            settledAt: now - 8_000,
            report: {
              subject: 'bot-bridge 审查通过',
              body: '已验证 number + uid 主键解析与超时保护。'
            },
            pr: {
              number: 404,
              url: 'https://example.invalid/org/cognivein/pull/404',
              state: 'OPEN',
              checks: 'passing',
              title: 'feat(v0.4.0): live mission sync'
            }
          }
        ],
        lastActivityAt: now - 500,
        updatedAt: now - 500
      },
      // Done item should be excluded
      {
        number: 99,
        uid: 'u99',
        title: '已完成旧任务',
        status: 'done',
        owner: { name: 'neon4' },
        updatedAt: now
      }
    ]

    const worktrees: LiveWorktreeInfo[] = [
      {
        worktreeId: 'wt_42',
        hostId: 'local',
        repo: 'agent-loft-cognivein',
        branch: 'feat/v040-live-missions',
        bot: 'neon4',
        displayName: 'v040-live-missions',
        status: 'active',
        linkedItems: [42],
        agents: [
          {
            paneKey: 'p1',
            loftSessionId: 'ctx_run_1',
            state: 'working',
            agentType: 'gemini',
            taskTitle: '实现 live-missions 投影器',
            toolName: 'run_command',
            toolInput: 'plugin test . --json',
            lastAssistantMessage: '正在执行测试套件',
            updatedAt: now - 200
          }
        ]
      }
    ]

    const deduped = deduplicateLiveItems(rawItems)
    assert.equal(deduped.length, 4, 'Done item excluded and #42 deduplicated to 1')

    const { sandboxes, meta } = projectLiveMissions(rawItems, worktrees, now)
    assert.deepEqual(
      sandboxes.map((s) => s.id),
      ['live_item_42', 'live_item_30', 'live_item_20', 'live_item_10'],
      'Exact priority ordering: in_progress+working > needs_you > in_progress > waiting'
    )
    assert.equal(meta.activeMissionsCount, 4)
    assert.equal(meta.runningWorkersCount, 1)
    assert.equal(meta.needsYouCount, 1)
    assert.equal(meta.lastSyncedAt, now)

    for (const sb of sandboxes) {
      validateDocument(sb)
      assert.equal(sb.liveMission?.readonly, true)
      assert.equal(sb.liveMission?.source, 'agent-loft-live')
    }

    // Verify #42 enrichment (root + working worker + completed merged worker + PR artifact)
    const sb42 = sandboxes[0]
    const root42 = sb42.branches.find((b) => b.id === 'b_item_42_root')
    assert.ok(root42)
    assert.ok((root42.workLog?.length ?? 0) >= 1)
    assert.ok(root42.artifacts?.some((a) => a.kind === 'pr' && a.ref.includes('/pull/404')))

    const workingBr = sb42.branches.find((b) => b.id === 'b_item_42_d_ctx_run_1')
    assert.ok(workingBr)
    assert.equal(workingBr.status, 'discussing')
    assert.ok(workingBr.workLog?.some((w) => w.title.includes('run_command')))
    assert.ok(workingBr.replies.some((r) => r.content.includes('正在执行测试套件')))

    const completedBr = sb42.branches.find((b) => b.id === 'b_item_42_d_ctx_done_2')
    assert.ok(completedBr)
    assert.equal(completedBr.status, 'merged')
    assert.ok(completedBr.mergedMainNodeId)
    assert.ok(completedBr.decision?.sealHash)
    assert.ok(completedBr.replies.some((r) => r.content.includes('bot-bridge 审查通过')))
    assert.ok(completedBr.artifacts?.some((a) => a.kind === 'pr'))

    // Verify zero-dispatch needs_you & waiting items still have clear root status workLog
    const sb30 = sandboxes[1]
    assert.ok(sb30.branches[0].workLog?.some((w) => w.title.includes('待拍板')))
    const sb10 = sandboxes[3]
    assert.ok(sb10.branches[0].workLog?.some((w) => w.title.includes('等待中')))

    // Promote live sandbox into editable local sandbox
    const promoted = promoteLiveSandbox(sb42, now + 1000)
    assert.ok(promoted.id.startsWith('sb_'))
    assert.equal(promoted.liveMission, undefined)
    validateDocument(promoted)
  })
})

describe('v0.4.0 — Worker Live Mission Isolation, Mutex, Status Bar, Smart Open & Promote', () => {
  test('keeps live_item_* strictly in-memory even near 256 KiB quota, guards mutating RPCs, coalesces single-flight refreshes, updates status bar tones, prioritizes openCanvas, and promotes cleanly', async () => {
    const dir = createTempDir()
    try {
      const bots: BotInfo[] = [
        { name: 'neon4', agent: 'gemini', purpose: '主线', chatsCount: 3, paused: false },
        { name: 'Sol6.2', agent: 'codex', purpose: '架构', chatsCount: 2, paused: false }
      ]

      let currentItems: LiveBotItem[] = [
        {
          number: 77,
          uid: 'u77',
          title: '热修并发队列',
          status: 'in_progress',
          owner: { name: 'neon4' },
          links: [
            {
              kind: 'dispatch',
              ref: 'ctx_w1',
              title: '修复队列锁',
              state: 'working',
              agent: 'codex'
            }
          ],
          lastActivityAt: Date.now()
        },
        {
          number: 88,
          uid: 'u88',
          title: '拍板发布节奏',
          status: 'needs_you',
          question: { gist: '今天发 v0.4.0 吗？' },
          owner: { name: 'Sol6.2' },
          lastActivityAt: Date.now() - 1000
        }
      ]

      let listBotItemsCalls = 0
      let releaseSlowFetch: (() => void) | null = null
      const bridge: BotBridge = {
        list: async () => bots,
        listActiveBots: async () => bots,
        chats: async () => [],
        send: async () => ({ messageId: 'm1', chatId: 'c1' }),
        listBotItems: async (botName) => {
          listBotItemsCalls += 1
          if (releaseSlowFetch) {
            await new Promise<void>((resolve) => {
              const prev = releaseSlowFetch
              releaseSlowFetch = () => {
                prev?.()
                resolve()
              }
            })
          }
          return currentItems.filter((i) => i.owner?.name === botName)
        },
        showBotItem: async (num) => currentItems.find((i) => i.number === num) ?? null,
        listLiveWorktrees: async () => []
      }

      const host = makeLocalHost(dir)
      const worker = await mountWorker(
        {
          default: (loft) =>
            registerWorker(loft, bridge, writeSnapshot, undefined, {
              debounceMs: 25,
              cooldownMs: 60,
              openCanvasStaleMs: 60,
              disableInitialAutoRefresh: true
            })
        },
        { host, commands, events }
      )

      // 1. Single-flight mutex coalesces concurrent refreshLiveMissions calls
      let unlockFetch!: () => void
      const gate = new Promise<void>((r) => {
        unlockFetch = r
      })
      const origListItems = bridge.listBotItems!
      let fetchStarts = 0
      bridge.listBotItems = async (botName, statuses, limit) => {
        fetchStarts += 1
        await gate
        return origListItems(botName, statuses, limit)
      }
      const p1 = worker.request('cognivein.refreshLiveMissions', { force: true })
      const p2 = worker.request('cognivein.refreshLiveMissions', { force: true })
      unlockFetch()
      const [res1, res2] = await Promise.all([p1, p2])
      bridge.listBotItems = origListItems
      assert.equal(
        fetchStarts,
        2,
        'Concurrent refreshes must coalesce into a single flight (2 active bots = 2 calls total, not 4)'
      )
      assert.equal(res1.liveMeta.activeMissionsCount, 2)
      assert.equal(res2.liveMeta.activeMissionsCount, 2)
      assert.equal(res1.liveMeta.runningWorkersCount, 1)
      assert.equal(res1.liveMeta.needsYouCount, 1)

      // 2. In-memory isolation: STORE_KEY NEVER contains any live_item_* sandbox!
      const persistedStore = host.data().storage[STORE_KEY] as CogniVeinStoreState
      assert.equal(
        persistedStore.sandboxes.some((s) => s.id.startsWith('live_item_')),
        false,
        'live_item_* MUST NEVER be persisted to STORE_KEY'
      )
      assert.ok(
        res1.state.sandboxes.some((s) => s.id === 'live_item_77'),
        'state.get / refreshLiveMissions returns merged live + manual sandboxes'
      )
      assert.ok(
        res1.state.sandboxes.some((s) => s.id === 'sb_cognivein_welcome_01'),
        'manual sandboxes remain intact alongside live missions'
      )

      // 3. Status bar tone & text transitions: needsYouCount > 0 -> warning
      const sbCalls1 = host.callsOf('statusBar.update')
      const lastBar1 = sbCalls1.at(-1) as { text: string; tone: string }
      assert.equal(lastBar1.text, '智脉 · 2 任务 · 1 待拍板')
      assert.equal(lastBar1.tone, 'warning')

      // Transition to running workers only (0 needs_you)
      currentItems = [currentItems[0]]
      await worker.request('cognivein.refreshLiveMissions', { force: true })
      const lastBar2 = host.callsOf('statusBar.update').at(-1) as {
        text: string
        tone: string
      }
      assert.equal(lastBar2.text, '智脉 · 1 任务 · 1 运行中')
      assert.equal(lastBar2.tone, 'accent')

      // 4. Mutating RPCs reject live_item_* cleanly; syncDoc is a non-destructive no-op
      const liveSb77 = (await worker.request('cognivein.state.get', {})).state.sandboxes.find(
        (s) => s.id === 'live_item_77'
      )!
      const isReadonlyLiveErr = (err: unknown) =>
        (err as { code?: string } | null)?.code === COGNIVEIN_ERROR_CODES.READONLY_LIVE_MISSION
      await assert.rejects(
        () =>
          worker.request('cognivein.main.addNode', {
            sandboxId: 'live_item_77',
            kind: 'note',
            title: 'illegal',
            summary: 'should fail'
          }),
        isReadonlyLiveErr
      )
      await assert.rejects(
        () =>
          worker.request('cognivein.branch.addWorkItem', {
            sandboxId: 'live_item_77',
            branchId: 'b_item_77_root',
            kind: 'note',
            status: 'done',
            title: 'illegal'
          }),
        isReadonlyLiveErr
      )
      await assert.rejects(
        () =>
          worker.request('cognivein.branch.runGate', {
            sandboxId: 'live_item_77',
            branchId: 'b_item_77_root'
          }),
        isReadonlyLiveErr
      )
      const syncNoOp = await worker.request('cognivein.sandbox.syncDoc', { sandbox: liveSb77 })
      assert.equal(syncNoOp.sandbox.id, 'live_item_77')
      assert.equal(
        (host.data().storage[STORE_KEY] as CogniVeinStoreState).sandboxes.some((s) =>
          s.id.startsWith('live_item_')
        ),
        false,
        'syncDoc on live mirror MUST NOT persist into STORE_KEY'
      )

      // 5. Smart focus on cognivein.openCanvas: prioritizes live_item_77 over static starter demo
      //    and writes deterministically to cognivein-live_item_77.cognivein.json without UUID spam!
      const manualFile = join(dir, 'manual-keep.cognivein.json')
      writeFileSync(manualFile, '{"keep":"manual"}\n', 'utf8')
      const openMsg1 = await worker.command('cognivein.openCanvas')
      assert.equal(openMsg1, '已打开智脉沙盘')
      const lastOpen1 = host.callsOf('editor.open').at(-1) as { path: string }
      assert.equal(lastOpen1.path, 'cognivein-live_item_77.cognivein.json')

      // Update live item content and re-open -> overwrites same file in place, ZERO UUID duplicates!
      currentItems[0] = { ...currentItems[0], title: '热修并发队列（已更新）' }
      await worker.request('cognivein.refreshLiveMissions', { force: true })
      await worker.command('cognivein.openCanvas')
      const filesOnDisk = readdirSync(dir).filter((f: string) => f.endsWith('.cognivein.json'))
      assert.deepEqual(
        filesOnDisk.sort(),
        ['cognivein-live_item_77.cognivein.json', 'manual-keep.cognivein.json'],
        'Re-opening live mission must reuse deterministic filename with zero UUID spam and never touch manual files'
      )
      const writtenJson = JSON.parse(
        readFileSync(join(dir, 'cognivein-live_item_77.cognivein.json'), 'utf8')
      ) as { title: string }
      assert.ok(writtenJson.title.includes('已更新'))

      // 6. Promote live mission into editable local sandbox in STORE_KEY
      const promotedRes = await worker.request('cognivein.promoteLiveMission', {
        sandboxId: 'live_item_77'
      })
      assert.equal(promotedRes.ok, true)
      assert.equal(promotedRes.opened, true)
      assert.ok(promotedRes.sandbox)
      const promotedSb = promotedRes.sandbox
      assert.ok(promotedSb.id.startsWith('sb_'))
      assert.equal(promotedSb.liveMission, undefined)
      const storeAfterPromote = host.data().storage[STORE_KEY] as CogniVeinStoreState
      assert.ok(
        storeAfterPromote.sandboxes.some((s) => s.id === promotedSb.id),
        'Promoted sandbox must be persisted to STORE_KEY'
      )
      assert.equal(
        storeAfterPromote.sandboxes.some((s) => isLiveMissionSandbox(s)),
        false
      )
      // Editing the promoted sandbox now succeeds!
      const addedNode = await worker.request('cognivein.main.addNode', {
        sandboxId: promotedSb.id,
        kind: 'milestone',
        title: '人工接管后的里程碑',
        summary: '可自由编辑'
      })
      assert.equal(addedNode.node.title, '人工接管后的里程碑')

      // 7. Debounced event refresh & fallback to manual sandbox when 0 live missions exist
      const beforeBurstCalls = listBotItemsCalls
      currentItems = []
      const statusEvt = {
        workspaceId: 'ws_local',
        paneKey: 'pane_1',
        state: 'working' as const,
        receivedAt: Date.now()
      }
      await worker.emit('agent.status.changed', statusEvt)
      await worker.emit('agent.status.changed', statusEvt)
      await worker.emit('agent.status.changed', statusEvt)
      await new Promise((r) => setTimeout(r, 120))
      assert.equal(
        listBotItemsCalls - beforeBurstCalls,
        2,
        'Burst of 3 agent.status.changed events must debounce into 1 refresh cycle'
      )
      const barEmpty = host.callsOf('statusBar.update').at(-1) as {
        text: string
        tone: string
      }
      assert.equal(barEmpty.text, '智脉')
      assert.equal(barEmpty.tone, 'accent')

      // With 0 live missions, openCanvas falls back cleanly to manual active sandbox (promotedSb.id)
      await worker.command('cognivein.openCanvas')
      const lastOpenManual = host.callsOf('editor.open').at(-1) as { path: string }
      assert.equal(lastOpenManual.path, `cognivein-${promotedSb.id}.cognivein.json`)

      await worker.deactivate()
    } finally {
      rmSync(dir, { recursive: true, force: true })
    }
  })

  test('in-memory live missions work cleanly even when STORE_KEY is near 256 KiB quota', async () => {
    const dir = createTempDir()
    try {
      // Fill STORE_KEY close to 250 KiB so persisting any extra sandbox would fail quota
      const bigText = 'x'.repeat(240 * 1024)
      const nearFullStore: CogniVeinStoreState = {
        activeSandboxId: 'sb_big',
        updatedAt: Date.now(),
        sandboxes: [
          {
            schemaVersion: 1,
            id: 'sb_big',
            title: '接近 256 KiB 配额上限的手工沙盘',
            goal: bigText,
            status: 'active',
            tags: ['big'],
            mainNodes: [
              {
                id: 'n_big_1',
                kind: 'goal',
                title: 'Big Goal',
                summary: 'ok',
                createdAt: 1000,
                updatedAt: 1000
              }
            ],
            branches: [],
            createdAt: 1000,
            updatedAt: 1000
          }
        ]
      }
      const host = makeLocalHost(dir, { [STORE_KEY]: nearFullStore as unknown as JsonValue })
      const bridge: BotBridge = {
        list: async () => [{ name: 'neon4', agent: 'gemini', purpose: '主线', chatsCount: 1 }],
        listActiveBots: async () => [
          { name: 'neon4', agent: 'gemini', purpose: '主线', chatsCount: 1 }
        ],
        chats: async () => [],
        send: async () => ({ messageId: 'm1' }),
        listBotItems: async () => [
          {
            number: 501,
            uid: 'u501',
            title: '超配额下的实时任务',
            status: 'in_progress',
            description: 'y'.repeat(16 * 1024),
            owner: { name: 'neon4' },
            updatedAt: Date.now()
          }
        ],
        showBotItem: async () => null,
        listLiveWorktrees: async () => []
      }
      const worker = await mountWorker(
        {
          default: (loft) =>
            registerWorker(loft, bridge, writeSnapshot, undefined, {
              disableInitialAutoRefresh: true
            })
        },
        { host, commands, events }
      )
      const refreshed = await worker.request('cognivein.refreshLiveMissions', { force: true })
      assert.equal(refreshed.liveMeta.activeMissionsCount, 1)
      assert.ok(refreshed.state.sandboxes.some((s) => s.id === 'live_item_501'))
      assert.equal(
        (host.data().storage[STORE_KEY] as CogniVeinStoreState).sandboxes.length,
        1,
        'STORE_KEY remains untouched and strictly within quota'
      )
      await worker.deactivate()
    } finally {
      rmSync(dir, { recursive: true, force: true })
    }
  })
})

describe('v0.4.0 Round-2 — P1/P2 Regression Suite (Host Protection, Verified Mirror, Strict Links, 1.8.1 Schema, Pagination & Resilience)', () => {
  const isReadonlyLiveErr = (err: unknown) =>
    (err as { code?: string } | null)?.code === COGNIVEIN_ERROR_CODES.READONLY_LIVE_MISSION

  test('P1-1: parameterless archiveActive, runGate & generateAuditBrief reject with READONLY_LIVE_MISSION when a live mission is active, leaving manual sandbox & Strike untouched', async () => {
    const dir = createTempDir()
    try {
      let gateRunnerCalls = 0
      const fakeGateRunner = (async () => {
        gateRunnerCalls += 1
        throw new Error('gate runner must not be invoked for live mission')
      }) as Parameters<typeof registerWorker>[3]

      const manualSandbox: CogniVeinSandbox = {
        schemaVersion: 1,
        id: 'sb_manual_p1',
        title: '手工主沙盘',
        goal: '验证只读保护',
        status: 'active',
        tags: ['manual'],
        mainNodes: [
          {
            id: 'n_m_1',
            kind: 'goal',
            title: 'Goal',
            summary: 'ok',
            createdAt: 1000,
            updatedAt: 1000
          }
        ],
        branches: [
          {
            id: 'b_m_1',
            parentMainNodeId: 'n_m_1',
            title: '草稿分叉',
            question: '不应被误跑门禁',
            assigneeBot: 'Sol6.2',
            laneColor: 'teal',
            status: 'draft',
            contextBrief: 'brief',
            replies: [],
            createdAt: 1000,
            updatedAt: 1000
          }
        ],
        createdAt: 1000,
        updatedAt: 1000
      }

      const host = makeLocalHost(dir, {
        [STORE_KEY]: {
          activeSandboxId: 'sb_manual_p1',
          sandboxes: [manualSandbox],
          updatedAt: 1000
        } as unknown as JsonValue
      })

      const bridge: BotBridge = {
        list: async () => [{ name: 'neon4', agent: 'gemini', purpose: '主线', chatsCount: 1 }],
        chats: async () => [],
        send: async () => ({ messageId: 'm1' }),
        listBotItems: async () => [
          {
            number: 42,
            uid: 'u42',
            title: '活跃实时任务',
            status: 'in_progress',
            owner: { name: 'neon4' },
            updatedAt: Date.now()
          }
        ],
        showBotItem: async () => null,
        listLiveWorktrees: async () => []
      }

      const worker = await mountWorker(
        {
          default: (loft) =>
            registerWorker(loft, bridge, writeSnapshot, fakeGateRunner, {
              disableInitialAutoRefresh: true
            })
        },
        { host, commands, events }
      )

      await worker.request('cognivein.refreshLiveMissions', { force: true })
      await worker.request('cognivein.sandbox.select', { sandboxId: 'live_item_42' })

      const activeState = await worker.request('cognivein.state.get', {})
      assert.equal(activeState.state.activeSandboxId, 'live_item_42')

      await assert.rejects(() => worker.command('cognivein.archiveActive'), isReadonlyLiveErr)
      await assert.rejects(() => worker.command('cognivein.runGate'), isReadonlyLiveErr)
      await assert.rejects(() => worker.command('cognivein.generateAuditBrief'), isReadonlyLiveErr)

      assert.equal(
        gateRunnerCalls,
        0,
        'Gate executor must never be invoked while live mission is active'
      )
      const persisted = host.data().storage[STORE_KEY] as CogniVeinStoreState
      const persistedManual = persisted.sandboxes.find((s) => s.id === 'sb_manual_p1')!
      assert.equal(persistedManual.status, 'active', 'Manual sandbox must remain active')
      assert.equal(
        persistedManual.branches[0].strikeState,
        undefined,
        'Manual branch Strike must stay 0'
      )
      assert.equal(
        readdirSync(dir).filter((f: string) => f.endsWith('.md')).length,
        0,
        'No archive Markdown should be written'
      )

      // After explicitly selecting the manual sandbox, parameterless archiveActive succeeds
      await worker.request('cognivein.sandbox.select', { sandboxId: 'sb_manual_p1' })
      const archivedMsg = await worker.command('cognivein.archiveActive')
      assert.ok(typeof archivedMsg === 'string' && archivedMsg.includes('已归档'))
      const persistedAfter = host.data().storage[STORE_KEY] as CogniVeinStoreState
      assert.equal(
        persistedAfter.sandboxes.find((s) => s.id === 'sb_manual_p1')?.status,
        'archived'
      )
      await worker.deactivate()
    } finally {
      rmSync(dir, { recursive: true, force: true })
    }
  })

  test('P1-2: preserves manual file even with matching id/rootId, preserves symlink/corrupt/mismatched-uid files, and reuses one deterministic fallback path without UUID spam', async () => {
    const dir = createTempDir()
    try {
      // Pre-place a valid manual sandbox file colliding with cognivein-live_item_77.cognivein.json
      const manualDoc: CogniVeinSandbox = {
        schemaVersion: 1,
        id: 'live_item_77',
        title: '手工原文件标题（严禁覆盖）',
        goal: '手工原始目标',
        status: 'active',
        tags: ['handcrafted'],
        mainNodes: [
          {
            id: 'n_item_77_goal',
            kind: 'goal',
            title: '手工目标节点',
            summary: '必须完好无损',
            createdAt: 1000,
            updatedAt: 1000
          }
        ],
        branches: [],
        createdAt: 1000,
        updatedAt: 1000
      }
      const primaryPath = join(dir, 'cognivein-live_item_77.cognivein.json')
      const originalRaw = JSON.stringify(manualDoc, null, 2) + '\n'
      writeFileSync(primaryPath, originalRaw, 'utf8')

      const makeLiveDoc = (title: string, uid = 'u77'): CogniVeinSandbox => ({
        schemaVersion: 1,
        id: 'live_item_77',
        title,
        goal: 'live goal',
        status: 'active',
        tags: ['实时任务'],
        mainNodes: [
          {
            id: 'n_item_77_goal',
            kind: 'goal',
            title,
            summary: 'live summary',
            createdAt: 2000,
            updatedAt: 3000
          }
        ],
        branches: [],
        liveMission: {
          readonly: true,
          itemNumber: 77,
          itemUid: uid,
          ownerBot: 'neon4',
          itemStatus: 'in_progress',
          activeWorkersCount: 0,
          totalWorkersCount: 0,
          syncedAt: 3000,
          source: 'agent-loft-live'
        },
        createdAt: 2000,
        updatedAt: 3000
      })

      // Open live mirror twice with updated title -> manual file untouched, ONE fallback file reused
      const path1 = await writeSnapshot(
        dir,
        'cognivein-live_item_77',
        '.cognivein.json',
        () => JSON.stringify(makeLiveDoc('#77 · 第一版'), null, 2) + '\n',
        undefined,
        { overwriteLiveMirror: true }
      )
      const path2 = await writeSnapshot(
        dir,
        'cognivein-live_item_77',
        '.cognivein.json',
        () => JSON.stringify(makeLiveDoc('#77 · 第二版'), null, 2) + '\n',
        undefined,
        { overwriteLiveMirror: true }
      )

      assert.equal(path1, join(dir, 'cognivein-live-mirror-77.cognivein.json'))
      assert.equal(
        path2,
        path1,
        'Repeated opens must reuse the exact same deterministic fallback file'
      )
      assert.equal(
        readFileSync(primaryPath, 'utf8'),
        originalRaw,
        'Pre-existing manual file MUST remain byte-for-byte untouched without liveMission'
      )
      const mirrorDoc = JSON.parse(readFileSync(path2, 'utf8')) as CogniVeinSandbox
      assert.equal(mirrorDoc.title, '#77 · 第二版')
      assert.deepEqual(
        readdirSync(dir)
          .filter((f: string) => f.endsWith('.cognivein.json'))
          .sort(),
        ['cognivein-live-mirror-77.cognivein.json', 'cognivein-live_item_77.cognivein.json'],
        'Zero UUID duplicate files may be created'
      )

      // Different itemUid must NOT overwrite U1's live mirror -> moves deterministically to -alt
      const pathUid2 = await writeSnapshot(
        dir,
        'cognivein-live_item_77',
        '.cognivein.json',
        () => JSON.stringify(makeLiveDoc('#77 · UID2', 'u77_other'), null, 2) + '\n',
        undefined,
        { overwriteLiveMirror: true }
      )
      assert.equal(pathUid2, join(dir, 'cognivein-live-mirror-77-alt.cognivein.json'))
      assert.equal(
        (JSON.parse(readFileSync(path2, 'utf8')) as CogniVeinSandbox).liveMission?.itemUid,
        'u77'
      )

      // Symlink & corrupt JSON protection on a fresh item number (#88)
      const secretTarget = join(dir, 'secret.txt')
      writeFileSync(secretTarget, 'DO_NOT_OVERWRITE', 'utf8')
      symlinkSync(secretTarget, join(dir, 'cognivein-live_item_88.cognivein.json'))
      writeFileSync(join(dir, 'cognivein-live-mirror-88.cognivein.json'), '{broken json', 'utf8')

      const live88 = { ...makeLiveDoc('#88 · Live', 'u88'), id: 'live_item_88' }
      live88.liveMission = { ...live88.liveMission!, itemNumber: 88, itemUid: 'u88' }
      const p88a = await writeSnapshot(
        dir,
        'cognivein-live_item_88',
        '.cognivein.json',
        () => JSON.stringify(live88, null, 2) + '\n',
        undefined,
        { overwriteLiveMirror: true }
      )
      const p88b = await writeSnapshot(
        dir,
        'cognivein-live_item_88',
        '.cognivein.json',
        () => JSON.stringify({ ...live88, title: '#88 · Updated' }, null, 2) + '\n',
        undefined,
        { overwriteLiveMirror: true }
      )
      assert.equal(p88a, join(dir, 'cognivein-live-mirror-88-alt.cognivein.json'))
      assert.equal(p88b, p88a, 'Fallback -alt must also be reused deterministically')
      assert.equal(
        readFileSync(secretTarget, 'utf8'),
        'DO_NOT_OVERWRITE',
        'Symlink target untouched'
      )
      assert.equal(
        readFileSync(join(dir, 'cognivein-live-mirror-88.cognivein.json'), 'utf8'),
        '{broken json',
        'Corrupt file untouched'
      )
    } finally {
      rmSync(dir, { recursive: true, force: true })
    }
  })

  test('P1-3: enforces --environment local, projects non-dispatch links strictly as root artifacts with 0 workers, excludes remote/unverified/fuzzy agents, and deduplicates refs & same-session panes', async () => {
    const cliCalls: string[][] = []
    const bridge = createBotBridge(async (args) => {
      cliCalls.push(args)
      if (args[0] === 'bot' && args[1] === 'list') {
        return JSON.stringify({
          ok: true,
          result: { bots: [{ name: 'neon4', agent: 'gemini', paused: false, chats: { count: 1 } }] }
        })
      }
      if (args[0] === 'bot' && args[1] === 'item' && args[2] === 'list') {
        return JSON.stringify({ ok: true, result: { items: [] } })
      }
      if (args[0] === 'bot' && args[1] === 'item' && args[2] === 'show') {
        return JSON.stringify({
          ok: true,
          result: { item: { number: 1, title: 'x', status: 'in_progress' } }
        })
      }
      if (args[0] === 'worktree' && args[1] === 'ps') {
        return JSON.stringify({ ok: true, result: { worktrees: [] } })
      }
      throw new Error(`unexpected ${args.join(' ')}`)
    })

    await bridge.list()
    await bridge.listBotItems!('neon4')
    await bridge.showBotItem!(1)
    await bridge.listLiveWorktrees!()
    assert.equal(cliCalls.length, 4)
    for (const args of cliCalls) {
      const idx = args.indexOf('--environment')
      assert.ok(
        idx >= 0 && args[idx + 1] === 'local',
        `Expected --environment local in: ${args.join(' ')}`
      )
    }

    const now = 1_700_005_000_000
    const items: LiveBotItem[] = [
      {
        number: 50,
        uid: 'u50',
        title: '文档整理任务',
        status: 'in_progress',
        owner: { name: 'neon4' },
        links: [
          { kind: 'file', ref: 'README.md', title: '项目说明' },
          {
            kind: 'pr',
            ref: 'https://example.invalid/org/repo/pull/99',
            pr: { number: 99, url: 'https://example.invalid/org/repo/pull/99', state: 'OPEN' }
          },
          { kind: 'url', ref: 'https://example.invalid/docs/spec', title: '规范文档' },
          { kind: 'automation', ref: 'auto_nightly', title: '夜间巡检' }
        ],
        updatedAt: now
      },
      {
        number: 51,
        uid: 'u51',
        title: '待拍板优先级检查',
        status: 'needs_you',
        question: { gist: '应排在无 worker 的 in_progress 前面' },
        owner: { name: 'neon4' },
        updatedAt: now - 5000
      },
      {
        number: 52,
        uid: 'u52',
        title: '重复派发与双 pane 去重验证',
        status: 'in_progress',
        owner: { name: 'neon4' },
        links: [
          { kind: 'dispatch', ref: 'ctx_dup', title: '派发 A', state: 'working', agent: 'codex' },
          {
            kind: 'dispatch',
            ref: 'ctx_dup',
            title: '派发 A（最新）',
            latest: true,
            state: 'working',
            agent: 'codex'
          },
          { kind: 'dispatch', ref: 'ctx_second', title: '派发 B', state: 'working', agent: 'codex' }
        ],
        updatedAt: now - 2000
      }
    ]

    const worktrees: LiveWorktreeInfo[] = [
      // Unrelated local agent whose prompt mentions README.md -> must NOT match #50!
      {
        worktreeId: 'wt_unrelated',
        hostId: 'local',
        branch: 'unrelated',
        agents: [
          {
            paneKey: 'p_unrel',
            loftSessionId: 'sess_unrel',
            state: 'working',
            agentType: 'codex',
            taskTitle: '文档整理任务',
            prompt: 'Edit README.md with SECRET_TOKEN',
            toolName: 'edit_file',
            toolInput: 'SECRET_INPUT',
            lastAssistantMessage: 'SECRET_OUTPUT'
          }
        ]
      },
      // Remote ssh host agent with matching title/ref/linkedItems -> must NEVER match!
      {
        worktreeId: 'wt_remote',
        hostId: 'ssh:example',
        branch: 'remote-branch',
        linkedItems: [50, 52],
        linkedItemRefs: [
          { number: 50, uid: 'u50' },
          { number: 52, uid: 'u52' }
        ],
        agents: [
          {
            paneKey: 'p_rem',
            loftSessionId: 'ctx_second',
            state: 'working',
            agentType: 'codex',
            taskTitle: '文档整理任务',
            toolInput: 'REMOTE_SECRET',
            lastAssistantMessage: 'REMOTE_LEAK'
          }
        ]
      },
      // Missing hostId agent -> must NOT match!
      {
        worktreeId: 'wt_nohost',
        branch: 'nohost-branch',
        linkedItems: [50],
        agents: [
          {
            paneKey: 'p_nohost',
            loftSessionId: 'sess_nohost',
            state: 'working',
            agentType: 'codex',
            taskTitle: '文档整理任务',
            lastAssistantMessage: 'UNVERIFIED_LEAK'
          }
        ]
      },
      // Local worktree with number match + UID mismatch -> must NOT match #50!
      {
        worktreeId: 'wt_uid_mismatch',
        hostId: 'local',
        branch: 'wrong-uid',
        linkedItemRefs: [{ number: 50, uid: 'u50_DIFFERENT' }],
        agents: [
          {
            paneKey: 'p_uid',
            loftSessionId: 'sess_uid',
            state: 'working',
            agentType: 'gemini',
            lastAssistantMessage: 'WRONG_UID_LEAK'
          }
        ]
      },
      // Verified local worktree for #52 with TWO panes sharing the SAME loftSessionId!
      {
        worktreeId: 'wt_52',
        hostId: 'local',
        branch: 'feat/wt-52',
        linkedItemRefs: [{ number: 52, uid: 'u52' }],
        agents: [
          {
            paneKey: 'pane_52_a',
            loftSessionId: 'ctx_dup',
            state: 'working',
            agentType: 'codex',
            toolName: 'run_command',
            lastAssistantMessage: 'UNIQUE_AGENT_MSG'
          },
          {
            paneKey: 'pane_52_b',
            loftSessionId: 'ctx_dup',
            state: 'working',
            agentType: 'codex',
            toolName: 'run_command',
            lastAssistantMessage: 'UNIQUE_AGENT_MSG'
          }
        ]
      }
    ]

    const { sandboxes, meta } = projectLiveMissions(items, worktrees, now)
    // Priority: #52 (has active dispatch workers) > #51 (needs_you) > #50 (in_progress with 0 workers!)
    assert.deepEqual(
      sandboxes.map((s) => s.id),
      ['live_item_52', 'live_item_51', 'live_item_50'],
      'Non-dispatch links must NOT count as active workers or outrank needs_you'
    )

    const sb50 = sandboxes.find((s) => s.id === 'live_item_50')!
    assert.equal(sb50.liveMission?.activeWorkersCount, 0)
    assert.equal(sb50.liveMission?.totalWorkersCount, 0)
    assert.equal(sb50.branches.length, 1, 'Only root branch exists; zero child worker branches')
    assert.equal(
      sb50.branches[0].artifacts?.length,
      4,
      'file/pr/url/automation projected as root artifacts'
    )
    const serialized50 = JSON.stringify(sb50)
    assert.ok(!serialized50.includes('SECRET_INPUT') && !serialized50.includes('SECRET_OUTPUT'))
    assert.ok(!serialized50.includes('REMOTE_LEAK') && !serialized50.includes('UNVERIFIED_LEAK'))
    assert.ok(!serialized50.includes('WRONG_UID_LEAK'))

    const sb52 = sandboxes.find((s) => s.id === 'live_item_52')!
    assert.equal(
      sb52.liveMission?.totalWorkersCount,
      2,
      'Duplicate ctx_dup ref & duplicate pane must be deduplicated'
    )
    assert.equal(sb52.liveMission?.activeWorkersCount, 2)
    assert.equal(meta.runningWorkersCount, 2)
    const brDup = sb52.branches.find((b) => b.id === 'b_item_52_d_ctx_dup')!
    const brSecond = sb52.branches.find((b) => b.id === 'b_item_52_d_ctx_second')!
    assert.ok(JSON.stringify(brDup).includes('UNIQUE_AGENT_MSG'))
    assert.ok(
      !JSON.stringify(brSecond).includes('UNIQUE_AGENT_MSG') &&
        !JSON.stringify(brSecond).includes('REMOTE_LEAK'),
      'Two distinct dispatches must never reuse the same agent output or pull remote host output'
    )
  })

  test('P1-5: parses real Agent Loft 1.8.1 bot item show schema (sibling result.events, data.text/note/from->to, question.decisions[{question, replies}], explicit links: [], and uid consistency)', async () => {
    const dir = createTempDir()
    try {
      const bridge = createBotBridge(async (args) => {
        if (args[0] === 'bot' && args[1] === 'list') {
          return JSON.stringify({
            ok: true,
            result: {
              bots: [{ name: 'neon4', agent: 'gemini', paused: false, chats: { count: 1 } }]
            }
          })
        }
        if (args[0] === 'bot' && args[1] === 'item' && args[2] === 'list') {
          return JSON.stringify({
            ok: true,
            result: {
              items: [
                {
                  number: 61,
                  uid: 'uid_61',
                  title: '真实 1.8.1 Show 契约验证',
                  status: 'needs_you',
                  owner: { name: 'neon4' },
                  links: [
                    {
                      kind: 'dispatch',
                      ref: 'stale_worker',
                      title: '已消失的旧派发',
                      state: 'working'
                    }
                  ],
                  updatedAt: 1_700_006_000_000
                },
                {
                  number: 62,
                  uid: 'uid_62_list',
                  title: 'UID 校验保护',
                  status: 'in_progress',
                  owner: { name: 'neon4' },
                  updatedAt: 1_700_005_000_000
                }
              ]
            }
          })
        }
        if (args[0] === 'bot' && args[1] === 'item' && args[2] === 'show' && args[3] === '61') {
          return JSON.stringify({
            ok: true,
            result: {
              item: {
                number: 61,
                uid: 'uid_61',
                title: '真实 1.8.1 Show 契约验证',
                status: 'needs_you',
                owner: { name: 'neon4' },
                question: {
                  gist: '请拍板回滚策略',
                  decisions: [
                    {
                      question: '是否启用自动回滚？',
                      replies: [
                        { label: '启用自动回滚', recommended: true },
                        { label: '保持人工确认', recommended: false }
                      ]
                    }
                  ]
                },
                links: []
              },
              events: [
                {
                  id: 'e40',
                  kind: 'status_change',
                  actor: { kind: 'bot', name: 'neon4' },
                  data: { from: 'in_progress', to: 'needs_you', reason: '需要权限确认' },
                  at: 1_700_006_100_000
                },
                {
                  id: 'e41',
                  kind: 'comment',
                  actor: { kind: 'owner', name: 'alice' },
                  data: { text: '先看下灰度范围' },
                  at: 1_700_006_200_000
                },
                {
                  id: 'e42',
                  kind: 'note',
                  actor: { kind: 'system' },
                  data: { note: '已附带对比指标' },
                  at: 1_700_006_300_000
                }
              ]
            }
          })
        }
        if (args[0] === 'bot' && args[1] === 'item' && args[2] === 'show' && args[3] === '62') {
          // Mismatched UID returned by show -> must NOT overwrite #62
          return JSON.stringify({
            ok: true,
            result: {
              item: {
                number: 62,
                uid: 'uid_62_WRONG',
                title: '错误的任务标题',
                status: 'waiting'
              },
              events: []
            }
          })
        }
        if (args[0] === 'worktree' && args[1] === 'ps') {
          return JSON.stringify({ ok: true, result: { worktrees: [] } })
        }
        throw new Error(`unexpected: ${args.join(' ')}`)
      })

      const host = makeLocalHost(dir)
      const worker = await mountWorker(
        {
          default: (loft) =>
            registerWorker(loft, bridge, writeSnapshot, undefined, {
              disableInitialAutoRefresh: true
            })
        },
        { host, commands, events }
      )

      const res = await worker.request('cognivein.refreshLiveMissions', { force: true })
      const sb61 = res.state.sandboxes.find((s) => s.id === 'live_item_61')!
      assert.ok(sb61)
      // Explicit links: [] cleared stale list worker!
      assert.equal(sb61.liveMission?.totalWorkersCount, 0)
      assert.equal(sb61.liveMission?.activeWorkersCount, 0)
      assert.equal(sb61.branches.length, 1)

      const root61 = sb61.branches[0]
      const workLogBlob = JSON.stringify(root61.workLog)
      const repliesBlob = JSON.stringify(root61.replies)
      assert.ok(
        workLogBlob.includes('in_progress → needs_you'),
        'Transition event parsed from data.from/to'
      )
      assert.ok(workLogBlob.includes('先看下灰度范围'), 'Sibling event data.text parsed')
      assert.ok(workLogBlob.includes('已附带对比指标'), 'Sibling event data.note parsed')
      assert.ok(
        repliesBlob.includes('是否启用自动回滚') && repliesBlob.includes('启用自动回滚（推荐）'),
        '1.8.1 question.decisions[{question, replies}] must appear in root replies'
      )
      assert.equal(
        root61.replies.find((r) => r.author === 'alice')?.role,
        'owner',
        'actor.kind=owner mapped to owner role'
      )

      // #62 kept original list title despite mismatched show UID, and surfaced warning in liveMeta.error
      const sb62 = res.state.sandboxes.find((s) => s.id === 'live_item_62')!
      assert.equal(sb62.title, '#62 · UID 校验保护')
      assert.ok(res.liveMeta.error?.includes('62'))

      await worker.deactivate()
    } finally {
      rmSync(dir, { recursive: true, force: true })
    }
  })

  test('P2: follows nextCursor pagination to surface #16 behind 15 waiting items, propagates truncated/worktreesTruncated, preserves warm cache on bot list or partial failure while notifying listeners, caps concurrency, and reuses bot list', async () => {
    const dir = createTempDir()
    try {
      let botListCalls = 0
      let failBotList = false
      let failBotB = false
      let returnMissingItems = false
      let maxConcurrentItemList = 0
      let activeItemList = 0
      const botNames = ['botA', 'botB', 'botC', 'botD', 'botE', 'botF']

      const bridge = createBotBridge(async (args) => {
        if (args[0] === 'bot' && args[1] === 'list') {
          botListCalls += 1
          if (failBotList) throw new Error('bot list unavailable')
          return JSON.stringify({
            ok: true,
            result: {
              bots: botNames.map((name) => ({
                name,
                agent: 'gemini',
                paused: false,
                chats: { count: 1 }
              }))
            }
          })
        }
        if (args[0] === 'bot' && args[1] === 'item' && args[2] === 'list') {
          activeItemList += 1
          if (activeItemList > maxConcurrentItemList) maxConcurrentItemList = activeItemList
          await new Promise((r) => setTimeout(r, 15))
          activeItemList -= 1
          const botIdx = args.indexOf('--bot')
          const botName = botIdx >= 0 ? args[botIdx + 1] : ''
          const cursorIdx = args.indexOf('--cursor')
          const cursor = cursorIdx >= 0 ? args[cursorIdx + 1] : ''

          if (returnMissingItems) {
            return JSON.stringify({ ok: true, result: { total: 0 } })
          }
          if (botName === 'botB') {
            if (failBotB) throw new Error('botB timeout')
            return JSON.stringify({
              ok: true,
              result: {
                items: [
                  {
                    number: 200,
                    uid: 'u200',
                    title: 'BotB 缓存保留任务',
                    status: 'needs_you',
                    question: { gist: 'BotB 失败时应保留' },
                    owner: { name: 'botB' },
                    updatedAt: 1_700_009_000_000
                  }
                ]
              }
            })
          }
          if (botName === 'botA') {
            if (!cursor) {
              // Page 1: 15 newer waiting items + nextCursor
              const waiting15 = Array.from({ length: 15 }, (_, idx) => ({
                number: idx + 1,
                uid: `u_${idx + 1}`,
                title: `等待项 ${idx + 1}`,
                status: 'waiting',
                owner: { name: 'botA' },
                updatedAt: 1_700_010_000_000 - idx * 100
              }))
              return JSON.stringify({
                ok: true,
                result: { items: waiting15, nextCursor: 'page_2' }
              })
            }
            if (cursor === 'page_2') {
              // Page 2: item #16 (older in_progress WITH active dispatch!) + truncated cursor beyond maxPages
              return JSON.stringify({
                ok: true,
                result: {
                  items: [
                    {
                      number: 16,
                      uid: 'u_16',
                      title: '第 16 号高优进行中任务',
                      status: 'in_progress',
                      owner: { name: 'botA' },
                      links: [
                        {
                          kind: 'dispatch',
                          ref: 'ctx_16',
                          title: '运行中派发',
                          state: 'working',
                          agent: 'codex'
                        }
                      ],
                      updatedAt: 1_700_000_000_000
                    }
                  ],
                  truncated: true
                }
              })
            }
          }
          return JSON.stringify({ ok: true, result: { items: [] } })
        }
        if (args[0] === 'bot' && args[1] === 'item' && args[2] === 'show') {
          return JSON.stringify({
            ok: true,
            result: {
              item: { number: Number(args[3]), title: `item ${args[3]}`, status: 'waiting' },
              events: []
            }
          })
        }
        if (args[0] === 'worktree' && args[1] === 'ps') {
          return JSON.stringify({
            ok: true,
            result: { worktrees: [], truncated: true, totalCount: 45, hostScope: 'local' }
          })
        }
        throw new Error(`unexpected: ${args.join(' ')}`)
      })

      const host = makeLocalHost(dir)
      const worker = await mountWorker(
        {
          default: (loft) =>
            registerWorker(loft, bridge, writeSnapshot, undefined, {
              disableInitialAutoRefresh: true,
              maxDetailItems: 0
            })
        },
        { host, commands, events }
      )

      // Cold-cache concurrent refreshes share ONE bot list call & cap per-bot concurrency <= 4
      const [r1, r2] = await Promise.all([
        worker.request('cognivein.refreshLiveMissions', { force: true }),
        worker.request('cognivein.refreshLiveMissions', { force: true })
      ])
      assert.equal(
        botListCalls,
        1,
        'Cold-cache concurrent refreshes + state payload must reuse 1 bot list call'
      )
      assert.ok(
        maxConcurrentItemList <= 4,
        `Per-bot concurrency must be capped at <= 4, got ${maxConcurrentItemList}`
      )
      assert.equal(
        r1.state.sandboxes[0].id,
        'live_item_16',
        'Page-2 active worker item #16 must rank FIRST!'
      )
      assert.equal(r1.liveMeta.activeMissionsCount, 17)
      assert.equal(r1.liveMeta.truncated, true, 'truncated flag must propagate to liveMeta')
      assert.equal(
        r1.liveMeta.worktreesTruncated,
        true,
        'worktreesTruncated flag must propagate to liveMeta'
      )
      assert.equal(r2.liveMeta.activeMissionsCount, 17)
      const syncedBeforeFail = r1.liveMeta.lastSyncedAt!

      // bot list fails while worktree ps succeeds -> warm cache preserved, lastSyncedAt NOT advanced, listeners notified!
      failBotList = true
      await worker.emit('agent.status.changed', {
        workspaceId: 'ws_local',
        paneKey: 'p1',
        state: 'working',
        receivedAt: Date.now()
      })
      const postsBeforeBotListFail = worker.posts.length
      const afterBotListFail = await worker.request('cognivein.refreshLiveMissions', {
        force: true
      })
      assert.equal(
        afterBotListFail.liveMeta.activeMissionsCount,
        17,
        'Warm cache MUST NOT be wiped when bot list fails'
      )
      assert.equal(
        afterBotListFail.liveMeta.lastSyncedAt,
        syncedBeforeFail,
        'lastSyncedAt must not advance on failure'
      )
      assert.ok(afterBotListFail.liveMeta.error?.includes('bot list unavailable'))
      assert.ok(worker.posts.length > postsBeforeBotListFail, 'Listeners MUST be notified on error')

      // Partial bot failure: botB fails while botA succeeds -> botB cached item #200 preserved!
      failBotList = false
      failBotB = true
      const afterPartial = await worker.request('cognivein.refreshLiveMissions', { force: true })
      assert.ok(
        afterPartial.state.sandboxes.some((s) => s.id === 'live_item_200'),
        'Failed botB warm cached item must be preserved'
      )
      assert.ok(afterPartial.liveMeta.error?.includes('botB timeout'))

      // Missing items array in CLI response -> rejected cleanly, warm cache preserved!
      failBotB = false
      returnMissingItems = true
      const postsBeforeMalformed = worker.posts.length
      const afterMalformed = await worker.request('cognivein.refreshLiveMissions', { force: true })
      assert.equal(
        afterMalformed.liveMeta.activeMissionsCount,
        17,
        'Missing items field must NEVER wipe warm cache'
      )
      assert.ok(afterMalformed.liveMeta.error)
      assert.ok(worker.posts.length > postsBeforeMalformed)

      await worker.deactivate()
    } finally {
      rmSync(dir, { recursive: true, force: true })
    }
  })

  test('P2: cross-repo same-number PR #17 yields unique artifact IDs, identical PR URLs deduplicate, and per-item fault isolation keeps valid missions visible', () => {
    const now = 1_700_008_000_000
    const badItem = {
      number: 90,
      uid: 'u90',
      title: '   ', // blank title trips validateDocument
      status: 'in_progress',
      owner: { name: 'neon4' },
      updatedAt: now
    } as LiveBotItem

    const crossRepoItem: LiveBotItem = {
      number: 91,
      uid: 'u91',
      title: '跨仓库双 PR #17 验证',
      status: 'needs_you',
      question: { gist: '两个仓库都有 PR #17' },
      owner: { name: 'neon4' },
      links: [
        {
          kind: 'dispatch',
          ref: 'd1',
          title: 'Repo A 改动',
          state: 'completed',
          pr: { number: 17, url: 'https://example.invalid/org-a/repo-one/pull/17', state: 'OPEN' }
        },
        {
          kind: 'dispatch',
          ref: 'd2',
          title: 'Repo B 改动',
          state: 'completed',
          pr: { number: 17, url: 'https://example.invalid/org-b/repo-two/pull/17', state: 'OPEN' }
        },
        {
          kind: 'dispatch',
          ref: 'd3',
          title: 'Repo A 重复引用',
          state: 'completed',
          pr: { number: 17, url: 'https://example.invalid/org-a/repo-one/pull/17/', state: 'OPEN' }
        }
      ],
      updatedAt: now
    }

    const { sandboxes, meta } = projectLiveMissions([badItem, crossRepoItem], [], now)
    assert.equal(sandboxes.length, 1, 'Malformed item #90 must NOT blank out valid item #91')
    assert.equal(sandboxes[0].id, 'live_item_91')
    assert.ok(meta.error?.includes('#90'), 'Malformed item error surfaced in meta.error')

    const rootPrArts = (sandboxes[0].branches[0].artifacts ?? []).filter((a) => a.kind === 'pr')
    assert.equal(
      rootPrArts.length,
      2,
      'Two distinct repo PR #17s kept; trailing-slash duplicate merged'
    )
    assert.notEqual(
      rootPrArts[0].id,
      rootPrArts[1].id,
      'Cross-repo PR #17 artifact IDs must be unique'
    )
    assert.ok(rootPrArts.every((a) => a.id.startsWith('art_pr_') && a.id.endsWith('_17')))
    validateDocument(sandboxes[0])
  })

  test('P2: legacy manual live_item_legacy & live_item_77 stay editable and coexist with live_mirror_item_77 without duplicate IDs', async () => {
    const dir = createTempDir()
    try {
      const makeManual = (id: string, title: string): CogniVeinSandbox => ({
        schemaVersion: 1,
        id,
        title,
        goal: '旧版手工沙盘',
        status: 'active',
        tags: ['legacy'],
        mainNodes: [
          {
            id: `n_${id}_goal`,
            kind: 'goal',
            title,
            summary: 'ok',
            createdAt: 1000,
            updatedAt: 1000
          }
        ],
        branches: [],
        createdAt: 1000,
        updatedAt: 1000
      })

      const host = makeLocalHost(dir, {
        [STORE_KEY]: {
          activeSandboxId: 'live_item_legacy',
          sandboxes: [
            makeManual('live_item_legacy', '旧版自定义 ID 沙盘'),
            makeManual('live_item_77', '旧版撞名 77 手工沙盘')
          ],
          updatedAt: 1000
        } as unknown as JsonValue
      })

      const bridge: BotBridge = {
        list: async () => [{ name: 'neon4', agent: 'gemini', purpose: '主线', chatsCount: 1 }],
        chats: async () => [],
        send: async () => ({ messageId: 'm1' }),
        listBotItems: async () => [
          {
            number: 77,
            uid: 'u77_live',
            title: '实时任务 77',
            status: 'in_progress',
            owner: { name: 'neon4' },
            updatedAt: Date.now()
          }
        ],
        showBotItem: async () => null,
        listLiveWorktrees: async () => []
      }

      const worker = await mountWorker(
        {
          default: (loft) =>
            registerWorker(loft, bridge, writeSnapshot, undefined, {
              disableInitialAutoRefresh: true
            })
        },
        { host, commands, events }
      )

      const refreshed = await worker.request('cognivein.refreshLiveMissions', { force: true })
      const ids = refreshed.state.sandboxes.map((s) => s.id)
      assert.equal(new Set(ids).size, ids.length, 'ZERO duplicate sandbox IDs allowed')
      assert.ok(ids.includes('live_item_legacy'))
      assert.ok(ids.includes('live_item_77'))
      assert.ok(
        ids.includes('live_mirror_item_77'),
        'Colliding live mirror must receive non-colliding live_mirror_item_77 ID'
      )

      // Legacy manual live_item_legacy & live_item_77 remain 100% editable!
      const addedLegacy = await worker.request('cognivein.main.addNode', {
        sandboxId: 'live_item_legacy',
        kind: 'note',
        title: '旧沙盘新增节点',
        summary: '可写'
      })
      assert.equal(addedLegacy.node.title, '旧沙盘新增节点')

      const added77 = await worker.request('cognivein.main.addNode', {
        sandboxId: 'live_item_77',
        kind: 'milestone',
        title: '撞名手工沙盘新增节点',
        summary: '可写'
      })
      assert.equal(added77.node.title, '撞名手工沙盘新增节点')

      // SyncDoc on legacy manual live_item_legacy persists cleanly!
      const syncedLegacy = await worker.request('cognivein.sandbox.syncDoc', {
        sandbox: {
          ...addedLegacy.sandbox,
          title: '旧版自定义 ID 沙盘（已改名）',
          updatedAt: addedLegacy.sandbox.updatedAt + 10
        }
      })
      assert.equal(syncedLegacy.sandbox.title, '旧版自定义 ID 沙盘（已改名）')
      const persistedLegacy = (
        host.data().storage[STORE_KEY] as CogniVeinStoreState
      ).sandboxes.find((s) => s.id === 'live_item_legacy')
      assert.equal(persistedLegacy?.title, '旧版自定义 ID 沙盘（已改名）')

      // Live mirror live_mirror_item_77 remains strictly read-only!
      await assert.rejects(
        () =>
          worker.request('cognivein.main.addNode', {
            sandboxId: 'live_mirror_item_77',
            kind: 'note',
            title: 'should fail',
            summary: 'readonly'
          }),
        isReadonlyLiveErr
      )

      await worker.deactivate()
    } finally {
      rmSync(dir, { recursive: true, force: true })
    }
  })

  test('P2: promoteLiveMission keeps active live selection on too_large and reports opened:false + openError when editor.open fails', async () => {
    const dir = createTempDir()
    try {
      const nearFullStore: CogniVeinStoreState = {
        activeSandboxId: 'sb_big',
        updatedAt: 1000,
        sandboxes: [
          {
            schemaVersion: 1,
            id: 'sb_big',
            title: '满配额沙盘',
            goal: 'x'.repeat(255 * 1024),
            status: 'active',
            tags: ['big'],
            mainNodes: [
              {
                id: 'n_big',
                kind: 'goal',
                title: 'Big',
                summary: 'ok',
                createdAt: 1000,
                updatedAt: 1000
              }
            ],
            branches: [],
            createdAt: 1000,
            updatedAt: 1000
          }
        ]
      }

      const hostTooLarge = makeLocalHost(dir, {
        [STORE_KEY]: nearFullStore as unknown as JsonValue
      })
      const bridge: BotBridge = {
        list: async () => [{ name: 'neon4', agent: 'gemini', purpose: '主线', chatsCount: 1 }],
        chats: async () => [],
        send: async () => ({ messageId: 'm1' }),
        listBotItems: async () => [
          {
            number: 80,
            uid: 'u80',
            title: '大型实时任务',
            description: 'y'.repeat(16 * 1024),
            status: 'in_progress',
            owner: { name: 'neon4' },
            updatedAt: Date.now()
          }
        ],
        showBotItem: async () => null,
        listLiveWorktrees: async () => []
      }

      const w1 = await mountWorker(
        {
          default: (loft) =>
            registerWorker(loft, bridge, writeSnapshot, undefined, {
              disableInitialAutoRefresh: true
            })
        },
        { host: hostTooLarge, commands, events }
      )

      await w1.request('cognivein.refreshLiveMissions', { force: true })
      await w1.request('cognivein.sandbox.select', { sandboxId: 'live_item_80' })

      await assert.rejects(
        () => w1.request('cognivein.promoteLiveMission', { sandboxId: 'live_item_80' }),
        (err: unknown) => (err as { code?: string } | null)?.code === 'too_large'
      )

      const stateAfterFail = await w1.request('cognivein.state.get', {})
      assert.equal(
        stateAfterFail.state.activeSandboxId,
        'live_item_80',
        'Failed promoteLiveMission (too_large) MUST NOT mutate active selection'
      )
      await w1.deactivate()

      // When persistence succeeds but editor.open fails -> returns ok:true, opened:false, openError
      const hostOpenFail = mockHost({
        capabilities: [
          'storage:own',
          'settings:own',
          'workspace:read',
          'workspace:write',
          'agent:read',
          'notifications:show'
        ],
        storage: {},
        settings: { defaultMainBot: 'neon4', archiveDir: dir, autoWriteArchiveFile: true },
        results: {
          'workspace.readContext': {
            workspaceId: 'ws_local',
            displayName: 'repo',
            branch: 'main',
            terminals: []
          },
          'workspace.list': {
            workspaces: [
              {
                id: 'ws_local',
                name: 'repo',
                kind: 'worktree',
                branch: 'main',
                path: dir,
                hostId: 'local'
              }
            ],
            truncated: false
          },
          'editor.open': () => {
            throw new Error('editor tab unavailable')
          },
          'statusBar.update': { ok: true }
        }
      })

      const w2 = await mountWorker(
        {
          default: (loft) =>
            registerWorker(loft, bridge, writeSnapshot, undefined, {
              disableInitialAutoRefresh: true
            })
        },
        { host: hostOpenFail, commands, events }
      )
      await w2.request('cognivein.refreshLiveMissions', { force: true })
      const promoted = await w2.request('cognivein.promoteLiveMission', {
        sandboxId: 'live_item_80'
      })
      assert.equal(promoted.ok, true)
      assert.ok(promoted.sandbox?.id.startsWith('sb_'))
      assert.equal(promoted.opened, false)
      assert.ok(promoted.openError?.includes('editor tab unavailable'))
      await w2.deactivate()
    } finally {
      rmSync(dir, { recursive: true, force: true })
    }
  })

  test('P1-4 backend: state.get({ refreshIfStale: true }) honors cooldown and trailing refresh executes after an in-flight refresh settles', async () => {
    const dir = createTempDir()
    try {
      let currentTitle = '状态 V1'
      let currentStatus: 'in_progress' | 'needs_you' = 'in_progress'
      let listCalls = 0
      let blockFirstFetch = false
      let releaseFirstFetch: (() => void) | null = null

      const bridge: BotBridge = {
        list: async () => [{ name: 'neon4', agent: 'gemini', purpose: '主线', chatsCount: 1 }],
        chats: async () => [],
        send: async () => ({ messageId: 'm1' }),
        listBotItems: async () => {
          listCalls += 1
          if (blockFirstFetch) {
            blockFirstFetch = false
            await new Promise<void>((resolve) => {
              releaseFirstFetch = resolve
            })
          }
          return [
            {
              number: 95,
              uid: 'u95',
              title: currentTitle,
              status: currentStatus,
              ...(currentStatus === 'needs_you' ? { question: { gist: '已转为待拍板' } } : {}),
              owner: { name: 'neon4' },
              updatedAt: Date.now()
            }
          ]
        },
        showBotItem: async () => null,
        listLiveWorktrees: async () => []
      }

      const host = makeLocalHost(dir)
      const worker = await mountWorker(
        {
          default: (loft) =>
            registerWorker(loft, bridge, writeSnapshot, undefined, {
              debounceMs: 25,
              cooldownMs: 60,
              disableInitialAutoRefresh: true
            })
        },
        { host, commands, events }
      )

      // 1. state.get({ refreshIfStale: true }) fetches on cold cache, skips within cooldown, and fetches once stale
      const s1 = await worker.request('cognivein.state.get', { refreshIfStale: true })
      assert.equal(listCalls, 1)
      assert.equal(
        s1.state.sandboxes.find((s) => s.id === 'live_item_95')?.liveMission?.itemStatus,
        'in_progress'
      )

      currentStatus = 'needs_you'
      const sWithinCooldown = await worker.request('cognivein.state.get', { refreshIfStale: true })
      assert.equal(listCalls, 1, 'refreshIfStale must honor cooldown window')
      assert.equal(
        sWithinCooldown.state.sandboxes.find((s) => s.id === 'live_item_95')?.liveMission
          ?.itemStatus,
        'in_progress'
      )

      await new Promise((r) => setTimeout(r, 80))
      const sAfterCooldown = await worker.request('cognivein.state.get', { refreshIfStale: true })
      assert.equal(listCalls, 2, 'refreshIfStale must refresh once cooldown expires')
      assert.equal(
        sAfterCooldown.state.sandboxes.find((s) => s.id === 'live_item_95')?.liveMission
          ?.itemStatus,
        'needs_you'
      )

      // 2. Trailing refresh queued while a refresh is in flight
      blockFirstFetch = true
      const inFlightReq = worker.request('cognivein.refreshLiveMissions', { force: true })
      // Wait until first fetch is definitely in flight
      for (let i = 0; i < 20 && !releaseFirstFetch; i += 1) {
        await new Promise((r) => setTimeout(r, 5))
      }
      assert.ok(releaseFirstFetch, 'First refresh should be in flight')

      // State updates & event arrives WHILE R1 is still in flight
      currentTitle = '状态 V2（补刷拉取）'
      await worker.emit('agent.status.changed', {
        workspaceId: 'ws_local',
        paneKey: 'p1',
        state: 'working',
        receivedAt: Date.now()
      })
      // Let debounce window pass before releasing R1
      await new Promise((r) => setTimeout(r, 40))
      releaseFirstFetch!()
      await inFlightReq

      // Wait for the ONE trailing refresh to complete
      await new Promise((r) => setTimeout(r, 90))
      const finalState = await worker.request('cognivein.state.get', {})
      assert.equal(
        finalState.state.sandboxes.find((s) => s.id === 'live_item_95')?.title,
        '#95 · 状态 V2（补刷拉取）',
        'Trailing refresh must execute after in-flight refresh settles and pick up post-event state'
      )
      assert.equal(
        listCalls,
        4,
        'Exactly one trailing refresh should have executed (2 + R1 + trailing)'
      )

      await worker.deactivate()
    } finally {
      rmSync(dir, { recursive: true, force: true })
    }
  })

  test('Round-3 P1-3: external PR/Issue attachments never leak into Bot Items, remote dispatches & pr.worktreeId-only sessions never leak agent text, and object hostScope parses cleanly', async () => {
    const now = 1_700_005_000_000
    const mockRun: RunCli = async (args) => {
      if (args[0] === 'worktree' && args[1] === 'ps') {
        return JSON.stringify({
          ok: true,
          result: {
            hostScope: { hostIds: ['local'], omittedHostIds: ['ssh:remote-box'] },
            totalCount: 3,
            truncated: false,
            worktrees: [
              // Worktree B: unrelated local worktree with GitHub PR #42, GitHub Issue #42, and GitLab MR #42
              {
                worktreeId: 'wt_external_pr_42',
                hostId: 'local',
                repo: 'other-repo',
                branch: 'fix/gh-42',
                bot: 'other_bot',
                displayName: 'Unrelated PR 42 Worktree',
                status: 'active',
                linkedItems: [
                  {
                    provider: 'github',
                    type: 'pr',
                    number: 42,
                    url: 'https://github.com/synthetic-example-a/synthetic-repo-b/pull/42'
                  },
                  {
                    provider: 'github',
                    type: 'issue',
                    number: 42,
                    url: 'https://github.com/synthetic-example-a/synthetic-repo-b/issues/42'
                  },
                  {
                    provider: 'gitlab',
                    type: 'mr',
                    number: 42,
                    url: 'https://gitlab.example/group/repo/-/merge_requests/42'
                  }
                ],
                agents: [
                  {
                    paneKey: 'pane_ext_42',
                    loftSessionId: 'sess_ext_42',
                    state: 'working',
                    agentType: 'gemini',
                    prompt: 'EXTERNAL_PR42_SECRET_PROMPT',
                    toolName: 'run_command',
                    toolInput: 'EXTERNAL_PR42_TOOL_INPUT',
                    lastAssistantMessage: 'EXTERNAL_PR42_SECRET_MSG',
                    updatedAt: now - 100
                  }
                ]
              },
              // Local worktree sharing pr.worktreeId with a dispatch on #60, running an UNRELATED session
              {
                worktreeId: 'wt_shared_pr',
                hostId: 'local',
                repo: 'cognivein',
                branch: 'feat/shared',
                bot: 'neon4',
                displayName: 'Shared PR Worktree',
                status: 'active',
                agents: [
                  {
                    paneKey: 'pane_unrelated_in_shared',
                    loftSessionId: 'sess_other_unrelated',
                    dispatchId: 'disp_other_unrelated',
                    state: 'working',
                    agentType: 'gemini',
                    prompt: 'UNRELATED_SESSION_SECRET_PROMPT',
                    toolName: 'edit_file',
                    toolInput: 'UNRELATED_SESSION_TOOL_INPUT',
                    lastAssistantMessage: 'UNRELATED_SESSION_SECRET_MSG',
                    updatedAt: now - 50
                  },
                  {
                    paneKey: 'pane_verified_60',
                    loftSessionId: 'sess_verified_60',
                    dispatchId: 'disp_verified_60',
                    state: 'working',
                    agentType: 'gemini',
                    prompt: 'VERIFIED_60_PROMPT',
                    toolName: 'run_command',
                    toolInput: 'VERIFIED_60_TOOL_INPUT',
                    lastAssistantMessage: 'VERIFIED_60_MSG',
                    updatedAt: now - 20
                  }
                ]
              },
              // Explicitly marked Agent Loft Bot Item #70 attachment (positive control)
              {
                worktreeId: 'wt_bot_item_70',
                hostId: 'local',
                repo: 'cognivein',
                branch: 'feat/item-70',
                bot: 'neon4',
                displayName: 'Item 70 Worktree',
                status: 'active',
                linkedItems: [{ provider: 'agent-loft', type: 'item', number: 70 }],
                agents: [
                  {
                    paneKey: 'pane_70',
                    loftSessionId: 'sess_70',
                    state: 'working',
                    agentType: 'codex',
                    prompt: 'EXPLICIT_ITEM_70_PROMPT',
                    lastAssistantMessage: 'EXPLICIT_ITEM_70_MSG',
                    updatedAt: now - 30
                  }
                ]
              }
            ]
          }
        })
      }
      if (args[0] === 'bot' && args[1] === 'item' && args[2] === 'list') {
        return JSON.stringify({
          ok: true,
          result: {
            items: [
              {
                number: 42,
                uid: 'u_bot_42',
                title: 'Bot Item 42 无派遣',
                status: 'in_progress',
                owner: { name: 'neon4' },
                links: [],
                updatedAt: now - 1000,
                lastActivityAt: now - 1000
              },
              {
                number: 55,
                uid: 'u_bot_55',
                title: 'Bot Item 55 待拍板',
                status: 'needs_you',
                owner: { name: 'neon4' },
                question: { gist: '等待确认发布窗口' },
                links: [],
                updatedAt: now - 2000,
                lastActivityAt: now - 2000
              },
              {
                number: 60,
                uid: 'u_bot_60',
                title: 'Bot Item 60 派遣来源校验',
                status: 'in_progress',
                owner: { name: 'neon4' },
                links: [
                  // Remote dispatch with host & hostEnvironmentId — MUST NOT pull local agent text
                  {
                    kind: 'dispatch',
                    ref: 'disp_verified_60',
                    latest: 'sess_verified_60',
                    title: '远端派遣不应拉取本地会话',
                    state: 'working',
                    agent: 'gemini',
                    host: 'ssh:remote-box',
                    hostEnvironmentId: 'env_remote_1'
                  },
                  // Completed dispatch sharing only pr.worktreeId with an unrelated active local session
                  {
                    kind: 'dispatch',
                    ref: 'disp_completed_pr_only',
                    latest: null,
                    title: '已完成派遣（仅共享 pr.worktreeId）',
                    state: 'completed',
                    agent: 'gemini',
                    host: null,
                    report: { subject: '已完成 PR', body: '仅应展示自身汇报' },
                    pr: {
                      number: 88,
                      url: 'https://example.invalid/org/repo/pull/88',
                      worktreeId: 'wt_shared_pr'
                    }
                  },
                  // Local dispatch with verified latest string matching local agent session
                  {
                    kind: 'dispatch',
                    ref: 'disp_ref_local_60',
                    latest: 'sess_verified_60',
                    title: '本地已核实派遣',
                    state: 'working',
                    agent: 'gemini',
                    host: 'local',
                    hostEnvironmentId: 'local'
                  }
                ],
                updatedAt: now - 500,
                lastActivityAt: now - 500
              },
              {
                number: 70,
                uid: 'u_bot_70',
                title: 'Bot Item 70 显式工作区关联',
                status: 'in_progress',
                owner: { name: 'neon4' },
                links: [],
                updatedAt: now - 3000,
                lastActivityAt: now - 3000
              }
            ]
          }
        })
      }
      throw new Error(`unexpected cli args: ${args.join(' ')}`)
    }

    const bridge = createBotBridge(mockRun)
    const wtRes = await bridge.listLiveWorktreesDetailed!('24h', 30)
    assert.deepEqual(wtRes.hostScope, {
      hostIds: ['local'],
      omittedHostIds: ['ssh:remote-box']
    })
    assert.equal(wtRes.worktrees[0].linkedItemRefs?.length, 3)
    assert.equal(wtRes.worktrees[0].linkedItemRefs?.[0].provider, 'github')
    assert.equal(wtRes.worktrees[0].linkedItemRefs?.[0].type, 'pr')
    assert.equal(wtRes.worktrees[0].linkedItemRefs?.[1].type, 'issue')

    const itemsRes = await bridge.listBotItemsDetailed!('neon4', [
      'in_progress',
      'waiting',
      'needs_you'
    ])
    const item60 = itemsRes.items.find((i) => i.number === 60)!
    assert.equal(item60.links?.[0].host, 'ssh:remote-box')
    assert.equal(item60.links?.[0].hostEnvironmentId, 'env_remote_1')
    assert.equal(item60.links?.[1].latest, undefined)
    assert.equal(item60.links?.[2].latest, 'sess_verified_60')

    // Project #42 and #55 alone first to assert #55 stays top and #42 gets 0 workers & 0 leaked text
    const subset = itemsRes.items.filter((i) => i.number === 42 || i.number === 55)
    const proj42_55 = projectLiveMissions(subset, wtRes.worktrees, now)
    assert.deepEqual(
      proj42_55.sandboxes.map((s) => s.id),
      ['live_item_55', 'live_item_42'],
      'External GitHub PR/Issue #42 MUST NOT elevate Bot Item #42 above needs_you #55'
    )
    const sb42 = proj42_55.sandboxes.find((s) => s.id === 'live_item_42')!
    assert.equal(sb42.liveMission?.activeWorkersCount, 0)
    assert.equal(sb42.liveMission?.totalWorkersCount, 0)
    const sb42Json = JSON.stringify(sb42)
    assert.equal(sb42Json.includes('EXTERNAL_PR42_SECRET_PROMPT'), false)
    assert.equal(sb42Json.includes('EXTERNAL_PR42_SECRET_MSG'), false)
    assert.equal(sb42Json.includes('EXTERNAL_PR42_TOOL_INPUT'), false)

    // Project all items (#42, #55, #60, #70)
    const projAll = projectLiveMissions(itemsRes.items, wtRes.worktrees, now)
    const sb60 = projAll.sandboxes.find((s) => s.id === 'live_item_60')!
    const remoteBr = sb60.branches.find((b) => b.id === 'b_item_60_d_disp_verified_60')!
    assert.ok(remoteBr)
    assert.equal(
      JSON.stringify(remoteBr).includes('VERIFIED_60_'),
      false,
      'Remote dispatch MUST NOT pull local agent prompt/toolInput/message even with matching ref'
    )

    const prOnlyBr = sb60.branches.find((b) => b.id === 'b_item_60_d_disp_completed_pr_only')!
    assert.ok(prOnlyBr)
    const prOnlyJson = JSON.stringify(prOnlyBr)
    assert.equal(
      prOnlyJson.includes('UNRELATED_SESSION_'),
      false,
      'pr.worktreeId-only dispatch MUST NOT absorb unrelated session prompt/message/toolInput'
    )
    assert.ok(prOnlyJson.includes('仅应展示自身汇报'), 'Retains dispatch own report cleanly')

    const verifiedBr = sb60.branches.find((b) => b.id === 'b_item_60_d_disp_ref_local_60')!
    assert.ok(verifiedBr)
    assert.ok(
      JSON.stringify(verifiedBr).includes('VERIFIED_60_MSG'),
      'Verified local dispatch matching latest session ID enriches branch cleanly'
    )

    // Positive control: explicit agent-loft Bot Item #70 worktree attachment still matches
    const sb70 = projAll.sandboxes.find((s) => s.id === 'live_item_70')!
    assert.equal(sb70.liveMission?.activeWorkersCount, 1)
    assert.ok(JSON.stringify(sb70).includes('EXPLICIT_ITEM_70_MSG'))
  })

  test('Round-3 P2-1: per-bot warm cache persists post-show explicit links: [] and closed done/cancelled status across partial failures', async () => {
    const dir = createTempDir()
    try {
      let round = 1
      const showCallsRound2: number[] = []
      const now = Date.now()

      const bridge: BotBridge = {
        list: async () => [
          { name: 'botA', agent: 'gemini', purpose: '主控 A', chatsCount: 1 },
          { name: 'botB', agent: 'codex', purpose: '主控 B', chatsCount: 1 }
        ],
        chats: async () => [],
        send: async () => ({ messageId: 'm1' }),
        listBotItemsDetailed: async (botName) => {
          if (round === 1) {
            if (botName === 'botA') {
              return {
                truncated: false,
                items: [
                  {
                    number: 42,
                    uid: 'u42',
                    title: 'A 的任务 42（列表含旧派遣）',
                    status: 'in_progress',
                    owner: { name: 'botA' },
                    links: [
                      {
                        kind: 'dispatch',
                        ref: 'ctx_stale_42',
                        title: '已清除旧派遣',
                        state: 'working',
                        agent: 'gemini'
                      }
                    ],
                    updatedAt: now - 5000,
                    lastActivityAt: now - 5000
                  },
                  {
                    number: 43,
                    uid: 'u43',
                    title: 'A 的任务 43（将在 show 中关闭为 done）',
                    status: 'in_progress',
                    owner: { name: 'botA' },
                    links: [
                      {
                        kind: 'dispatch',
                        ref: 'ctx_stale_43',
                        title: '旧任务派遣',
                        state: 'working',
                        agent: 'gemini'
                      }
                    ],
                    updatedAt: now - 4000,
                    lastActivityAt: now - 4000
                  },
                  {
                    number: 44,
                    uid: 'u44',
                    title: 'A 的任务 44（将在 show 中关闭为 cancelled）',
                    status: 'in_progress',
                    owner: { name: 'botA' },
                    updatedAt: now - 4500,
                    lastActivityAt: now - 4500
                  }
                ]
              }
            }
            return {
              truncated: false,
              items: [
                {
                  number: 9,
                  uid: 'u9',
                  title: 'B 的任务 9',
                  status: 'waiting',
                  owner: { name: 'botB' },
                  updatedAt: now - 6000,
                  lastActivityAt: now - 6000
                }
              ]
            }
          }

          // Round 2: botA item list FAILS; botB returns 8 newer items (#101..#108) consuming entire show budget!
          if (botName === 'botA') {
            throw new Error('botA item list transient failure')
          }
          return {
            truncated: false,
            items: Array.from({ length: 8 }, (_, idx) => ({
              number: 101 + idx,
              uid: `u${101 + idx}`,
              title: `B 新任务 #${101 + idx}`,
              status: 'in_progress',
              owner: { name: 'botB' },
              updatedAt: now + idx * 100,
              lastActivityAt: now + idx * 100
            }))
          }
        },
        showBotItem: async (num) => {
          if (round === 2) showCallsRound2.push(num)
          if (num === 42) {
            return {
              number: 42,
              uid: 'u42',
              title: 'A 的任务 42（show 明确清空 links）',
              status: 'in_progress',
              owner: { name: 'botA' },
              links: [],
              updatedAt: now - 5000,
              lastActivityAt: now - 5000
            }
          }
          if (num === 43) {
            return {
              number: 43,
              uid: 'u43',
              title: 'A 的任务 43',
              status: 'done',
              owner: { name: 'botA' },
              links: [],
              updatedAt: now - 4000,
              lastActivityAt: now - 4000
            }
          }
          if (num === 44) {
            return {
              number: 44,
              uid: 'u44',
              title: 'A 的任务 44',
              status: 'cancelled',
              owner: { name: 'botA' },
              links: [],
              updatedAt: now - 4500,
              lastActivityAt: now - 4500
            }
          }
          return {
            number: num,
            uid: `u${num}`,
            title: `任务 #${num}`,
            status: 'in_progress',
            owner: { name: 'botB' },
            links: [],
            updatedAt: now,
            lastActivityAt: now
          }
        },
        listLiveWorktreesDetailed: async () => ({ worktrees: [], truncated: false })
      }

      const host = makeLocalHost(dir)
      const worker = await mountWorker(
        {
          default: (loft) =>
            registerWorker(loft, bridge, writeSnapshot, undefined, {
              disableInitialAutoRefresh: true
            })
        },
        { host, commands, events }
      )

      // Round 1: show clears #42's links and closes #43 (done) and #44 (cancelled)
      const r1 = await worker.request('cognivein.refreshLiveMissions', { force: true })
      const liveR1 = r1.state.sandboxes.filter((s) => s.liveMission?.readonly)
      const sb42R1 = liveR1.find((s) => s.id === 'live_item_42')!
      assert.ok(sb42R1)
      assert.equal(sb42R1.liveMission?.activeWorkersCount, 0)
      assert.equal(sb42R1.liveMission?.totalWorkersCount, 0)
      assert.equal(
        liveR1.some((s) => s.id === 'live_item_43' || s.id === 'live_item_44'),
        false,
        'Closed done/cancelled items excluded in Round 1'
      )

      // Round 2: botA list fails, botB consumes all 8 show calls
      round = 2
      const r2 = await worker.request('cognivein.refreshLiveMissions', { force: true })
      assert.equal(showCallsRound2.length, 8, 'Bot B must consume all 8 show calls in Round 2')
      assert.equal(
        showCallsRound2.includes(42) || showCallsRound2.includes(43),
        false,
        'Bot A items must NOT be queried via show in Round 2'
      )
      assert.ok(r2.liveMeta?.error?.includes('botA item list transient failure'))

      const liveR2 = r2.state.sandboxes.filter((s) => s.liveMission?.readonly)
      const sb42R2 = liveR2.find((s) => s.id === 'live_item_42')!
      assert.ok(sb42R2, '#42 remains in warm cache for failed botA')
      assert.equal(
        sb42R2.liveMission?.activeWorkersCount,
        0,
        'Cleared dispatch on #42 MUST NOT resurrect during partial failure'
      )
      assert.equal(sb42R2.liveMission?.totalWorkersCount, 0)
      assert.notEqual(liveR2[0].id, 'live_item_42', '#42 MUST NOT jump to top with stale worker')
      assert.equal(
        liveR2.some((s) => s.id === 'live_item_43'),
        false,
        'Closed done item #43 MUST NOT resurrect during partial failure'
      )
      assert.equal(
        liveR2.some((s) => s.id === 'live_item_44'),
        false,
        'Closed cancelled item #44 MUST NOT resurrect during partial failure'
      )

      await worker.deactivate()
    } finally {
      rmSync(dir, { recursive: true, force: true })
    }
  })

  test('Round-3 P2-2: promoteLiveMission remains ok:true with non-fatal warning when secondary filePath persistence fails after initial save', async () => {
    const dir = createTempDir()
    try {
      const bridge: BotBridge = {
        list: async () => [{ name: 'neon4', agent: 'gemini', purpose: '主线', chatsCount: 1 }],
        chats: async () => [],
        send: async () => ({ messageId: 'm1' }),
        listBotItems: async () => [
          {
            number: 81,
            uid: 'u81',
            title: '另存路径持久化容错任务',
            status: 'in_progress',
            owner: { name: 'neon4' },
            updatedAt: Date.now()
          }
        ],
        showBotItem: async () => null,
        listLiveWorktrees: async () => []
      }

      const host = makeLocalHost(dir)
      let storeWriteCount = 0

      const worker = await mountWorker(
        {
          default: (loft) => {
            const origSet = loft.storage.set.bind(loft.storage)
            const wrappedLoft = {
              ...loft,
              storage: {
                ...loft.storage,
                set: async (key: string, value: JsonValue) => {
                  if (key === STORE_KEY) {
                    storeWriteCount += 1
                    // 1st write is initial welcome seed, 2nd is promote primary save, 3rd is secondary filePath save!
                    if (storeWriteCount === 3) {
                      throw new Error('transient_secondary_path_write_failed')
                    }
                  }
                  return origSet(key, value)
                }
              }
            }
            return registerWorker(wrappedLoft, bridge, writeSnapshot, undefined, {
              disableInitialAutoRefresh: true
            })
          }
        },
        { host, commands, events }
      )

      await worker.request('cognivein.refreshLiveMissions', { force: true })
      const promoted = await worker.request('cognivein.promoteLiveMission', {
        sandboxId: 'live_item_81'
      })
      assert.equal(
        promoted.ok,
        true,
        'Secondary filePath save failure MUST still return ok:true so user is not guided to duplicate'
      )
      assert.equal(promoted.opened, true)
      assert.ok(promoted.sandbox?.id.startsWith('sb_'))
      assert.ok(
        promoted.openError?.includes('transient_secondary_path_write_failed'),
        'Should attach non-fatal warning in openError'
      )
      assert.equal(host.callsOf('editor.open').length, 1)

      const stored = host.data().storage[STORE_KEY] as CogniVeinStoreState
      const promotedCopies = stored.sandboxes.filter((s) => s.id === promoted.sandbox!.id)
      assert.equal(promotedCopies.length, 1, 'Exactly one promoted copy persisted in STORE_KEY')

      await worker.deactivate()
    } finally {
      rmSync(dir, { recursive: true, force: true })
    }
  })

  test('Round-4 P1-1: live mission removed while editor.open is in flight keeps removed-live guard for both openCanvas and openInEditor(live)', async () => {
    const dir = createTempDir()
    try {
      let liveItems: LiveBotItem[] = [
        {
          number: 77,
          uid: 'u77_inflight',
          title: '打开期间被移除的实时任务 #77',
          status: 'in_progress',
          owner: { name: 'neon4' },
          updatedAt: Date.now()
        }
      ]
      let listBotItemsReads = 0
      const bridge: BotBridge = {
        list: async () => [{ name: 'neon4', agent: 'gemini', purpose: '主线', chatsCount: 1 }],
        chats: async () => [],
        send: async () => ({ messageId: 'm1' }),
        listBotItems: async () => {
          listBotItemsReads += 1
          return liveItems
        },
        showBotItem: async () => null,
        listLiveWorktrees: async () => []
      }

      const runPathTest = async (entry: 'openCanvas' | 'openInEditor') => {
        liveItems = [
          {
            number: 77,
            uid: 'u77_inflight',
            title: '打开期间被移除的实时任务 #77',
            status: 'in_progress',
            owner: { name: 'neon4' },
            updatedAt: Date.now()
          }
        ]
        const subDir = createTempDir()
        try {
          const host = makeLocalHost(subDir)
          let releaseOpen: (() => void) | null = null
          let openStarted = false
          const worker = await mountWorker(
            {
              default: (loft) => {
                const origCall = loft.host.call.bind(loft.host)
                const wrappedLoft = {
                  ...loft,
                  host: {
                    ...loft.host,
                    call: (async (method: string, ...args: unknown[]) => {
                      if (method === 'editor.open') {
                        openStarted = true
                        await new Promise<void>((resolve) => {
                          releaseOpen = resolve
                        })
                      }
                      return (origCall as (m: string, ...a: unknown[]) => Promise<unknown>)(
                        method,
                        ...args
                      )
                    }) as typeof loft.host.call
                  }
                }
                return registerWorker(wrappedLoft, bridge, writeSnapshot, undefined, {
                  disableInitialAutoRefresh: true
                })
              }
            },
            { host, commands, events }
          )

          const initState = await worker.request('cognivein.state.get', {})
          const localA = initState.state.sandboxes.find((s) => !isLiveMissionSandbox(s))!
          assert.ok(localA)

          await worker.request('cognivein.refreshLiveMissions', { force: true })
          await worker.request('cognivein.sandbox.select', { sandboxId: 'live_item_77' })

          // Start opening live #77 — blocks on editor.open
          const openPromise =
            entry === 'openCanvas'
              ? worker.command('cognivein.openCanvas', {})
              : worker.request('cognivein.sandbox.openInEditor', { sandboxId: 'live_item_77' })

          for (let i = 0; i < 20 && !openStarted; i += 1) {
            await new Promise((r) => setTimeout(r, 5))
          }
          assert.equal(openStarted, true, `${entry}: editor.open should be in flight`)

          // While editor.open is suspended, empty the live list and start a force-refresh!
          // Note: refreshLiveMissions updates liveSandboxes BEFORE its trailing run(announce)
          // queues behind open's run(), so we wait until the empty list is read, release
          // editor.open, and await both promises to settle.
          liveItems = []
          const readsBeforeRefresh = listBotItemsReads
          const refreshPromise = worker.request('cognivein.refreshLiveMissions', { force: true })
          for (let i = 0; i < 40 && listBotItemsReads === readsBeforeRefresh; i += 1) {
            await new Promise((r) => setTimeout(r, 5))
          }
          assert.ok(
            listBotItemsReads > readsBeforeRefresh,
            `${entry}: refresh should read empty list`
          )
          // Allow refreshLiveMissions to finish projecting empty liveSandboxes before releasing editor.open
          await new Promise((r) => setTimeout(r, 20))

          // Now release editor.open and let both open & refresh complete
          assert.ok(releaseOpen)
          ;(releaseOpen as () => void)()
          await Promise.all([openPromise, refreshPromise])

          // All 3 parameterless commands MUST reject with READONLY_LIVE_MISSION and NEVER touch localA!
          for (const cmd of [
            'cognivein.runGate',
            'cognivein.generateAuditBrief',
            'cognivein.archiveActive'
          ] as const) {
            await assert.rejects(
              () => worker.command(cmd, {}),
              (err: unknown) =>
                (err as { code?: string } | null)?.code ===
                COGNIVEIN_ERROR_CODES.READONLY_LIVE_MISSION
            )
          }

          const storedAfter = host.data().storage[STORE_KEY] as CogniVeinStoreState
          const localAfter = storedAfter.sandboxes.find((s) => s.id === localA.id)!
          assert.equal(localAfter.status, 'active', `${entry}: local sandbox MUST NOT be archived`)

          await worker.deactivate()
        } finally {
          rmSync(subDir, { recursive: true, force: true })
        }
      }

      await runPathTest('openCanvas')
      await runPathTest('openInEditor')
    } finally {
      rmSync(dir, { recursive: true, force: true })
    }
  })

  test('Round-4 P1-2: failed saveStore when switching from live #77 to local B rolls back selection and preserves live guard (both sandbox.select and openInEditor)', async () => {
    const dir = createTempDir()
    try {
      const bridge: BotBridge = {
        list: async () => [{ name: 'neon4', agent: 'gemini', purpose: '主线', chatsCount: 1 }],
        chats: async () => [],
        send: async () => ({ messageId: 'm1' }),
        listBotItems: async () => [
          {
            number: 77,
            uid: 'u77_atomic',
            title: '原子切换保护任务 #77',
            status: 'in_progress',
            owner: { name: 'neon4' },
            updatedAt: Date.now()
          }
        ],
        showBotItem: async () => null,
        listLiveWorktrees: async () => []
      }

      const runSwitchFailTest = async (mode: 'select' | 'openInEditor') => {
        const subDir = createTempDir()
        try {
          const host = makeLocalHost(subDir)
          let failNextStoreWrite = false

          const worker = await mountWorker(
            {
              default: (loft) => {
                const origSet = loft.storage.set.bind(loft.storage)
                const wrappedLoft = {
                  ...loft,
                  storage: {
                    ...loft.storage,
                    set: async (key: string, value: JsonValue) => {
                      if (key === STORE_KEY && failNextStoreWrite) {
                        failNextStoreWrite = false
                        throw new Error('simulated_store_write_failure')
                      }
                      return origSet(key, value)
                    }
                  }
                }
                return registerWorker(wrappedLoft, bridge, writeSnapshot, undefined, {
                  disableInitialAutoRefresh: true
                })
              }
            },
            { host, commands, events }
          )

          const s0 = await worker.request('cognivein.state.get', {})
          const localA = s0.state.sandboxes[0]
          assert.ok(localA)

          // Create local B, then select A back so persisted activeSandboxId is A
          const createdB = await worker.request('cognivein.sandbox.create', {
            title: '本地沙盘 B',
            goal: '目标 B'
          })
          const localB = createdB.sandbox
          await worker.request('cognivein.sandbox.select', { sandboxId: localA.id })

          // Refresh & select live #77
          await worker.request('cognivein.refreshLiveMissions', { force: true })
          await worker.request('cognivein.sandbox.select', { sandboxId: 'live_item_77' })

          // Inject single STORE_KEY write failure when switching from live #77 to local B
          failNextStoreWrite = true
          if (mode === 'select') {
            await assert.rejects(
              () => worker.request('cognivein.sandbox.select', { sandboxId: localB.id }),
              /simulated_store_write_failure/
            )
          } else {
            await assert.rejects(
              () => worker.request('cognivein.sandbox.openInEditor', { sandboxId: localB.id }),
              /simulated_store_write_failure/
            )
          }

          // Live #77 MUST still be active & read-only guard MUST still block all 3 parameterless commands!
          const afterFail = await worker.request('cognivein.state.get', {})
          assert.equal(
            afterFail.state.activeSandboxId,
            'live_item_77',
            `${mode}: failed switch to local B must keep live #77 active`
          )
          for (const cmd of [
            'cognivein.runGate',
            'cognivein.generateAuditBrief',
            'cognivein.archiveActive'
          ] as const) {
            await assert.rejects(
              () => worker.command(cmd, {}),
              (err: unknown) =>
                (err as { code?: string } | null)?.code ===
                COGNIVEIN_ERROR_CODES.READONLY_LIVE_MISSION
            )
          }

          const storedAfter = host.data().storage[STORE_KEY] as CogniVeinStoreState
          assert.equal(
            storedAfter.sandboxes.find((s) => s.id === localA.id)?.status,
            'active',
            `${mode}: local A MUST remain untouched`
          )

          // Positive control: once storage recovers, switching to local B succeeds cleanly
          await worker.request('cognivein.sandbox.select', { sandboxId: localB.id })
          const afterRecover = await worker.request('cognivein.state.get', {})
          assert.equal(afterRecover.state.activeSandboxId, localB.id)

          await worker.deactivate()
        } finally {
          rmSync(subDir, { recursive: true, force: true })
        }
      }

      await runSwitchFailTest('select')
      await runSwitchFailTest('openInEditor')
    } finally {
      rmSync(dir, { recursive: true, force: true })
    }
  })

  test('Round-4 P2-1: explicit question:null / wait:null clears warm cache & disk mirror across partial page failure + budget exhaustion, prunes single-l canceled, and collapses latest dispatch chains', async () => {
    const dir = createTempDir()
    try {
      // Unit check 1: parseLiveBotItem distinguishes explicit null from omitted fields
      const parsedCleared = parseLiveBotItem({
        number: 42,
        uid: 'u42',
        title: '明确清空字段',
        status: 'in_progress',
        question: null,
        wait: null,
        links: []
      })!
      assert.equal(parsedCleared.hasQuestion, true)
      assert.equal(parsedCleared.question, null)
      assert.equal(parsedCleared.hasWait, true)
      assert.equal(parsedCleared.wait, null)

      const parsedOmitted = parseLiveBotItem({
        number: 42,
        uid: 'u42',
        title: '省略字段',
        status: 'needs_you'
      })!
      assert.equal(parsedOmitted.hasQuestion, undefined)
      assert.equal(parsedOmitted.question, undefined)
      assert.equal(parsedOmitted.hasWait, undefined)
      assert.equal(parsedOmitted.wait, undefined)

      // Unit check 2: collapse latest dispatch chain (ref: A, latest: B) + (ref: B) -> 1 worker
      const chainProj = projectLiveMissions(
        [
          {
            number: 90,
            uid: 'u90',
            title: 'latest 派遣链折叠验证',
            status: 'in_progress',
            owner: { name: 'neon4' },
            links: [
              {
                kind: 'dispatch',
                ref: 'disp_A',
                latest: 'disp_B',
                title: '旧派遣 A',
                state: 'working',
                agent: 'codex'
              },
              {
                kind: 'dispatch',
                ref: 'disp_B',
                title: '最新派遣 B',
                state: 'working',
                agent: 'codex'
              }
            ],
            updatedAt: Date.now()
          }
        ],
        [],
        Date.now()
      )
      assert.equal(
        chainProj.sandboxes[0].liveMission?.totalWorkersCount,
        1,
        'Chained latest dispatch A->B + B must deduplicate to 1 worker'
      )
      assert.equal(chainProj.sandboxes[0].liveMission?.activeWorkersCount, 1)

      // Integration check: partial page-2 failure + show clearing question/wait + canceled pruning + show budget exhaustion
      let round = 1
      const now = Date.now()
      const showCallsRound4: number[] = []
      const botAItemsBase: LiveBotItem[] = [
        {
          number: 42,
          uid: 'u42',
          title: '状态流转任务 #42',
          status: 'in_progress',
          owner: { name: 'botA' },
          updatedAt: now - 10_000,
          lastActivityAt: now - 10_000
        },
        {
          number: 45,
          uid: 'u45',
          title: '单 l 拼写取消任务 #45',
          status: 'in_progress',
          owner: { name: 'botA' },
          updatedAt: now - 11_000,
          lastActivityAt: now - 11_000
        }
      ]

      const bridge: BotBridge = {
        list: async () => [
          { name: 'botA', agent: 'gemini', purpose: 'A', chatsCount: 1 },
          { name: 'botB', agent: 'codex', purpose: 'B', chatsCount: 1 }
        ],
        chats: async () => [],
        send: async () => ({ messageId: 'm1' }),
        listBotItemsDetailed: async (botName) => {
          if (botName === 'botA') {
            if (round === 1) return { items: botAItemsBase, truncated: false }
            // Round 2, 3, 4: Bot A's page 2 fails!
            throw new Error('botA page 2 timeout')
          }
          // Bot B succeeds; in round 4 Bot B supplies 8 newer items to exhaust show budget!
          if (round === 4) {
            return {
              items: Array.from({ length: 8 }, (_, idx) => ({
                number: 201 + idx,
                uid: `ub_${201 + idx}`,
                title: `Bot B 抢占额度 #${201 + idx}`,
                status: 'in_progress',
                owner: { name: 'botB' },
                updatedAt: now + 50_000 + idx,
                lastActivityAt: now + 50_000 + idx
              })),
              truncated: false
            }
          }
          return {
            items: [
              {
                number: 100,
                uid: 'ub_100',
                title: 'Bot B 正常任务',
                status: 'in_progress',
                owner: { name: 'botB' },
                updatedAt: now - 20_000,
                lastActivityAt: now - 20_000
              }
            ],
            truncated: false
          }
        },
        showBotItem: async (num) => {
          if (round === 4) showCallsRound4.push(num)
          if (num === 42) {
            if (round === 2) {
              return parseLiveBotItem({
                number: 42,
                uid: 'u42',
                title: '状态流转任务 #42',
                status: 'needs_you',
                question: { text: 'OLD_DECISION_Q', gist: 'OLD_DECISION_Q' },
                wait: null,
                owner: { name: 'botA' },
                links: [],
                updatedAt: now - 5_000,
                lastActivityAt: now - 5_000
              })
            }
            if (round === 3) {
              // Explicitly clears question: null, wait: null!
              return parseLiveBotItem({
                number: 42,
                uid: 'u42',
                title: '状态流转任务 #42',
                status: 'in_progress',
                question: null,
                wait: null,
                owner: { name: 'botA' },
                links: [],
                updatedAt: now - 1_000,
                lastActivityAt: now - 1_000
              })
            }
          }
          if (num === 45 && round === 2) {
            // Single-l 'canceled' (real 1.8.1 CLI spelling!)
            return parseLiveBotItem({
              number: 45,
              uid: 'u45',
              title: '单 l 拼写取消任务 #45',
              status: 'canceled',
              owner: { name: 'botA' },
              links: [],
              updatedAt: now - 4_000,
              lastActivityAt: now - 4_000
            })
          }
          return null
        },
        listLiveWorktreesDetailed: async () => ({ worktrees: [], truncated: false })
      }

      const host = makeLocalHost(dir)
      const worker = await mountWorker(
        {
          default: (loft) =>
            registerWorker(loft, bridge, writeSnapshot, undefined, {
              disableInitialAutoRefresh: true
            })
        },
        { host, commands, events }
      )

      // Round 1: seed warm cache
      await worker.request('cognivein.refreshLiveMissions', { force: true })

      // Round 2: Bot A list fails, show #42 sets needs_you + OLD_DECISION_Q, show #45 sets canceled (single-l)
      round = 2
      const r2 = await worker.request('cognivein.refreshLiveMissions', { force: true })
      const sb42R2 = r2.state.sandboxes.find((s) => s.id === 'live_item_42')!
      assert.equal(sb42R2.liveMission?.itemStatus, 'needs_you')
      assert.equal(sb42R2.liveMission?.questionGist, 'OLD_DECISION_Q')
      assert.equal(
        r2.state.sandboxes.some((s) => s.id === 'live_item_45'),
        false,
        'Single-l canceled item #45 must be excluded immediately'
      )

      // Round 3: Bot A list still fails, show #42 returns status:in_progress, question:null, wait:null
      round = 3
      const r3 = await worker.request('cognivein.refreshLiveMissions', { force: true })
      const sb42R3 = r3.state.sandboxes.find((s) => s.id === 'live_item_42')!
      assert.equal(sb42R3.liveMission?.itemStatus, 'in_progress')
      assert.equal(
        sb42R3.liveMission?.questionGist,
        undefined,
        'Explicit question:null MUST clear questionGist'
      )
      assert.equal(
        JSON.stringify(sb42R3).includes('OLD_DECISION_Q'),
        false,
        'Cleared question text MUST NOT linger in goal summary or root branch'
      )

      // Round 4: Bot A list still fails AND Bot B exhausts all 8 show slots -> #42 still has NO OLD_DECISION_Q and #45 is pruned!
      round = 4
      const r4 = await worker.request('cognivein.refreshLiveMissions', { force: true })
      const sb42R4 = r4.state.sandboxes.find((s) => s.id === 'live_item_42')!
      assert.ok(sb42R4)
      assert.equal(sb42R4.liveMission?.questionGist, undefined)
      assert.equal(
        JSON.stringify(sb42R4).includes('OLD_DECISION_Q'),
        false,
        'Warm cache MUST NOT resurrect cleared question after show budget exhaustion'
      )
      assert.equal(
        showCallsRound4.includes(45),
        false,
        'Single-l canceled item #45 must be pruned from warm cache and never queried again'
      )

      // Disk mirror written by openInEditor also has zero OLD_DECISION_Q!
      const opened = await worker.request('cognivein.sandbox.openInEditor', {
        sandboxId: 'live_item_42'
      })
      assert.equal(opened.opened, true)
      assert.ok(opened.filePath)
      const diskText = readFileSync(opened.filePath!, 'utf8')
      assert.equal(diskText.includes('OLD_DECISION_Q'), false)

      await worker.deactivate()
    } finally {
      rmSync(dir, { recursive: true, force: true })
    }
  })

  test('Round-4 P2-2: removing active live #77 while live #88 remains returns valid activeSandboxId in state.get (passing validateStore) while keeping removed-live guard', async () => {
    const dir = createTempDir()
    try {
      let items: LiveBotItem[] = [
        {
          number: 77,
          uid: 'u77',
          title: '实时任务 #77',
          status: 'in_progress',
          owner: { name: 'neon4' },
          updatedAt: Date.now()
        },
        {
          number: 88,
          uid: 'u88',
          title: '实时任务 #88',
          status: 'in_progress',
          owner: { name: 'neon4' },
          updatedAt: Date.now() - 1000
        }
      ]
      const bridge: BotBridge = {
        list: async () => [{ name: 'neon4', agent: 'gemini', purpose: '主线', chatsCount: 1 }],
        chats: async () => [],
        send: async () => ({ messageId: 'm1' }),
        listBotItems: async () => items,
        showBotItem: async () => null,
        listLiveWorktrees: async () => []
      }
      const host = makeLocalHost(dir)
      const worker = await mountWorker(
        {
          default: (loft) =>
            registerWorker(loft, bridge, writeSnapshot, undefined, {
              disableInitialAutoRefresh: true
            })
        },
        { host, commands, events }
      )

      await worker.request('cognivein.refreshLiveMissions', { force: true })
      await worker.request('cognivein.sandbox.select', { sandboxId: 'live_item_77' })

      // Remove #77 while #88 remains
      items = items.filter((i) => i.number === 88)
      await worker.request('cognivein.refreshLiveMissions', { force: true })

      const st = await worker.request('cognivein.state.get', {})
      assert.equal(
        st.state.activeSandboxId,
        'live_item_88',
        'state.get MUST return an existing valid activeSandboxId (live_item_88), never dangling live_item_77'
      )
      validateStore(st.state)

      // Parameterless commands MUST still respect removed-live protection
      for (const cmd of [
        'cognivein.runGate',
        'cognivein.generateAuditBrief',
        'cognivein.archiveActive'
      ] as const) {
        await assert.rejects(
          () => worker.command(cmd, {}),
          (err: unknown) =>
            (err as { code?: string } | null)?.code === COGNIVEIN_ERROR_CODES.READONLY_LIVE_MISSION
        )
      }

      await worker.deactivate()
    } finally {
      rmSync(dir, { recursive: true, force: true })
    }
  })

  test('Round-4 P2-4: consecutive permanent saveStore failures after promote perform ZERO 3rd save attempt, and expectedItemUid mismatch rejects with ITEM_UID_MISMATCH', async () => {
    const dir = createTempDir()
    try {
      const bridge: BotBridge = {
        list: async () => [{ name: 'neon4', agent: 'gemini', purpose: '主线', chatsCount: 1 }],
        chats: async () => [],
        send: async () => ({ messageId: 'm1' }),
        listBotItems: async () => [
          {
            number: 82,
            uid: 'u82_new',
            title: '连续写失败与 UID 校验任务 #82',
            status: 'in_progress',
            owner: { name: 'neon4' },
            updatedAt: Date.now()
          }
        ],
        showBotItem: async () => null,
        listLiveWorktrees: async () => []
      }

      const host = makeLocalHost(dir)
      let storeWriteAttempts = 0

      const worker = await mountWorker(
        {
          default: (loft) => {
            const origSet = loft.storage.set.bind(loft.storage)
            const wrappedLoft = {
              ...loft,
              storage: {
                ...loft.storage,
                set: async (key: string, value: JsonValue) => {
                  if (key === STORE_KEY) {
                    storeWriteAttempts += 1
                    // 1st write = welcome seed, 2nd write = promote primary save;
                    // ALL writes from 3rd onwards permanently reject!
                    if (storeWriteAttempts >= 3) {
                      throw new Error('permanent_storage_readonly')
                    }
                  }
                  return origSet(key, value)
                }
              }
            }
            return registerWorker(wrappedLoft, bridge, writeSnapshot, undefined, {
              disableInitialAutoRefresh: true
            })
          }
        },
        { host, commands, events }
      )

      await worker.request('cognivein.refreshLiveMissions', { force: true })

      // 1. Mismatched expectedItemUid MUST reject with ITEM_UID_MISMATCH and create 0 copies!
      await assert.rejects(
        () =>
          worker.request('cognivein.promoteLiveMission', {
            sandboxId: 'live_item_82',
            expectedItemUid: 'u82_old_stale'
          }),
        (err: unknown) =>
          (err as { code?: string } | null)?.code === COGNIVEIN_ERROR_CODES.ITEM_UID_MISMATCH
      )
      assert.equal(storeWriteAttempts, 1, 'UID mismatch must reject before writing STORE_KEY')

      // 2. Matching expectedItemUid with permanent secondary write failure:
      //    MUST return ok:true + pathPersistWarning with ZERO 3rd promote write attempt!
      const promoted = await worker.request('cognivein.promoteLiveMission', {
        sandboxId: 'live_item_82',
        expectedItemUid: 'u82_new'
      })
      assert.equal(promoted.ok, true)
      assert.equal(promoted.opened, true)
      assert.ok(promoted.pathPersistWarning?.includes('permanent_storage_readonly'))
      assert.equal(
        storeWriteAttempts,
        3,
        'Must attempt ONLY seed (1) + promote primary save (2) + failed path persist (3) — ZERO trailing 4th save!'
      )

      const stored = host.data().storage[STORE_KEY] as CogniVeinStoreState
      const copies = stored.sandboxes.filter((s) => s.id === promoted.sandbox!.id)
      assert.equal(copies.length, 1)

      await worker.deactivate()
    } finally {
      rmSync(dir, { recursive: true, force: true })
    }
  })

  test('P0-1: keeps 45s bot list TTL on agent.status.changed, obeys cooldown on trailing refresh, skips unchanged showBotItem via version/lastEventId, and gates worktree ps', async () => {
    const dir = createTempDir()
    try {
      const now = Date.now()
      let botListCalls = 0
      let itemListCalls = 0
      let showCalls = 0
      let worktreePsCalls = 0
      let itemVersion = 3
      let itemLastEventId = 'e100'
      let itemUpdatedAt = now - 1000
      let itemHasWorkingLink = false
      let itemStatus: LiveBotItem['status'] = 'in_progress'
      let blockItemList = false
      let releaseItemList: (() => void) | null = null

      const bridge: BotBridge = {
        list: async () => {
          botListCalls += 1
          return [{ name: 'neon4', agent: 'antigravity', purpose: 'coordinator', chatsCount: 2 }]
        },
        chats: async () => [],
        send: async () => ({ messageId: 'm1' }),
        listBotItemsDetailed: async () => {
          itemListCalls += 1
          if (blockItemList) {
            blockItemList = false
            await new Promise<void>((r) => {
              releaseItemList = r
            })
          }
          if (itemStatus === 'done') {
            return { items: [], truncated: false }
          }
          return {
            truncated: false,
            items: [
              {
                number: 167,
                uid: 'u167',
                version: itemVersion,
                lastEventId: itemLastEventId,
                title: '五维审计任务',
                status: itemStatus,
                owner: { name: 'neon4' },
                links: itemHasWorkingLink
                  ? [
                      {
                        kind: 'dispatch',
                        ref: 'ctx_167',
                        title: 'Running worker',
                        state: 'working',
                        agent: 'antigravity'
                      }
                    ]
                  : [],
                updatedAt: itemUpdatedAt,
                lastActivityAt: itemUpdatedAt
              }
            ]
          }
        },
        showBotItem: async (num) => {
          showCalls += 1
          return {
            number: num,
            uid: 'u167',
            version: itemVersion,
            lastEventId: itemLastEventId,
            title: `五维审计任务 v${itemVersion}`,
            status: itemStatus,
            owner: { name: 'neon4' },
            events: [
              {
                id: itemLastEventId,
                kind: 'commented',
                actor: 'neon4',
                text: `event ${itemLastEventId}`
              }
            ],
            updatedAt: itemUpdatedAt,
            lastActivityAt: itemUpdatedAt
          }
        },
        listLiveWorktreesDetailed: async () => {
          worktreePsCalls += 1
          return { worktrees: [], truncated: false }
        }
      }

      const host = makeLocalHost(dir)
      const worker = await mountWorker(
        {
          default: (loft) =>
            registerWorker(loft, bridge, writeSnapshot, undefined, {
              debounceMs: 20,
              cooldownMs: 80,
              disableInitialAutoRefresh: true
            })
        },
        { host, commands, events }
      )

      // 1. Initial forced refresh populates bot list, show cache, and worktree cache
      await worker.request('cognivein.refreshLiveMissions', { force: true })
      assert.equal(botListCalls, 1)
      assert.equal(showCalls, 1)
      assert.equal(worktreePsCalls, 1)

      // 2. Non-forced refresh after cooldown with UNCHANGED version/lastEventId & 0 working dispatches:
      //    MUST reuse 45s bot list cache (0 calls), SKIP showBotItem (0 calls), AND SKIP worktree ps (0 calls)!
      await new Promise((r) => setTimeout(r, 95))
      await worker.emit('agent.status.changed', {
        workspaceId: 'ws_local',
        paneKey: 'p1',
        state: 'working',
        receivedAt: Date.now()
      })
      await new Promise((r) => setTimeout(r, 60))
      assert.equal(itemListCalls, 2, 'Event refresh must run item list after cooldown')
      assert.equal(botListCalls, 1, 'agent.status.changed MUST NOT bust 45s live bot list cache')
      assert.equal(showCalls, 1, 'Unchanged version+lastEventId+updatedAt MUST skip bot item show')
      assert.equal(worktreePsCalls, 1, '0 working dispatches within 20s TTL MUST skip worktree ps')

      // 3. When version/lastEventId changes AND a working dispatch appears -> showBotItem & worktree ps BOTH run!
      itemVersion = 4
      itemLastEventId = 'e101'
      itemUpdatedAt = now + 500
      itemHasWorkingLink = true
      await new Promise((r) => setTimeout(r, 95))
      await worker.request('cognivein.refreshLiveMissions', { force: false })
      assert.equal(showCalls, 2, 'Changed version/lastEventId MUST re-fetch bot item show')
      assert.equal(worktreePsCalls, 2, 'Active working dispatch MUST trigger worktree ps')
      assert.equal(botListCalls, 1, 'Bot list cache STILL reused within 45s TTL')

      // 4. Trailing refresh queued while in-flight MUST obey cooldown (NOT bypass cooldown!)
      itemHasWorkingLink = false
      blockItemList = true
      const inFlight = worker.request('cognivein.refreshLiveMissions', { force: true })
      for (let i = 0; i < 20 && !releaseItemList; i += 1) {
        await new Promise((r) => setTimeout(r, 5))
      }
      assert.ok(releaseItemList)
      await worker.emit('agent.status.changed', {
        workspaceId: 'ws_local',
        paneKey: 'p1',
        state: 'working',
        receivedAt: Date.now()
      })
      const itemCallsBeforeRelease = itemListCalls
      releaseItemList!()
      await inFlight
      // Wait 35ms (< 80ms cooldown, > 20ms debounce): trailing refresh MUST NOT have fired yet!
      await new Promise((r) => setTimeout(r, 35))
      assert.equal(
        itemListCalls,
        itemCallsBeforeRelease,
        'Trailing refresh must obey cooldownMs instead of firing after debounceMs only'
      )
      // Wait past 80ms cooldown: trailing refresh fires cleanly once
      await new Promise((r) => setTimeout(r, 85))
      assert.equal(itemListCalls, itemCallsBeforeRelease + 1)

      await worker.deactivate()
    } finally {
      rmSync(dir, { recursive: true, force: true })
    }
  })

  test('P0-2: real Agent Loft 1.8.1 worktree ps Tier-0 fallback matches active workers 1-to-1 and fails closed on ties/remote/non-working', () => {
    const now = 1_798_570_693_205
    const truncatedTitle =
      'CogniVein v0.4.0 Combined Final Fix: 5-Dimension Performance/Bug Audit (2 P0...'
    const fullTitle =
      'CogniVein v0.4.0 Combined Final Fix: 5-Dimension Performance/Bug Audit (2 P0 + 5 P1 + 4 P2)'

    // 1. Real 1.8.1 payload: NO dispatchId, linkedItems: [], truncated link.title vs full/truncated agent.taskTitle
    const liveItem: LiveBotItem = {
      number: 167,
      uid: 'u167',
      title: '复核审计智脉 v0.4.0',
      status: 'in_progress',
      owner: { name: 'neon4', botId: 'bot_neon4' },
      links: [
        {
          kind: 'dispatch',
          ref: 'ctx_916379429e92',
          title: truncatedTitle,
          state: 'working',
          agent: 'antigravity',
          startedAt: now - 10_000
        },
        {
          kind: 'dispatch',
          ref: 'ctx_done_prev',
          title: 'CogniVein v0.4.0 Completed Previous Audit Task That Must Not Match Active Agent',
          state: 'completed',
          agent: 'antigravity',
          startedAt: now - 90_000,
          settledAt: now - 50_000,
          report: { subject: 'audit done', body: 'done' }
        }
      ],
      updatedAt: now
    }
    const realWorktrees: LiveWorktreeInfo[] = [
      {
        worktreeId: 'repo::/ws/v040-live-missions',
        hostId: 'local',
        repo: 'agent-loft-cognivein',
        branch: 'refs/heads/feat/v040-live-missions',
        bot: 'neon4',
        displayName: 'v040-live-missions',
        status: 'working',
        linkedItems: [],
        agents: [
          {
            paneKey: 'structured-agent-session-6013be6f:pane',
            loftSessionId: '6013be6f-d193-4026-b8c7-efeab4bb9474',
            state: 'working',
            agentType: 'antigravity',
            taskTitle: fullTitle,
            toolName: 'edit_file',
            toolInput: 'src/live-missions.ts',
            prompt: 'Fix real 1.8.1 worker matching',
            lastAssistantMessage: 'Updating Tier-0 matcher',
            updatedAt: now
          }
        ]
      }
    ]

    const projected = projectLiveMissions([liveItem], realWorktrees, now)
    assert.equal(projected.sandboxes.length, 1)
    const workerBranch = projected.sandboxes[0].branches.find(
      (b) => b.id === 'b_item_167_d_ctx_916379429e92'
    )!
    assert.ok(workerBranch)
    assert.ok(
      workerBranch.workLog?.some((w) => w.title.includes('edit_file')),
      'Real 1.8.1 working worker MUST match via strict Tier-0 and expose toolName'
    )
    assert.ok(
      workerBranch.replies.some((r) => r.content.includes('Updating Tier-0 matcher')),
      'Real 1.8.1 working worker MUST expose lastAssistantMessage'
    )
    assert.ok(
      workerBranch.artifacts?.some((a) => a.ref === 'refs/heads/feat/v040-live-missions'),
      'Real 1.8.1 working worker MUST expose worktree branch artifact'
    )

    // 1b. Same dispatch ref (`ctx_916379429e92`) linked to TWO Bot Items (#164 & #167) MUST match on BOTH!
    const siblingItem: LiveBotItem = {
      ...liveItem,
      number: 164,
      uid: 'u164',
      title: '关联同一派发的父任务 #164',
      links: [liveItem.links![0]]
    }
    const sharedProj = projectLiveMissions([siblingItem, liveItem], realWorktrees, now)
    assert.equal(sharedProj.sandboxes.length, 2)
    for (const sb of sharedProj.sandboxes) {
      const br = sb.branches.find((b) => b.id.endsWith('_d_ctx_916379429e92'))!
      assert.ok(
        br.workLog?.some((w) => w.title.includes('edit_file')),
        `Shared dispatch ref across multiple items must match on ${sb.id}`
      )
    }

    // 2. Fail-closed on ambiguous tie (2 working agents matching same link -> 0 matches!)
    const tiedWorktrees: LiveWorktreeInfo[] = [
      ...realWorktrees,
      {
        worktreeId: 'repo::/ws/v040-live-missions-2',
        hostId: 'local',
        repo: 'agent-loft-cognivein',
        branch: 'refs/heads/feat/v040-copy',
        bot: 'neon4',
        displayName: 'v040-copy',
        status: 'working',
        linkedItems: [],
        agents: [
          {
            paneKey: 'structured-agent-session-second:pane',
            loftSessionId: 'second-session',
            state: 'working',
            agentType: 'antigravity',
            taskTitle: fullTitle,
            toolName: 'run_command',
            updatedAt: now
          }
        ]
      }
    ]
    const tiedProj = projectLiveMissions([liveItem], tiedWorktrees, now)
    const tiedBranch = tiedProj.sandboxes[0].branches.find(
      (b) => b.id === 'b_item_167_d_ctx_916379429e92'
    )!
    assert.equal(
      tiedBranch.workLog?.some(
        (w) => w.title.includes('edit_file') || w.title.includes('run_command')
      ),
      false,
      'Ambiguous 2-agent tie MUST fail closed (0 Tier-0 matches)'
    )

    // 3. Fail-closed on 1 agent matching 2 distinct working links!
    const twoLinksItem: LiveBotItem = {
      ...liveItem,
      links: [
        liveItem.links![0],
        {
          kind: 'dispatch',
          ref: 'ctx_competing_link',
          title: truncatedTitle,
          state: 'working',
          agent: 'antigravity',
          startedAt: now - 5_000
        }
      ]
    }
    const competingProj = projectLiveMissions([twoLinksItem], realWorktrees, now)
    for (const br of competingProj.sandboxes[0].branches) {
      assert.equal(
        br.workLog?.some((w) => w.title.includes('edit_file')),
        false,
        'Single agent ambiguously matching 2 working links MUST fail closed'
      )
    }

    // 4. Fail-closed on remote dispatch, remote/missing hostId, bot mismatch, agentType mismatch, or non-working state
    const negativeCases: Array<{ label: string; item: LiveBotItem; wts: LiveWorktreeInfo[] }> = [
      {
        label: 'remote dispatch link',
        item: {
          ...liveItem,
          links: [{ ...liveItem.links![0], host: 'ssh:remote-box' }]
        },
        wts: realWorktrees
      },
      {
        label: 'missing worktree hostId',
        item: liveItem,
        wts: [{ ...realWorktrees[0], hostId: undefined }]
      },
      {
        label: 'bot owner mismatch',
        item: liveItem,
        wts: [{ ...realWorktrees[0], bot: 'Sol6.2' }]
      },
      {
        label: 'agentType mismatch',
        item: liveItem,
        wts: [
          {
            ...realWorktrees[0],
            agents: [{ ...realWorktrees[0].agents[0], agentType: 'codex' }]
          }
        ]
      },
      {
        label: 'idle agent',
        item: liveItem,
        wts: [
          {
            ...realWorktrees[0],
            agents: [{ ...realWorktrees[0].agents[0], state: 'idle' }]
          }
        ]
      },
      {
        label: 'short prefix < 24 chars',
        item: {
          ...liveItem,
          links: [{ ...liveItem.links![0], title: 'Short task title...' }]
        },
        wts: [
          {
            ...realWorktrees[0],
            agents: [
              { ...realWorktrees[0].agents[0], taskTitle: 'Short task title extended details' }
            ]
          }
        ]
      }
    ]
    for (const nc of negativeCases) {
      const p = projectLiveMissions([nc.item], nc.wts, now)
      const br = p.sandboxes[0].branches.find((b) => b.id === 'b_item_167_d_ctx_916379429e92')!
      assert.equal(
        br.workLog?.some((w) => w.title.includes('edit_file')),
        false,
        `Tier-0 must reject ${nc.label}`
      )
    }
  })

  test('P1-4 & P2-3: parseEvent keeps made/linked/edited events with resolved bot names, and CLI timeout with partial stdout rejects as timeout', async () => {
    const bridge = createBotBridge(async (args) => {
      if (args[0] === 'bot' && args[1] === 'list') {
        return JSON.stringify({
          ok: true,
          result: {
            bots: [
              {
                id: 'bot_id_neon4',
                name: 'neon4',
                agent: 'antigravity',
                paused: false,
                chats: { count: 2 }
              },
              {
                id: 'bot_id_sol62',
                name: 'Sol6.2',
                agent: 'codex',
                paused: false,
                chats: { count: 1 }
              }
            ]
          }
        })
      }
      if (args[0] === 'bot' && args[1] === 'item' && args[2] === 'show') {
        return JSON.stringify({
          ok: true,
          result: {
            item: {
              number: 167,
              uid: 'u167',
              version: 5,
              lastEventId: 'e4',
              title: '实机事件解析测试',
              status: 'in_progress',
              owner: { botId: 'bot_id_neon4', name: 'neon4' },
              updatedAt: 1798570684476
            },
            events: [
              {
                id: 'e1',
                kind: 'made',
                actor: { kind: 'bot', botId: 'bot_id_neon4' },
                data: { title: '实机事件解析测试', doneMeans: '零事件丢失' },
                at: 1798570100000
              },
              {
                id: 'e2',
                kind: 'linked',
                actor: { kind: 'bot', botId: 'bot_id_sol62' },
                data: { links: ['dispatch:ctx_abc', { kind: 'pr', ref: 'PR#42' }] },
                at: 1798570200000
              },
              {
                id: 'e3',
                kind: 'edited',
                actor: { kind: 'bot', botId: 'bot_id_sol62' },
                data: { fields: { title: 'new', doneMeans: 'updated' } },
                at: 1798570300000
              },
              {
                id: 'e4',
                kind: 'status',
                actor: { kind: 'bot', botId: 'bot_id_neon4' },
                data: { from: 'planned', to: 'in_progress' },
                at: 1798570400000
              }
            ]
          }
        })
      }
      return JSON.stringify({ ok: true, result: {} })
    })

    await bridge.list()
    const shown = await bridge.showBotItem!(167)
    assert.ok(shown)
    assert.equal(shown.version, 5)
    assert.equal(shown.lastEventId, 'e4')
    assert.equal(
      shown.events?.length,
      4,
      'All 4 events (made/linked/edited/status) must be retained'
    )
    assert.equal(shown.events![0].actor, 'neon4')
    assert.ok(shown.events![0].text?.includes('创建任务：实机事件解析测试'))
    assert.equal(shown.events![1].actor, 'Sol6.2')
    assert.ok(shown.events![1].text?.includes('关联：dispatch:ctx_abc, pr:PR#42'))
    assert.equal(shown.events![2].actor, 'Sol6.2')
    assert.ok(shown.events![2].text?.includes('更新：title, doneMeans'))
    assert.equal(shown.events![3].actor, 'neon4')
    assert.ok(shown.events![3].text?.includes('planned → in_progress'))

    // Verify projected root branch keeps ALL 4 events (0 dropped!)
    const proj = projectLiveMissions([shown], [], 1798570684476)
    const rootBranch = proj.sandboxes[0].branches[0]
    assert.equal(rootBranch.workLog?.length, 4)
    assert.ok(rootBranch.workLog?.every((w) => w.actor === 'neon4' || w.actor === 'Sol6.2'))

    // P2-3: Timeout/signal-kill with partial stdout MUST reject cleanly, NOT as invalid JSON
    const dir = createTempDir()
    const prevCmd = process.env.AGENT_LOFT_CLI_COMMAND
    try {
      const fastTimeoutCli = join(dir, 'sigterm-partial-cli.sh')
      writeFileSync(fastTimeoutCli, '#!/bin/sh\nprintf "{\\"partial\\":"\nkill -TERM $$\n', {
        mode: 0o755
      })
      process.env.AGENT_LOFT_CLI_COMMAND = fastTimeoutCli
      const defaultBridge = createBotBridge()
      await assert.rejects(
        () => defaultBridge.list(),
        (err: unknown) => {
          const msg = err instanceof Error ? err.message : String(err)
          assert.equal(
            msg.includes('未返回有效 JSON'),
            false,
            `Killed/timed-out CLI with partial stdout must NOT be masked as invalid JSON: ${msg}`
          )
          return true
        }
      )
    } finally {
      if (prevCmd === undefined) delete process.env.AGENT_LOFT_CLI_COMMAND
      else process.env.AGENT_LOFT_CLI_COMMAND = prevCmd
      rmSync(dir, { recursive: true, force: true })
    }
  })

  test('Round-8 P0 & Safeguard #1: Tier-0 rejects incomplete lists, non-truncated prefixes, missing anchors, conflicting identities, truncated worktrees, and keeps timestamp-less items deterministic', () => {
    const now = 1_798_570_900_000
    const makeWorktree = (overrides: Partial<LiveWorktreeInfo> = {}): LiveWorktreeInfo => ({
      worktreeId: 'repo::/ws/wt-b',
      hostId: 'local',
      repo: 'agent-loft-cognivein',
      branch: 'refs/heads/branch-20',
      bot: 'neon4',
      agents: [
        {
          paneKey: 'pane-b',
          loftSessionId: 'sess-b',
          state: 'working',
          agentType: 'codex',
          taskTitle: 'Review repository build and release status',
          prompt: 'PROMPT_20',
          lastAssistantMessage: 'ANSWER_20',
          toolName: 'TOOL_20',
          toolInput: 'INPUT_20',
          updatedAt: now
        }
      ],
      ...overrides
    })

    const itemA: LiveBotItem = {
      number: 10,
      uid: 'U10',
      title: 'Item A',
      status: 'in_progress',
      owner: { name: 'neon4' },
      links: [
        {
          kind: 'dispatch',
          ref: 'ctx_10',
          title: 'Review repository build and release status',
          state: 'working',
          agent: 'codex',
          startedAt: now - 10_000
        }
      ],
      updatedAt: now
    }

    const hasAnyBMarker = (sandbox: unknown): boolean => {
      const s = JSON.stringify(sandbox)
      return (
        s.includes('PROMPT_20') ||
        s.includes('ANSWER_20') ||
        s.includes('TOOL_20') ||
        s.includes('INPUT_20') ||
        s.includes('branch-20')
      )
    }

    // (a) Incomplete bot list (page-2 failure: allBotListsHealthy=false) -> Tier-0 strictly disabled (0/5 markers)
    const projIncomplete = projectLiveMissions([itemA], [makeWorktree()], now, undefined, {
      allBotListsHealthy: false,
      freshBotNames: new Set(['other-bot']),
      worktreeListComplete: true
    })
    assert.equal(hasAnyBMarker(projIncomplete.sandboxes[0]), false)

    // (b) Untruncated 38-char A title vs longer unrelated B title (no ellipsis) -> 0/5 match
    const itemUntrunc: LiveBotItem = {
      ...itemA,
      links: [
        {
          kind: 'dispatch',
          ref: 'ctx_untrunc',
          title: 'Review export logs for the nightly run',
          state: 'working',
          agent: 'codex'
        }
      ]
    }
    const wtLonger = makeWorktree({
      agents: [
        {
          ...makeWorktree().agents[0],
          taskTitle: 'Review export logs for the nightly run from an unrelated sandbox'
        }
      ]
    })
    const projUntrunc = projectLiveMissions([itemUntrunc], [wtLonger], now, undefined, {
      allBotListsHealthy: true,
      freshBotNames: new Set(['neon4']),
      worktreeListComplete: true
    })
    assert.equal(hasAnyBMarker(projUntrunc.sandboxes[0]), false)

    // (c) Truncated ellipsis >= 24 chars matches; short < 24 chars truncated rejected
    const itemTruncOk: LiveBotItem = {
      ...itemA,
      links: [
        {
          kind: 'dispatch',
          ref: 'ctx_trunc_ok',
          title: 'Review export logs for the nightly...',
          state: 'working',
          agent: 'codex'
        }
      ]
    }
    const projTruncOk = projectLiveMissions([itemTruncOk], [wtLonger], now, undefined, {
      allBotListsHealthy: true,
      freshBotNames: new Set(['neon4']),
      worktreeListComplete: true
    })
    assert.equal(hasAnyBMarker(projTruncOk.sandboxes[0]), true)

    const itemTruncShort: LiveBotItem = {
      ...itemA,
      links: [
        {
          kind: 'dispatch',
          ref: 'ctx_trunc_short',
          title: 'Review export logs...',
          state: 'working',
          agent: 'codex'
        }
      ]
    }
    const projTruncShort = projectLiveMissions([itemTruncShort], [wtLonger], now, undefined, {
      allBotListsHealthy: true,
      freshBotNames: new Set(['neon4']),
      worktreeListComplete: true
    })
    assert.equal(hasAnyBMarker(projTruncShort.sandboxes[0]), false)

    // (d) Missing wt.bot, missing agentType, missing link.agent, missing item.owner -> all rejected
    const wtNoBot = makeWorktree({ bot: undefined })
    assert.equal(hasAnyBMarker(projectLiveMissions([itemA], [wtNoBot], now).sandboxes[0]), false)

    const wtNoAgentType = makeWorktree({
      agents: [{ ...makeWorktree().agents[0], agentType: undefined }]
    })
    assert.equal(
      hasAnyBMarker(projectLiveMissions([itemA], [wtNoAgentType], now).sandboxes[0]),
      false
    )

    const itemNoLinkAgent: LiveBotItem = {
      ...itemA,
      links: [{ ...itemA.links![0], agent: undefined }]
    }
    assert.equal(
      hasAnyBMarker(projectLiveMissions([itemNoLinkAgent], [makeWorktree()], now).sandboxes[0]),
      false
    )

    const itemNoOwner: LiveBotItem = { ...itemA, owner: undefined }
    assert.equal(
      hasAnyBMarker(projectLiveMissions([itemNoOwner], [makeWorktree()], now).sandboxes[0]),
      false
    )

    // (e) Conflicting unclaimed agent.dispatchId/dispatchRef OR wt.linkedItems for another Bot Item -> rejected
    const wtConflictDispatch = makeWorktree({
      agents: [{ ...makeWorktree().agents[0], dispatchId: 'ctx_other_999' }]
    })
    assert.equal(
      hasAnyBMarker(projectLiveMissions([itemA], [wtConflictDispatch], now).sandboxes[0]),
      false
    )

    const wtConflictDispatchRef = makeWorktree({
      agents: [{ ...makeWorktree().agents[0], dispatchRef: 'ctx_other_998' }]
    })
    assert.equal(
      hasAnyBMarker(projectLiveMissions([itemA], [wtConflictDispatchRef], now).sandboxes[0]),
      false
    )

    const wtOtherBotItem = makeWorktree({ linkedItems: [999] })
    assert.equal(
      hasAnyBMarker(projectLiveMissions([itemA], [wtOtherBotItem], now).sandboxes[0]),
      false
    )

    // External GitHub PR link alone must NOT block healthy Tier-0 match
    const wtExternalPrOnly = makeWorktree({
      linkedItemRefs: [
        {
          provider: 'github',
          type: 'pr',
          number: 999,
          url: 'https://github.com/example/repo/pull/999'
        }
      ]
    })
    assert.equal(
      hasAnyBMarker(projectLiveMissions([itemA], [wtExternalPrOnly], now).sandboxes[0]),
      true
    )

    // (f) worktreeListComplete: false (worktree ps truncated/partial) -> Tier-0 rejected
    const projTruncWt = projectLiveMissions([itemA], [makeWorktree()], now, undefined, {
      allBotListsHealthy: true,
      freshBotNames: new Set(['neon4']),
      worktreeListComplete: false
    })
    assert.equal(hasAnyBMarker(projTruncWt.sandboxes[0]), false)

    // (g) Healthy 1.8.1 exact match with all anchors present -> matches 100%
    const projHealthy = projectLiveMissions([itemA], [makeWorktree()], now, undefined, {
      allBotListsHealthy: true,
      freshBotNames: new Set(['neon4']),
      worktreeListComplete: true
    })
    const healthyJson = JSON.stringify(projHealthy.sandboxes[0])
    for (const marker of ['PROMPT_20', 'ANSWER_20', 'TOOL_20', 'INPUT_20', 'branch-20']) {
      assert.ok(healthyJson.includes(marker), `Healthy exact match must retain ${marker}`)
    }

    // (h) Safeguard #1: Timestamp-less item keeps deterministic createdAt/updatedAt across advancing polls
    const timelessItem: LiveBotItem = {
      number: 42,
      uid: 'U42',
      title: 'Timeless task',
      status: 'in_progress',
      owner: { name: 'neon4' }
    }
    const p1 = projectLiveMissions([timelessItem], [], now).sandboxes[0]
    const p2 = projectLiveMissions([timelessItem], [], now + 60_000).sandboxes[0]
    assert.equal(p1.createdAt, 0)
    assert.equal(p1.updatedAt, 0)
    assert.equal(p2.createdAt, 0)
    assert.equal(p2.updatedAt, 0)
    assert.equal(p1.mainNodes[0].updatedAt, p2.mainNodes[0].updatedAt)
  })

  test('Round-9 P0: whole-pair Bot-Item ref conflict rejection and identityConflictedItemKeys Tier-0 disable', () => {
    const now = 1_776_750_000_000
    const sharedTitle = 'Review repository build and release status'
    const itemA: LiveBotItem = {
      number: 10,
      uid: 'uid10',
      title: 'Item A',
      status: 'in_progress',
      owner: { name: 'alpha' },
      links: [
        { kind: 'dispatch', ref: 'ctx_10', state: 'working', agent: 'codex', title: sharedTitle }
      ]
    }
    const bMarkers = ['PROMPT_20', 'ANSWER_20', 'TOOL_20', 'INPUT_20', 'branch-20']
    const countBMarkers = (sb: unknown) => {
      const text = JSON.stringify(sb)
      return bMarkers.filter((m) => text.includes(m)).length
    }
    const makeWt = (overrides: Partial<LiveWorktreeInfo>): LiveWorktreeInfo => ({
      worktreeId: 'wt-b',
      hostId: 'local',
      bot: 'alpha',
      branch: 'branch-20',
      agents: [
        {
          agentType: 'codex',
          state: 'working',
          loftSessionId: 'sess-b',
          paneKey: 'pane-b',
          taskTitle: sharedTitle,
          prompt: 'PROMPT_20',
          lastAssistantMessage: 'ANSWER_20',
          toolName: 'TOOL_20',
          toolInput: 'INPUT_20'
        }
      ],
      ...overrides
    })

    // 1. Conflicting { number: 10, uid: 'uid20' } (even when linkedItems also lists [10]) -> 0/5 B markers!
    const wtSameNumWrongUid = makeWt({
      linkedItems: [10],
      linkedItemRefs: [{ provider: 'agent-loft', type: 'bot_item', number: 10, uid: 'uid20' }]
    })
    assert.equal(
      countBMarkers(projectLiveMissions([itemA], [wtSameNumWrongUid], now).sandboxes[0]),
      0,
      'Conflicting {number:10, uid:uid20} MUST be rejected for #10/uid10 (0/5 B markers)'
    )

    // 2. Conflicting { number: 20, uid: 'uid10' } -> 0/5 B markers!
    const wtWrongNumSameUid = makeWt({
      linkedItems: [20],
      linkedItemRefs: [{ provider: 'agent-loft', type: 'bot_item', number: 20, uid: 'uid10' }]
    })
    assert.equal(
      countBMarkers(projectLiveMissions([itemA], [wtWrongNumSameUid], now).sandboxes[0]),
      0,
      'Conflicting {number:20, uid:uid10} MUST be rejected for #10/uid10 (0/5 B markers)'
    )

    // 3. Matching coherent pair { number: 10, uid: 'uid10' } -> 5/5 markers allowed
    const wtMatchingPair = makeWt({
      linkedItems: [10],
      linkedItemRefs: [{ provider: 'agent-loft', type: 'bot_item', number: 10, uid: 'uid10' }]
    })
    assert.equal(
      countBMarkers(projectLiveMissions([itemA], [wtMatchingPair], now).sandboxes[0]),
      5,
      'Coherent matching {number:10, uid:uid10} MUST match'
    )

    // 4. identityConflictedItemKeys disables Tier-0 for #10:uid10 (0/5 markers)
    const wtPlain = makeWt({ linkedItems: [] })
    assert.equal(
      countBMarkers(
        projectLiveMissions([itemA], [wtPlain], now, undefined, {
          allBotListsHealthy: true,
          freshBotNames: new Set(['alpha']),
          worktreeListComplete: true,
          identityConflictedItemKeys: new Set(['10:uid10'])
        }).sandboxes[0]
      ),
      0,
      'identityConflictedItemKeys MUST disable Tier-0 title matching (0/5 markers)'
    )
  })

  test('Round-10 P1: conflicted item B stays a Tier-0 title competitor so same-title A also gets 0/5 while unrelated C gets 5/5', () => {
    const now = 1_776_750_000_000
    const sharedTitle = 'Review repository build and release status'
    const cTitle = 'Unrelated mission C build verification'
    const itemA: LiveBotItem = {
      number: 10,
      uid: 'uid10',
      title: 'Item A',
      status: 'in_progress',
      owner: { name: 'alpha' },
      links: [
        { kind: 'dispatch', ref: 'ctx_10', state: 'working', agent: 'codex', title: sharedTitle }
      ]
    }
    const itemB: LiveBotItem = {
      number: 20,
      uid: 'uid20',
      title: 'Item B',
      status: 'in_progress',
      owner: { name: 'alpha' },
      links: [
        { kind: 'dispatch', ref: 'ctx_20', state: 'working', agent: 'codex', title: sharedTitle }
      ]
    }
    const itemC: LiveBotItem = {
      number: 30,
      uid: 'uid30',
      title: 'Item C',
      status: 'in_progress',
      owner: { name: 'alpha' },
      links: [{ kind: 'dispatch', ref: 'ctx_30', state: 'working', agent: 'codex', title: cTitle }]
    }
    const wtB: LiveWorktreeInfo = {
      worktreeId: 'wt-b',
      hostId: 'local',
      bot: 'alpha',
      branch: 'branch-20',
      linkedItems: [],
      agents: [
        {
          agentType: 'codex',
          state: 'working',
          loftSessionId: 'sess-b',
          paneKey: 'pane-b',
          taskTitle: sharedTitle,
          prompt: 'PROMPT_20',
          lastAssistantMessage: 'ANSWER_20',
          toolName: 'TOOL_20',
          toolInput: 'INPUT_20'
        }
      ]
    }
    const wtC: LiveWorktreeInfo = {
      worktreeId: 'wt-c',
      hostId: 'local',
      bot: 'alpha',
      branch: 'branch-30',
      linkedItems: [],
      agents: [
        {
          agentType: 'codex',
          state: 'working',
          loftSessionId: 'sess-c',
          paneKey: 'pane-c',
          taskTitle: cTitle,
          prompt: 'PROMPT_30',
          lastAssistantMessage: 'ANSWER_30',
          toolName: 'TOOL_30',
          toolInput: 'INPUT_30'
        }
      ]
    }

    const projected = projectLiveMissions([itemA, itemB, itemC], [wtB, wtC], now, undefined, {
      allBotListsHealthy: true,
      freshBotNames: new Set(['alpha']),
      worktreeListComplete: true,
      identityConflictedItemKeys: new Set(['20:uid20'])
    })

    const sbA = projected.sandboxes.find((s) => s.liveMission?.itemNumber === 10)!
    const sbB = projected.sandboxes.find((s) => s.liveMission?.itemNumber === 20)!
    const sbC = projected.sandboxes.find((s) => s.liveMission?.itemNumber === 30)!
    const bMarkers = ['PROMPT_20', 'ANSWER_20', 'TOOL_20', 'INPUT_20', 'branch-20']
    const cMarkers = ['PROMPT_30', 'ANSWER_30', 'TOOL_30', 'INPUT_30', 'branch-30']
    const count = (sb: unknown, markers: string[]) => {
      const text = JSON.stringify(sb)
      return markers.filter((m) => text.includes(m)).length
    }

    assert.equal(count(sbA, bMarkers), 0, 'Same-title A MUST get 0/5 when conflicted B competes')
    assert.equal(count(sbB, bMarkers), 0, 'Conflicted B itself MUST get 0/5')
    assert.equal(count(sbC, cMarkers), 5, 'Unrelated C MUST continue matching cleanly (5/5)')
  })

  test('Round-11 P0: completed/closed dispatch exact-session exclusion and agentProvenanceByKey block lingering B while preserving new A and steady-state A', () => {
    const now = 1_776_760_000_000
    const sharedTitle = 'Review repository build and release status'
    const bMarkers = ['PROMPT_20', 'ANSWER_20', 'TOOL_20', 'INPUT_20', 'branch-20']
    const aMarkers = ['PROMPT_10', 'ANSWER_10', 'TOOL_10', 'INPUT_10', 'branch-10']
    const count = (sb: unknown, markers: string[]) => {
      const text = JSON.stringify(sb)
      return markers.filter((m) => text.includes(m)).length
    }

    const wtB: LiveWorktreeInfo = {
      worktreeId: 'wt-b',
      hostId: 'local',
      bot: 'alpha',
      branch: 'branch-20',
      linkedItems: [],
      agents: [
        {
          agentType: 'codex',
          state: 'working',
          loftSessionId: 'session_B',
          paneKey: 'pane-b',
          taskTitle: sharedTitle,
          prompt: 'PROMPT_20',
          lastAssistantMessage: 'ANSWER_20',
          toolName: 'TOOL_20',
          toolInput: 'INPUT_20'
        }
      ]
    }
    const wtANewTier0: LiveWorktreeInfo = {
      worktreeId: 'wt-a',
      hostId: 'local',
      bot: 'alpha',
      branch: 'branch-10',
      linkedItems: [],
      agents: [
        {
          agentType: 'codex',
          state: 'working',
          loftSessionId: 'session_A_brand_new',
          paneKey: 'pane-a',
          taskTitle: sharedTitle,
          prompt: 'PROMPT_10',
          lastAssistantMessage: 'ANSWER_10',
          toolName: 'TOOL_10',
          toolInput: 'INPUT_10'
        }
      ]
    }
    const wtAExact: LiveWorktreeInfo = {
      worktreeId: 'wt-a',
      hostId: 'local',
      bot: 'alpha',
      branch: 'branch-10',
      linkedItems: [],
      agents: [
        {
          agentType: 'codex',
          state: 'working',
          loftSessionId: 'session_A2',
          paneKey: 'pane-a',
          taskTitle: sharedTitle,
          prompt: 'PROMPT_10',
          lastAssistantMessage: 'ANSWER_10',
          toolName: 'TOOL_10',
          toolInput: 'INPUT_10'
        }
      ]
    }

    // 1. Completed/closed dispatch exact-session exclusion (latest='session_B', ref='session_B', ref='pane-b')
    for (const closedLink of [
      { kind: 'dispatch', ref: 'ctx_20', latest: 'session_B', state: 'completed' },
      { kind: 'dispatch', ref: 'session_B', state: 'completed' },
      { kind: 'dispatch', ref: 'pane-b', state: 'completed' }
    ]) {
      const doneB: LiveBotItem = {
        number: 20,
        uid: 'uid20',
        title: 'Task B Done',
        status: 'done',
        owner: { name: 'alpha' },
        links: [closedLink]
      }
      const activeA: LiveBotItem = {
        number: 10,
        uid: 'uid10',
        title: 'Task A',
        status: 'in_progress',
        owner: { name: 'alpha' },
        links: [
          {
            kind: 'dispatch',
            ref: 'ctx_A',
            latest: 'session_A2',
            state: 'working',
            agent: 'codex',
            title: sharedTitle
          }
        ]
      }
      const projLingering = projectLiveMissions([doneB, activeA], [wtB], now, undefined, {
        allBotListsHealthy: true,
        freshBotNames: new Set(['alpha']),
        worktreeListComplete: true
      })
      const sbA = projLingering.sandboxes.find((s) => s.liveMission?.itemNumber === 10)!
      assert.equal(
        count(sbA, bMarkers),
        0,
        `Closed link (${JSON.stringify(closedLink)}) MUST exclude lingering session_B from A Tier-0`
      )

      const projExactA = projectLiveMissions([doneB, activeA], [wtAExact], now, undefined, {
        allBotListsHealthy: true,
        freshBotNames: new Set(['alpha']),
        worktreeListComplete: true
      })
      const sbAExact = projExactA.sandboxes.find((s) => s.liveMission?.itemNumber === 10)!
      assert.equal(count(sbAExact, bMarkers), 0)
      assert.equal(count(sbAExact, aMarkers), 5, 'Exact session_A2 MUST match A cleanly (5/5)')
    }

    // 2. Cross-cycle agentProvenanceByKey: Cycle 1 B owns session_B via Tier-0 -> Cycle 2 A rejects lingering session_B
    const workingB: LiveBotItem = {
      number: 20,
      uid: 'uid20',
      title: 'Task B',
      status: 'in_progress',
      owner: { name: 'alpha' },
      links: [
        { kind: 'dispatch', ref: 'ctx_20', state: 'working', agent: 'codex', title: sharedTitle }
      ]
    }
    const projCycle1 = projectLiveMissions([workingB], [wtB], now, undefined, {
      allBotListsHealthy: true,
      freshBotNames: new Set(['alpha']),
      worktreeListComplete: true
    })
    assert.ok((projCycle1.matchedAgentOwners?.length ?? 0) > 0)
    const provenance = new Map<
      string,
      NonNullable<typeof projCycle1.matchedAgentOwners>[number]['owner']
    >()
    for (const rec of projCycle1.matchedAgentOwners ?? []) {
      for (const k of rec.keys) provenance.set(k, rec.owner)
    }

    const activeATier0: LiveBotItem = {
      number: 10,
      uid: 'uid10',
      title: 'Task A',
      status: 'in_progress',
      owner: { name: 'alpha' },
      links: [
        { kind: 'dispatch', ref: 'ctx_10', state: 'working', agent: 'codex', title: sharedTitle }
      ]
    }
    const projCycle2Lingering = projectLiveMissions([activeATier0], [wtB], now + 1000, undefined, {
      allBotListsHealthy: true,
      freshBotNames: new Set(['alpha']),
      worktreeListComplete: true,
      agentProvenanceByKey: provenance
    })
    const sbALingering = projCycle2Lingering.sandboxes.find(
      (s) => s.liveMission?.itemNumber === 10
    )!
    assert.equal(
      count(sbALingering, bMarkers),
      0,
      'Provenance-owned session_B MUST be rejected for A'
    )

    // 3. Positive control: brand-new session for A (same title, no exact key) matches A cleanly (0/5 B, 5/5 A)
    const projCycle2NewA = projectLiveMissions(
      [activeATier0],
      [wtANewTier0],
      now + 2000,
      undefined,
      {
        allBotListsHealthy: true,
        freshBotNames: new Set(['alpha']),
        worktreeListComplete: true,
        agentProvenanceByKey: provenance
      }
    )
    const sbANew = projCycle2NewA.sandboxes.find((s) => s.liveMission?.itemNumber === 10)!
    assert.equal(count(sbANew, bMarkers), 0)
    assert.equal(count(sbANew, aMarkers), 5, 'Brand-new session A MUST match A cleanly via Tier-0')
    for (const rec of projCycle2NewA.matchedAgentOwners ?? []) {
      for (const k of rec.keys) provenance.set(k, rec.owner)
    }

    // 4. Positive control: steady-state A across Cycle 3 keeps matching cleanly (5/5 A)
    const projCycle3Steady = projectLiveMissions(
      [activeATier0],
      [wtANewTier0],
      now + 3000,
      undefined,
      {
        allBotListsHealthy: true,
        freshBotNames: new Set(['alpha']),
        worktreeListComplete: true,
        agentProvenanceByKey: provenance
      }
    )
    const sbASteady = projCycle3Steady.sandboxes.find((s) => s.liveMission?.itemNumber === 10)!
    assert.equal(count(sbASteady, aMarkers), 5, 'Steady-state A MUST continue matching (5/5)')
  })

  test('Round-12 Conditional P1: reused pane with new loftSessionId matches solo A cleanly AND retains ambiguity against 3rd candidate C (warm & cold start)', () => {
    const now = 1_776_770_000_000
    const sharedTitle = 'Review repository build and release status'
    const bMarkers = ['PROMPT_20', 'ANSWER_20', 'TOOL_20', 'INPUT_20', 'branch-20']
    const aMarkers = ['PROMPT_10', 'ANSWER_10', 'TOOL_10', 'INPUT_10', 'branch-10']
    const cMarkers = ['PROMPT_30', 'ANSWER_30', 'TOOL_30', 'INPUT_30', 'branch-30']
    const count = (sb: unknown, markers: string[]) => {
      const text = JSON.stringify(sb)
      return markers.filter((m) => text.includes(m)).length
    }

    const wt20OldB: LiveWorktreeInfo = {
      worktreeId: 'wt20',
      hostId: 'local',
      bot: 'alpha',
      branch: 'branch-20',
      linkedItems: [],
      agents: [
        {
          agentType: 'codex',
          state: 'working',
          loftSessionId: 'session_B',
          paneKey: 'P',
          taskTitle: sharedTitle,
          prompt: 'PROMPT_20',
          lastAssistantMessage: 'ANSWER_20',
          toolName: 'TOOL_20',
          toolInput: 'INPUT_20',
          updatedAt: now
        }
      ]
    }
    const wt20ReusedA: LiveWorktreeInfo = {
      worktreeId: 'wt20',
      hostId: 'local',
      bot: 'alpha',
      branch: 'branch-10',
      linkedItems: [],
      agents: [
        {
          agentType: 'codex',
          state: 'working',
          loftSessionId: 'session_A',
          paneKey: 'P',
          taskTitle: sharedTitle,
          prompt: 'PROMPT_10',
          lastAssistantMessage: 'ANSWER_10',
          toolName: 'TOOL_10',
          toolInput: 'INPUT_10',
          updatedAt: now + 5000
        }
      ]
    }
    const wt30CandidateC: LiveWorktreeInfo = {
      worktreeId: 'wt30',
      hostId: 'local',
      bot: 'alpha',
      branch: 'branch-30',
      linkedItems: [],
      agents: [
        {
          agentType: 'codex',
          state: 'working',
          loftSessionId: 'session_C',
          paneKey: 'Q',
          taskTitle: sharedTitle,
          prompt: 'PROMPT_30',
          lastAssistantMessage: 'ANSWER_30',
          toolName: 'TOOL_30',
          toolInput: 'INPUT_30',
          updatedAt: now + 6000
        }
      ]
    }
    const activeA: LiveBotItem = {
      number: 10,
      uid: 'uid10',
      title: 'Task A',
      status: 'in_progress',
      owner: { name: 'alpha' },
      links: [
        {
          kind: 'dispatch',
          ref: 'ctx_10',
          state: 'working',
          agent: 'codex',
          title: sharedTitle
        }
      ]
    }

    for (const keyMode of ['ref-is-pane', 'latest-is-pane'] as const) {
      const linkB =
        keyMode === 'ref-is-pane'
          ? { kind: 'dispatch', ref: 'P', state: 'working', agent: 'codex', title: sharedTitle }
          : {
              kind: 'dispatch',
              ref: 'ctx_20',
              latest: 'P',
              state: 'working',
              agent: 'codex',
              title: sharedTitle
            }

      // Cycle 1: B owns wt20/P running session_B
      const openB: LiveBotItem = {
        number: 20,
        uid: 'uid20',
        title: 'Task B',
        status: 'in_progress',
        owner: { name: 'alpha' },
        links: [linkB]
      }
      const proj1 = projectLiveMissions([openB], [wt20OldB], now, undefined, {
        allBotListsHealthy: true,
        freshBotNames: new Set(['alpha']),
        worktreeListComplete: true
      })
      const provenance = new Map<
        string,
        NonNullable<typeof proj1.matchedAgentOwners>[number]['owner']
      >()
      for (const rec of proj1.matchedAgentOwners ?? []) {
        for (const k of rec.keys) provenance.set(k, rec.owner)
      }
      const completedOwners = new Map([
        [
          'P',
          {
            itemKey: '20:uid20',
            dispatchRef: linkB.ref,
            dispatchLatest: linkB.latest ?? ''
          }
        ]
      ])

      // 1a. Warm pane reuse (solo A): wt20/P switched session_B -> session_A -> 0/5 B, 5/5 A!
      const projSoloA = projectLiveMissions([activeA], [wt20ReusedA], now + 5000, undefined, {
        allBotListsHealthy: true,
        freshBotNames: new Set(['alpha']),
        worktreeListComplete: true,
        agentProvenanceByKey: provenance,
        completedDispatchOwnersByToken: completedOwners
      })
      const sbSoloA = projSoloA.sandboxes.find((s) => s.liveMission?.itemNumber === 10)!
      assert.equal(count(sbSoloA, bMarkers), 0, `${keyMode} solo A: 0/5 B`)
      assert.equal(count(sbSoloA, aMarkers), 5, `${keyMode} solo A: 5/5 A`)

      // 1b. Subsequent forced refresh (Cycle 3) after provenance updated to A -> STILL 0/5 B, 5/5 A!
      const provenanceAfterA = new Map(provenance)
      for (const rec of projSoloA.matchedAgentOwners ?? []) {
        for (const k of rec.keys) provenanceAfterA.set(k, rec.owner)
      }
      const projSteadyA = projectLiveMissions([activeA], [wt20ReusedA], now + 8000, undefined, {
        allBotListsHealthy: true,
        freshBotNames: new Set(['alpha']),
        worktreeListComplete: true,
        agentProvenanceByKey: provenanceAfterA,
        completedDispatchOwnersByToken: completedOwners
      })
      const sbSteadyA = projSteadyA.sandboxes.find((s) => s.liveMission?.itemNumber === 10)!
      assert.equal(count(sbSteadyA, bMarkers), 0, `${keyMode} Cycle 3 steady A: 0/5 B`)
      assert.equal(count(sbSteadyA, aMarkers), 5, `${keyMode} Cycle 3 steady A: 5/5 A`)

      // 1c. Warm pane reuse with 3rd same-title candidate C -> tie -> 0/5 C, NEVER writes C to A!
      const projWarmTie = projectLiveMissions(
        [activeA],
        [wt20ReusedA, wt30CandidateC],
        now + 6000,
        undefined,
        {
          allBotListsHealthy: true,
          freshBotNames: new Set(['alpha']),
          worktreeListComplete: true,
          agentProvenanceByKey: provenance,
          completedDispatchOwnersByToken: completedOwners
        }
      )
      const sbWarmTie = projWarmTie.sandboxes.find((s) => s.liveMission?.itemNumber === 10)!
      assert.equal(count(sbWarmTie, cMarkers), 0, `${keyMode} warm tie: 0/5 C`)
      assert.equal(count(sbWarmTie, aMarkers), 0, `${keyMode} warm tie: ambiguous -> 0/5 A`)

      // 1d. Cold-start closed-pane exclusion (no prior provenance for session_B) with 3rd same-title C:
      // closed-pane candidate MUST stay in ambiguity count -> 0/5 C (NEVER turns tie into false winner C)!
      const projColdTie = projectLiveMissions(
        [activeA],
        [wt20ReusedA, wt30CandidateC],
        now + 6000,
        undefined,
        {
          allBotListsHealthy: true,
          freshBotNames: new Set(['alpha']),
          worktreeListComplete: true,
          completedDispatchOwnersByToken: completedOwners
        }
      )
      const sbColdTie = projColdTie.sandboxes.find((s) => s.liveMission?.itemNumber === 10)!
      assert.equal(count(sbColdTie, cMarkers), 0, `${keyMode} cold tie: 0/5 C`)
      assert.equal(count(sbColdTie, aMarkers), 0, `${keyMode} cold tie: 0/5 A`)

      // 1e. Cold-start solo closed-pane candidate is STILL rejected (0/5 B)
      const projColdSolo = projectLiveMissions([activeA], [wt20OldB], now + 6000, undefined, {
        allBotListsHealthy: true,
        freshBotNames: new Set(['alpha']),
        worktreeListComplete: true,
        completedDispatchOwnersByToken: completedOwners
      })
      const sbColdSolo = projColdSolo.sandboxes.find((s) => s.liveMission?.itemNumber === 10)!
      assert.equal(count(sbColdSolo, bMarkers), 0, `${keyMode} cold solo B: 0/5 B`)
    }
  })
})

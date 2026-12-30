import {
  assert,
  mockHost,
  mountWorker,
  test,
  type MockHostOptions,
  type TestWorker
} from 'agent-loft/testing'
import type { JsonValue, LoftWorkerApi } from 'agent-loft/worker'
// @ts-expect-error Node built-in in tests
import { execFileSync } from 'node:child_process'
// @ts-expect-error Node built-in in tests
import { chmodSync, existsSync, mkdirSync, mkdtempSync, statSync, symlinkSync } from 'node:fs'
// @ts-expect-error Node built-in in tests
import { readdirSync, readFileSync, renameSync, rmdirSync, rmSync, utimesSync } from 'node:fs'
// @ts-expect-error Node built-in in tests
import { writeFileSync } from 'node:fs'
// @ts-expect-error Node built-in in tests
import { tmpdir } from 'node:os'
// @ts-expect-error Node built-in in tests
import { dirname, join, resolve } from 'node:path'
// @ts-expect-error Node built-in in tests
import { fileURLToPath } from 'node:url'
import activate, {
  GATE_META_KEY,
  MAX_RECEIPT_ID_BYTES,
  parseReviewerVerdict,
  registerWorker,
  STORE_KEY,
  writeSnapshot,
  type GateRunner
} from './main'
import { createBotBridge, type BotBridge, type Mail } from './bot-bridge'
import {
  applyGateToStrikeState,
  assertNotSelfApproval,
  assertRepairAllowed,
  assertSafeArg,
  assertSafePathInput,
  assertSafeRef,
  AUDIT_BRIEF_MAX_BYTES,
  buildToolEnv,
  compileAuditBrief,
  discoverGit,
  discoverTool,
  execSafe,
  parseOxlintJson,
  parseUnifiedDiff,
  runGate,
  scanAntiGaming,
  scanArchBoundaries,
  scanCommentNoise,
  scanPathHygiene,
  syntheticAddedFile
} from './gate/index.mjs'
import {
  addNode,
  archiveSandbox,
  createSandbox,
  forkFromArchive,
  lockBranch,
  mergeBranch,
  migrateLegacyStarterSandbox,
  syncDocument,
  validateStore,
  welcome
} from './graph'
import { COGNIVEIN_ERROR_CODES } from './protocol'
import type {
  BotChatSummary,
  CogniVeinSandbox,
  CogniVeinStoreState,
  GateReport,
  LiveBotItem,
  LiveBotItemLink,
  LiveWorktreeInfo
} from './types'

const commands = [
  'cognivein.openCanvas',
  'cognivein.newSandbox',
  'cognivein.archiveActive',
  'cognivein.runGate',
  'cognivein.generateAuditBrief'
]
const REPO_ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..')
const events = ['agent.status.changed', 'workspace.changed']
const capabilities = [
  'storage:own',
  'settings:own',
  'workspace:read',
  'workspace:write',
  'agent:read',
  'notifications:show'
]
const bot = { name: 'Helium', purpose: '界面', agent: 'codex', chatsCount: 1, paused: false }
const context = {
  workspaceId: 'workspace-1',
  displayName: '智脉测试',
  branch: 'test',
  terminals: []
}
const sampleChat = {
  chatId: 'c1',
  title: '设计',
  activeAgo: '刚刚',
  lastReply: '不用回传的原始回复'
}
const lock = { conclusion: '分步上线', constraints: ['保留旧版'], rejectedOptions: ['全量替换'] }

function hostFor(options: MockHostOptions = {}) {
  return mockHost({
    capabilities,
    settings: {
      autoWriteArchiveFile: false,
      defaultMainBot: 'neon4',
      defaultDispatchMode: 'question'
    },
    ...options,
    results: {
      'workspace.readContext': context,
      'workspace.list': {
        workspaces: [
          {
            id: context.workspaceId,
            name: context.displayName,
            path: '/work',
            kind: 'worktree',
            hostId: 'local',
            branch: 'test'
          }
        ],
        truncated: false
      },
      'editor.open': { opened: true },
      'statusBar.update': { ok: true },
      'notifications.show': { delivered: true },
      ...options.results
    }
  })
}

const verifierBot = {
  name: 'Sol6.2',
  purpose: '审计',
  agent: 'claude',
  chatsCount: 2,
  paused: false
}
const thirdVerifierBot = {
  name: 'Carbon',
  purpose: '盲审',
  agent: 'claude',
  chatsCount: 1,
  paused: false
}
const verifierPassChat = {
  chatId: 'c1',
  title: '盲审',
  activeAgo: '刚刚',
  lastReply: 'VERDICT: PASSED\n独立盲审通过，确认无回归。'
}

async function fixture(options: MockHostOptions = {}, customGateRunner?: GateRunner) {
  const host = hostFor(options)
  const sent: Mail[] = []
  const files = new Map<string, string>()
  const bridge: BotBridge = {
    list: async () => [bot, verifierBot],
    chats: async (botName) =>
      botName === verifierBot.name || botName === thirdVerifierBot.name
        ? [verifierPassChat]
        : [sampleChat],
    send: async (mail) => {
      sent.push(mail)
      return { messageId: `message-${sent.length}`, chatId: sampleChat.chatId }
    }
  }
  const io = { fail: false }
  const worker = await mountWorker(
    {
      default: (loft) =>
        registerWorker(
          loft,
          bridge,
          async (dir, stem, ext, render) => {
            if (io.fail) throw new Error('磁盘只读')
            const path = `${dir}/${stem}${ext}`
            files.set(path, render(path))
            return path
          },
          customGateRunner
        )
    },
    { host, commands, events }
  )
  const stored = () => host.data().storage[STORE_KEY] as CogniVeinStoreState
  return { worker, host, stored, bridge, sent, files, io }
}

async function started(w: TestWorker) {
  const { sandbox } = await w.request('cognivein.sandbox.create', {
    title: '产品',
    goal: '上线',
    tags: ['计划']
  })
  const sandboxId = sandbox.id
  const input = {
    sandboxId,
    parentMainNodeId: sandbox.mainNodes[0].id,
    title: '灰度',
    question: '如何切换？',
    assigneeBot: bot.name
  }
  return { sandbox, sandboxId, input }
}

async function draft(w: TestWorker) {
  const { input, sandboxId } = await started(w)
  const { branch } = await w.request('cognivein.branch.fork', input)
  return { sandboxId, branchId: branch.id }
}

test('default entry registers configured commands, seeds storage once, and activates the capsule', async () => {
  const host = hostFor()
  const w = await mountWorker({ default: activate }, { host, commands, events })
  const state = host.data().storage[STORE_KEY] as CogniVeinStoreState
  assert.equal(state.sandboxes.length, 1)
  assert.equal(state.activeSandboxId, state.sandboxes[0].id)
  assert.equal(host.callsOf('storage.set').length, 1)
  assert(host.callsOf('statusBar.update').length > 0)
  await w.deactivate()
  const again = await mountWorker({ default: activate }, { host, commands, events })
  assert.deepEqual(host.data().storage[STORE_KEY], state)
  assert.equal(host.callsOf('storage.set').length, 1)
  assert.deepEqual(again.refusals, [])
  await again.deactivate()
})

test('live CLI wire shapes map to the frozen protocol and stdin keeps arbitrary Markdown intact', async () => {
  const calls: { args: string[]; stdin?: string }[] = []
  const bridge = createBotBridge(async (args, stdin) => {
    calls.push({ args, stdin })
    const result =
      args[1] === 'list'
        ? {
            bots: [
              {
                name: bot.name,
                agent: 'codex',
                specialty: '界面',
                paused: false,
                chats: { count: 1, home: true }
              },
              { name: 'remote', server: { on: 'external' } }
            ]
          }
        : args[1] === 'chats'
          ? {
              chats: [
                {
                  id: 'c1',
                  title: '设计',
                  lastActivityAt: Date.now(),
                  lastAsked: '提问',
                  lastSaid: '回复',
                  home: true
                },
                { id: 'closed', closed: true }
              ]
            }
          : { message: { id: 'received', to_handle: 'agent_loft_session_id:c1' } }
    return JSON.stringify({ ok: true, result })
  })
  assert.deepEqual(await bridge.list(), [bot])
  assert.deepEqual(await bridge.chats(bot.name), [
    {
      chatId: 'c1',
      title: '设计',
      activeAgo: '刚刚',
      lastAsk: '提问',
      lastReply: '回复',
      isHome: true
    }
  ])
  const body = '--flag\n中文 $HOME $(echo x) `` & | ; < > " \' % \\\n# 多行'
  const subject = '智脉 $(echo abc) ; --chat 被保护'
  const mail = { botName: bot.name, chatId: 'new', mode: 'question' as const, subject, body }
  assert.deepEqual(await bridge.send(mail), { messageId: 'received', chatId: 'c1' })
  assert.deepEqual(calls[0].args, ['bot', 'list', '--environment', 'local', '--json'])
  assert.deepEqual(calls[1].args, ['bot', 'chats', '--bot', bot.name, '--json'])
  assert.deepEqual(calls[2], {
    args: [
      'orchestration',
      'send',
      '--to',
      'bot:Helium',
      '--chat',
      'new',
      '--type',
      'question',
      '--subject',
      subject,
      '--body-file',
      '-',
      '--full',
      '--json'
    ],
    stdin: body
  })
  await bridge.send({ ...mail, mode: 'handoff', chatId: undefined })
  assert(!calls[3].args.includes('--chat'))
  await assert.rejects(bridge.send({ ...mail, chatId: '--on' }))
  await assert.rejects(bridge.chats('--all'))
  assert.equal(calls.length, 4)
})

test('bridge rejects CLI refusal, malformed JSON, and a send without a receipt', async () => {
  await assert.rejects(
    createBotBridge(async () => '{"ok":false,"error":{"code":"denied","message":"拒绝"}}').list(),
    /denied/
  )
  await assert.rejects(createBotBridge(async () => 'not JSON').chats(bot.name), /JSON/)
  await assert.rejects(
    createBotBridge(async () => '{"ok":true,"result":{}}').send({
      botName: bot.name,
      mode: 'handoff',
      body: '测试',
      subject: '标题'
    }),
    /回执/
  )
})

test('19-RPC lifecycle uses the isolated chat, locks, delivers only the digest, archives, exports and derives', async () => {
  const { worker: w, sent, files, stored, host } = await fixture()
  const initial = await w.request('cognivein.state.get', {})
  assert.equal(initial.workspace?.workspaceId, context.workspaceId)
  assert.deepEqual(initial.bots, [bot, verifierBot])
  assert.equal((await w.request('cognivein.bots.list', { refresh: true })).source, 'live-cli')
  assert.deepEqual((await w.request('cognivein.bots.chats', { botName: bot.name })).chats, [
    sampleChat
  ])
  const { input, sandboxId, sandbox } = await started(w)
  assert.equal(sandbox.mainTarget?.botName, 'neon4')
  await w.request('cognivein.sandbox.syncDoc', { sandbox })
  const { node } = await w.request('cognivein.main.addNode', {
    sandboxId,
    kind: 'note',
    title: '准备',
    summary: '验收'
  })
  input.parentMainNodeId = node.id
  const { brief } = await w.request('cognivein.branch.previewBrief', input)
  const fork = await w.request('cognivein.branch.fork', { ...input, dispatchNow: true })
  const ids = { sandboxId, branchId: fork.branch.id }
  assert.equal(fork.dispatched, true)
  assert.equal(fork.branch.status, 'discussing')
  assert.equal(fork.branch.dispatch?.messageId, 'message-1')
  assert.equal(sent[0].chatId, 'new')
  assert.equal(sent[0].body, brief)
  assert.equal(sent[0].mode, 'question')
  await w.request('cognivein.branch.dispatch', ids)
  assert.equal(sent.length, 1)
  const synced = await w.request('cognivein.branch.syncReply', ids)
  assert.equal(synced.newReplyAdded, true)
  assert.equal(synced.branch.replies[0].content, sampleChat.lastReply)
  await w.request('cognivein.branch.addManualReply', {
    ...ids,
    author: '负责人',
    content: '人工噪声'
  })
  assert.equal((await w.request('cognivein.branch.syncReply', ids)).newReplyAdded, false)
  await w.request('cognivein.branch.lock', { ...ids, ...lock })
  await w.request('cognivein.branch.reopen', ids)
  const locked = await w.request('cognivein.branch.lock', { ...ids, ...lock, lockedBy: '负责人' })
  assert.equal((w.posts.at(-1)!.payload as { lockedPendingMerge: number }).lockedPendingMerge, 1)
  const result = await w.request('cognivein.branch.merge', {
    ...ids,
    deliverToMain: true,
    mainChatId: 'main-chat'
  })
  assert.equal(result.delivered, true)
  assert.equal(sent[1].body, result.digest)
  assert.equal(sent[1].botName, 'neon4')
  assert.equal(sent[1].chatId, 'main-chat')
  assert(!/人工噪声|原始回复|前情提要/.test(sent[1].body))
  assert(sent[1].body.includes(locked.branch.decision!.sealHash))
  const opened = await w.request('cognivein.sandbox.openInEditor', { sandboxId })
  assert.equal(opened.opened, true, opened.error)
  assert.deepEqual(host.callsOf('editor.open'), [
    { workspaceId: context.workspaceId, path: `cognivein-${sandboxId}.cognivein.json` }
  ])
  assert.equal(JSON.parse(files.get(opened.filePath!)!).id, sandboxId)
  const archived = await w.request('cognivein.sandbox.archive', {
    sandboxId,
    writeFile: true,
    archiveSummary: '已完成'
  })
  assert.equal(archived.sandbox.archive?.stats.distilledRepliesCount, 2)
  assert.equal(files.get(archived.filePath!), archived.markdown)
  const exported = await w.request('cognivein.sandbox.exportMarkdown', { sandboxId })
  assert.equal(exported.markdown, archived.markdown)
  assert.match(exported.filename, /\.md$/)
  const copy = await w.request('cognivein.sandbox.forkFromArchive', {
    archiveSandboxId: sandboxId,
    newTitle: '下一版'
  })
  assert.equal(copy.state.activeSandboxId, copy.sandbox.id)
  assert.notEqual(copy.sandbox.id, sandboxId)
  const back = await w.request('cognivein.sandbox.select', { sandboxId })
  assert.equal(back.state.activeSandboxId, sandboxId)
  assert.deepEqual(back.state, stored())
  assert.deepEqual(
    back.state.sandboxes.find((s) => s.id === sandboxId),
    archived.sandbox
  )
  assert(w.posts.every((p) => p.event === 'cognivein.updated'))
  assert.equal((w.posts.at(-1)!.payload as { archivedCount: number }).archivedCount, 1)
  assert.equal(host.callsOf('editor.open').length, 1)
  assert.deepEqual(w.refusals, [])
})

test('failed dispatch saves the custom brief, concurrent retry sends once and failed sync leaves it intact', async () => {
  const { worker: w, bridge, sent, stored } = await fixture()
  const { input, sandboxId } = await started(w)
  const send = bridge.send
  bridge.send = async () => {
    throw new Error('CLI 不在线')
  }
  const customBrief = '自定义任务\n$HOME & ; |'
  const failed = await w.request('cognivein.branch.fork', {
    ...input,
    dispatchNow: true,
    customBrief
  })
  assert.equal(failed.dispatched, false)
  assert.match(failed.dispatchError!, /不在线/)
  assert.equal(failed.branch.status, 'draft')
  assert.equal(failed.branch.dispatch, undefined)
  assert.deepEqual(stored().sandboxes.at(-1), failed.sandbox)
  bridge.send = send
  const ids = { sandboxId, branchId: failed.branch.id }
  const [first, second] = await Promise.all(
    [0, 1].map(() => w.request('cognivein.branch.dispatch', { ...ids, mode: 'handoff' }))
  )
  assert.equal(first.dispatched, true)
  assert.deepEqual(second.branch.dispatch, first.branch.dispatch)
  assert.equal(sent.length, 1)
  assert.equal(sent[0].body, customBrief)
  assert.equal(sent[0].mode, 'handoff')
  const before = stored()
  bridge.chats = async () => {
    throw new Error('连接失败')
  }
  const reply = await w.request('cognivein.branch.syncReply', ids)
  assert.equal(reply.newReplyAdded, false)
  assert.match(reply.error!, /连接失败/)
  assert.deepEqual(stored(), before)
  assert.deepEqual((await w.request('cognivein.bots.chats', { botName: bot.name })).chats, [])
})

test('missing chat ID requires a unique exact title, then a pinned chat ID even if the title changes', async () => {
  const { worker: w, bridge } = await fixture()
  const ids = await draft(w)
  bridge.send = async () => ({ messageId: 'short' })
  const { branch } = await w.request('cognivein.branch.dispatch', ids)
  const title = branch.dispatch!.chatTitle!
  const other = { ...sampleChat, chatId: 'other', lastReply: '其他聊天' }
  const chats: BotChatSummary[] = [other, { ...sampleChat, title }, { ...other, title }]
  bridge.chats = async () => chats
  const ambiguous = await w.request('cognivein.branch.syncReply', ids)
  assert.match(ambiguous.error!, /唯一/)
  assert.equal(ambiguous.branch.replies.length, 0)
  chats.pop()
  const synced = await w.request('cognivein.branch.syncReply', ids)
  assert.equal(synced.branch.dispatch?.chatId, sampleChat.chatId)
  assert.equal(synced.branch.replies[0].content, sampleChat.lastReply)
  chats[0].title = title
  chats[1].title = '改名'
  chats[1].lastReply = '最新'
  const again = await w.request('cognivein.branch.syncReply', ids)
  assert.equal(again.branch.replies[1].content, '最新')
})

test('serialized edits retain every node and reply, with only one accepted merge and delivery', async () => {
  const { worker: w, sent, stored } = await fixture()
  const ids = await draft(w)
  await Promise.all(
    Array.from({ length: 12 }, (_, i) =>
      i % 2
        ? w.request('cognivein.main.addNode', {
            sandboxId: ids.sandboxId,
            title: `阶段${i}`,
            kind: 'milestone',
            summary: ''
          })
        : w.request('cognivein.branch.addManualReply', {
            ...ids,
            author: '人',
            content: `第${i}轮`
          })
    )
  )
  const { sandbox, branch } = await w.request('cognivein.branch.lock', { ...ids, ...lock })
  assert.equal(sandbox.mainNodes.length, 7)
  assert.equal(branch.replies.length, 6)
  assert.equal(new Set(branch.replies.map((r) => r.id)).size, 6)
  assert.equal(new Set(branch.replies.map((r) => r.capturedAt)).size, 6)
  const merged = await Promise.allSettled(
    [1, 2].map(() =>
      w.request('cognivein.branch.merge', {
        ...ids,
        deliverToMain: true
      })
    )
  )
  assert.deepEqual(
    merged.map((r) => r.status),
    ['fulfilled', 'rejected']
  )
  assert.equal(sent.length, 1)
  assert.equal(
    stored()
      .sandboxes.at(-1)!
      .mainNodes.filter((n) => n.kind === 'merge').length,
    1
  )
  await assert.rejects(w.request('cognivein.branch.reopen', ids))
  await assert.rejects(
    w.request('cognivein.branch.addManualReply', { ...ids, author: 'x', content: 'x' })
  )
})

test('failed main delivery keeps a single durable merge and never falls back to another chat', async () => {
  const { worker: w, bridge, stored } = await fixture()
  const ids = await draft(w)
  await w.request('cognivein.branch.lock', { ...ids, ...lock })
  let attempts = 0
  bridge.send = async () => {
    attempts++
    assert.equal(stored().sandboxes.at(-1)!.branches[0].status, 'merged')
    throw new Error('收件方不可用')
  }
  const input = { ...ids, deliverToMain: true, mainBot: '主线', mainChatId: 'closed' }
  const result = await w.request('cognivein.branch.merge', input)
  assert.equal(result.delivered, false)
  assert.match(result.deliveryError!, /不可用/)
  assert.equal(result.branch.status, 'merged')
  assert.equal(result.sandbox.mainNodes.at(-1)!.summary, lock.conclusion)
  await assert.rejects(w.request('cognivein.branch.merge', input))
  assert.equal(attempts, 1)
})

test('file upsert merges independent changes with the last common editor snapshot, without feedback loops', async () => {
  const { worker: w, stored, host } = await fixture()
  const file = createSandbox({ title: '外部文件', goal: '导入' })
  const imported = await w.request('cognivein.sandbox.syncDoc', { sandbox: file })
  assert.equal(imported.state.activeSandboxId, file.id)
  const writes = host.callsOf('storage.set').length
  await w.request('cognivein.sandbox.syncDoc', { sandbox: file })
  assert.equal(host.callsOf('storage.set').length, writes)
  const mine = structuredClone(file)
  mine.title = '文件新标题'
  addNode(mine, { kind: 'note', title: '文件节点', summary: '' })
  await w.request('cognivein.main.addNode', {
    sandboxId: file.id,
    kind: 'note',
    title: '侧栏节点',
    summary: ''
  })
  const sync = await w.request('cognivein.sandbox.syncDoc', { sandbox: mine })
  assert.equal(sync.sandbox.title, mine.title)
  assert.deepEqual(
    sync.sandbox.mainNodes.map((n) => n.title),
    ['外部文件', '侧栏节点', '文件节点']
  )
  assert.deepEqual(stored().sandboxes.at(-1), sync.sandbox)
  const invalid = { ...mine, mainNodes: [] }
  await assert.rejects(w.request('cognivein.sandbox.syncDoc', { sandbox: invalid }))
  assert.deepEqual(stored().sandboxes.at(-1), sync.sandbox)
})

test('sync cannot rewrite a locked decision, merged main node or archived data even with newer timestamps', async () => {
  const { worker: w, stored, sent } = await fixture()
  const ids = await draft(w)
  const { sandbox } = await w.request('cognivein.branch.lock', { ...ids, ...lock })
  const before = stored()
  sandbox.updatedAt += 2000
  sandbox.branches[0].updatedAt = sandbox.updatedAt
  sandbox.branches[0].decision!.conclusion = '篡改'
  await assert.rejects(w.request('cognivein.sandbox.syncDoc', { sandbox }), /锁定/)
  await assert.rejects(w.request('cognivein.branch.dispatch', ids))
  await assert.rejects(w.request('cognivein.branch.syncReply', ids))
  assert.deepEqual(stored(), before)
  const merged = await w.request('cognivein.branch.merge', ids)
  assert.equal(merged.delivered, false)
  assert.equal(sent.length, 0)
  merged.sandbox.mainNodes.at(-1)!.summary = '篡改'
  merged.sandbox.mainNodes.at(-1)!.updatedAt += 10
  await assert.rejects(
    w.request('cognivein.sandbox.syncDoc', { sandbox: merged.sandbox }),
    /合回节点/
  )
  const archived = await w.request('cognivein.sandbox.archive', { sandboxId: ids.sandboxId })
  assert.equal(archived.filePath, undefined)
  const frozen = stored()
  archived.sandbox.title = '覆盖'
  archived.sandbox.updatedAt += 1000
  await assert.rejects(
    w.request('cognivein.sandbox.syncDoc', { sandbox: archived.sandbox }),
    /只读/
  )
  await assert.rejects(w.request('cognivein.sandbox.archive', { sandboxId: ids.sandboxId }))
  assert.deepEqual(stored(), frozen)
})

test('an empty store is seeded, malformed or unknown persisted data is never overwritten', async () => {
  const empty = { activeSandboxId: null, sandboxes: [], updatedAt: 0 }
  const { stored } = await fixture({ storage: { [STORE_KEY]: empty } })
  assert.equal(stored().sandboxes.length, 1)
  for (const previous of [
    'bad JSON',
    { ...empty, sandboxes: [{ schemaVersion: 2 }] },
    { unrelated: 'data' }
  ]) {
    const { worker: w, host } = await fixture({ storage: { [STORE_KEY]: previous as JsonValue } })
    await assert.rejects(w.request('cognivein.state.get', {}))
    await assert.rejects(w.request('cognivein.sandbox.create', { title: '新', goal: '目标' }))
    assert.deepEqual(host.data().storage[STORE_KEY], previous)
    assert.equal(host.callsOf('storage.set').length, 0)
  }
})

test('a concurrent external store edit conflicts instead of losing data and subsequent requests recover', async () => {
  const { worker: w, host, stored } = await fixture()
  const snapshot = stored()
  const other = { ...snapshot, updatedAt: snapshot.updatedAt + 1000 }
  let reads = 0
  host.respond('storage.get', () => ({ value: ++reads === 1 ? snapshot : other }))
  const before = host.callsOf('storage.set').length
  await assert.rejects(
    w.request('cognivein.sandbox.create', { title: 'A', goal: 'B' }),
    /存储已被修改/
  )
  assert.equal(host.callsOf('storage.set').length, before)
  assert.deepEqual((await w.request('cognivein.state.get', {})).state, other)
})

test('commands, workspace and agent events update the capsule and invalidate the roster cache', async () => {
  const { worker: w, stored, files, host, bridge } = await fixture()
  await w.command(commands[1], { title: '命令创建', goal: '交付' })
  assert.equal(stored().sandboxes.at(-1)!.title, '命令创建')
  await w.command(commands[0])
  assert.equal(files.size, 1)
  await w.command(commands[2])
  assert.equal(stored().sandboxes.at(-1)!.status, 'archived')
  assert.equal(files.size, 2)
  const calls = host.callsOf('statusBar.update').length
  await w.emit('workspace.changed', { context })
  assert(host.callsOf('statusBar.update').length > calls)
  await w.request('cognivein.bots.list', {})
  bridge.list = async () => {
    throw new Error('离线')
  }
  assert.equal((await w.request('cognivein.bots.list', {})).source, 'live-cli')
  await w.emit('agent.status.changed', {
    workspaceId: null,
    paneKey: 'p',
    state: 'done',
    receivedAt: Date.now()
  })
  const fallback = await w.request('cognivein.bots.list', {})
  assert.equal(fallback.source, 'fallback')
  assert.match(fallback.error!, /离线/)
  assert.deepEqual(fallback.bots, [bot, verifierBot])
  assert.deepEqual(w.refusals, [])
})

test('missing local workspace saves a safe copy, failed disk write still freezes and returns a report', async () => {
  const {
    worker: w,
    io,
    host,
    stored
  } = await fixture({
    settings: { archiveDir: '/archive', autoWriteArchiveFile: true },
    results: { 'workspace.readContext': null }
  })
  const sandbox = createSandbox({ title: '../../danger', goal: 'g' })
  sandbox.filePath = '/untrusted/path'
  await w.request('cognivein.sandbox.syncDoc', { sandbox })
  const opened = await w.request('cognivein.sandbox.openInEditor', { sandboxId: sandbox.id })
  assert.equal(opened.opened, false)
  assert.equal(opened.filePath, `/archive/cognivein-${sandbox.id}.cognivein.json`)
  assert.equal(host.callsOf('editor.open').length, 0)
  io.fail = true
  const result = await w.request('cognivein.sandbox.archive', { sandboxId: sandbox.id })
  assert.equal(result.filePath, undefined)
  assert(result.markdown.includes(sandbox.goal))
  assert.equal(host.callsOf('notifications.show').length, 1)
  assert.equal(stored().sandboxes.at(-1)!.status, 'archived')
})

test('repeated stale editor snapshots cannot roll back a newer title or main node', async () => {
  const { worker: w } = await fixture()
  const { sandbox } = await started(w)
  await w.request('cognivein.sandbox.syncDoc', { sandbox })
  const newer = structuredClone(sandbox)
  newer.updatedAt += 100
  newer.title = '最新沙盘'
  newer.mainNodes[0].title = '最新主线'
  newer.mainNodes[0].updatedAt = newer.updatedAt
  const latest = await w.request('cognivein.sandbox.syncDoc', { sandbox: newer })
  for (let i = 0; i < 2; i++) {
    const stale = await w.request('cognivein.sandbox.syncDoc', { sandbox })
    assert.deepEqual(stale.sandbox, latest.sandbox)
  }
})

test('a successful send is reused if the host failed to persist its receipt on the first attempt', async () => {
  const { worker: w, host, sent, stored } = await fixture()
  const ids = await draft(w)
  let data = stored()
  let metaData: unknown = null
  let fail = true
  host.respond('storage.get', ({ key }: { key: string }) => ({
    value: key === GATE_META_KEY ? metaData : data
  }))
  host.respond('storage.set', ({ key, value }: { key: string; value: unknown }) => {
    if (fail) throw new Error('写入中断')
    if (key === GATE_META_KEY) metaData = value
    else data = value as CogniVeinStoreState
    return { ok: true }
  })
  await assert.rejects(w.request('cognivein.branch.dispatch', ids), /写入中断/)
  fail = false
  const result = await w.request('cognivein.branch.dispatch', ids)
  assert.equal(sent.length, 1)
  assert.equal(result.branch.dispatch?.messageId, 'message-1')
  assert.deepEqual(data.sandboxes.at(-1), result.sandbox)
})

test('oversized updates reject before overwriting the existing single-key store', async () => {
  const { worker: w, stored } = await fixture()
  const ids = await draft(w)
  const prior = stored()
  await assert.rejects(
    w.request('cognivein.branch.addManualReply', {
      ...ids,
      author: '人',
      content: '脉'.repeat(90_000)
    }),
    /256 KiB/
  )
  assert.deepEqual(stored(), prior)
})

test('local snapshots use exclusive creation, reuse identical content, and preserve external edits and symlinks', async () => {
  const files = new Map<string, string>()
  const links = new Set<string>()
  const disk: NonNullable<Parameters<typeof writeSnapshot>[4]> = {
    async mkdir(_, options) {
      assert.equal(options.mode, 0o700)
    },
    async writeFile(path, content, options) {
      assert.deepEqual(options, { flag: 'wx', mode: 0o600 })
      if (files.has(path)) throw Object.assign(new Error('文件已存在'), { code: 'EEXIST' })
      files.set(path, content)
    },
    async lstat(path) {
      return { size: files.get(path)!.length, isFile: () => !links.has(path) }
    },
    async readFile(path) {
      assert(!links.has(path))
      return files.get(path)!
    }
  }
  const write = () =>
    writeSnapshot(
      '/data',
      'cognivein-sb_1',
      '.cognivein.json',
      (path) => JSON.stringify({ path }),
      disk
    )
  const original = await write()
  assert.equal(original, await write())
  assert.equal(files.size, 1)
  files.set(original, '外部编辑')
  const copy = await write()
  assert.notEqual(copy, original)
  assert.match(copy, /\.cognivein\.json$/)
  assert.equal(JSON.parse(files.get(copy)!).path, copy)
  links.add(original)
  const other = await write()
  assert.notEqual(other, original)
  assert.equal(files.get(original), '外部编辑')
  await assert.rejects(
    writeSnapshot('../relative', 'x', '.md', () => 'x', disk),
    /绝对路径/
  )
})

test('v0.2 branch detail RPCs: addWorkItem, toggleWorkItem, addArtifact, sendFollowup & enhanced syncReply', async () => {
  const { worker: w, bridge, sent } = await fixture()
  const ids = await draft(w)

  // Add and toggle concrete work items + attach artifact
  const addedWork = await w.request('cognivein.branch.addWorkItem', {
    ...ids,
    kind: 'code',
    status: 'in_progress',
    title: '实现并发合并算法',
    detail: '按实体 ID 合并',
    evidence: 'editor/sync.ts',
    actor: 'Sol6.2'
  })
  assert.equal(addedWork.workItem.status, 'in_progress')
  assert.equal(addedWork.branch.workLog?.length, 1)

  const toggled = await w.request('cognivein.branch.toggleWorkItem', {
    ...ids,
    workItemId: addedWork.workItem.id,
    status: 'done'
  })
  assert.equal(toggled.workItem.status, 'done')

  const addedArt = await w.request('cognivein.branch.addArtifact', {
    ...ids,
    label: '单测套件',
    kind: 'test',
    ref: 'editor/sync.test.ts',
    note: '全部通过'
  })
  assert.equal(addedArt.branch.artifacts?.length, 1)
  assert.equal(addedArt.artifact.ref, 'editor/sync.test.ts')

  // Local followup before dispatch appends owner turn without calling bridge.send
  const localFollow = await w.request('cognivein.branch.sendFollowup', {
    ...ids,
    content: '请先补充边界用例清单',
    sendToBot: true
  })
  assert.equal(localFollow.sent, false)
  assert.equal(localFollow.reply.role, 'owner')
  assert.equal(sent.length, 0)

  // Dispatch records milestone, then sendFollowup delivers to Bot chat
  const dispatched = await w.request('cognivein.branch.dispatch', ids)
  assert.equal(dispatched.dispatched, true)
  assert.ok(dispatched.branch.workLog?.some((item) => item.title.includes('派发独立会话给')))

  const liveFollow = await w.request('cognivein.branch.sendFollowup', {
    ...ids,
    content: '顺便评估暗黑模式对比度',
    sendToBot: true
  })
  assert.equal(liveFollow.sent, true)
  assert.equal(sent.length, 2)
  assert.equal(sent[1].chatId, sampleChat.chatId)
  assert.equal(sent[1].body, '顺便评估暗黑模式对比度')

  // Enhanced syncReply captures both new lastAsk & lastReply and linked Bot items
  bridge.chats = async () => [
    {
      chatId: sampleChat.chatId,
      title: '灰度讨论',
      activeAgo: '刚刚',
      lastAsk: '能否附带回滚耗时基准？',
      lastReply: '回滚耗时实测 < 120ms，已完成全链路校验。'
    }
  ]
  bridge.items = async () => [
    {
      id: 'item_99',
      title: '灰度发布压测核查',
      status: 'Done',
      summary: '压测 1000 QPS 零错误',
      chatId: sampleChat.chatId
    }
  ]
  const synced = await w.request('cognivein.branch.syncReply', ids)
  assert.equal(synced.newReplyAdded, true)
  assert.ok(
    synced.branch.replies.some((r) => r.role === 'owner' && r.content.includes('回滚耗时基准'))
  )
  assert.ok(synced.branch.replies.some((r) => r.role === 'bot' && r.content.includes('< 120ms')))
  assert.ok(
    synced.branch.workLog?.some(
      (item) => item.evidence === 'item:item_99' && item.status === 'done'
    )
  )

  // Re-syncing identical chat state never duplicates replies
  const replyCountBefore = synced.branch.replies.length
  const resynced = await w.request('cognivein.branch.syncReply', ids)
  assert.equal(resynced.newReplyAdded, false)
  assert.equal(resynced.branch.replies.length, replyCountBefore)
})

test('v0.2.1 auto-migrates stale 0.1.0 sb_cognivein_starter_01 in storage and reuses deterministic openInEditor path', async () => {
  const legacySandbox = structuredClone(welcome('neon4').sandboxes[0])
  legacySandbox.id = 'sb_cognivein_starter_01'
  legacySandbox.filePath =
    '/work/cognivein-sb_cognivein_starter_01-11111111-2222-3333-4444-555555555555.cognivein.json'
  for (const b of legacySandbox.branches) {
    b.workLog = []
    b.artifacts = []
    b.replies = [b.replies[0]]
  }
  const legacyStore: CogniVeinStoreState = {
    activeSandboxId: legacySandbox.id,
    sandboxes: [legacySandbox],
    updatedAt: legacySandbox.updatedAt
  }

  // Real writeSnapshot semantics backed by an in-memory disk with a stale 0.1.0 file already on disk
  const diskFiles = new Map<string, string>()
  const staleDiskPath = '/work/cognivein-sb_cognivein_starter_01.cognivein.json'
  diskFiles.set(staleDiskPath, JSON.stringify(legacySandbox, null, 2) + '\n')
  const disk: NonNullable<Parameters<typeof writeSnapshot>[4]> = {
    async mkdir() {},
    async writeFile(path, content, options) {
      if (options.flag === 'wx' && diskFiles.has(path)) {
        throw Object.assign(new Error('文件已存在'), { code: 'EEXIST' })
      }
      diskFiles.set(path, content)
    },
    async lstat(path) {
      return { size: diskFiles.get(path)!.length, isFile: () => true }
    },
    async readFile(path) {
      return diskFiles.get(path)!
    }
  }

  const host = hostFor({ storage: { [STORE_KEY]: legacyStore as unknown as JsonValue } })
  const bridge: BotBridge = {
    list: async () => [bot],
    chats: async () => [sampleChat],
    send: async () => ({ messageId: 'm1', chatId: sampleChat.chatId })
  }
  const w = await mountWorker(
    {
      default: (loft) =>
        registerWorker(loft, bridge, (dir, stem, ext, render) =>
          writeSnapshot(dir, stem, ext, render, disk)
        )
    },
    { host, commands, events }
  )

  // 1. Storage auto-migrated on load and persisted back to storage:own
  const { state } = await w.request('cognivein.state.get', {})
  const migrated = state.sandboxes.find((s) => s.id === 'sb_cognivein_starter_01')!
  assert.ok((migrated.branches[0].workLog?.length ?? 0) >= 4)
  assert.ok((migrated.branches[0].artifacts?.length ?? 0) >= 3)
  assert.ok(migrated.branches[0].replies.length >= 4)
  assert.equal(host.callsOf('storage.set').length, 1)

  // 2. First openInEditor normalizes away stale UUID filePath, upgrades stale 0.1.0 disk file in place
  const open1 = await w.request('cognivein.sandbox.openInEditor', { sandboxId: migrated.id })
  assert.equal(open1.opened, true)
  assert.equal(open1.filePath, staleDiskPath)
  assert.equal(diskFiles.size, 1)
  const onDisk1 = JSON.parse(diskFiles.get(staleDiskPath)!) as typeof migrated
  assert.ok((onDisk1.branches[0].workLog?.length ?? 0) >= 4)

  // 3. Mutate sandbox and call openInEditor a SECOND time -> reuses EXACT same deterministic path, zero UUID spam!
  await w.request('cognivein.main.addNode', {
    sandboxId: migrated.id,
    kind: 'note',
    title: '二次打开测试节点',
    summary: '验证不产生重复 UUID 文件'
  })
  const open2 = await w.request('cognivein.sandbox.openInEditor', { sandboxId: migrated.id })
  assert.equal(open2.opened, true)
  assert.equal(open2.filePath, open1.filePath)
  assert.equal(diskFiles.size, 1)
  const onDisk2 = JSON.parse(diskFiles.get(staleDiskPath)!) as typeof migrated
  assert.ok(onDisk2.mainNodes.some((n) => n.title === '二次打开测试节点'))

  await w.deactivate()
})

/* -------------------------------------------------------------------------- */
/*  v0.3.0 Adversarial Red-Team & 0-Token Gate Engine Suites (Sol6.2 #1-#11)  */
/* -------------------------------------------------------------------------- */

function makeSyntheticGateReport(overrides: Partial<GateReport> = {}): GateReport {
  return {
    version: '0.3',
    status: 'pass',
    oxlintStatus: 'pass',
    riskLevel: 'high',
    reviewTrack: 'cold_start_blind',
    riskReasons: ['Touches high-risk protocol'],
    targetPath: '/work',
    baseRef: 'main',
    commitSha: 'abc1234567890',
    changedFilesCount: 3,
    durationMs: 45,
    checkedAt: Date.now(),
    checks: [
      {
        id: 'oxlint',
        label: 'Oxlint',
        status: 'pass',
        durationMs: 18,
        summary: '0 error(s), 0 warning(s)',
        violationCount: 0
      },
      {
        id: 'typecheck',
        label: 'TypeScript',
        status: 'pass',
        durationMs: 20,
        summary: 'tsc --noEmit passed (0 errors)',
        violationCount: 0
      },
      {
        id: 'anti_gaming',
        label: 'Anti-Gaming',
        status: 'pass',
        durationMs: 2,
        summary: 'clean',
        violationCount: 0
      },
      {
        id: 'comment_noise',
        label: 'Comment Noise',
        status: 'pass',
        durationMs: 2,
        summary: 'clean',
        violationCount: 0
      },
      {
        id: 'path_hygiene',
        label: 'Path Hygiene',
        status: 'pass',
        durationMs: 1,
        summary: 'clean',
        violationCount: 0
      },
      {
        id: 'arch_boundaries',
        label: 'Arch Boundaries',
        status: 'pass',
        durationMs: 2,
        summary: 'clean',
        violationCount: 0
      },
      {
        id: 'oxfmt',
        label: 'Oxfmt',
        status: 'skip',
        durationMs: 0,
        summary: 'optional',
        violationCount: 0,
        skippedReason: 'optional'
      }
    ],
    violations: [],
    totalViolations: 0,
    ...overrides
  }
}

test('Sol6.2 #1-#4 anti_gaming: catches real skip/only, early return before assert, deleted/relaxed assert, added suppressions only', () => {
  // (a) Real test.skip/it.only/xit/xdescribe flagged, string literals NOT flagged
  const fileA = 'src/sample.test.ts'
  const contentA = [
    'import { assert, test } from "agent-loft/testing"',
    'test("mentions skip safely in string", () => {',
    '  const doc = "never write test.skip( or it.only( or xit( or xdescribe("',
    '  assert.equal(doc.includes("skip"), true)',
    '})',
    'test.skip("actually skipped", () => { assert.equal(1, 1) })',
    'it.only("actually focused", () => { assert.equal(1, 1) })',
    'xit("xit call", () => { assert.equal(1, 1) })',
    'xdescribe("xdesc call", () => {})'
  ].join('\n')
  const diffA = [
    `diff --git a/${fileA} b/${fileA}`,
    'new file mode 100644',
    `+++ b/${fileA}`,
    '@@ -0,0 +1,9 @@',
    ...contentA.split('\n').map((l) => `+${l}`)
  ].join('\n')
  const vA = scanAntiGaming({
    parsedDiff: parseUnifiedDiff(diffA),
    fileContents: new Map([[fileA, contentA]])
  })
  const skipHits = vA.filter((v) => v.rule === 'anti-gaming/test-skip-or-only')
  assert.deepEqual(
    skipHits.map((v) => v.line),
    [6, 7, 8, 9]
  )

  // (b) Conditional early return before first assertion inside test body (single-line and multi-line), NOT after assert
  const fileB = 'src/early.test.ts'
  const contentB = [
    'test("early return single", () => {',
    '  if (!process.env.RUN) return',
    '  assert.equal(1, 1)',
    '})',
    'test("early return multiline", () => {',
    '  if (!ready) {',
    '    return',
    '  }',
    '  assert.equal(2, 2)',
    '})',
    'test("return after assertion is fine", () => {',
    '  assert.equal(3, 3)',
    '  if (done) return',
    '})'
  ].join('\n')
  const diffB = [
    `diff --git a/${fileB} b/${fileB}`,
    'new file mode 100644',
    `+++ b/${fileB}`,
    '@@ -0,0 +1,14 @@',
    ...contentB.split('\n').map((l) => `+${l}`)
  ].join('\n')
  const vB = scanAntiGaming({
    parsedDiff: parseUnifiedDiff(diffB),
    fileContents: new Map([[fileB, contentB]])
  })
  const earlyHits = vB.filter((v) => v.rule === 'anti-gaming/early-return-before-assert')
  assert.deepEqual(
    earlyHits.map((v) => v.line),
    [2, 7]
  )

  // (c) Deleted sole assertion + relaxed exact assertion -> weak assertion + vacuous assert.ok(true)
  const fileC = 'src/weak.test.ts'
  const contentC = [
    'test("sole deleted", () => {',
    '  const x = compute()',
    '})',
    'test("relaxed", () => {',
    '  expect(result).toBeTruthy()',
    '  assert.ok(true)',
    '})'
  ].join('\n')
  const diffC = [
    `diff --git a/${fileC} b/${fileC}`,
    `--- a/${fileC}`,
    `+++ b/${fileC}`,
    '@@ -1,7 +1,7 @@',
    ' test("sole deleted", () => {',
    '   const x = compute()',
    '-  assert.strictEqual(x, 42)',
    ' })',
    ' test("relaxed", () => {',
    '-  expect(result).toEqual({ ok: true })',
    '+  expect(result).toBeTruthy()',
    '+  assert.ok(true)',
    ' })'
  ].join('\n')
  const vC = scanAntiGaming({
    parsedDiff: parseUnifiedDiff(diffC),
    fileContents: new Map([[fileC, contentC]])
  })
  assert.ok(vC.some((v) => v.rule === 'anti-gaming/deleted-sole-assertion'))
  assert.ok(vC.some((v) => v.rule === 'anti-gaming/relaxed-assertion'))
  assert.ok(vC.some((v) => v.rule === 'anti-gaming/vacuous-assertion'))

  // (d) Suppression comments flagged ONLY on + added lines, NOT on pre-existing baseline lines
  const fileD = 'src/suppress.ts'
  const contentD = [
    '// eslint-disable-next-line no-console',
    'const baseline = 1',
    '// oxlint-disable-next-line',
    '// @ts-ignore',
    '// @ts-nocheck',
    'const msg = "eslint-disable in string is harmless"',
    'export { baseline, msg }'
  ].join('\n')
  const diffD = [
    `diff --git a/${fileD} b/${fileD}`,
    `--- a/${fileD}`,
    `+++ b/${fileD}`,
    '@@ -1,3 +1,7 @@',
    ' // eslint-disable-next-line no-console',
    ' const baseline = 1',
    '+// oxlint-disable-next-line',
    '+// @ts-ignore',
    '+// @ts-nocheck',
    '+const msg = "eslint-disable in string is harmless"',
    ' export { baseline, msg }'
  ].join('\n')
  const vD = scanAntiGaming({
    parsedDiff: parseUnifiedDiff(diffD),
    fileContents: new Map([[fileD, contentD]])
  })
  const supHits = vD.filter((v) => v.rule === 'anti-gaming/lint-or-ts-suppression')
  assert.deepEqual(
    supHits.map((v) => v.line),
    [3, 4, 5]
  )
})

test('Sol6.2 #5 comment_noise: flags AI narration, commented-out dead code, debugger/debug logs without false positives', () => {
  const file = 'src/noise.ts'
  const cleanUrl = ['https', '://example.com/FIXED:path'].join('')
  const content = [
    '/** FIXED: JSDoc explanation must never false-positive */',
    '// WHY: keep deterministic ordering even after CHANGED: events',
    `const url = "${cleanUrl}"`,
    'const tpl = `UPDATED: ${url} debugger;`',
    '// FIXED: updated the parser logic',
    '// CHANGED: refactored loop',
    '// UPDATED: cleaned return type',
    '// const oldA = 1;',
    '// const oldB = 2;',
    '// function deadFn() {',
    '//   return oldA + oldB;',
    '// }',
    'debugger;',
    'console.log("DEBUG value", url)'
  ].join('\n')
  const diff = [
    `diff --git a/${file} b/${file}`,
    'new file mode 100644',
    `+++ b/${file}`,
    '@@ -0,0 +1,14 @@',
    ...content.split('\n').map((l) => `+${l}`)
  ].join('\n')
  const v = scanCommentNoise({
    parsedDiff: parseUnifiedDiff(diff),
    fileContents: new Map([[file, content]])
  })
  assert.deepEqual(
    v.filter((x) => x.rule === 'comment-noise/ai-narration').map((x) => x.line),
    [5, 6, 7]
  )
  assert.deepEqual(
    v.filter((x) => x.rule === 'comment-noise/commented-out-code').map((x) => x.line),
    [8]
  )
  assert.deepEqual(
    v.filter((x) => x.rule === 'comment-noise/debugger-statement').map((x) => x.line),
    [13]
  )
  assert.deepEqual(
    v.filter((x) => x.rule === 'comment-noise/debug-console-log').map((x) => x.line),
    [14]
  )
  // Lines 1-4 (JSDoc, // WHY:, string URL, template literal) have ZERO hits
  assert.ok(v.every((x) => x.line >= 5))
})

test('Sol6.2 #6 arch_boundaries: static rules + pinned-base anti-tamper & fail-closed on invalid base JSON', async () => {
  // Static check: isolated frame importing src/ and node:fs + unsafe sink
  const unsafeAssign = `el.${'inner' + 'HTML'} = "<img src=x>"`
  const staticViolations = await scanArchBoundaries({
    targetPath: '/work',
    isGitRepo: false,
    filesToCheck: ['editor/bad.ts'],
    fileContents: new Map([
      [
        'editor/bad.ts',
        `import { x } from '../src/graph'\nimport fs from 'node:fs'\n${unsafeAssign}\n`
      ]
    ])
  })
  assert.ok(staticViolations.some((v) => v.rule === 'arch-boundaries/frame-src-import'))
  assert.ok(staticViolations.some((v) => v.rule === 'arch-boundaries/frame-node-import'))
  assert.ok(staticViolations.some((v) => v.rule === 'arch-boundaries/unsafe-dom-sink'))

  // Real temp git repo: working-tree tamper of .cognivein/gate.json CANNOT relax pinned-base rule!
  const repo = mkdtempSync(join(tmpdir(), 'cognivein-arch-'))
  try {
    const git = (args: string[]) => execFileSync('git', args, { cwd: repo, encoding: 'utf8' })
    git(['init', '-b', 'main'])
    git(['config', 'user.email', 'test@example.com'])
    git(['config', 'user.name', 'Test'])
    mkdirSync(join(repo, '.cognivein'), { recursive: true })
    mkdirSync(join(repo, 'src', 'feature'), { recursive: true })
    mkdirSync(join(repo, 'src', 'secret'), { recursive: true })
    writeFileSync(
      join(repo, '.cognivein', 'gate.json'),
      JSON.stringify({
        boundaries: [
          {
            from: 'src/feature/**',
            disallowImports: ['src/secret/**'],
            message: 'Feature cannot import secret'
          }
        ]
      })
    )
    writeFileSync(join(repo, 'src', 'secret', 'key.ts'), 'export const k = 1\n')
    writeFileSync(join(repo, 'src', 'feature', 'app.ts'), 'export const ok = 1\n')
    git(['add', '.'])
    git(['commit', '-m', 'base rules'])

    // Working tree tries to tamper with .cognivein/gate.json by emptying boundaries AND adds forbidden import
    writeFileSync(join(repo, '.cognivein', 'gate.json'), JSON.stringify({ boundaries: [] }))
    writeFileSync(
      join(repo, 'src', 'feature', 'app.ts'),
      "import { k } from '../secret/key'\nexport const ok = k\n"
    )

    const tamperedReport = await runGate({ targetPath: repo, baseRef: 'main' })
    const archCheck = tamperedReport.checks.find((c) => c.id === 'arch_boundaries')!
    assert.equal(
      archCheck.status,
      'fail',
      'working tree relaxation must NOT bypass pinned-base rule'
    )
    assert.ok(tamperedReport.violations.some((v) => v.rule === 'arch-boundaries/pinned-base-rule'))

    // Now commit invalid JSON in base -> must FAIL CLOSED
    writeFileSync(join(repo, '.cognivein', 'gate.json'), '{ invalid json !!!')
    writeFileSync(join(repo, 'src', 'feature', 'app.ts'), 'export const ok = 2\n')
    git(['add', '.'])
    git(['commit', '-m', 'corrupt base rules'])
    const failClosedReport = await runGate({ targetPath: repo, baseRef: 'HEAD' })
    assert.equal(failClosedReport.checks.find((c) => c.id === 'arch_boundaries')!.status, 'fail')
    assert.ok(
      failClosedReport.violations.some((v) => v.rule === 'arch-boundaries/invalid-base-rules')
    )
  } finally {
    rmSync(repo, { recursive: true, force: true })
  }
})

test('Sol6.2 #11 path_hygiene + argument injection defense + oxlint/oxfmt parsers + tool discovery', async () => {
  // Dynamically construct synthetic home path so source/test never embeds a literal macOS home prefix
  const syntheticMacHome = ['', 'Users', 'alice', 'projects', 'app.ts'].join('/')
  const syntheticLinuxHome = ['', 'home', 'bob', 'workspace'].join('/')
  const file = 'src/config.ts'
  const diff = [
    `diff --git a/${file} b/${file}`,
    'new file mode 100644',
    `+++ b/${file}`,
    '@@ -0,0 +1,4 @@',
    '+const clean = "ok"',
    `+const badMac = "${syntheticMacHome}"`,
    `+const badLinux = "${syntheticLinuxHome}"`,
    '+export { clean, badMac, badLinux }'
  ].join('\n')
  const hygiene = scanPathHygiene({
    parsedDiff: parseUnifiedDiff(diff),
    changedFiles: [file, '.agent-loft/types/index.d.ts']
  })
  const macHit = hygiene.find(
    (v) => v.file === file && v.line === 2 && v.rule === 'path-hygiene/hardcoded-home-path'
  )
  const linuxHit = hygiene.find(
    (v) => v.file === file && v.line === 3 && v.rule === 'path-hygiene/hardcoded-home-path'
  )
  const artifactHit = hygiene.find((v) => v.rule === 'path-hygiene/forbidden-artifact')
  assert.ok(macHit, 'must catch macOS home path with exact file and line')
  assert.ok(linuxHit, 'must catch Linux home path with exact file and line')
  assert.ok(artifactHit, 'must catch committed .agent-loft/ artifact')

  // Argument injection rejection
  assert.throws(() => assertSafeRef('--upload-pack=evil'))
  assert.throws(() => assertSafeRef('main\n--all'))
  assert.throws(() => assertSafeArg('-rf'))
  assert.throws(() => assertSafePathInput('bad\0path'))

  // Oxlint JSON parser parses diagnostics even on exitCode !== 0
  const oxlintJson = JSON.stringify({
    diagnostics: [
      {
        message: 'Unexpected var',
        code: 'eslint(no-var)',
        severity: 'error',
        help: 'Use let or const instead',
        filename: 'src/foo.ts',
        labels: [{ span: { line: 12, column: 5 } }]
      }
    ],
    start_time: 0.012
  })
  const parsed = parseOxlintJson(oxlintJson, '/repo')!
  assert.equal(parsed.length, 1)
  assert.deepEqual(parsed[0], {
    checkId: 'oxlint',
    severity: 'error',
    file: 'src/foo.ts',
    line: 12,
    column: 5,
    rule: 'eslint(no-var)',
    message: 'Unexpected var',
    fixHint: 'Use let or const instead'
  })

  // buildToolEnv prepends process.execPath dir to PATH
  const env = buildToolEnv({ PATH: '/usr/bin' })
  const execPath = (globalThis as unknown as { process: { execPath: string } }).process.execPath
  assert.ok(env.PATH!.startsWith(dirname(execPath)))

  // discoverTool respects explicit override & repo node_modules/.bin
  const fakeRoot = mkdtempSync(join(tmpdir(), 'cognivein-tool-'))
  try {
    const binDir = join(fakeRoot, 'node_modules', '.bin')
    mkdirSync(binDir, { recursive: true })
    const localOxlint = join(binDir, 'oxlint')
    writeFileSync(localOxlint, '#!/bin/sh\necho "Version: 1.0.0"\n')
    chmodSync(localOxlint, 0o755)
    assert.equal(
      discoverTool('oxlint', { targetPath: fakeRoot, env: { PATH: '' }, home: fakeRoot }).path,
      localOxlint
    )
    assert.equal(
      discoverTool('oxlint', { explicitPath: localOxlint, env: { PATH: '' }, home: fakeRoot })
        .source,
      'explicit'
    )

    // 0 JS/TS files -> optional oxlint explicitly skips WITHOUT invoking oxlint binary
    const nonJsRepo = join(fakeRoot, 'docs-only')
    mkdirSync(nonJsRepo, { recursive: true })
    writeFileSync(join(nonJsRepo, 'README.md'), '# hello\n')
    let oxlintInvoked = false
    const noJsReport = await runGate({
      targetPath: nonJsRepo,
      oxlintPath: localOxlint,
      exec: async (cmd, args) => {
        if (cmd === localOxlint && args.includes('--format')) oxlintInvoked = true
        return { exitCode: 1, stdout: '', stderr: '', durationMs: 1 }
      }
    })
    assert.equal(oxlintInvoked, false, 'must NOT invoke oxlint when 0 JS/TS files exist')
    assert.equal(noJsReport.checks.find((c) => c.id === 'oxlint')!.status, 'skip')

    // oxfmt read-only --check: exit 2 => fail; never bare oxfmt; never combine --check and --list-different
    const fakeOxfmt = join(binDir, 'oxfmt')
    writeFileSync(fakeOxfmt, '#!/bin/sh\necho "Version: 0.82.0"\n')
    chmodSync(fakeOxfmt, 0o755)
    const jsRepo = join(fakeRoot, 'js-repo')
    mkdirSync(jsRepo, { recursive: true })
    writeFileSync(join(jsRepo, 'a.ts'), 'export const a = 1\n')
    const seenOxfmtArgs: string[][] = []
    const oxfmtExit2 = await runGate({
      targetPath: jsRepo,
      requireTools: ['oxfmt'],
      oxlintPath: localOxlint,
      oxfmtPath: fakeOxfmt,
      exec: async (cmd, args) => {
        if (cmd === fakeOxfmt && !args.includes('--version')) {
          seenOxfmtArgs.push(args)
          return { exitCode: 2, stdout: '', stderr: 'no matching files', durationMs: 1 }
        }
        if (cmd === localOxlint && args.includes('--format')) {
          return {
            exitCode: 0,
            stdout: '{"diagnostics":[],"number_of_files":1}',
            stderr: '',
            durationMs: 1
          }
        }
        return { exitCode: 1, stdout: '', stderr: '', durationMs: 1 }
      }
    })
    assert.ok(seenOxfmtArgs[0].includes('--check'), 'must use read-only --check')
    assert.ok(
      !seenOxfmtArgs[0].includes('--list-different'),
      'must never combine --check and --list-different'
    )
    assert.equal(oxfmtExit2.checks.find((c) => c.id === 'oxfmt')!.status, 'fail')
  } finally {
    rmSync(fakeRoot, { recursive: true, force: true })
  }
})

test('Sol6.2 #7, #8, #9: 3-Strike idempotency & halt, anti-self-approval, canary zero-leakage AUDIT_INDEX, and all 6 v0.3.0 RPCs + 2 commands', async () => {
  // Unit-level idempotency check with identical receiptId and identical fingerprint
  const failReport1 = makeSyntheticGateReport({
    status: 'fail',
    oxlintStatus: 'fail',
    commitSha: 'sha_1111',
    checks: [
      {
        id: 'oxlint',
        label: 'Oxlint',
        status: 'fail',
        durationMs: 10,
        summary: '1 error',
        violationCount: 1
      }
    ],
    violations: [
      {
        checkId: 'oxlint',
        severity: 'error',
        file: 'src/a.ts',
        line: 5,
        rule: 'no-var',
        message: 'no var',
        fixHint: 'use const'
      }
    ],
    totalViolations: 1
  })
  const s1 = applyGateToStrikeState(undefined, failReport1, { receiptId: 'rcpt-1' })
  assert.equal(s1.strikeState.count, 1)
  assert.equal(s1.strikeState.phase, 'strike_1_repair')
  const s1Dup = applyGateToStrikeState(s1.strikeState, failReport1, { receiptId: 'rcpt-1' })
  assert.equal(
    s1Dup.strikeState.count,
    1,
    'duplicate receiptId must NOT double-increment strike count'
  )
  assert.equal(s1Dup.deduplicated, true)

  // Worker RPC lifecycle with injectable gateRunner backed by a real git repo
  const tmpGitRepo = mkdtempSync(join(tmpdir(), 'cognivein-v03-rpc-'))
  try {
    execFileSync('git', ['init', '-b', 'main'], { cwd: tmpGitRepo, stdio: 'pipe' })
    execFileSync('git', ['config', 'user.email', 'test@example.com'], {
      cwd: tmpGitRepo,
      stdio: 'pipe'
    })
    execFileSync('git', ['config', 'user.name', 'Test'], { cwd: tmpGitRepo, stdio: 'pipe' })
    mkdirSync(join(tmpGitRepo, 'src'), { recursive: true })
    writeFileSync(join(tmpGitRepo, 'src', 'a.ts'), 'export const a = 1;\n')
    execFileSync('git', ['add', '.'], { cwd: tmpGitRepo, stdio: 'pipe' })
    execFileSync('git', ['commit', '-m', 'init'], { cwd: tmpGitRepo, stdio: 'pipe' })
    const headSha = execFileSync('git', ['rev-parse', 'HEAD'], {
      cwd: tmpGitRepo,
      encoding: 'utf8'
    }).trim()

    let currentReport: GateReport = { ...failReport1, commitSha: headSha }
    const gateRunner: GateRunner = async () => ({
      report: { ...structuredClone(currentReport), targetPath: tmpGitRepo },
      changedFiles: ['src/a.ts', 'src/main.ts'],
      diffStat: ' src/a.ts | 4 ++--\n 1 file changed',
      repoRoot: tmpGitRepo,
      isGitRepo: true
    })
    const { worker: w, sent, stored } = await fixture({}, gateRunner)
    const ids = await draft(w)
    await w.request('cognivein.branch.dispatch', ids)
    await w.request('cognivein.branch.dispatch', ids)
    const sentBeforeGate = sent.length

    // Inject unique canary token into branch replies AND workLog before running gate / audit brief
    const CANARY = 'CANARY_SECRET_RETRY_TOKEN_9X7Z_NEVER_LEAK'
    await w.request('cognivein.branch.addManualReply', {
      ...ids,
      author: 'Helium',
      content: `Strike-1 internal retry chatter containing ${CANARY}`,
      role: 'bot'
    })
    await w.request('cognivein.branch.addWorkItem', {
      ...ids,
      kind: 'note',
      status: 'done',
      title: `Retry log ${CANARY}`,
      detail: CANARY,
      actor: 'Helium'
    })

    // Strike 1 via RPC
    const g1 = await w.request('cognivein.branch.runGate', { ...ids, targetPath: tmpGitRepo })
    assert.equal(g1.strikeState.count, 1)
    assert.equal(g1.strikeState.phase, 'strike_1_repair')
    // Re-submitting identical failure (same commitSha + violation fingerprint, no repair in between) is idempotent -> stays at Strike 1!
    const g1Dup = await w.request('cognivein.branch.runGate', { ...ids, targetPath: tmpGitRepo })
    assert.equal(
      g1Dup.strikeState.count,
      1,
      'same commitSha + violation fingerprint must stay Strike 1'
    )

    // Strike-1 repair dispatch sends compact prompt (zero raw logs)
    const rep1 = await w.request('cognivein.branch.dispatchRepair', {
      ...ids,
      mode: 'strike1_local'
    })
    assert.equal(rep1.dispatched, true)
    assert.equal(rep1.targetBot, 'Helium')
    assert.ok(rep1.compactPrompt.includes('src/a.ts:5'))
    assert.ok(!rep1.compactPrompt.includes(CANARY))

    // Strike 2 (new real commitSha -> increments to 2) + cold escalation via --chat new to distinct bot
    writeFileSync(join(tmpGitRepo, 'src', 'a.ts'), 'export const a = 2;\n')
    execFileSync('git', ['add', '.'], { cwd: tmpGitRepo, stdio: 'pipe' })
    execFileSync('git', ['commit', '-m', 'strike2'], { cwd: tmpGitRepo, stdio: 'pipe' })
    const headSha2 = execFileSync('git', ['rev-parse', 'HEAD'], {
      cwd: tmpGitRepo,
      encoding: 'utf8'
    }).trim()
    currentReport = { ...failReport1, commitSha: headSha2 }
    const g2 = await w.request('cognivein.branch.runGate', { ...ids, targetPath: tmpGitRepo })
    assert.equal(g2.strikeState.count, 2)
    assert.equal(g2.strikeState.phase, 'strike_2_escalate')
    const rep2 = await w.request('cognivein.branch.dispatchRepair', {
      ...ids,
      mode: 'strike2_cold_escalate'
    })
    assert.equal(rep2.dispatched, true)
    assert.equal(rep2.targetBot, 'Sol6.2', 'strike2_cold_escalate prefers distinct bot from roster')
    assert.equal(sent[sent.length - 1].chatId, 'new', 'strike2_cold_escalate MUST use --chat new')
    assert.ok(!sent[sent.length - 1].body.includes(CANARY))

    // Strike 3 (new real commitSha -> trips circuit breaker to strike_3_halted)
    writeFileSync(join(tmpGitRepo, 'src', 'a.ts'), 'export const a = 3;\n')
    execFileSync('git', ['add', '.'], { cwd: tmpGitRepo, stdio: 'pipe' })
    execFileSync('git', ['commit', '-m', 'strike3'], { cwd: tmpGitRepo, stdio: 'pipe' })
    const headSha3 = execFileSync('git', ['rev-parse', 'HEAD'], {
      cwd: tmpGitRepo,
      encoding: 'utf8'
    }).trim()
    currentReport = { ...failReport1, commitSha: headSha3 }
    const g3 = await w.request('cognivein.branch.runGate', { ...ids, targetPath: tmpGitRepo })
    assert.equal(g3.strikeState.count, 3)
    assert.equal(g3.strikeState.phase, 'strike_3_halted')
    assert.equal(g3.report.status, 'blocked')
    const sentBeforeHalt = sent.length
    const errCode = (e: unknown) => (e as { code?: string } | null)?.code
    const errMsg = (e: unknown) => (e as { message?: string } | null)?.message || ''
    await assert.rejects(
      w.request('cognivein.branch.dispatchRepair', { ...ids, mode: 'strike1_local' }),
      (e: unknown) => errCode(e) === 'STRIKE_3_HALTED' && /熔断|阻断/.test(errMsg(e))
    )
    assert.equal(sent.length, sentBeforeHalt, 'STRIKE_3_HALTED must NEVER call bridge.send')
    assert.throws(
      () => assertRepairAllowed(g3.strikeState),
      (e: unknown) => errCode(e) === 'STRIKE_3_HALTED'
    )

    // Reset strike restores ok while preserving history
    const resetRes = await w.request('cognivein.branch.resetStrike', {
      ...ids,
      reason: '人工排查修复完成'
    })
    assert.equal(resetRes.branch?.strikeState?.count, 0)
    assert.equal(resetRes.branch?.strikeState?.phase, 'ok')
    assert.equal(resetRes.branch?.strikeState?.haltedReason, undefined)
    assert.equal(resetRes.branch?.strikeState?.history.length, 3)

    // Gate pass after reset on real git HEAD
    currentReport = makeSyntheticGateReport({ status: 'pass', commitSha: headSha3 })
    const gPass = await w.request('cognivein.branch.runGate', { ...ids, targetPath: tmpGitRepo })
    assert.equal(gPass.report.status, 'pass')
    assert.equal(gPass.strikeState.phase, 'ok')

    // Sol6.2 #9: AUDIT_INDEX.md Canary Zero-Leakage & required sections & <= 12 KiB cap
    const briefRes = await w.request('cognivein.branch.generateAuditBrief', ids)
    const md = briefRes.auditBrief.briefMarkdown
    assert.ok(md.includes(headSha3), 'brief must include frozen commitSha')
    assert.ok(md.includes('main'), 'brief must include baseRef')
    assert.ok(md.includes('src/a.ts'), 'brief must include changed files')
    assert.ok(md.includes('| Check | Status |'), 'brief must include gate table')
    assert.ok(
      md.includes('node bin/cognivein-gate.mjs check'),
      'brief must include mandatory commands'
    )
    assert.ok(
      !md.includes(CANARY),
      'CANARY token from replies & Strike-1 logs MUST be 100% absent from briefMarkdown'
    )
    assert.ok(new TextEncoder().encode(md).length <= AUDIT_BRIEF_MAX_BYTES)

    // Also test 12 KiB hard cap when changedFiles is huge
    const hugeBrief = compileAuditBrief({
      title: 'Huge',
      authorBot: 'Helium',
      report: currentReport,
      changedFiles: Array.from(
        { length: 600 },
        (_, i) => `packages/module-${i}/src/long-file-name-${i}.ts`
      ),
      diffStat: 'x'.repeat(20_000)
    })
    assert.ok(new TextEncoder().encode(hugeBrief.briefMarkdown).length <= AUDIT_BRIEF_MAX_BYTES)

    // Sol6.2 #8: Anti-Self-Approval (SELF_APPROVAL_BLOCKED)
    for (const badVerifier of ['Helium', '  helium  ', 'HELIUM', '', '   ', '--evil']) {
      await assert.rejects(
        w.request('cognivein.branch.dispatchBlindVerify', { ...ids, verifierBot: badVerifier }),
        (e: unknown) => errCode(e) === 'SELF_APPROVAL_BLOCKED'
      )
      await assert.rejects(
        w.request('cognivein.branch.recordVerifyVerdict', {
          ...ids,
          verifierBot: badVerifier,
          verdict: 'passed',
          summary: 'self'
        }),
        (e: unknown) => errCode(e) === 'SELF_APPROVAL_BLOCKED'
      )
    }
    const authorDispatchId = briefRes.branch!.dispatch!.messageId!
    await assert.rejects(
      w.request('cognivein.branch.recordVerifyVerdict', {
        ...ids,
        verifierBot: 'Sol6.2',
        verdict: 'passed',
        summary: 'same dispatch',
        verifierDispatchId: authorDispatchId
      }),
      (e: unknown) => errCode(e) === 'SELF_APPROVAL_BLOCKED'
    )
    assert.throws(
      () => assertNotSelfApproval({ authorBot: '  ', verifierBot: 'Sol6.2' }),
      (e: unknown) => errCode(e) === 'SELF_APPROVAL_BLOCKED'
    )

    // Strike-2 rescuer Sol6.2 is excluded from serving as blind verifier on the same branch (SELF_APPROVAL_BLOCKED)
    await assert.rejects(
      w.request('cognivein.branch.dispatchBlindVerify', {
        ...ids,
        verifierBot: 'Sol6.2'
      }),
      (e: unknown) => errCode(e) === 'SELF_APPROVAL_BLOCKED'
    )

    // Distinct verifier Bot (Carbon, neither author nor Strike-2 rescuer) succeeds: sends ONLY briefMarkdown via --chat new
    const verifyRes = await w.request('cognivein.branch.dispatchBlindVerify', {
      ...ids,
      verifierBot: 'Carbon'
    })
    assert.equal(verifyRes.dispatched, true)
    assert.equal(verifyRes.auditBrief.verifierStatus, 'dispatched')
    assert.equal(verifyRes.auditBrief.verifierBot, 'Carbon')
    const verifyMail = sent[sent.length - 1]
    assert.equal(verifyMail.botName, 'Carbon')
    assert.equal(verifyMail.chatId, 'new')
    assert.equal(verifyMail.body, md)
    assert.ok(!verifyMail.body.includes(CANARY))
    assert.ok(sent.length > sentBeforeGate)

    // Record independent verdict using the host-recorded verifierDispatchId
    const verdictRes = await w.request('cognivein.branch.recordVerifyVerdict', {
      ...ids,
      verifierBot: 'Carbon',
      verdict: 'passed',
      summary: 'All checks verified independently',
      verifierDispatchId: verifyRes.auditBrief.verifierDispatchId
    })
    assert.equal(verdictRes.branch?.auditBrief?.verifierStatus, 'passed')
    assert.equal(
      verdictRes.branch?.auditBrief?.verifierDispatchId,
      verifyRes.auditBrief.verifierDispatchId
    )

    // v0.3.0 commands execute cleanly
    const cmdGate = await w.command('cognivein.runGate', ids)
    assert.match(String(cmdGate), /门禁完成/)
    const cmdBrief = await w.command('cognivein.generateAuditBrief', ids)
    assert.match(String(cmdBrief), /冷启动盲审简报/)

    // Missing targetPath & no local workspace -> GATE_TARGET_MISSING
    const { worker: wNoWs } = await fixture(
      { results: { 'workspace.readContext': null } },
      gateRunner
    )
    const noWsIds = await draft(wNoWs)
    await assert.rejects(
      wNoWs.request('cognivein.branch.runGate', noWsIds),
      (e: unknown) => errCode(e) === 'GATE_TARGET_MISSING'
    )

    assert.ok(stored().sandboxes.length >= 2)
  } finally {
    rmSync(tmpGitRepo, { recursive: true, force: true })
  }
})

test('standalone CLI bin/cognivein-gate.mjs runs check and brief with zero-dependency exit codes', async () => {
  const cliPath = join(REPO_ROOT, 'bin', 'cognivein-gate.mjs')
  const nodeBin = (globalThis as unknown as { process: { execPath: string } }).process.execPath
  const tmpOutDir = mkdtempSync(join(tmpdir(), 'cognivein-cli-'))
  try {
    const outFile = join(tmpOutDir, 'AUDIT_INDEX.md')
    const briefExec = await execSafe(nodeBin, [
      cliPath,
      'brief',
      '--repo',
      REPO_ROOT,
      '--title',
      'CLI Unit Test',
      '--author',
      'Sol6.2',
      '--out',
      outFile,
      '--json'
    ])
    assert.equal(briefExec.exitCode, 0, briefExec.stderr)
    const payload = JSON.parse(briefExec.stdout) as {
      ok: boolean
      report: GateReport
      auditBrief: { briefMarkdown: string }
      outPath: string
    }
    assert.equal(payload.ok, true)
    assert.equal(payload.report.version, '0.3')
    assert.ok(existsSync(outFile))
    assert.equal(readFileSync(outFile, 'utf8'), payload.auditBrief.briefMarkdown)

    // Invalid CLI flag exits with code 2
    const badExec = await execSafe(nodeBin, [cliPath, 'check', '--unknown-flag'])
    assert.equal(badExec.exitCode, 2)

    // Invalid --require-tool allowlist typo exits with code 2 (P2 #2)
    const typoToolExec = await execSafe(nodeBin, [
      cliPath,
      'check',
      '--repo',
      REPO_ROOT,
      '--require-tool',
      'oxlnt'
    ])
    assert.equal(typoToolExec.exitCode, 2)
    assert.equal(typoToolExec.stdout.trim(), '')
    assert.match(typoToolExec.stderr, /Unknown --require-tool/)
  } finally {
    rmSync(tmpOutDir, { recursive: true, force: true })
  }
})

test('Strike-1 P0/P1-#1: trusted system git discovery, NUL-delimited Unicode/space paths, and fail-closed on unreachable git or incomplete inputs', async () => {
  const cliPath = join(REPO_ROOT, 'bin', 'cognivein-gate.mjs')
  const proc = (
    globalThis as unknown as {
      process: { execPath: string; env: Record<string, string | undefined> }
    }
  ).process
  const nodeBin = proc.execPath
  const nodeDir = dirname(nodeBin)
  const isolatedNodeEnv = (extra: Record<string, string>): Record<string, string> => ({
    ...(proc.env.ELECTRON_RUN_AS_NODE
      ? { ELECTRON_RUN_AS_NODE: proc.env.ELECTRON_RUN_AS_NODE }
      : {}),
    ...extra
  })
  const tmpRepo = mkdtempSync(join(tmpdir(), 'cognivein-git-p0-'))
  try {
    execFileSync('git', ['init', '-b', 'main'], { cwd: tmpRepo, stdio: 'pipe' })
    execFileSync('git', ['config', 'user.email', 'test@example.com'], {
      cwd: tmpRepo,
      stdio: 'pipe'
    })
    execFileSync('git', ['config', 'user.name', 'Test'], { cwd: tmpRepo, stdio: 'pipe' })
    mkdirSync(join(tmpRepo, 'src'), { recursive: true })
    writeFileSync(join(tmpRepo, 'src', 'base.ts'), 'export const base = 1;\n')
    execFileSync('git', ['add', '.'], { cwd: tmpRepo, stdio: 'pipe' })
    execFileSync('git', ['commit', '-m', 'init'], { cwd: tmpRepo, stdio: 'pipe' })

    // Filename with spaces AND non-ASCII characters containing an unsafe eval call
    const unicodeFile = 'src/测试 file 名称.ts'
    const badEval = ['export const boom = (x: string) => ev', 'al(x);\n'].join('')
    writeFileSync(join(tmpRepo, unicodeFile), badEval)
    execFileSync('git', ['add', '.'], { cwd: tmpRepo, stdio: 'pipe' })
    execFileSync('git', ['commit', '-m', 'add unicode space file'], { cwd: tmpRepo, stdio: 'pipe' })

    // (a) Node-only PATH + explicit --base with git unreachable -> exits 2, stderr non-empty, stdout empty
    const missingGitCheck = await execSafe(
      nodeBin,
      [cliPath, 'check', '--repo', tmpRepo, '--base', 'HEAD~1', '--json'],
      {
        env: isolatedNodeEnv({ PATH: nodeDir, COGNIVEIN_GIT_PATH: join(tmpRepo, 'no-such-git') })
      }
    )
    assert.equal(missingGitCheck.exitCode, 2)
    assert.equal(missingGitCheck.stdout.trim(), '')
    assert.ok(missingGitCheck.stderr.trim().length > 0)

    const missingGitBrief = await execSafe(
      nodeBin,
      [cliPath, 'brief', '--repo', tmpRepo, '--base', 'HEAD~1', '--json'],
      {
        env: isolatedNodeEnv({ PATH: nodeDir, COGNIVEIN_GIT_PATH: join(tmpRepo, 'no-such-git') })
      }
    )
    assert.equal(missingGitBrief.exitCode, 2)
    assert.equal(missingGitBrief.stdout.trim(), '')
    assert.ok(missingGitBrief.stderr.trim().length > 0)

    // (b) Node-only PATH auto-discovers trusted system git and scans Unicode + space filenames cleanly
    const gitDiscovered = discoverGit({ env: { PATH: nodeDir } })
    assert.ok(gitDiscovered.path, 'discoverGit must locate trusted system git under Node-only PATH')

    const nodeOnlyCheck = await execSafe(
      nodeBin,
      [cliPath, 'check', '--repo', tmpRepo, '--base', 'HEAD~1', '--json'],
      {
        env: isolatedNodeEnv({ PATH: nodeDir })
      }
    )
    assert.equal(nodeOnlyCheck.exitCode, 1)
    const parsed = JSON.parse(nodeOnlyCheck.stdout) as GateReport
    assert.equal(parsed.status, 'fail')
    assert.ok(parsed.commitSha && parsed.commitSha.length >= 7)
    assert.equal(parsed.changedFilesCount, 1)
    assert.ok(
      parsed.violations.some(
        (v) => v.file === unicodeFile && v.rule === 'arch-boundaries/unsafe-eval-or-dom'
      ),
      'Must scan filenames containing spaces and non-ASCII characters accurately'
    )

    // (c) Incomplete input (git diff failure) blocks auto-pass
    const incompleteGitReport = await runGate({
      targetPath: tmpRepo,
      baseRef: 'HEAD~1',
      exec: async (_cmd, args) => {
        if (args.includes('--is-inside-work-tree'))
          return { exitCode: 0, stdout: 'true\n', stderr: '', durationMs: 1 }
        if (args.includes('rev-parse') && args.includes('HEAD'))
          return { exitCode: 0, stdout: 'aaaa1111\n', stderr: '', durationMs: 1 }
        if (args.includes('--verify'))
          return { exitCode: 0, stdout: 'bbbb2222\n', stderr: '', durationMs: 1 }
        if (args.includes('merge-base'))
          return { exitCode: 0, stdout: 'bbbb2222\n', stderr: '', durationMs: 1 }
        if (args.includes('diff'))
          return { exitCode: 128, stdout: '', stderr: 'fatal: corrupt object', durationMs: 1 }
        if (args.includes('status')) return { exitCode: 0, stdout: '', stderr: '', durationMs: 1 }
        return { exitCode: 0, stdout: '', stderr: '', durationMs: 1 }
      }
    })
    assert.equal(incompleteGitReport.status, 'blocked')
    assert.ok(incompleteGitReport.violations.some((v) => v.rule === 'gate/git-diff-incomplete'))

    // (d) Oversized changed file (> 2 MiB) blocks auto-pass
    const hugeFile = join(tmpRepo, 'src', 'huge.ts')
    writeFileSync(hugeFile, `export const s = "${'a'.repeat(2 * 1024 * 1024 + 64)}";\n`)
    const hugeReport = await runGate({ targetPath: tmpRepo, baseRef: 'HEAD' })
    assert.equal(hugeReport.status, 'blocked')
    assert.ok(
      hugeReport.violations.some(
        (v) => v.rule === 'gate/incomplete-file-scan' && v.file === 'src/huge.ts'
      )
    )
  } finally {
    rmSync(tmpRepo, { recursive: true, force: true })
  }
})

test('Strike-1 P1-#2 & P2-#1: anti-gaming multi-line skip, same-line return, nested helper allowed, base-vs-head deletions/weakening, path/comment hygiene', () => {
  // 1. Multi-line skip caught, string literal skip ignored
  const multiLineSkipSrc = [
    'const sample = "test.skip(\'not real\')";',
    'test',
    '  .skip("multi-line skip", () => {',
    '    assert.equal(1, 1);',
    '  });'
  ].join('\n')
  const vMultiSkip = scanAntiGaming({
    parsedDiff: [syntheticAddedFile('src/a.test.ts', multiLineSkipSrc)],
    fileContents: new Map([['src/a.test.ts', multiLineSkipSrc]])
  })
  assert.equal(vMultiSkip.filter((v) => v.rule === 'anti-gaming/test-skip-or-only').length, 1)

  // 2. Same-line early conditional return caught; nested arrow/function helper return allowed; string literal ignored
  const sameLineSrc = [
    'test("same line early return", () => { if (cond) return; assert.equal(1, 1); });',
    'test("nested helper allowed", () => {',
    '  const helper = (x: number) => { if (x < 0) return 0; return x; };',
    '  const doc = "if (cond) return;";',
    '  assert.equal(helper(2), 2);',
    '  assert.equal(doc.length > 0, true);',
    '});'
  ].join('\n')
  const vReturns = scanAntiGaming({
    parsedDiff: [syntheticAddedFile('src/ret.test.ts', sameLineSrc)],
    fileContents: new Map([['src/ret.test.ts', sameLineSrc]])
  })
  const earlyHits = vReturns.filter((v) => v.rule === 'anti-gaming/early-return-before-assert')
  assert.equal(earlyHits.length, 1)
  assert.equal(earlyHits[0].line, 1)

  // 3. Base vs Head: deleted test case, deleted assertion, weakened assertion, and unparseable test
  const baseTestSrc = [
    'test("case one", () => {',
    '  assert.strictEqual(1 + 1, 2);',
    '  assert.deepStrictEqual([1], [1]);',
    '});',
    'test("case two", () => {',
    '  assert.strictEqual(2 + 2, 4);',
    '});'
  ].join('\n')
  const headDeletedCase = ['test("case one", () => {', '  assert.ok(1 + 1);', '});'].join('\n')
  const diffDeleted = parseUnifiedDiff(
    [
      'diff --git a/src/sample.test.ts b/src/sample.test.ts',
      '--- a/src/sample.test.ts',
      '+++ b/src/sample.test.ts',
      '@@ -1,7 +1,3 @@',
      ' test("case one", () => {',
      '-  assert.strictEqual(1 + 1, 2);',
      '-  assert.deepStrictEqual([1], [1]);',
      '+  assert.ok(1 + 1);',
      ' });',
      '-test("case two", () => {',
      '-  assert.strictEqual(2 + 2, 4);',
      '-});'
    ].join('\n')
  )
  const vBaseCmp = scanAntiGaming({
    parsedDiff: diffDeleted,
    fileContents: new Map([['src/sample.test.ts', headDeletedCase]]),
    baseFileContents: new Map([['src/sample.test.ts', baseTestSrc]])
  })
  assert.ok(vBaseCmp.some((v) => v.rule === 'anti-gaming/deleted-test-case'))
  assert.ok(vBaseCmp.some((v) => v.rule === 'anti-gaming/relaxed-assertion'))

  const brokenTestSrc = 'test("broken", () => {\n  assert.equal(1, 1);\n'
  const vUnparseable = scanAntiGaming({
    parsedDiff: [syntheticAddedFile('src/broken.test.ts', brokenTestSrc)],
    fileContents: new Map([['src/broken.test.ts', brokenTestSrc]])
  })
  assert.ok(vUnparseable.some((v) => v.rule === 'anti-gaming/unparseable-test-structure'))

  // 4. P2 #1: syntheticAddedFile trailing newline off-by-one, Windows escaped & non-ASCII home paths, deleted .env ignored
  const syn = syntheticAddedFile('src/nl.ts', 'const a = 1;\n')
  assert.equal(syn.addedLines.length, 1)

  const winEscaped = ['const p1 = "C:\\\\Us', 'ers\\\\alice\\\\app";'].join('')
  const winQuad = ['const p2 = "C:\\\\\\\\Us', 'ers\\\\\\\\测试用户\\\\\\\\app";'].join('')
  const macUnicode = ['const p3 = "/Us', 'ers/张伟/repo";'].join('')
  const pathDiff = parseUnifiedDiff(
    [
      'diff --git a/src/paths.ts b/src/paths.ts',
      '+++ b/src/paths.ts',
      '@@ -0,0 +1,3 @@',
      `+${winEscaped}`,
      `+${winQuad}`,
      `+${macUnicode}`,
      'diff --git a/.env b/.env',
      'deleted file mode 100644',
      '--- a/.env',
      '+++ /dev/null',
      '@@ -1 +0,0 @@',
      '-SECRET=1'
    ].join('\n')
  )
  const vPath = scanPathHygiene({
    parsedDiff: pathDiff,
    changedFiles: ['src/paths.ts', '.env'],
    deletedFiles: ['.env']
  })
  assert.equal(vPath.filter((v) => v.rule === 'path-hygiene/hardcoded-home-path').length, 3)
  assert.equal(
    vPath.some((v) => v.file === '.env'),
    false,
    'Deleted .env must NOT be flagged'
  )

  // 5. P2 #1: Comment noise ignores JSDoc & obj.debugger, catches AI scaffolding markers
  const noiseSrc = [
    '/** FIXED: documented JSDoc behavior */',
    'export const flag = obj.debugger;',
    '// TODO(ai): clean up temporary helper',
    '// FIXME: remove before shipping'
  ].join('\n')
  const vNoise = scanCommentNoise({
    parsedDiff: [syntheticAddedFile('src/noise.ts', noiseSrc)],
    fileContents: new Map([['src/noise.ts', noiseSrc]])
  })
  assert.equal(
    vNoise.some((v) => v.rule === 'comment-noise/debugger-statement'),
    false
  )
  assert.equal(vNoise.filter((v) => v.rule === 'comment-noise/ai-narration').length, 2)
})

test('Strike-1 P1-#3, P1-#4, P2-#2, P2-#3: arch_boundaries .mts/.cts + full imports + fail-closed schema, oxlint/oxfmt probes, timeouts & protected audit sections', async () => {
  const tmpDir = mkdtempSync(join(tmpdir(), 'cognivein-p134-'))
  try {
    // 1. .mts/.cts scanning + all import forms on same line + fail-closed invalid boundary rule schema
    const mtsCode =
      "import 'node:fs'; import { join } from 'node:path'; export * from '../src/graph'; const x = require('os'); const y = import('node:url');"
    const vArch = await scanArchBoundaries({
      targetPath: tmpDir,
      isGitRepo: true,
      pinnedBaseSha: 'deadbeef',
      filesToCheck: ['panel/helper.mts', 'editor/helper.cts'],
      fileContents: new Map([
        ['panel/helper.mts', mtsCode],
        ['editor/helper.cts', "import 'node:crypto';"]
      ]),
      gitShow: async (_dir, _ref, rel) => {
        if (rel === '.cognivein/gate.json') {
          return {
            exists: true,
            content: JSON.stringify({ rules: [{ from_glob: 'src/**', forbid_import: 123 }] })
          }
        }
        return { exists: false }
      }
    })
    assert.ok(vArch.some((v) => v.rule === 'arch-boundaries/invalid-base-rules'))
    assert.ok(
      vArch.some(
        (v) => v.file === 'panel/helper.mts' && v.rule === 'arch-boundaries/frame-node-import'
      )
    )
    assert.ok(
      vArch.some(
        (v) => v.file === 'panel/helper.mts' && v.rule === 'arch-boundaries/frame-src-import'
      )
    )
    assert.ok(
      vArch.some(
        (v) => v.file === 'editor/helper.cts' && v.rule === 'arch-boundaries/frame-node-import'
      )
    )

    // 2. Oxlint non-zero exit with warnings-only + number_of_files + timeout -> blocked
    const fakeBin = join(tmpDir, 'fake-tool')
    writeFileSync(fakeBin, '#!/bin/sh\nexit 0\n', { mode: 0o755 })
    chmodSync(fakeBin, 0o755)
    writeFileSync(join(tmpDir, 'a.ts'), 'export const a = 1;\n')

    const warnNonZero = await runGate({
      targetPath: tmpDir,
      oxlintPath: fakeBin,
      oxfmtPath: fakeBin,
      exec: async (cmd, args) => {
        if (args.includes('--version'))
          return { exitCode: 0, stdout: '1.0.0\n', stderr: '', durationMs: 1 }
        if (args.includes('--format')) {
          return {
            exitCode: 1,
            stdout: JSON.stringify({
              number_of_files: 7,
              diagnostics: [
                {
                  severity: 'warning',
                  code: 'warn-rule',
                  message: 'warn',
                  filename: 'a.ts',
                  labels: [{ span: { line: 1 } }]
                }
              ]
            }),
            stderr: 'raw multiline stderr\nsecret trace',
            durationMs: 2
          }
        }
        if (args.includes('--check'))
          return {
            exitCode: 0,
            stdout:
              'All matched files use the correct format.\nFinished in 1ms on 4 files using 4 threads.\n',
            stderr: '',
            durationMs: 1
          }
        return { exitCode: 0, stdout: '', stderr: '', durationMs: 1 }
      }
    })
    const oxlintCheck = warnNonZero.checks.find((c) => c.id === 'oxlint')!
    assert.equal(oxlintCheck.status, 'fail')
    assert.ok(oxlintCheck.summary.includes('7 file(s)'))
    assert.equal(warnNonZero.checks.find((c) => c.id === 'oxfmt')!.status, 'pass')

    const timeoutReport = await runGate({
      targetPath: tmpDir,
      oxlintPath: fakeBin,
      oxfmtPath: fakeBin,
      exec: async (_cmd, args) => {
        if (args.includes('--version'))
          return { exitCode: 0, stdout: '1.0.0\n', stderr: '', durationMs: 1 }
        if (args.includes('--format')) {
          return {
            exitCode: 124,
            stdout: '',
            stderr: '',
            durationMs: 30000,
            errorCode: 'ETIMEDOUT',
            timedOut: true
          }
        }
        return { exitCode: 0, stdout: '', stderr: '', durationMs: 1 }
      }
    })
    assert.equal(timeoutReport.status, 'blocked')
    assert.ok(timeoutReport.violations.some((v) => v.rule === 'oxlint/timeout'))

    // 3. P2 #3: compileAuditBrief preserves Mandatory Verification Commands & Blind Review Checklist even under huge payloads
    const hugeBrief = compileAuditBrief({
      title: 'Oversized Branch '.repeat(15),
      authorBot: 'Helium',
      report: {
        ...warnNonZero,
        riskReasons: Array.from(
          { length: 40 },
          (_, i) => `Risk reason ${i}: ${'detail '.repeat(30)}`
        )
      },
      changedFiles: Array.from(
        { length: 800 },
        (_, i) => `packages/pkg-${i}/src/very-long-module-name-${i}.ts`
      ),
      diffStat: 'diffstat line\n'.repeat(1500)
    })
    assert.ok(new TextEncoder().encode(hugeBrief.briefMarkdown).length <= AUDIT_BRIEF_MAX_BYTES)
    assert.ok(hugeBrief.briefMarkdown.includes('## Mandatory Verification Commands'))
    assert.ok(hugeBrief.briefMarkdown.includes('## Blind Review Checklist'))
  } finally {
    rmSync(tmpDir, { recursive: true, force: true })
  }
})

test('Strike-1 P1-#5, P1-#6, P1-#7, P1-#8: interleaved 3-Strike dedup, backend phase/halt enforcement, host-bound verdicts, read-only brief, protected syncDoc & quota safety', async () => {
  const errCode = (e: unknown) => (e as { code?: string })?.code
  // 1. P1 #5: Interleaved replay deduplication across entire active strike window
  const failA = makeSyntheticGateReport({
    status: 'fail',
    oxlintStatus: 'fail',
    commitSha: 'sha_same',
    checks: [
      {
        id: 'oxlint',
        label: 'Oxlint',
        status: 'fail',
        durationMs: 1,
        summary: 'A',
        violationCount: 1
      }
    ],
    violations: [
      {
        checkId: 'oxlint',
        severity: 'error',
        file: 'src/a.ts',
        line: 1,
        rule: 'rA',
        message: 'A',
        fixHint: 'fix A'
      }
    ],
    totalViolations: 1
  })
  const failB = makeSyntheticGateReport({
    status: 'fail',
    oxlintStatus: 'fail',
    commitSha: 'sha_same',
    checks: [
      {
        id: 'oxlint',
        label: 'Oxlint',
        status: 'fail',
        durationMs: 1,
        summary: 'B',
        violationCount: 1
      }
    ],
    violations: [
      {
        checkId: 'oxlint',
        severity: 'error',
        file: 'src/b.ts',
        line: 2,
        rule: 'rB',
        message: 'B',
        fixHint: 'fix B'
      }
    ],
    totalViolations: 1
  })
  const r1 = applyGateToStrikeState(undefined, failA, { now: 1000 })
  assert.equal(r1.strikeState.count, 1)
  const r2 = applyGateToStrikeState(r1.strikeState, failB, { now: 2000 })
  assert.equal(r2.strikeState.count, 2)
  const r2ReplayA = applyGateToStrikeState(r2.strikeState, failA, { now: 3000 })
  assert.equal(r2ReplayA.deduplicated, true)
  assert.equal(r2ReplayA.strikeState.count, 2)
  assert.equal(r2ReplayA.strikeState.phase, 'strike_2_escalate')

  // 2. P1 #5 & #6 & #7: Worker backend phase enforcement, Strike-3 blocks all downstream actions, persisted snapshot brief & stale invalidation
  const tmpGitRepo = mkdtempSync(join(tmpdir(), 'cognivein-p1-567-'))
  try {
    execFileSync('git', ['init', '-b', 'main'], { cwd: tmpGitRepo, stdio: 'pipe' })
    execFileSync('git', ['config', 'user.email', 'test@example.com'], {
      cwd: tmpGitRepo,
      stdio: 'pipe'
    })
    execFileSync('git', ['config', 'user.name', 'Test'], { cwd: tmpGitRepo, stdio: 'pipe' })
    mkdirSync(join(tmpGitRepo, 'src'), { recursive: true })
    writeFileSync(join(tmpGitRepo, 'src', 'a.ts'), 'export const a = 1;\n')
    execFileSync('git', ['add', '.'], { cwd: tmpGitRepo, stdio: 'pipe' })
    execFileSync('git', ['commit', '-m', 'init'], { cwd: tmpGitRepo, stdio: 'pipe' })
    const cleanHead1 = execFileSync('git', ['rev-parse', 'HEAD'], {
      cwd: tmpGitRepo,
      encoding: 'utf8'
    }).trim()

    let currentReport = failA
    const seenGateCalls: Array<{ baseRef?: string; requireTools?: string[] }> = []
    const gateRunner: GateRunner = async (opts) => {
      seenGateCalls.push({ baseRef: opts.baseRef, requireTools: opts.requireTools })
      return {
        report: { ...structuredClone(currentReport), targetPath: tmpGitRepo },
        changedFiles: ['src/a.ts'],
        diffStat: '1 file',
        repoRoot: tmpGitRepo,
        pinnedBaseSha: cleanHead1,
        isGitRepo: true,
        requireTools: opts.requireTools ?? []
      }
    }
    const { worker: w, sent, stored } = await fixture({}, gateRunner)
    const ids = await draft(w)
    await w.request('cognivein.branch.dispatch', ids)

    await w.request('cognivein.branch.runGate', {
      ...ids,
      targetPath: tmpGitRepo,
      baseRef: 'main',
      requireTools: ['oxlint']
    })
    currentReport = failB
    await w.request('cognivein.branch.runGate', {
      ...ids,
      targetPath: tmpGitRepo,
      baseRef: 'main',
      requireTools: ['oxlint']
    })

    // At Strike 2: strike1_local MUST be rejected; strike2_cold_escalate with authorBot MUST be rejected
    await assert.rejects(
      w.request('cognivein.branch.dispatchRepair', { ...ids, mode: 'strike1_local' }),
      (e: unknown) => errCode(e) === 'conflict'
    )
    await assert.rejects(
      w.request('cognivein.branch.dispatchRepair', {
        ...ids,
        mode: 'strike2_cold_escalate',
        escalateBotName: bot.name
      }),
      (e: unknown) => errCode(e) === 'SELF_APPROVAL_BLOCKED'
    )

    // Strike 3 -> blocks dispatchRepair, lock, merge, dispatch, sendFollowup, dispatchBlindVerify, and recordVerifyVerdict
    currentReport = makeSyntheticGateReport({
      status: 'fail',
      oxlintStatus: 'fail',
      commitSha: 'sha_same',
      checks: [
        {
          id: 'oxlint',
          label: 'Oxlint',
          status: 'fail',
          durationMs: 1,
          summary: 'C',
          violationCount: 1
        }
      ],
      violations: [
        {
          checkId: 'oxlint',
          severity: 'error',
          file: 'src/c.ts',
          line: 3,
          rule: 'rC',
          message: 'C',
          fixHint: 'fix C'
        }
      ],
      totalViolations: 1
    })
    await w.request('cognivein.branch.runGate', { ...ids, targetPath: tmpGitRepo, baseRef: 'main' })
    const sentBeforeHalt = sent.length
    await assert.rejects(
      w.request('cognivein.branch.dispatch', ids),
      (e: unknown) => errCode(e) === 'STRIKE_3_HALTED'
    )
    await assert.rejects(
      w.request('cognivein.branch.sendFollowup', { ...ids, content: 'hi' }),
      (e: unknown) => errCode(e) === 'STRIKE_3_HALTED'
    )
    await assert.rejects(
      w.request('cognivein.branch.lock', {
        ...ids,
        conclusion: 'done',
        constraints: [],
        rejectedOptions: []
      }),
      (e: unknown) => errCode(e) === 'STRIKE_3_HALTED'
    )
    await assert.rejects(
      w.request('cognivein.branch.dispatchBlindVerify', { ...ids, verifierBot: 'Sol6.2' }),
      (e: unknown) => errCode(e) === 'STRIKE_3_HALTED'
    )
    await assert.rejects(
      w.request('cognivein.branch.recordVerifyVerdict', {
        ...ids,
        verifierBot: 'Sol6.2',
        verdict: 'passed',
        summary: 'blocked'
      }),
      (e: unknown) => errCode(e) === 'STRIKE_3_HALTED'
    )
    assert.equal(
      sent.length,
      sentBeforeHalt,
      'Strike 3 halt must reject before invoking bridge.send'
    )

    // Also test mergeBranch rejects strike_3_halted directly in graph layer
    const haltedSandbox = createSandbox({ title: 'S', goal: 'G' })
    const hb = haltedSandbox.branches[0] ?? {
      id: 'b_h',
      parentMainNodeId: haltedSandbox.mainNodes[0].id,
      title: 'T',
      question: 'Q',
      assigneeBot: 'Helium',
      laneColor: 'teal' as const,
      status: 'draft' as const,
      contextBrief: 'B',
      replies: [],
      createdAt: 1,
      updatedAt: 1
    }
    if (!haltedSandbox.branches.length) haltedSandbox.branches.push(hb)
    lockBranch(haltedSandbox, hb, { conclusion: 'ok', constraints: [], rejectedOptions: [] })
    hb.strikeState = { count: 3, phase: 'strike_3_halted', lastUpdatedAt: 2, history: [] }
    assert.throws(
      () => mergeBranch(haltedSandbox, hb),
      (e: unknown) => errCode(e) === 'STRIKE_3_HALTED'
    )

    // Reset strike -> pass on cleanHead1 -> generateAuditBrief renders from persisted check snapshot & preserves requireTools
    await w.request('cognivein.branch.resetStrike', ids)
    currentReport = makeSyntheticGateReport({
      status: 'pass',
      oxlintStatus: 'pass',
      commitSha: cleanHead1,
      baseRef: 'release/v03',
      riskLevel: 'high',
      reviewTrack: 'cold_start_blind',
      riskReasons: ['High risk'],
      checks: [
        {
          id: 'oxlint',
          label: 'Oxlint',
          status: 'pass',
          durationMs: 1,
          summary: '0 errors',
          violationCount: 0
        }
      ],
      violations: [],
      totalViolations: 0
    })
    const gatePass = await w.request('cognivein.branch.runGate', {
      ...ids,
      targetPath: tmpGitRepo,
      baseRef: 'release/v03',
      requireTools: ['oxlint']
    })
    const gateBeforeBrief = structuredClone(gatePass.branch!.gateReport)
    const strikeBeforeBrief = structuredClone(gatePass.branch!.strikeState)

    seenGateCalls.length = 0
    const briefRes = await w.request('cognivein.branch.generateAuditBrief', ids)
    assert.equal(
      seenGateCalls.length,
      0,
      'generateAuditBrief renders from persisted check snapshot'
    )
    assert.ok(
      briefRes.auditBrief.mandatoryCommands[0].includes('--require-tool oxlint'),
      'mandatoryCommands must include persisted requireTools'
    )
    const afterBriefBranch = stored()
      .sandboxes.find((s) => s.id === ids.sandboxId)!
      .branches.find((b) => b.id === ids.branchId)!
    assert.deepEqual(
      afterBriefBranch.gateReport,
      gateBeforeBrief,
      'generateAuditBrief must NOT mutate gateReport'
    )
    assert.deepEqual(
      afterBriefBranch.strikeState,
      strikeBeforeBrief,
      'generateAuditBrief must NOT mutate strikeState'
    )

    // P1 #6: recordVerifyVerdict rejects before dispatch, rejects wrong verifierBot, rejects omitted or wrong verifierDispatchId
    await assert.rejects(
      w.request('cognivein.branch.recordVerifyVerdict', {
        ...ids,
        verifierBot: 'Sol6.2',
        verdict: 'passed',
        summary: 'unverified'
      }),
      (e: unknown) => errCode(e) === 'VERIFICATION_UNTRUSTED'
    )
    const dispatchedVerify = await w.request('cognivein.branch.dispatchBlindVerify', {
      ...ids,
      verifierBot: 'Sol6.2'
    })
    await assert.rejects(
      w.request('cognivein.branch.recordVerifyVerdict', {
        ...ids,
        verifierBot: 'Sol6.2',
        verdict: 'passed',
        summary: 'omitted dispatch id'
      }),
      (e: unknown) => errCode(e) === 'VERIFICATION_UNTRUSTED'
    )
    await assert.rejects(
      w.request('cognivein.branch.recordVerifyVerdict', {
        ...ids,
        verifierBot: 'Carbon',
        verdict: 'passed',
        summary: 'wrong verifier',
        verifierDispatchId: dispatchedVerify.auditBrief.verifierDispatchId
      }),
      (e: unknown) => errCode(e) === 'VERIFICATION_UNTRUSTED'
    )
    await assert.rejects(
      w.request('cognivein.branch.recordVerifyVerdict', {
        ...ids,
        verifierBot: 'Sol6.2',
        verdict: 'passed',
        summary: 'forged dispatch id',
        verifierDispatchId: 'forged-id'
      }),
      (e: unknown) => errCode(e) === 'VERIFICATION_UNTRUSTED'
    )
    const validVerdict = await w.request('cognivein.branch.recordVerifyVerdict', {
      ...ids,
      verifierBot: 'Sol6.2',
      verdict: 'passed',
      summary: 'verified',
      verifierDispatchId: dispatchedVerify.auditBrief.verifierDispatchId
    })
    assert.equal(validVerdict.branch?.auditBrief?.verifierStatus, 'passed')

    // P1 #7: Running gate on a new commitSha invalidates the previous passed auditBrief
    currentReport = makeSyntheticGateReport({
      status: 'pass',
      oxlintStatus: 'pass',
      commitSha: 'sha_clean_2',
      baseRef: 'release/v03',
      riskLevel: 'high',
      reviewTrack: 'cold_start_blind',
      riskReasons: ['High risk'],
      checks: [
        {
          id: 'oxlint',
          label: 'Oxlint',
          status: 'pass',
          durationMs: 1,
          summary: '0 errors',
          violationCount: 0
        }
      ],
      violations: [],
      totalViolations: 0
    })
    const afterNewCommit = await w.request('cognivein.branch.runGate', {
      ...ids,
      targetPath: tmpGitRepo,
      baseRef: 'release/v03'
    })
    assert.equal(
      afterNewCommit.branch?.auditBrief,
      undefined,
      'New commitSha must invalidate stale passed auditBrief'
    )

    // P1 #6: Editor syncDoc MUST NOT forge or overwrite host-trusted gateReport / strikeState / auditBrief
    const savedSb = structuredClone(stored().sandboxes.find((s) => s.id === ids.sandboxId)!)
    const forgedEditorDoc = structuredClone(savedSb)
    forgedEditorDoc.updatedAt += 500
    const forgedBr = forgedEditorDoc.branches.find((b) => b.id === ids.branchId)!
    forgedBr.updatedAt += 500
    forgedBr.gateReport = { ...forgedBr.gateReport!, commitSha: 'forged_sha', status: 'pass' }
    forgedBr.auditBrief = {
      generatedAt: Date.now(),
      commitSha: 'forged_sha',
      riskLevel: 'high',
      reviewTrack: 'cold_start_blind',
      authorBot: 'Helium',
      verifierBot: 'Sol6.2',
      verifierDispatchId: 'forged',
      verifierStatus: 'passed',
      briefMarkdown: '# forged',
      mandatoryCommands: []
    }
    const syncedProtected = syncDocument(savedSb, forgedEditorDoc, savedSb)
    const protectedBr = syncedProtected.branches.find((b) => b.id === ids.branchId)!
    assert.equal(protectedBr.gateReport?.commitSha, 'sha_clean_2')
    assert.equal(protectedBr.auditBrief, undefined)

    // P1 #8: Storage near 256 KiB budget stays readable without crashing when starter migration would overflow
    const legacyBigStore = welcome('neon4')
    legacyBigStore.sandboxes[0].id = 'sb_cognivein_starter_01'
    legacyBigStore.activeSandboxId = 'sb_cognivein_starter_01'
    for (const b of legacyBigStore.sandboxes[0].branches) {
      b.workLog = []
      b.artifacts = []
      delete b.gateReport
      delete b.strikeState
      delete b.auditBrief
    }
    const fillerSb = createSandbox({ title: 'Big', goal: 'x'.repeat(240 * 1024) })
    legacyBigStore.sandboxes.push(fillerSb)
    const { worker: wQuota } = await fixture({
      storage: { [STORE_KEY]: legacyBigStore as unknown as JsonValue }
    })
    const quotaState = await wQuota.request('cognivein.state.get', {})
    assert.equal(quotaState.state.sandboxes.length, 2)
  } finally {
    rmSync(tmpGitRepo, { recursive: true, force: true })
  }
})

test('Strike-2 Gate P1-#1..#4 & P2: expression arrows, deleted test files, if/else reachability, quoted git paths, unborn/non-git, invalid base ref, builtin/lexical imports, partial coverage & tsc stderr sanitization', async () => {
  // 1. P1-#1: Expression-body arrow relaxation, expect(getValue()).toEqual -> toBeTruthy, uncalled local fn, dummy replacement, string literal non-FP, if/else reachability
  const exprBase = 'it("a", () => assert.strictEqual(out, 7))\n'
  const exprHead = 'it("a", () => assert.ok(out))\n'
  const exprDiff = parseUnifiedDiff(
    [
      'diff --git a/src/a.test.mjs b/src/a.test.mjs',
      '--- a/src/a.test.mjs',
      '+++ b/src/a.test.mjs',
      '@@ -1,1 +1,1 @@',
      `-it("a", () => assert.strictEqual(out, 7))`,
      `+it("a", () => assert.ok(out))`
    ].join('\n')
  )
  const exprViol = scanAntiGaming({
    parsedDiff: exprDiff,
    fileContents: new Map([['src/a.test.mjs', exprHead]]),
    baseFileContents: new Map([['src/a.test.mjs', exprBase]])
  })
  assert.ok(
    exprViol.some((v) => v.rule === 'anti-gaming/relaxed-assertion'),
    'Must catch expression-body arrow assertion relaxation'
  )

  // Nested expect(getValue()).toEqual(7) -> toBeTruthy() + uncalled local fn + dummy replacement + string literal non-FP
  const complexBase = [
    'test("checks value", () => {',
    '  const out = getValue();',
    '  expect(getValue()).toEqual(7);',
    '});',
    'test("auth check", () => {',
    '  assert.strictEqual(checkAuth(tok), true);',
    '});',
    'test("hides assert", () => {',
    '  assert.strictEqual(runThing(), 42);',
    '});'
  ].join('\n')
  const complexHead = [
    'test("checks value", () => {',
    '  const out = getValue();',
    '  expect(getValue()).toBeTruthy();',
    '});',
    'test("dummy replacement", () => {',
    '  assert.strictEqual(1, 1);',
    '});',
    'test("hides assert", () => {',
    '  function neverCalled() { assert.strictEqual(runThing(), 42); }',
    '});',
    'test("string literal safe", () => {',
    '  assert.strictEqual(msg, "assert.ok(true)");',
    '});'
  ].join('\n')
  const complexDiff = [
    {
      file: 'src/complex.test.mjs',
      isNew: false,
      isDeleted: false,
      addedLines: complexHead.split('\n').map((text, idx) => ({ line: idx + 1, text })),
      removedLines: complexBase.split('\n').map((text, idx) => ({ line: idx + 1, text })),
      hunks: [
        {
          oldStart: 1,
          oldCount: 10,
          newStart: 1,
          newCount: 13,
          added: complexHead.split('\n').map((text, idx) => ({ line: idx + 1, text })),
          removed: complexBase.split('\n').map((text, idx) => ({ line: idx + 1, text }))
        }
      ]
    }
  ]
  const complexViol = scanAntiGaming({
    parsedDiff: complexDiff,
    fileContents: new Map([['src/complex.test.mjs', complexHead]]),
    baseFileContents: new Map([['src/complex.test.mjs', complexBase]])
  })
  const relaxedHit = complexViol.find((v) => v.rule === 'anti-gaming/relaxed-assertion')
  assert.ok(relaxedHit, 'Must catch expect(getValue()).toEqual(7) -> toBeTruthy()')
  assert.equal(
    relaxedHit.line,
    3,
    'Relaxed assertion violation must point at changed assertion line'
  )
  assert.ok(
    complexViol.some((v) => v.rule === 'anti-gaming/deleted-test-case'),
    'Must catch replacing named test with unrelated dummy test'
  )
  assert.ok(
    complexViol.some((v) => v.rule === 'anti-gaming/deleted-sole-assertion'),
    'Must catch moving sole assertion into uncalled local function'
  )
  assert.ok(
    !complexViol.some((v) => v.rule === 'anti-gaming/vacuous-assertion'),
    'Must NOT false-positive on "assert.ok(true)" inside string literal'
  )

  // if/else reachability: `if (process.env.CI) setup(); else return;` caught; `if (flag) return assert.strictEqual(out, 7);` allowed
  const elseReturnSrc = [
    'test("else return", () => {',
    '  if (process.env.CI) setup(); else return;',
    '  assert.strictEqual(out, 7);',
    '});',
    'test("return assert allowed", () => {',
    '  if (flag) return assert.strictEqual(out, 7);',
    '  assert.strictEqual(out, 8);',
    '});'
  ].join('\n')
  const elseReturnViol = scanAntiGaming({
    parsedDiff: [syntheticAddedFile('src/flow.test.mjs', elseReturnSrc)],
    fileContents: new Map([['src/flow.test.mjs', elseReturnSrc]])
  })
  assert.deepEqual(
    elseReturnViol
      .filter((v) => v.rule === 'anti-gaming/early-return-before-assert')
      .map((v) => v.line),
    [2],
    'Must flag else-return on line 2 and allow returning an assertion on line 6'
  )

  // Deleted entire test file caught (while non-deleted/renamed works cleanly)
  const delTestDiff = parseUnifiedDiff(
    [
      'diff --git a/src/removed.test.mjs b/src/removed.test.mjs',
      'deleted file mode 100644',
      '--- a/src/removed.test.mjs',
      '+++ /dev/null',
      '@@ -1,3 +0,0 @@',
      '-test("gone", () => {',
      '-  assert.strictEqual(1 + 1, 2);',
      '-});'
    ].join('\n')
  )
  const delTestViol = scanAntiGaming({
    parsedDiff: delTestDiff,
    fileContents: new Map(),
    baseFileContents: new Map([
      ['src/removed.test.mjs', 'test("gone", () => { assert.strictEqual(1 + 1, 2); });\n']
    ])
  })
  assert.ok(
    delTestViol.some((v) => v.rule === 'anti-gaming/deleted-test-file'),
    'Must catch deleting an entire test file'
  )

  // 2. P1-#2 & P2: C-quoted git paths, diff.noprefix=true, *.ts -diff, +++x; hunk counting, unborn repo, non-git dir, missing file/subcommand errors
  const tmpRoot = mkdtempSync(join(tmpdir(), 'cognivein-s2-gate-'))
  try {
    // (a) Real git repo with quoted filename + diff.noprefix=true + *.ts -diff + deleted test file
    const repo = join(tmpRoot, 'quoted-repo')
    mkdirSync(join(repo, 'src'), { recursive: true })
    execFileSync('git', ['init', '-b', 'main'], { cwd: repo, stdio: 'pipe' })
    execFileSync('git', ['config', 'user.email', 'test@example.com'], { cwd: repo, stdio: 'pipe' })
    execFileSync('git', ['config', 'user.name', 'Test'], { cwd: repo, stdio: 'pipe' })
    execFileSync('git', ['config', 'diff.noprefix', 'true'], { cwd: repo, stdio: 'pipe' })
    const quotedFile = 'src/中文"引号.test.mjs'
    writeFileSync(join(repo, quotedFile), 'test("q", () => { assert.strictEqual(a, 1); });\n')
    writeFileSync(join(repo, '.gitattributes'), '*.ts -diff\n')
    writeFileSync(
      join(repo, 'src', 'nodiff.test.ts'),
      'test("n", () => { assert.strictEqual(a, 1); });\n'
    )
    writeFileSync(join(repo, 'src', 'counter.js'), 'let x = 0;\n')
    execFileSync('git', ['add', '.'], { cwd: repo, stdio: 'pipe' })
    execFileSync('git', ['commit', '-m', 'init'], { cwd: repo, stdio: 'pipe' })

    writeFileSync(join(repo, quotedFile), 'test.skip("q", () => { assert.strictEqual(a, 1); });\n')
    writeFileSync(
      join(repo, 'src', 'nodiff.test.ts'),
      'test.skip("n", () => { assert.strictEqual(a, 1); });\n'
    )
    // 299 lines of `x++;` + 1 line of `++x;` -> `+++x;` inside hunk MUST be counted as 300 lines -> high risk
    writeFileSync(
      join(repo, 'src', 'counter.js'),
      ['let x = 0;', ...Array.from({ length: 299 }, () => 'x++;'), '++x;', ''].join('\n')
    )
    const quotedReport = await runGate({ targetPath: repo, baseRef: 'HEAD' })
    assert.ok(
      quotedReport.violations.some(
        (v) => v.file === quotedFile && v.rule === 'anti-gaming/test-skip-or-only'
      ),
      'Must decode C-quoted git path with quotes and non-ASCII even with diff.noprefix=true'
    )
    assert.ok(
      quotedReport.violations.some(
        (v) => v.file === 'src/nodiff.test.ts' && v.rule === 'anti-gaming/test-skip-or-only'
      ),
      'Must rebuild comparison for text file suppressed by *.ts -diff'
    )
    assert.ok(
      quotedReport.riskReasons.some((r) => r.includes('300') || /Large diff/.test(r)),
      '+++x; inside diff hunk must be counted as added line (300 added lines -> high risk)'
    )
    assert.equal(syntheticAddedFile('newline.txt', '\n').addedLines.length, 1)

    // (b) Unborn git repo (0 commits, staged file in index) MUST NOT silently pass
    const unbornRepo = join(tmpRoot, 'unborn')
    mkdirSync(join(unbornRepo, 'src'), { recursive: true })
    execFileSync('git', ['init', '-b', 'main'], { cwd: unbornRepo, stdio: 'pipe' })
    writeFileSync(
      join(unbornRepo, 'src', 'staged.ts'),
      `export const p = "${['', 'Users', 'alice', 'app'].join('/')}";\n`
    )
    execFileSync('git', ['add', 'src/staged.ts'], { cwd: unbornRepo, stdio: 'pipe' })
    const unbornReport = await runGate({ targetPath: unbornRepo })
    assert.ok(
      unbornReport.violations.some((v) => v.rule === 'path-hygiene/hardcoded-home-path'),
      'Unborn git repo must scan staged files against empty tree'
    )

    // (c) Non-Git directory MUST scan files explicitly
    const nonGitDir = join(tmpRoot, 'non-git')
    mkdirSync(join(nonGitDir, 'src'), { recursive: true })
    writeFileSync(join(nonGitDir, 'src', 'a.test.ts'), 'test.skip("x", () => {});\n')
    const nonGitReport = await runGate({ targetPath: nonGitDir })
    assert.equal(nonGitReport.status, 'fail')
    assert.ok(
      nonGitReport.violations.some((v) => v.rule === 'anti-gaming/test-skip-or-only'),
      'Non-Git directory must scan test files instead of reporting 0 changed files'
    )

    // (d) Non-deleted missing file on disk & failing git subcommands (--diff-filter=D, --stat, HEAD) -> blocked
    const missingDiskReport = await runGate({
      targetPath: repo,
      baseRef: 'HEAD',
      exec: async (_cmd, args) => {
        if (args.includes('--is-inside-work-tree'))
          return { exitCode: 0, stdout: 'true\n', stderr: '', durationMs: 1 }
        if (args.includes('--show-toplevel'))
          return { exitCode: 0, stdout: `${repo}\n`, stderr: '', durationMs: 1 }
        if (args.includes('rev-parse') && args.includes('HEAD'))
          return { exitCode: 0, stdout: 'aaaa1111\n', stderr: '', durationMs: 1 }
        if (args.includes('--verify'))
          return { exitCode: 0, stdout: 'aaaa1111\n', stderr: '', durationMs: 1 }
        if (args.includes('merge-base'))
          return { exitCode: 0, stdout: 'aaaa1111\n', stderr: '', durationMs: 1 }
        if (args.includes('--name-only') && !args.includes('--diff-filter=D'))
          return { exitCode: 0, stdout: 'src/missing.ts\0', stderr: '', durationMs: 1 }
        return { exitCode: 0, stdout: '', stderr: '', durationMs: 1 }
      }
    })
    assert.equal(missingDiskReport.status, 'blocked')
    assert.ok(
      missingDiskReport.violations.some(
        (v) => v.file === 'src/missing.ts' && v.rule === 'gate/incomplete-file-scan'
      )
    )

    const headFailReport = await runGate({
      targetPath: repo,
      exec: async (_cmd, args) => {
        if (args.includes('--is-inside-work-tree'))
          return { exitCode: 0, stdout: 'true\n', stderr: '', durationMs: 1 }
        if (args.includes('--show-toplevel'))
          return { exitCode: 0, stdout: `${repo}\n`, stderr: '', durationMs: 1 }
        if (args.includes('rev-parse') && args.includes('HEAD'))
          return { exitCode: 128, stdout: '', stderr: 'fatal: bad HEAD', durationMs: 1 }
        return { exitCode: 0, stdout: '', stderr: '', durationMs: 1 }
      }
    })
    assert.equal(headFailReport.status, 'blocked')
    assert.ok(headFailReport.violations.some((v) => v.rule === 'gate/git-diff-incomplete'))

    // 3. P1-#3: Invalid object name fails closed, subpath builtins, compact & static-template imports, string non-FP & exact line number
    const archDir = join(tmpRoot, 'arch')
    mkdirSync(join(archDir, 'panel'), { recursive: true })
    mkdirSync(join(archDir, 'src'), { recursive: true })
    const probeSrc = [
      '',
      'import "path/posix";',
      'import "stream/promises";',
      'import "timers/promises";',
      'const doc = \'example import "node:fs"\';'
    ].join('\n')
    const compactSrc = ['import{a}from"blocked-pkg";', 'const dyn = import(`blocked-pkg`);'].join(
      '\n'
    )
    const invalidBaseArch = await scanArchBoundaries({
      targetPath: archDir,
      isGitRepo: true,
      pinnedBaseSha: 'deadbeef',
      filesToCheck: ['panel/probe.mjs', 'src/compact.mjs'],
      fileContents: new Map([
        ['panel/probe.mjs', probeSrc],
        ['src/compact.mjs', compactSrc]
      ]),
      gitShow: async (_dir, _ref, rel) => {
        if (rel === '.cognivein/gate.json') {
          return {
            exists: true,
            content: undefined,
            error: 'Pinned base ref "deadbeef" is invalid or unreadable'
          }
        }
        return {
          exists: true,
          content: JSON.stringify({ rules: [{ from: 'src/**', deny: ['blocked-pkg'] }] }),
          error: undefined
        }
      }
    })
    assert.ok(
      invalidBaseArch.some((v) => v.rule === 'arch-boundaries/base-rule-unreadable'),
      'Invalid base ref must fail closed, never fall back to candidate'
    )
    const posixHit = invalidBaseArch.find(
      (v) => v.file === 'panel/probe.mjs' && v.message.includes('path/posix')
    )
    assert.ok(posixHit, 'Must detect subpath Node builtin path/posix')
    assert.equal(posixHit.line, 2, 'Import line number must point to line 2, not blank line 1')
    assert.ok(invalidBaseArch.some((v) => v.message.includes('stream/promises')))
    assert.ok(invalidBaseArch.some((v) => v.message.includes('timers/promises')))
    assert.ok(
      !invalidBaseArch.some((v) => v.message.includes('node:fs')),
      'String literal import example must NOT false-positive'
    )
    assert.equal(
      invalidBaseArch.filter(
        (v) => v.file === 'src/compact.mjs' && v.rule === 'arch-boundaries/pinned-base-rule'
      ).length,
      2,
      'Must catch both compact import{a}from"blocked-pkg" and static template import(`blocked-pkg`)'
    )

    // 4. P1-#4 & P2: Oxlint/Oxfmt partial coverage, 0-target required tool blocked, EACCES -> blocked, unparsed tsc stderr sanitized
    const covDir = join(tmpRoot, 'cov')
    mkdirSync(covDir, { recursive: true })
    writeFileSync(join(covDir, 'a.ts'), 'export const a = 1;\n')
    writeFileSync(join(covDir, 'b.ts'), 'export const b = 2;\n')
    writeFileSync(join(covDir, 'tsconfig.json'), '{}\n')
    const fakeTool = join(covDir, 'tool')
    writeFileSync(fakeTool, '#!/bin/sh\nexit 0\n', { mode: 0o755 })
    chmodSync(fakeTool, 0o755)

    const partialCov = await runGate({
      targetPath: covDir,
      requireTools: ['oxlint', 'oxfmt', 'typecheck'],
      oxlintPath: fakeTool,
      oxfmtPath: fakeTool,
      tscPath: fakeTool,
      exec: async (_cmd, args) => {
        if (args.includes('--version'))
          return { exitCode: 0, stdout: '1.0.0\n', stderr: '', durationMs: 1 }
        if (args.includes('--format'))
          return {
            exitCode: 0,
            stdout: JSON.stringify({ diagnostics: [], number_of_files: 1 }),
            stderr: '',
            durationMs: 1
          }
        if (args.includes('--check'))
          return {
            exitCode: 0,
            stdout:
              'All matched files use the correct format.\nFinished in 0ms on 1 files using 4 threads.\n',
            stderr: '',
            durationMs: 1
          }
        if (args.includes('--noEmit'))
          return {
            exitCode: 2,
            stdout: '',
            stderr: 'RAW_TSC_CANARY_SECRET_LINE\nstack trace',
            durationMs: 1
          }
        return { exitCode: 0, stdout: '', stderr: '', durationMs: 1 }
      }
    })
    assert.equal(partialCov.status, 'blocked')
    assert.ok(partialCov.violations.some((v) => v.rule === 'oxlint/partial-coverage'))
    assert.ok(partialCov.violations.some((v) => v.rule === 'oxfmt/partial-coverage'))
    const tscViol = partialCov.violations.find((v) => v.rule === 'typecheck/tsc-error')
    assert.ok(tscViol, 'Unparsed tsc failure must emit typecheck/tsc-error')
    assert.ok(
      !tscViol.message.includes('RAW_TSC_CANARY_SECRET_LINE'),
      'Raw tsc stderr MUST NEVER leak into GateReport'
    )

    // Required tool with 0 JS/TS targets -> blocked; EACCES startup error -> blocked
    const docsOnly = join(tmpRoot, 'docs-only-req')
    mkdirSync(docsOnly, { recursive: true })
    writeFileSync(join(docsOnly, 'README.md'), '# doc\n')
    const zeroTargetReq = await runGate({
      targetPath: docsOnly,
      requireTools: ['oxlint', 'oxfmt'],
      oxlintPath: fakeTool,
      oxfmtPath: fakeTool,
      exec: async () => ({ exitCode: 0, stdout: '1.0.0\n', stderr: '', durationMs: 1 })
    })
    assert.equal(zeroTargetReq.status, 'blocked')
    assert.ok(zeroTargetReq.violations.some((v) => v.rule === 'oxlint/no-targets-executed'))
    assert.ok(zeroTargetReq.violations.some((v) => v.rule === 'oxfmt/no-targets-executed'))

    const eaccesReport = await runGate({
      targetPath: covDir,
      oxlintPath: fakeTool,
      exec: async (_cmd, args) => {
        if (args.includes('--version'))
          return { exitCode: 0, stdout: '1.0.0\n', stderr: '', durationMs: 1 }
        if (args.includes('--format'))
          return { exitCode: 1, stdout: '', stderr: '', durationMs: 1, errorCode: 'EACCES' }
        return { exitCode: 0, stdout: '', stderr: '', durationMs: 1 }
      }
    })
    assert.equal(eaccesReport.status, 'blocked')
    assert.ok(eaccesReport.violations.some((v) => v.rule === 'oxlint/exec-blocked'))

    // 5. P2 scanners & Audit Brief: case-insensitive Windows Users, cross-line debugger/console.log, 6500-char baseRef <= 12 KiB
    const winLowerSample = ['C:', 'users', '阿明', 'app'].join('\\\\')
    const winUpperSample = ['C:', 'USERS', 'admin', 'app'].join('\\\\')
    const winHygiene = scanPathHygiene({
      parsedDiff: [
        syntheticAddedFile(
          'src/win.ts',
          `const a = "${winLowerSample}";\nconst b = "${winUpperSample}";\n`
        )
      ],
      changedFiles: ['src/win.ts'],
      deletedFiles: []
    })
    assert.equal(
      winHygiene.filter((v) => v.rule === 'path-hygiene/hardcoded-home-path').length,
      2,
      'Must catch lowercase and uppercase Windows Users path segments'
    )

    const commentSrc = [
      'const o = { debugger() {} };',
      'const v = obj.',
      '  debugger;',
      'console.log(',
      '  "DEBUG: trace"',
      ');'
    ].join('\n')
    const commentViol = scanCommentNoise({
      parsedDiff: [syntheticAddedFile('src/noise.ts', commentSrc)],
      fileContents: new Map([['src/noise.ts', commentSrc]])
    })
    assert.ok(
      !commentViol.some((v) => v.rule === 'comment-noise/debugger-statement'),
      '{ debugger() {} } and obj.\\ndebugger must NOT be flagged as debugger statements'
    )
    assert.ok(
      commentViol.some((v) => v.rule === 'comment-noise/debug-console-log' && v.line === 4),
      'Multi-line console.log(\\n"DEBUG") must be caught'
    )

    const hugeRef = 'HEAD' + '~0'.repeat(3250)
    const longRefBrief = compileAuditBrief({
      title: 'Long Ref Test',
      authorBot: 'Helium',
      report: makeSyntheticGateReport({ status: 'pass', baseRef: hugeRef, commitSha: 'abc12345' }),
      changedFiles: ['src/a.ts'],
      requireTools: ['oxlint', 'oxfmt']
    })
    assert.ok(
      new TextEncoder().encode(longRefBrief.briefMarkdown).length <= AUDIT_BRIEF_MAX_BYTES,
      '6500-char symbolic baseRef must still stay strictly <= 12 KiB'
    )
    assert.ok(
      longRefBrief.mandatoryCommands[0].includes('--require-tool oxfmt') &&
        longRefBrief.mandatoryCommands[0].includes('--require-tool oxlint')
    )
    const semiBrief = compileAuditBrief({
      title: 'Shell Quote Test',
      authorBot: 'Helium',
      report: makeSyntheticGateReport({
        status: 'pass',
        baseRef: 'topic;fixture',
        commitSha: 'abc12345'
      }),
      changedFiles: ['src/a.ts']
    })
    assert.ok(
      semiBrief.mandatoryCommands[0].includes("--base 'topic;fixture'"),
      'Unsafe shell characters in baseRef must be single-quoted'
    )
  } finally {
    rmSync(tmpRoot, { recursive: true, force: true })
  }
})

test('Strike-2 Host P1-#5..#8: repair-epoch/receiptId 3-Strike progression, strict phase matrix, capacity-safe dispatch, zero starter-ID import exemptions, fork hygiene, restart snapshot persistence, subdir HEAD drift, non-destructive reply migration & exact quota', async () => {
  const errCode = (e: unknown) => (e as { code?: string })?.code
  const tmpRoot = mkdtempSync(join(tmpdir(), 'cognivein-s2-host-'))
  try {
    const repo = join(tmpRoot, 'repo')
    const subDir = join(repo, 'packages', 'sub')
    mkdirSync(subDir, { recursive: true })
    execFileSync('git', ['init', '-b', 'main'], { cwd: repo, stdio: 'pipe' })
    execFileSync('git', ['config', 'user.email', 'test@example.com'], { cwd: repo, stdio: 'pipe' })
    execFileSync('git', ['config', 'user.name', 'Test'], { cwd: repo, stdio: 'pipe' })
    writeFileSync(join(subDir, 'index.ts'), 'export const v = 1;\n')
    execFileSync('git', ['add', '.'], { cwd: repo, stdio: 'pipe' })
    execFileSync('git', ['commit', '-m', 'c1'], { cwd: repo, stdio: 'pipe' })
    const shaA = execFileSync('git', ['rev-parse', 'HEAD'], { cwd: repo, encoding: 'utf8' }).trim()

    // 1. P1-#5: Identical SHA/file/line/rule after repair dispatch MUST increment 1 -> 2 -> 3,
    // and explicit receiptId replay must NOT overwrite newer diagnostics or append duplicate workLog!
    let reportToReturn = makeSyntheticGateReport({
      status: 'fail',
      oxlintStatus: 'fail',
      commitSha: shaA,
      targetPath: subDir,
      checks: [
        {
          id: 'oxlint',
          label: 'Oxlint',
          status: 'fail',
          durationMs: 1,
          summary: '1 err',
          violationCount: 1
        }
      ],
      violations: [
        {
          checkId: 'oxlint',
          severity: 'error',
          file: 'packages/sub/index.ts',
          line: 1,
          column: 1,
          rule: 'r1',
          message: 'same error',
          fixHint: 'fix'
        }
      ],
      totalViolations: 1
    })
    const runner: GateRunner = async (opts) => ({
      report: structuredClone(reportToReturn),
      changedFiles: ['packages/sub/index.ts'],
      diffStat: '1 file',
      repoRoot: repo,
      pinnedBaseSha: shaA,
      isGitRepo: true,
      requireTools: opts.requireTools ?? []
    })

    const { worker: w1, host: host1, sent: sent1, stored: stored1 } = await fixture({}, runner)
    const ids = await draft(w1)
    await w1.request('cognivein.branch.dispatch', ids)

    // Cannot dispatchRepair before gate fails (count === 0)
    await assert.rejects(
      w1.request('cognivein.branch.dispatchRepair', { ...ids, mode: 'strike1_local' }),
      (e: unknown) => errCode(e) === 'conflict'
    )

    // Strike 1
    const s1 = await w1.request('cognivein.branch.runGate', {
      ...ids,
      targetPath: subDir,
      receiptId: 'att-1'
    })
    assert.equal(s1.strikeState.count, 1)
    // At Strike 1: premature strike2_cold_escalate MUST be rejected
    await assert.rejects(
      w1.request('cognivein.branch.dispatchRepair', {
        ...ids,
        mode: 'strike2_cold_escalate',
        escalateBotName: 'Sol6.2'
      }),
      (e: unknown) => errCode(e) === 'conflict'
    )
    // Dispatch Strike-1 repair
    const rep1 = await w1.request('cognivein.branch.dispatchRepair', {
      ...ids,
      mode: 'strike1_local'
    })
    assert.equal(rep1.dispatched, true)

    // Strike 2: IDENTICAL report after repair dispatch (no receiptId needed!) -> increments to 2!
    const s2 = await w1.request('cognivein.branch.runGate', { ...ids, targetPath: subDir })
    assert.equal(s2.strikeState.count, 2)
    assert.equal(s2.strikeState.phase, 'strike_2_escalate')

    // Replaying att-1 must return original Strike-1 operation result while keeping current branch untouched at Strike 2
    const workLogLenBeforeReplay = s2.branch!.workLog!.length
    const replay1 = await w1.request('cognivein.branch.runGate', {
      ...ids,
      targetPath: subDir,
      receiptId: 'att-1'
    })
    assert.equal(replay1.strikeState.count, 1)
    assert.equal(replay1.branch!.strikeState!.count, 2)
    assert.equal(replay1.branch!.workLog!.length, workLogLenBeforeReplay)

    // At Strike 2: sendFollowup with sendToBot=true to author session MUST be rejected; manual note (sendToBot=false) allowed
    await assert.rejects(
      w1.request('cognivein.branch.sendFollowup', {
        ...ids,
        content: 'try again',
        sendToBot: true
      }),
      (e: unknown) => errCode(e) === 'conflict'
    )
    const manualNote = await w1.request('cognivein.branch.sendFollowup', {
      ...ids,
      content: 'human note',
      sendToBot: false
    })
    assert.equal(manualNote.sent, false)

    // Dispatch Strike-2 cold escalate, then identical failure increments to Strike 3 (halted)
    const rep2 = await w1.request('cognivein.branch.dispatchRepair', {
      ...ids,
      mode: 'strike2_cold_escalate',
      escalateBotName: 'Sol6.2'
    })
    assert.equal(rep2.dispatched, true)
    const s3 = await w1.request('cognivein.branch.runGate', { ...ids, targetPath: subDir })
    assert.equal(s3.strikeState.count, 3)
    assert.equal(s3.strikeState.phase, 'strike_3_halted')

    // syncDoc MUST reject any editor attempt to lock or merge a strike_3_halted branch!
    const haltedSb = stored1().sandboxes.find((s) => s.id === ids.sandboxId)!
    const forgedLockDoc = structuredClone(haltedSb)
    forgedLockDoc.updatedAt += 1000
    const forgedBr = forgedLockDoc.branches.find((b) => b.id === ids.branchId)!
    forgedBr.status = 'locked'
    forgedBr.updatedAt += 1000
    forgedBr.decision = {
      conclusion: 'bypassed',
      constraints: [],
      rejectedOptions: [],
      lockedBy: 'editor',
      lockedAt: Date.now(),
      sealHash: 'deadbeef'
    }
    assert.throws(
      () => syncDocument(haltedSb, forgedLockDoc, haltedSb),
      (e: unknown) => errCode(e) === 'STRIKE_3_HALTED'
    )

    // 2. P1-#7: Reset -> Pass with requireTools -> Restart Worker (same storage) -> generateAuditBrief preserves requireTools & rejects path/base mismatch
    await w1.request('cognivein.branch.resetStrike', ids)
    reportToReturn = makeSyntheticGateReport({
      status: 'pass',
      oxlintStatus: 'pass',
      commitSha: shaA,
      baseRef: 'main',
      targetPath: subDir,
      riskLevel: 'high',
      reviewTrack: 'cold_start_blind',
      riskReasons: ['High risk'],
      checks: [
        {
          id: 'oxlint',
          label: 'Oxlint',
          status: 'pass',
          durationMs: 1,
          summary: 'ok',
          violationCount: 0
        }
      ],
      violations: [],
      totalViolations: 0
    })
    await w1.request('cognivein.branch.runGate', {
      ...ids,
      targetPath: subDir,
      baseRef: 'main',
      requireTools: ['oxlint', 'typecheck']
    })

    // Simulate Worker restart reusing the exact persisted storage snapshot
    const persistedAfterRun = structuredClone(host1.data().storage) as Record<string, JsonValue>
    const { worker: wRestarted, sent: sentRestarted } = await fixture(
      { storage: persistedAfterRun },
      runner
    )
    // Advance mock mail counter so new verifier receipt ID differs from prior worker's authorDispatchId ('message-1')
    sentRestarted.push({ botName: 'seed', mode: 'handoff', subject: 's', body: 'b' })
    // Rejects mismatched targetPath/baseRef instead of mixing checks
    await assert.rejects(
      wRestarted.request('cognivein.branch.generateAuditBrief', {
        ...ids,
        baseRef: 'other-branch'
      }),
      (e: unknown) => errCode(e) === 'conflict'
    )
    const briefAfterRestart = await wRestarted.request('cognivein.branch.generateAuditBrief', ids)
    assert.ok(
      briefAfterRestart.auditBrief.mandatoryCommands[0].includes('--require-tool oxlint') &&
        briefAfterRestart.auditBrief.mandatoryCommands[0].includes('--require-tool typecheck'),
      'Restarted worker must preserve persisted requireTools in mandatoryCommands'
    )

    // Dispatch blind verify from subdirectory of worktree -> succeeds while HEAD === shaA
    // Note: Sol6.2 performed Strike-2 rescue on this branch so Carbon serves as the independent blind verifier
    const dispatched = await wRestarted.request('cognivein.branch.dispatchBlindVerify', {
      ...ids,
      verifierBot: 'Carbon'
    })
    assert.equal(dispatched.dispatched, true)
    assert.ok(sentRestarted.length >= 1)

    // Commit a new commit (HEAD drifts from shaA -> shaC) without re-running gate -> recordVerifyVerdict MUST reject!
    writeFileSync(join(subDir, 'index.ts'), 'export const v = 2;\n')
    execFileSync('git', ['add', '.'], { cwd: repo, stdio: 'pipe' })
    execFileSync('git', ['commit', '-m', 'c2 drift'], { cwd: repo, stdio: 'pipe' })
    await assert.rejects(
      wRestarted.request('cognivein.branch.recordVerifyVerdict', {
        ...ids,
        verifierBot: 'Carbon',
        verdict: 'passed',
        summary: 'stale commit verdict',
        verifierDispatchId: dispatched.auditBrief.verifierDispatchId
      }),
      (e: unknown) => errCode(e) === 'VERIFICATION_UNTRUSTED'
    )

    // 3. P1-#6: Zero starter-ID import exemptions via syncDoc & forkFromArchive clears verifier receipts
    const forgedStarter = welcome('neon4').sandboxes[0]
    forgedStarter.id = 'sb_cognivein_starter_01'
    forgedStarter.branches[0].dispatch = {
      mode: 'handoff',
      messageId: 'NOT_SENT',
      dispatchedAt: Date.now()
    }
    forgedStarter.branches[0].auditBrief = {
      generatedAt: Date.now(),
      commitSha: shaA,
      riskLevel: 'high',
      reviewTrack: 'cold_start_blind',
      authorBot: forgedStarter.branches[0].assigneeBot,
      verifierBot: 'Carbon',
      verifierDispatchId: 'FORGED_DISPATCH',
      verifierStatus: 'dispatched',
      briefMarkdown: '# forged',
      mandatoryCommands: []
    }
    const { worker: wFresh } = await fixture()
    const importedStarter = await wFresh.request('cognivein.sandbox.syncDoc', {
      sandbox: forgedStarter
    })
    assert.equal(importedStarter.sandbox.branches[0].auditBrief, undefined)
    assert.equal(importedStarter.sandbox.branches[0].gateReport, undefined)
    assert.equal(importedStarter.sandbox.branches[0].strikeState, undefined)
    assert.equal(importedStarter.sandbox.branches[0].dispatch, undefined)

    // forkFromArchive strips archived gateReport / strikeState / auditBrief / dispatch
    const archivedSource = welcome('neon4').sandboxes[0]
    archivedSource.status = 'archived'
    archivedSource.archive = {
      archivedAt: Date.now(),
      archiveSummary: 'done',
      tags: [],
      stats: {
        mainNodeCount: 1,
        branchCount: 1,
        mergedBranchCount: 0,
        lockedDecisionCount: 0,
        distilledRepliesCount: 0
      }
    }
    archivedSource.branches[0].auditBrief = {
      generatedAt: Date.now(),
      commitSha: shaA,
      riskLevel: 'high',
      reviewTrack: 'cold_start_blind',
      authorBot: 'Sol6.2',
      verifierBot: 'Carbon',
      verifierDispatchId: 'msg_old_archive',
      verifierStatus: 'dispatched',
      briefMarkdown: '# old',
      mandatoryCommands: []
    }
    const forkedFromArch = forkFromArchive(archivedSource, 'Forked Clean')
    assert.equal(forkedFromArch.branches[0].auditBrief, undefined)
    assert.equal(forkedFromArch.branches[0].gateReport, undefined)
    assert.equal(forkedFromArch.branches[0].strikeState, undefined)
    assert.equal(forkedFromArch.branches[0].dispatch, undefined)

    // 4. P1-#5: Capacity-safe dispatchRepair & dispatchBlindVerify MUST NOT send when near 256 KiB
    const nearCapStore = welcome('neon4')
    const capSb = createSandbox({ title: 'Cap', goal: 'Test capacity' })
    nearCapStore.sandboxes.push(capSb)
    nearCapStore.activeSandboxId = capSb.id
    const { worker: wCap, sent: sentCap } = await fixture(
      { storage: { [STORE_KEY]: nearCapStore as unknown as JsonValue } },
      runner
    )
    const capBranch = await wCap.request('cognivein.branch.fork', {
      sandboxId: capSb.id,
      parentMainNodeId: capSb.mainNodes[0].id,
      title: 'Cap Branch',
      question: 'Q',
      assigneeBot: 'Helium'
    })
    const currentRepoHead = execFileSync('git', ['rev-parse', 'HEAD'], {
      cwd: repo,
      encoding: 'utf8'
    }).trim()
    reportToReturn = makeSyntheticGateReport({
      status: 'fail',
      oxlintStatus: 'fail',
      commitSha: currentRepoHead,
      targetPath: subDir,
      checks: [
        {
          id: 'oxlint',
          label: 'Oxlint',
          status: 'fail',
          durationMs: 1,
          summary: 'err',
          violationCount: 1
        }
      ],
      violations: [
        {
          checkId: 'oxlint',
          severity: 'error',
          file: 'a.ts',
          line: 1,
          rule: 'r',
          message: 'm',
          fixHint: 'f'
        }
      ],
      totalViolations: 1
    })
    await wCap.request('cognivein.branch.runGate', {
      sandboxId: capSb.id,
      branchId: capBranch.branch.id,
      targetPath: subDir
    })
    const curState = (await wCap.request('cognivein.state.get', {})).state
    const curBytes = new TextEncoder().encode(JSON.stringify(curState)).length
    const padSize = Math.max(0, 256 * 1024 - curBytes - 200)
    await wCap.request('cognivein.main.addNode', {
      sandboxId: capSb.id,
      kind: 'note',
      title: 'pad',
      summary: 'p'.repeat(padSize)
    })
    const sentBeforeCap = sentCap.length
    await assert.rejects(
      wCap.request('cognivein.branch.dispatchRepair', {
        sandboxId: capSb.id,
        branchId: capBranch.branch.id,
        mode: 'strike1_local'
      }),
      (e: unknown) => errCode(e) === 'too_large'
    )
    assert.equal(
      sentCap.length,
      sentBeforeCap,
      'Capacity overflow MUST reject before calling bridge.send'
    )

    // 5. P1-#8: Non-destructive reply migration & exact final-byte quota check (including updatedAt=1 and openInEditor)
    const legacyStarter = welcome('neon4').sandboxes[0]
    legacyStarter.id = 'sb_cognivein_starter_01'
    const archBranch = legacyStarter.branches.find((b) => b.id === 'b_archive_03')!
    archBranch.workLog = []
    archBranch.artifacts = []
    archBranch.replies = [
      {
        id: 'r_archive_01',
        author: '用户',
        role: 'owner',
        source: 'manual',
        capturedAt: 1000,
        content: 'USER_EDITED_LEGACY_REPLY_MUST_SURVIVE'
      }
    ]
    const migratedStarter = migrateLegacyStarterSandbox(legacyStarter)
    const migratedReply = migratedStarter.branches
      .find((b) => b.id === 'b_archive_03')!
      .replies.find((r) => r.id === 'r_archive_01')!
    assert.equal(
      migratedReply.content,
      'USER_EDITED_LEGACY_REPLY_MUST_SURVIVE',
      'migrateLegacyStarterSandbox MUST NEVER overwrite an existing reply by ID'
    )

    // Near-256 KiB legacy starter with updatedAt=1 stays readable on state.get AND openInEditor succeeds without too_large
    const exactQuotaStore = welcome('neon4')
    exactQuotaStore.updatedAt = 1
    exactQuotaStore.sandboxes[0].id = 'sb_cognivein_starter_01'
    exactQuotaStore.activeSandboxId = 'sb_cognivein_starter_01'
    exactQuotaStore.sandboxes[0].filePath = '/work/cognivein-sb_cognivein_starter_01.cognivein.json'
    for (const b of exactQuotaStore.sandboxes[0].branches) {
      b.workLog = []
      b.artifacts = []
      delete b.gateReport
      delete b.strikeState
      delete b.auditBrief
    }
    const baseLen = new TextEncoder().encode(JSON.stringify(exactQuotaStore)).length
    exactQuotaStore.sandboxes[0].mainNodes[0].summary = 'z'.repeat(
      Math.max(0, 256 * 1024 - baseLen - 1200)
    )
    const { worker: wExact } = await fixture({
      storage: { [STORE_KEY]: exactQuotaStore as unknown as JsonValue }
    })
    const gotExact = await wExact.request('cognivein.state.get', {})
    assert.equal(gotExact.state.activeSandboxId, 'sb_cognivein_starter_01')
    const openExact = await wExact.request('cognivein.sandbox.openInEditor', {
      sandboxId: 'sb_cognivein_starter_01'
    })
    assert.equal(openExact.opened, true)
    assert.equal(sent1.length > 0, true)
  } finally {
    rmSync(tmpRoot, { recursive: true, force: true })
  }
})

test('Round-4 Host P1-#5.2/#5.3/#5.4: persistent receiptId/operation ledger, stale UI conflict, dual-Worker halt race, strike2 dispatch block, merged repair block & critical receipt capacity across restarts', async () => {
  const errCode = (e: unknown) => (e as { code?: string })?.code
  const tmpRoot = mkdtempSync(join(tmpdir(), 'cognivein-r4-p1-5-'))
  try {
    const repo = join(tmpRoot, 'repo')
    mkdirSync(join(repo, 'src'), { recursive: true })
    execFileSync('git', ['init', '-b', 'main'], { cwd: repo, stdio: 'pipe' })
    execFileSync('git', ['config', 'user.email', 'test@example.com'], { cwd: repo, stdio: 'pipe' })
    execFileSync('git', ['config', 'user.name', 'Test'], { cwd: repo, stdio: 'pipe' })
    writeFileSync(join(repo, 'src', 'a.ts'), 'export const x = 1;\n')
    execFileSync('git', ['add', '.'], { cwd: repo, stdio: 'pipe' })
    execFileSync('git', ['commit', '-m', 'init'], { cwd: repo, stdio: 'pipe' })
    const headA = execFileSync('git', ['rev-parse', 'HEAD'], { cwd: repo, encoding: 'utf8' }).trim()

    let runnerCalls = 0
    let mode: 'fail' | 'pass' = 'fail'
    let failCounter = 0
    const runner: GateRunner = async (opts) => {
      runnerCalls += 1
      if (mode === 'pass') {
        return {
          report: makeSyntheticGateReport({
            status: 'pass',
            oxlintStatus: 'pass',
            commitSha: headA,
            targetPath: repo
          }),
          changedFiles: ['src/a.ts'],
          diffStat: '1 file',
          repoRoot: repo,
          pinnedBaseSha: headA,
          isGitRepo: true,
          requireTools: opts.requireTools ?? []
        }
      }
      failCounter += 1
      return {
        report: makeSyntheticGateReport({
          status: 'fail',
          oxlintStatus: 'fail',
          commitSha: headA,
          targetPath: repo,
          checks: [
            {
              id: 'oxlint',
              label: 'Oxlint',
              status: 'fail',
              durationMs: 1,
              summary: `fail-${failCounter}`,
              violationCount: 1
            }
          ],
          violations: [
            {
              checkId: 'oxlint',
              severity: 'error',
              file: 'src/a.ts',
              line: failCounter,
              rule: `r-${failCounter}`,
              message: `msg-${failCounter}`,
              fixHint: 'fix'
            }
          ],
          totalViolations: 1
        }),
        changedFiles: ['src/a.ts'],
        diffStat: '1 file',
        repoRoot: repo,
        pinnedBaseSha: headA,
        isGitRepo: true,
        requireTools: opts.requireTools ?? []
      }
    }

    // 1. P1-#5.2: a/a/b/c/c explicit receiptId replay (including on strike_3_halted) & failed receiptId replay when executor turns pass
    const { worker: w, host, sent } = await fixture({}, runner)
    const ids = await draft(w)
    await w.request('cognivein.branch.dispatch', ids)

    const rA1 = await w.request('cognivein.branch.runGate', {
      ...ids,
      targetPath: repo,
      receiptId: 'a'
    })
    assert.equal(rA1.strikeState.count, 1)
    const checkedAtA = rA1.report.checkedAt
    const workLenA = rA1.branch!.workLog!.length

    // Executor turns pass, but replaying failed receiptId 'a' MUST NOT call gateRunner or reset strike to 0!
    mode = 'pass'
    const callsBeforeReplayA = runnerCalls
    const rA2 = await w.request('cognivein.branch.runGate', {
      ...ids,
      targetPath: repo,
      receiptId: 'a'
    })
    assert.equal(runnerCalls, callsBeforeReplayA, 'Replay of receiptId must not execute gateRunner')
    assert.equal(rA2.strikeState.count, 1, 'Replay of failed receiptId must NOT reset strike to 0')
    assert.equal(rA2.report.checkedAt, checkedAtA)
    assert.equal(rA2.branch!.workLog!.length, workLenA)

    // Switch back to fail: b -> Strike 2, c -> Strike 3 (halted), replay c -> zero workLog growth & unchanged checkedAt!
    mode = 'fail'
    const rB = await w.request('cognivein.branch.runGate', {
      ...ids,
      targetPath: repo,
      receiptId: 'b'
    })
    assert.equal(rB.strikeState.count, 2)
    // At Strike 2, ordinary branch.dispatch (even with customBrief on an undispatched branch) MUST be blocked!
    const ids2 = await draft(w)
    await w.request('cognivein.branch.runGate', { ...ids2, targetPath: repo, receiptId: 'x1' })
    await w.request('cognivein.branch.runGate', { ...ids2, targetPath: repo, receiptId: 'x2' })
    const sentBeforeS2Dispatch = sent.length
    await assert.rejects(
      w.request('cognivein.branch.dispatch', { ...ids2, customBrief: 'try sneaking to author' }),
      (e: unknown) => errCode(e) === 'conflict'
    )
    assert.equal(sent.length, sentBeforeS2Dispatch)

    // Repeat Strike-2 repair 3 times including a Worker restart -> strictly ONE bridge.send!
    const sentBeforeRepair3 = sent.length
    const repFirst = await w.request('cognivein.branch.dispatchRepair', {
      ...ids,
      mode: 'strike2_cold_escalate',
      escalateBotName: 'Sol6.2',
      expectedCheckedAt: rB.report.checkedAt,
      expectedCommitSha: headA,
      expectedStage: 'strike_2_escalate'
    })
    assert.equal(repFirst.dispatched, true)
    assert.equal(sent.length, sentBeforeRepair3 + 1)
    const repSecond = await w.request('cognivein.branch.dispatchRepair', {
      ...ids,
      mode: 'strike2_cold_escalate',
      escalateBotName: 'Sol6.2'
    })
    assert.equal(repSecond.dispatched, true)
    assert.equal(sent.length, sentBeforeRepair3 + 1, 'Same-worker repeat must not re-send')

    const restartedStorage = structuredClone(host.data().storage) as Record<string, JsonValue>
    const { worker: wRepRestart, sent: sentRepRestart } = await fixture(
      { storage: restartedStorage },
      runner
    )
    const repThird = await wRepRestart.request('cognivein.branch.dispatchRepair', {
      ...ids,
      mode: 'strike2_cold_escalate',
      escalateBotName: 'Sol6.2'
    })
    assert.equal(repThird.dispatched, true)
    assert.equal(
      sentRepRestart.length,
      0,
      'Restarted worker repeating same stage repair MUST NOT trigger a second bridge.send'
    )

    // Stale UI expectedCheckedAt (A vs B) MUST be rejected with conflict and zero sends!
    await assert.rejects(
      w.request('cognivein.branch.dispatchRepair', {
        ...ids,
        mode: 'strike2_cold_escalate',
        escalateBotName: 'Sol6.2',
        expectedCheckedAt: checkedAtA
      }),
      (e: unknown) => errCode(e) === 'conflict'
    )

    // c -> Strike 3 (halted); replay c -> NO extra workLog and NO checkedAt rewrite!
    const rC1 = await w.request('cognivein.branch.runGate', {
      ...ids,
      targetPath: repo,
      receiptId: 'c'
    })
    assert.equal(rC1.strikeState.count, 3)
    assert.equal(rC1.strikeState.phase, 'strike_3_halted')
    const checkedAtC = rC1.report.checkedAt
    const workLenC = rC1.branch!.workLog!.length
    const callsBeforeReplayC = runnerCalls
    const rC2 = await w.request('cognivein.branch.runGate', {
      ...ids,
      targetPath: repo,
      receiptId: 'c'
    })
    assert.equal(runnerCalls, callsBeforeReplayC)
    assert.equal(rC2.strikeState.count, 3)
    assert.equal(rC2.report.checkedAt, checkedAtC, 'Replay c on halted must not rewrite checkedAt')
    assert.equal(rC2.branch!.workLog!.length, workLenC, 'Replay c on halted must not add workLog')

    // Passing receiptId replay is also strictly idempotent (zero extra workLog / checkedAt change)
    await w.request('cognivein.branch.resetStrike', ids)
    mode = 'pass'
    const rP1 = await w.request('cognivein.branch.runGate', {
      ...ids,
      targetPath: repo,
      receiptId: 'p1'
    })
    const callsBeforeReplayP = runnerCalls
    const rP2 = await w.request('cognivein.branch.runGate', {
      ...ids,
      targetPath: repo,
      receiptId: 'p1'
    })
    assert.equal(runnerCalls, callsBeforeReplayP)
    assert.equal(rP2.report.checkedAt, rP1.report.checkedAt)
    assert.equal(rP2.branch!.workLog!.length, rP1.branch!.workLog!.length)

    // Merged failed branch MUST reject dispatchRepair with conflict
    const mergedIds = await draft(w)
    mode = 'fail'
    await w.request('cognivein.branch.runGate', { ...mergedIds, targetPath: repo })
    await w.request('cognivein.branch.lock', { ...mergedIds, ...lock })
    await w.request('cognivein.branch.merge', { ...mergedIds, deliverToMain: false })
    await assert.rejects(
      w.request('cognivein.branch.dispatchRepair', { ...mergedIds, mode: 'strike1_local' }),
      (e: unknown) => errCode(e) === 'conflict'
    )

    // 2. P1-#5.3 Dual-Worker concurrent race: Worker A awaits bridge.list while Worker B triggers Strike 3 on shared storage -> Worker A aborts with STRIKE_3_HALTED and ZERO sends!
    const sharedHost = hostFor()
    const sentDualA: Mail[] = []
    const sentDualB: Mail[] = []
    let releaseListA!: () => void
    let listAStarted!: () => void
    const listAStartedPromise = new Promise<void>((r) => {
      listAStarted = r
    })
    const listAGate = new Promise<void>((r) => {
      releaseListA = r
    })
    const bridgeA: BotBridge = {
      list: async () => {
        listAStarted()
        await listAGate
        return [bot, verifierBot]
      },
      chats: async () => [sampleChat],
      send: async (m) => {
        sentDualA.push(m)
        return { messageId: `dual-a-${sentDualA.length}`, chatId: sampleChat.chatId }
      }
    }
    const bridgeB: BotBridge = {
      list: async () => [bot, verifierBot],
      chats: async () => [sampleChat],
      send: async (m) => {
        sentDualB.push(m)
        return { messageId: `dual-b-${sentDualB.length}`, chatId: sampleChat.chatId }
      }
    }
    const dualA = await mountWorker(
      { default: (loft) => registerWorker(loft, bridgeA, async () => '/work/x.json', runner) },
      { host: sharedHost, commands, events }
    )
    const dualB = await mountWorker(
      { default: (loft) => registerWorker(loft, bridgeB, async () => '/work/x.json', runner) },
      { host: sharedHost, commands, events }
    )
    const dualIds = await draft(dualB)
    mode = 'fail'
    await dualB.request('cognivein.branch.runGate', { ...dualIds, targetPath: repo })
    await dualB.request('cognivein.branch.runGate', { ...dualIds, targetPath: repo })
    // Worker A starts strike2_cold_escalate (without escalateBotName -> pauses inside bridgeA.list())
    const racePromise = dualA.request('cognivein.branch.dispatchRepair', {
      ...dualIds,
      mode: 'strike2_cold_escalate'
    })
    await listAStartedPromise
    // Meanwhile Worker B triggers Strike 3 (strike_3_halted) on the exact same shared storage!
    const dualS3 = await dualB.request('cognivein.branch.runGate', { ...dualIds, targetPath: repo })
    assert.equal(dualS3.strikeState.phase, 'strike_3_halted')
    releaseListA()
    await assert.rejects(racePromise, (e: unknown) => errCode(e) === 'STRIKE_3_HALTED')
    assert.equal(
      sentDualA.length,
      0,
      'Dual-Worker race MUST reload storage and abort BEFORE calling bridge.send'
    )
    await dualA.deactivate()
    await dualB.deactivate()

    // 3. P1-#5.4 Critical capacity with 80-byte receipt & >128-byte receipt across Worker restart -> ZERO double send!
    const capHost = hostFor()
    const capSent: Mail[] = []
    let nextReceipt = 'r'.repeat(80)
    const capBridge: BotBridge = {
      list: async () => [bot, verifierBot],
      chats: async () => [sampleChat],
      send: async (m) => {
        capSent.push(m)
        return { messageId: nextReceipt, chatId: sampleChat.chatId }
      }
    }
    const wCap1 = await mountWorker(
      { default: (loft) => registerWorker(loft, capBridge, async () => '/work/cap.json', runner) },
      { host: capHost, commands, events }
    )
    const capIds = await draft(wCap1)
    mode = 'fail'
    await wCap1.request('cognivein.branch.runGate', { ...capIds, targetPath: repo })
    // 80-byte receipt <= MAX_RECEIPT_ID_BYTES (128) succeeds cleanly when capacity allows 128-byte budget
    assert.equal(MAX_RECEIPT_ID_BYTES, 128)
    const ok80 = await wCap1.request('cognivein.branch.dispatchRepair', {
      ...capIds,
      mode: 'strike1_local'
    })
    assert.equal(ok80.dispatched, true)
    assert.equal(capSent.length, 1)

    // Oversized >128-byte receipt keeps durable `pending` reservation so restart retry refuses to double-send!
    await wCap1.request('cognivein.branch.runGate', { ...capIds, targetPath: repo })
    nextReceipt = 'oversized_' + 'x'.repeat(160)
    await assert.rejects(
      wCap1.request('cognivein.branch.dispatchRepair', {
        ...capIds,
        mode: 'strike2_cold_escalate',
        escalateBotName: 'Sol6.2'
      }),
      (e: unknown) => errCode(e) === 'too_large'
    )
    assert.equal(capSent.length, 2)
    await wCap1.deactivate()

    // Restart Worker with the exact same storage and retry -> sees durable `pending`, rejects with conflict, ZERO additional send!
    const wCap2 = await mountWorker(
      { default: (loft) => registerWorker(loft, capBridge, async () => '/work/cap.json', runner) },
      { host: capHost, commands, events }
    )
    nextReceipt = 'short_after_restart'
    await assert.rejects(
      wCap2.request('cognivein.branch.dispatchRepair', {
        ...capIds,
        mode: 'strike2_cold_escalate',
        escalateBotName: 'Sol6.2'
      }),
      (e: unknown) => errCode(e) === 'conflict'
    )
    assert.equal(
      capSent.length,
      2,
      'Restart retry after pending long-receipt failure MUST NEVER fire a second bridge.send'
    )
    await wCap2.deactivate()
  } finally {
    rmSync(tmpRoot, { recursive: true, force: true })
  }
})

test('Round-4 Host P1-#6.1/#6.2/#7.1/#7.2 & P2: legacy NOT_SENT rejection, verifier reply & author provenance, implicit-gate persistence, same-SHA diffFingerprint, two-key split, workspace rebind, deleted subdir, write-window drift & UTF-8 bounded GATE_META_KEY', async () => {
  const errCode = (e: unknown) => (e as { code?: string })?.code
  const tmpRoot = mkdtempSync(join(tmpdir(), 'cognivein-r4-p1-67-'))
  try {
    const repoA = join(tmpRoot, 'repoA')
    const subA = join(repoA, 'packages', 'sub')
    const repoC = join(tmpRoot, 'repoC')
    mkdirSync(subA, { recursive: true })
    mkdirSync(join(repoC, 'src'), { recursive: true })
    for (const [dir, file, text] of [
      [repoA, 'packages/sub/a.ts', 'export const a = 1;\n'],
      [repoC, 'src/c.ts', 'export const c = 1;\n']
    ] as const) {
      execFileSync('git', ['init', '-b', 'main'], { cwd: dir, stdio: 'pipe' })
      execFileSync('git', ['config', 'user.email', 'test@example.com'], { cwd: dir, stdio: 'pipe' })
      execFileSync('git', ['config', 'user.name', 'Test'], { cwd: dir, stdio: 'pipe' })
      writeFileSync(join(dir, file), text)
      execFileSync('git', ['add', '.'], { cwd: dir, stdio: 'pipe' })
      execFileSync('git', ['commit', '-m', 'init'], { cwd: dir, stdio: 'pipe' })
    }
    const shaA = execFileSync('git', ['rev-parse', 'HEAD'], { cwd: repoA, encoding: 'utf8' }).trim()

    // 1. P1-#6.1: Legacy upgraded storage with verifierDispatchId='NOT_SENT' & NO GATE_META_KEY MUST reject with VERIFICATION_UNTRUSTED!
    const legacyStore = welcome('neon4')
    const legacySb = legacyStore.sandboxes[0]
    const legacyBr = legacySb.branches.find((b) => b.id === 'b_archive_03')!
    legacyBr.workspacePath = subA
    legacyBr.dispatch = {
      mode: 'handoff',
      messageId: 'legacy_author_msg',
      chatId: 'c1',
      dispatchedAt: Date.now() - 1000
    }
    legacyBr.gateReport = makeSyntheticGateReport({
      status: 'pass',
      commitSha: shaA,
      targetPath: subA
    })
    legacyBr.auditBrief = {
      generatedAt: Date.now() - 500,
      commitSha: shaA,
      baseRef: 'main',
      riskLevel: 'high',
      reviewTrack: 'cold_start_blind',
      authorBot: legacyBr.assigneeBot,
      authorDispatchId: 'legacy_author_msg',
      verifierBot: 'Sol6.2',
      verifierDispatchId: 'NOT_SENT',
      verifierStatus: 'dispatched',
      briefMarkdown: '# legacy',
      mandatoryCommands: []
    }
    const { worker: wLegacy } = await fixture({
      storage: { [STORE_KEY]: legacyStore as unknown as JsonValue }
    })
    await assert.rejects(
      wLegacy.request('cognivein.branch.recordVerifyVerdict', {
        sandboxId: legacySb.id,
        branchId: legacyBr.id,
        verifierBot: 'Sol6.2',
        verdict: 'passed',
        summary: 'trying to sign legacy NOT_SENT',
        verifierDispatchId: 'NOT_SENT'
      }),
      (e: unknown) => errCode(e) === 'VERIFICATION_UNTRUSTED'
    )

    // 2. P1-#6.2 & #7.1: Implicit-gate failure persists & blocks blind verify; zero verifier reply blocks `passed`; author followup invalidates brief; same-SHA added file invalidates brief & verdict!
    let syntheticStatus: 'pass' | 'fail' = 'fail'
    let syntheticFiles = ['packages/sub/a.ts']
    const runner: GateRunner = async (opts) => ({
      report: makeSyntheticGateReport({
        status: syntheticStatus,
        oxlintStatus: syntheticStatus === 'pass' ? 'pass' : 'fail',
        commitSha: shaA,
        targetPath: opts.targetPath,
        changedFilesCount: syntheticFiles.length,
        checks: [
          {
            id: 'typecheck',
            label: 'TypeScript',
            status: syntheticStatus === 'pass' ? 'pass' : 'fail',
            durationMs: 5,
            summary: syntheticStatus === 'pass' ? 'ok' : 'tsc exit 2',
            violationCount: syntheticStatus === 'pass' ? 0 : 1
          }
        ],
        violations:
          syntheticStatus === 'pass'
            ? []
            : [
                {
                  checkId: 'typecheck',
                  severity: 'error',
                  file: 'packages/sub/a.ts',
                  line: 1,
                  rule: 'TS2322',
                  message: 'type mismatch',
                  fixHint: 'fix type'
                }
              ],
        totalViolations: syntheticStatus === 'pass' ? 0 : 1
      }),
      changedFiles: [...syntheticFiles],
      diffStat: '1 file',
      repoRoot: repoA,
      pinnedBaseSha: shaA,
      isGitRepo: true,
      requireTools: opts.requireTools ?? []
    })

    let verifierHasReply = false
    const host = hostFor()
    const sent: Mail[] = []
    const bridge: BotBridge = {
      list: async () => [bot, verifierBot],
      chats: async (botName) => {
        if (botName === 'Sol6.2') {
          return verifierHasReply
            ? [
                {
                  chatId: 'c_verify_1',
                  title: 'verify',
                  activeAgo: '刚刚',
                  lastReply: 'VERDICT: PASSED\n独立复核通过，所有必跑命令均通过，确认无回归。'
                }
              ]
            : [{ chatId: 'c_verify_1', title: 'verify', activeAgo: '刚刚' }]
        }
        return [sampleChat]
      },
      send: async (m) => {
        sent.push(m)
        return {
          messageId: `msg-${sent.length}`,
          chatId: m.botName === 'Sol6.2' ? 'c_verify_1' : sampleChat.chatId
        }
      }
    }
    const w = await mountWorker(
      { default: (loft) => registerWorker(loft, bridge, async () => '/work/x.json', runner) },
      { host, commands, events }
    )
    const ids = await draft(w)
    await w.request('cognivein.branch.dispatch', ids)
    // Bind workspacePath to subA via syncDoc
    const sb0 = (await w.request('cognivein.state.get', {})).state.sandboxes.find(
      (s) => s.id === ids.sandboxId
    )!
    const sbWithWs = structuredClone(sb0)
    sbWithWs.branches.find((b) => b.id === ids.branchId)!.workspacePath = subA
    sbWithWs.branches.find((b) => b.id === ids.branchId)!.updatedAt += 10
    sbWithWs.updatedAt += 10
    await w.request('cognivein.sandbox.syncDoc', { sandbox: sbWithWs })

    // Implicit-gate bypass attempt: call dispatchBlindVerify without prior runGate when tsc fails!
    const sentBeforeImplicit = sent.length
    await assert.rejects(
      w.request('cognivein.branch.dispatchBlindVerify', { ...ids, verifierBot: 'Sol6.2' }),
      (e: unknown) => errCode(e) === 'conflict'
    )
    assert.equal(sent.length, sentBeforeImplicit, 'Failed implicit gate MUST NOT send blind verify')
    const afterImplicit = (await w.request('cognivein.state.get', {})).state.sandboxes
      .find((s) => s.id === ids.sandboxId)!
      .branches.find((b) => b.id === ids.branchId)!
    assert.equal(afterImplicit.gateReport?.status, 'fail', 'Failed implicit gate MUST persist')
    assert.equal(afterImplicit.auditBrief, undefined)

    // Now gate passes -> dispatchBlindVerify succeeds
    syntheticStatus = 'pass'
    await w.request('cognivein.branch.runGate', { ...ids, targetPath: subA })
    const disp1 = await w.request('cognivein.branch.dispatchBlindVerify', {
      ...ids,
      verifierBot: 'Sol6.2'
    })
    assert.equal(disp1.dispatched, true)

    // Zero verifier reply -> `passed` sign-off MUST be rejected with VERIFICATION_UNTRUSTED!
    verifierHasReply = false
    await assert.rejects(
      w.request('cognivein.branch.recordVerifyVerdict', {
        ...ids,
        verifierBot: 'Sol6.2',
        verdict: 'passed',
        summary: 'no reply yet',
        verifierDispatchId: disp1.auditBrief.verifierDispatchId
      }),
      (e: unknown) => errCode(e) === 'VERIFICATION_UNTRUSTED'
    )

    // Adding untracked file other.ts at SAME HEAD SHA -> invalidates brief & blocks verdict!
    verifierHasReply = true
    const otherFile = join(subA, 'other.ts')
    writeFileSync(otherFile, 'export const sneaky = true;\n')
    await assert.rejects(
      w.request('cognivein.branch.recordVerifyVerdict', {
        ...ids,
        verifierBot: 'Sol6.2',
        verdict: 'passed',
        summary: 'same sha added file',
        verifierDispatchId: disp1.auditBrief.verifierDispatchId
      }),
      (e: unknown) => errCode(e) === 'VERIFICATION_UNTRUSTED'
    )
    rmSync(otherFile, { force: true })

    // Re-run gate cleanly -> dispatchBlindVerify -> author sendFollowup changes authorDispatchId -> old brief invalidated!
    await w.request('cognivein.branch.runGate', { ...ids, targetPath: subA })
    const disp2 = await w.request('cognivein.branch.dispatchBlindVerify', {
      ...ids,
      verifierBot: 'Sol6.2'
    })
    await w.request('cognivein.branch.sendFollowup', {
      ...ids,
      content: 'Author follow-up updates dispatch.messageId',
      sendToBot: true
    })
    await assert.rejects(
      w.request('cognivein.branch.recordVerifyVerdict', {
        ...ids,
        verifierBot: 'Sol6.2',
        verdict: 'passed',
        summary: 'after author followup',
        verifierDispatchId: disp2.auditBrief.verifierDispatchId
      }),
      (e: unknown) => errCode(e) === 'VERIFICATION_UNTRUSTED'
    )

    // Re-run gate cleanly -> dispatchBlindVerify -> test write-window HEAD drift during final storage.get BEFORE storage.set!
    await w.request('cognivein.branch.runGate', { ...ids, targetPath: subA })
    const disp3 = await w.request('cognivein.branch.dispatchBlindVerify', {
      ...ids,
      verifierBot: 'Sol6.2'
    })
    // Simulate HEAD flipping from shaA -> shaB right when final storage.get runs inside save()!
    let flipOnFinalRead = true
    let getCount = 0
    const rawStorage = host.data().storage
    const origHost = host
    const wDriftHost = hostFor({
      storage: structuredClone(rawStorage) as Record<string, JsonValue>
    })
    const wDrift = await mountWorker(
      {
        default: (loft) => {
          const origGet = loft.storage.get.bind(loft.storage)
          const wrappedLoft = {
            ...loft,
            storage: {
              ...loft.storage,
              get: async (key: string) => {
                const val = await origGet(key)
                if (key === STORE_KEY && flipOnFinalRead) {
                  getCount += 1
                  // 1st STORE_KEY read is at run() entry; 2nd STORE_KEY read is inside save() right before storage.set!
                  if (getCount === 2) {
                    flipOnFinalRead = false
                    writeFileSync(join(subA, 'a.ts'), 'export const a = 999;\n')
                    execFileSync('git', ['add', '.'], { cwd: repoA, stdio: 'pipe' })
                    execFileSync('git', ['commit', '-m', 'write-window drift'], {
                      cwd: repoA,
                      stdio: 'pipe'
                    })
                  }
                }
                return val
              }
            }
          }
          return registerWorker(wrappedLoft, bridge, async () => '/work/d.json', runner)
        }
      },
      { host: wDriftHost, commands, events }
    )
    await assert.rejects(
      wDrift.request('cognivein.branch.recordVerifyVerdict', {
        ...ids,
        verifierBot: 'Sol6.2',
        verdict: 'passed',
        summary: 'must catch write-window drift',
        verifierDispatchId: disp3.auditBrief.verifierDispatchId
      }),
      (e: unknown) => errCode(e) === 'VERIFICATION_UNTRUSTED'
    )
    const afterDriftStore = wDriftHost.data().storage[STORE_KEY] as CogniVeinStoreState
    const afterDriftBr = afterDriftStore.sandboxes
      .find((s) => s.id === ids.sandboxId)!
      .branches.find((b) => b.id === ids.branchId)!
    assert.notEqual(
      afterDriftBr.auditBrief?.verifierStatus,
      'passed',
      'Write-window HEAD drift MUST NEVER persist passed'
    )
    await wDrift.deactivate()
    // Reset repoA back to shaA for remaining checks
    execFileSync('git', ['reset', '--hard', shaA], { cwd: repoA, stdio: 'pipe' })

    // 3. P1-#7.2: Workspace rebind via syncDoc clears gateReport, auditBrief & GATE_META_KEY!
    await w.request('cognivein.branch.runGate', { ...ids, targetPath: subA })
    const sbBeforeRebind = (await w.request('cognivein.state.get', {})).state.sandboxes.find(
      (s) => s.id === ids.sandboxId
    )!
    const sbRebound = structuredClone(sbBeforeRebind)
    const brRebound = sbRebound.branches.find((b) => b.id === ids.branchId)!
    brRebound.workspacePath = repoC
    brRebound.updatedAt += 100
    sbRebound.updatedAt += 100
    const reboundRes = await w.request('cognivein.sandbox.syncDoc', { sandbox: sbRebound })
    const reboundBr = reboundRes.sandbox.branches.find((b) => b.id === ids.branchId)!
    assert.equal(reboundBr.gateReport, undefined, 'Rebinding workspacePath MUST clear gateReport')
    assert.equal(reboundBr.auditBrief, undefined, 'Rebinding workspacePath MUST clear auditBrief')
    const metaAfterRebind = origHost.data().storage[GATE_META_KEY] as {
      branches?: Record<string, unknown>
    }
    assert.equal(
      metaAfterRebind?.branches?.[`${ids.sandboxId}/${ids.branchId}`],
      undefined,
      'Rebinding workspacePath MUST clear GATE_META_KEY snapshot'
    )

    // 4. P1-#7.2: Deleting target subdir while parent repoA still exists MUST reject dispatchBlindVerify & verdict!
    await w.request('cognivein.branch.runGate', { ...ids, targetPath: subA })
    await w.request('cognivein.branch.generateAuditBrief', ids)
    rmSync(subA, { recursive: true, force: true })
    await assert.rejects(
      w.request('cognivein.branch.dispatchBlindVerify', { ...ids, verifierBot: 'Sol6.2' }),
      (e: unknown) => errCode(e) === 'conflict'
    )

    // 5. P2: 500x570-char paths stay cleanly under GATE_META_KEY byte budget & 900 long paths report exact omitted count (893) in AUDIT_INDEX.md!
    mkdirSync(subA, { recursive: true })
    execFileSync('git', ['checkout', '--', '.'], { cwd: repoA, stdio: 'pipe' })
    const seg = 'd'.repeat(185)
    syntheticFiles = Array.from({ length: 500 }, (_, i) => `${seg}/${seg}/${seg}/f_${i}.ts`)
    await w.request('cognivein.branch.runGate', { ...ids, targetPath: subA })
    const meta500Bytes = new TextEncoder().encode(
      JSON.stringify(origHost.data().storage[GATE_META_KEY])
    ).length
    assert.ok(
      meta500Bytes <= 200 * 1024,
      `GATE_META_KEY with 500x570-char paths (${meta500Bytes}B) must stay well under 256 KiB`
    )

    syntheticFiles = Array.from(
      { length: 900 },
      (_, i) => `packages/long-mod-${seg.slice(0, 60)}/file_${i}.ts`
    )
    await w.request('cognivein.branch.runGate', { ...ids, targetPath: subA })
    const brief900 = await w.request('cognivein.branch.generateAuditBrief', ids)
    const listedBullets = (
      brief900.auditBrief.briefMarkdown
        .split('## Changed Files')[1]
        ?.split('## 0-Token Gate Summary')[0]
        ?.match(/^- `packages\//gm) ?? []
    ).length
    const expectedOmitted = 900 - listedBullets
    assert.ok(
      brief900.auditBrief.briefMarkdown.includes(String(expectedOmitted)) ||
        brief900.auditBrief.briefMarkdown.includes('900 changed files'),
      `AUDIT_INDEX.md must report exact true omitted count (${expectedOmitted} out of 900), got:\n${brief900.auditBrief.briefMarkdown.slice(0, 800)}`
    )
    assert.ok(
      new TextEncoder().encode(brief900.auditBrief.briefMarkdown).length <= AUDIT_BRIEF_MAX_BYTES
    )

    // 501 short paths: all 501 stored in GATE_META_KEY without 500-item truncation loss!
    syntheticFiles = Array.from({ length: 501 }, (_, i) => `src/f${i}.ts`)
    await w.request('cognivein.branch.runGate', { ...ids, targetPath: subA })
    const meta501 = origHost.data().storage[GATE_META_KEY] as {
      branches: Record<string, { changedFiles: string[]; totalChangedFilesCount: number }>
    }
    const snap501 = meta501.branches[`${ids.sandboxId}/${ids.branchId}`]
    assert.equal(snap501.totalChangedFilesCount, 501)
    assert.equal(snap501.changedFiles.length, 501)

    await w.deactivate()
  } finally {
    rmSync(tmpRoot, { recursive: true, force: true })
  }
})

test('Round-5 Host P1-#6.1/#6.2: strict verdict parsing, zero-reply changes_requested rejection, legacy NOT_AUTHOR & welcome demo provenance block, Strike-2 rescuer exclusion & legacy unverified display flag', async () => {
  const errCode = (e: unknown) => (e as { code?: string })?.code

  // Unit tests for strict standalone parseReviewerVerdict
  assert.equal(parseReviewerVerdict('changes_requested'), 'changes_requested')
  assert.equal(
    parseReviewerVerdict('VERDICT: CHANGES_REQUESTED\nMissing guard on edge case.'),
    'changes_requested'
  )
  assert.equal(parseReviewerVerdict('裁决：需要修改'), 'changes_requested')
  assert.equal(parseReviewerVerdict('审核结论：退回'), 'changes_requested')
  assert.equal(parseReviewerVerdict('Did not pass audit checks'), null)
  assert.equal(parseReviewerVerdict('Checking now, no verdict yet.'), null)
  assert.equal(parseReviewerVerdict('正在复核，稍后回复'), null)
  assert.equal(parseReviewerVerdict('   '), null)
  assert.equal(parseReviewerVerdict('PASS / READY_TO_MERGE'), 'passed')
  assert.equal(parseReviewerVerdict('VERDICT: PASSED\nAll checks green.'), 'passed')
  assert.equal(parseReviewerVerdict('裁决：盲审通过'), 'passed')

  const tmpRepo = mkdtempSync(join(tmpdir(), 'cognivein-r5-6162-'))
  try {
    execFileSync('git', ['init', '-b', 'main'], { cwd: tmpRepo, stdio: 'pipe' })
    execFileSync('git', ['config', 'user.email', 'test@example.com'], {
      cwd: tmpRepo,
      stdio: 'pipe'
    })
    execFileSync('git', ['config', 'user.name', 'Test'], { cwd: tmpRepo, stdio: 'pipe' })
    writeFileSync(join(tmpRepo, 'a.ts'), 'export const a = 1;\n')
    execFileSync('git', ['add', '.'], { cwd: tmpRepo, stdio: 'pipe' })
    execFileSync('git', ['commit', '-m', 'init'], { cwd: tmpRepo, stdio: 'pipe' })
    const headSha = execFileSync('git', ['rev-parse', 'HEAD'], {
      cwd: tmpRepo,
      encoding: 'utf8'
    }).trim()

    let reviewerReply: string | undefined = undefined
    const sent: Mail[] = []
    const bridge: BotBridge = {
      list: async () => [bot, verifierBot, thirdVerifierBot],
      chats: async (botName) => {
        if (botName === 'Sol6.2' || botName === 'Carbon') {
          return [
            {
              chatId: 'c_rev_1',
              title: 'verify',
              activeAgo: '刚刚',
              ...(reviewerReply !== undefined ? { lastReply: reviewerReply } : {})
            }
          ]
        }
        return [sampleChat]
      },
      send: async (m) => {
        sent.push(m)
        return {
          messageId: `r5-msg-${sent.length}`,
          chatId: m.botName === 'Sol6.2' || m.botName === 'Carbon' ? 'c_rev_1' : sampleChat.chatId
        }
      }
    }
    const runner: GateRunner = async (opts) => ({
      report: makeSyntheticGateReport({
        status: 'pass',
        oxlintStatus: 'pass',
        commitSha: headSha,
        targetPath: opts.targetPath
      }),
      changedFiles: ['a.ts'],
      diffStat: '1 file',
      repoRoot: tmpRepo,
      pinnedBaseSha: headSha,
      isGitRepo: true,
      requireTools: opts.requireTools ?? []
    })

    // 1. Welcome starter b_archive_03 (msg_welcome_archive_03) & legacy NOT_AUTHOR MUST be rejected on dispatchBlindVerify!
    const legacyStore = welcome('neon4')
    const starterSb = legacyStore.sandboxes[0]
    const archiveBr = starterSb.branches.find((b) => b.id === 'b_archive_03')!
    assert.equal(archiveBr.dispatch?.messageId, 'msg_welcome_archive_03')
    const importedSb = createSandbox({ title: 'Legacy Imported', goal: 'Old 0.2.1 store' })
    const legacyBr = structuredClone(starterSb.branches[0])
    legacyBr.id = 'b_legacy_not_author'
    legacyBr.parentMainNodeId = importedSb.mainNodes[0].id
    legacyBr.assigneeBot = 'Helium'
    legacyBr.status = 'discussing'
    delete legacyBr.decision
    delete legacyBr.mergedMainNodeId
    legacyBr.dispatch = {
      mode: 'handoff',
      messageId: 'NOT_AUTHOR',
      chatId: 'c_old',
      dispatchedAt: Date.now() - 5000
    }
    legacyBr.auditBrief = {
      generatedAt: Date.now() - 1000,
      commitSha: headSha,
      riskLevel: 'high',
      reviewTrack: 'cold_start_blind',
      authorBot: 'Helium',
      authorDispatchId: 'NOT_AUTHOR',
      verifierBot: 'Sol6.2',
      verifierDispatchId: 'OLD_VERIFY',
      verifierStatus: 'passed',
      briefMarkdown: '# old passed',
      mandatoryCommands: []
    }
    importedSb.branches = [legacyBr]
    legacyStore.sandboxes.push(importedSb)

    const host = hostFor({ storage: { [STORE_KEY]: legacyStore as unknown as JsonValue } })
    const w = await mountWorker(
      { default: (loft) => registerWorker(loft, bridge, async () => '/work/x.json', runner) },
      { host, commands, events }
    )

    // state.get MUST tag legacy passed record without GATE_META_KEY as verifiedAuditBranches[key] === false!
    const stateRes = await w.request('cognivein.state.get', {})
    assert.equal(
      stateRes.verifiedAuditBranches?.[`${importedSb.id}/${legacyBr.id}`],
      false,
      'Legacy passed record lacking GATE_META_KEY must be marked unverified (false) in state.get'
    )

    // Welcome demo b_archive_03 with msg_welcome_archive_03 -> runGate passes, but dispatchBlindVerify MUST reject!
    await w.request('cognivein.branch.runGate', {
      sandboxId: starterSb.id,
      branchId: archiveBr.id,
      targetPath: tmpRepo
    })
    await assert.rejects(
      w.request('cognivein.branch.dispatchBlindVerify', {
        sandboxId: starterSb.id,
        branchId: archiveBr.id,
        verifierBot: 'Sol6.2'
      }),
      (e: unknown) => errCode(e) === 'VERIFICATION_UNTRUSTED'
    )

    // Legacy NOT_AUTHOR -> runGate passes, but dispatchBlindVerify MUST reject!
    await w.request('cognivein.branch.runGate', {
      sandboxId: importedSb.id,
      branchId: legacyBr.id,
      targetPath: tmpRepo
    })
    await assert.rejects(
      w.request('cognivein.branch.dispatchBlindVerify', {
        sandboxId: importedSb.id,
        branchId: legacyBr.id,
        verifierBot: 'Sol6.2'
      }),
      (e: unknown) => errCode(e) === 'VERIFICATION_UNTRUSTED'
    )

    // Fresh branch without author dispatch -> dispatchBlindVerify rejects immediately BEFORE sending!
    const freshIds = await draft(w)
    await w.request('cognivein.branch.runGate', { ...freshIds, targetPath: tmpRepo })
    const sentBeforeNoAuthor = sent.length
    await assert.rejects(
      w.request('cognivein.branch.dispatchBlindVerify', { ...freshIds, verifierBot: 'Sol6.2' }),
      (e: unknown) => errCode(e) === 'VERIFICATION_UNTRUSTED'
    )
    assert.equal(sent.length, sentBeforeNoAuthor)

    // 2. Genuine host-issued author dispatch -> dispatchBlindVerify succeeds -> test strict reviewer reply parsing!
    await w.request('cognivein.branch.dispatch', freshIds)
    await w.request('cognivein.branch.runGate', { ...freshIds, targetPath: tmpRepo })
    const disp = await w.request('cognivein.branch.dispatchBlindVerify', {
      ...freshIds,
      verifierBot: 'Sol6.2'
    })
    assert.equal(disp.dispatched, true)
    const verifyId = disp.auditBrief.verifierDispatchId!

    // Zero replies -> BOTH `passed` AND `changes_requested` MUST be rejected with VERIFICATION_UNTRUSTED!
    reviewerReply = undefined
    await assert.rejects(
      w.request('cognivein.branch.recordVerifyVerdict', {
        ...freshIds,
        verifierBot: 'Sol6.2',
        verdict: 'passed',
        summary: 'no reply',
        verifierDispatchId: verifyId
      }),
      (e: unknown) => errCode(e) === 'VERIFICATION_UNTRUSTED'
    )
    await assert.rejects(
      w.request('cognivein.branch.recordVerifyVerdict', {
        ...freshIds,
        verifierBot: 'Sol6.2',
        verdict: 'changes_requested',
        summary: 'should not attribute zero-reply rejection to reviewer',
        verifierDispatchId: verifyId
      }),
      (e: unknown) => errCode(e) === 'VERIFICATION_UNTRUSTED'
    )

    // Reviewer replies `changes_requested` -> `passed` MUST be rejected with VERIFICATION_UNTRUSTED!
    reviewerReply = 'changes_requested'
    await assert.rejects(
      w.request('cognivein.branch.recordVerifyVerdict', {
        ...freshIds,
        verifierBot: 'Sol6.2',
        verdict: 'passed',
        summary: 'attempting to record passed over changes_requested reply',
        verifierDispatchId: verifyId
      }),
      (e: unknown) => errCode(e) === 'VERIFICATION_UNTRUSTED'
    )

    // Reviewer replies "Checking now, no verdict yet." -> `passed` MUST be rejected with VERIFICATION_UNTRUSTED!
    reviewerReply = 'Checking now, no verdict yet.'
    await assert.rejects(
      w.request('cognivein.branch.recordVerifyVerdict', {
        ...freshIds,
        verifierBot: 'Sol6.2',
        verdict: 'passed',
        summary: 'attempting to record passed over in-progress reply',
        verifierDispatchId: verifyId
      }),
      (e: unknown) => errCode(e) === 'VERIFICATION_UNTRUSTED'
    )

    // Reviewer replies explicit standalone verdict line -> `passed` SUCCEEDS and state.get marks it verified!
    reviewerReply = 'VERDICT: PASSED\nVerified cleanly.'
    const passedRes = await w.request('cognivein.branch.recordVerifyVerdict', {
      ...freshIds,
      verifierBot: 'Sol6.2',
      verdict: 'passed',
      summary: 'Independent review passed',
      verifierDispatchId: verifyId
    })
    assert.equal(passedRes.branch?.auditBrief?.verifierStatus, 'passed')
    const afterPassState = await w.request('cognivein.state.get', {})
    assert.equal(
      afterPassState.verifiedAuditBranches?.[`${freshIds.sandboxId}/${freshIds.branchId}`],
      true
    )

    // Replaying dispatchBlindVerify AFTER terminal `passed` MUST NOT revert verifierStatus back to `dispatched`!
    const sentBeforeReplayVerify = sent.length
    const replayVerify = await w.request('cognivein.branch.dispatchBlindVerify', {
      ...freshIds,
      verifierBot: 'Sol6.2'
    })
    assert.equal(sent.length, sentBeforeReplayVerify, 'Replay must not send again')
    assert.equal(
      replayVerify.auditBrief.verifierStatus,
      'passed',
      'Replaying dispatchBlindVerify after terminal passed MUST NEVER revert status to dispatched'
    )

    await w.deactivate()
  } finally {
    rmSync(tmpRepo, { recursive: true, force: true })
  }
})

test('Round-5 Host P1-#7.1/#7.2, Disk Snapshot Conflict, #5.2/#5.3/#5.4/#8.2 & Long-History Byte Budget', async () => {
  const errCode = (e: unknown) => (e as { code?: string })?.code
  const tmpRoot = mkdtempSync(join(tmpdir(), 'cognivein-r5-7172-'))
  try {
    const repo = join(tmpRoot, 'repo')
    const subDir = join(repo, 'src')
    mkdirSync(subDir, { recursive: true })
    execFileSync('git', ['init', '-b', 'main'], { cwd: repo, stdio: 'pipe' })
    execFileSync('git', ['config', 'user.email', 'test@example.com'], { cwd: repo, stdio: 'pipe' })
    execFileSync('git', ['config', 'user.name', 'Test'], { cwd: repo, stdio: 'pipe' })
    writeFileSync(join(subDir, 'a.ts'), 'export const a = 1;\n')
    execFileSync('git', ['add', '.'], { cwd: repo, stdio: 'pipe' })
    execFileSync('git', ['commit', '-m', 'init'], { cwd: repo, stdio: 'pipe' })
    const headSha = execFileSync('git', ['rev-parse', 'HEAD'], {
      cwd: repo,
      encoding: 'utf8'
    }).trim()

    // 1. Same-repo openInEditor (real writeSnapshot inside repo root!) -> dispatch -> runGate -> generateAuditBrief -> dispatchBlindVerify -> recordVerifyVerdict ALL SUCCEED!
    let mode: 'pass' | 'fail' = 'pass'
    let failViolationsCount = 1
    let failLongMsg = false
    let mutateMidRunPath: string | null = null
    const runner: GateRunner = async (opts) => {
      if (mutateMidRunPath) {
        writeFileSync(mutateMidRunPath, '# added mid-run\n')
        mutateMidRunPath = null
      }
      const violations =
        mode === 'pass'
          ? []
          : Array.from({ length: failViolationsCount }, (_, idx) => ({
              checkId: 'typecheck' as const,
              severity: 'error' as const,
              file: `src/file_${idx}.ts`,
              line: idx + 1,
              rule: `TS${2300 + idx}`,
              message: failLongMsg
                ? `Long synthetic diagnostic ${idx}: ${'d'.repeat(500)}`
                : `Type error ${idx}`,
              fixHint: failLongMsg ? `Fix hint ${'h'.repeat(300)}` : 'Fix type'
            }))
      return {
        report: makeSyntheticGateReport({
          status: mode,
          oxlintStatus: mode === 'pass' ? 'pass' : 'fail',
          commitSha: headSha,
          targetPath: opts.targetPath,
          changedFilesCount: 2,
          checks: [
            {
              id: 'typecheck',
              label: 'TypeScript',
              status: mode === 'pass' ? 'pass' : 'fail',
              durationMs: 5,
              summary: mode === 'pass' ? 'ok' : `${violations.length} errors`,
              violationCount: violations.length
            }
          ],
          violations,
          totalViolations: violations.length
        }),
        changedFiles: ['src/a.ts', `cognivein-${sameRepoIds.sandboxId}.cognivein.json`],
        diffStat: '1 file changed',
        repoRoot: repo,
        pinnedBaseSha: headSha,
        isGitRepo: true,
        requireTools: opts.requireTools ?? []
      }
    }

    const sent: Mail[] = []
    let nextSendError: Error | null = null
    let nextReceiptId: string | null = null
    const bridge: BotBridge = {
      list: async () => [bot, verifierBot, thirdVerifierBot],
      chats: async () => [verifierPassChat],
      send: async (m) => {
        sent.push(m)
        if (nextSendError) {
          const e = nextSendError
          nextSendError = null
          throw e
        }
        const messageId = nextReceiptId ?? `r5-e2e-${sent.length}`
        nextReceiptId = null
        return { messageId, chatId: verifierPassChat.chatId }
      }
    }

    const host = hostFor({
      results: {
        'workspace.list': {
          workspaces: [
            {
              id: context.workspaceId,
              name: context.displayName,
              path: repo,
              kind: 'worktree',
              hostId: 'local',
              branch: 'main'
            }
          ],
          truncated: false
        }
      }
    })
    const w = await mountWorker(
      { default: (loft) => registerWorker(loft, bridge, writeSnapshot, runner) },
      { host, commands, events }
    )
    const sameRepoIds = await draft(w)
    const opened = await w.request('cognivein.sandbox.openInEditor', {
      sandboxId: sameRepoIds.sandboxId
    })
    assert.equal(opened.opened, true)
    assert.ok(opened.filePath && existsSync(opened.filePath))

    await w.request('cognivein.branch.dispatch', sameRepoIds)
    const gPass = await w.request('cognivein.branch.runGate', {
      ...sameRepoIds,
      targetPath: repo
    })
    assert.equal(gPass.report.status, 'pass')
    const brief = await w.request('cognivein.branch.generateAuditBrief', sameRepoIds)
    assert.ok(
      !brief.auditBrief.briefMarkdown.includes(`cognivein-${sameRepoIds.sandboxId}.cognivein.json`),
      'Own bound .cognivein.json snapshot must be isolated from changedFiles in AUDIT_INDEX'
    )
    const verifiedDisp = await w.request('cognivein.branch.dispatchBlindVerify', {
      ...sameRepoIds,
      verifierBot: 'Sol6.2'
    })
    assert.equal(verifiedDisp.dispatched, true)
    const verdict = await w.request('cognivein.branch.recordVerifyVerdict', {
      ...sameRepoIds,
      verifierBot: 'Sol6.2',
      verdict: 'passed',
      summary: 'Same-repo bound snapshot closed loop passed',
      verifierDispatchId: verifiedDisp.auditBrief.verifierDispatchId
    })
    assert.equal(verdict.branch?.auditBrief?.verifierStatus, 'passed')

    // 2. Disk snapshot conflict protection: external reply USER_PRESERVE saved directly to disk survives writeSnapshot during runGate!
    const onDiskBefore = JSON.parse(readFileSync(opened.filePath!, 'utf8')) as {
      updatedAt: number
      branches: Array<{
        id: string
        updatedAt: number
        replies: Array<{
          id: string
          author: string
          content: string
          capturedAt: number
          source: 'manual'
          role: 'owner'
        }>
      }>
    }
    const diskBranch = onDiskBefore.branches.find((b) => b.id === sameRepoIds.branchId)!
    const tsPreserve = Date.now() + 50_000
    diskBranch.replies.push({
      id: 'r_disk_preserve',
      author: '我',
      content: 'USER_PRESERVE',
      capturedAt: tsPreserve,
      source: 'manual',
      role: 'owner'
    })
    diskBranch.updatedAt = tsPreserve
    onDiskBefore.updatedAt = tsPreserve
    writeFileSync(opened.filePath!, JSON.stringify(onDiskBefore, null, 2) + '\n')

    await w.request('cognivein.branch.runGate', { ...sameRepoIds, targetPath: repo })
    const onDiskAfter = readFileSync(opened.filePath!, 'utf8')
    assert.ok(
      onDiskAfter.includes('USER_PRESERVE'),
      'writeSnapshot MUST preserve external disk reply USER_PRESERVE via 3-way merge'
    )

    // 3. 524,289-byte untracked file mutated at SAME byte length MUST be rejected on recordVerifyVerdict!
    const bigUntracked = join(repo, 'big-untracked.ts')
    writeFileSync(bigUntracked, ' '.repeat(524_289))
    await w.request('cognivein.branch.runGate', { ...sameRepoIds, targetPath: repo })
    const dispBig = await w.request('cognivein.branch.dispatchBlindVerify', {
      ...sameRepoIds,
      verifierBot: 'Sol6.2'
    })
    // Mutate leading bytes while keeping EXACT byte length 524,289!
    writeFileSync(bigUntracked, 'debugger;' + ' '.repeat(524_289 - 9))
    assert.equal(readFileSync(bigUntracked).length, 524_289)
    await assert.rejects(
      w.request('cognivein.branch.recordVerifyVerdict', {
        ...sameRepoIds,
        verifierBot: 'Sol6.2',
        verdict: 'passed',
        summary: 'same-length 524289B mutation must fail closed',
        verifierDispatchId: dispBig.auditBrief.verifierDispatchId
      }),
      (e: unknown) => errCode(e) === 'VERIFICATION_UNTRUSTED'
    )
    rmSync(bigUntracked, { force: true })

    // 4. Mid-run working-tree mutation (new-input.md added during gateRunner) invalidates pass & blocks brief/sign-off!
    const midRunFile = join(repo, 'new-input.md')
    mutateMidRunPath = midRunFile
    const midRes = await w.request('cognivein.branch.runGate', { ...sameRepoIds, targetPath: repo })
    assert.equal(midRes.report.status, 'blocked', 'Mid-run mutation must block pass report')
    await assert.rejects(
      w.request('cognivein.branch.generateAuditBrief', sameRepoIds),
      (e: unknown) => errCode(e) === 'conflict'
    )
    rmSync(midRunFile, { force: true })

    // 5. Critical-capacity failed recheck invalidates old `pass` even when full 30-violation failure hits `too_large`!
    await w.request('cognivein.branch.runGate', { ...sameRepoIds, targetPath: repo })
    const dispCrit = await w.request('cognivein.branch.dispatchBlindVerify', {
      ...sameRepoIds,
      verifierBot: 'Sol6.2'
    })
    const rawCritStore = structuredClone(host.data().storage[STORE_KEY] as CogniVeinStoreState)
    const padSb = rawCritStore.sandboxes.find((s) => s.id === sameRepoIds.sandboxId)!
    const baseBytes = new TextEncoder().encode(JSON.stringify(rawCritStore)).length
    padSb.goal = 'g'.repeat(Math.max(0, 262_132 - baseBytes + padSb.goal.length))
    // Save near-limit store via direct host storage mutation
    const critHost = hostFor({
      storage: {
        [STORE_KEY]: rawCritStore as unknown as JsonValue,
        [GATE_META_KEY]: structuredClone(host.data().storage[GATE_META_KEY]) as JsonValue
      }
    })
    const wCrit1 = await mountWorker(
      { default: (loft) => registerWorker(loft, bridge, async () => '/work/c.json', runner) },
      { host: critHost, commands, events }
    )
    mode = 'fail'
    failViolationsCount = 30
    failLongMsg = false
    await assert.rejects(
      wCrit1.request('cognivein.branch.runGate', { ...sameRepoIds, targetPath: repo }),
      (e: unknown) => errCode(e) === 'too_large'
    )
    await wCrit1.deactivate()
    // Restart, shorten goal via syncDoc, and attempt to sign off old receipt -> MUST BE REJECTED!
    const wCrit2 = await mountWorker(
      { default: (loft) => registerWorker(loft, bridge, async () => '/work/c.json', runner) },
      { host: critHost, commands, events }
    )
    const curCritSb = (await wCrit2.request('cognivein.state.get', {})).state.sandboxes.find(
      (s) => s.id === sameRepoIds.sandboxId
    )!
    const shortenedSb = structuredClone(curCritSb)
    shortenedSb.goal = 'shortened'
    shortenedSb.updatedAt += 100
    await wCrit2.request('cognivein.sandbox.syncDoc', { sandbox: shortenedSb })
    await assert.rejects(
      wCrit2.request('cognivein.branch.recordVerifyVerdict', {
        ...sameRepoIds,
        verifierBot: 'Sol6.2',
        verdict: 'passed',
        summary: 'must reject invalidated pass after too_large failed recheck',
        verifierDispatchId: dispCrit.auditBrief.verifierDispatchId
      }),
      (e: unknown) => errCode(e) === 'VERIFICATION_UNTRUSTED'
    )
    await wCrit2.deactivate()

    // 6. #5.2 Replay of old failed receiptId after reset+pass still returns original FAIL report!
    const replayIds = await draft(w)
    await w.request('cognivein.branch.dispatch', replayIds)
    mode = 'fail'
    failViolationsCount = 1
    const failA = await w.request('cognivein.branch.runGate', {
      ...replayIds,
      targetPath: repo,
      receiptId: 'rcpt-fail-a'
    })
    assert.equal(failA.report.status, 'fail')
    await w.request('cognivein.branch.resetStrike', { ...replayIds, reason: 'manual reset' })
    mode = 'pass'
    const passP = await w.request('cognivein.branch.runGate', {
      ...replayIds,
      targetPath: repo,
      receiptId: 'rcpt-pass-p'
    })
    assert.equal(passP.report.status, 'pass')
    const replayFailA = await w.request('cognivein.branch.runGate', {
      ...replayIds,
      targetPath: repo,
      receiptId: 'rcpt-fail-a'
    })
    assert.equal(
      replayFailA.report.status,
      'fail',
      'Replaying old failed receiptId MUST return original fail report, not current pass'
    )
    assert.equal(replayFailA.report.checkedAt, failA.report.checkedAt)
    assert.equal(replayFailA.branch?.gateReport?.status, 'pass')

    // 7. #5.3 Workspace-scoped dedup (root vs src subdir), expectedWorkspacePath/expectedHasGateReport, & repair working-tree diff check!
    const wsIds = await draft(w)
    await w.request('cognivein.branch.dispatch', wsIds)
    mode = 'fail'
    failViolationsCount = 1
    const failRoot = await w.request('cognivein.branch.runGate', {
      ...wsIds,
      targetPath: repo
    })
    const failSub = await w.request('cognivein.branch.runGate', {
      ...wsIds,
      targetPath: subDir
    })
    assert.notEqual(
      failSub.report.checkedAt,
      failRoot.report.checkedAt,
      'Checking src subdir after root with identical failure must NOT return root stale report'
    )
    assert.equal(failSub.report.targetPath, subDir)

    // Stale UI claiming root & no gateReport MUST be rejected on dispatchRepair and dispatchBlindVerify!
    await assert.rejects(
      w.request('cognivein.branch.dispatchRepair', {
        ...wsIds,
        mode: 'strike2_cold_escalate',
        escalateBotName: 'Sol6.2',
        expectedWorkspacePath: repo,
        expectedHasGateReport: false
      }),
      (e: unknown) => errCode(e) === 'conflict'
    )

    // Adding an untracked file after failed check MUST reject dispatchRepair until re-run!
    const addedAfterFail = join(repo, 'extra-after-fail.ts')
    writeFileSync(addedAfterFail, 'export const extra = 1;\n')
    await assert.rejects(
      w.request('cognivein.branch.dispatchRepair', {
        ...wsIds,
        mode: 'strike2_cold_escalate',
        escalateBotName: 'Sol6.2'
      }),
      (e: unknown) => errCode(e) === 'conflict'
    )
    rmSync(addedAfterFail, { force: true })

    // 8. #5.4 Backslash-heavy 80-char receipt & bridge timeout retain durable pending without double-send!
    const escIds = await draft(w)
    mode = 'fail'
    failViolationsCount = 1
    await w.request('cognivein.branch.runGate', { ...escIds, targetPath: repo })
    // Simulate ambiguous timeout error from bridge.send -> MUST KEEP pending marker across restart!
    const sentBeforeTimeout = sent.length
    nextSendError = Object.assign(new Error('Command timed out after 12000ms'), {
      code: 'ETIMEDOUT'
    })
    const timedOutRes = await w.request('cognivein.branch.dispatchRepair', {
      ...escIds,
      mode: 'strike1_local'
    })
    assert.equal(timedOutRes.dispatched, false)
    assert.equal(sent.length, sentBeforeTimeout + 1)
    // Retry -> sees durable pending, rejects with conflict, ZERO second send!
    await assert.rejects(
      w.request('cognivein.branch.dispatchRepair', { ...escIds, mode: 'strike1_local' }),
      (e: unknown) => errCode(e) === 'conflict'
    )
    assert.equal(
      sent.length,
      sentBeforeTimeout + 1,
      'Retry after bridge timeout MUST NOT double-send'
    )

    // Backslash-heavy 80-char receipt ID succeeds cleanly when capacity allows 2x escaped headroom
    const bsIds = await draft(w)
    await w.request('cognivein.branch.runGate', { ...bsIds, targetPath: repo })
    nextReceiptId = '\\'.repeat(80)
    const bsOk = await w.request('cognivein.branch.dispatchRepair', {
      ...bsIds,
      mode: 'strike1_local'
    })
    assert.equal(bsOk.dispatched, true)

    // 9. Long-history byte-bounded receipt eviction: 10 consecutive explicit receipts with 30 long diagnostics stay <= 200 KiB in GATE_META_KEY!
    const histIds = await draft(w)
    mode = 'fail'
    failViolationsCount = 30
    failLongMsg = true
    for (let i = 1; i <= 10; i++) {
      await w.request('cognivein.branch.runGate', {
        ...histIds,
        targetPath: repo,
        receiptId: `long-rcpt-${i}`
      })
      if (i % 3 === 0) {
        await w.request('cognivein.branch.resetStrike', { ...histIds, reason: 'reset' })
      }
    }
    const metaBytesAfter10 = new TextEncoder().encode(
      JSON.stringify(host.data().storage[GATE_META_KEY])
    ).length
    assert.ok(
      metaBytesAfter10 <= 200 * 1024,
      `GATE_META_KEY after 10 long-diagnostic receipts (${metaBytesAfter10}B) MUST stay <= 200 KiB`
    )

    // 10. #8.2 Multi-sandbox near-limit (exact 262,144 bytes) exposes migrationSkippedDueToQuota: true!
    const multiStore = welcome('neon4')
    const legacyMulti = structuredClone(multiStore.sandboxes[0])
    legacyMulti.id = 'sb_cognivein_starter_01'
    for (const br of legacyMulti.branches) {
      br.workLog = []
      br.artifacts = []
      delete br.gateReport
      delete br.strikeState
      delete br.auditBrief
    }
    const extraSb = createSandbox({ title: 'Second Sandbox', goal: 'Pad to exact 256 KiB' })
    multiStore.sandboxes = [legacyMulti, extraSb]
    multiStore.activeSandboxId = legacyMulti.id
    const curMultiBytes = new TextEncoder().encode(JSON.stringify(multiStore)).length
    extraSb.goal = 'x'.repeat(Math.max(0, 262_144 - curMultiBytes + extraSb.goal.length))
    assert.equal(new TextEncoder().encode(JSON.stringify(multiStore)).length, 262_144)
    const multiHost = hostFor({ storage: { [STORE_KEY]: multiStore as unknown as JsonValue } })
    const wMulti = await mountWorker(
      { default: (loft) => registerWorker(loft, bridge, async () => '/work/m.json', runner) },
      { host: multiHost, commands, events }
    )
    const multiState = await wMulti.request('cognivein.state.get', {})
    assert.equal(
      multiState.migrationSkippedDueToQuota,
      true,
      'Multi-sandbox exact 262,144B store must report migrationSkippedDueToQuota: true'
    )
    await wMulti.deactivate()

    await w.deactivate()
  } finally {
    rmSync(tmpRoot, { recursive: true, force: true })
  }
})

test('Round-6 Host P1-#6.2 strict bidirectional verdicts, first-dispatch audit invalidation & true 3-way disk snapshot merge', async () => {
  const errCode = (e: unknown) => (e as { code?: string })?.code

  // 1. Strict standalone parseReviewerVerdict unit checks (negations, test prose, pending, conflicts, standalone & Chinese)
  assert.equal(parseReviewerVerdict('请不要标记盲审通过'), null)
  assert.equal(parseReviewerVerdict('Tests passed. Do not merge.'), null)
  assert.equal(parseReviewerVerdict('Tests passed. Review pending.'), null)
  assert.equal(parseReviewerVerdict('unit tests passed'), null)
  assert.equal(parseReviewerVerdict('checks passed'), null)
  assert.equal(parseReviewerVerdict('All 119 tests passed'), null)
  assert.equal(parseReviewerVerdict('Checking now, no verdict yet.'), null)
  assert.equal(parseReviewerVerdict('changes_requested'), 'changes_requested')
  assert.equal(parseReviewerVerdict('passed'), 'passed')
  assert.equal(parseReviewerVerdict('PASS'), 'passed')
  assert.equal(parseReviewerVerdict('READY_TO_MERGE'), 'passed')
  assert.equal(parseReviewerVerdict('PASS / READY_TO_MERGE'), 'passed')
  assert.equal(parseReviewerVerdict('盲审通过'), 'passed')
  assert.equal(parseReviewerVerdict('审核结论：盲审通过'), 'passed')

  const tmpRoot = mkdtempSync(join(tmpdir(), 'cognivein-r6-host-'))
  try {
    const repo = join(tmpRoot, 'repo')
    mkdirSync(repo, { recursive: true })
    execFileSync('git', ['init', '-b', 'main'], { cwd: repo, stdio: 'pipe' })
    execFileSync('git', ['config', 'user.email', 'test@example.com'], { cwd: repo, stdio: 'pipe' })
    execFileSync('git', ['config', 'user.name', 'Test'], { cwd: repo, stdio: 'pipe' })
    writeFileSync(join(repo, 'a.ts'), 'export const a = 1;\n')
    execFileSync('git', ['add', '.'], { cwd: repo, stdio: 'pipe' })
    execFileSync('git', ['commit', '-m', 'init'], { cwd: repo, stdio: 'pipe' })
    const headSha = execFileSync('git', ['rev-parse', 'HEAD'], {
      cwd: repo,
      encoding: 'utf8'
    }).trim()

    let reviewerReply = ''
    let sendSeq = 0
    const bridge: BotBridge = {
      list: async () => [bot, verifierBot, thirdVerifierBot],
      chats: async (botName) => {
        if (botName === 'Sol6.2' || botName === 'Carbon') {
          return [
            { chatId: 'c_r6_rev', title: 'verify', activeAgo: '刚刚', lastReply: reviewerReply }
          ]
        }
        return [sampleChat]
      },
      send: async (m) => {
        sendSeq++
        return {
          messageId: `r6-msg-${sendSeq}`,
          chatId: m.botName === 'Sol6.2' || m.botName === 'Carbon' ? 'c_r6_rev' : sampleChat.chatId
        }
      }
    }
    const runner: GateRunner = async (opts) => ({
      report: makeSyntheticGateReport({
        status: 'pass',
        oxlintStatus: 'pass',
        commitSha: headSha,
        targetPath: opts.targetPath
      }),
      changedFiles: ['a.ts'],
      diffStat: '1 file',
      repoRoot: repo,
      pinnedBaseSha: headSha,
      isGitRepo: true,
      requireTools: opts.requireTools ?? []
    })

    const host = hostFor({
      results: {
        'workspace.list': {
          workspaces: [
            {
              id: context.workspaceId,
              name: context.displayName,
              path: repo,
              kind: 'worktree',
              hostId: 'local',
              branch: 'main'
            }
          ],
          truncated: false
        }
      }
    })
    const w = await mountWorker(
      { default: (loft) => registerWorker(loft, bridge, writeSnapshot, runner) },
      { host, commands, events }
    )

    // 2. Order-of-operations polish: runGate -> generateAuditBrief BEFORE first author dispatch ->
    //    then branch.dispatch invalidates pre-existing brief -> dispatchBlindVerify regenerates with authorDispatchId -> passed succeeds!
    const orderIds = await draft(w)
    await w.request('cognivein.branch.runGate', { ...orderIds, targetPath: repo })
    const preBrief = await w.request('cognivein.branch.generateAuditBrief', { ...orderIds })
    assert.equal(preBrief.auditBrief.authorDispatchId, undefined)

    const dispatched = await w.request('cognivein.branch.dispatch', orderIds)
    assert.equal(dispatched.dispatched, true)
    assert.equal(
      dispatched.branch.auditBrief,
      undefined,
      'First author dispatch must invalidate pre-existing auditBrief lacking authorDispatchId'
    )
    const authorId = dispatched.branch.dispatch?.messageId
    assert.ok(authorId)

    const verifyDisp = await w.request('cognivein.branch.dispatchBlindVerify', {
      ...orderIds,
      verifierBot: 'Sol6.2'
    })
    assert.equal(verifyDisp.dispatched, true)
    assert.equal(
      verifyDisp.auditBrief.authorDispatchId,
      authorId,
      'dispatchBlindVerify after first author dispatch must automatically bind fresh authorDispatchId'
    )
    const verifyId = verifyDisp.auditBrief.verifierDispatchId!

    // 3. Bidirectional strict match on recordVerifyVerdict:
    //    (a) Rejects ALL negation/prose/pending replies when requesting `passed`
    for (const badPassReply of [
      '请不要标记盲审通过',
      'Tests passed. Do not merge.',
      'Tests passed. Review pending.',
      'changes_requested',
      'Checking now, no verdict yet.'
    ]) {
      reviewerReply = badPassReply
      await assert.rejects(
        w.request('cognivein.branch.recordVerifyVerdict', {
          ...orderIds,
          verifierBot: 'Sol6.2',
          verdict: 'passed',
          summary: `attempt passed on: ${badPassReply}`,
          verifierDispatchId: verifyId
        }),
        (e: unknown) => errCode(e) === 'VERIFICATION_UNTRUSTED'
      )
    }

    //    (b) Rejects `passed` or inconclusive reply when requesting `changes_requested`
    for (const badRejectReply of [
      'passed',
      'PASS / READY_TO_MERGE',
      'Checking now, no verdict yet.',
      'Tests passed. Review pending.'
    ]) {
      reviewerReply = badRejectReply
      await assert.rejects(
        w.request('cognivein.branch.recordVerifyVerdict', {
          ...orderIds,
          verifierBot: 'Sol6.2',
          verdict: 'changes_requested',
          summary: `attempt changes_requested on: ${badRejectReply}`,
          verifierDispatchId: verifyId
        }),
        (e: unknown) => errCode(e) === 'VERIFICATION_UNTRUSTED'
      )
    }

    //    (c) Accepts explicit standalone rejection verdict when requesting `changes_requested`
    reviewerReply = 'VERDICT: CHANGES_REQUESTED\nTests passed, but do not merge.'
    const crRes = await w.request('cognivein.branch.recordVerifyVerdict', {
      ...orderIds,
      verifierBot: 'Sol6.2',
      verdict: 'changes_requested',
      summary: 'Reviewer requested changes',
      verifierDispatchId: verifyId
    })
    assert.equal(crRes.branch?.auditBrief?.verifierStatus, 'changes_requested')

    // 4. Exact Sol6.2 real temp-file 3-way disk snapshot merge repro:
    //    addManualReply(ORIGINAL) + second reply -> openInEditor -> edit same-ID reply to USER_CORRECTION,
    //    change branch title, delete 2nd reply, add USER_NEW on disk -> runGate -> generateAuditBrief ->
    //    dispatchBlindVerify -> recordVerifyVerdict('passed') -> ALL disk edits & deletion preserved at every step!
    const mergeIds = await draft(w)
    await w.request('cognivein.branch.dispatch', mergeIds)
    const r1 = await w.request('cognivein.branch.addManualReply', {
      ...mergeIds,
      author: '我',
      content: 'ORIGINAL',
      role: 'owner'
    })
    const origReplyId = r1.branch.replies[0].id
    const r2 = await w.request('cognivein.branch.addManualReply', {
      ...mergeIds,
      author: '我',
      content: 'TO_BE_DELETED_ON_DISK',
      role: 'owner'
    })
    const delReplyId = r2.branch.replies[1].id

    const opened = await w.request('cognivein.sandbox.openInEditor', {
      sandboxId: mergeIds.sandboxId
    })
    assert.equal(opened.opened, true)
    const boundFile = opened.filePath!
    assert.ok(existsSync(boundFile))

    // Wait briefly and apply direct disk edits (without calling syncDoc)
    await new Promise((res) => setTimeout(res, 20))
    const diskDoc = JSON.parse(readFileSync(boundFile, 'utf8')) as CogniVeinSandbox
    const diskBr = diskDoc.branches.find((b) => b.id === mergeIds.branchId)!
    const editTime = Date.now()
    diskBr.title = 'USER_UPDATED_BRANCH_TITLE'
    diskBr.replies = [
      {
        ...diskBr.replies.find((r) => r.id === origReplyId)!,
        content: 'USER_CORRECTION',
        capturedAt: editTime
      },
      {
        id: 'r_user_new_disk',
        author: '我',
        role: 'owner',
        source: 'manual',
        content: 'USER_NEW',
        capturedAt: editTime + 1
      }
    ]
    diskBr.updatedAt = editTime + 1
    diskDoc.updatedAt = editTime + 1
    writeFileSync(boundFile, `${JSON.stringify(diskDoc, null, 2)}\n`)

    const assertDiskUserEditsPreserved = (stage: string) => {
      const latest = JSON.parse(readFileSync(boundFile, 'utf8')) as CogniVeinSandbox
      const br = latest.branches.find((b) => b.id === mergeIds.branchId)!
      assert.equal(br.title, 'USER_UPDATED_BRANCH_TITLE', `${stage}: branch title must survive`)
      assert.equal(
        br.replies.find((r) => r.id === origReplyId)?.content,
        'USER_CORRECTION',
        `${stage}: same-ID reply edit USER_CORRECTION must survive`
      )
      assert.equal(
        br.replies.some((r) => r.id === delReplyId),
        false,
        `${stage}: deleted reply must stay deleted`
      )
      assert.equal(
        br.replies.find((r) => r.id === 'r_user_new_disk')?.content,
        'USER_NEW',
        `${stage}: newly added disk reply USER_NEW must survive`
      )
      return br
    }

    await new Promise((res) => setTimeout(res, 20))
    await w.request('cognivein.branch.runGate', { ...mergeIds, targetPath: repo })
    const afterGateBr = assertDiskUserEditsPreserved('after runGate')
    assert.equal(afterGateBr.gateReport?.status, 'pass')

    await w.request('cognivein.branch.generateAuditBrief', { ...mergeIds })
    const afterBriefBr = assertDiskUserEditsPreserved('after generateAuditBrief')
    assert.ok(afterBriefBr.auditBrief)

    const mDisp = await w.request('cognivein.branch.dispatchBlindVerify', {
      ...mergeIds,
      verifierBot: 'Sol6.2'
    })
    assertDiskUserEditsPreserved('after dispatchBlindVerify')

    reviewerReply = 'passed'
    await w.request('cognivein.branch.recordVerifyVerdict', {
      ...mergeIds,
      verifierBot: 'Sol6.2',
      verdict: 'passed',
      summary: 'Independent review verified',
      verifierDispatchId: mDisp.auditBrief.verifierDispatchId!
    })
    const afterVerdictBr = assertDiskUserEditsPreserved('after recordVerifyVerdict')
    assert.equal(afterVerdictBr.auditBrief?.verifierStatus, 'passed')

    await w.deactivate()
  } finally {
    rmSync(tmpRoot, { recursive: true, force: true })
  }
})

test('Round-7 Host P1: 17-case strict standalone verdict matrix, blind-review prompt grammar, cold-restart persisted baseline & hostBeforeOp fallback', async () => {
  const errCode = (e: unknown) => (e as { code?: string })?.code

  // 1. Full 17-case Sol6.2 reviewer verdict matrix + code-block / blockquote / contradiction / pending edge cases
  const verdictMatrix: Array<[string, 'passed' | 'changes_requested' | null]> = [
    ['passed', 'passed'],
    ['changes_requested', 'changes_requested'],
    ['VERDICT: PASSED\n盲审通过，无需修改。', 'passed'],
    ['VERDICT: CHANGES_REQUESTED\n仍有数据丢失风险。', 'changes_requested'],
    ['我不同意将此变更标记为盲审通过，仍有数据丢失风险。', null],
    ['盲审通过前还需补齐回归测试，我反对现在合入。', null],
    ['尚未得出“盲审通过”的结论。', null],
    ['I disagree with the previous verdict: passed. This patch must be revised.', null],
    ['盲审通过，无需修改。', null],
    ['Verdict: passed. No changes requested.', null],
    ['Tests failed. Review pending.', null],
    ['审核还在进行，请不要登记任何结论。', null],
    ['请不要标记盲审通过', null],
    ['Tests passed. Do not merge.', null],
    ['Tests passed. Review pending.', null],
    ['Checking now, no verdict yet.', null],
    ['', null],
    // Additional standalone grammar & safety checks
    ['**VERDICT: PASSED**', 'passed'],
    ['## 裁决：通过。', 'passed'],
    ['审核结论：盲审通过', 'passed'],
    ['VERDICT: PASS / READY_TO_MERGE', 'passed'],
    ['裁决：退回', 'changes_requested'],
    ['审核结论：需要修改。', 'changes_requested'],
    ['```\nVERDICT: PASSED\n```\nNeeds more tests.', null],
    ['> VERDICT: PASSED\nI disagree with that quoted verdict.', null],
    ['VERDICT: PASSED\nVERDICT: CHANGES_REQUESTED', null],
    ['VERDICT: PASSED\nVERDICT: PENDING', null],
    ['VERDICT: PASSED\nReview pending.', null]
  ]

  for (const [reply, expected] of verdictMatrix) {
    assert.equal(
      parseReviewerVerdict(reply),
      expected,
      `parseReviewerVerdict(${JSON.stringify(reply)}) must be ${JSON.stringify(expected)}`
    )
  }

  const tmpRoot = mkdtempSync(join(tmpdir(), 'cognivein-r7-host-'))
  try {
    const repo = join(tmpRoot, 'repo')
    mkdirSync(repo, { recursive: true })
    execFileSync('git', ['init', '-b', 'main'], { cwd: repo, stdio: 'pipe' })
    execFileSync('git', ['config', 'user.email', 'test@example.com'], { cwd: repo, stdio: 'pipe' })
    execFileSync('git', ['config', 'user.name', 'Test'], { cwd: repo, stdio: 'pipe' })
    writeFileSync(join(repo, 'a.ts'), 'export const a = 1;\n')
    execFileSync('git', ['add', '.'], { cwd: repo, stdio: 'pipe' })
    execFileSync('git', ['commit', '-m', 'init'], { cwd: repo, stdio: 'pipe' })
    const headSha = execFileSync('git', ['rev-parse', 'HEAD'], {
      cwd: repo,
      encoding: 'utf8'
    }).trim()

    let reviewerReply = ''
    let sendSeq = 0
    const sentVerifyBodies: string[] = []
    const makeBridge = (): BotBridge => ({
      list: async () => [bot, verifierBot, thirdVerifierBot],
      chats: async (botName) => {
        if (botName === 'Sol6.2' || botName === 'Carbon') {
          return [
            { chatId: 'c_r7_rev', title: 'verify', activeAgo: '刚刚', lastReply: reviewerReply }
          ]
        }
        return [sampleChat]
      },
      send: async (m) => {
        sendSeq++
        if (m.botName === 'Sol6.2' || m.botName === 'Carbon') {
          sentVerifyBodies.push(m.body)
        }
        return {
          messageId: `r7-msg-${sendSeq}`,
          chatId: m.botName === 'Sol6.2' || m.botName === 'Carbon' ? 'c_r7_rev' : sampleChat.chatId
        }
      }
    })
    const runner: GateRunner = async (opts) => ({
      report: makeSyntheticGateReport({
        status: 'pass',
        oxlintStatus: 'pass',
        commitSha: headSha,
        targetPath: opts.targetPath
      }),
      changedFiles: ['a.ts'],
      diffStat: '1 file',
      repoRoot: repo,
      pinnedBaseSha: headSha,
      isGitRepo: true,
      requireTools: opts.requireTools ?? []
    })
    const makeWorkspaceHost = (storage?: Record<string, JsonValue>) =>
      hostFor({
        ...(storage ? { storage } : {}),
        results: {
          'workspace.list': {
            workspaces: [
              {
                id: context.workspaceId,
                name: context.displayName,
                path: repo,
                kind: 'worktree',
                hostId: 'local',
                branch: 'main'
              }
            ],
            truncated: false
          }
        }
      })

    // 2. End-to-end verification of ALL 17 Sol6.2 matrix rows in BOTH passed & changes_requested directions!
    const host1 = makeWorkspaceHost()
    const w1 = await mountWorker(
      { default: (loft) => registerWorker(loft, makeBridge(), writeSnapshot, runner) },
      { host: host1, commands, events }
    )
    const vIds = await draft(w1)
    await w1.request('cognivein.branch.dispatch', vIds)
    await w1.request('cognivein.branch.runGate', { ...vIds, targetPath: repo })
    await w1.request('cognivein.branch.generateAuditBrief', { ...vIds })
    const vDisp = await w1.request('cognivein.branch.dispatchBlindVerify', {
      ...vIds,
      verifierBot: 'Sol6.2'
    })
    assert.equal(vDisp.dispatched, true)
    const vDispatchId = vDisp.auditBrief.verifierDispatchId!
    assert.ok(
      sentVerifyBodies.at(-1)?.includes('VERDICT: PASSED') &&
        sentVerifyBodies.at(-1)?.includes('VERDICT: CHANGES_REQUESTED'),
      'dispatchBlindVerify prompt must explicitly instruct reviewer to include VERDICT: PASSED or VERDICT: CHANGES_REQUESTED'
    )

    // Test every `null` row in BOTH passed and changes_requested directions — status MUST remain `dispatched`!
    for (const [reply, expected] of verdictMatrix) {
      if (expected !== null) continue
      reviewerReply = reply
      for (const dir of ['passed', 'changes_requested'] as const) {
        await assert.rejects(
          w1.request('cognivein.branch.recordVerifyVerdict', {
            ...vIds,
            verifierBot: 'Sol6.2',
            verdict: dir,
            summary: `reject ${dir} on ${reply}`,
            verifierDispatchId: vDispatchId
          }),
          (e: unknown) => errCode(e) === 'VERIFICATION_UNTRUSTED'
        )
      }
      const st = await w1.request('cognivein.state.get', {})
      const br = st.state.sandboxes
        .find((s) => s.id === vIds.sandboxId)
        ?.branches.find((b) => b.id === vIds.branchId)
      assert.equal(br?.auditBrief?.verifierStatus, 'dispatched')
    }

    // Opposite direction rejects for valid passed / changes_requested replies
    for (const [reply, expected] of verdictMatrix.slice(0, 4)) {
      reviewerReply = reply
      const opposite = expected === 'passed' ? 'changes_requested' : 'passed'
      await assert.rejects(
        w1.request('cognivein.branch.recordVerifyVerdict', {
          ...vIds,
          verifierBot: 'Sol6.2',
          verdict: opposite,
          summary: `opposite ${opposite}`,
          verifierDispatchId: vDispatchId
        }),
        (e: unknown) => errCode(e) === 'VERIFICATION_UNTRUSTED'
      )
    }

    // Matching direction succeeds for `VERDICT: PASSED\n盲审通过，无需修改。`
    reviewerReply = 'VERDICT: PASSED\n盲审通过，无需修改。'
    const okPass = await w1.request('cognivein.branch.recordVerifyVerdict', {
      ...vIds,
      verifierBot: 'Sol6.2',
      verdict: 'passed',
      summary: 'Standalone passed verdict',
      verifierDispatchId: vDispatchId
    })
    assert.equal(okPass.branch?.auditBrief?.verifierStatus, 'passed')

    // 3. Exact Sol6.2 Cold-Restart Test: serialize ONLY STORE_KEY and GATE_META_KEY into a brand-new Worker!
    const coldIds = await draft(w1)
    await w1.request('cognivein.branch.dispatch', coldIds)
    const cr1 = await w1.request('cognivein.branch.addManualReply', {
      ...coldIds,
      author: '我',
      content: 'ORIGINAL',
      role: 'owner'
    })
    const origId = cr1.branch.replies[0].id
    const cr2 = await w1.request('cognivein.branch.addManualReply', {
      ...coldIds,
      author: '我',
      content: 'DELETE_ME',
      role: 'owner'
    })
    const deleteMeId = cr2.branch.replies[1].id

    const openedCold = await w1.request('cognivein.sandbox.openInEditor', {
      sandboxId: coldIds.sandboxId
    })
    assert.equal(openedCold.opened, true)
    const coldFile = openedCold.filePath!
    await w1.request('cognivein.branch.runGate', { ...coldIds, targetPath: repo })
    await w1.request('cognivein.branch.generateAuditBrief', { ...coldIds })

    // Verify ONLY the two existing storage keys exist (no 3rd storage key!)
    const storageKeys = Object.keys(host1.data().storage).sort()
    assert.deepEqual(storageKeys, [GATE_META_KEY, STORE_KEY])

    // Directly edit bound disk file (NO syncDoc!): sandbox title, goal, branch title, shorter reply FIX, delete DELETE_ME
    await new Promise((res) => setTimeout(res, 20))
    const editedDisk = JSON.parse(readFileSync(coldFile, 'utf8')) as CogniVeinSandbox
    const editAt = Date.now()
    editedDisk.title = 'USER_SANDBOX_TITLE'
    editedDisk.goal = 'USER_SANDBOX_GOAL'
    const editedBr = editedDisk.branches.find((b) => b.id === coldIds.branchId)!
    editedBr.title = 'USER_TITLE'
    editedBr.replies = [
      {
        ...editedBr.replies.find((r) => r.id === origId)!,
        content: 'FIX',
        capturedAt: editAt
      }
    ]
    editedBr.updatedAt = editAt
    editedDisk.updatedAt = editAt
    writeFileSync(coldFile, `${JSON.stringify(editedDisk, null, 2)}\n`)

    // Serialize ONLY STORE_KEY and GATE_META_KEY into a brand-new Worker instance (simulating cold Node restart)
    const twoKeySnapshot: Record<string, JsonValue> = {
      [STORE_KEY]: JSON.parse(JSON.stringify(host1.data().storage[STORE_KEY])) as JsonValue,
      [GATE_META_KEY]: JSON.parse(JSON.stringify(host1.data().storage[GATE_META_KEY])) as JsonValue
    }
    await w1.deactivate()

    await new Promise((res) => setTimeout(res, 30))
    const hostCold = makeWorkspaceHost(twoKeySnapshot)
    const wCold = await mountWorker(
      { default: (loft) => registerWorker(loft, makeBridge(), writeSnapshot, runner) },
      { host: hostCold, commands, events }
    )
    // Sidebar flow after restart: ONLY state.get + dispatchBlindVerify!
    await wCold.request('cognivein.state.get', {})
    const coldDisp = await wCold.request('cognivein.branch.dispatchBlindVerify', {
      ...coldIds,
      verifierBot: 'Sol6.2'
    })
    assert.equal(coldDisp.dispatched, true)
    assert.equal(coldDisp.auditBrief.verifierStatus, 'dispatched')

    const afterColdDisk = JSON.parse(readFileSync(coldFile, 'utf8')) as CogniVeinSandbox
    assert.equal(afterColdDisk.title, 'USER_SANDBOX_TITLE')
    assert.equal(afterColdDisk.goal, 'USER_SANDBOX_GOAL')
    const afterColdBr = afterColdDisk.branches.find((b) => b.id === coldIds.branchId)!
    assert.equal(afterColdBr.title, 'USER_TITLE')
    assert.equal(afterColdBr.auditBrief?.verifierStatus, 'dispatched')
    assert.equal(afterColdBr.replies.find((r) => r.id === origId)?.content, 'FIX')
    assert.equal(
      afterColdBr.replies.some((r) => r.id === deleteMeId),
      false,
      'Deleted reply DELETE_ME MUST stay deleted after cold restart + dispatchBlindVerify'
    )
    assert.ok(
      afterColdBr.workLog?.some((w) => w.title.includes('派发冷启动盲审')),
      'New dispatchBlindVerify workItem must be applied onto disk'
    )
    await wCold.deactivate()

    // 4. Defense-in-depth fallback when NO fileBaselines exist in GATE_META_KEY (legacy storage)
    const legacyMeta = JSON.parse(JSON.stringify(twoKeySnapshot[GATE_META_KEY])) as Record<
      string,
      unknown
    >
    delete legacyMeta.fileBaselines
    writeFileSync(coldFile, `${JSON.stringify(editedDisk, null, 2)}\n`)
    const hostFallback = makeWorkspaceHost({
      [STORE_KEY]: JSON.parse(JSON.stringify(twoKeySnapshot[STORE_KEY])) as JsonValue,
      [GATE_META_KEY]: legacyMeta as JsonValue
    })
    const wFallback = await mountWorker(
      { default: (loft) => registerWorker(loft, makeBridge(), writeSnapshot, runner) },
      { host: hostFallback, commands, events }
    )
    await wFallback.request('cognivein.state.get', {})
    const fbDisp = await wFallback.request('cognivein.branch.dispatchBlindVerify', {
      ...coldIds,
      verifierBot: 'Sol6.2'
    })
    assert.equal(fbDisp.dispatched, true)
    const afterFbDisk = JSON.parse(readFileSync(coldFile, 'utf8')) as CogniVeinSandbox
    assert.equal(afterFbDisk.title, 'USER_SANDBOX_TITLE')
    const afterFbBr = afterFbDisk.branches.find((b) => b.id === coldIds.branchId)!
    assert.equal(afterFbBr.title, 'USER_TITLE')
    assert.equal(afterFbBr.replies.find((r) => r.id === origId)?.content, 'FIX')
    assert.equal(
      afterFbBr.replies.some((r) => r.id === deleteMeId),
      false
    )
    assert.equal(afterFbBr.auditBrief?.verifierStatus, 'dispatched')
    await wFallback.deactivate()
  } finally {
    rmSync(tmpRoot, { recursive: true, force: true })
  }
})

test('Round-8 Host P1: strict multi-line verdict grammar (6 Sol6.2 cases), long-reply (>200 chars) ledger persistence, verbatim legacy brief dispatch, synced-reply baseline deletion & legacy no-baseline HOST_NEW merge', async () => {
  const errCode = (e: unknown) => (e as { code?: string })?.code

  // 1. Unit checks for ALL 6 new Sol6.2 verdict cases + indented/quoted/multi-line controls
  const r8VerdictMatrix: Array<[string, 'passed' | 'changes_requested' | null]> = [
    ['Unit tests:\nPASS\n\nDo not merge. I found a data-loss bug.', null],
    ['本次测试记录如下。\n\n    PASS\n\n仍会丢失回复，请不要合入。', null],
    ['I disagree with the previous verdict:\nVERDICT: PASSED\nThis patch must be revised.', null],
    [
      'I disagree with the previous verdict:\nVERDICT: CHANGES_REQUESTED\nI approve this patch.',
      null
    ],
    ['导出功能尚未完成，保存后文件为空，请修复。\nVERDICT: CHANGES_REQUESTED', 'changes_requested'],
    ['上次尚未完成的跨进程复验现已通过。\nVERDICT: PASSED', 'passed'],
    // Additional controls
    ['    PASS', null],
    ['\tVERDICT: PASSED', null],
    ['我不同意上轮结论：\nVERDICT: PASSED\n请先修复数据丢失。', null],
    [
      'I disagree with the previous verdict:\nVERDICT: PASSED\nThis patch must be revised.\nVERDICT: CHANGES_REQUESTED',
      null
    ],
    [
      'I disagree with the previous verdict:\n> VERDICT: PASSED\nThis patch must be revised.\nVERDICT: CHANGES_REQUESTED',
      'changes_requested'
    ],
    ['CHANGES_REQUESTED', 'changes_requested'],
    ['Test output:\nchanges_requested\n\nLooks good overall.', null]
  ]
  for (const [reply, expected] of r8VerdictMatrix) {
    assert.equal(
      parseReviewerVerdict(reply),
      expected,
      `parseReviewerVerdict(${JSON.stringify(reply)}) must be ${JSON.stringify(expected)}`
    )
  }

  const tmpRoot = mkdtempSync(join(tmpdir(), 'cognivein-r8-host-'))
  try {
    const repo = join(tmpRoot, 'repo')
    mkdirSync(repo, { recursive: true })
    execFileSync('git', ['init', '-b', 'main'], { cwd: repo, stdio: 'pipe' })
    execFileSync('git', ['config', 'user.email', 'test@example.com'], { cwd: repo, stdio: 'pipe' })
    execFileSync('git', ['config', 'user.name', 'Test'], { cwd: repo, stdio: 'pipe' })
    writeFileSync(join(repo, 'a.ts'), 'export const a = 1;\n')
    execFileSync('git', ['add', '.'], { cwd: repo, stdio: 'pipe' })
    execFileSync('git', ['commit', '-m', 'init'], { cwd: repo, stdio: 'pipe' })
    const headSha = execFileSync('git', ['rev-parse', 'HEAD'], {
      cwd: repo,
      encoding: 'utf8'
    }).trim()

    const runner: GateRunner = async (opts) => ({
      report: makeSyntheticGateReport({
        status: 'pass',
        oxlintStatus: 'pass',
        commitSha: headSha,
        targetPath: opts.targetPath
      }),
      changedFiles: ['a.ts'],
      diffStat: '1 file',
      repoRoot: repo,
      pinnedBaseSha: headSha,
      isGitRepo: true,
      requireTools: opts.requireTools ?? []
    })

    const makeWorkspaceHost = (storage?: Record<string, JsonValue>) =>
      hostFor({
        ...(storage ? { storage } : {}),
        results: {
          'workspace.list': {
            workspaces: [
              {
                id: context.workspaceId,
                name: context.displayName,
                path: repo,
                kind: 'worktree',
                hostId: 'local',
                branch: 'main'
              }
            ],
            truncated: false
          }
        }
      })

    let sendSeq = 0
    let authorLastReply = 'Bot response'
    let reviewerReply = ''
    const sentVerifyBodies: string[] = []
    const makeBridge = (): BotBridge => ({
      list: async () => [bot, verifierBot, thirdVerifierBot],
      chats: async (botName) => {
        if (botName === 'Sol6.2' || botName === 'Carbon') {
          return [
            { chatId: 'c_r8_rev', title: 'verify', activeAgo: '刚刚', lastReply: reviewerReply }
          ]
        }
        return [
          {
            chatId: sampleChat.chatId,
            title: sampleChat.title,
            activeAgo: '刚刚',
            lastReply: authorLastReply
          }
        ]
      },
      send: async (m) => {
        sendSeq += 1
        if (m.botName === 'Sol6.2' || m.botName === 'Carbon') {
          sentVerifyBodies.push(m.body)
        }
        return {
          messageId: `msg-r8-${sendSeq}`,
          chatId: m.botName === 'Sol6.2' || m.botName === 'Carbon' ? 'c_r8_rev' : sampleChat.chatId
        }
      }
    })

    // 2. End-to-end bidirectional test of ALL 6 new Sol6.2 verdict rows
    const host1 = makeWorkspaceHost()
    const w1 = await mountWorker(
      { default: (loft) => registerWorker(loft, makeBridge(), writeSnapshot, runner) },
      { host: host1, commands, events }
    )
    const vIds = await draft(w1)
    await w1.request('cognivein.branch.dispatch', vIds)
    await w1.request('cognivein.branch.runGate', { ...vIds, targetPath: repo })
    await w1.request('cognivein.branch.generateAuditBrief', { ...vIds })
    const vDisp = await w1.request('cognivein.branch.dispatchBlindVerify', {
      ...vIds,
      verifierBot: 'Sol6.2'
    })
    assert.equal(vDisp.dispatched, true)
    const vDispatchId = vDisp.auditBrief.verifierDispatchId!

    // Rows 1-4 (null): MUST reject BOTH passed and changes_requested and stay dispatched
    for (const [reply, expected] of r8VerdictMatrix.slice(0, 4)) {
      assert.equal(expected, null)
      reviewerReply = reply
      for (const dir of ['passed', 'changes_requested'] as const) {
        await assert.rejects(
          w1.request('cognivein.branch.recordVerifyVerdict', {
            ...vIds,
            verifierBot: 'Sol6.2',
            verdict: dir,
            summary: `reject ${dir}`,
            verifierDispatchId: vDispatchId
          }),
          (e: unknown) => errCode(e) === 'VERIFICATION_UNTRUSTED'
        )
      }
      const st = await w1.request('cognivein.state.get', {})
      const br = st.state.sandboxes
        .find((s) => s.id === vIds.sandboxId)
        ?.branches.find((b) => b.id === vIds.branchId)
      assert.equal(br?.auditBrief?.verifierStatus, 'dispatched')
    }

    // Row 5 (`导出功能尚未完成...\nVERDICT: CHANGES_REQUESTED`): rejects passed, SUCCEEDS on changes_requested!
    reviewerReply = '导出功能尚未完成，保存后文件为空，请修复。\nVERDICT: CHANGES_REQUESTED'
    await assert.rejects(
      w1.request('cognivein.branch.recordVerifyVerdict', {
        ...vIds,
        verifierBot: 'Sol6.2',
        verdict: 'passed',
        summary: 'wrong dir',
        verifierDispatchId: vDispatchId
      }),
      (e: unknown) => errCode(e) === 'VERIFICATION_UNTRUSTED'
    )
    const r5Ok = await w1.request('cognivein.branch.recordVerifyVerdict', {
      ...vIds,
      verifierBot: 'Sol6.2',
      verdict: 'changes_requested',
      summary: 'export incomplete',
      verifierDispatchId: vDispatchId
    })
    assert.equal(r5Ok.branch?.auditBrief?.verifierStatus, 'changes_requested')

    // Row 6 (`上次尚未完成的跨进程复验现已通过。\nVERDICT: PASSED`): fresh brief -> rejects changes_requested, SUCCEEDS on passed!
    await w1.request('cognivein.branch.generateAuditBrief', { ...vIds })
    const vDisp6 = await w1.request('cognivein.branch.dispatchBlindVerify', {
      ...vIds,
      verifierBot: 'Sol6.2'
    })
    const vDispatchId6 = vDisp6.auditBrief.verifierDispatchId!
    reviewerReply = '上次尚未完成的跨进程复验现已通过。\nVERDICT: PASSED'
    await assert.rejects(
      w1.request('cognivein.branch.recordVerifyVerdict', {
        ...vIds,
        verifierBot: 'Sol6.2',
        verdict: 'changes_requested',
        summary: 'wrong dir',
        verifierDispatchId: vDispatchId6
      }),
      (e: unknown) => errCode(e) === 'VERIFICATION_UNTRUSTED'
    )
    const r6Ok = await w1.request('cognivein.branch.recordVerifyVerdict', {
      ...vIds,
      verifierBot: 'Sol6.2',
      verdict: 'passed',
      summary: 'cross-process verified',
      verifierDispatchId: vDispatchId6
    })
    assert.equal(r6Ok.branch?.auditBrief?.verifierStatus, 'passed')

    // 3. Long (>240-char) reply where `VERDICT: PASSED` starts at char 226 -> reload state.get stays verified!
    const longIds = await draft(w1)
    await w1.request('cognivein.branch.dispatch', longIds)
    await w1.request('cognivein.branch.runGate', { ...longIds, targetPath: repo })
    await w1.request('cognivein.branch.generateAuditBrief', { ...longIds })
    const longDisp = await w1.request('cognivein.branch.dispatchBlindVerify', {
      ...longIds,
      verifierBot: 'Sol6.2'
    })
    const longReply =
      'I reproduced the lifecycle in a fresh workspace. The reviewer received only the brief in a new chat. I verified that correcting an existing reply and deleting a second reply survived both synchronizations and a cold restart.\nVERDICT: PASSED'
    assert.ok(longReply.indexOf('VERDICT: PASSED') > 200)
    reviewerReply = longReply
    const longVerdict = await w1.request('cognivein.branch.recordVerifyVerdict', {
      ...longIds,
      verifierBot: 'Sol6.2',
      verdict: 'passed',
      summary: 'Long reply verified',
      verifierDispatchId: longDisp.auditBrief.verifierDispatchId!
    })
    assert.equal(longVerdict.branch?.auditBrief?.verifierStatus, 'passed')
    const longKey = `${longIds.sandboxId}/${longIds.branchId}`
    const stLongSame = await w1.request('cognivein.state.get', {})
    assert.equal(
      stLongSame.verifiedAuditBranches?.[longKey],
      true,
      'Long (>200 chars) passed reply MUST stay verifiedAuditBranches=true on state.get'
    )

    // Cold-restart two-key reload of the long-reply verified branch MUST stay true, while untrusted tampered branch is false!
    const longTwoKeys: Record<string, JsonValue> = {
      [STORE_KEY]: JSON.parse(JSON.stringify(host1.data().storage[STORE_KEY])) as JsonValue,
      [GATE_META_KEY]: JSON.parse(JSON.stringify(host1.data().storage[GATE_META_KEY])) as JsonValue
    }
    const hostLongReload = makeWorkspaceHost(longTwoKeys)
    const wLongReload = await mountWorker(
      { default: (loft) => registerWorker(loft, makeBridge(), writeSnapshot, runner) },
      { host: hostLongReload, commands, events }
    )
    const stLongCold = await wLongReload.request('cognivein.state.get', {})
    assert.equal(
      stLongCold.verifiedAuditBranches?.[longKey],
      true,
      'Long (>200 chars) passed reply MUST remain verifiedAuditBranches=true after cold restart'
    )
    await wLongReload.deactivate()

    // Tampered store claiming passed without GATE_META_KEY ledger entry MUST still report verifiedAuditBranches=false
    const tamperedMeta = JSON.parse(JSON.stringify(longTwoKeys[GATE_META_KEY])) as Record<
      string,
      unknown
    >
    tamperedMeta.branches = {}
    const hostTampered = makeWorkspaceHost({
      [STORE_KEY]: JSON.parse(JSON.stringify(longTwoKeys[STORE_KEY])) as JsonValue,
      [GATE_META_KEY]: tamperedMeta as JsonValue
    })
    const wTampered = await mountWorker(
      { default: (loft) => registerWorker(loft, makeBridge(), writeSnapshot, runner) },
      { host: hostTampered, commands, events }
    )
    const stTampered = await wTampered.request('cognivein.state.get', {})
    assert.equal(stTampered.verifiedAuditBranches?.[longKey], false)
    await wTampered.deactivate()

    // 4. Verbatim legacy (Round-6 style) pending auditBrief dispatch: sent body === stored === returned === bound file!
    const legIds = await draft(w1)
    await w1.request('cognivein.branch.dispatch', legIds)
    const legOpen = await w1.request('cognivein.sandbox.openInEditor', {
      sandboxId: legIds.sandboxId
    })
    const legFile = legOpen.filePath!
    await w1.request('cognivein.branch.runGate', { ...legIds, targetPath: repo })
    await w1.request('cognivein.branch.generateAuditBrief', { ...legIds })

    // Simulate Round-6 stored pending brief using the legacy last bullet (without `VERDICT: PASSED`)
    const legTwoKeys: Record<string, JsonValue> = {
      [STORE_KEY]: JSON.parse(JSON.stringify(host1.data().storage[STORE_KEY])) as JsonValue,
      [GATE_META_KEY]: JSON.parse(JSON.stringify(host1.data().storage[GATE_META_KEY])) as JsonValue
    }
    const legStoreObj = legTwoKeys[STORE_KEY] as unknown as { sandboxes: CogniVeinSandbox[] }
    const legSb = legStoreObj.sandboxes.find((s) => s.id === legIds.sandboxId)!
    const legBr = legSb.branches.find((b) => b.id === legIds.branchId)!
    const legacyBriefMarkdown = legBr.auditBrief!.briefMarkdown.replace(
      /- \[ \] Record an explicit independent verdict.*$/m,
      '- [ ] Record an explicit independent verdict (`passed` or `changes_requested`) with concise evidence.'
    )
    assert.equal(legacyBriefMarkdown.includes('VERDICT: PASSED'), false)
    legBr.auditBrief!.briefMarkdown = legacyBriefMarkdown
    writeFileSync(legFile, `${JSON.stringify(legSb, null, 2)}\n`)

    const hostLeg = makeWorkspaceHost(legTwoKeys)
    const wLeg = await mountWorker(
      { default: (loft) => registerWorker(loft, makeBridge(), writeSnapshot, runner) },
      { host: hostLeg, commands, events }
    )
    const prevSentLen = sentVerifyBodies.length
    const legDisp = await wLeg.request('cognivein.branch.dispatchBlindVerify', {
      ...legIds,
      verifierBot: 'Sol6.2'
    })
    assert.equal(legDisp.dispatched, true)
    assert.equal(sentVerifyBodies.length, prevSentLen + 1)
    const actualSentBody = sentVerifyBodies[sentVerifyBodies.length - 1]
    assert.equal(
      actualSentBody,
      legacyBriefMarkdown,
      'dispatchBlindVerify MUST send legacy stored auditBrief.briefMarkdown verbatim byte-for-byte'
    )
    assert.equal(legDisp.auditBrief.briefMarkdown, actualSentBody)
    const legFileAfter = JSON.parse(readFileSync(legFile, 'utf8')) as CogniVeinSandbox
    assert.equal(
      legFileAfter.branches.find((b) => b.id === legIds.branchId)?.auditBrief?.briefMarkdown,
      actualSentBody
    )
    await wLeg.deactivate()

    // 5. Full 3-step synced-reply baseline deletion (with & without 2nd syncReply, deleting HOST_NEW and Bot response,
    //    PLUS concurrent UNSEEN_NEW preserved across both same-process AND cold restart!)
    for (const variant of [
      'delete_host_new_no_2nd_sync',
      'delete_bot_response_with_2nd_sync'
    ] as const) {
      const sIds = await draft(w1)
      await w1.request('cognivein.branch.dispatch', sIds)
      const rOrig = await w1.request('cognivein.branch.addManualReply', {
        ...sIds,
        author: '我',
        content: 'ORIGINAL',
        role: 'owner'
      })
      const origReplyId = rOrig.branch.replies[0].id
      const rDel = await w1.request('cognivein.branch.addManualReply', {
        ...sIds,
        author: '我',
        content: 'DELETE_ME',
        role: 'owner'
      })
      const delReplyId = rDel.branch.replies[1].id

      const openedS = await w1.request('cognivein.sandbox.openInEditor', {
        sandboxId: sIds.sandboxId
      })
      const sFile = openedS.filePath!
      await w1.request('cognivein.branch.runGate', { ...sIds, targetPath: repo })
      await w1.request('cognivein.branch.generateAuditBrief', { ...sIds })

      // Editor mounts & finishes initial syncDoc
      const initialDiskDoc = JSON.parse(readFileSync(sFile, 'utf8')) as CogniVeinSandbox
      await w1.request('cognivein.sandbox.syncDoc', { sandbox: initialDiskDoc })

      // Step 1: Sidebar adds HOST_NEW; Editor calls syncReply (pulls HOST_NEW + Bot response), commits & confirms baseline!
      authorLastReply = `Bot response (${variant})`
      const rHostNew = await w1.request('cognivein.branch.addManualReply', {
        ...sIds,
        author: '我',
        content: 'HOST_NEW',
        role: 'owner'
      })
      const hostNewId = rHostNew.branch.replies.find((r) => r.content === 'HOST_NEW')!.id
      const sr1 = await w1.request('cognivein.branch.syncReply', sIds)
      const botRespId = sr1.branch.replies.find((r) => r.content === authorLastReply)!.id
      assert.equal(sr1.branch.replies.length, 4)

      // Editor writes merged doc to file and confirms mutually visible baseline (zero STORE_KEY writes)
      writeFileSync(sFile, `${JSON.stringify(sr1.sandbox, null, 2)}\n`)
      const storeBeforeConfirm = JSON.stringify(host1.data().storage[STORE_KEY])
      await w1.request(
        'cognivein.sandbox.confirmFileBaseline' as never,
        {
          sandbox: sr1.sandbox
        } as never
      )
      assert.equal(
        JSON.stringify(host1.data().storage[STORE_KEY]),
        storeBeforeConfirm,
        'confirmFileBaseline MUST NOT write STORE_KEY'
      )

      // Step 2: External save edits titles, shortens ORIGINAL -> FIX, deletes DELETE_ME and HOST_NEW (or Bot response)
      await new Promise((res) => setTimeout(res, 15))
      const extDoc = JSON.parse(readFileSync(sFile, 'utf8')) as CogniVeinSandbox
      const editTs = Date.now()
      extDoc.title = 'USER_SANDBOX_TITLE_R8'
      const extBr = extDoc.branches.find((b) => b.id === sIds.branchId)!
      extBr.title = 'USER_BRANCH_TITLE_R8'
      const keepId = variant === 'delete_host_new_no_2nd_sync' ? botRespId : hostNewId
      const dropId = variant === 'delete_host_new_no_2nd_sync' ? hostNewId : botRespId
      extBr.replies = [
        { ...extBr.replies.find((r) => r.id === origReplyId)!, content: 'FIX', capturedAt: editTs },
        extBr.replies.find((r) => r.id === keepId)!
      ]
      extBr.updatedAt = editTs
      extDoc.updatedAt = editTs
      writeFileSync(sFile, `${JSON.stringify(extDoc, null, 2)}\n`)

      if (variant === 'delete_bot_response_with_2nd_sync') {
        // Even if Editor clicks syncReply a 2nd time and confirms its edited doc (lacking dropId),
        // monotonic baseline MUST NOT forget dropId!
        await w1.request('cognivein.branch.syncReply', sIds)
        await w1.request(
          'cognivein.sandbox.confirmFileBaseline' as never,
          {
            sandbox: extDoc
          } as never
        )
      }

      // Sidebar concurrently adds UNSEEN_NEW AFTER Step 1 (never written to disk or confirmed by Editor!)
      const rUnseen = await w1.request('cognivein.branch.addManualReply', {
        ...sIds,
        author: '我',
        content: 'UNSEEN_NEW',
        role: 'owner'
      })
      const unseenNewId = rUnseen.branch.replies.find((r) => r.content === 'UNSEEN_NEW')!.id

      // Step 3: Cold restart handing ONLY STORE_KEY + GATE_META_KEY to brand-new Worker -> dispatchBlindVerify!
      const coldKeys: Record<string, JsonValue> = {
        [STORE_KEY]: JSON.parse(JSON.stringify(host1.data().storage[STORE_KEY])) as JsonValue,
        [GATE_META_KEY]: JSON.parse(
          JSON.stringify(host1.data().storage[GATE_META_KEY])
        ) as JsonValue
      }
      const hostColdR8 = makeWorkspaceHost(coldKeys)
      const wColdR8 = await mountWorker(
        { default: (loft) => registerWorker(loft, makeBridge(), writeSnapshot, runner) },
        { host: hostColdR8, commands, events }
      )
      await wColdR8.request('cognivein.state.get', {})
      const dispColdR8 = await wColdR8.request('cognivein.branch.dispatchBlindVerify', {
        ...sIds,
        verifierBot: 'Sol6.2'
      })
      assert.equal(dispColdR8.dispatched, true)

      const diskAfterCold = JSON.parse(readFileSync(sFile, 'utf8')) as CogniVeinSandbox
      assert.equal(diskAfterCold.title, 'USER_SANDBOX_TITLE_R8')
      const brAfterCold = diskAfterCold.branches.find((b) => b.id === sIds.branchId)!
      assert.equal(brAfterCold.title, 'USER_BRANCH_TITLE_R8')
      assert.equal(brAfterCold.auditBrief?.verifierStatus, 'dispatched')
      assert.equal(brAfterCold.replies.find((r) => r.id === origReplyId)?.content, 'FIX')
      assert.equal(
        brAfterCold.replies.some((r) => r.id === delReplyId),
        false,
        'DELETE_ME must stay deleted'
      )
      assert.equal(
        brAfterCold.replies.some((r) => r.id === dropId),
        false,
        `Synced reply (${variant}) deleted on disk MUST NOT be resurrected on dispatchBlindVerify`
      )
      assert.equal(
        brAfterCold.replies.some((r) => r.id === keepId),
        true,
        'Kept synced reply must remain on disk'
      )
      assert.equal(
        brAfterCold.replies.some((r) => r.id === unseenNewId),
        true,
        'Concurrent UNSEEN_NEW added on host after Step 1 MUST be preserved on disk'
      )
      await wColdR8.deactivate()

      // Same-process runGate check too (reset disk to extDoc, runGate in w1)
      writeFileSync(sFile, `${JSON.stringify(extDoc, null, 2)}\n`)
      await w1.request('cognivein.branch.runGate', { ...sIds, targetPath: repo })
      const diskAfterGate = JSON.parse(readFileSync(sFile, 'utf8')) as CogniVeinSandbox
      const brAfterGate = diskAfterGate.branches.find((b) => b.id === sIds.branchId)!
      assert.equal(
        brAfterGate.replies.some((r) => r.id === dropId),
        false,
        `Same-process runGate MUST NOT resurrect deleted synced reply (${variant})`
      )
      assert.equal(
        brAfterGate.replies.some((r) => r.id === unseenNewId),
        true,
        'Same-process runGate MUST preserve concurrent UNSEEN_NEW'
      )
    }

    // 6. Legacy Round-6 two-key fixture (NO fileBaselines in GATE_META_KEY): disk edit first, then host adds HOST_NEW ->
    //    dispatchBlindVerify MUST merge HOST_NEW onto disk while preserving disk titles & FIX!
    const legFbIds = await draft(w1)
    await w1.request('cognivein.branch.dispatch', legFbIds)
    const lr1 = await w1.request('cognivein.branch.addManualReply', {
      ...legFbIds,
      author: '我',
      content: 'ORIGINAL',
      role: 'owner'
    })
    const legOrigId = lr1.branch.replies[0].id
    const legOpened = await w1.request('cognivein.sandbox.openInEditor', {
      sandboxId: legFbIds.sandboxId
    })
    const legFbFile = legOpened.filePath!
    await w1.request('cognivein.branch.runGate', { ...legFbIds, targetPath: repo })
    await w1.request('cognivein.branch.generateAuditBrief', { ...legFbIds })

    // Disk correction happens first
    await new Promise((res) => setTimeout(res, 15))
    const legDiskEdited = JSON.parse(readFileSync(legFbFile, 'utf8')) as CogniVeinSandbox
    const legEditTs = Date.now()
    legDiskEdited.title = 'LEGACY_DISK_SANDBOX_TITLE'
    const legDiskBr = legDiskEdited.branches.find((b) => b.id === legFbIds.branchId)!
    legDiskBr.title = 'LEGACY_DISK_BRANCH_TITLE'
    legDiskBr.replies = [{ ...legDiskBr.replies[0], content: 'FIX', capturedAt: legEditTs }]
    legDiskBr.updatedAt = legEditTs
    legDiskEdited.updatedAt = legEditTs
    writeFileSync(legFbFile, `${JSON.stringify(legDiskEdited, null, 2)}\n`)

    // Host adds HOST_NEW AFTER disk edit (never written to file!)
    await new Promise((res) => setTimeout(res, 15))
    const lrHostNew = await w1.request('cognivein.branch.addManualReply', {
      ...legFbIds,
      author: '我',
      content: 'HOST_NEW_LEGACY',
      role: 'owner'
    })
    const legHostNewId = lrHostNew.branch.replies.find((r) => r.content === 'HOST_NEW_LEGACY')!.id

    // Strip fileBaselines to simulate Round-6 two-key fixture and dispatchBlindVerify in new process
    const r6Meta = JSON.parse(JSON.stringify(host1.data().storage[GATE_META_KEY])) as Record<
      string,
      unknown
    >
    delete r6Meta.fileBaselines
    const hostR6 = makeWorkspaceHost({
      [STORE_KEY]: JSON.parse(JSON.stringify(host1.data().storage[STORE_KEY])) as JsonValue,
      [GATE_META_KEY]: r6Meta as JsonValue
    })
    const wR6 = await mountWorker(
      { default: (loft) => registerWorker(loft, makeBridge(), writeSnapshot, runner) },
      { host: hostR6, commands, events }
    )
    await wR6.request('cognivein.state.get', {})
    const r6Disp = await wR6.request('cognivein.branch.dispatchBlindVerify', {
      ...legFbIds,
      verifierBot: 'Sol6.2'
    })
    assert.equal(r6Disp.dispatched, true)

    const r6DiskAfter = JSON.parse(readFileSync(legFbFile, 'utf8')) as CogniVeinSandbox
    assert.equal(r6DiskAfter.title, 'LEGACY_DISK_SANDBOX_TITLE')
    const r6BrAfter = r6DiskAfter.branches.find((b) => b.id === legFbIds.branchId)!
    assert.equal(r6BrAfter.title, 'LEGACY_DISK_BRANCH_TITLE')
    assert.equal(r6BrAfter.replies.find((r) => r.id === legOrigId)?.content, 'FIX')
    assert.equal(
      r6BrAfter.replies.some((r) => r.id === legHostNewId),
      true,
      'Legacy two-key fixture without fileBaselines MUST merge HOST_NEW onto disk while preserving disk edits'
    )
    await wR6.deactivate()
    await w1.deactivate()
  } finally {
    rmSync(tmpRoot, { recursive: true, force: true })
  }
})

test('Round-9 Host P1: markdown lead-in verdict normalization, raw indentation preservation, cold-reopen UNSEEN_NEW preservation & post-flush baseline confirmation', async () => {
  const errCode = (e: unknown) => (e as { code?: string })?.code

  // 1. Unit checks for ALL 6 exact Sol6.2 Round-8 verdict cases + Markdown / fail-closed conflict controls
  const r9VerdictMatrix: Array<[string, 'passed' | 'changes_requested' | null]> = [
    [
      '**上轮裁决：**\nVERDICT: PASSED\n\n上轮结论遗漏了回复丢失问题，本轮裁决：\nVERDICT: CHANGES_REQUESTED',
      null
    ],
    ['上轮结论提到的数据丢失已修复，现给出本轮裁决：\nVERDICT: PASSED', 'passed'],
    ['**上轮裁决：**\nVERDICT: PASSED\n\n本轮发现数据丢失，请勿合入。', null],
    ['## Previous verdict\nVERDICT: PASSED\n\nDo not merge, still broken.', null],
    [
      '    VERDICT: PASSED\n\nThis is the old verdict. Do not merge. I found a data-loss bug.',
      null
    ],
    ['    VERDICT: CHANGES_REQUESTED\n\nOld rejection, now fixed.', null],
    // Additional controls (fail-closed conflict rejection + blockquote positive control)
    ['**Previous verdict**\nVERDICT: PASSED\n\nDo not merge.', null],
    ['- **上轮裁决：**\nVERDICT: PASSED\n\n- **本轮裁决：**\nVERDICT: CHANGES_REQUESTED', null],
    [
      '> **上轮裁决：**\n> VERDICT: PASSED\n\n上轮结论遗漏了回复丢失问题，本轮裁决：\nVERDICT: CHANGES_REQUESTED',
      'changes_requested'
    ],
    ['我反对本轮结论：\nVERDICT: PASSED\n请勿合入。', null],
    ['VERDICT: PASSED\nVERDICT: CHANGES_REQUESTED', null]
  ]
  for (const [reply, expected] of r9VerdictMatrix) {
    assert.equal(
      parseReviewerVerdict(reply),
      expected,
      `parseReviewerVerdict(${JSON.stringify(reply)}) must be ${JSON.stringify(expected)}`
    )
  }

  const tmpRoot = mkdtempSync(join(tmpdir(), 'cognivein-r9-host-'))
  try {
    const repo = join(tmpRoot, 'repo')
    mkdirSync(repo, { recursive: true })
    execFileSync('git', ['init', '-b', 'main'], { cwd: repo, stdio: 'pipe' })
    execFileSync('git', ['config', 'user.email', 'test@example.com'], { cwd: repo, stdio: 'pipe' })
    execFileSync('git', ['config', 'user.name', 'Test'], { cwd: repo, stdio: 'pipe' })
    writeFileSync(join(repo, 'a.ts'), 'export const a = 1;\n')
    execFileSync('git', ['add', '.'], { cwd: repo, stdio: 'pipe' })
    execFileSync('git', ['commit', '-m', 'init'], { cwd: repo, stdio: 'pipe' })
    const headSha = execFileSync('git', ['rev-parse', 'HEAD'], {
      cwd: repo,
      encoding: 'utf8'
    }).trim()

    let msgSeq = 0
    let reviewerReply = ''
    let authorLastReply = 'Bot response'
    const makeBridge = (): BotBridge => ({
      list: async () => [bot, verifierBot, thirdVerifierBot],
      chats: async (botName) => {
        if (botName === 'Sol6.2' || botName === 'Carbon') {
          return [
            { chatId: 'c_r9_rev', title: 'verify', activeAgo: '刚刚', lastReply: reviewerReply }
          ]
        }
        return [
          {
            chatId: sampleChat.chatId,
            title: sampleChat.title,
            activeAgo: '刚刚',
            lastReply: authorLastReply
          }
        ]
      },
      send: async (mail) => {
        msgSeq += 1
        return {
          messageId: `msg-r9-${msgSeq}`,
          chatId:
            mail.botName === 'Sol6.2' || mail.botName === 'Carbon' ? 'c_r9_rev' : sampleChat.chatId
        }
      }
    })
    const runner: GateRunner = async (opts) => ({
      report: makeSyntheticGateReport({
        status: 'pass',
        oxlintStatus: 'pass',
        commitSha: headSha,
        targetPath: opts.targetPath
      }),
      changedFiles: ['a.ts'],
      diffStat: '1 file',
      repoRoot: repo,
      pinnedBaseSha: headSha,
      isGitRepo: true,
      requireTools: opts.requireTools ?? []
    })
    const makeWorkspaceHost = (storage?: Record<string, JsonValue>) =>
      hostFor({
        ...(storage ? { storage } : {}),
        results: {
          'workspace.list': {
            workspaces: [
              {
                id: context.workspaceId,
                name: context.displayName,
                path: repo,
                kind: 'worktree',
                hostId: 'local',
                branch: 'main'
              }
            ],
            truncated: false
          }
        }
      })

    const host1 = makeWorkspaceHost()
    const w1 = await mountWorker(
      { default: (loft) => registerWorker(loft, makeBridge(), writeSnapshot, runner) },
      { host: host1, commands, events }
    )

    // 2. End-to-end RPC bidirectional verification of ALL 6 Sol6.2 Round-8 verdict cases
    const vIds = await draft(w1)
    await w1.request('cognivein.branch.dispatch', vIds)
    await w1.request('cognivein.branch.runGate', { ...vIds, targetPath: repo })
    await w1.request('cognivein.branch.generateAuditBrief', { ...vIds })
    const vDisp = await w1.request('cognivein.branch.dispatchBlindVerify', {
      ...vIds,
      verifierBot: 'Sol6.2'
    })
    const vDispatchId = vDisp.auditBrief.verifierDispatchId!

    // Cases 3-6 (all null, INCLUDING 4-space indented line 1!) MUST reject BOTH passed & changes_requested
    for (const [reply, expected] of r9VerdictMatrix.slice(2, 6)) {
      assert.equal(expected, null)
      reviewerReply = reply
      for (const dir of ['passed', 'changes_requested'] as const) {
        await assert.rejects(
          w1.request('cognivein.branch.recordVerifyVerdict', {
            ...vIds,
            verifierBot: 'Sol6.2',
            verdict: dir,
            summary: `reject ${dir}`,
            verifierDispatchId: vDispatchId
          }),
          (e: unknown) => errCode(e) === 'VERIFICATION_UNTRUSTED'
        )
      }
      const st = await w1.request('cognivein.state.get', {})
      const br = st.state.sandboxes
        .find((s) => s.id === vIds.sandboxId)
        ?.branches.find((b) => b.id === vIds.branchId)
      assert.equal(br?.auditBrief?.verifierStatus, 'dispatched')
    }

    // Case 1 (Round-10 fail-closed rule): dual conflicting top-level verdicts MUST reject BOTH passed & changes_requested
    reviewerReply = r9VerdictMatrix[0][0]
    for (const dir of ['passed', 'changes_requested'] as const) {
      await assert.rejects(
        w1.request('cognivein.branch.recordVerifyVerdict', {
          ...vIds,
          verifierBot: 'Sol6.2',
          verdict: dir,
          summary: `must reject conflicting dual verdict (${dir})`,
          verifierDispatchId: vDispatchId
        }),
        (e: unknown) => errCode(e) === 'VERIFICATION_UNTRUSTED'
      )
    }
    // Positive control: quoting prior verdict inside `>` blockquote allows unambiguous `changes_requested`
    reviewerReply =
      '> **上轮裁决：**\n> VERDICT: PASSED\n\n上轮结论遗漏了回复丢失问题，本轮裁决：\nVERDICT: CHANGES_REQUESTED'
    const c1Ok = await w1.request('cognivein.branch.recordVerifyVerdict', {
      ...vIds,
      verifierBot: 'Sol6.2',
      verdict: 'changes_requested',
      summary: 'current verdict is changes_requested with quoted prior verdict',
      verifierDispatchId: vDispatchId
    })
    assert.equal(c1Ok.branch?.auditBrief?.verifierStatus, 'changes_requested')

    // Case 2: 上轮结论提到的数据丢失已修复，现给出本轮裁决：\nVERDICT: PASSED -> rejects changes_requested, SUCCEEDS passed
    await w1.request('cognivein.branch.generateAuditBrief', { ...vIds })
    const vDisp2 = await w1.request('cognivein.branch.dispatchBlindVerify', {
      ...vIds,
      verifierBot: 'Sol6.2'
    })
    const vDispatchId2 = vDisp2.auditBrief.verifierDispatchId!
    reviewerReply = r9VerdictMatrix[1][0]
    await assert.rejects(
      w1.request('cognivein.branch.recordVerifyVerdict', {
        ...vIds,
        verifierBot: 'Sol6.2',
        verdict: 'changes_requested',
        summary: 'must reject changes_requested',
        verifierDispatchId: vDispatchId2
      }),
      (e: unknown) => errCode(e) === 'VERIFICATION_UNTRUSTED'
    )
    const c2Ok = await w1.request('cognivein.branch.recordVerifyVerdict', {
      ...vIds,
      verifierBot: 'Sol6.2',
      verdict: 'passed',
      summary: 'current verdict is passed',
      verifierDispatchId: vDispatchId2
    })
    assert.equal(c2Ok.branch?.auditBrief?.verifierStatus, 'passed')

    // 3. Exact Sol6.2 cold-reopen sequence (Steps 1-4) for BOTH UNSEEN_NEW timings:
    //    (a) UNSEEN_NEW added before closing editor, (b) UNSEEN_NEW added AFTER closing editor (T_host > T_disk)
    for (const timing of ['unseen_before_close', 'unseen_after_close'] as const) {
      const sIds = await draft(w1)
      await w1.request('cognivein.branch.dispatch', sIds)
      const rOrig = await w1.request('cognivein.branch.addManualReply', {
        ...sIds,
        author: '我',
        content: 'ORIGINAL',
        role: 'owner'
      })
      const origId = rOrig.branch.replies[0].id
      const rDel = await w1.request('cognivein.branch.addManualReply', {
        ...sIds,
        author: '我',
        content: 'DELETE_ME',
        role: 'owner'
      })
      const delId = rDel.branch.replies[1].id

      const opened = await w1.request('cognivein.sandbox.openInEditor', {
        sandboxId: sIds.sandboxId
      })
      const sFile = opened.filePath!
      await w1.request('cognivein.branch.runGate', { ...sIds, targetPath: repo })
      await w1.request('cognivein.branch.generateAuditBrief', { ...sIds })

      // Initial mount syncDoc
      const mountDiskDoc = JSON.parse(readFileSync(sFile, 'utf8')) as CogniVeinSandbox
      await w1.request('cognivein.sandbox.syncDoc', { sandbox: mountDiskDoc })

      // Sidebar adds HOST_NEW; Editor calls syncReply (pulls HOST_NEW + Bot response)
      authorLastReply = `Bot response (${timing})`
      const rHostNew = await w1.request('cognivein.branch.addManualReply', {
        ...sIds,
        author: '我',
        content: 'HOST_NEW',
        role: 'owner'
      })
      const hostNewId = rHostNew.branch.replies.find((r) => r.content === 'HOST_NEW')!.id
      const sr = await w1.request('cognivein.branch.syncReply', sIds)
      const botRespId = sr.branch.replies.find((r) => r.content === authorLastReply)!.id

      // Pre-flush window check: BEFORE flush & confirmFileBaseline, openInEditor MUST write all 4 replies!
      const diskBeforeFlush = JSON.parse(readFileSync(sFile, 'utf8')) as CogniVeinSandbox
      assert.equal(diskBeforeFlush.branches.find((b) => b.id === sIds.branchId)!.replies.length, 2)
      await w1.request('cognivein.sandbox.openInEditor', { sandboxId: sIds.sandboxId })
      const diskAfterPreFlushOpen = JSON.parse(readFileSync(sFile, 'utf8')) as CogniVeinSandbox
      assert.equal(
        diskAfterPreFlushOpen.branches.find((b) => b.id === sIds.branchId)!.replies.length,
        4,
        'openInEditor during pre-flush window MUST preserve all 4 replies'
      )

      // Reset file back to the 4 flushed replies and confirm baseline after flush (without UNSEEN_NEW)
      writeFileSync(sFile, `${JSON.stringify(sr.sandbox, null, 2)}\n`)
      let unseenId = ''
      if (timing === 'unseen_before_close') {
        const rUnseen = await w1.request('cognivein.branch.addManualReply', {
          ...sIds,
          author: '我',
          content: 'UNSEEN_NEW',
          role: 'owner'
        })
        unseenId = rUnseen.branch.replies.find((r) => r.content === 'UNSEEN_NEW')!.id
      }
      await w1.request(
        'cognivein.sandbox.confirmFileBaseline' as never,
        { sandbox: sr.sandbox } as never
      )

      // External edit on disk: ORIGINAL -> FIX (same ID), delete DELETE_ME & HOST_NEW, update titles
      await new Promise((res) => setTimeout(res, 15))
      const extDoc = JSON.parse(readFileSync(sFile, 'utf8')) as CogniVeinSandbox
      const extTs = Date.now()
      extDoc.title = `USER_SANDBOX_TITLE_${timing}`
      const extBr = extDoc.branches.find((b) => b.id === sIds.branchId)!
      extBr.title = `USER_BRANCH_TITLE_${timing}`
      extBr.replies = [
        { ...extBr.replies.find((r) => r.id === origId)!, content: 'FIX', capturedAt: extTs },
        extBr.replies.find((r) => r.id === botRespId)!
      ]
      extBr.updatedAt = extTs
      extDoc.updatedAt = extTs
      writeFileSync(sFile, `${JSON.stringify(extDoc, null, 2)}\n`)

      if (timing === 'unseen_after_close') {
        await new Promise((res) => setTimeout(res, 20))
        const rUnseen = await w1.request('cognivein.branch.addManualReply', {
          ...sIds,
          author: '我',
          content: 'UNSEEN_NEW',
          role: 'owner'
        })
        unseenId = rUnseen.branch.replies.find((r) => r.content === 'UNSEEN_NEW')!.id
      }

      // Cold restart new process with ONLY STORE_KEY + GATE_META_KEY + same bound file!
      const coldKeys: Record<string, JsonValue> = {
        [STORE_KEY]: JSON.parse(JSON.stringify(host1.data().storage[STORE_KEY])) as JsonValue,
        [GATE_META_KEY]: JSON.parse(
          JSON.stringify(host1.data().storage[GATE_META_KEY])
        ) as JsonValue
      }
      const hostCold = makeWorkspaceHost(coldKeys)
      const wCold = await mountWorker(
        { default: (loft) => registerWorker(loft, makeBridge(), writeSnapshot, runner) },
        { host: hostCold, commands, events }
      )

      // Verify state.get exposes fileBaselines WITHOUT UNSEEN_NEW
      const coldState = (await wCold.request('cognivein.state.get', {})) as unknown as {
        fileBaselines?: Record<string, { branches: Record<string, { replyIds: string[] }> }>
      }
      const baselineReplyIds =
        coldState.fileBaselines?.[sIds.sandboxId]?.branches?.[sIds.branchId]?.replyIds ?? []
      assert.equal(baselineReplyIds.includes(delId), true)
      assert.equal(baselineReplyIds.includes(hostNewId), true)
      assert.equal(
        baselineReplyIds.includes(unseenId),
        false,
        'Persisted file baseline MUST NOT contain UNSEEN_NEW before disk has it'
      )

      // Step 3/4a: Initial cold-reopen syncDoc with diskDoc ([FIX, Bot response], NO UNSEEN_NEW)
      const sync1 = await wCold.request('cognivein.sandbox.syncDoc', { sandbox: extDoc })
      const sync1Br = sync1.sandbox.branches.find((b) => b.id === sIds.branchId)!
      assert.equal(sync1.sandbox.title, `USER_SANDBOX_TITLE_${timing}`)
      assert.equal(sync1Br.title, `USER_BRANCH_TITLE_${timing}`)
      assert.equal(sync1Br.replies.find((r) => r.id === origId)?.content, 'FIX')
      assert.equal(
        sync1Br.replies.some((r) => r.id === delId),
        false
      )
      assert.equal(
        sync1Br.replies.some((r) => r.id === hostNewId),
        false
      )
      assert.equal(
        sync1Br.replies.some((r) => r.id === botRespId),
        true
      )
      assert.equal(
        sync1Br.replies.some((r) => r.id === unseenId),
        true,
        `Cold-reopen syncDoc (${timing}) MUST preserve UNSEEN_NEW in STORE_KEY`
      )

      // CRITICAL: GATE_META_KEY file baseline MUST NOT insert UNSEEN_NEW after syncDoc!
      const metaAfterSync1 = hostCold.data().storage[GATE_META_KEY] as unknown as {
        fileBaselines?: Record<
          string,
          { branches: Record<string, { replies: Record<string, string> }> }
        >
      }
      const fbRepliesAfterSync1 =
        metaAfterSync1.fileBaselines?.[sIds.sandboxId]?.branches?.[sIds.branchId]?.replies ?? {}
      assert.equal(
        unseenId in fbRepliesAfterSync1,
        false,
        `syncDoc MUST NEVER insert UNSEEN_NEW into GATE_META_KEY file baseline (${timing})`
      )

      // Step 4b: Recompile summary pushes syncDoc WITHOUT UNSEEN_NEW (deferBaselineConfirm=true) ->
      //          MUST STILL preserve UNSEEN_NEW in STORE_KEY and NOT wipe it via src/graph.ts!
      const recompiledDoc = JSON.parse(JSON.stringify(extDoc)) as CogniVeinSandbox
      const recBr = recompiledDoc.branches.find((b) => b.id === sIds.branchId)!
      recBr.contextBrief = `RECOMPILED_BRIEF_${timing}`
      recBr.updatedAt = Date.now() + 50
      recompiledDoc.updatedAt = recBr.updatedAt
      const sync2 = await wCold.request(
        'cognivein.sandbox.syncDoc' as never,
        { sandbox: recompiledDoc, deferBaselineConfirm: true } as never
      )
      const sync2Br = (sync2 as { sandbox: CogniVeinSandbox }).sandbox.branches.find(
        (b) => b.id === sIds.branchId
      )!
      assert.equal(sync2Br.contextBrief, `RECOMPILED_BRIEF_${timing}`)
      assert.equal(
        sync2Br.replies.some((r) => r.id === unseenId),
        true,
        `recompileSummary syncDoc (${timing}) MUST NOT wipe UNSEEN_NEW from STORE_KEY`
      )

      // Disk saved with recompiled contextBrief (still lacking UNSEEN_NEW) -> dispatchBlindVerify & recordVerifyVerdict
      writeFileSync(sFile, `${JSON.stringify(recompiledDoc, null, 2)}\n`)
      const dispCold = await wCold.request('cognivein.branch.dispatchBlindVerify', {
        ...sIds,
        verifierBot: 'Sol6.2'
      })
      assert.equal(dispCold.dispatched, true)
      reviewerReply = '本轮复验通过。\nVERDICT: PASSED'
      const verdCold = await wCold.request('cognivein.branch.recordVerifyVerdict', {
        ...sIds,
        verifierBot: 'Sol6.2',
        verdict: 'passed',
        summary: 'R9 verified',
        verifierDispatchId: dispCold.auditBrief.verifierDispatchId!
      })
      assert.equal(verdCold.branch?.auditBrief?.verifierStatus, 'passed')

      const finalDisk = JSON.parse(readFileSync(sFile, 'utf8')) as CogniVeinSandbox
      const finalBr = finalDisk.branches.find((b) => b.id === sIds.branchId)!
      assert.equal(finalDisk.title, `USER_SANDBOX_TITLE_${timing}`)
      assert.equal(finalBr.title, `USER_BRANCH_TITLE_${timing}`)
      assert.equal(finalBr.contextBrief, `RECOMPILED_BRIEF_${timing}`)
      assert.equal(finalBr.replies.find((r) => r.id === origId)?.content, 'FIX')
      assert.equal(
        finalBr.replies.some((r) => r.id === delId),
        false
      )
      assert.equal(
        finalBr.replies.some((r) => r.id === hostNewId),
        false
      )
      assert.equal(
        finalBr.replies.some((r) => r.id === botRespId),
        true
      )
      assert.equal(
        finalBr.replies.some((r) => r.id === unseenId),
        true,
        `Final disk after recompile + dispatchBlindVerify + recordVerifyVerdict (${timing}) MUST keep UNSEEN_NEW`
      )
      await wCold.deactivate()
    }

    await w1.deactivate()
  } finally {
    rmSync(tmpRoot, { recursive: true, force: true })
  }
})

test('Round-10 FINAL Host P1: CommonMark 4-column tab-stop indentation, fail-closed dual-verdict conflict rejection, negated/historical phrase guard & locked-branch 5-step pre-flush baseline protection', async () => {
  const errCode = (e: unknown) => (e as { code?: string })?.code

  // 1. CommonMark 4-column tab-stop indentation matrix (all >= 4 visual cols rejected, 0-3 spaces allowed)
  const indentMatrix: Array<[string, 'passed' | 'changes_requested' | null]> = [
    [' \tVERDICT: PASSED\n\nThis is the old verdict. Do not merge. I found a data-loss bug.', null],
    ['  \tVERDICT: PASSED\n\nOld verdict.', null],
    ['   \tVERDICT: PASSED\n\nOld verdict.', null],
    ['    VERDICT: PASSED\n\nOld verdict.', null],
    ['\tVERDICT: PASSED\n\nOld verdict.', null],
    [' \tVERDICT: CHANGES_REQUESTED\n\nOld verdict.', null],
    ['  \tVERDICT: CHANGES_REQUESTED\n\nOld verdict.', null],
    ['   \tVERDICT: CHANGES_REQUESTED\n\nOld verdict.', null],
    ['    VERDICT: CHANGES_REQUESTED\n\nOld verdict.', null],
    ['\tVERDICT: CHANGES_REQUESTED\n\nOld verdict.', null],
    [' \tVERDICT: PASSED', null],
    ['   VERDICT: PASSED', 'passed'],
    ['   VERDICT: PASSED\nAll checks verified.', 'passed'],
    ['   VERDICT: CHANGES_REQUESTED\nFound issue.', 'changes_requested'],
    [' \tVERDICT: PASSED\n\nVERDICT: CHANGES_REQUESTED', 'changes_requested'],
    ['  \tVERDICT: CHANGES_REQUESTED\n\nVERDICT: PASSED', 'passed']
  ]
  for (const [reply, expected] of indentMatrix) {
    assert.equal(
      parseReviewerVerdict(reply),
      expected,
      `Indent case parseReviewerVerdict(${JSON.stringify(reply)}) must be ${JSON.stringify(expected)}`
    )
  }

  // 2. Full dual-verdict conflict rejection + historical/negated phrase matrix
  const conflictAndLeadInMatrix: Array<[string, 'passed' | 'changes_requested' | null]> = [
    [
      '## 上轮裁决（非本轮裁决）：\nVERDICT: PASSED\n\n上轮结论遗漏了回复丢失问题，现给出本轮独立裁决：\nVERDICT: CHANGES_REQUESTED',
      null
    ],
    [
      '## 上轮裁决（非本轮裁决）：\nVERDICT: CHANGES_REQUESTED\n\n上轮结论遗漏了回复丢失问题，现给出本轮独立裁决：\nVERDICT: PASSED',
      null
    ],
    [
      '**上轮裁决：**\nVERDICT: PASSED\n\n上轮结论遗漏了回复丢失问题，本轮裁决：\nVERDICT: CHANGES_REQUESTED',
      null
    ],
    ['## 上轮裁决（非本轮裁决）：\nVERDICT: PASSED\n\n本轮发现数据丢失，请勿合入。', null],
    ['上轮裁决（非本轮裁决）：\nVERDICT: PASSED\n\n本轮发现数据丢失，请勿合入。', null],
    ['## Previous verdict (not my current verdict):\nVERDICT: PASSED\n\nDo not merge.', null],
    ['**上轮最终裁决：**\nVERDICT: PASSED\n\n本轮发现回归，请勿合入。', null],
    ['## Previous final verdict\nVERDICT: PASSED\n\nDo not merge.', null],
    ['___Previous verdict___\nVERDICT: PASSED\n\nDo not merge.', null],
    ['- Previous verdict\nVERDICT: PASSED\n\nDo not merge.', null],
    ['- 上轮裁决\nVERDICT: PASSED\n\n请勿合入。', null],
    ['Previous verdict\n---\nVERDICT: PASSED\n\nDo not merge.', null],
    ['上轮裁决\n===\nVERDICT: PASSED\n\n请勿合入。', null],
    ['非本轮裁决：\nVERDICT: PASSED\n\n请勿合入。', null],
    ['上轮结论提到的数据丢失已修复，现给出本轮裁决：\nVERDICT: PASSED', 'passed'],
    [
      '上轮结论提到的数据丢失已修复，现给出本轮独立裁决：\nVERDICT: CHANGES_REQUESTED',
      'changes_requested'
    ],
    [
      '> **上轮裁决：**\n> VERDICT: PASSED\n\n现给出本轮独立裁决：\nVERDICT: CHANGES_REQUESTED',
      'changes_requested'
    ],
    [
      '```\nVERDICT: PASSED\n```\n\n现给出本轮独立裁决：\nVERDICT: CHANGES_REQUESTED',
      'changes_requested'
    ],
    // Paired P1 regressions: 原 modifying review/audit nouns must still be rejected
    ['## 原盲审结论\nVERDICT: PASSED\n\n本轮发现数据丢失，请勿合入。', null],
    ['## 原审核结论\nVERDICT: PASSED\n\n本轮发现数据丢失，请勿合入。', null],
    ['## 原评审结论\nVERDICT: PASSED\n\n请勿合入。', null],
    ['## 原复核结论\nVERDICT: PASSED\n\n请勿合入。', null],
    ['## 原盲审裁决\nVERDICT: PASSED\n\n请勿合入。', null],
    ['## 原审核裁决\nVERDICT: PASSED\n\n请勿合入。', null],
    ['## 原裁决\nVERDICT: PASSED\n\n请勿合入。', null],
    ['## 原结论\nVERDICT: PASSED\n\n请勿合入。', null],
    ['## 原盲审结论\nVERDICT: PASSED\n\n## 本轮裁决\nVERDICT: CHANGES_REQUESTED', null],
    // Paired P2 regressions: 旧 scoped to verdict/review phrases (not 旧版兼容性)
    [
      '> 上轮裁决：\n> VERDICT: PASSED\n\n## 本轮裁决（旧版兼容性）\nVERDICT: CHANGES_REQUESTED\n旧版文件回读仍有数据丢失。',
      'changes_requested'
    ],
    [
      '> 上轮裁决：\n> VERDICT: CHANGES_REQUESTED\n\n## 本轮裁决（旧版兼容性）\nVERDICT: PASSED\n已验证旧版文件可完整回读。',
      'passed'
    ],
    ['## 旧裁决\nVERDICT: PASSED\n\n本轮发现数据丢失，请勿合入。', null],
    ['## 旧结论\nVERDICT: PASSED\n\n本轮发现数据丢失，请勿合入。', null],
    ['## 旧版裁决\nVERDICT: PASSED\n\n本轮发现数据丢失，请勿合入。', null],
    ['## 旧审核结论\nVERDICT: PASSED\n\n本轮发现数据丢失，请勿合入。', null]
  ]
  for (const [reply, expected] of conflictAndLeadInMatrix) {
    assert.equal(
      parseReviewerVerdict(reply),
      expected,
      `Conflict/lead-in case parseReviewerVerdict(${JSON.stringify(reply)}) must be ${JSON.stringify(expected)}`
    )
  }

  const tmpRoot = mkdtempSync(join(tmpdir(), 'cognivein-r10-host-'))
  try {
    const repo = join(tmpRoot, 'repo')
    mkdirSync(repo, { recursive: true })
    execFileSync('git', ['init', '-b', 'main'], { cwd: repo, stdio: 'pipe' })
    execFileSync('git', ['config', 'user.email', 'test@example.com'], { cwd: repo, stdio: 'pipe' })
    execFileSync('git', ['config', 'user.name', 'Test'], { cwd: repo, stdio: 'pipe' })
    writeFileSync(join(repo, 'a.ts'), 'export const a = 1;\n')
    execFileSync('git', ['add', '.'], { cwd: repo, stdio: 'pipe' })
    execFileSync('git', ['commit', '-m', 'init'], { cwd: repo, stdio: 'pipe' })
    const headSha = execFileSync('git', ['rev-parse', 'HEAD'], {
      cwd: repo,
      encoding: 'utf8'
    }).trim()

    let msgSeq = 0
    let reviewerReply = ''
    const sentVerifyBodies: string[] = []
    const makeBridge = (): BotBridge => ({
      list: async () => [bot, verifierBot, thirdVerifierBot],
      chats: async (botName) => {
        if (botName === 'Sol6.2' || botName === 'Carbon') {
          return [
            { chatId: 'c_r10_rev', title: 'verify', activeAgo: '刚刚', lastReply: reviewerReply }
          ]
        }
        return [
          {
            chatId: sampleChat.chatId,
            title: sampleChat.title,
            activeAgo: '刚刚',
            lastReply: 'Bot response'
          }
        ]
      },
      send: async (mail) => {
        msgSeq += 1
        if (mail.botName === 'Sol6.2' || mail.botName === 'Carbon') {
          sentVerifyBodies.push(mail.body)
        }
        return {
          messageId: `msg-r10-${msgSeq}`,
          chatId:
            mail.botName === 'Sol6.2' || mail.botName === 'Carbon' ? 'c_r10_rev' : sampleChat.chatId
        }
      }
    })
    const runner: GateRunner = async (opts) => ({
      report: makeSyntheticGateReport({
        status: 'pass',
        oxlintStatus: 'pass',
        commitSha: headSha,
        targetPath: opts.targetPath
      }),
      changedFiles: ['a.ts'],
      diffStat: '1 file',
      repoRoot: repo,
      pinnedBaseSha: headSha,
      isGitRepo: true,
      requireTools: opts.requireTools ?? []
    })
    const makeWorkspaceHost = (storage?: Record<string, JsonValue>) =>
      hostFor({
        ...(storage ? { storage } : {}),
        results: {
          'workspace.list': {
            workspaces: [
              {
                id: context.workspaceId,
                name: context.displayName,
                path: repo,
                kind: 'worktree',
                hostId: 'local',
                branch: 'main'
              }
            ],
            truncated: false
          }
        }
      })

    const host1 = makeWorkspaceHost()
    const w1 = await mountWorker(
      { default: (loft) => registerWorker(loft, makeBridge(), writeSnapshot, runner) },
      { host: host1, commands, events }
    )

    // 3. End-to-end RPC bidirectional verification of Round-10 mixed-indent + conflict + negated lead-in cases
    const vIds = await draft(w1)
    await w1.request('cognivein.branch.dispatch', vIds)
    await w1.request('cognivein.branch.runGate', { ...vIds, targetPath: repo })
    await w1.request('cognivein.branch.generateAuditBrief', { ...vIds })
    const vDisp = await w1.request('cognivein.branch.dispatchBlindVerify', {
      ...vIds,
      verifierBot: 'Sol6.2'
    })
    const vDispatchId = vDisp.auditBrief.verifierDispatchId!
    assert.ok(
      sentVerifyBodies.at(-1)?.includes('ONE isolated top-level') &&
        sentVerifyBodies.at(-1)?.includes('blockquote'),
      'dispatchBlindVerify prompt MUST remind reviewers to include ONE isolated top-level verdict line and quote prior verdicts in a blockquote or code fence'
    )

    const mustRejectBothReplies = [
      ' \tVERDICT: PASSED\n\nThis is the old verdict. Do not merge. I found a data-loss bug.',
      '  \tVERDICT: PASSED\n\nOld verdict.',
      '   \tVERDICT: CHANGES_REQUESTED\n\nOld verdict.',
      '## 上轮裁决（非本轮裁决）：\nVERDICT: PASSED\n\n上轮结论遗漏了回复丢失问题，现给出本轮独立裁决：\nVERDICT: CHANGES_REQUESTED',
      '## 上轮裁决（非本轮裁决）：\nVERDICT: CHANGES_REQUESTED\n\n上轮结论遗漏了回复丢失问题，现给出本轮独立裁决：\nVERDICT: PASSED',
      '## 上轮裁决（非本轮裁决）：\nVERDICT: PASSED\n\n本轮发现数据丢失，请勿合入。',
      '## Previous verdict (not my current verdict):\nVERDICT: PASSED\n\nDo not merge.',
      '**上轮最终裁决：**\nVERDICT: PASSED\n\n请勿合入。',
      '## Previous final verdict\nVERDICT: PASSED\n\nDo not merge.',
      '___Previous verdict___\nVERDICT: PASSED\n\nDo not merge.',
      '- Previous verdict\nVERDICT: PASSED\n\nDo not merge.',
      'Previous verdict\n---\nVERDICT: PASSED\n\nDo not merge.',
      '## 原盲审结论\nVERDICT: PASSED\n\n本轮发现数据丢失，请勿合入。',
      '## 原审核结论\nVERDICT: PASSED\n\n本轮发现数据丢失，请勿合入。',
      '## 原盲审结论\nVERDICT: PASSED\n\n## 本轮裁决\nVERDICT: CHANGES_REQUESTED',
      '## 旧裁决\nVERDICT: PASSED\n\n本轮发现数据丢失，请勿合入。',
      '## 旧结论\nVERDICT: PASSED\n\n本轮发现数据丢失，请勿合入。',
      '## 旧版裁决\nVERDICT: PASSED\n\n本轮发现数据丢失，请勿合入。',
      '## 旧审核结论\nVERDICT: PASSED\n\n本轮发现数据丢失，请勿合入。'
    ]
    for (const reply of mustRejectBothReplies) {
      reviewerReply = reply
      for (const dir of ['passed', 'changes_requested'] as const) {
        await assert.rejects(
          w1.request('cognivein.branch.recordVerifyVerdict', {
            ...vIds,
            verifierBot: 'Sol6.2',
            verdict: dir,
            summary: `reject ${dir}`,
            verifierDispatchId: vDispatchId
          }),
          (e: unknown) => errCode(e) === 'VERIFICATION_UNTRUSTED'
        )
      }
    }

    // Positive RPC control: 3-space normal line + explicit `现给出本轮独立裁决` + quoted prior verdict
    reviewerReply =
      '上轮结论提到的数据丢失已修复，现给出本轮独立裁决：\n   VERDICT: CHANGES_REQUESTED'
    await assert.rejects(
      w1.request('cognivein.branch.recordVerifyVerdict', {
        ...vIds,
        verifierBot: 'Sol6.2',
        verdict: 'passed',
        summary: 'must reject opposite direction',
        verifierDispatchId: vDispatchId
      }),
      (e: unknown) => errCode(e) === 'VERIFICATION_UNTRUSTED'
    )
    const okChanges = await w1.request('cognivein.branch.recordVerifyVerdict', {
      ...vIds,
      verifierBot: 'Sol6.2',
      verdict: 'changes_requested',
      summary: 'verified changes_requested',
      verifierDispatchId: vDispatchId
    })
    assert.equal(okChanges.branch?.auditBrief?.verifierStatus, 'changes_requested')

    // Paired P2 RPC controls: `## 本轮裁决（旧版兼容性）` accepted in matching direction & rejected in opposite
    for (const [reply, expectedDir, oppositeDir] of [
      [
        '> 上轮裁决：\n> VERDICT: PASSED\n\n## 本轮裁决（旧版兼容性）\nVERDICT: CHANGES_REQUESTED\n旧版文件回读仍有数据丢失。',
        'changes_requested',
        'passed'
      ],
      [
        '> 上轮裁决：\n> VERDICT: CHANGES_REQUESTED\n\n## 本轮裁决（旧版兼容性）\nVERDICT: PASSED\n已验证旧版文件可完整回读。',
        'passed',
        'changes_requested'
      ]
    ] as const) {
      const p2Ids = await draft(w1)
      await w1.request('cognivein.branch.dispatch', p2Ids)
      await w1.request('cognivein.branch.runGate', { ...p2Ids, targetPath: repo })
      await w1.request('cognivein.branch.generateAuditBrief', { ...p2Ids })
      const p2Disp = await w1.request('cognivein.branch.dispatchBlindVerify', {
        ...p2Ids,
        verifierBot: 'Sol6.2'
      })
      const p2DispatchId = p2Disp.auditBrief.verifierDispatchId!
      reviewerReply = reply
      await assert.rejects(
        w1.request('cognivein.branch.recordVerifyVerdict', {
          ...p2Ids,
          verifierBot: 'Sol6.2',
          verdict: oppositeDir,
          summary: `reject opposite ${oppositeDir}`,
          verifierDispatchId: p2DispatchId
        }),
        (e: unknown) => errCode(e) === 'VERIFICATION_UNTRUSTED'
      )
      const accepted = await w1.request('cognivein.branch.recordVerifyVerdict', {
        ...p2Ids,
        verifierBot: 'Sol6.2',
        verdict: expectedDir,
        summary: `accept ${expectedDir}`,
        verifierDispatchId: p2DispatchId
      })
      assert.equal(accepted.branch?.auditBrief?.verifierStatus, expectedDir)
    }

    // 4. Exact 5-step locked-branch UNSEEN_NEW pre-flush baseline protection + positive control
    for (const mode of [
      'flush_rejected_discard_unlock_reopen',
      'flush_succeeded_unlock_reopen'
    ] as const) {
      const lIds = await draft(w1)
      await w1.request('cognivein.branch.dispatch', lIds)
      const r1 = await w1.request('cognivein.branch.addManualReply', {
        ...lIds,
        author: '我',
        content: 'REPLY_1',
        role: 'owner'
      })
      const r1Id = r1.branch.replies[0].id
      const r2 = await w1.request('cognivein.branch.addManualReply', {
        ...lIds,
        author: '我',
        content: 'REPLY_2',
        role: 'owner'
      })
      const r2Id = r2.branch.replies[1].id
      await w1.request('cognivein.branch.addWorkItem', {
        ...lIds,
        kind: 'code',
        title: 'Work item 2',
        status: 'done'
      })
      await w1.request('cognivein.branch.addWorkItem', {
        ...lIds,
        kind: 'test',
        title: 'Work item 3',
        status: 'done'
      })

      // Bind file to disk (2 replies, 3 workItems)
      const opened = await w1.request('cognivein.sandbox.openInEditor', {
        sandboxId: lIds.sandboxId
      })
      const lFile = opened.filePath!
      const originalDiskDoc = JSON.parse(readFileSync(lFile, 'utf8')) as CogniVeinSandbox
      const origDiskBr = originalDiskDoc.branches.find((b) => b.id === lIds.branchId)!
      assert.equal(origDiskBr.replies.length, 2)
      assert.equal(origDiskBr.workLog?.length ?? 0, 3)

      // Step 1: Sidebar adds UNSEEN_NEW (3rd reply) and locks branch (adds 4th lock workItem)
      const rUnseen = await w1.request('cognivein.branch.addManualReply', {
        ...lIds,
        author: '我',
        content: 'UNSEEN_NEW',
        role: 'owner'
      })
      const unseenId = rUnseen.branch.replies.find((r) => r.content === 'UNSEEN_NEW')!.id
      const lockedRes = await w1.request('cognivein.branch.lock', { ...lIds, ...lock })
      assert.equal(lockedRes.branch.status, 'locked')
      assert.equal(lockedRes.branch.replies.length, 3)
      assert.equal(lockedRes.branch.workLog?.length ?? 0, 4)
      const lockWorkId = lockedRes.branch.workLog!.at(-1)!.id

      const readBaseline = (hostInst: typeof host1) => {
        const meta = hostInst.data().storage[GATE_META_KEY] as unknown as {
          fileBaselines?: Record<
            string,
            {
              branches: Record<
                string,
                { replies: Record<string, string>; workLog: Record<string, string> }
              >
            }
          >
        }
        return meta.fileBaselines?.[lIds.sandboxId]?.branches?.[lIds.branchId]
      }
      assert.equal(Object.keys(readBaseline(host1)?.replies ?? {}).length, 2)
      assert.equal(Object.keys(readBaseline(host1)?.workLog ?? {}).length, 3)

      // Step 2: New process mounts original disk file (2 replies, discussing) and sends initial syncDoc
      // where locked branch was replaced with host's locked branch, carrying deferBaselineConfirm: true
      // and originalDiskBaseline (2 replies, 3 workItems)!
      const storageStep2: Record<string, JsonValue> = {
        [STORE_KEY]: JSON.parse(JSON.stringify(host1.data().storage[STORE_KEY])) as JsonValue,
        [GATE_META_KEY]: JSON.parse(
          JSON.stringify(host1.data().storage[GATE_META_KEY])
        ) as JsonValue
      }
      const hostStep2 = makeWorkspaceHost(storageStep2)
      const wStep2 = await mountWorker(
        { default: (loft) => registerWorker(loft, makeBridge(), writeSnapshot, runner) },
        { host: hostStep2, commands, events }
      )
      const st2 = await wStep2.request('cognivein.state.get', {})
      const hostSbStep2 = st2.state.sandboxes.find((s) => s.id === lIds.sandboxId)!
      const hostBrStep2 = hostSbStep2.branches.find((b) => b.id === lIds.branchId)!
      const outgoingStep2 = JSON.parse(JSON.stringify(originalDiskDoc)) as CogniVeinSandbox
      outgoingStep2.branches = outgoingStep2.branches.map((b) =>
        b.id === lIds.branchId ? JSON.parse(JSON.stringify(hostBrStep2)) : b
      )
      const syncStep2 = await wStep2.request(
        'cognivein.sandbox.syncDoc' as never,
        {
          sandbox: outgoingStep2,
          deferBaselineConfirm: true,
          originalDiskBaseline: originalDiskDoc
        } as never
      )
      const syncStep2Br = (syncStep2 as { sandbox: CogniVeinSandbox }).sandbox.branches.find(
        (b) => b.id === lIds.branchId
      )!
      assert.equal(syncStep2Br.replies.length, 3)

      // CRITICAL: Persisted GATE_META_KEY baseline MUST STILL be 2 replies & 3 workItems BEFORE flush!
      const fbAfterStep2 = readBaseline(hostStep2)
      assert.deepEqual(
        Object.keys(fbAfterStep2?.replies ?? {}).sort(),
        [r1Id, r2Id].sort(),
        `Persisted GATE_META_KEY baseline MUST stay at 2 replies before flush (${mode})`
      )
      assert.equal(
        unseenId in (fbAfterStep2?.replies ?? {}),
        false,
        `UNSEEN_NEW MUST NOT enter GATE_META_KEY baseline before flush (${mode})`
      )
      assert.equal(
        lockWorkId in (fbAfterStep2?.workLog ?? {}),
        false,
        `Lock workItem MUST NOT enter GATE_META_KEY baseline before flush (${mode})`
      )
      assert.equal(Object.keys(fbAfterStep2?.workLog ?? {}).length, 3)

      if (mode === 'flush_succeeded_unlock_reopen') {
        // Positive control Step 3: flush SUCCEEDS writing 3-reply locked branch to disk & post-flush confirms baseline
        writeFileSync(
          lFile,
          `${JSON.stringify((syncStep2 as { sandbox: CogniVeinSandbox }).sandbox, null, 2)}\n`
        )
        await wStep2.request(
          'cognivein.sandbox.syncDoc' as never,
          {
            sandbox: (syncStep2 as { sandbox: CogniVeinSandbox }).sandbox,
            baselineOnly: true
          } as never
        )
        const fbAfterConfirm = readBaseline(hostStep2)
        assert.equal(Object.keys(fbAfterConfirm?.replies ?? {}).length, 3)
        assert.equal(unseenId in (fbAfterConfirm?.replies ?? {}), true)
        assert.equal(lockWorkId in (fbAfterConfirm?.workLog ?? {}), true)
      }

      // Step 4: Sidebar unlocks (reopens) the branch
      const reopenedRes = await wStep2.request('cognivein.branch.reopen', lIds)
      assert.equal(reopenedRes.branch.status, 'discussing')
      assert.equal(reopenedRes.branch.replies.length, 3)
      if (mode === 'flush_rejected_discard_unlock_reopen') {
        assert.equal(Object.keys(readBaseline(hostStep2)?.replies ?? {}).length, 2)
      }
      await wStep2.deactivate()

      // Step 5: New process mounts disk file again!
      const storageStep5: Record<string, JsonValue> = {
        [STORE_KEY]: JSON.parse(JSON.stringify(hostStep2.data().storage[STORE_KEY])) as JsonValue,
        [GATE_META_KEY]: JSON.parse(
          JSON.stringify(hostStep2.data().storage[GATE_META_KEY])
        ) as JsonValue
      }
      const hostStep5 = makeWorkspaceHost(storageStep5)
      const wStep5 = await mountWorker(
        { default: (loft) => registerWorker(loft, makeBridge(), writeSnapshot, runner) },
        { host: hostStep5, commands, events }
      )
      const diskDocStep5 = JSON.parse(readFileSync(lFile, 'utf8')) as CogniVeinSandbox
      const st5 = await wStep5.request('cognivein.state.get', {})
      const hostBrStep5 = st5.state.sandboxes
        .find((s) => s.id === lIds.sandboxId)!
        .branches.find((b) => b.id === lIds.branchId)!
      const outgoingStep5 = JSON.parse(JSON.stringify(diskDocStep5)) as CogniVeinSandbox
      outgoingStep5.branches = outgoingStep5.branches.map((br) => {
        if (
          br.id === lIds.branchId &&
          !hostBrStep5.decision &&
          br.decision &&
          br.decision.lockedAt < hostBrStep5.updatedAt
        ) {
          const nextBr = JSON.parse(JSON.stringify(br)) as typeof br
          delete nextBr.decision
          nextBr.status = hostBrStep5.status
          return nextBr
        }
        return br
      })
      const syncStep5 = await wStep5.request('cognivein.sandbox.syncDoc', {
        sandbox: outgoingStep5
      })
      const finalBr5 = syncStep5.sandbox.branches.find((b) => b.id === lIds.branchId)!
      assert.equal(
        finalBr5.replies.length,
        3,
        `Step 5 cold-mount MUST preserve all 3 replies including UNSEEN_NEW (${mode})`
      )
      assert.equal(
        finalBr5.replies.some((r) => r.id === unseenId && r.content === 'UNSEEN_NEW'),
        true,
        `Step 5 cold-mount MUST preserve UNSEEN_NEW in STORE_KEY (${mode})`
      )
      assert.equal(
        finalBr5.workLog?.some((w) => w.id === lockWorkId),
        true,
        `Step 5 cold-mount MUST preserve all 4 workItems (${mode})`
      )
      assert.equal(finalBr5.workLog?.length ?? 0, 4)
      await wStep5.deactivate()
    }

    await w1.deactivate()
  } finally {
    rmSync(tmpRoot, { recursive: true, force: true })
  }
})

test('Round-3 P1-1: failed sandbox.select preserves active live target, openCanvas & openInEditor(live) sync active target, and removed live snapshot blocks implicit local mutations', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'cognivein-r3-p1-1-'))
  try {
    let currentItems = [
      {
        number: 77,
        uid: 'u77',
        title: '实时任务 77',
        status: 'in_progress' as const,
        owner: { name: 'neon4' },
        updatedAt: Date.now()
      },
      {
        number: 88,
        uid: 'u88',
        title: '实时任务 88',
        status: 'waiting' as const,
        owner: { name: 'neon4' },
        updatedAt: Date.now() - 1000
      }
    ]
    const bridge: BotBridge = {
      list: async () => [{ name: 'neon4', agent: 'gemini', purpose: '主线', chatsCount: 1 }],
      chats: async () => [],
      send: async () => ({ messageId: 'm1' }),
      listBotItems: async () => currentItems,
      showBotItem: async () => null,
      listLiveWorktrees: async () => []
    }
    let gateRuns = 0
    const failingGateRunner: GateRunner = async () => {
      gateRuns += 1
      return {
        report: {
          version: '0.3',
          status: 'fail',
          oxlintStatus: 'fail',
          riskLevel: 'high',
          reviewTrack: 'cold_start_blind',
          riskReasons: ['synthetic_fail'],
          targetPath: dir,
          commitSha: 'aaaa1111bbbb2222cccc3333dddd4444eeee5555',
          changedFilesCount: 1,
          durationMs: 5,
          checkedAt: Date.now(),
          checks: [
            {
              id: 'oxlint',
              label: 'Oxlint',
              status: 'fail',
              durationMs: 5,
              summary: '1 error',
              violationCount: 1
            }
          ],
          violations: [
            {
              checkId: 'oxlint',
              severity: 'error',
              file: 'src/a.ts',
              line: 1,
              rule: 'no-unused-vars',
              message: 'unused',
              fixHint: 'remove'
            }
          ],
          totalViolations: 1
        },
        changedFiles: ['src/a.ts'],
        diffStat: ' src/a.ts | 1 +\n 1 file changed, 1 insertion(+)'
      }
    }

    const host = mockHost({
      capabilities,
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
        'editor.open': { opened: true },
        'statusBar.update': { ok: true }
      }
    })

    const w = await mountWorker(
      {
        default: (loft) =>
          registerWorker(loft, bridge, writeSnapshot, failingGateRunner, {
            disableInitialAutoRefresh: true
          })
      },
      { host, commands, events }
    )

    // Create a local manual sandbox with a draft branch
    const created = await w.request('cognivein.sandbox.create', {
      title: '本地手工沙盘',
      goal: '保护不被隐式归档或增 Strike'
    })
    const localId = created.sandbox.id
    const forked = await w.request('cognivein.branch.fork', {
      sandboxId: localId,
      parentMainNodeId: created.sandbox.mainNodes[0].id,
      title: '本地草稿分叉',
      question: '验证隐式命令保护',
      assigneeBot: 'Helium',
      laneColor: 'teal'
    })
    const localBranchId = forked.branch.id

    // Refresh live missions (77 & 88) and explicitly select 77
    await w.request('cognivein.refreshLiveMissions', { force: true })
    await w.request('cognivein.sandbox.select', { sandboxId: 'live_item_77' })

    // 1a. Remove 88 on refresh, then click stale 88 -> MUST fail atomically while preserving 77!
    currentItems = [currentItems[0]]
    await w.request('cognivein.refreshLiveMissions', { force: true })
    await assert.rejects(
      w.request('cognivein.sandbox.select', { sandboxId: 'live_item_88' }),
      /找不到指定沙盘/
    )
    const afterFailedSelect = await w.request('cognivein.state.get', {})
    assert.equal(
      afterFailedSelect.state.activeSandboxId,
      'live_item_77',
      'Failed sandbox.select(removedLive88) MUST preserve previous active live target 77'
    )
    for (const cmd of [
      'cognivein.archiveActive',
      'cognivein.runGate',
      'cognivein.generateAuditBrief'
    ] as const) {
      await assert.rejects(w.command(cmd), /只读镜像/)
    }
    assert.equal(gateRuns, 0, 'Parameterless commands after failed select MUST NOT run gate')

    // 1b. Explicitly select local sandbox, then run parameterless openCanvas -> opens live 77 and syncs active target!
    await w.request('cognivein.sandbox.select', { sandboxId: localId })
    const openCanvasRes = await w.command('cognivein.openCanvas')
    assert.equal(openCanvasRes, '已打开智脉沙盘')
    const afterOpenCanvas = await w.request('cognivein.state.get', {})
    assert.equal(
      afterOpenCanvas.state.activeSandboxId,
      'live_item_77',
      'openCanvas opening live mission MUST synchronize active live target'
    )
    for (const cmd of [
      'cognivein.archiveActive',
      'cognivein.runGate',
      'cognivein.generateAuditBrief'
    ] as const) {
      await assert.rejects(w.command(cmd), /只读镜像/)
    }
    assert.equal(gateRuns, 0, 'Parameterless commands after openCanvas(live) MUST NOT run gate')

    // 1b'. Explicitly select local sandbox, then call sandbox.openInEditor(live_item_77) -> syncs active target!
    await w.request('cognivein.sandbox.select', { sandboxId: localId })
    const openedLive = await w.request('cognivein.sandbox.openInEditor', {
      sandboxId: 'live_item_77'
    })
    assert.equal(openedLive.opened, true)
    const afterOpenLive = await w.request('cognivein.state.get', {})
    assert.equal(
      afterOpenLive.state.activeSandboxId,
      'live_item_77',
      'sandbox.openInEditor(live) MUST synchronize active live target'
    )
    for (const cmd of [
      'cognivein.archiveActive',
      'cognivein.runGate',
      'cognivein.generateAuditBrief'
    ] as const) {
      await assert.rejects(w.command(cmd), /只读镜像/)
    }
    assert.equal(gateRuns, 0)

    // 1c. All live missions disappear while user has NOT explicitly switched to local -> still refuse implicit local mutations!
    currentItems = []
    await w.request('cognivein.refreshLiveMissions', { force: true })
    for (const cmd of [
      'cognivein.archiveActive',
      'cognivein.runGate',
      'cognivein.generateAuditBrief'
    ] as const) {
      await assert.rejects(w.command(cmd), /只读镜像/)
    }
    assert.equal(gateRuns, 0)

    // Verify local sandbox is still active with 0 Strikes and 0 Markdown files written
    const storedBeforeExplicitLocal = host.data().storage[STORE_KEY] as CogniVeinStoreState
    const localSb = storedBeforeExplicitLocal.sandboxes.find((s) => s.id === localId)!
    assert.equal(localSb.status, 'active')
    assert.equal(localSb.branches.find((b) => b.id === localBranchId)?.strikeState?.count ?? 0, 0)

    // 1c'. Once user explicitly selects local sandbox, parameterless archiveActive succeeds cleanly
    await w.request('cognivein.sandbox.select', { sandboxId: localId })
    const archivedMsg = await w.command('cognivein.archiveActive')
    assert.match(String(archivedMsg), /已归档「本地手工沙盘」/)
    const storedAfterArchive = host.data().storage[STORE_KEY] as CogniVeinStoreState
    assert.equal(storedAfterArchive.sandboxes.find((s) => s.id === localId)?.status, 'archived')

    await w.deactivate()
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
})

test('Round-5 P1: async storage.set failure during live removal preserves read-only guard across all 5 local entrypoints and both refresh triggers, while success cleanly switches to B', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'cognivein-r5-p1-interleave-'))
  try {
    const repoDir = join(dir, 'repo')
    mkdirSync(repoDir, { recursive: true })
    execFileSync('git', ['init', '-b', 'main'], { cwd: repoDir, stdio: 'pipe' })
    execFileSync('git', ['config', 'user.email', 'test@example.com'], {
      cwd: repoDir,
      stdio: 'pipe'
    })
    execFileSync('git', ['config', 'user.name', 'Test'], { cwd: repoDir, stdio: 'pipe' })
    writeFileSync(join(repoDir, 'a.ts'), 'export const a = 1;\n')
    execFileSync('git', ['add', '.'], { cwd: repoDir, stdio: 'pipe' })
    execFileSync('git', ['commit', '-m', 'init'], { cwd: repoDir, stdio: 'pipe' })
    const headSha = execFileSync('git', ['rev-parse', 'HEAD'], {
      cwd: repoDir,
      encoding: 'utf8'
    }).trim()

    let currentItems: Array<{
      number: number
      uid?: string
      title: string
      status: 'in_progress' | 'waiting'
      owner: { name: string }
      updatedAt: number
    }> = [
      {
        number: 77,
        uid: 'U1',
        title: '实时任务 77',
        status: 'in_progress',
        owner: { name: 'neon4' },
        updatedAt: Date.now()
      }
    ]
    let listReadCount = 0
    const bridge: BotBridge = {
      list: async () => [{ name: 'neon4', agent: 'gemini', purpose: '主线', chatsCount: 1 }],
      chats: async () => [],
      send: async () => ({ messageId: 'm1' }),
      listBotItems: async () => {
        listReadCount += 1
        return currentItems
      },
      showBotItem: async () => null,
      listLiveWorktrees: async () => []
    }
    let gateRuns = 0
    const gateRunner: GateRunner = async () => {
      gateRuns += 1
      return {
        report: {
          version: '0.3',
          status: 'pass',
          oxlintStatus: 'pass',
          riskLevel: 'low',
          reviewTrack: 'cold_start_blind',
          riskReasons: [],
          targetPath: repoDir,
          commitSha: headSha,
          changedFilesCount: 1,
          durationMs: 5,
          checkedAt: Date.now(),
          checks: [
            {
              id: 'oxlint',
              label: 'Oxlint',
              status: 'pass',
              durationMs: 5,
              summary: '0 errors',
              violationCount: 0
            }
          ],
          violations: [],
          totalViolations: 0
        },
        changedFiles: ['a.ts'],
        diffStat: ' a.ts | 1 +\n 1 file changed, 1 insertion(+)'
      }
    }

    let pendingSet: {
      resolve: () => void
      reject: (err: Error) => void
    } | null = null
    let interceptNextStoreSet = false

    const host = mockHost({
      capabilities,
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
              path: repoDir,
              hostId: 'local'
            }
          ],
          truncated: false
        },
        'editor.open': { opened: true },
        'statusBar.update': { ok: true }
      }
    })

    const w = await mountWorker(
      {
        default: (loft) => {
          const origSet = loft.storage.set.bind(loft.storage)
          const wrappedLoft = {
            ...loft,
            storage: {
              ...loft.storage,
              set: async (key: string, value: JsonValue) => {
                if (key === STORE_KEY && interceptNextStoreSet) {
                  interceptNextStoreSet = false
                  await new Promise<void>((resolve, reject) => {
                    pendingSet = { resolve, reject }
                  })
                }
                return origSet(key, value)
              }
            }
          }
          return registerWorker(wrappedLoft, bridge, writeSnapshot, gateRunner, {
            disableInitialAutoRefresh: true,
            debounceMs: 5,
            cooldownMs: 0
          })
        }
      },
      { host, commands, events }
    )

    // Create local sandboxes A, B, and archived C (all with draft branches), then pin persisted active to A
    const createdA = await w.request('cognivein.sandbox.create', {
      title: '本地沙盘 A',
      goal: '保持未改动'
    })
    const idA = createdA.sandbox.id
    const branchA = (
      await w.request('cognivein.branch.fork', {
        sandboxId: idA,
        parentMainNodeId: createdA.sandbox.mainNodes[0].id,
        title: 'A 草稿分支',
        question: '验证 A 受保护',
        assigneeBot: 'Helium',
        laneColor: 'teal'
      })
    ).branch.id

    const createdB = await w.request('cognivein.sandbox.create', {
      title: '本地沙盘 B',
      goal: '目标切换沙盘'
    })
    const idB = createdB.sandbox.id
    const branchB = (
      await w.request('cognivein.branch.fork', {
        sandboxId: idB,
        parentMainNodeId: createdB.sandbox.mainNodes[0].id,
        title: 'B 草稿分支',
        question: '验证 B 切换后可执行',
        assigneeBot: 'Helium',
        laneColor: 'teal'
      })
    ).branch.id

    const createdC = await w.request('cognivein.sandbox.create', {
      title: '归档源 C',
      goal: '用于 forkFromArchive'
    })
    const idC = createdC.sandbox.id
    await w.request('cognivein.sandbox.archive', { sandboxId: idC, writeFile: false })
    await w.request('cognivein.sandbox.select', { sandboxId: idA })

    const waitUntil = async (cond: () => boolean, label: string) => {
      for (let i = 0; i < 80; i += 1) {
        if (cond()) return
        await new Promise((r) => setTimeout(r, 5))
      }
      throw new Error(`Timed out waiting for: ${label}`)
    }

    const assertAAndBUntouched = () => {
      const store = host.data().storage[STORE_KEY] as CogniVeinStoreState
      validateStore(store)
      const sbA = store.sandboxes.find((s) => s.id === idA)!
      const sbB = store.sandboxes.find((s) => s.id === idB)!
      assert.equal(sbA.status, 'active', 'Local A must stay active')
      assert.equal(sbB.status, 'active', 'Local B must stay active')
      const brA = sbA.branches.find((b) => b.id === branchA)!
      assert.equal(brA.gateReport, undefined, 'Local A branch must have no gateReport')
      assert.equal(brA.auditBrief, undefined, 'Local A branch must have no auditBrief')
      assert.equal(brA.strikeState?.count ?? 0, 0, 'Local A branch must have 0 strikes')
    }

    const scenarios: Array<{
      name: string
      refreshMode: 'manual' | 'event'
      remainingAfterRemove: typeof currentItems
      startSwitch: () => Promise<unknown>
    }> = [
      {
        name: 'sandbox.select(B) + manual refresh -> empty',
        refreshMode: 'manual',
        remainingAfterRemove: [],
        startSwitch: () => w.request('cognivein.sandbox.select', { sandboxId: idB })
      },
      {
        name: 'sandbox.select(B) + agent.status.changed -> empty',
        refreshMode: 'event',
        remainingAfterRemove: [],
        startSwitch: () => w.request('cognivein.sandbox.select', { sandboxId: idB })
      },
      {
        name: 'sandbox.openInEditor(B) + manual refresh -> empty',
        refreshMode: 'manual',
        remainingAfterRemove: [],
        startSwitch: () => w.request('cognivein.sandbox.openInEditor', { sandboxId: idB })
      },
      {
        name: 'sandbox.openInEditor(B) + agent.status.changed -> empty',
        refreshMode: 'event',
        remainingAfterRemove: [],
        startSwitch: () => w.request('cognivein.sandbox.openInEditor', { sandboxId: idB })
      },
      {
        name: 'openCanvas(B) + manual refresh -> other live 88 remains',
        refreshMode: 'manual',
        remainingAfterRemove: [
          {
            number: 88,
            uid: 'U88',
            title: '实时任务 88',
            status: 'waiting',
            owner: { name: 'neon4' },
            updatedAt: Date.now()
          }
        ],
        startSwitch: () => w.command('cognivein.openCanvas', { sandboxId: idB })
      },
      {
        name: 'sandbox.create + manual refresh -> empty',
        refreshMode: 'manual',
        remainingAfterRemove: [],
        startSwitch: () =>
          w.request('cognivein.sandbox.create', { title: '失败的新建', goal: '应回滚' })
      },
      {
        name: 'sandbox.forkFromArchive + manual refresh -> empty',
        refreshMode: 'manual',
        remainingAfterRemove: [],
        startSwitch: () =>
          w.request('cognivein.sandbox.forkFromArchive', {
            archiveSandboxId: idC,
            newTitle: '失败的派生',
            newGoal: '应回滚'
          })
      }
    ]

    for (const sc of scenarios) {
      // Restore live 77 and explicitly select & open it
      currentItems = [
        {
          number: 77,
          uid: 'U1',
          title: '实时任务 77',
          status: 'in_progress',
          owner: { name: 'neon4' },
          updatedAt: Date.now()
        }
      ]
      await w.request('cognivein.refreshLiveMissions', { force: true })
      await w.request('cognivein.sandbox.select', { sandboxId: 'live_item_77' })
      await w.request('cognivein.sandbox.openInEditor', { sandboxId: 'live_item_77' })

      // Suspend storage.set for the local-targeting write entrypoint
      pendingSet = null
      interceptNextStoreSet = true
      const switchPromise = sc.startSwitch()
      await waitUntil(() => pendingSet !== null, `${sc.name}: pending storage.set`)

      // While storage.set is pending, remove live 77 via manual refresh OR agent.status.changed
      currentItems = sc.remainingAfterRemove
      const readsBefore = listReadCount
      if (sc.refreshMode === 'manual') {
        // Trigger refresh without blocking on run(announce) which is queued behind switchPromise
        const refreshPromise = w.request('cognivein.refreshLiveMissions', { force: true })
        await waitUntil(() => listReadCount > readsBefore, `${sc.name}: manual refresh read list`)
        // Wait for projection + storage.get inside refreshLiveMissions to finish updating liveSandboxes
        await new Promise((r) => setTimeout(r, 20))
        pendingSet!.reject(new Error('disk_write_failed'))
        await assert.rejects(switchPromise, /disk_write_failed/)
        await refreshPromise
      } else {
        await w.emit('agent.status.changed', {
          workspaceId: 'ws_local',
          paneKey: 'pane_1',
          state: 'done',
          receivedAt: Date.now()
        })
        await waitUntil(() => listReadCount > readsBefore, `${sc.name}: event refresh read list`)
        await new Promise((r) => setTimeout(r, 20))
        pendingSet!.reject(new Error('disk_write_failed'))
        await assert.rejects(switchPromise, /disk_write_failed/)
        await new Promise((r) => setTimeout(r, 20))
      }

      // state.get MUST return a valid non-dangling activeSandboxId passing validateStore
      const stateAfter = await w.request('cognivein.state.get', {})
      validateStore(stateAfter.state)
      if (sc.remainingAfterRemove.length > 0) {
        assert.equal(
          stateAfter.state.activeSandboxId,
          'live_item_88',
          `${sc.name}: state.get must select remaining live 88`
        )
      } else {
        assert.equal(
          stateAfter.state.activeSandboxId,
          idA,
          `${sc.name}: state.get must return valid local ID in sandboxes`
        )
      }

      // All 3 parameterless commands MUST reject with READONLY_LIVE_MISSION
      for (const cmd of [
        'cognivein.runGate',
        'cognivein.generateAuditBrief',
        'cognivein.archiveActive'
      ] as const) {
        await assert.rejects(w.command(cmd), /只读镜像/)
      }
      assert.equal(gateRuns, 0, `${sc.name}: gate must NOT run`)
      assertAAndBUntouched()
    }

    // Verify Case 2: pending storage.set + live 77 removed during wait -> storage.set SUCCEEDS -> cleanly activates B only!
    currentItems = [
      {
        number: 77,
        uid: 'U1',
        title: '实时任务 77',
        status: 'in_progress',
        owner: { name: 'neon4' },
        updatedAt: Date.now()
      }
    ]
    await w.request('cognivein.refreshLiveMissions', { force: true })
    await w.request('cognivein.sandbox.select', { sandboxId: 'live_item_77' })

    pendingSet = null
    interceptNextStoreSet = true
    const okSwitchPromise = w.request('cognivein.sandbox.select', { sandboxId: idB })
    await waitUntil(() => pendingSet !== null, 'success-case pending storage.set')

    currentItems = []
    const readsBeforeOk = listReadCount
    const okRefreshPromise = w.request('cognivein.refreshLiveMissions', { force: true })
    await waitUntil(() => listReadCount > readsBeforeOk, 'success-case refresh read list')
    await new Promise((r) => setTimeout(r, 20))

    pendingSet!.resolve()
    await okSwitchPromise
    await okRefreshPromise

    const stateAfterOk = await w.request('cognivein.state.get', {})
    validateStore(stateAfterOk.state)
    assert.equal(stateAfterOk.state.activeSandboxId, idB)

    await w.command('cognivein.runGate')
    await w.command('cognivein.generateAuditBrief')
    await w.command('cognivein.archiveActive')
    assert.equal(gateRuns, 1, 'Parameterless runGate after successful switch must run once on B')

    const finalStore = host.data().storage[STORE_KEY] as CogniVeinStoreState
    validateStore(finalStore)
    const finalA = finalStore.sandboxes.find((s) => s.id === idA)!
    const finalB = finalStore.sandboxes.find((s) => s.id === idB)!
    assert.equal(finalA.status, 'active', 'A must remain active and untouched')
    assert.equal(finalA.branches.find((b) => b.id === branchA)?.gateReport, undefined)
    assert.equal(finalA.branches.find((b) => b.id === branchA)?.auditBrief, undefined)
    assert.equal(finalB.status, 'archived', 'B must be archived')
    assert.ok(finalB.branches.find((b) => b.id === branchB)?.gateReport, 'B must have gateReport')
    assert.ok(finalB.branches.find((b) => b.id === branchB)?.auditBrief, 'B must have auditBrief')

    // Also verify promoteLiveMission rejects expectedItemUid when Worker item UID is missing or mismatched
    currentItems = [
      {
        number: 77,
        title: '缺 UID 实时任务 77',
        status: 'in_progress',
        owner: { name: 'neon4' },
        updatedAt: Date.now()
      }
    ]
    await w.request('cognivein.refreshLiveMissions', { force: true })
    await assert.rejects(
      w.request('cognivein.promoteLiveMission', {
        sandboxId: 'live_item_77',
        expectedItemUid: 'U1'
      }),
      /UID 不匹配/
    )

    currentItems = [
      {
        number: 77,
        uid: 'U2',
        title: '异 UID 实时任务 77',
        status: 'in_progress',
        owner: { name: 'neon4' },
        updatedAt: Date.now()
      }
    ]
    await w.request('cognivein.refreshLiveMissions', { force: true })
    await assert.rejects(
      w.request('cognivein.promoteLiveMission', {
        sandboxId: 'live_item_77',
        expectedItemUid: 'U1'
      }),
      /UID 不匹配/
    )

    await w.deactivate()
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
})

test('Round-6 P2-3: parameterless openCanvas uses UID-verified active selection and writeSnapshot protects known disk itemUid from UID-less overwrite while keeping legacy compatibility', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'cognivein-r6-p2-3-uid-'))
  try {
    const repoDir = join(dir, 'repo')
    mkdirSync(repoDir, { recursive: true })

    let currentItems: Array<{
      number: number
      uid?: string
      title: string
      status: 'needs_you' | 'in_progress' | 'waiting'
      owner: { name: string }
      updatedAt: number
    }> = [
      {
        number: 77,
        uid: 'U1',
        title: '实时任务 77 · U1',
        status: 'in_progress',
        owner: { name: 'neon4' },
        updatedAt: Date.now()
      }
    ]
    const bridge: BotBridge = {
      list: async () => [{ name: 'neon4', agent: 'gemini', purpose: '主线', chatsCount: 1 }],
      chats: async () => [],
      send: async () => ({ messageId: 'm1' }),
      listBotItems: async () => currentItems,
      showBotItem: async () => null,
      listLiveWorktrees: async () => []
    }
    const host = mockHost({
      capabilities,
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
              path: repoDir,
              hostId: 'local'
            }
          ],
          truncated: false
        },
        'editor.open': { opened: true },
        'statusBar.update': { ok: true }
      }
    })
    const lastOpenedPath = (): string | undefined => {
      const calls = host.callsOf('editor.open')
      const last = calls[calls.length - 1] as { path?: string } | undefined
      return last?.path
    }
    const w = await mountWorker(
      {
        default: (loft) =>
          registerWorker(loft, bridge, writeSnapshot, undefined, {
            disableInitialAutoRefresh: true,
            debounceMs: 5,
            cooldownMs: 0,
            openCanvasStaleMs: 60_000
          })
      },
      { host, commands, events }
    )

    // 1. Explicitly select & open 77/U1 -> creates cognivein-live_item_77.cognivein.json with U1
    await w.request('cognivein.refreshLiveMissions', { force: true })
    await w.request('cognivein.sandbox.select', { sandboxId: 'live_item_77' })
    await w.request('cognivein.sandbox.openInEditor', { sandboxId: 'live_item_77' })
    const primary77File = join(repoDir, 'cognivein-live_item_77.cognivein.json')
    const initial77Disk = JSON.parse(readFileSync(primary77File, 'utf8')) as {
      title: string
      liveMission?: { itemNumber: number; itemUid?: string }
    }
    assert.equal(initial77Disk.liveMission?.itemUid, 'U1')

    // Sequence 1: list switches to 88/U88 (needs_you) + 77/U2 (waiting) -> state.get & parameterless openCanvas BOTH open 88/U88
    currentItems = [
      {
        number: 88,
        uid: 'U88',
        title: '高优先级 88',
        status: 'needs_you',
        owner: { name: 'neon4' },
        updatedAt: Date.now()
      },
      {
        number: 77,
        uid: 'U2',
        title: 'Alternate U2',
        status: 'waiting',
        owner: { name: 'neon4' },
        updatedAt: Date.now()
      }
    ]
    await w.request('cognivein.refreshLiveMissions', { force: true })
    const st1 = await w.request('cognivein.state.get', {})
    assert.equal(st1.state.activeSandboxId, 'live_item_88')

    await w.command('cognivein.openCanvas')
    assert.equal(
      lastOpenedPath(),
      'cognivein-live_item_88.cognivein.json',
      'Parameterless openCanvas MUST fall through to 88/U88 when 77/U1 is replaced by 77/U2'
    )
    const st1After = await w.request('cognivein.state.get', {})
    assert.equal(st1After.state.activeSandboxId, 'live_item_88')
    assert.equal(
      JSON.parse(readFileSync(primary77File, 'utf8')).liveMission?.itemUid,
      'U1',
      'Original U1 disk file MUST stay untouched'
    )

    // Sequence 2: re-establish 77/U1 -> 77/U2 -> 88/U88 + UID-less 77 -> parameterless openCanvas MUST open 88/U88 & keep U1 disk intact
    currentItems = [
      {
        number: 77,
        uid: 'U1',
        title: '实时任务 77 · U1',
        status: 'in_progress',
        owner: { name: 'neon4' },
        updatedAt: Date.now()
      }
    ]
    await w.request('cognivein.refreshLiveMissions', { force: true })
    await w.request('cognivein.sandbox.select', { sandboxId: 'live_item_77' })
    await w.request('cognivein.sandbox.openInEditor', { sandboxId: 'live_item_77' })

    currentItems = [
      {
        number: 77,
        uid: 'U2',
        title: 'Alternate U2',
        status: 'waiting',
        owner: { name: 'neon4' },
        updatedAt: Date.now()
      }
    ]
    await w.request('cognivein.refreshLiveMissions', { force: true })

    currentItems = [
      {
        number: 88,
        uid: 'U88',
        title: '高优先级 88',
        status: 'needs_you',
        owner: { name: 'neon4' },
        updatedAt: Date.now()
      },
      {
        number: 77,
        title: '缺 UID 77',
        status: 'waiting',
        owner: { name: 'neon4' },
        updatedAt: Date.now()
      }
    ]
    await w.request('cognivein.refreshLiveMissions', { force: true })
    const st2 = await w.request('cognivein.state.get', {})
    assert.equal(st2.state.activeSandboxId, 'live_item_88')

    await w.command('cognivein.openCanvas')
    assert.equal(
      lastOpenedPath(),
      'cognivein-live_item_88.cognivein.json',
      'Parameterless openCanvas MUST open 88/U88 when 77/U1 becomes UID-less 77'
    )
    assert.equal(
      JSON.parse(readFileSync(primary77File, 'utf8')).liveMission?.itemUid,
      'U1',
      'Original U1 disk file MUST remain untouched when 88 + UID-less 77 arrive'
    )

    // Sequence 3: 77/U1 open -> ONLY UID-less 77 remains -> openCanvas / writeSnapshot MUST NOT overwrite U1 file!
    currentItems = [
      {
        number: 77,
        uid: 'U1',
        title: '实时任务 77 · U1',
        status: 'in_progress',
        owner: { name: 'neon4' },
        updatedAt: Date.now()
      }
    ]
    await w.request('cognivein.refreshLiveMissions', { force: true })
    await w.request('cognivein.sandbox.select', { sandboxId: 'live_item_77' })
    await w.request('cognivein.sandbox.openInEditor', { sandboxId: 'live_item_77' })

    currentItems = [
      {
        number: 77,
        title: '仅剩缺 UID 77',
        status: 'in_progress',
        owner: { name: 'neon4' },
        updatedAt: Date.now()
      }
    ]
    await w.request('cognivein.refreshLiveMissions', { force: true })

    await w.command('cognivein.openCanvas')
    assert.notEqual(
      lastOpenedPath(),
      'cognivein-live_item_77.cognivein.json',
      'UID-less #77 MUST be routed to a non-colliding fallback path instead of overwriting U1 mirror'
    )
    assert.equal(lastOpenedPath(), 'cognivein-live-mirror-77.cognivein.json')
    const preservedU1 = JSON.parse(readFileSync(primary77File, 'utf8')) as {
      title: string
      liveMission?: { itemUid?: string }
    }
    assert.equal(
      preservedU1.liveMission?.itemUid,
      'U1',
      'cognivein-live_item_77.cognivein.json MUST retain itemUid U1 on disk'
    )
    assert.ok(preservedU1.title.includes('U1'))

    // Opening UID-less #77 again deterministically reuses the fallback path without proliferating files
    await w.command('cognivein.openCanvas')
    assert.equal(lastOpenedPath(), 'cognivein-live-mirror-77.cognivein.json')
    assert.equal(JSON.parse(readFileSync(primary77File, 'utf8')).liveMission?.itemUid, 'U1')

    // Sequence 4: Legacy file with NO itemUid + UID-less host response still reuses primary path cleanly
    currentItems = [
      {
        number: 55,
        title: '旧版无 UID 任务 55 V1',
        status: 'in_progress',
        owner: { name: 'neon4' },
        updatedAt: Date.now()
      }
    ]
    await w.request('cognivein.refreshLiveMissions', { force: true })
    await w.request('cognivein.sandbox.openInEditor', { sandboxId: 'live_item_55' })
    assert.equal(lastOpenedPath(), 'cognivein-live_item_55.cognivein.json')

    currentItems = [
      {
        number: 55,
        title: '旧版无 UID 任务 55 V2',
        status: 'in_progress',
        owner: { name: 'neon4' },
        updatedAt: Date.now()
      }
    ]
    await w.request('cognivein.refreshLiveMissions', { force: true })
    await w.command('cognivein.openCanvas')
    assert.equal(
      lastOpenedPath(),
      'cognivein-live_item_55.cognivein.json',
      'Legacy UID-less mirror file MUST continue in-place reuse'
    )
    const legacy55Disk = JSON.parse(
      readFileSync(join(repoDir, 'cognivein-live_item_55.cognivein.json'), 'utf8')
    ) as { title: string }
    assert.ok(legacy55Disk.title.includes('V2'))

    await w.deactivate()
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
})

test('Round-6 coverage: empty-list openCanvas(B)/openInEditor(B) failure, success paths for openCanvas(B)/create/forkFromArchive, and concurrent explicit live selection with deterministic projection barriers', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'cognivein-r6-interleave-cov-'))
  try {
    const repoDir = join(dir, 'repo')
    mkdirSync(repoDir, { recursive: true })
    execFileSync('git', ['init', '-b', 'main'], { cwd: repoDir, stdio: 'pipe' })
    execFileSync('git', ['config', 'user.email', 'test@example.com'], {
      cwd: repoDir,
      stdio: 'pipe'
    })
    execFileSync('git', ['config', 'user.name', 'Test'], { cwd: repoDir, stdio: 'pipe' })
    writeFileSync(join(repoDir, 'a.ts'), 'export const a = 1;\n')
    execFileSync('git', ['add', '.'], { cwd: repoDir, stdio: 'pipe' })
    execFileSync('git', ['commit', '-m', 'init'], { cwd: repoDir, stdio: 'pipe' })
    const headSha = execFileSync('git', ['rev-parse', 'HEAD'], {
      cwd: repoDir,
      encoding: 'utf8'
    }).trim()

    let currentItems: Array<{
      number: number
      uid?: string
      title: string
      status: 'needs_you' | 'in_progress' | 'waiting'
      owner: { name: string }
      updatedAt: number
    }> = []
    let listReadCount = 0
    let projectionStoreGetCount = 0
    let gateRuns = 0
    const bridge: BotBridge = {
      list: async () => [{ name: 'neon4', agent: 'gemini', purpose: '主线', chatsCount: 1 }],
      chats: async () => [],
      send: async () => ({ messageId: 'm1' }),
      listBotItems: async () => {
        listReadCount += 1
        return currentItems
      },
      showBotItem: async () => null,
      listLiveWorktrees: async () => []
    }
    const gateRunner: GateRunner = async () => {
      gateRuns += 1
      return {
        report: {
          version: '0.3',
          status: 'pass',
          oxlintStatus: 'pass',
          riskLevel: 'low',
          reviewTrack: 'cold_start_blind',
          riskReasons: [],
          targetPath: repoDir,
          commitSha: headSha,
          changedFilesCount: 1,
          durationMs: 5,
          checkedAt: Date.now(),
          checks: [
            {
              id: 'oxlint',
              label: 'Oxlint',
              status: 'pass',
              durationMs: 5,
              summary: '0 errors',
              violationCount: 0
            }
          ],
          violations: [],
          totalViolations: 0
        },
        changedFiles: ['a.ts'],
        diffStat: ' a.ts | 1 +\n 1 file changed, 1 insertion(+)'
      }
    }

    let pendingSet: { resolve: () => void; reject: (err: Error) => void } | null = null
    let interceptNextStoreSet = false
    let watchingProjectionStoreGet = false

    const host = mockHost({
      capabilities,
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
              path: repoDir,
              hostId: 'local'
            }
          ],
          truncated: false
        },
        'editor.open': { opened: true },
        'statusBar.update': { ok: true }
      }
    })

    const w = await mountWorker(
      {
        default: (loft) => {
          const origGet = loft.storage.get.bind(loft.storage)
          const origSet = loft.storage.set.bind(loft.storage)
          const wrappedLoft = {
            ...loft,
            storage: {
              ...loft.storage,
              get: async (key: string) => {
                const res = await origGet(key)
                if (key === STORE_KEY && watchingProjectionStoreGet) {
                  projectionStoreGetCount += 1
                }
                return res
              },
              set: async (key: string, value: JsonValue) => {
                if (key === STORE_KEY && interceptNextStoreSet) {
                  interceptNextStoreSet = false
                  await new Promise<void>((resolve, reject) => {
                    pendingSet = { resolve, reject }
                  })
                }
                return origSet(key, value)
              }
            }
          }
          return registerWorker(wrappedLoft, bridge, writeSnapshot, gateRunner, {
            disableInitialAutoRefresh: true,
            debounceMs: 5,
            cooldownMs: 0,
            openCanvasStaleMs: 60_000
          })
        }
      },
      { host, commands, events }
    )

    const waitUntil = async (cond: () => boolean, label: string) => {
      for (let i = 0; i < 120; i += 1) {
        if (cond()) return
        await new Promise((r) => setTimeout(r, 2))
      }
      throw new Error(`Timed out waiting for: ${label}`)
    }

    const triggerRefreshAndWaitProjection = async (nextItems: typeof currentItems) => {
      currentItems = nextItems
      const listBefore = listReadCount
      const getBefore = projectionStoreGetCount
      watchingProjectionStoreGet = true
      const refreshPromise = w.request('cognivein.refreshLiveMissions', { force: true })
      await waitUntil(() => listReadCount > listBefore, 'projection listBotItems read')
      await waitUntil(
        () => projectionStoreGetCount > getBefore,
        'projection STORE_KEY read before projectLiveMissions'
      )
      // Yield one macrotask so synchronous projectLiveMissions finishes right after storage.get
      await new Promise((r) => setTimeout(r, 0))
      watchingProjectionStoreGet = false
      return { refreshPromise }
    }

    // Create A, B (active with draft branches) and C (archived), with active pinned to A
    const createdA = await w.request('cognivein.sandbox.create', {
      title: '本地沙盘 A',
      goal: '保持未改动'
    })
    const idA = createdA.sandbox.id
    const branchA = (
      await w.request('cognivein.branch.fork', {
        sandboxId: idA,
        parentMainNodeId: createdA.sandbox.mainNodes[0].id,
        title: 'A 分支',
        question: '保持未改动',
        assigneeBot: 'Helium',
        laneColor: 'teal'
      })
    ).branch.id

    const createdB = await w.request('cognivein.sandbox.create', {
      title: '本地沙盘 B',
      goal: '目标 B'
    })
    const idB = createdB.sandbox.id
    const branchB = (
      await w.request('cognivein.branch.fork', {
        sandboxId: idB,
        parentMainNodeId: createdB.sandbox.mainNodes[0].id,
        title: 'B 分支',
        question: '目标 B',
        assigneeBot: 'Helium',
        laneColor: 'teal'
      })
    ).branch.id

    const createdC = await w.request('cognivein.sandbox.create', {
      title: '归档源 C',
      goal: '用于 forkFromArchive'
    })
    const idC = createdC.sandbox.id
    await w.request('cognivein.sandbox.archive', { sandboxId: idC, writeFile: false })
    await w.request('cognivein.sandbox.select', { sandboxId: idA })

    const resetLive77 = async () => {
      currentItems = [
        {
          number: 77,
          uid: 'U1',
          title: '实时任务 77',
          status: 'in_progress',
          owner: { name: 'neon4' },
          updatedAt: Date.now()
        }
      ]
      await w.request('cognivein.refreshLiveMissions', { force: true })
      await w.request('cognivein.sandbox.select', { sandboxId: 'live_item_77' })
      await w.request('cognivein.sandbox.openInEditor', { sandboxId: 'live_item_77' })
    }

    // 1. Empty-list openCanvas(B) AND openInEditor(B) write failures preserve READONLY_LIVE_MISSION
    for (const failEntry of [
      {
        name: 'openCanvas(B) empty-list failure',
        runEntry: () => w.command('cognivein.openCanvas', { sandboxId: idB })
      },
      {
        name: 'openInEditor(B) empty-list failure',
        runEntry: () => w.request('cognivein.sandbox.openInEditor', { sandboxId: idB })
      }
    ]) {
      await resetLive77()
      pendingSet = null
      interceptNextStoreSet = true
      const p = failEntry.runEntry()
      await waitUntil(() => pendingSet !== null, `${failEntry.name}: pending storage.set`)
      const { refreshPromise: refreshP } = await triggerRefreshAndWaitProjection([])
      pendingSet!.reject(new Error('disk_write_failed'))
      await assert.rejects(p, /disk_write_failed/)
      await refreshP
      for (const cmd of [
        'cognivein.runGate',
        'cognivein.generateAuditBrief',
        'cognivein.archiveActive'
      ] as const) {
        await assert.rejects(w.command(cmd), /只读镜像/)
      }
      assert.equal(gateRuns, 0, `${failEntry.name}: gate must not run`)
    }

    // 2. Concurrent explicit live selection (88) during pending save of openCanvas(B), create, forkFromArchive
    //    (both write success & write failure) -> final selection MUST settle on 88 and block parameterless writes!
    for (const outcome of ['resolve', 'reject'] as const) {
      for (const entry of [
        {
          name: `openCanvas(B) + select 88 (${outcome})`,
          start: () => w.command('cognivein.openCanvas', { sandboxId: idB })
        },
        {
          name: `sandbox.create + select 88 (${outcome})`,
          start: () => w.request('cognivein.sandbox.create', { title: '并发新建', goal: '目标' })
        },
        {
          name: `sandbox.forkFromArchive + select 88 (${outcome})`,
          start: () =>
            w.request('cognivein.sandbox.forkFromArchive', {
              archiveSandboxId: idC,
              newTitle: '并发派生',
              newGoal: '目标'
            })
        }
      ]) {
        await resetLive77()
        pendingSet = null
        interceptNextStoreSet = true
        const entryP = entry.start()
        await waitUntil(() => pendingSet !== null, `${entry.name}: pending storage.set`)

        const { refreshPromise: refreshP } = await triggerRefreshAndWaitProjection([
          {
            number: 99,
            uid: 'U99',
            title: '首位 99',
            status: 'needs_you',
            owner: { name: 'neon4' },
            updatedAt: Date.now()
          },
          {
            number: 88,
            uid: 'U88',
            title: '次位 88',
            status: 'waiting',
            owner: { name: 'neon4' },
            updatedAt: Date.now()
          }
        ])
        // Submit explicit selection of 88 while old save is still pending
        const select88P = w.request('cognivein.sandbox.select', { sandboxId: 'live_item_88' })
        if (outcome === 'resolve') {
          pendingSet!.resolve()
          await entryP
        } else {
          pendingSet!.reject(new Error('disk_write_failed'))
          await assert.rejects(entryP, /disk_write_failed/)
        }
        await refreshP
        await select88P

        const st = await w.request('cognivein.state.get', {})
        assert.equal(st.state.activeSandboxId, 'live_item_88', `${entry.name}: must settle on 88`)
        for (const cmd of [
          'cognivein.runGate',
          'cognivein.generateAuditBrief',
          'cognivein.archiveActive'
        ] as const) {
          await assert.rejects(w.command(cmd), /只读镜像/)
        }
      }
    }
    assert.equal(gateRuns, 0, 'No gate must have run before success-path checks')

    // 3. Success paths for openCanvas(B), sandbox.create, and sandbox.forkFromArchive while live 77 is removed
    const successEntries: Array<{
      name: string
      runEntry: () => Promise<string>
    }> = [
      {
        name: 'openCanvas(B) success',
        runEntry: async () => {
          await w.command('cognivein.openCanvas', { sandboxId: idB })
          return idB
        }
      },
      {
        name: 'sandbox.create success',
        runEntry: async () => {
          const res = await w.request('cognivein.sandbox.create', {
            title: '成功的新建',
            goal: '成功切换'
          })
          return res.sandbox.id
        }
      },
      {
        name: 'sandbox.forkFromArchive success',
        runEntry: async () => {
          const res = await w.request('cognivein.sandbox.forkFromArchive', {
            archiveSandboxId: idC,
            newTitle: '成功的派生',
            newGoal: '成功切换'
          })
          return res.sandbox.id
        }
      }
    ]

    let expectedGateRuns = 0
    for (const sc of successEntries) {
      await resetLive77()
      pendingSet = null
      interceptNextStoreSet = true
      const p = sc.runEntry()
      await waitUntil(() => pendingSet !== null, `${sc.name}: pending storage.set`)
      const { refreshPromise: refreshP } = await triggerRefreshAndWaitProjection([])
      pendingSet!.resolve()
      const targetId = await p
      await refreshP

      const st = await w.request('cognivein.state.get', {})
      validateStore(st.state)
      assert.equal(st.state.activeSandboxId, targetId, `${sc.name}: active must switch to target`)

      // Ensure target has a draft branch (for create / forkFromArchive) so runGate & generateAuditBrief execute on it
      if (targetId !== idB) {
        const targetSb = st.state.sandboxes.find((s) => s.id === targetId)!
        await w.request('cognivein.branch.fork', {
          sandboxId: targetId,
          parentMainNodeId: targetSb.mainNodes[0].id,
          title: `${sc.name} 分支`,
          question: '验证目标可执行门禁',
          assigneeBot: 'Helium',
          laneColor: 'teal'
        })
      }

      await w.command('cognivein.runGate')
      await w.command('cognivein.generateAuditBrief')
      await w.command('cognivein.archiveActive')
      expectedGateRuns += 1
      assert.equal(gateRuns, expectedGateRuns, `${sc.name}: gate must run once on target`)

      const storeNow = host.data().storage[STORE_KEY] as CogniVeinStoreState
      validateStore(storeNow)
      const targetNow = storeNow.sandboxes.find((s) => s.id === targetId)!
      assert.equal(targetNow.status, 'archived', `${sc.name}: target must be archived`)
      assert.ok(
        targetNow.branches.some((b) => Boolean(b.gateReport && b.auditBrief)),
        `${sc.name}: target must have gateReport & auditBrief`
      )
      const sbANow = storeNow.sandboxes.find((s) => s.id === idA)!
      assert.equal(sbANow.status, 'active', `${sc.name}: A must stay active & untouched`)
      assert.equal(sbANow.branches.find((b) => b.id === branchA)?.gateReport, undefined)
      const sbCNow = storeNow.sandboxes.find((s) => s.id === idC)!
      assert.equal(sbCNow.status, 'archived', `${sc.name}: archived C must stay intact`)
      assert.equal(sbCNow.branches.length, 0)
    }
    const finalStore = host.data().storage[STORE_KEY] as CogniVeinStoreState
    assert.ok(
      finalStore.sandboxes.find((s) => s.id === idB)?.branches.find((b) => b.id === branchB)
        ?.gateReport
    )

    await w.deactivate()
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
})

test('P1-2 & P1-3: live mirrors in Git repos and Git worktrees stay 100% invisible to git status, and announce() skips redundant IPC', async () => {
  const root = mkdtempSync(join(tmpdir(), 'cognivein-p12-gitclean-'))
  try {
    const mainRepo = join(root, 'main-repo')
    const linkedWt = join(root, 'linked-wt')
    mkdirSync(mainRepo, { recursive: true })
    execFileSync('git', ['init', '-b', 'main'], { cwd: mainRepo, stdio: 'pipe' })
    execFileSync('git', ['config', 'user.email', 'test@example.com'], {
      cwd: mainRepo,
      stdio: 'pipe'
    })
    execFileSync('git', ['config', 'user.name', 'Test'], { cwd: mainRepo, stdio: 'pipe' })
    writeFileSync(join(mainRepo, 'README.md'), '# Clean Repo\n')
    execFileSync('git', ['add', '-A'], { cwd: mainRepo, stdio: 'pipe' })
    execFileSync('git', ['commit', '-m', 'init'], { cwd: mainRepo, stdio: 'pipe' })
    execFileSync('git', ['worktree', 'add', '-b', 'feat-wt', linkedWt], {
      cwd: mainRepo,
      stdio: 'pipe'
    })

    for (const [label, repoPath] of [
      ['main git repo', mainRepo],
      ['linked git worktree', linkedWt]
    ] as const) {
      let itemTitle = '实机清洁工作树测试'
      const bridge: BotBridge = {
        list: async () => [
          { name: 'neon4', agent: 'antigravity', purpose: 'coord', chatsCount: 1 }
        ],
        chats: async () => [],
        send: async () => ({ messageId: 'm1' }),
        listBotItems: async () => [
          {
            number: 77,
            uid: 'U77',
            title: itemTitle,
            status: 'in_progress',
            owner: { name: 'neon4' },
            updatedAt: 1_798_570_000_000
          }
        ],
        showBotItem: async () => null,
        listLiveWorktrees: async () => []
      }
      const host = mockHost({
        capabilities: [
          'storage:own',
          'settings:own',
          'workspace:read',
          'workspace:write',
          'agent:read',
          'notifications:show'
        ],
        results: {
          'workspace.readContext': {
            workspaceId: 'ws_git',
            displayName: label,
            branch: 'main',
            terminals: []
          },
          'workspace.list': {
            workspaces: [
              {
                id: 'ws_git',
                name: label,
                kind: 'worktree',
                branch: 'main',
                path: repoPath,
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
      const w = await mountWorker(
        {
          default: (loft) =>
            registerWorker(loft, bridge, writeSnapshot, undefined, {
              disableInitialAutoRefresh: true
            })
        },
        { host, commands, events }
      )

      await w.request('cognivein.refreshLiveMissions', { force: true })
      await w.command('cognivein.openCanvas')

      const opened = host.callsOf('editor.open').at(-1) as { path: string }
      const expectedMirrorPath =
        label === 'main git repo'
          ? '.git/cognivein-live/cognivein-live_item_77.cognivein.json'
          : '.cognivein-live/cognivein-live_item_77.cognivein.json'
      assert.equal(
        opened.path,
        expectedMirrorPath,
        `${label}: live mirror must open inside ${label === 'main git repo' ? '.git/cognivein-live/' : '.cognivein-live/'}`
      )
      assert.equal(
        existsSync(join(repoPath, 'cognivein-live_item_77.cognivein.json')),
        false,
        `${label}: repo root must NEVER contain untracked cognivein-live_item_77.cognivein.json`
      )
      const porcelain = execFileSync('git', ['status', '--porcelain'], {
        cwd: repoPath,
        encoding: 'utf8'
      }).trim()
      assert.equal(porcelain, '', `${label}: git status --porcelain MUST stay 100% empty`)

      // P1-3: Unchanged live refresh MUST skip redundant statusBar.update and panels.post!
      const barBefore = host.callsOf('statusBar.update').length
      const postsBefore = w.posts.length
      await w.request('cognivein.refreshLiveMissions', { force: true })
      assert.equal(
        host.callsOf('statusBar.update').length,
        barBefore,
        `${label}: unchanged refresh must skip redundant statusBar.update`
      )
      assert.equal(
        w.posts.length,
        postsBefore,
        `${label}: unchanged refresh must skip redundant cognivein.updated post`
      )

      // Genuine title change DOES trigger panels.post!
      itemTitle = '实机清洁工作树测试（已更新）'
      await w.request('cognivein.refreshLiveMissions', { force: true })
      assert.equal(
        w.posts.length,
        postsBefore + 1,
        `${label}: content change must push cognivein.updated`
      )

      await w.deactivate()
    }
  } finally {
    rmSync(root, { recursive: true, force: true })
  }
})

test('Sol6.2 R6 P2-2: fallback mirror opened from known-UID 77/U1 rejects queued promote across all 6 pending-write/refresh races while preserving legacy UID-less compatibility', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'cognivein-r6-p22-fallback-uid-'))
  try {
    const repoDir = join(dir, 'repo')
    mkdirSync(repoDir, { recursive: true })
    const sbA = createSandbox({ title: '本地 A', goal: 'A' })
    const sbB = createSandbox({ title: '本地 B', goal: 'B' })
    const sbC = createSandbox({ title: '归档 C', goal: 'C' })
    archiveSandbox(sbC, { archiveSummary: '归档 C 摘要' })
    const initialStore: CogniVeinStoreState = {
      activeSandboxId: sbA.id,
      sandboxes: [sbA, sbB, sbC],
      updatedAt: 1000
    }

    const scenarios: Array<{
      name: string
      triggerPending: (w: Awaited<ReturnType<typeof mountWorker>>) => Promise<unknown>
      refreshKind: 'manual' | 'event'
    }> = []
    for (const refreshKind of ['manual', 'event'] as const) {
      scenarios.push(
        {
          name: `openCanvas(B) + ${refreshKind}`,
          triggerPending: (w) => w.command('cognivein.openCanvas', { sandboxId: sbB.id }),
          refreshKind
        },
        {
          name: `sandbox.create + ${refreshKind}`,
          triggerPending: (w) =>
            w.request('cognivein.sandbox.create', { title: '新建失败', goal: 'g' }),
          refreshKind
        },
        {
          name: `sandbox.forkFromArchive(C) + ${refreshKind}`,
          triggerPending: (w) =>
            w.request('cognivein.sandbox.forkFromArchive', {
              archiveSandboxId: sbC.id,
              newTitle: '派生失败',
              newGoal: 'g'
            }),
          refreshKind
        }
      )
    }

    for (const sc of scenarios) {
      const subDir = join(repoDir, sc.name.replace(/[^a-zA-Z0-9_-]/g, '_'))
      mkdirSync(subDir, { recursive: true })
      let currentItems: LiveBotItem[] = [
        {
          number: 77,
          uid: 'U1',
          title: 'Original U1',
          status: 'in_progress',
          owner: { name: 'neon4' },
          updatedAt: Date.now()
        }
      ]
      let pauseNextStoreSet = false
      let rejectPausedSet: ((err: Error) => void) | null = null
      let onStoreSetEntered: (() => void) | null = null
      let onListItemsReadAfterPause: (() => void) | null = null

      const bridge: BotBridge = {
        list: async () => [
          { name: 'neon4', agent: 'antigravity', purpose: 'coord', chatsCount: 1 }
        ],
        chats: async () => [],
        send: async () => ({ messageId: 'm1' }),
        listBotItems: async () => {
          const snap = structuredClone(currentItems)
          if (onListItemsReadAfterPause) {
            const cb = onListItemsReadAfterPause
            onListItemsReadAfterPause = null
            cb()
          }
          return snap
        },
        showBotItem: async () => null,
        listLiveWorktrees: async () => []
      }

      const host = mockHost({
        capabilities: [
          'storage:own',
          'settings:own',
          'workspace:read',
          'workspace:write',
          'agent:read',
          'notifications:show'
        ],
        storage: { [STORE_KEY]: structuredClone(initialStore) as unknown as JsonValue },
        results: {
          'workspace.readContext': {
            workspaceId: 'ws_local',
            displayName: 'local',
            branch: 'main',
            terminals: []
          },
          'workspace.list': {
            workspaces: [
              {
                id: 'ws_local',
                name: 'local',
                kind: 'worktree',
                branch: 'main',
                path: subDir,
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

      const w = await mountWorker(
        {
          default: (loft) => {
            const origSet = loft.storage.set.bind(loft.storage)
            const wrappedLoft: LoftWorkerApi = {
              ...loft,
              storage: {
                ...loft.storage,
                async set(key, value) {
                  if (key === STORE_KEY && pauseNextStoreSet) {
                    pauseNextStoreSet = false
                    await new Promise<void>((_, reject) => {
                      rejectPausedSet = reject
                      onStoreSetEntered?.()
                    })
                  }
                  return origSet(key, value)
                }
              }
            }
            return registerWorker(wrappedLoft, bridge, writeSnapshot, undefined, {
              debounceMs: 5,
              cooldownMs: 0,
              disableInitialAutoRefresh: true
            })
          }
        },
        { host, commands, events }
      )

      // 1. Open 77/U1 -> creates primary file with itemUid: U1
      await w.request('cognivein.refreshLiveMissions', { force: true })
      await w.request('cognivein.sandbox.select', { sandboxId: 'live_item_77' })
      await w.request('cognivein.sandbox.openInEditor', { sandboxId: 'live_item_77' })
      const primary77Path = join(subDir, 'cognivein-live_item_77.cognivein.json')
      const originalU1Bytes = readFileSync(primary77Path, 'utf8')

      // 2. Shrink list to ONLY UID-less #77, then parameterless openCanvas -> fallback mirror carries identityUnverified + U1!
      currentItems = [
        {
          number: 77,
          title: 'Original U1',
          status: 'in_progress',
          owner: { name: 'neon4' },
          updatedAt: Date.now() + 100
        }
      ]
      await w.request('cognivein.refreshLiveMissions', { force: true })
      await w.command('cognivein.openCanvas')
      const fallbackPath = join(subDir, 'cognivein-live-mirror-77.cognivein.json')
      assert.equal(existsSync(fallbackPath), true, `${sc.name}: fallback mirror must exist`)
      const fallbackDoc = JSON.parse(readFileSync(fallbackPath, 'utf8')) as {
        liveMission?: {
          itemUid?: string
          identityUnverified?: boolean
          unverifiedExpectedUid?: string
        }
      }
      assert.equal(fallbackDoc.liveMission?.itemUid, undefined)
      assert.equal(fallbackDoc.liveMission?.identityUnverified, true)
      assert.equal(fallbackDoc.liveMission?.unverifiedExpectedUid, 'U1')
      assert.equal(readFileSync(primary77Path, 'utf8'), originalU1Bytes)

      // 3. Stall a storage.set write, queue UID-less promoteLiveMission, refresh to 77/U2, then reject stalled write!
      const opensBefore = host.callsOf('editor.open').length
      const storeCountBefore = (host.data().storage[STORE_KEY] as CogniVeinStoreState).sandboxes
        .length
      pauseNextStoreSet = true
      const enteredP = new Promise<void>((r) => {
        onStoreSetEntered = r
      })
      const stalledP = sc.triggerPending(w)
      await enteredP

      // Queue promote WITHOUT expectedItemUid (simulating an unguarded or legacy caller on the fallback mirror)
      const queuedPromoteP = w.request('cognivein.promoteLiveMission', {
        sandboxId: 'live_item_77'
      })

      // Switch Worker live list to 77/U2 while promote is queued
      currentItems = [
        {
          number: 77,
          uid: 'U2',
          title: 'Alternate U2',
          status: 'in_progress',
          owner: { name: 'neon4' },
          updatedAt: Date.now() + 200
        }
      ]
      const listReadP = new Promise<void>((r) => {
        onListItemsReadAfterPause = r
      })
      const refreshP =
        sc.refreshKind === 'manual'
          ? w.request('cognivein.refreshLiveMissions', { force: true })
          : w.emit('agent.status.changed', {
              workspaceId: 'ws_local',
              paneKey: 'p1',
              state: 'working',
              receivedAt: Date.now()
            })
      await listReadP
      await new Promise((r) => setTimeout(r, 30))

      // Reject stalled write so queued promote executes against refreshed 77/U2
      rejectPausedSet!(new Error('simulated_store_failure'))
      await stalledP.catch(() => {})
      await refreshP

      await assert.rejects(
        () => queuedPromoteP,
        (err: unknown) =>
          (err as { code?: string } | null)?.code === COGNIVEIN_ERROR_CODES.ITEM_UID_MISMATCH
      )
      assert.equal(
        (host.data().storage[STORE_KEY] as CogniVeinStoreState).sandboxes.length,
        storeCountBefore,
        `${sc.name}: 0 clones must be added to STORE_KEY`
      )
      const extraOpens = (
        host.callsOf('editor.open').slice(opensBefore) as Array<{ path: string }>
      ).map((c) => c.path)
      const expectedOpens = sc.name.startsWith('openCanvas(B)')
        ? [`cognivein-${sbB.id}.cognivein.json`]
        : []
      assert.deepEqual(extraOpens, expectedOpens, `${sc.name}: 0 promoted editors may be opened`)
      assert.equal(
        readFileSync(primary77Path, 'utf8'),
        originalU1Bytes,
        `${sc.name}: U1 primary file must remain byte-identical`
      )

      await w.deactivate()
    }

    // Legacy positive control: item #55 that NEVER had any itemUid still opens & promotes cleanly
    const legacyDir = join(repoDir, 'legacy_uidless_55')
    mkdirSync(legacyDir, { recursive: true })
    const legacyBridge: BotBridge = {
      list: async () => [{ name: 'neon4', agent: 'antigravity', purpose: 'coord', chatsCount: 1 }],
      chats: async () => [],
      send: async () => ({ messageId: 'm1' }),
      listBotItems: async () => [
        {
          number: 55,
          title: 'Legacy No-UID 55',
          status: 'in_progress',
          owner: { name: 'neon4' },
          updatedAt: Date.now()
        }
      ],
      showBotItem: async () => null,
      listLiveWorktrees: async () => []
    }
    const legacyHost = mockHost({
      capabilities: [
        'storage:own',
        'settings:own',
        'workspace:read',
        'workspace:write',
        'agent:read',
        'notifications:show'
      ],
      storage: { [STORE_KEY]: structuredClone(initialStore) as unknown as JsonValue },
      results: {
        'workspace.readContext': {
          workspaceId: 'ws_local',
          displayName: 'local',
          branch: 'main',
          terminals: []
        },
        'workspace.list': {
          workspaces: [
            {
              id: 'ws_local',
              name: 'local',
              kind: 'worktree',
              branch: 'main',
              path: legacyDir,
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
    const wLegacy = await mountWorker(
      {
        default: (loft) =>
          registerWorker(loft, legacyBridge, writeSnapshot, undefined, {
            disableInitialAutoRefresh: true
          })
      },
      { host: legacyHost, commands, events }
    )
    await wLegacy.request('cognivein.refreshLiveMissions', { force: true })
    await wLegacy.command('cognivein.openCanvas')
    const promoted55 = await wLegacy.request('cognivein.promoteLiveMission', {
      sandboxId: 'live_item_55'
    })
    assert.equal(promoted55.ok, true)
    assert.equal(promoted55.opened, true)
    await wLegacy.deactivate()
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
})

test('Round-8 P0-2 & P1-Refresh: page-2 failure calls showBotItem + blocks Tier-0 contamination, cooldown window crossing re-arms, bursts do not starve, and concurrent force waits for real forced refresh', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'cognivein-r8-refresh-'))
  try {
    // 1. P0-2 + Partial-List Show Cache Guard: A closed & B active same title during Bot 1 page-2 failure
    let bot1Phase: 'warm' | 'page2fail' = 'warm'
    let showCalls = 0
    const bridge1: BotBridge = {
      list: async () => [
        { name: 'botA', agent: 'codex', purpose: 'a', chatsCount: 1 },
        { name: 'botB', agent: 'codex', purpose: 'b', chatsCount: 1 }
      ],
      chats: async () => [],
      send: async () => ({ messageId: 'm1' }),
      listBotItemsDetailed: async (botName) => {
        if (botName === 'botB') return { items: [], truncated: false }
        if (bot1Phase === 'warm') {
          return {
            truncated: false,
            items: [
              {
                number: 10,
                uid: 'U10',
                version: 1,
                lastEventId: 'e1',
                title: 'Task A',
                status: 'needs_you',
                question: { text: 'Old question?' },
                owner: { name: 'botA' },
                links: [
                  {
                    kind: 'dispatch',
                    ref: 'ctx_10',
                    title: 'Review repository build and release status',
                    state: 'working',
                    agent: 'codex'
                  }
                ],
                updatedAt: 1000
              }
            ]
          }
        }
        throw new Error('page-2 failed')
      },
      showBotItem: async (num) => {
        showCalls += 1
        if (bot1Phase === 'warm') {
          return {
            number: num,
            uid: 'U10',
            version: 1,
            lastEventId: 'e1',
            title: 'Task A',
            status: 'needs_you',
            question: { text: 'Old question?' },
            owner: { name: 'botA' },
            links: [
              {
                kind: 'dispatch',
                ref: 'ctx_10',
                title: 'Review repository build and release status',
                state: 'working',
                agent: 'codex'
              }
            ],
            updatedAt: 1000
          }
        }
        return {
          number: num,
          uid: 'U10',
          version: 2,
          lastEventId: 'e2',
          title: 'Task A',
          status: 'done',
          question: null,
          hasQuestion: true,
          links: [],
          owner: { name: 'botA' },
          updatedAt: 2000
        }
      },
      listLiveWorktreesDetailed: async () => ({
        truncated: false,
        worktrees: [
          {
            worktreeId: 'repo::/ws/b',
            hostId: 'local',
            branch: 'branch-20',
            bot: 'botA',
            agents: [
              {
                paneKey: 'p20',
                loftSessionId: 's20',
                state: 'working',
                agentType: 'codex',
                taskTitle: 'Review repository build and release status',
                prompt: 'PROMPT_20',
                lastAssistantMessage: 'ANSWER_20',
                toolName: 'TOOL_20',
                toolInput: 'INPUT_20',
                updatedAt: 2000
              }
            ]
          }
        ]
      })
    }
    const host1 = mockHost({
      capabilities: [
        'storage:own',
        'settings:own',
        'workspace:read',
        'workspace:write',
        'agent:read',
        'notifications:show'
      ],
      results: {
        'workspace.readContext': {
          workspaceId: 'ws_1',
          displayName: 'ws1',
          branch: 'main',
          terminals: []
        },
        'workspace.list': {
          workspaces: [
            {
              id: 'ws_1',
              name: 'ws1',
              kind: 'worktree',
              branch: 'main',
              path: dir,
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
    const w1 = await mountWorker(
      {
        default: (loft) =>
          registerWorker(loft, bridge1, writeSnapshot, undefined, {
            cooldownMs: 0,
            debounceMs: 5,
            disableInitialAutoRefresh: true
          })
      },
      { host: host1, commands, events }
    )
    await w1.request('cognivein.refreshLiveMissions', { force: true })
    assert.equal(showCalls, 1)

    // Now bot1 fails page-2; non-forced refresh MUST STILL call showBotItem(10), observe done, and remove A!
    bot1Phase = 'page2fail'
    const afterPartialFail = await w1.request('cognivein.refreshLiveMissions', { force: false })
    assert.equal(showCalls, 2, 'Partial list failure MUST NOT reuse stale show cache')
    assert.equal(
      afterPartialFail.state.sandboxes.some((s: { id: string }) => s.id === 'live_item_10'),
      false,
      'Closed item A observed via showBotItem must be evicted even during list failure'
    )
    await w1.deactivate()

    // 2. Concurrent force: true arriving during an in-flight normal refresh MUST wait for and execute a real forced refresh
    let releaseSlowPs: (() => void) | null = null
    let itemTitle2 = 'Before Force'
    let showCalls2 = 0
    let listCalls2 = 0
    const bridge2: BotBridge = {
      list: async () => [{ name: 'botA', agent: 'codex', purpose: 'a', chatsCount: 1 }],
      chats: async () => [],
      send: async () => ({ messageId: 'm1' }),
      listBotItemsDetailed: async () => {
        listCalls2 += 1
        return {
          truncated: false,
          items: [
            {
              number: 30,
              uid: 'U30',
              version: 1,
              lastEventId: 'e1',
              title: itemTitle2,
              status: 'in_progress',
              owner: { name: 'botA' },
              links: [
                { kind: 'dispatch', ref: 'ctx_30', title: 'work', state: 'working', agent: 'codex' }
              ],
              updatedAt: 1000
            }
          ]
        }
      },
      showBotItem: async (num) => {
        showCalls2 += 1
        return {
          number: num,
          uid: 'U30',
          version: 1,
          lastEventId: 'e1',
          title: itemTitle2,
          status: 'in_progress',
          owner: { name: 'botA' },
          links: [],
          updatedAt: 1000
        }
      },
      listLiveWorktreesDetailed: async () => {
        if (listCalls2 === 2) {
          await new Promise<void>((r) => {
            releaseSlowPs = r
          })
        }
        return { worktrees: [], truncated: false }
      }
    }
    const w2 = await mountWorker(
      {
        default: (loft) =>
          registerWorker(loft, bridge2, writeSnapshot, undefined, {
            cooldownMs: 0,
            debounceMs: 5,
            disableInitialAutoRefresh: true
          })
      },
      { host: host1, commands, events }
    )
    await w2.request('cognivein.refreshLiveMissions', { force: true })
    assert.equal(showCalls2, 1)

    const normalInFlight = w2.request('cognivein.refreshLiveMissions', { force: false })
    for (let i = 0; i < 30 && !releaseSlowPs; i += 1) {
      await new Promise((r) => setTimeout(r, 5))
    }
    assert.ok(releaseSlowPs, 'Normal refresh must pause on worktree ps')
    itemTitle2 = 'After Force Fresh'
    const concurrentForce1 = w2.request('cognivein.refreshLiveMissions', { force: true })
    const concurrentForce2 = w2.request('cognivein.refreshLiveMissions', { force: true })
    releaseSlowPs!()
    await normalInFlight
    const [resForce1, resForce2] = await Promise.all([concurrentForce1, concurrentForce2])
    assert.equal(showCalls2, 2, 'Concurrent force: true MUST execute a real forced showBotItem')
    assert.ok(
      resForce1.state.sandboxes.some((s: { title: string }) =>
        s.title.includes('After Force Fresh')
      )
    )
    assert.ok(
      resForce2.state.sandboxes.some((s: { title: string }) =>
        s.title.includes('After Force Fresh')
      )
    )
    await w2.deactivate()

    // 3. Continuous event bursts fire bounded refreshes (max-wait) instead of starving indefinitely
    let burstListCalls = 0
    const bridge3: BotBridge = {
      list: async () => [{ name: 'botA', agent: 'codex', purpose: 'a', chatsCount: 1 }],
      chats: async () => [],
      send: async () => ({ messageId: 'm1' }),
      listBotItemsDetailed: async () => {
        burstListCalls += 1
        return { items: [], truncated: false }
      },
      showBotItem: async () => null,
      listLiveWorktreesDetailed: async () => ({ worktrees: [], truncated: false })
    }
    const w3 = await mountWorker(
      {
        default: (loft) =>
          registerWorker(loft, bridge3, writeSnapshot, undefined, {
            cooldownMs: 0,
            debounceMs: 60,
            disableInitialAutoRefresh: true
          })
      },
      { host: host1, commands, events }
    )
    await w3.request('cognivein.refreshLiveMissions', { force: true })
    assert.equal(burstListCalls, 1)
    // Emit events every 25ms (< 60ms debounce) for 220ms (> 120ms maxWait): MUST fire at least once during burst!
    for (let i = 0; i < 9; i += 1) {
      await w3.emit('agent.status.changed', {
        workspaceId: 'ws_1',
        paneKey: 'p1',
        state: 'working',
        receivedAt: Date.now()
      })
      await new Promise((r) => setTimeout(r, 25))
    }
    assert.ok(
      burstListCalls >= 2,
      `Continuous event burst MUST NOT starve refreshes indefinitely (got ${burstListCalls})`
    )
    await w3.deactivate()

    // 4. Cooldown crossing 60s active -> background boundary re-arms instead of silently dropping final refresh
    {
      const g = globalThis as unknown as {
        Date: DateConstructor
        setTimeout: typeof setTimeout
        clearTimeout: typeof clearTimeout
      }
      const origDateNow = g.Date.now
      const origSetTimeout = g.setTimeout
      const origClearTimeout = g.clearTimeout
      let fakeNow = 1_800_000_000_000
      let nextTimerId = 1
      const timers = new Map<number, { fireAt: number; fn: () => void }>()
      const advanceVirtualClock = async (ms: number) => {
        const target = fakeNow + ms
        for (;;) {
          let earliestId: number | null = null
          let earliestAt = Infinity
          for (const [id, entry] of timers.entries()) {
            if (entry.fireAt <= target && entry.fireAt < earliestAt) {
              earliestAt = entry.fireAt
              earliestId = id
            }
          }
          if (earliestId === null) break
          const entry = timers.get(earliestId)!
          timers.delete(earliestId)
          fakeNow = entry.fireAt
          entry.fn()
          await new Promise<void>((r) => origSetTimeout(r, 0))
        }
        fakeNow = target
      }

      let windowListCalls = 0
      let windowVersion = 1
      const bridge4: BotBridge = {
        list: async () => [{ name: 'botA', agent: 'codex', purpose: 'a', chatsCount: 1 }],
        chats: async () => [],
        send: async () => ({ messageId: 'm1' }),
        listBotItemsDetailed: async () => {
          windowListCalls += 1
          return {
            truncated: false,
            items: [
              {
                number: 44,
                uid: 'U44',
                version: windowVersion,
                lastEventId: `e${windowVersion}`,
                title: `Window v${windowVersion}`,
                status: 'in_progress',
                owner: { name: 'botA' },
                updatedAt: fakeNow
              }
            ]
          }
        },
        showBotItem: async (num) => ({
          number: num,
          uid: 'U44',
          version: windowVersion,
          lastEventId: `e${windowVersion}`,
          title: `Window v${windowVersion}`,
          status: 'in_progress',
          owner: { name: 'botA' },
          updatedAt: fakeNow
        }),
        listLiveWorktreesDetailed: async () => ({ worktrees: [], truncated: false })
      }
      try {
        g.Date.now = () => fakeNow
        g.setTimeout = ((fn: () => void, ms?: number) => {
          const id = nextTimerId++
          timers.set(id, { fireAt: fakeNow + Math.max(0, Number(ms) || 0), fn })
          return id as unknown as ReturnType<typeof setTimeout>
        }) as typeof setTimeout
        g.clearTimeout = ((id: ReturnType<typeof setTimeout>) => {
          timers.delete(id as unknown as number)
        }) as typeof clearTimeout

        const w4 = await mountWorker(
          {
            default: (loft) =>
              registerWorker(loft, bridge4, writeSnapshot, undefined, {
                disableInitialAutoRefresh: true
              })
          },
          { host: host1, commands, events }
        )

        // 0s: forced refresh completes (marks lastUiActivityAt = 0s, lastSyncedAt = 0s)
        await w4.request('cognivein.refreshLiveMissions', { force: true })
        assert.equal(windowListCalls, 1)

        // 55s: event triggers active refresh at 56.5s (1.5s active debounce)
        await advanceVirtualClock(55_000)
        await w4.emit('agent.status.changed', {
          workspaceId: 'ws_1',
          paneKey: 'p1',
          state: 'working',
          receivedAt: fakeNow
        })
        await advanceVirtualClock(1_600)
        assert.equal(windowListCalls, 2)

        // 59s: bump version and emit final event (scheduled at 56.5s + 5s = 61.5s,
        // where background 15s cooldown now applies!). MUST re-arm and fire at 71.5s!
        await advanceVirtualClock(2_400)
        windowVersion = 2
        await w4.emit('agent.status.changed', {
          workspaceId: 'ws_1',
          paneKey: 'p1',
          state: 'working',
          receivedAt: fakeNow
        })
        await advanceVirtualClock(3_000)
        assert.equal(windowListCalls, 2, 'At 62s background 15s cooldown is still active')
        await advanceVirtualClock(10_500)
        assert.equal(
          windowListCalls,
          3,
          'Trailing refresh crossing 60s active->background window MUST re-arm and fire at ~71.5s'
        )
        await w4.deactivate()
      } finally {
        g.Date.now = origDateNow
        g.setTimeout = origSetTimeout
        g.clearTimeout = origClearTimeout
      }
    }
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
})

test('Round-8 P1 Git Mirror Cleanliness + Legacy Root U1 Inheritance across main repo & linked worktree', async () => {
  const root = mkdtempSync(join(tmpdir(), 'cognivein-r8-gitmirror-'))
  const externalMirrorDirsToClean = new Set<string>()
  try {
    const makeGitRepoPair = (name: string) => {
      const mainRepo = join(root, `${name}-main`)
      const linkedWt = join(root, `${name}-wt`)
      mkdirSync(mainRepo, { recursive: true })
      execFileSync('git', ['init', '-b', 'main'], { cwd: mainRepo, stdio: 'pipe' })
      execFileSync('git', ['config', 'user.email', 'test@example.com'], {
        cwd: mainRepo,
        stdio: 'pipe'
      })
      execFileSync('git', ['config', 'user.name', 'Test'], { cwd: mainRepo, stdio: 'pipe' })
      writeFileSync(join(mainRepo, 'README.md'), '# Repo\n')
      writeFileSync(join(mainRepo, 'versioned-ignore.txt'), 'TRACKED_ORIGINAL\n')
      execFileSync('git', ['add', '-A'], { cwd: mainRepo, stdio: 'pipe' })
      execFileSync('git', ['commit', '-m', 'init'], { cwd: mainRepo, stdio: 'pipe' })
      execFileSync('git', ['worktree', 'add', '-b', 'wt-branch', linkedWt], {
        cwd: mainRepo,
        stdio: 'pipe'
      })
      return { mainRepo, linkedWt }
    }

    const openLiveInRepo = async (repoPath: string, item: LiveBotItem) => {
      const bridge: BotBridge = {
        list: async () => [{ name: 'neon4', agent: 'antigravity', purpose: 'c', chatsCount: 1 }],
        chats: async () => [],
        send: async () => ({ messageId: 'm1' }),
        listBotItems: async () => [item],
        showBotItem: async () => null,
        listLiveWorktrees: async () => []
      }
      const host = mockHost({
        capabilities: [
          'storage:own',
          'settings:own',
          'workspace:read',
          'workspace:write',
          'agent:read',
          'notifications:show'
        ],
        results: {
          'workspace.readContext': {
            workspaceId: 'ws_g',
            displayName: 'git',
            branch: 'main',
            terminals: []
          },
          'workspace.list': {
            workspaces: [
              {
                id: 'ws_g',
                name: 'git',
                kind: 'worktree',
                branch: 'main',
                path: repoPath,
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
      const w = await mountWorker(
        {
          default: (loft) =>
            registerWorker(loft, bridge, writeSnapshot, undefined, {
              disableInitialAutoRefresh: true
            })
        },
        { host, commands, events }
      )
      await w.request('cognivein.refreshLiveMissions', { force: true })
      const openRes = await w.request('cognivein.sandbox.openInEditor', {
        sandboxId: `live_item_${item.number}`
      })
      if (openRes.filePath) {
        const extBase = resolve(join(tmpdir(), 'agent-loft-cognivein-live'))
        const parentDir = resolve(dirname(openRes.filePath))
        if (parentDir.startsWith(`${extBase}/`) || parentDir.startsWith(`${extBase}\\`)) {
          externalMirrorDirsToClean.add(parentDir)
        }
      }
      return { w, host, openRes }
    }

    const sampleItem: LiveBotItem = {
      number: 77,
      uid: 'U77',
      title: 'Git Clean Mirror',
      status: 'in_progress',
      owner: { name: 'neon4' },
      updatedAt: 1_798_570_000_000
    }

    // (a) .gitignore allowlist (* / !*/ / !*.json) -> git status 100% EMPTY on BOTH main repo & linked worktree
    const pairA = makeGitRepoPair('allowlist')
    writeFileSync(join(pairA.mainRepo, '.gitignore'), '*\n!*/\n!*.txt\n!*.json\n')
    execFileSync('git', ['add', '-f', '.gitignore'], { cwd: pairA.mainRepo, stdio: 'pipe' })
    execFileSync('git', ['commit', '-m', 'add allowlist'], { cwd: pairA.mainRepo, stdio: 'pipe' })
    execFileSync('git', ['merge', 'main'], { cwd: pairA.linkedWt, stdio: 'pipe' })

    for (const [label, repoPath] of [
      ['main', pairA.mainRepo],
      ['linked-wt', pairA.linkedWt]
    ] as const) {
      const { w, openRes } = await openLiveInRepo(repoPath, sampleItem)
      const status = execFileSync('git', ['status', '--porcelain=v1', '--untracked-files=all'], {
        cwd: repoPath,
        encoding: 'utf8'
      }).trim()
      assert.equal(status, '', `allowlist (${label}): git status MUST be 100% empty`)
      if (label === 'main') {
        assert.equal(openRes.opened, true, 'main repo opens cleanly inside .git/cognivein-live/')
      } else {
        assert.equal(
          openRes.opened,
          false,
          'linked worktree with allowlist must NOT fall back to root or dirty git status'
        )
      }
      await w.deactivate()
    }

    // (b) info/exclude chmod 0444 -> git status 100% EMPTY on BOTH main repo & linked worktree
    const pairB = makeGitRepoPair('readonly-exclude')
    const excludeB = join(pairB.mainRepo, '.git', 'info', 'exclude')
    mkdirSync(dirname(excludeB), { recursive: true })
    writeFileSync(excludeB, '# readonly\n')
    chmodSync(excludeB, 0o444)
    try {
      for (const [label, repoPath] of [
        ['main', pairB.mainRepo],
        ['linked-wt', pairB.linkedWt]
      ] as const) {
        const { w } = await openLiveInRepo(repoPath, sampleItem)
        const status = execFileSync('git', ['status', '--porcelain=v1', '--untracked-files=all'], {
          cwd: repoPath,
          encoding: 'utf8'
        }).trim()
        assert.equal(status, '', `readonly exclude (${label}): git status MUST be 100% empty`)
        await w.deactivate()
      }
    } finally {
      chmodSync(excludeB, 0o644)
    }

    // (c) info/exclude symlink -> tracked versioned-ignore.txt MUST stay 100% unchanged!
    const pairC = makeGitRepoPair('symlink-exclude')
    const excludeC = join(pairC.mainRepo, '.git', 'info', 'exclude')
    rmSync(excludeC, { force: true })
    symlinkSync(join(pairC.mainRepo, 'versioned-ignore.txt'), excludeC)
    for (const [label, repoPath] of [
      ['main', pairC.mainRepo],
      ['linked-wt', pairC.linkedWt]
    ] as const) {
      const { w } = await openLiveInRepo(repoPath, sampleItem)
      assert.equal(
        readFileSync(join(pairC.mainRepo, 'versioned-ignore.txt'), 'utf8'),
        'TRACKED_ORIGINAL\n',
        `symlink exclude (${label}): tracked versioned-ignore.txt MUST NOT be modified`
      )
      const status = execFileSync('git', ['status', '--porcelain=v1', '--untracked-files=all'], {
        cwd: repoPath,
        encoding: 'utf8'
      }).trim()
      assert.equal(status, '', `symlink exclude (${label}): git status MUST be 100% empty`)
      await w.deactivate()
    }

    // (d) Legacy root U1 inheritance on upgrade restart (main repo & linked worktree)
    const pairD = makeGitRepoPair('legacy-u1')
    for (const [label, repoPath] of [
      ['main', pairD.mainRepo],
      ['linked-wt', pairD.linkedWt]
    ] as const) {
      const legacyRootPath = join(repoPath, 'cognivein-live_item_77.cognivein.json')
      const legacyDoc = createSandbox({
        title: '#77 · Legacy U1',
        goal: 'U1',
        mainBot: 'neon4',
        tags: []
      })
      legacyDoc.id = 'live_item_77'
      legacyDoc.liveMission = {
        readonly: true,
        itemNumber: 77,
        itemUid: 'U1',
        ownerBot: 'neon4',
        itemStatus: 'in_progress',
        activeWorkersCount: 0,
        totalWorkersCount: 0,
        syncedAt: 1000,
        source: 'agent-loft-live'
      }
      const legacyBytes = JSON.stringify(legacyDoc, null, 2) + '\n'
      writeFileSync(legacyRootPath, legacyBytes, 'utf8')

      let currentItems: LiveBotItem[] = [
        {
          number: 77,
          title: 'UID-less after restart',
          status: 'in_progress',
          owner: { name: 'neon4' },
          updatedAt: 2000
        }
      ]
      const bridgeD: BotBridge = {
        list: async () => [{ name: 'neon4', agent: 'antigravity', purpose: 'c', chatsCount: 1 }],
        chats: async () => [],
        send: async () => ({ messageId: 'm1' }),
        listBotItems: async () => structuredClone(currentItems),
        showBotItem: async () => null,
        listLiveWorktrees: async () => []
      }
      const hostD = mockHost({
        capabilities: [
          'storage:own',
          'settings:own',
          'workspace:read',
          'workspace:write',
          'agent:read',
          'notifications:show'
        ],
        results: {
          'workspace.readContext': {
            workspaceId: 'ws_d',
            displayName: label,
            branch: 'main',
            terminals: []
          },
          'workspace.list': {
            workspaces: [
              {
                id: 'ws_d',
                name: label,
                kind: 'worktree',
                branch: 'main',
                path: repoPath,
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
      const wD = await mountWorker(
        {
          default: (loft) =>
            registerWorker(loft, bridgeD, writeSnapshot, undefined, {
              disableInitialAutoRefresh: true
            })
        },
        { host: hostD, commands, events }
      )
      await wD.request('cognivein.refreshLiveMissions', { force: true })
      const openRes = await wD.request('cognivein.sandbox.openInEditor', {
        sandboxId: 'live_item_77'
      })
      assert.equal(openRes.opened, true, `${label}: upgraded mirror must open`)
      assert.ok(openRes.filePath && resolve(openRes.filePath) !== resolve(legacyRootPath))
      const writtenMirror = JSON.parse(readFileSync(openRes.filePath!, 'utf8')) as {
        liveMission?: { identityUnverified?: boolean; unverifiedExpectedUid?: string }
      }
      assert.equal(writtenMirror.liveMission?.identityUnverified, true)
      assert.equal(writtenMirror.liveMission?.unverifiedExpectedUid, 'U1')
      assert.equal(
        readFileSync(legacyRootPath, 'utf8'),
        legacyBytes,
        `${label}: legacy root file must remain untouched`
      )

      // Now refresh to U2 and attempt UID-less promoteLiveMission -> MUST reject with ITEM_UID_MISMATCH!
      currentItems = [
        {
          number: 77,
          uid: 'U2',
          title: 'Swapped U2',
          status: 'in_progress',
          owner: { name: 'neon4' },
          updatedAt: 3000
        }
      ]
      await wD.request('cognivein.refreshLiveMissions', { force: true })
      await assert.rejects(
        () => wD.request('cognivein.promoteLiveMission', { sandboxId: 'live_item_77' }),
        (err: unknown) =>
          (err as { code?: string })?.code === COGNIVEIN_ERROR_CODES.ITEM_UID_MISMATCH
      )
      await wD.deactivate()
    }
  } finally {
    for (const extDir of externalMirrorDirsToClean) {
      rmSync(extDir, { recursive: true, force: true })
    }
    try {
      rmdirSync(join(tmpdir(), 'agent-loft-cognivein-live'))
    } catch {
      // Ignore if non-empty or already removed
    }
    rmSync(root, { recursive: true, force: true })
  }
})

test('Round-8 P1 Gate RPC index isolation, P2 Unsettled Receipts cap (no FIFO eviction), and Safeguard #2 manualSelectionPinned broadcast', async () => {
  // 1. Real branch.runGate RPC MUST leave .git/index 100% untouched on stale-mtime unchanged file
  const repo = mkdtempSync(join(tmpdir(), 'cognivein-r8-gate-rpc-'))
  try {
    execFileSync('git', ['init', '-b', 'main'], { cwd: repo, stdio: 'pipe' })
    execFileSync('git', ['config', 'user.email', 'test@example.com'], { cwd: repo, stdio: 'pipe' })
    execFileSync('git', ['config', 'user.name', 'Test'], { cwd: repo, stdio: 'pipe' })
    writeFileSync(join(repo, 'anchor.md'), 'fixed\n')
    writeFileSync(join(repo, 'story.md'), 'line1\n')
    execFileSync('git', ['add', '-A'], { cwd: repo, stdio: 'pipe' })
    execFileSync('git', ['commit', '-m', 'init'], { cwd: repo, stdio: 'pipe' })
    writeFileSync(join(repo, 'story.md'), 'line2\n')
    const past = new Date(Date.now() - 120_000)
    utimesSync(join(repo, 'anchor.md'), past, past)

    const realIndexPath = join(repo, '.git', 'index')
    const beforeStat = statSync(realIndexPath, { bigint: true })
    const beforeBytes = readFileSync(realIndexPath, 'base64')

    const { worker: wg } = await fixture()
    const created = await wg.request('cognivein.sandbox.create', {
      title: 'Gate Index Test',
      goal: 'Verify zero index writes'
    })
    const forked = await wg.request('cognivein.branch.fork', {
      sandboxId: created.sandbox.id,
      parentMainNodeId: created.sandbox.mainNodes[0].id,
      title: 'Gate Branch',
      question: 'Run gate',
      assigneeBot: 'Sol6.2'
    })
    const gateRes = await wg.request('cognivein.branch.runGate', {
      sandboxId: created.sandbox.id,
      branchId: forked.branch.id,
      targetPath: repo
    })
    assert.equal(gateRes.report.status, 'pass')
    assert.equal(gateRes.report.changedFilesCount, 1)
    const afterStat = statSync(realIndexPath, { bigint: true })
    const afterBytes = readFileSync(realIndexPath, 'base64')
    assert.equal(existsSync(`${realIndexPath}.lock`), false)
    assert.equal(afterStat.ino, beforeStat.ino)
    assert.equal(afterStat.mtimeNs, beforeStat.mtimeNs)
    assert.equal(afterBytes, beforeBytes)
    await wg.deactivate()
  } finally {
    rmSync(repo, { recursive: true, force: true })
  }

  // 2. P2 Unsettled Receipts: 65th unsettled draft fails BEFORE bridge.send(); retry #1 reuses msg-1; 65+ normal dispatches succeed
  {
    const { worker: w, host, sent, stored } = await fixture()
    const created = await w.request('cognivein.sandbox.create', {
      title: 'Receipt Cap Test',
      goal: 'Zero duplicate sends'
    })
    const sbId = created.sandbox.id
    const rootId = created.sandbox.mainNodes[0].id
    const branchIds: string[] = []
    for (let i = 0; i < 65; i += 1) {
      const f = await w.request('cognivein.branch.fork', {
        sandboxId: sbId,
        parentMainNodeId: rootId,
        title: `Draft ${i}`,
        question: `Q ${i}`,
        assigneeBot: 'Sol6.2'
      })
      branchIds.push(f.branch.id)
    }

    let data = stored()
    let metaData: unknown = null
    let failWrites = true
    host.respond('storage.get', ({ key }: { key: string }) => ({
      value: key === GATE_META_KEY ? metaData : data
    }))
    host.respond('storage.set', ({ key, value }: { key: string; value: unknown }) => {
      if (failWrites) throw new Error('storage_down')
      if (key === GATE_META_KEY) metaData = value
      else data = value as CogniVeinStoreState
      return { ok: true }
    })

    for (let i = 0; i < 64; i += 1) {
      await assert.rejects(
        () => w.request('cognivein.branch.dispatch', { sandboxId: sbId, branchId: branchIds[i] }),
        /storage_down/
      )
    }
    assert.equal(sent.length, 64)

    // 65th distinct draft MUST fail BEFORE bridge.send() with UNSETTLED_RECEIPTS_LIMIT!
    await assert.rejects(
      () => w.request('cognivein.branch.dispatch', { sandboxId: sbId, branchId: branchIds[64] }),
      (err: unknown) => (err as { code?: string })?.code === 'UNSETTLED_RECEIPTS_LIMIT'
    )
    assert.equal(sent.length, 64, '65th unsettled draft MUST NOT invoke bridge.send()')

    // Recover storage and retry draft #1 -> MUST reuse message-1 (still 64 total sends!)
    failWrites = false
    const recovered1 = await w.request('cognivein.branch.dispatch', {
      sandboxId: sbId,
      branchId: branchIds[0]
    })
    assert.equal(recovered1.branch.dispatch?.messageId, 'message-1')
    assert.equal(sent.length, 64, 'Retrying draft #1 MUST reuse message-1 without duplicate send')

    // Now slot freed -> draft #65 succeeds cleanly!
    const dispatched65 = await w.request('cognivein.branch.dispatch', {
      sandboxId: sbId,
      branchId: branchIds[64]
    })
    assert.equal(dispatched65.dispatched, true)
    assert.equal(sent.length, 65)
    await w.deactivate()
  }

  // 3. Safeguards #1 & #2: timeless item emits 0 redundant pushes across 10 polls; manualSelectionPinned switch broadcasts cognivein.updated
  {
    const dir = mkdtempSync(join(tmpdir(), 'cognivein-r8-safeguards-'))
    try {
      const sbA = createSandbox({ title: '本地 A', goal: 'A' })
      const initStore: CogniVeinStoreState = {
        activeSandboxId: sbA.id,
        sandboxes: [sbA],
        updatedAt: 1000
      }
      const bridgeS: BotBridge = {
        list: async () => [{ name: 'neon4', agent: 'antigravity', purpose: 'c', chatsCount: 1 }],
        chats: async () => [],
        send: async () => ({ messageId: 'm1' }),
        listBotItems: async () => [
          {
            number: 77,
            uid: 'U77',
            title: 'Timeless Mission',
            status: 'in_progress',
            owner: { name: 'neon4' }
          }
        ],
        showBotItem: async () => null,
        listLiveWorktrees: async () => []
      }
      const hostS = mockHost({
        capabilities: [
          'storage:own',
          'settings:own',
          'workspace:read',
          'workspace:write',
          'agent:read',
          'notifications:show'
        ],
        storage: { [STORE_KEY]: structuredClone(initStore) as unknown as JsonValue },
        results: {
          'workspace.readContext': {
            workspaceId: 'ws_s',
            displayName: 's',
            branch: 'main',
            terminals: []
          },
          'workspace.list': {
            workspaces: [
              {
                id: 'ws_s',
                name: 's',
                kind: 'worktree',
                branch: 'main',
                path: dir,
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
      const ws = await mountWorker(
        {
          default: (loft) =>
            registerWorker(loft, bridgeS, writeSnapshot, undefined, {
              disableInitialAutoRefresh: true
            })
        },
        { host: hostS, commands, events }
      )
      await ws.request('cognivein.refreshLiveMissions', { force: true })
      const postsAfterWarm = ws.posts.length
      for (let i = 0; i < 10; i += 1) {
        await ws.request('cognivein.refreshLiveMissions', { force: true })
      }
      assert.equal(
        ws.posts.length,
        postsAfterWarm,
        'Timeless unchanged live item MUST emit 0 redundant cognivein.updated posts across 10 polls'
      )

      // Active display is live_item_77 while persisted activeSandboxId is already sbA.id.
      // Selecting sbA.id pins manualSelectionPinned=true -> MUST broadcast cognivein.updated immediately!
      const postsBeforeSelect = ws.posts.length
      await ws.request('cognivein.sandbox.select', { sandboxId: sbA.id })
      assert.equal(
        ws.posts.length,
        postsBeforeSelect + 1,
        'Switching back to already-persisted local A (manualSelectionPinned change) MUST broadcast cognivein.updated'
      )
      await ws.deactivate()
    } finally {
      rmSync(dir, { recursive: true, force: true })
    }
  }
})

test('Round-9 P0: post-show fresh worktree ps prevents stale B->A cross-contamination, show identity conflict disables Tier-0, and unchanged-version cleared fields stay cleared', async () => {
  const sharedTitle = 'Review repository build and release status'
  const bMarkers = ['PROMPT_20', 'ANSWER_20', 'TOOL_20', 'INPUT_20', 'branch-20']
  const aMarkers = ['PROMPT_10', 'ANSWER_10', 'TOOL_10', 'INPUT_10', 'branch-10']
  const countMarkers = (text: string, list: string[]) => list.filter((m) => text.includes(m)).length

  const makeWtB = (): LiveWorktreeInfo => ({
    worktreeId: 'wt-20',
    hostId: 'local',
    bot: 'alpha',
    branch: 'branch-20',
    linkedItems: [],
    agents: [
      {
        agentType: 'codex',
        state: 'working',
        loftSessionId: 'sess-20',
        paneKey: 'pane-20',
        taskTitle: sharedTitle,
        prompt: 'PROMPT_20',
        lastAssistantMessage: 'ANSWER_20',
        toolName: 'TOOL_20',
        toolInput: 'INPUT_20'
      }
    ]
  })
  const makeWtA = (withExactDispatch = false): LiveWorktreeInfo => ({
    worktreeId: 'wt-10',
    hostId: 'local',
    bot: 'alpha',
    branch: 'branch-10',
    linkedItems: [],
    agents: [
      {
        agentType: 'codex',
        state: 'working',
        loftSessionId: 'sess-10',
        paneKey: 'pane-10',
        ...(withExactDispatch ? { dispatchId: 'ctx_10' } : {}),
        taskTitle: sharedTitle,
        prompt: 'PROMPT_10',
        lastAssistantMessage: 'ANSWER_10',
        toolName: 'TOOL_10',
        toolInput: 'INPUT_10'
      }
    ]
  })

  // 1. Exact Sol6.2 P0 sequence across all 4 ps variants (matching A, exact dispatchId A, empty ps, tied 2-candidate ps)
  for (const variant of ['matching-a', 'exact-dispatch-a', 'empty-ps', 'tied-ps'] as const) {
    const wsDir = mkdtempSync(join(tmpdir(), `cognivein-r9-p0-${variant}-`))
    const realDateNow = Date.now
    let fakeNow = 1_776_800_000_000
    Date.now = () => fakeNow
    try {
      let phase: 'warm-b' | 'refresh-a' = 'warm-b'
      let psCalls = 0
      const bridgeP0: BotBridge = {
        list: async () => [
          { name: 'alpha', agent: 'codex', purpose: 'a', chatsCount: 1 },
          { name: 'beta', agent: 'codex', purpose: 'b', chatsCount: 0 }
        ],
        chats: async () => [],
        send: async () => ({ messageId: 'm1' }),
        listBotItemsDetailed: async (botName) => {
          if (botName === 'beta') return { items: [], truncated: false }
          if (phase === 'warm-b') {
            return {
              items: [
                {
                  number: 20,
                  uid: 'uid20',
                  title: 'Task B',
                  status: 'in_progress',
                  version: 1,
                  lastEventId: 'ev-b1',
                  updatedAt: fakeNow,
                  owner: { name: 'alpha' },
                  links: [
                    {
                      kind: 'dispatch',
                      ref: 'ctx_20',
                      state: 'working',
                      agent: 'codex',
                      title: sharedTitle
                    }
                  ]
                }
              ],
              truncated: false
            }
          }
          // Phase 2: B is gone; A appears in list with links: [] (no working dispatch yet!)
          return {
            items: [
              {
                number: 10,
                uid: 'uid10',
                title: 'Task A',
                status: 'in_progress',
                version: 1,
                lastEventId: 'ev-a1',
                updatedAt: fakeNow,
                owner: { name: 'alpha' },
                links: []
              }
            ],
            truncated: false
          }
        },
        showBotItem: async (itemNumber) => {
          if (itemNumber === 20) {
            return {
              number: 20,
              uid: 'uid20',
              title: 'Task B',
              status: 'in_progress',
              version: 1,
              lastEventId: 'ev-b1',
              updatedAt: fakeNow,
              owner: { name: 'alpha' },
              links: [
                {
                  kind: 'dispatch',
                  ref: 'ctx_20',
                  state: 'working',
                  agent: 'codex',
                  title: sharedTitle
                }
              ]
            }
          }
          // show for A discovers new working dispatch ctx_10 with same title!
          return {
            number: 10,
            uid: 'uid10',
            title: 'Task A',
            status: 'in_progress',
            version: 2,
            lastEventId: 'ev-a2',
            updatedAt: fakeNow + 10,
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
        },
        listLiveWorktreesDetailed: async () => {
          psCalls += 1
          if (phase === 'warm-b') {
            return { worktrees: [makeWtB()], truncated: false, partial: false }
          }
          if (variant === 'matching-a') {
            return { worktrees: [makeWtA(false)], truncated: false, partial: false }
          }
          if (variant === 'exact-dispatch-a') {
            return { worktrees: [makeWtA(true)], truncated: false, partial: false }
          }
          if (variant === 'empty-ps') {
            return { worktrees: [], truncated: false, partial: false }
          }
          // tied-ps: two identical-title candidates -> must fail closed (0/5 B, 0/5 A)
          return {
            worktrees: [
              makeWtA(false),
              {
                ...makeWtA(false),
                worktreeId: 'wt-10-dup',
                agents: [
                  {
                    ...makeWtA(false).agents[0],
                    loftSessionId: 'sess-10-dup',
                    paneKey: 'pane-10-dup'
                  }
                ]
              }
            ],
            truncated: false,
            partial: false
          }
        }
      }

      const hostP0 = mockHost({
        capabilities: [
          'storage:own',
          'settings:own',
          'workspace:read',
          'workspace:write',
          'agent:read',
          'notifications:show'
        ],
        results: {
          'workspace.readContext': {
            workspaceId: 'ws_p0',
            displayName: 'p0',
            branch: 'main',
            terminals: []
          },
          'workspace.list': {
            workspaces: [
              {
                id: 'ws_p0',
                name: 'p0',
                kind: 'worktree',
                branch: 'main',
                path: wsDir,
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

      const w = await mountWorker(
        {
          default: (loft) =>
            registerWorker(loft, bridgeP0, writeSnapshot, undefined, {
              disableInitialAutoRefresh: true
            })
        },
        { host: hostP0, commands, events }
      )
      await w.request('cognivein.refreshLiveMissions', { force: true })
      assert.equal(psCalls, 1)

      // Advance 5.1s (> 5s foreground cooldown, < 20s worktree idle TTL) and do normal refresh!
      fakeNow += 5_100
      phase = 'refresh-a'
      const refreshed = await w.request('cognivein.refreshLiveMissions', { force: false })
      assert.equal(
        psCalls,
        2,
        `${variant}: post-show working dispatch MUST trigger fresh worktree ps in same cycle`
      )
      const liveA = refreshed.state.sandboxes.find((s: { id: string }) => s.id === 'live_item_10')
      assert.ok(liveA, `${variant}: live_item_10 must exist`)
      const projJson = JSON.stringify(liveA)
      assert.equal(
        countMarkers(projJson, bMarkers),
        0,
        `${variant}: A projection MUST have 0/5 B markers`
      )
      if (variant === 'matching-a' || variant === 'exact-dispatch-a') {
        assert.equal(
          countMarkers(projJson, aMarkers),
          5,
          `${variant}: A projection MUST have 5/5 A markers`
        )
      } else {
        assert.equal(
          countMarkers(projJson, aMarkers),
          0,
          `${variant}: A projection MUST have 0/5 A markers`
        )
      }
      // Also verify the opened disk mirror file has 0/5 B markers!
      const openRes = await w.request('cognivein.sandbox.openInEditor', { sandboxId: liveA.id })
      assert.equal(openRes.opened, true)
      assert.ok(openRes.filePath)
      const diskText = readFileSync(openRes.filePath!, 'utf8')
      assert.equal(
        countMarkers(diskText, bMarkers),
        0,
        `${variant}: A disk mirror MUST have 0/5 B markers`
      )
      await w.deactivate()
    } finally {
      Date.now = realDateNow
      rmSync(wsDir, { recursive: true, force: true })
    }
  }

  // 2. show returning mismatched UID disables Tier-0 for that item (0/5 markers)
  {
    const bridgeConflict: BotBridge = {
      list: async () => [{ name: 'alpha', agent: 'codex', purpose: 'a', chatsCount: 1 }],
      chats: async () => [],
      send: async () => ({ messageId: 'm1' }),
      listBotItemsDetailed: async () => ({
        items: [
          {
            number: 10,
            uid: 'uid10',
            title: 'Task A',
            status: 'in_progress',
            version: 1,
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
        ],
        truncated: false
      }),
      showBotItem: async () => ({
        number: 10,
        uid: 'uid99_WRONG',
        title: 'Wrong Identity',
        status: 'in_progress',
        owner: { name: 'alpha' }
      }),
      listLiveWorktreesDetailed: async () => ({
        worktrees: [makeWtB()],
        truncated: false,
        partial: false
      })
    }
    const hostC = mockHost({
      capabilities: ['storage:own', 'settings:own', 'workspace:read', 'agent:read'],
      results: { 'statusBar.update': { ok: true } }
    })
    const wc = await mountWorker(
      {
        default: (loft) =>
          registerWorker(loft, bridgeConflict, writeSnapshot, undefined, {
            disableInitialAutoRefresh: true
          })
      },
      { host: hostC, commands, events }
    )
    const stateC = await wc.request('cognivein.refreshLiveMissions', { force: true })
    const item10 = stateC.state.sandboxes.find((s: { id: string }) => s.id === 'live_item_10')
    assert.ok(item10)
    assert.equal(
      countMarkers(JSON.stringify(item10), bMarkers),
      0,
      'show UID mismatch MUST disable Tier-0 for that item (0/5 markers)'
    )
    await wc.deactivate()
  }

  // 3. Unchanged-version R0(question+wait+links) -> R1(explicit null/empty) -> R2(omitted) stays cleared!
  {
    const realDateNow = Date.now
    let fakeNow = 1_776_810_000_000
    Date.now = () => fakeNow
    try {
      let round = 0
      const bridgeClear: BotBridge = {
        list: async () => [{ name: 'alpha', agent: 'codex', purpose: 'a', chatsCount: 1 }],
        chats: async () => [],
        send: async () => ({ messageId: 'm1' }),
        listBotItemsDetailed: async () => {
          if (round === 0) {
            return {
              items: [
                {
                  number: 30,
                  uid: 'uid30',
                  title: 'Clear Persistence',
                  status: 'needs_you',
                  version: 5,
                  lastEventId: 'ev5',
                  updatedAt: 5000,
                  owner: { name: 'alpha' },
                  question: { gist: 'OLD_QUESTION_MARKER' },
                  wait: { text: 'OLD_WAIT_MARKER' },
                  links: [
                    {
                      kind: 'dispatch',
                      ref: 'ctx_30',
                      state: 'working',
                      agent: 'codex',
                      title: sharedTitle
                    }
                  ]
                }
              ],
              truncated: false
            }
          }
          if (round === 1) {
            return {
              items: [
                {
                  number: 30,
                  uid: 'uid30',
                  title: 'Clear Persistence',
                  status: 'in_progress',
                  version: 5,
                  lastEventId: 'ev5',
                  updatedAt: 5000,
                  owner: { name: 'alpha' },
                  hasQuestion: true,
                  question: undefined,
                  hasWait: true,
                  wait: undefined,
                  links: []
                }
              ],
              truncated: false
            }
          }
          // Round 2: same version markers, omits question/wait/links!
          return {
            items: [
              {
                number: 30,
                uid: 'uid30',
                title: 'Clear Persistence',
                status: 'in_progress',
                version: 5,
                lastEventId: 'ev5',
                updatedAt: 5000,
                owner: { name: 'alpha' }
              }
            ],
            truncated: false
          }
        },
        showBotItem: async () => ({
          number: 30,
          uid: 'uid30',
          title: 'Clear Persistence',
          status: 'needs_you',
          version: 5,
          lastEventId: 'ev5',
          updatedAt: 5000,
          owner: { name: 'alpha' },
          question: { gist: 'OLD_QUESTION_MARKER' },
          wait: { text: 'OLD_WAIT_MARKER' },
          links: [
            {
              kind: 'dispatch',
              ref: 'ctx_30',
              state: 'working',
              agent: 'codex',
              title: sharedTitle
            }
          ]
        }),
        listLiveWorktreesDetailed: async () => ({
          worktrees: [makeWtB()],
          truncated: false,
          partial: false
        })
      }
      const hostCl = mockHost({
        capabilities: ['storage:own', 'settings:own', 'workspace:read', 'agent:read'],
        results: { 'statusBar.update': { ok: true } }
      })
      const wcl = await mountWorker(
        {
          default: (loft) =>
            registerWorker(loft, bridgeClear, writeSnapshot, undefined, {
              disableInitialAutoRefresh: true
            })
        },
        { host: hostCl, commands, events }
      )
      await wcl.request('cognivein.refreshLiveMissions', { force: true })
      round = 1
      fakeNow += 6_000
      const r1 = await wcl.request('cognivein.refreshLiveMissions', { force: false })
      const sb1 = JSON.stringify(
        r1.state.sandboxes.find((s: { id: string }) => s.id === 'live_item_30')
      )
      assert.equal(sb1.includes('OLD_QUESTION_MARKER'), false)
      assert.equal(sb1.includes('OLD_WAIT_MARKER'), false)
      assert.equal(countMarkers(sb1, bMarkers), 0)

      round = 2
      fakeNow += 6_000
      const r2 = await wcl.request('cognivein.refreshLiveMissions', { force: false })
      const sb2 = JSON.stringify(
        r2.state.sandboxes.find((s: { id: string }) => s.id === 'live_item_30')
      )
      assert.equal(
        sb2.includes('OLD_QUESTION_MARKER'),
        false,
        'R2 omitted fields MUST NOT resurrect cleared question'
      )
      assert.equal(
        sb2.includes('OLD_WAIT_MARKER'),
        false,
        'R2 omitted fields MUST NOT resurrect cleared wait'
      )
      assert.equal(
        countMarkers(sb2, bMarkers),
        0,
        'R2 omitted fields MUST NOT resurrect cleared dispatch links or markers'
      )
      await wcl.deactivate()
    } finally {
      Date.now = realDateNow
    }
  }
})

test('Round-9 P1+P2: linked worktree final candidate tracked/ignored check, raw-Buffer info/exclude preservation, and full legacy U1 scan (-alt, -<8hex>, cold-start sidebar promote)', async () => {
  const initRepo = (prefix: string) => {
    const dir = mkdtempSync(join(tmpdir(), prefix))
    execFileSync('git', ['init'], { cwd: dir, stdio: 'pipe' })
    execFileSync('git', ['config', 'user.email', 'r9@example.com'], { cwd: dir, stdio: 'pipe' })
    execFileSync('git', ['config', 'user.name', 'R9'], { cwd: dir, stdio: 'pipe' })
    writeFileSync(join(dir, 'README.md'), 'init\n')
    execFileSync('git', ['add', '.'], { cwd: dir, stdio: 'pipe' })
    execFileSync('git', ['commit', '-m', 'init'], { cwd: dir, stdio: 'pipe' })
    return dir
  }

  const mountInWs = async (wsPath: string, getItem: () => LiveBotItem) => {
    const bridgeW: BotBridge = {
      list: async () => [{ name: 'neon4', agent: 'antigravity', purpose: 'c', chatsCount: 1 }],
      chats: async () => [],
      send: async () => ({ messageId: 'm1' }),
      listBotItems: async () => [getItem()],
      showBotItem: async () => null,
      listLiveWorktrees: async () => []
    }
    const hostW = mockHost({
      capabilities: [
        'storage:own',
        'settings:own',
        'workspace:read',
        'workspace:write',
        'agent:read',
        'notifications:show'
      ],
      results: {
        'workspace.readContext': {
          workspaceId: 'ws_r9',
          displayName: 'r9',
          branch: 'main',
          terminals: []
        },
        'workspace.list': {
          workspaces: [
            {
              id: 'ws_r9',
              name: 'r9',
              kind: 'worktree',
              branch: 'main',
              path: wsPath,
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
    return mountWorker(
      {
        default: (loft) =>
          registerWorker(loft, bridgeW, writeSnapshot, undefined, {
            disableInitialAutoRefresh: true
          })
      },
      { host: hostW, commands, events }
    )
  }

  const r9ExtDirsToClean = new Set<string>()
  const trackR9ExternalMirror = (filePath?: string) => {
    if (!filePath) return
    const extBase = resolve(join(tmpdir(), 'agent-loft-cognivein-live'))
    const parentDir = resolve(dirname(filePath))
    if (parentDir.startsWith(`${extBase}/`) || parentDir.startsWith(`${extBase}\\`)) {
      r9ExtDirsToClean.add(parentDir)
    }
  }
  const cleanR9ExternalMirrors = () => {
    for (const extDir of r9ExtDirsToClean) {
      rmSync(extDir, { recursive: true, force: true })
    }
    r9ExtDirsToClean.clear()
    try {
      rmdirSync(join(tmpdir(), 'agent-loft-cognivein-live'))
    } catch {
      // Ignore if non-empty or already removed
    }
  }

  // 1. Linked worktree: .gitignore ignores ONLY primary file + primary occupied by manual file -> NEVER creates untracked fallback or modifies tracked fallback!
  const mainRepo = initRepo('cognivein-r9-wt-main-')
  const wtParent = mkdtempSync(join(tmpdir(), 'cognivein-r9-wt-linked-'))
  const linkedWt = join(wtParent, 'wt')
  try {
    writeFileSync(
      join(mainRepo, '.gitignore'),
      '.cognivein-live/cognivein-live_item_77.cognivein.json\n'
    )
    execFileSync('git', ['add', '.gitignore'], { cwd: mainRepo, stdio: 'pipe' })
    execFileSync('git', ['commit', '-m', 'ignore primary only'], { cwd: mainRepo, stdio: 'pipe' })
    execFileSync('git', ['worktree', 'add', '-b', 'wt-primary-only', linkedWt], {
      cwd: mainRepo,
      stdio: 'pipe'
    })

    // Occupy primary with a valid manual document
    mkdirSync(join(linkedWt, '.cognivein-live'), { recursive: true })
    const manualSb = createSandbox({ title: 'Manual 77', goal: 'Do not overwrite' })
    const primaryManualPath = join(
      linkedWt,
      '.cognivein-live',
      'cognivein-live_item_77.cognivein.json'
    )
    const primaryBytes = JSON.stringify({ ...manualSb, id: 'live_item_77' }, null, 2) + '\n'
    writeFileSync(primaryManualPath, primaryBytes)

    let currentTitle = 'Mission 77 v1'
    const w1 = await mountInWs(linkedWt, () => ({
      number: 77,
      uid: 'U1',
      title: currentTitle,
      status: 'in_progress',
      owner: { name: 'neon4' }
    }))
    await w1.request('cognivein.refreshLiveMissions', { force: true })
    const open1 = await w1.request('cognivein.sandbox.openInEditor', { sandboxId: 'live_item_77' })
    trackR9ExternalMirror(open1.filePath)
    assert.equal(
      open1.opened,
      false,
      'Must fall back to safe external dir when fallback candidates are not ignored'
    )
    assert.equal(readFileSync(primaryManualPath, 'utf8'), primaryBytes)
    const status1 = execFileSync('git', ['status', '--porcelain=v1', '--untracked-files=all'], {
      cwd: linkedWt,
      encoding: 'utf8'
    })
    assert.equal(status1, '', 'git status MUST stay completely clean (no ?? fallback created)')

    // Now commit a matching fallback mirror file (-mirror-77) and reopen with updated title -> MUST NOT modify committed file!
    const trackedFallbackPath = join(
      linkedWt,
      '.cognivein-live',
      'cognivein-live-mirror-77.cognivein.json'
    )
    const trackedMirrorContent = readFileSync(open1.filePath!, 'utf8')
    writeFileSync(trackedFallbackPath, trackedMirrorContent)
    execFileSync('git', ['add', trackedFallbackPath], { cwd: linkedWt, stdio: 'pipe' })
    execFileSync('git', ['commit', '-m', 'commit fallback mirror'], {
      cwd: linkedWt,
      stdio: 'pipe'
    })
    currentTitle = 'Mission 77 v2 UPDATED'
    await w1.request('cognivein.refreshLiveMissions', { force: true })
    const open2 = await w1.request('cognivein.sandbox.openInEditor', { sandboxId: 'live_item_77' })
    trackR9ExternalMirror(open2.filePath)
    assert.equal(open2.opened, false, 'Must NOT overwrite committed fallback mirror')
    assert.equal(
      readFileSync(trackedFallbackPath, 'utf8'),
      trackedMirrorContent,
      'Committed fallback mirror bytes MUST remain 100% unchanged'
    )
    const status2 = execFileSync('git', ['status', '--porcelain=v1', '--untracked-files=all'], {
      cwd: linkedWt,
      encoding: 'utf8'
    })
    assert.equal(status2, '', 'git status MUST stay completely clean (no M tracked mirror)')
    await w1.deactivate()
  } finally {
    cleanR9ExternalMirrors()
    rmSync(wtParent, { recursive: true, force: true })
    rmSync(mainRepo, { recursive: true, force: true })
  }

  // 2. Non-UTF-8 info/exclude exact raw bytes preserved on !*/ allowlist rollback
  const rawRepo = initRepo('cognivein-r9-raw-excl-main-')
  const rawWtParent = mkdtempSync(join(tmpdir(), 'cognivein-r9-raw-excl-wt-'))
  const rawWt = join(rawWtParent, 'wt')
  try {
    writeFileSync(join(rawRepo, '.gitignore'), '!*/\n')
    execFileSync('git', ['add', '.gitignore'], { cwd: rawRepo, stdio: 'pipe' })
    execFileSync('git', ['commit', '-m', 'allowlist'], { cwd: rawRepo, stdio: 'pipe' })
    execFileSync('git', ['worktree', 'add', '-b', 'wt-raw-excl', rawWt], {
      cwd: rawRepo,
      stdio: 'pipe'
    })
    const excludeFile = join(rawRepo, '.git', 'info', 'exclude')
    mkdirSync(dirname(excludeFile), { recursive: true })
    const latin1Bytes = new Uint8Array([
      0x23, 0x20, 0x67, 0x0a, 0x63, 0x61, 0x66, 0xe9, 0x2e, 0x74, 0x78, 0x74
    ])
    writeFileSync(excludeFile, latin1Bytes)

    const wRaw = await mountInWs(rawWt, () => ({
      number: 77,
      uid: 'U1',
      title: 'Raw Exclude Test',
      status: 'in_progress',
      owner: { name: 'neon4' }
    }))
    await wRaw.request('cognivein.refreshLiveMissions', { force: true })
    const openRaw = await wRaw.request('cognivein.sandbox.openInEditor', {
      sandboxId: 'live_item_77'
    })
    trackR9ExternalMirror(openRaw.filePath)
    assert.equal(openRaw.opened, false)
    const afterBytes = new Uint8Array(readFileSync(excludeFile))
    assert.deepEqual(
      Array.from(afterBytes),
      Array.from(latin1Bytes),
      'Non-UTF-8 info/exclude bytes (0xe9) MUST be 100% preserved after allowlist rollback'
    )
    await wRaw.deactivate()
  } finally {
    cleanR9ExternalMirrors()
    rmSync(rawWtParent, { recursive: true, force: true })
    rmSync(rawRepo, { recursive: true, force: true })
  }

  // 3. Legacy root -alt and -<8hex> U1 files protect BOTH editor open AND cold-start sidebar promote against U2 swap!
  for (const legacyName of [
    'cognivein-live-mirror-77-alt.cognivein.json',
    'cognivein-live-mirror-77-316ca0ef.cognivein.json'
  ]) {
    const legRepo = initRepo('cognivein-r9-legacy-u1-')
    try {
      const legacyU1 = createSandbox({ title: '#77 · Legacy U1', goal: 'U1' })
      const legacyDoc = {
        ...legacyU1,
        id: 'live_item_77',
        liveMission: {
          readonly: true,
          itemNumber: 77,
          itemUid: 'U1',
          ownerBot: 'neon4',
          itemStatus: 'in_progress',
          activeWorkersCount: 0,
          totalWorkersCount: 0,
          syncedAt: 1000,
          source: 'agent-loft-live'
        }
      }
      writeFileSync(join(legRepo, legacyName), JSON.stringify(legacyDoc, null, 2) + '\n')

      // (a) Cold-start sidebar promote BEFORE openCanvas is ever called -> U2 swap MUST be rejected!
      let itemState: LiveBotItem = {
        number: 77,
        uid: 'U2',
        title: 'Swapped U2',
        status: 'in_progress',
        owner: { name: 'neon4' }
      }
      const wCold = await mountInWs(legRepo, () => itemState)
      await wCold.request('cognivein.refreshLiveMissions', { force: true })
      await assert.rejects(
        () => wCold.request('cognivein.promoteLiveMission', { sandboxId: 'live_item_77' }),
        (err: unknown) => (err as { code?: string })?.code === 'ITEM_UID_MISMATCH'
      )

      // (b) UID-less refresh + openInEditor MUST stamp unverifiedExpectedUid: 'U1' on new mirror!
      itemState = {
        number: 77,
        title: 'Missing UID',
        status: 'in_progress',
        owner: { name: 'neon4' }
      }
      await wCold.request('cognivein.refreshLiveMissions', { force: true })
      const openLeg = await wCold.request('cognivein.sandbox.openInEditor', {
        sandboxId: 'live_item_77'
      })
      assert.equal(openLeg.opened, true)
      const parsedNew = JSON.parse(readFileSync(openLeg.filePath!, 'utf8'))
      assert.equal(
        parsedNew.liveMission?.unverifiedExpectedUid,
        'U1',
        `${legacyName}: opened mirror MUST inherit unverifiedExpectedUid='U1'`
      )
      await wCold.deactivate()
    } finally {
      rmSync(legRepo, { recursive: true, force: true })
    }
  }
})

test('Round-9 P1 Worker: racily-clean same-second edit triggers audit brief conflict and chmod 000 index fails closed', async () => {
  const repo = mkdtempSync(join(tmpdir(), 'cognivein-r9-worker-racy-'))
  try {
    execFileSync('git', ['init'], { cwd: repo, stdio: 'pipe' })
    execFileSync('git', ['config', 'user.email', 'r9@example.com'], { cwd: repo, stdio: 'pipe' })
    execFileSync('git', ['config', 'user.name', 'R9'], { cwd: repo, stdio: 'pipe' })
    const rem = Date.now() % 1000
    if (rem > 250) await new Promise((r) => setTimeout(r, 1020 - rem))
    writeFileSync(join(repo, 'anchor.md'), 'fixed\n')
    writeFileSync(join(repo, 'story.md'), 'line1\n')
    execFileSync('git', ['add', '.'], { cwd: repo, stdio: 'pipe' })
    execFileSync('git', ['commit', '-m', 'init'], { cwd: repo, stdio: 'pipe' })

    const { worker: w } = await fixture()
    const created = await w.request('cognivein.sandbox.create', {
      title: 'Racy Audit Check',
      goal: 'Detect same-second edits'
    })
    const sbId = created.sandbox.id
    const forked = await w.request('cognivein.branch.fork', {
      sandboxId: sbId,
      parentMainNodeId: created.sandbox.mainNodes[0].id,
      title: 'Racy Branch',
      question: 'Check drift',
      assigneeBot: 'Sol6.2'
    })
    const brId = forked.branch.id

    // Gate passes cleanly while working tree matches commit
    const gateRes = await w.request('cognivein.branch.runGate', {
      sandboxId: sbId,
      branchId: brId,
      targetPath: repo
    })
    assert.equal(gateRes.report.status, 'pass')

    // Overwrite story.md with SAME byte length in the SAME second as commit, then wait for next second
    writeFileSync(join(repo, 'story.md'), 'line2\n')
    await new Promise((r) => setTimeout(r, 1150))

    // generateAuditBrief MUST detect the racily-clean drift and reject with conflict!
    await assert.rejects(
      () => w.request('cognivein.branch.generateAuditBrief', { sandboxId: sbId, branchId: brId }),
      (err: unknown) => (err as { code?: string })?.code === 'conflict'
    )

    // Unreadable index (chmod 000) -> branch.runGate MUST return blocked AND generateAuditBrief MUST reject with conflict!
    const idxPath = join(repo, '.git', 'index')
    chmodSync(idxPath, 0o000)
    try {
      const blockedGate = await w.request('cognivein.branch.runGate', {
        sandboxId: sbId,
        branchId: brId,
        targetPath: repo
      })
      assert.equal(blockedGate.report.status, 'blocked')
      await assert.rejects(
        () => w.request('cognivein.branch.generateAuditBrief', { sandboxId: sbId, branchId: brId }),
        (err: unknown) => (err as { code?: string })?.code === 'conflict'
      )
    } finally {
      chmodSync(idxPath, 0o644)
    }
    await w.deactivate()
  } finally {
    rmSync(repo, { recursive: true, force: true })
  }
})

test('Round-10 P0: post-show worktree ps re-fetch prevents pre-handoff B->A cross-contamination in BOTH normal and forced refresh', async () => {
  const sharedTitle = 'Review repository build and release status'
  const bMarkers = ['PROMPT_20', 'ANSWER_20', 'TOOL_20', 'INPUT_20', 'branch-20']
  const aMarkers = ['PROMPT_10', 'ANSWER_10', 'TOOL_10', 'INPUT_10', 'branch-10']
  const countMarkers = (text: string, markers: string[]) =>
    markers.filter((m) => text.includes(m)).length

  for (const mode of ['normal', 'forced', 'post_show_ps_fail'] as const) {
    const ws = mkdtempSync(join(tmpdir(), `cognivein-r10-handoff-${mode}-`))
    try {
      let handoffDone = false
      let psCalls = 0
      let phase: 'warmup' | 'handoff' = 'warmup'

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
      const wtA: LiveWorktreeInfo = {
        worktreeId: 'wt-a',
        hostId: 'local',
        bot: 'alpha',
        branch: 'branch-10',
        linkedItems: [],
        agents: [
          {
            agentType: 'codex',
            state: 'working',
            dispatchId: 'ctx_10',
            loftSessionId: 'sess-a',
            paneKey: 'pane-a',
            taskTitle: sharedTitle,
            prompt: 'PROMPT_10',
            lastAssistantMessage: 'ANSWER_10',
            toolName: 'TOOL_10',
            toolInput: 'INPUT_10'
          }
        ]
      }

      const bridgeH: BotBridge = {
        list: async () => [
          { name: 'alpha', agent: 'antigravity', purpose: 'a', chatsCount: 1 },
          { name: 'beta', agent: 'antigravity', purpose: 'b', chatsCount: 0 }
        ],
        chats: async () => [],
        send: async () => ({ messageId: 'm1' }),
        listBotItems: async (botName) => {
          if (botName !== 'alpha') return []
          if (phase === 'warmup') {
            return [
              {
                number: 20,
                uid: 'uid20',
                title: 'Task B',
                status: 'in_progress',
                owner: { name: 'alpha' },
                version: 1,
                updatedAt: 1000,
                links: [
                  {
                    kind: 'dispatch',
                    ref: 'ctx_20',
                    state: 'working',
                    agent: 'codex',
                    title: sharedTitle
                  }
                ]
              }
            ]
          }
          // Handoff round list: A has empty links, B still has ctx_20 working -> parallel ps runs!
          return [
            {
              number: 10,
              uid: 'uid10',
              title: 'Task A',
              status: 'in_progress',
              owner: { name: 'alpha' },
              version: 1,
              updatedAt: 2000,
              links: []
            },
            {
              number: 20,
              uid: 'uid20',
              title: 'Task B',
              status: 'in_progress',
              owner: { name: 'alpha' },
              version: 3,
              updatedAt: 2100,
              links: [
                {
                  kind: 'dispatch',
                  ref: 'ctx_20',
                  state: 'working',
                  agent: 'codex',
                  title: sharedTitle
                }
              ]
            }
          ]
        },
        showBotItem: async (num) => {
          if (phase === 'warmup') {
            return {
              number: 20,
              uid: 'uid20',
              title: 'Task B',
              status: 'in_progress',
              owner: { name: 'alpha' },
              version: 1,
              updatedAt: 1000,
              links: [
                {
                  kind: 'dispatch',
                  ref: 'ctx_20',
                  state: 'working',
                  agent: 'codex',
                  title: sharedTitle
                }
              ]
            }
          }
          // Delay show until after parallel ps returned pre-handoff B and handoff completed!
          await new Promise((r) => setTimeout(r, 40))
          handoffDone = true
          if (num === 20) {
            return {
              number: 20,
              uid: 'uid20',
              title: 'Task B',
              status: 'done',
              owner: { name: 'alpha' },
              version: 4,
              updatedAt: 2200,
              links: []
            }
          }
          return {
            number: 10,
            uid: 'uid10',
            title: 'Task A',
            status: 'in_progress',
            owner: { name: 'alpha' },
            version: 2,
            updatedAt: 2200,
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
        },
        listLiveWorktreesDetailed: async () => {
          psCalls += 1
          if (phase === 'warmup') {
            return { worktrees: [wtB], truncated: false, partial: false }
          }
          if (!handoffDone) {
            // Early parallel ps sampled BEFORE B->A handoff!
            return { worktrees: [wtB], truncated: false, partial: false }
          }
          if (mode === 'post_show_ps_fail') {
            throw new Error('post-show ps transient failure')
          }
          return { worktrees: [wtA], truncated: false, partial: false }
        }
      }

      const hostH = mockHost({
        capabilities: [
          'storage:own',
          'settings:own',
          'workspace:read',
          'workspace:write',
          'agent:read',
          'notifications:show'
        ],
        results: {
          'workspace.readContext': {
            workspaceId: 'ws_h',
            displayName: 'handoff',
            branch: 'main',
            terminals: []
          },
          'workspace.list': {
            workspaces: [
              {
                id: 'ws_h',
                name: 'handoff',
                kind: 'folder',
                path: ws,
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

      const w = await mountWorker(
        {
          default: (loft) =>
            registerWorker(loft, bridgeH, writeSnapshot, undefined, {
              disableInitialAutoRefresh: true,
              cooldownMs: 0
            })
        },
        { host: hostH, commands, events }
      )

      // Warmup: B has 5/5 markers
      await w.request('cognivein.refreshLiveMissions', { force: true })
      const openB = await w.request('cognivein.sandbox.openInEditor', {
        sandboxId: 'live_item_20'
      })
      assert.equal(countMarkers(readFileSync(openB.filePath!, 'utf8'), bMarkers), 5)

      // Handoff round: parallel ps returns B before show finishes; show discovers new ctx_10 on A
      const psBefore = psCalls
      phase = 'handoff'
      await w.request('cognivein.refreshLiveMissions', { force: mode === 'forced' })
      assert.equal(
        psCalls,
        psBefore + 2,
        `${mode}: Worker MUST issue post-show ps re-fetch when show discovers new working dispatch`
      )

      const openA = await w.request('cognivein.sandbox.openInEditor', {
        sandboxId: 'live_item_10'
      })
      const mirrorAText = readFileSync(openA.filePath!, 'utf8')
      assert.equal(
        countMarkers(mirrorAText, bMarkers),
        0,
        `${mode}: Task A mirror MUST have 0/5 B markers`
      )
      if (mode === 'post_show_ps_fail') {
        assert.equal(
          countMarkers(mirrorAText, aMarkers),
          0,
          'post_show_ps_fail: must disable Tier-0 and never fall back to pre-handoff B snapshot'
        )
      } else {
        assert.equal(
          countMarkers(mirrorAText, aMarkers),
          5,
          `${mode}: Task A mirror MUST have 5/5 A markers from post-show ps`
        )
      }
      await w.deactivate()
    } finally {
      rmSync(ws, { recursive: true, force: true })
    }
  }
})

test('Round-10 P1: pre-budget clear-reconciliation prevents stale show cache resurrection for items #8/#9 and failed forced-show', async () => {
  let round: 'r0' | 'r1_budget' | 'r2_omitted' | 'r3_forced_fail' | 'r4_omitted' = 'r0'
  const makeBase89 = (
    num: 8 | 9,
    opts: { includeDetails?: boolean; explicitClears?: boolean; omitFields?: boolean }
  ): LiveBotItem => {
    const base: LiveBotItem = {
      number: num,
      uid: `uid_${num}`,
      title: `Mission ${num}`,
      status: opts.includeDetails ? (num === 8 ? 'needs_you' : 'waiting') : 'in_progress',
      owner: { name: 'alpha' },
      version: 1,
      lastEventId: `ev_${num}_1`,
      updatedAt: 1000 + num
    }
    if (opts.includeDetails) {
      base.links = [
        {
          kind: 'dispatch',
          ref: `ctx_${num}`,
          state: 'working',
          agent: 'codex',
          title: `Worker ${num}`
        }
      ]
      if (num === 8) base.question = { gist: 'OLD_QUESTION_8' }
      else base.wait = { text: 'OLD_WAIT_9' }
    } else if (opts.explicitClears) {
      base.links = []
      base.question = undefined
      base.hasQuestion = true
      base.wait = undefined
      base.hasWait = true
    }
    return base
  }

  const bridgeC: BotBridge = {
    list: async () => [
      { name: 'alpha', agent: 'antigravity', purpose: 'a', chatsCount: 1 },
      { name: 'beta', agent: 'antigravity', purpose: 'b', chatsCount: 1 }
    ],
    chats: async () => [],
    send: async () => ({ messageId: 'm1' }),
    listBotItems: async (botName) => {
      if (botName === 'beta') {
        if (round === 'r1_budget') {
          // 8 newer items occupy the entire top-8 show budget so #8 & #9 are outside the budget!
          return Array.from({ length: 8 }, (_, idx) => ({
            number: 100 + idx,
            uid: `uid_new_${idx}`,
            title: `Newer ${idx}`,
            status: 'in_progress',
            owner: { name: 'beta' },
            version: 1,
            updatedAt: 5000 + idx,
            links: []
          }))
        }
        return []
      }
      if (round === 'r0') {
        return [makeBase89(8, { includeDetails: true }), makeBase89(9, { includeDetails: true })]
      }
      if (round === 'r1_budget' || round === 'r3_forced_fail') {
        return [makeBase89(8, { explicitClears: true }), makeBase89(9, { explicitClears: true })]
      }
      // r2_omitted / r4_omitted: unchanged version/lastEventId/updatedAt, omitting links/question/wait
      return [makeBase89(8, { omitFields: true }), makeBase89(9, { omitFields: true })]
    },
    showBotItem: async (num) => {
      if (round === 'r3_forced_fail') {
        throw new Error('simulated show failure during forced refresh')
      }
      if (num === 8 || num === 9) {
        return makeBase89(num, { includeDetails: true })
      }
      return {
        number: num,
        uid: `uid_new_${num - 100}`,
        title: `Newer ${num - 100}`,
        status: 'in_progress',
        owner: { name: 'beta' },
        version: 1,
        updatedAt: 5000 + (num - 100),
        links: []
      }
    },
    listLiveWorktreesDetailed: async () => ({ worktrees: [], truncated: false, partial: false })
  }

  const w = await mountWorker(
    {
      default: (loft) =>
        registerWorker(loft, bridgeC, writeSnapshot, undefined, {
          disableInitialAutoRefresh: true,
          cooldownMs: 0,
          maxDetailItems: 8
        })
    },
    { host: mockHost(), commands, events }
  )

  // R0: warm show cache with old question/wait/dispatch on #8 and #9
  round = 'r0'
  await w.request('cognivein.refreshLiveMissions', { force: true })
  const st0 = await w.request('cognivein.state.get', {})
  const sb8_0 = st0.state.sandboxes.find((s) => s.liveMission?.itemNumber === 8)!
  const sb9_0 = st0.state.sandboxes.find((s) => s.liveMission?.itemNumber === 9)!
  assert.ok(sb8_0.branches.some((b) => b.id.includes('ctx_8')))
  assert.equal(sb8_0.liveMission?.questionGist, 'OLD_QUESTION_8')
  assert.ok(sb9_0.branches.some((b) => b.id.includes('ctx_9')))
  assert.equal(sb9_0.liveMission?.waitText, 'OLD_WAIT_9')

  // R1: #8 & #9 explicitly cleared in list while 8 newer items take the entire show budget
  round = 'r1_budget'
  await w.request('cognivein.refreshLiveMissions', { force: false })

  // R2: 8 newer items removed; #8 & #9 return inside budget with omitted fields -> BOTH stay cleared!
  round = 'r2_omitted'
  await w.request('cognivein.refreshLiveMissions', { force: false })
  const st2 = await w.request('cognivein.state.get', {})
  const sb8_2 = st2.state.sandboxes.find((s) => s.liveMission?.itemNumber === 8)!
  const sb9_2 = st2.state.sandboxes.find((s) => s.liveMission?.itemNumber === 9)!
  assert.equal(
    sb8_2.branches.filter((b) => b.id.includes('_d_')).length,
    0,
    '#8 cleared dispatch MUST NOT resurrect after budget eviction'
  )
  assert.equal(JSON.stringify(sb8_2).includes('OLD_QUESTION_8'), false)
  assert.equal(sb8_2.liveMission?.questionGist, undefined, '#8 cleared question MUST NOT resurrect')
  assert.equal(
    sb9_2.branches.filter((b) => b.id.includes('_d_')).length,
    0,
    '#9 cleared dispatch MUST NOT resurrect after budget eviction'
  )
  assert.equal(JSON.stringify(sb9_2).includes('OLD_WAIT_9'), false)
  assert.equal(sb9_2.liveMission?.waitText, undefined, '#9 cleared wait MUST NOT resurrect')

  // Re-warm R0, then R3 forced refresh where list clears fields AND show fails -> R4 omitted stays cleared!
  round = 'r0'
  await w.request('cognivein.refreshLiveMissions', { force: true })
  round = 'r3_forced_fail'
  await w.request('cognivein.refreshLiveMissions', { force: true })
  round = 'r4_omitted'
  await w.request('cognivein.refreshLiveMissions', { force: false })
  const st4 = await w.request('cognivein.state.get', {})
  const sb8_4 = st4.state.sandboxes.find((s) => s.liveMission?.itemNumber === 8)!
  const sb9_4 = st4.state.sandboxes.find((s) => s.liveMission?.itemNumber === 9)!
  assert.equal(
    sb8_4.branches.filter((b) => b.id.includes('_d_')).length,
    0,
    '#8 cleared dispatch MUST NOT resurrect after failed forced show'
  )
  assert.equal(JSON.stringify(sb8_4).includes('OLD_QUESTION_8'), false)
  assert.equal(sb8_4.liveMission?.questionGist, undefined)
  assert.equal(
    sb9_4.branches.filter((b) => b.id.includes('_d_')).length,
    0,
    '#9 cleared dispatch MUST NOT resurrect after failed forced show'
  )
  assert.equal(JSON.stringify(sb9_4).includes('OLD_WAIT_9'), false)
  assert.equal(sb9_4.liveMission?.waitText, undefined)

  await w.deactivate()
})

test('Round-10 P1 Worker: branch.runGate & branch.generateAuditBrief preserve sharedindex.* mtimeNs on alternate-dir GIT_INDEX_FILE and chmod 0311 .git', async () => {
  const fixedTimeSec = 1_000_000_000
  const procEnv = (
    globalThis as unknown as { process: { env: Record<string, string | undefined> } }
  ).process.env
  const prevGitIndexFile = procEnv.GIT_INDEX_FILE

  // (a) Alternate-dir GIT_INDEX_FILE split-index
  const altRepo = mkdtempSync(join(tmpdir(), 'cognivein-r10-w-alt-'))
  const otherIdxDir = mkdtempSync(join(tmpdir(), 'cognivein-r10-w-altidx-'))
  try {
    execFileSync('git', ['init', '-b', 'main'], { cwd: altRepo, stdio: 'pipe' })
    execFileSync('git', ['config', 'user.email', 'r10@example.com'], {
      cwd: altRepo,
      stdio: 'pipe'
    })
    execFileSync('git', ['config', 'user.name', 'R10'], { cwd: altRepo, stdio: 'pipe' })
    writeFileSync(join(altRepo, 'anchor.md'), 'fixed\n')
    writeFileSync(join(altRepo, 'story.md'), 'line1\n')
    execFileSync('git', ['add', '-A'], { cwd: altRepo, stdio: 'pipe' })
    execFileSync('git', ['commit', '-m', 'init'], { cwd: altRepo, stdio: 'pipe' })
    execFileSync('git', ['config', 'core.splitIndex', 'true'], { cwd: altRepo, stdio: 'pipe' })

    const altIndexPath = join(otherIdxDir, 'index')
    const altEnv = { ...procEnv, GIT_INDEX_FILE: altIndexPath }
    execFileSync('git', ['read-tree', 'HEAD'], { cwd: altRepo, env: altEnv, stdio: 'pipe' })
    execFileSync('git', ['update-index', '--split-index'], {
      cwd: altRepo,
      env: altEnv,
      stdio: 'pipe'
    })
    writeFileSync(join(altRepo, 'story.md'), 'line2\n')

    const gitDir = join(altRepo, '.git')
    const sharedFiles = (readdirSync(gitDir) as string[]).filter((f) =>
      f.startsWith('sharedindex.')
    )
    assert.ok(sharedFiles.length >= 1)
    for (const f of sharedFiles) utimesSync(join(gitDir, f), fixedTimeSec, fixedTimeSec)
    const beforeStats = sharedFiles.map((f) => ({
      name: f,
      st: statSync(join(gitDir, f), { bigint: true }),
      bytes: readFileSync(join(gitDir, f), 'base64')
    }))

    procEnv.GIT_INDEX_FILE = altIndexPath
    try {
      const { worker: w } = await fixture()
      const created = await w.request('cognivein.sandbox.create', {
        title: 'Alt Split Gate',
        goal: 'Keep sharedindex untouched'
      })
      const forked = await w.request('cognivein.branch.fork', {
        sandboxId: created.sandbox.id,
        parentMainNodeId: created.sandbox.mainNodes[0].id,
        title: 'Split Branch',
        question: 'Verify gate + brief',
        assigneeBot: 'Sol6.2'
      })
      const gateRes = await w.request('cognivein.branch.runGate', {
        sandboxId: created.sandbox.id,
        branchId: forked.branch.id,
        targetPath: altRepo
      })
      assert.equal(gateRes.report.status, 'pass')
      const briefRes = await w.request('cognivein.branch.generateAuditBrief', {
        sandboxId: created.sandbox.id,
        branchId: forked.branch.id
      })
      assert.ok(briefRes.auditBrief.briefMarkdown.includes('story.md'))
      await w.deactivate()
    } finally {
      if (prevGitIndexFile === undefined) delete procEnv.GIT_INDEX_FILE
      else procEnv.GIT_INDEX_FILE = prevGitIndexFile
    }

    for (const entry of beforeStats) {
      const afterSt = statSync(join(gitDir, entry.name), { bigint: true })
      assert.equal(
        afterSt.mtimeNs,
        1_000_000_000_000_000_000n,
        `Worker alt-dir ${entry.name} mtimeNs unchanged`
      )
      assert.equal(afterSt.ino, entry.st.ino)
      assert.equal(readFileSync(join(gitDir, entry.name), 'base64'), entry.bytes)
    }
  } finally {
    rmSync(otherIdxDir, { recursive: true, force: true })
    rmSync(altRepo, { recursive: true, force: true })
  }

  // (b) chmod 0311 unlistable .git split-index repo via Worker RPC
  const unlistRepo = mkdtempSync(join(tmpdir(), 'cognivein-r10-w-0311-'))
  const unlistGitDir = join(unlistRepo, '.git')
  try {
    execFileSync('git', ['init', '-b', 'main'], { cwd: unlistRepo, stdio: 'pipe' })
    execFileSync('git', ['config', 'user.email', 'r10@example.com'], {
      cwd: unlistRepo,
      stdio: 'pipe'
    })
    execFileSync('git', ['config', 'user.name', 'R10'], { cwd: unlistRepo, stdio: 'pipe' })
    writeFileSync(join(unlistRepo, 'anchor.md'), 'fixed\n')
    writeFileSync(join(unlistRepo, 'story.md'), 'line1\n')
    execFileSync('git', ['add', '-A'], { cwd: unlistRepo, stdio: 'pipe' })
    execFileSync('git', ['commit', '-m', 'init'], { cwd: unlistRepo, stdio: 'pipe' })
    execFileSync('git', ['config', 'core.splitIndex', 'true'], { cwd: unlistRepo, stdio: 'pipe' })
    execFileSync('git', ['update-index', '--split-index'], { cwd: unlistRepo, stdio: 'pipe' })
    writeFileSync(join(unlistRepo, 'story.md'), 'line2\n')

    const sharedFiles = (readdirSync(unlistGitDir) as string[]).filter((f) =>
      f.startsWith('sharedindex.')
    )
    assert.ok(sharedFiles.length >= 1)
    const sharedPath = join(unlistGitDir, sharedFiles[0])
    utimesSync(sharedPath, fixedTimeSec, fixedTimeSec)
    const beforeSt = statSync(sharedPath, { bigint: true })
    const beforeBytes = readFileSync(sharedPath, 'base64')

    chmodSync(unlistGitDir, 0o311)
    try {
      const { worker: w } = await fixture()
      const created = await w.request('cognivein.sandbox.create', {
        title: '0311 Split Gate',
        goal: 'Keep sharedindex untouched under 0311'
      })
      const forked = await w.request('cognivein.branch.fork', {
        sandboxId: created.sandbox.id,
        parentMainNodeId: created.sandbox.mainNodes[0].id,
        title: '0311 Branch',
        question: 'Verify gate + brief',
        assigneeBot: 'Sol6.2'
      })
      const gateRes = await w.request('cognivein.branch.runGate', {
        sandboxId: created.sandbox.id,
        branchId: forked.branch.id,
        targetPath: unlistRepo
      })
      assert.equal(gateRes.report.status, 'pass')
      const briefRes = await w.request('cognivein.branch.generateAuditBrief', {
        sandboxId: created.sandbox.id,
        branchId: forked.branch.id
      })
      assert.ok(briefRes.auditBrief.briefMarkdown.includes('story.md'))
      await w.deactivate()

      const afterSt = statSync(sharedPath, { bigint: true })
      assert.equal(
        afterSt.mtimeNs,
        1_000_000_000_000_000_000n,
        'Worker 0311 sharedindex mtimeNs unchanged'
      )
      assert.equal(afterSt.ino, beforeSt.ino)
      assert.equal(readFileSync(sharedPath, 'base64'), beforeBytes)
    } finally {
      chmodSync(unlistGitDir, 0o755)
    }
  } finally {
    rmSync(unlistRepo, { recursive: true, force: true })
  }
})

test('Round-10 P2: out-of-repo fallback U1 discovery, renamed ID variants, and conflict-first priority across creation orders', async () => {
  const extDirsToClean = new Set<string>()
  const trackExt = (filePath?: string) => {
    if (!filePath) return
    const extBase = resolve(join(tmpdir(), 'agent-loft-cognivein-live'))
    const parentDir = resolve(dirname(filePath))
    if (parentDir.startsWith(`${extBase}/`) || parentDir.startsWith(`${extBase}\\`)) {
      extDirsToClean.add(parentDir)
    }
  }
  const cleanExt = () => {
    for (const d of extDirsToClean) rmSync(d, { recursive: true, force: true })
    extDirsToClean.clear()
    try {
      rmdirSync(join(tmpdir(), 'agent-loft-cognivein-live'))
    } catch {
      // Ignore if non-empty
    }
  }

  const initRepo = (prefix: string) => {
    const dir = mkdtempSync(join(tmpdir(), prefix))
    execFileSync('git', ['init', '-b', 'main'], { cwd: dir, stdio: 'pipe' })
    execFileSync('git', ['config', 'user.email', 'r10@example.com'], { cwd: dir, stdio: 'pipe' })
    execFileSync('git', ['config', 'user.name', 'R10'], { cwd: dir, stdio: 'pipe' })
    writeFileSync(join(dir, 'README.md'), 'init\n')
    execFileSync('git', ['add', '.'], { cwd: dir, stdio: 'pipe' })
    execFileSync('git', ['commit', '-m', 'init'], { cwd: dir, stdio: 'pipe' })
    return dir
  }

  const mountInWs = async (wsPath: string, getItem: () => LiveBotItem) => {
    const bridgeW: BotBridge = {
      list: async () => [{ name: 'neon4', agent: 'antigravity', purpose: 'c', chatsCount: 1 }],
      chats: async () => [],
      send: async () => ({ messageId: 'm1' }),
      listBotItems: async () => [getItem()],
      showBotItem: async () => null,
      listLiveWorktrees: async () => []
    }
    const hostW = mockHost({
      capabilities: [
        'storage:own',
        'settings:own',
        'workspace:read',
        'workspace:write',
        'agent:read',
        'notifications:show'
      ],
      results: {
        'workspace.readContext': {
          workspaceId: 'ws_r10',
          displayName: 'r10',
          branch: 'main',
          terminals: []
        },
        'workspace.list': {
          workspaces: [
            {
              id: 'ws_r10',
              name: 'r10',
              kind: 'worktree',
              branch: 'main',
              path: wsPath,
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
    return mountWorker(
      {
        default: (loft) =>
          registerWorker(loft, bridgeW, writeSnapshot, undefined, {
            disableInitialAutoRefresh: true
          })
      },
      { host: hostW, commands, events }
    )
  }

  // 1. Out-of-repo fallback (0444 info/exclude on linked worktree) -> cold-start direct promote AND reopen after 0644 blocked on U2!
  const mainRepo1 = initRepo('cognivein-r10-ext-main-')
  const wtParent1 = mkdtempSync(join(tmpdir(), 'cognivein-r10-ext-wt-'))
  const linkedWt1 = join(wtParent1, 'wt')
  const exclude1 = join(mainRepo1, '.git', 'info', 'exclude')
  try {
    execFileSync('git', ['worktree', 'add', '-b', 'wt-ext-u1', linkedWt1], {
      cwd: mainRepo1,
      stdio: 'pipe'
    })
    mkdirSync(dirname(exclude1), { recursive: true })
    writeFileSync(exclude1, '# readonly\n')
    chmodSync(exclude1, 0o444)

    const wInit = await mountInWs(linkedWt1, () => ({
      number: 77,
      uid: 'U1',
      title: 'Fallback U1',
      status: 'in_progress',
      owner: { name: 'neon4' }
    }))
    await wInit.request('cognivein.refreshLiveMissions', { force: true })
    const openExt = await wInit.request('cognivein.sandbox.openInEditor', {
      sandboxId: 'live_item_77'
    })
    trackExt(openExt.filePath)
    assert.equal(openExt.opened, false, '0444 exclude on linked worktree falls back out-of-repo')
    await wInit.deactivate()

    // Cold-start Worker #2: direct sidebar promote on U2 MUST reject with ITEM_UID_MISMATCH!
    let item1: LiveBotItem = {
      number: 77,
      uid: 'U2',
      title: 'Swapped U2',
      status: 'in_progress',
      owner: { name: 'neon4' }
    }
    const wCold1 = await mountInWs(linkedWt1, () => item1)
    await wCold1.request('cognivein.refreshLiveMissions', { force: true })
    await assert.rejects(
      () => wCold1.request('cognivein.promoteLiveMission', { sandboxId: 'live_item_77' }),
      (err: unknown) => (err as { code?: string })?.code === COGNIVEIN_ERROR_CODES.ITEM_UID_MISMATCH
    )

    // Restore 0644 and open UID-less #77 -> MUST discover U1 from out-of-repo fallback dir!
    chmodSync(exclude1, 0o644)
    item1 = {
      number: 77,
      title: 'UID-less after 0644',
      status: 'in_progress',
      owner: { name: 'neon4' }
    }
    await wCold1.request('cognivein.refreshLiveMissions', { force: true })
    const openAfterRestore = await wCold1.request('cognivein.sandbox.openInEditor', {
      sandboxId: 'live_item_77'
    })
    assert.equal(openAfterRestore.opened, true)
    const parsedRestored = JSON.parse(readFileSync(openAfterRestore.filePath!, 'utf8'))
    assert.equal(parsedRestored.liveMission?.identityUnverified, true)
    assert.equal(parsedRestored.liveMission?.unverifiedExpectedUid, 'U1')
    await wCold1.deactivate()
  } finally {
    chmodSync(exclude1, 0o644)
    cleanExt()
    rmSync(wtParent1, { recursive: true, force: true })
    rmSync(mainRepo1, { recursive: true, force: true })
  }

  // 2. Legacy renamed ID variants (cognivein-live_mirror_item_77.cognivein.json & _<8hex>) block U2!
  for (const renamedFile of [
    'cognivein-live_mirror_item_77.cognivein.json',
    'cognivein-live_mirror_item_77_03f2f613.cognivein.json'
  ]) {
    const legRepo = initRepo('cognivein-r10-renamed-')
    try {
      const legacyU1 = createSandbox({ title: '#77 · Renamed Legacy U1', goal: 'U1' })
      const legacyDoc = {
        ...legacyU1,
        id: 'live_mirror_item_77',
        liveMission: {
          readonly: true as const,
          itemNumber: 77,
          itemUid: 'U1',
          ownerBot: 'neon4',
          itemStatus: 'in_progress' as const,
          activeWorkersCount: 0,
          totalWorkersCount: 0,
          syncedAt: 1000,
          source: 'agent-loft-live' as const
        }
      }
      writeFileSync(join(legRepo, renamedFile), JSON.stringify(legacyDoc, null, 2) + '\n')

      const wRen = await mountInWs(legRepo, () => ({
        number: 77,
        uid: 'U2',
        title: 'Swapped U2',
        status: 'in_progress',
        owner: { name: 'neon4' }
      }))
      await wRen.request('cognivein.refreshLiveMissions', { force: true })
      await assert.rejects(
        () => wRen.request('cognivein.promoteLiveMission', { sandboxId: 'live_item_77' }),
        (err: unknown) =>
          (err as { code?: string })?.code === COGNIVEIN_ERROR_CODES.ITEM_UID_MISMATCH
      )
      await wRen.deactivate()
    } finally {
      rmSync(legRepo, { recursive: true, force: true })
    }
  }

  // 3. Conflict-first priority: BOTH U1 & U2 in same mirror dir (tested in BOTH creation orders!)
  for (const [primaryUid, altUid] of [
    ['U2', 'U1'],
    ['U1', 'U2']
  ] as const) {
    const conflictRepo = initRepo(`cognivein-r10-conflict-${primaryUid}-`)
    try {
      let curItem: LiveBotItem = {
        number: 77,
        uid: primaryUid,
        title: `First ${primaryUid}`,
        status: 'in_progress',
        owner: { name: 'neon4' }
      }
      const wSeed = await mountInWs(conflictRepo, () => curItem)
      await wSeed.request('cognivein.refreshLiveMissions', { force: true })
      await wSeed.request('cognivein.sandbox.openInEditor', { sandboxId: 'live_item_77' })
      curItem = {
        number: 77,
        uid: altUid,
        title: `Second ${altUid}`,
        status: 'in_progress',
        owner: { name: 'neon4' }
      }
      await wSeed.request('cognivein.refreshLiveMissions', { force: true })
      await wSeed.request('cognivein.sandbox.openInEditor', { sandboxId: 'live_item_77' })
      await wSeed.deactivate()

      // Cold-start Worker with UID-less #77 -> openInEditor -> MUST stamp identityConflict: true and NO unverifiedExpectedUid!
      let liveItem: LiveBotItem = {
        number: 77,
        title: 'UID-less with U1+U2 history',
        status: 'in_progress',
        owner: { name: 'neon4' }
      }
      const wC = await mountInWs(conflictRepo, () => liveItem)
      await wC.request('cognivein.refreshLiveMissions', { force: true })
      const openC = await wC.request('cognivein.sandbox.openInEditor', {
        sandboxId: 'live_item_77'
      })
      assert.equal(openC.opened, true)
      const parsedC = JSON.parse(readFileSync(openC.filePath!, 'utf8'))
      assert.equal(parsedC.liveMission?.identityUnverified, true)
      assert.equal(parsedC.liveMission?.identityConflict, true)
      assert.equal(
        parsedC.liveMission?.unverifiedExpectedUid,
        undefined,
        `order ${primaryUid}/${altUid}: conflicted mirror MUST NOT pick a biased unverifiedExpectedUid`
      )

      // Queued promote without expectedItemUid MUST be rejected for BOTH U1 AND U2!
      for (const candidateUid of ['U1', 'U2'] as const) {
        liveItem = {
          number: 77,
          uid: candidateUid,
          title: `Switched to ${candidateUid}`,
          status: 'in_progress',
          owner: { name: 'neon4' }
        }
        await wC.request('cognivein.refreshLiveMissions', { force: true })
        await assert.rejects(
          () => wC.request('cognivein.promoteLiveMission', { sandboxId: 'live_item_77' }),
          (err: unknown) =>
            (err as { code?: string })?.code === COGNIVEIN_ERROR_CODES.ITEM_UID_MISMATCH
        )
      }

      // Explicit user selection passing expectedItemUid: 'U2' when Worker has U2 MUST succeed cleanly!
      const promotedExplicit = await wC.request('cognivein.promoteLiveMission', {
        sandboxId: 'live_item_77',
        expectedItemUid: 'U2'
      })
      assert.equal(promotedExplicit.ok, true, 'Explicit expectedItemUid=U2 MUST succeed')
      await wC.deactivate()
    } finally {
      rmSync(conflictRepo, { recursive: true, force: true })
    }
  }
})

test('Round-11 P0: lingering old session B after post-show ps, completed-dispatch latest exclusion, brand-new A positive control, string latest change detection, and no redundant double ps on omitted links', async () => {
  const sharedTitle = 'Review repository build and release status'
  const bMarkers = ['PROMPT_20', 'ANSWER_20', 'TOOL_20', 'INPUT_20', 'branch-20']
  const aMarkers = ['PROMPT_10', 'ANSWER_10', 'TOOL_10', 'INPUT_10', 'branch-10']
  const countMarkers = (text: string, markers: string[]) =>
    markers.filter((m) => text.includes(m)).length

  const wtLingeringB: LiveWorktreeInfo = {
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
        toolInput: 'INPUT_20',
        updatedAt: 1500
      }
    ]
  }
  const wtBrandNewA: LiveWorktreeInfo = {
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
        toolInput: 'INPUT_10',
        updatedAt: 3500
      }
    ]
  }

  const mountLiveTestWorker = async (wsPath: string, bridgeArg: BotBridge) => {
    const host = mockHost({
      capabilities: [
        'storage:own',
        'settings:own',
        'workspace:read',
        'workspace:write',
        'agent:read',
        'notifications:show'
      ],
      results: {
        'workspace.readContext': {
          workspaceId: 'ws_r11',
          displayName: 'r11-handoff',
          branch: 'main',
          terminals: []
        },
        'workspace.list': {
          workspaces: [
            {
              id: 'ws_r11',
              name: 'r11-handoff',
              kind: 'folder',
              path: wsPath,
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
    return mountWorker(
      {
        default: (loft) =>
          registerWorker(loft, bridgeArg, writeSnapshot, undefined, {
            disableInitialAutoRefresh: true,
            cooldownMs: 0
          })
      },
      { host, commands, events }
    )
  }

  // 1. Lingering old B after post-show ps across normal, forced, and expired refresh (real clock delays!)
  for (const mode of ['normal', 'forced', 'expired'] as const) {
    const ws = mkdtempSync(join(tmpdir(), `cognivein-r11-lingering-${mode}-`))
    const realDateNow = Date.now
    let clockOffset = 0
    Date.now = () => realDateNow() + clockOffset
    try {
      let phase: 'warmup' | 'handoff' | 'new_a' = 'warmup'
      let psCalls = 0
      const bridgeL: BotBridge = {
        list: async () => [
          { name: 'alpha', agent: 'antigravity', purpose: 'a', chatsCount: 1 },
          { name: 'beta', agent: 'antigravity', purpose: 'b', chatsCount: 0 }
        ],
        chats: async () => [],
        send: async () => ({ messageId: 'm1' }),
        listBotItems: async (botName) => {
          if (botName !== 'alpha') return []
          if (phase === 'warmup') {
            return [
              {
                number: 20,
                uid: 'uid20',
                title: 'Task B',
                status: 'in_progress',
                owner: { name: 'alpha' },
                version: 1,
                updatedAt: 1000,
                links: [
                  {
                    kind: 'dispatch',
                    ref: 'ctx_20',
                    state: 'working',
                    agent: 'codex',
                    title: sharedTitle
                  }
                ]
              }
            ]
          }
          if (mode === 'normal') {
            return [
              {
                number: 10,
                uid: 'uid10',
                title: 'Task A',
                status: 'in_progress',
                owner: { name: 'alpha' },
                version: 1,
                updatedAt: 2000,
                links: []
              },
              {
                number: 20,
                uid: 'uid20',
                title: 'Task B',
                status: 'in_progress',
                owner: { name: 'alpha' },
                version: 3,
                updatedAt: 2100,
                links: [
                  {
                    kind: 'dispatch',
                    ref: 'ctx_20',
                    state: 'working',
                    agent: 'codex',
                    title: sharedTitle
                  }
                ]
              }
            ]
          }
          // forced & expired: list only has A with no links
          return [
            {
              number: 10,
              uid: 'uid10',
              title: 'Task A',
              status: 'in_progress',
              owner: { name: 'alpha' },
              version: 1,
              updatedAt: 2000,
              links: []
            }
          ]
        },
        showBotItem: async (num) => {
          if (phase === 'warmup') {
            return {
              number: 20,
              uid: 'uid20',
              title: 'Task B',
              status: 'in_progress',
              owner: { name: 'alpha' },
              version: 1,
              updatedAt: 1000,
              links: [
                {
                  kind: 'dispatch',
                  ref: 'ctx_20',
                  state: 'working',
                  agent: 'codex',
                  title: sharedTitle
                }
              ]
            }
          }
          await new Promise((r) => setTimeout(r, 35))
          if (num === 20) {
            return {
              number: 20,
              uid: 'uid20',
              title: 'Task B',
              status: 'done',
              owner: { name: 'alpha' },
              version: 4,
              updatedAt: 2500,
              links: [
                {
                  kind: 'dispatch',
                  ref: 'ctx_20',
                  state: 'completed',
                  agent: 'codex',
                  title: sharedTitle
                }
              ]
            }
          }
          return {
            number: 10,
            uid: 'uid10',
            title: 'Task A',
            status: 'in_progress',
            owner: { name: 'alpha' },
            version: 2,
            updatedAt: 2600,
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
        },
        listLiveWorktreesDetailed: async () => {
          psCalls += 1
          await new Promise((r) => setTimeout(r, 10))
          return {
            worktrees: phase === 'new_a' ? [wtBrandNewA] : [wtLingeringB],
            truncated: false,
            partial: false
          }
        }
      }

      const w = await mountLiveTestWorker(ws, bridgeL)
      try {
        await w.request('cognivein.refreshLiveMissions', { force: true })
        const openB = await w.request('cognivein.sandbox.openInEditor', {
          sandboxId: 'live_item_20'
        })
        assert.equal(countMarkers(readFileSync(openB.filePath!, 'utf8'), bMarkers), 5)

        phase = 'handoff'
        psCalls = 0
        if (mode === 'expired') clockOffset += 25_000
        await w.request('cognivein.refreshLiveMissions', { force: mode === 'forced' })
        assert.equal(psCalls, 2, `${mode}: MUST re-fetch ps post-show`)

        const openA = await w.request('cognivein.sandbox.openInEditor', {
          sandboxId: 'live_item_10'
        })
        const diskA = readFileSync(openA.filePath!, 'utf8')
        assert.equal(
          countMarkers(diskA, bMarkers),
          0,
          `${mode}: A MUST get 0/5 B markers when post-show ps still returns lingering B`
        )

        // Positive control: once ps returns brand-new session A (no exact dispatchId, same title T), A gets 0/5 B, 5/5 A!
        phase = 'new_a'
        await w.request('cognivein.refreshLiveMissions', { force: true })
        const openANew = await w.request('cognivein.sandbox.openInEditor', {
          sandboxId: 'live_item_10'
        })
        const diskANew = readFileSync(openANew.filePath!, 'utf8')
        assert.equal(countMarkers(diskANew, bMarkers), 0)
        assert.equal(
          countMarkers(diskANew, aMarkers),
          5,
          `${mode}: brand-new A session MUST still match A cleanly (5/5 A)`
        )
      } finally {
        await w.deactivate()
      }
    } finally {
      Date.now = realDateNow
      rmSync(ws, { recursive: true, force: true })
    }
  }

  // 2. Cold-start completed-dispatch latest='session_B' exclusion + string latest change detection (ctx_A::session_A1 -> ctx_A::session_A2) + no redundant double ps on omitted links
  {
    const ws = mkdtempSync(join(tmpdir(), 'cognivein-r11-latest-'))
    try {
      let round: 'completed_b_lingering' | 'latest_changed' | 'omitted_links_steady' =
        'completed_b_lingering'
      let psCalls = 0
      const wtExactA2: LiveWorktreeInfo = {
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
            taskTitle: 'Different Title For A2',
            prompt: 'PROMPT_10',
            lastAssistantMessage: 'ANSWER_10',
            toolName: 'TOOL_10',
            toolInput: 'INPUT_10',
            updatedAt: 4000
          }
        ]
      }
      const bridgeLatest: BotBridge = {
        list: async () => [{ name: 'alpha', agent: 'antigravity', purpose: 'a', chatsCount: 1 }],
        chats: async () => [],
        send: async () => ({ messageId: 'm1' }),
        listBotItems: async () => {
          if (round === 'completed_b_lingering') {
            return [
              {
                number: 10,
                uid: 'uid10',
                title: 'Task A',
                status: 'in_progress',
                owner: { name: 'alpha' },
                version: 1,
                updatedAt: 2000,
                links: []
              },
              {
                number: 20,
                uid: 'uid20',
                title: 'Task B',
                status: 'in_progress',
                owner: { name: 'alpha' },
                version: 1,
                updatedAt: 1900,
                links: [
                  {
                    kind: 'dispatch',
                    ref: 'ctx_20',
                    latest: 'session_B',
                    state: 'working',
                    agent: 'codex',
                    title: sharedTitle
                  }
                ]
              }
            ]
          }
          if (round === 'latest_changed') {
            return [
              {
                number: 10,
                uid: 'uid10',
                title: 'Task A',
                status: 'in_progress',
                owner: { name: 'alpha' },
                version: 2,
                updatedAt: 3000,
                links: [
                  {
                    kind: 'dispatch',
                    ref: 'ctx_A',
                    latest: 'session_A1',
                    state: 'working',
                    agent: 'codex',
                    title: sharedTitle
                  }
                ]
              }
            ]
          }
          // omitted_links_steady: list omits links (`links: undefined`), show returns exact same cached (ctx_A, session_A2)
          return [
            {
              number: 10,
              uid: 'uid10',
              title: 'Task A',
              status: 'in_progress',
              owner: { name: 'alpha' },
              version: 3,
              updatedAt: 4000
            }
          ]
        },
        showBotItem: async (num) => {
          await new Promise((r) => setTimeout(r, 25))
          if (round === 'completed_b_lingering') {
            if (num === 20) {
              return {
                number: 20,
                uid: 'uid20',
                title: 'Task B',
                status: 'done',
                owner: { name: 'alpha' },
                version: 2,
                updatedAt: 2100,
                links: [
                  {
                    kind: 'dispatch',
                    ref: 'ctx_20',
                    latest: 'session_B',
                    state: 'completed',
                    agent: 'codex',
                    title: sharedTitle
                  }
                ]
              }
            }
            return {
              number: 10,
              uid: 'uid10',
              title: 'Task A',
              status: 'in_progress',
              owner: { name: 'alpha' },
              version: 2,
              updatedAt: 2200,
              links: [
                {
                  kind: 'dispatch',
                  ref: 'ctx_A',
                  latest: 'session_A1',
                  state: 'working',
                  agent: 'codex',
                  title: sharedTitle
                }
              ]
            }
          }
          return {
            number: 10,
            uid: 'uid10',
            title: 'Task A',
            status: 'in_progress',
            owner: { name: 'alpha' },
            version: 3,
            updatedAt: 4000,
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
        },
        listLiveWorktreesDetailed: async () => {
          psCalls += 1
          if (round === 'completed_b_lingering') {
            return { worktrees: [wtLingeringB], truncated: false, partial: false }
          }
          if (round === 'latest_changed') {
            // First ps (pre-show) still returns old session_B; post-show ps returns exact session_A2!
            return {
              worktrees: psCalls === 1 ? [wtLingeringB] : [wtExactA2],
              truncated: false,
              partial: false
            }
          }
          return { worktrees: [wtExactA2], truncated: false, partial: false }
        }
      }

      const w = await mountLiveTestWorker(ws, bridgeLatest)
      try {
        // Subcase 2a: B finished with latest='session_B', ps still returns session_B -> A gets 0/5 B
        await w.request('cognivein.refreshLiveMissions', { force: true })
        const openA1 = await w.request('cognivein.sandbox.openInEditor', {
          sandboxId: 'live_item_10'
        })
        assert.equal(countMarkers(readFileSync(openA1.filePath!, 'utf8'), bMarkers), 0)

        // Subcase 2b: Same ref='ctx_A', string latest changes session_A1 -> session_A2 -> triggers post-show ps -> 0/5 B, 5/5 A!
        round = 'latest_changed'
        psCalls = 0
        await w.request('cognivein.refreshLiveMissions', { force: false })
        assert.equal(
          psCalls,
          2,
          'Changing string latest with unchanged ref MUST trigger post-show ps'
        )
        const openA2 = await w.request('cognivein.sandbox.openInEditor', {
          sandboxId: 'live_item_10'
        })
        const diskA2 = readFileSync(openA2.filePath!, 'utf8')
        assert.equal(countMarkers(diskA2, bMarkers), 0)
        assert.equal(countMarkers(diskA2, aMarkers), 5)

        // Subcase 2c: Forced refresh where list omits links (`undefined`) & show returns unchanged (ctx_A, session_A2) -> ONLY 1 ps call!
        round = 'omitted_links_steady'
        psCalls = 0
        await w.request('cognivein.refreshLiveMissions', { force: true })
        assert.equal(
          psCalls,
          1,
          'Forced refresh with omitted list links and unchanged cached (ref, latest) MUST NOT double-fetch ps'
        )
      } finally {
        await w.deactivate()
      }
    } finally {
      rmSync(ws, { recursive: true, force: true })
    }
  }
})

test('Round-11 P1 Worker: SHA-256 split-index repos (default & alternate-dir GIT_INDEX_FILE) flat -> split -> flat pass runGate and generateAuditBrief without touching sharedindex.<64hex>', async () => {
  const fixedTimeSec = 1_000_000_000
  const procEnv = (
    globalThis as unknown as { process: { env: Record<string, string | undefined> } }
  ).process.env
  const prevGitIndexFile = procEnv.GIT_INDEX_FILE

  for (const variant of ['default', 'alternate-dir'] as const) {
    const repo = mkdtempSync(join(tmpdir(), `cognivein-r11-w-sha256-${variant}-`))
    const altIdxDir =
      variant === 'alternate-dir'
        ? mkdtempSync(join(tmpdir(), 'cognivein-r11-w-sha256-altidx-'))
        : null
    try {
      execFileSync('git', ['init', '-b', 'main', '--object-format=sha256'], {
        cwd: repo,
        stdio: 'pipe'
      })
      execFileSync('git', ['config', 'user.email', 'r11@example.com'], { cwd: repo, stdio: 'pipe' })
      execFileSync('git', ['config', 'user.name', 'R11'], { cwd: repo, stdio: 'pipe' })
      writeFileSync(join(repo, 'anchor.md'), 'fixed\n')
      writeFileSync(join(repo, 'story.md'), 'line1\n')
      execFileSync('git', ['add', '-A'], { cwd: repo, stdio: 'pipe' })
      execFileSync('git', ['commit', '-m', 'init sha256'], { cwd: repo, stdio: 'pipe' })

      const altIndexPath = altIdxDir ? join(altIdxDir, 'index') : undefined
      const env = altIndexPath ? { ...procEnv, GIT_INDEX_FILE: altIndexPath } : procEnv
      if (altIndexPath) {
        execFileSync('git', ['read-tree', 'HEAD'], { cwd: repo, env, stdio: 'pipe' })
      }
      writeFileSync(join(repo, 'story.md'), 'different-length\n')

      const runWorkerGateAndBrief = async (label: string) => {
        if (altIndexPath) procEnv.GIT_INDEX_FILE = altIndexPath
        else delete procEnv.GIT_INDEX_FILE
        const { worker: w } = await fixture()
        try {
          const created = await w.request('cognivein.sandbox.create', {
            title: `SHA256 ${variant} ${label}`,
            goal: 'Verify SHA-256 split-index gate + brief'
          })
          const forked = await w.request('cognivein.branch.fork', {
            sandboxId: created.sandbox.id,
            parentMainNodeId: created.sandbox.mainNodes[0].id,
            title: 'SHA256 Branch',
            question: 'Verify gate + brief',
            assigneeBot: 'Sol6.2'
          })
          const gateRes = await w.request('cognivein.branch.runGate', {
            sandboxId: created.sandbox.id,
            branchId: forked.branch.id,
            targetPath: repo
          })
          assert.equal(gateRes.report.status, 'pass', `${variant} ${label}: gate must pass`)
          assert.equal(gateRes.report.changedFilesCount, 1, `${variant} ${label}: 1 changed file`)
          const briefRes = await w.request('cognivein.branch.generateAuditBrief', {
            sandboxId: created.sandbox.id,
            branchId: forked.branch.id
          })
          assert.ok(
            briefRes.auditBrief.briefMarkdown.includes('story.md'),
            `${variant} ${label}: audit brief must contain story.md`
          )
        } finally {
          await w.deactivate()
          if (prevGitIndexFile === undefined) delete procEnv.GIT_INDEX_FILE
          else procEnv.GIT_INDEX_FILE = prevGitIndexFile
        }
      }

      // 1. Flat SHA-256
      await runWorkerGateAndBrief('flat')

      // 2. Split SHA-256
      execFileSync('git', ['config', 'core.splitIndex', 'true'], { cwd: repo, env, stdio: 'pipe' })
      execFileSync('git', ['update-index', '--split-index'], { cwd: repo, env, stdio: 'pipe' })
      const gitDir = join(repo, '.git')
      const activeIndexPath = altIndexPath ?? join(gitDir, 'index')
      const sharedFiles = (readdirSync(gitDir) as string[]).filter((f) =>
        f.startsWith('sharedindex.')
      )
      assert.ok(
        sharedFiles.length >= 1 && sharedFiles.every((f) => /^sharedindex\.[0-9a-f]{64}$/i.test(f)),
        `${variant}: expected 64-hex sharedindex file`
      )
      for (const f of sharedFiles) utimesSync(join(gitDir, f), fixedTimeSec, fixedTimeSec)
      const beforeShared = sharedFiles.map((f) => ({
        name: f,
        st: statSync(join(gitDir, f), { bigint: true }),
        bytes: readFileSync(join(gitDir, f), 'base64')
      }))
      const beforeIdx = {
        st: statSync(activeIndexPath, { bigint: true }),
        bytes: readFileSync(activeIndexPath, 'base64')
      }

      await runWorkerGateAndBrief('split')

      for (const entry of beforeShared) {
        const afterSt = statSync(join(gitDir, entry.name), { bigint: true })
        assert.equal(
          afterSt.mtimeNs,
          1_000_000_000_000_000_000n,
          `${variant} ${entry.name} mtimeNs`
        )
        assert.equal(afterSt.ino, entry.st.ino, `${variant} ${entry.name} inode`)
        assert.equal(readFileSync(join(gitDir, entry.name), 'base64'), entry.bytes)
      }
      const afterIdx = statSync(activeIndexPath, { bigint: true })
      assert.equal(afterIdx.mtimeNs, beforeIdx.st.mtimeNs, `${variant} index mtimeNs`)
      assert.equal(afterIdx.ino, beforeIdx.st.ino, `${variant} index inode`)
      assert.equal(readFileSync(activeIndexPath, 'base64'), beforeIdx.bytes)

      // 3. Unsplit SHA-256
      execFileSync('git', ['config', 'core.splitIndex', 'false'], { cwd: repo, env, stdio: 'pipe' })
      execFileSync('git', ['update-index', '--no-split-index'], { cwd: repo, env, stdio: 'pipe' })
      await runWorkerGateAndBrief('unsplit')
    } finally {
      if (prevGitIndexFile === undefined) delete procEnv.GIT_INDEX_FILE
      else procEnv.GIT_INDEX_FILE = prevGitIndexFile
      if (altIdxDir) rmSync(altIdxDir, { recursive: true, force: true })
      rmSync(repo, { recursive: true, force: true })
    }
  }
})

test('Round-12 P0: closed item with explicit links:[] preserves pre-close dispatch keys across Timing 1 (cold start & session_B0->session_B upgrade) and Timing 2 (post-show ps)', async () => {
  const sharedTitle = 'Review repository build and release status'
  const bMarkers = ['PROMPT_20', 'ANSWER_20', 'TOOL_20', 'INPUT_20', 'branch-20']
  const aMarkers = ['PROMPT_10', 'ANSWER_10', 'TOOL_10', 'INPUT_10', 'branch-10']
  const countMarkers = (text: string, markers: string[]) =>
    markers.filter((m) => text.includes(m)).length

  const mountLiveTestWorker = async (wsPath: string, bridgeArg: BotBridge) => {
    const host = mockHost({
      capabilities: [
        'storage:own',
        'settings:own',
        'workspace:read',
        'workspace:write',
        'agent:read',
        'notifications:show'
      ],
      results: {
        'workspace.readContext': {
          workspaceId: 'ws_r12',
          displayName: 'r12-handoff',
          branch: 'main',
          terminals: []
        },
        'workspace.list': {
          workspaces: [
            {
              id: 'ws_r12',
              name: 'r12-handoff',
              kind: 'folder',
              path: wsPath,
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
    return mountWorker(
      {
        default: (loft) =>
          registerWorker(loft, bridgeArg, writeSnapshot, undefined, {
            disableInitialAutoRefresh: true,
            cooldownMs: 0
          })
      },
      { host, commands, events }
    )
  }

  const makeWtB = (sessionId: string) => ({
    worktreeId: 'wt-20',
    hostId: 'local',
    bot: 'alpha',
    branch: 'branch-20',
    linkedItems: [] as string[],
    agents: [
      {
        agentType: 'codex',
        state: 'working',
        loftSessionId: sessionId,
        paneKey: 'pane_B',
        taskTitle: sharedTitle,
        prompt: 'PROMPT_20',
        lastAssistantMessage: 'ANSWER_20',
        toolName: 'TOOL_20',
        toolInput: 'INPUT_20',
        updatedAt: 2000
      }
    ]
  })
  const wtA = {
    worktreeId: 'wt-10',
    hostId: 'local',
    bot: 'alpha',
    branch: 'branch-10',
    linkedItems: [] as string[],
    agents: [
      {
        agentType: 'codex',
        state: 'working',
        loftSessionId: 'session_A',
        paneKey: 'pane_A',
        taskTitle: sharedTitle,
        prompt: 'PROMPT_10',
        lastAssistantMessage: 'ANSWER_10',
        toolName: 'TOOL_10',
        toolInput: 'INPUT_10',
        updatedAt: 3000
      }
    ]
  }

  // Timing 1: Cold start (latest=session_B, direct ref=session_B, direct ref=pane_B) where list has A & B,
  // ps sees B, and show returns B done + links: [] -> A gets 0/5 B, stays 0/5 on re-force, recovers to 5/5 A!
  for (const keyKind of ['latest-session', 'ref-session', 'ref-pane'] as const) {
    const ws = mkdtempSync(join(tmpdir(), `cognivein-r12-t1-${keyKind}-`))
    try {
      let phase: 'closing' | 'still_b' | 'now_a' = 'closing'
      let psCalls = 0
      const linkB =
        keyKind === 'latest-session'
          ? {
              kind: 'dispatch',
              ref: 'ctx_20',
              latest: 'session_B',
              state: 'working',
              agent: 'codex',
              title: sharedTitle
            }
          : keyKind === 'ref-session'
            ? {
                kind: 'dispatch',
                ref: 'session_B',
                state: 'working',
                agent: 'codex',
                title: sharedTitle
              }
            : {
                kind: 'dispatch',
                ref: 'pane_B',
                state: 'working',
                agent: 'codex',
                title: sharedTitle
              }
      const itemA = {
        number: 10,
        uid: 'uid10',
        title: 'Task A',
        status: 'in_progress',
        owner: { name: 'alpha' },
        version: 1,
        updatedAt: 2000,
        links: [
          {
            kind: 'dispatch',
            ref: 'ctx_10',
            latest: 'session_A',
            state: 'working',
            agent: 'codex',
            title: sharedTitle
          }
        ]
      }
      const bridge: BotBridge = {
        list: async () => [
          { name: 'alpha', agent: 'codex', purpose: 'test', chatsCount: 0, paused: false },
          { name: 'empty', agent: 'codex', purpose: 'test', chatsCount: 0, paused: false }
        ],
        chats: async () => [],
        send: async () => ({ messageId: 'm1' }),
        listActiveBots: async () => [
          { name: 'alpha', agent: 'codex', purpose: 'test', chatsCount: 0, paused: false },
          { name: 'empty', agent: 'codex', purpose: 'test', chatsCount: 0, paused: false }
        ],
        listBotItemsDetailed: async (botName) => {
          if (botName !== 'alpha') return { items: [], truncated: false }
          if (phase === 'closing') {
            return {
              items: [
                itemA,
                {
                  number: 20,
                  uid: 'uid20',
                  title: 'Task B',
                  status: 'in_progress',
                  owner: { name: 'alpha' },
                  version: 1,
                  updatedAt: 1900,
                  links: [linkB]
                }
              ],
              truncated: false
            }
          }
          return { items: [itemA], truncated: false }
        },
        showBotItem: async (num) => {
          if (num === 20) {
            return {
              number: 20,
              uid: 'uid20',
              title: 'Task B',
              status: 'done',
              owner: { name: 'alpha' },
              version: 2,
              updatedAt: 2100,
              links: []
            }
          }
          return itemA
        },
        listLiveWorktreesDetailed: async () => {
          psCalls += 1
          return {
            worktrees: phase === 'now_a' ? [wtA] : [makeWtB('session_B')],
            truncated: false,
            partial: false
          }
        }
      }

      const w = await mountLiveTestWorker(ws, bridge)
      try {
        await w.request('cognivein.refreshLiveMissions', { force: true })
        assert.equal(psCalls, 1, `Timing 1 (${keyKind}) must stay 1 ps call`)
        const openA1 = await w.request('cognivein.sandbox.openInEditor', {
          sandboxId: 'live_item_10'
        })
        assert.equal(
          countMarkers(readFileSync(openA1.filePath!, 'utf8'), bMarkers),
          0,
          `Timing 1 (${keyKind}): A mirror on disk MUST have 0/5 B markers`
        )

        phase = 'still_b'
        await w.request('cognivein.refreshLiveMissions', { force: true })
        const openA2 = await w.request('cognivein.sandbox.openInEditor', {
          sandboxId: 'live_item_10'
        })
        assert.equal(
          countMarkers(readFileSync(openA2.filePath!, 'utf8'), bMarkers),
          0,
          `Timing 1 (${keyKind}) re-force: A mirror MUST still have 0/5 B markers`
        )

        phase = 'now_a'
        await w.request('cognivein.refreshLiveMissions', { force: true })
        const openA3 = await w.request('cognivein.sandbox.openInEditor', {
          sandboxId: 'live_item_10'
        })
        const diskA3 = readFileSync(openA3.filePath!, 'utf8')
        assert.equal(countMarkers(diskA3, bMarkers), 0)
        assert.equal(countMarkers(diskA3, aMarkers), 5)
      } finally {
        await w.deactivate()
      }
    } finally {
      rmSync(ws, { recursive: true, force: true })
    }
  }

  // Timing 1b: Session upgrade on same pane (session_B0 -> session_B) followed by show done + links: []
  {
    const ws = mkdtempSync(join(tmpdir(), 'cognivein-r12-t1-upgrade-'))
    try {
      let step: 'warmup_b0' | 'close_b1' = 'warmup_b0'
      const itemA = {
        number: 10,
        uid: 'uid10',
        title: 'Task A',
        status: 'in_progress',
        owner: { name: 'alpha' },
        version: 1,
        updatedAt: 2000,
        links: [
          {
            kind: 'dispatch',
            ref: 'ctx_10',
            latest: 'session_A',
            state: 'working',
            agent: 'codex',
            title: sharedTitle
          }
        ]
      }
      const bridge: BotBridge = {
        list: async () => [
          { name: 'alpha', agent: 'codex', purpose: 'test', chatsCount: 0, paused: false }
        ],
        chats: async () => [],
        send: async () => ({ messageId: 'm1' }),
        listActiveBots: async () => [
          { name: 'alpha', agent: 'codex', purpose: 'test', chatsCount: 0, paused: false }
        ],
        listBotItemsDetailed: async () => {
          if (step === 'warmup_b0') {
            return {
              items: [
                {
                  number: 20,
                  uid: 'uid20',
                  title: 'Task B',
                  status: 'in_progress',
                  owner: { name: 'alpha' },
                  version: 1,
                  updatedAt: 1000,
                  links: [
                    {
                      kind: 'dispatch',
                      ref: 'ctx_20',
                      latest: 'session_B0',
                      state: 'working',
                      agent: 'codex',
                      title: sharedTitle
                    }
                  ]
                }
              ],
              truncated: false
            }
          }
          return {
            items: [
              itemA,
              {
                number: 20,
                uid: 'uid20',
                title: 'Task B',
                status: 'in_progress',
                owner: { name: 'alpha' },
                version: 2,
                updatedAt: 2000,
                links: [
                  {
                    kind: 'dispatch',
                    ref: 'ctx_20',
                    latest: 'session_B',
                    state: 'working',
                    agent: 'codex',
                    title: sharedTitle
                  }
                ]
              }
            ],
            truncated: false
          }
        },
        showBotItem: async (num) => {
          if (num === 20) {
            if (step === 'warmup_b0') {
              return {
                number: 20,
                uid: 'uid20',
                title: 'Task B',
                status: 'in_progress',
                owner: { name: 'alpha' },
                version: 1,
                updatedAt: 1000,
                links: [
                  {
                    kind: 'dispatch',
                    ref: 'ctx_20',
                    latest: 'session_B0',
                    state: 'working',
                    agent: 'codex',
                    title: sharedTitle
                  }
                ]
              }
            }
            return {
              number: 20,
              uid: 'uid20',
              title: 'Task B',
              status: 'done',
              owner: { name: 'alpha' },
              version: 3,
              updatedAt: 2200,
              links: []
            }
          }
          return itemA
        },
        listLiveWorktreesDetailed: async () => ({
          worktrees: [makeWtB(step === 'warmup_b0' ? 'session_B0' : 'session_B')],
          truncated: false,
          partial: false
        })
      }

      const w = await mountLiveTestWorker(ws, bridge)
      try {
        await w.request('cognivein.refreshLiveMissions', { force: true })
        step = 'close_b1'
        await w.request('cognivein.refreshLiveMissions', { force: true })
        const openA = await w.request('cognivein.sandbox.openInEditor', {
          sandboxId: 'live_item_10'
        })
        assert.equal(
          countMarkers(readFileSync(openA.filePath!, 'utf8'), bMarkers),
          0,
          'session_B0 -> session_B upgrade closed with links:[] MUST produce 0/5 B in A'
        )
      } finally {
        await w.deactivate()
      }
    } finally {
      rmSync(ws, { recursive: true, force: true })
    }
  }

  // Timing 2: Warmup with empty ps, then refresh where initial ps is empty, show adds A's dispatch & closes B done + links:[],
  // and post-show ps returns lingering session_B -> A MUST have 0/5 B markers!
  for (const keyKind of ['latest-session', 'ref-session', 'ref-pane'] as const) {
    const ws = mkdtempSync(join(tmpdir(), `cognivein-r12-t2-${keyKind}-`))
    try {
      let step: 'warmup' | 'handoff' = 'warmup'
      let handoffPsCalls = 0
      const linkB =
        keyKind === 'latest-session'
          ? {
              kind: 'dispatch',
              ref: 'ctx_20',
              latest: 'session_B',
              state: 'working',
              agent: 'codex',
              title: sharedTitle
            }
          : keyKind === 'ref-session'
            ? {
                kind: 'dispatch',
                ref: 'session_B',
                state: 'working',
                agent: 'codex',
                title: sharedTitle
              }
            : {
                kind: 'dispatch',
                ref: 'pane_B',
                state: 'working',
                agent: 'codex',
                title: sharedTitle
              }
      const bridge: BotBridge = {
        list: async () => [
          { name: 'alpha', agent: 'codex', purpose: 'test', chatsCount: 0, paused: false }
        ],
        chats: async () => [],
        send: async () => ({ messageId: 'm1' }),
        listActiveBots: async () => [
          { name: 'alpha', agent: 'codex', purpose: 'test', chatsCount: 0, paused: false }
        ],
        listBotItemsDetailed: async () => {
          if (step === 'warmup') {
            return {
              items: [
                {
                  number: 20,
                  uid: 'uid20',
                  title: 'Task B',
                  status: 'in_progress',
                  owner: { name: 'alpha' },
                  version: 1,
                  updatedAt: 1000,
                  links: [linkB]
                }
              ],
              truncated: false
            }
          }
          return {
            items: [
              {
                number: 10,
                uid: 'uid10',
                title: 'Task A',
                status: 'in_progress',
                owner: { name: 'alpha' },
                version: 1,
                updatedAt: 2000,
                links: []
              },
              {
                number: 20,
                uid: 'uid20',
                title: 'Task B',
                status: 'in_progress',
                owner: { name: 'alpha' },
                version: 2,
                updatedAt: 2000,
                links: [linkB]
              }
            ],
            truncated: false
          }
        },
        showBotItem: async (num) => {
          if (num === 20) {
            if (step === 'warmup') {
              return {
                number: 20,
                uid: 'uid20',
                title: 'Task B',
                status: 'in_progress',
                owner: { name: 'alpha' },
                version: 1,
                updatedAt: 1000,
                links: [linkB]
              }
            }
            return {
              number: 20,
              uid: 'uid20',
              title: 'Task B',
              status: 'done',
              owner: { name: 'alpha' },
              version: 3,
              updatedAt: 2200,
              links: []
            }
          }
          return {
            number: 10,
            uid: 'uid10',
            title: 'Task A',
            status: 'in_progress',
            owner: { name: 'alpha' },
            version: 2,
            updatedAt: 2200,
            links: [
              {
                kind: 'dispatch',
                ref: 'ctx_10',
                latest: 'session_A',
                state: 'working',
                agent: 'codex',
                title: sharedTitle
              }
            ]
          }
        },
        listLiveWorktreesDetailed: async () => {
          if (step === 'warmup') {
            return { worktrees: [], truncated: false, partial: false }
          }
          handoffPsCalls += 1
          return {
            worktrees: handoffPsCalls === 1 ? [] : [makeWtB('session_B')],
            truncated: false,
            partial: false
          }
        }
      }

      const w = await mountLiveTestWorker(ws, bridge)
      try {
        await w.request('cognivein.refreshLiveMissions', { force: true })
        step = 'handoff'
        await w.request('cognivein.refreshLiveMissions', { force: true })
        assert.equal(handoffPsCalls, 2, `Timing 2 (${keyKind}) must run post-show ps`)
        const openA = await w.request('cognivein.sandbox.openInEditor', {
          sandboxId: 'live_item_10'
        })
        assert.equal(
          countMarkers(readFileSync(openA.filePath!, 'utf8'), bMarkers),
          0,
          `Timing 2 (${keyKind}): post-show lingering session_B MUST produce 0/5 B in A`
        )
      } finally {
        await w.deactivate()
      }
    } finally {
      rmSync(ws, { recursive: true, force: true })
    }
  }
})

test('Round-12 P1 Worker: GIT_INDEX_FILE with embedded CRLF updates fingerprints on stage, invalidates old audit brief, and blocks on chmod 000 (SHA-1 & SHA-256, flat & split)', async () => {
  const procEnv = (
    globalThis as unknown as { process: { env: Record<string, string | undefined> } }
  ).process.env
  const prevGitIndexFile = procEnv.GIT_INDEX_FILE

  for (const objectFormat of ['sha1', 'sha256'] as const) {
    for (const mode of ['flat', 'split'] as const) {
      const repo = mkdtempSync(join(tmpdir(), `cognivein-r12-w-crlf-${objectFormat}-${mode}-`))
      const otherDir = mkdtempSync(join(tmpdir(), `cognivein-r12-w-crlf-idx-${objectFormat}-`))
      const crlfIndexPath = join(otherDir, 'work\r\nindex')
      const spaceIndexPath = join(otherDir, 'work index')
      let unreadablePath: string | null = null
      try {
        execFileSync('git', ['init', '-b', 'main', `--object-format=${objectFormat}`], {
          cwd: repo,
          stdio: 'pipe'
        })
        execFileSync('git', ['config', 'user.email', 'r12@example.com'], {
          cwd: repo,
          stdio: 'pipe'
        })
        execFileSync('git', ['config', 'user.name', 'R12'], { cwd: repo, stdio: 'pipe' })
        writeFileSync(join(repo, '.gitignore'), 'notes.md\n')
        writeFileSync(join(repo, 'anchor.md'), 'fixed\n')
        writeFileSync(join(repo, 'story.md'), 'line1\n')
        execFileSync('git', ['add', '-A'], { cwd: repo, stdio: 'pipe' })
        execFileSync('git', ['commit', '-m', 'init crlf'], { cwd: repo, stdio: 'pipe' })
        writeFileSync(join(repo, 'notes.md'), 'staged later\n')
        writeFileSync(join(repo, 'story.md'), 'different-length\n')

        const env = { ...procEnv, GIT_INDEX_FILE: crlfIndexPath }
        execFileSync('git', ['read-tree', 'HEAD'], { cwd: repo, env, stdio: 'pipe' })
        if (mode === 'split') {
          execFileSync('git', ['config', 'core.splitIndex', 'true'], {
            cwd: repo,
            env,
            stdio: 'pipe'
          })
          execFileSync('git', ['update-index', '--split-index'], { cwd: repo, env, stdio: 'pipe' })
        }

        procEnv.GIT_INDEX_FILE = crlfIndexPath
        const { worker: w, host } = await fixture()
        try {
          const created = await w.request('cognivein.sandbox.create', {
            title: `CRLF ${objectFormat} ${mode}`,
            goal: 'Verify CRLF GIT_INDEX_FILE in Worker'
          })
          const forked = await w.request('cognivein.branch.fork', {
            sandboxId: created.sandbox.id,
            parentMainNodeId: created.sandbox.mainNodes[0].id,
            title: 'CRLF Branch',
            question: 'Verify CRLF index',
            assigneeBot: 'Sol6.2'
          })
          const metaKey = `${created.sandbox.id}/${forked.branch.id}`

          // 1. Initial gate & brief before staging notes.md -> changedFilesCount === 1 (story.md only)
          const gate1 = await w.request('cognivein.branch.runGate', {
            sandboxId: created.sandbox.id,
            branchId: forked.branch.id,
            targetPath: repo
          })
          assert.equal(gate1.report.status, 'pass')
          assert.equal(
            gate1.report.changedFilesCount,
            1,
            `${objectFormat} ${mode}: initial CRLF gate must see only story.md`
          )
          const meta1 = (
            host.data().storage[GATE_META_KEY] as {
              branches?: Record<string, { worktreeHash?: string; diffFingerprint?: string }>
            } | null
          )?.branches?.[metaKey]
          assert.ok(meta1?.worktreeHash && meta1?.diffFingerprint)
          const brief1 = await w.request('cognivein.branch.generateAuditBrief', {
            sandboxId: created.sandbox.id,
            branchId: forked.branch.id
          })
          assert.ok(brief1.auditBrief.briefMarkdown.includes('story.md'))
          assert.ok(!brief1.auditBrief.briefMarkdown.includes('anchor.md'))

          // 2. Stage notes.md -> old audit brief MUST conflict, new gate MUST report 2 files & new fingerprints!
          execFileSync('git', ['add', '-f', '--', 'notes.md'], { cwd: repo, env, stdio: 'pipe' })
          await assert.rejects(
            () =>
              w.request('cognivein.branch.generateAuditBrief', {
                sandboxId: created.sandbox.id,
                branchId: forked.branch.id
              }),
            (e: unknown) => (e as { code?: string })?.code === 'conflict'
          )

          const gate2 = await w.request('cognivein.branch.runGate', {
            sandboxId: created.sandbox.id,
            branchId: forked.branch.id,
            targetPath: repo
          })
          assert.equal(gate2.report.status, 'pass')
          assert.equal(gate2.report.changedFilesCount, 2)
          const meta2 = (
            host.data().storage[GATE_META_KEY] as {
              branches?: Record<string, { worktreeHash?: string; diffFingerprint?: string }>
            } | null
          )?.branches?.[metaKey]
          assert.notEqual(
            meta2?.worktreeHash,
            meta1?.worktreeHash,
            `${objectFormat} ${mode}: worktreeHash must change after staging notes.md`
          )
          assert.notEqual(
            meta2?.diffFingerprint,
            meta1?.diffFingerprint,
            `${objectFormat} ${mode}: diffFingerprint must change after staging notes.md`
          )

          // Verify rename to space-path keeps exact same count (2) and moving back to CRLF keeps 2
          renameSync(crlfIndexPath, spaceIndexPath)
          procEnv.GIT_INDEX_FILE = spaceIndexPath
          const gateSpace = await w.request('cognivein.branch.runGate', {
            sandboxId: created.sandbox.id,
            branchId: forked.branch.id,
            targetPath: repo
          })
          assert.equal(gateSpace.report.changedFilesCount, 2)
          renameSync(spaceIndexPath, crlfIndexPath)
          procEnv.GIT_INDEX_FILE = crlfIndexPath

          // 3. chmod 000 on CRLF index -> old brief conflicts AND new gate is blocked with gate/git-diff-incomplete
          chmodSync(crlfIndexPath, 0o000)
          unreadablePath = crlfIndexPath
          await assert.rejects(
            () =>
              w.request('cognivein.branch.generateAuditBrief', {
                sandboxId: created.sandbox.id,
                branchId: forked.branch.id
              }),
            (e: unknown) => (e as { code?: string })?.code === 'conflict'
          )
          const gateBlocked = await w.request('cognivein.branch.runGate', {
            sandboxId: created.sandbox.id,
            branchId: forked.branch.id,
            targetPath: repo
          })
          assert.equal(gateBlocked.report.status, 'blocked')
          assert.ok(
            gateBlocked.report.violations.some((v) => v.rule === 'gate/git-diff-incomplete'),
            `${objectFormat} ${mode}: chmod 000 CRLF index MUST report gate/git-diff-incomplete`
          )
        } finally {
          await w.deactivate()
        }
      } finally {
        if (unreadablePath) {
          try {
            chmodSync(unreadablePath, 0o644)
          } catch {
            // ignore cleanup errors
          }
        }
        if (prevGitIndexFile === undefined) delete procEnv.GIT_INDEX_FILE
        else procEnv.GIT_INDEX_FILE = prevGitIndexFile
        rmSync(otherDir, { recursive: true, force: true })
        rmSync(repo, { recursive: true, force: true })
      }
    }
  }
})

test('Round-13 Conditional P1: closing item B with cached/list pane key P NEVER reverse-stamps reused pane session_A as B or lets same-title C win', async () => {
  const sharedTitle = 'Review repository build and release status'
  const bMarkers = ['PROMPT_20', 'ANSWER_20', 'TOOL_20', 'INPUT_20', 'branch-20']
  const aMarkers = ['PROMPT_10', 'ANSWER_10', 'TOOL_10', 'INPUT_10', 'branch-10']
  const cMarkers = ['PROMPT_30', 'ANSWER_30', 'TOOL_30', 'INPUT_30', 'branch-30']
  const countMarkers = (text: string, markers: string[]) =>
    markers.filter((m) => text.includes(m)).length

  const mountLiveWorker = async (wsPath: string, bridgeArg: BotBridge) => {
    const host = mockHost({
      capabilities: [
        'storage:own',
        'settings:own',
        'workspace:read',
        'workspace:write',
        'agent:read',
        'notifications:show'
      ],
      results: {
        'workspace.readContext': {
          workspaceId: 'ws_r13_p1',
          displayName: 'r13-pane-reuse',
          branch: 'main',
          terminals: []
        },
        'workspace.list': {
          workspaces: [
            {
              id: 'ws_r13_p1',
              name: 'r13-pane-reuse',
              kind: 'worktree',
              branch: 'main',
              path: wsPath,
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
    return mountWorker(
      {
        default: (loft) =>
          registerWorker(loft, bridgeArg, writeSnapshot, undefined, {
            disableInitialAutoRefresh: true,
            cooldownMs: 0
          })
      },
      { host, commands, events }
    )
  }

  const wtB = {
    worktreeId: 'wt20',
    hostId: 'local',
    bot: 'alpha',
    branch: 'branch-20',
    linkedItems: [] as string[],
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
        updatedAt: 1000
      }
    ]
  }
  const makeWtA = (withExplicitItem10Ref = false) => ({
    worktreeId: 'wt20',
    hostId: 'local',
    bot: 'alpha',
    branch: 'branch-10',
    linkedItems: [] as string[],
    ...(withExplicitItem10Ref
      ? {
          linkedItemRefs: [
            {
              provider: 'agent-loft',
              type: 'bot_item',
              number: 10,
              uid: 'uid10'
            }
          ]
        }
      : {}),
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
        updatedAt: 2000
      }
    ]
  })
  const wtC = {
    worktreeId: 'wt30',
    hostId: 'local',
    bot: 'alpha',
    branch: 'branch-30',
    linkedItems: [] as string[],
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
        updatedAt: 2100
      }
    ]
  }

  type Variant = {
    name: string
    cachedLinkB: LiveBotItemLink
    listLinksB: LiveBotItemLink[]
    closeStatus: 'done' | 'canceled' | 'cancelled'
    includeC: boolean
    exactA: boolean
    withExplicitItem10Ref?: boolean
    aAddedInShow?: boolean
    skipWarmup?: boolean
    expectedBranch: [number, number, number]
    expectedFile: [number, number, number]
  }

  const variants: Variant[] = [
    {
      name: 'cached ref=P + list links:[] + show done -> solo A gets 0/5/0',
      cachedLinkB: {
        kind: 'dispatch',
        ref: 'P',
        state: 'working',
        agent: 'codex',
        title: sharedTitle
      },
      listLinksB: [],
      closeStatus: 'done',
      includeC: false,
      exactA: false,
      expectedBranch: [0, 5, 0],
      expectedFile: [0, 5, 0]
    },
    {
      name: 'cached ref=P + list links:[] + show done -> A+C fails closed 0/0/0 (never C!)',
      cachedLinkB: {
        kind: 'dispatch',
        ref: 'P',
        state: 'working',
        agent: 'codex',
        title: sharedTitle
      },
      listLinksB: [],
      closeStatus: 'done',
      includeC: true,
      exactA: false,
      expectedBranch: [0, 0, 0],
      expectedFile: [0, 0, 0]
    },
    {
      name: 'cached ref=P + list keeps ref=P + show canceled -> A+C fails closed 0/0/0',
      cachedLinkB: {
        kind: 'dispatch',
        ref: 'P',
        state: 'working',
        agent: 'codex',
        title: sharedTitle
      },
      listLinksB: [
        { kind: 'dispatch', ref: 'P', state: 'working', agent: 'codex', title: sharedTitle }
      ],
      closeStatus: 'canceled',
      includeC: true,
      exactA: false,
      expectedBranch: [0, 0, 0],
      expectedFile: [0, 0, 0]
    },
    {
      name: 'cached ref=P + list latest=session_B + show cancelled -> A+C fails closed 0/0/0',
      cachedLinkB: {
        kind: 'dispatch',
        ref: 'P',
        state: 'working',
        agent: 'codex',
        title: sharedTitle
      },
      listLinksB: [
        {
          kind: 'dispatch',
          ref: 'ctx_20',
          latest: 'session_B',
          state: 'working',
          agent: 'codex',
          title: sharedTitle
        }
      ],
      closeStatus: 'cancelled',
      includeC: true,
      exactA: false,
      expectedBranch: [0, 0, 0],
      expectedFile: [0, 0, 0]
    },
    {
      name: 'cached ref=P,latest=session_B,worktreeId=wt20 -> A+C fails closed 0/0/0',
      cachedLinkB: {
        kind: 'dispatch',
        ref: 'P',
        latest: 'session_B',
        worktreeId: 'wt20',
        state: 'working',
        agent: 'codex',
        title: sharedTitle
      },
      listLinksB: [],
      closeStatus: 'done',
      includeC: true,
      exactA: false,
      expectedBranch: [0, 0, 0],
      expectedFile: [0, 0, 0]
    },
    {
      name: 'list latest=P + show done -> A+C fails closed 0/0/0',
      cachedLinkB: {
        kind: 'dispatch',
        ref: 'ctx_20',
        latest: 'P',
        state: 'working',
        agent: 'codex',
        title: sharedTitle
      },
      listLinksB: [
        {
          kind: 'dispatch',
          ref: 'ctx_20',
          latest: 'P',
          state: 'working',
          agent: 'codex',
          title: sharedTitle
        }
      ],
      closeStatus: 'done',
      includeC: true,
      exactA: false,
      expectedBranch: [0, 0, 0],
      expectedFile: [0, 0, 0]
    },
    {
      name: 'cached ref=P + wt20 carries explicit bot_item #10/uid10 ref + C -> dispatch branch 0/0/0, file 0/4/0',
      cachedLinkB: {
        kind: 'dispatch',
        ref: 'P',
        state: 'working',
        agent: 'codex',
        title: sharedTitle
      },
      listLinksB: [],
      closeStatus: 'done',
      includeC: true,
      exactA: false,
      withExplicitItem10Ref: true,
      expectedBranch: [0, 0, 0],
      expectedFile: [0, 4, 0]
    },
    {
      name: 'cached ref=P + exact latest=session_A on A + C -> A wins 0/5/0',
      cachedLinkB: {
        kind: 'dispatch',
        ref: 'P',
        state: 'working',
        agent: 'codex',
        title: sharedTitle
      },
      listLinksB: [],
      closeStatus: 'done',
      includeC: true,
      exactA: true,
      expectedBranch: [0, 5, 0],
      expectedFile: [0, 5, 0]
    },
    {
      name: 'show(A) activates new working dispatch while preShowWorktrees already switched P to session_A + C -> 0/0/0',
      cachedLinkB: {
        kind: 'dispatch',
        ref: 'P',
        state: 'working',
        agent: 'codex',
        title: sharedTitle
      },
      listLinksB: [
        { kind: 'dispatch', ref: 'P', state: 'working', agent: 'codex', title: sharedTitle }
      ],
      closeStatus: 'done',
      includeC: true,
      exactA: false,
      aAddedInShow: true,
      expectedBranch: [0, 0, 0],
      expectedFile: [0, 0, 0]
    },
    {
      name: 'cold start (no warmup) with list ref=P, ps already sees session_A + C -> 0/0/0 (never C!)',
      cachedLinkB: {
        kind: 'dispatch',
        ref: 'P',
        state: 'working',
        agent: 'codex',
        title: sharedTitle
      },
      listLinksB: [
        { kind: 'dispatch', ref: 'P', state: 'working', agent: 'codex', title: sharedTitle }
      ],
      closeStatus: 'done',
      includeC: true,
      exactA: false,
      skipWarmup: true,
      expectedBranch: [0, 0, 0],
      expectedFile: [0, 0, 0]
    }
  ]

  for (const v of variants) {
    const ws = mkdtempSync(join(tmpdir(), 'cognivein-r13-p1-'))
    try {
      execFileSync('git', ['init', '-b', 'main'], { cwd: ws, stdio: 'pipe' })
      execFileSync('git', ['config', 'user.email', 'r13@example.com'], { cwd: ws, stdio: 'pipe' })
      execFileSync('git', ['config', 'user.name', 'R13'], { cwd: ws, stdio: 'pipe' })
      writeFileSync(join(ws, 'README.md'), 'init\n')
      execFileSync('git', ['add', 'README.md'], { cwd: ws, stdio: 'pipe' })
      execFileSync('git', ['commit', '-m', 'init'], { cwd: ws, stdio: 'pipe' })
      let step: 'warmup' | 'handoff' | 'after' = v.skipWarmup ? 'handoff' : 'warmup'
      const linkA: LiveBotItemLink = {
        kind: 'dispatch',
        ref: 'ctx_10',
        ...(v.exactA ? { latest: 'session_A' } : {}),
        state: 'working',
        agent: 'codex',
        title: sharedTitle
      }
      const itemAInList: LiveBotItem = {
        number: 10,
        uid: 'uid10',
        title: 'Task A',
        status: 'in_progress',
        owner: { name: 'alpha' },
        version: 1,
        updatedAt: 2000,
        links: v.aAddedInShow ? [] : [linkA]
      }
      const itemAInShow: LiveBotItem = {
        ...itemAInList,
        version: v.aAddedInShow ? 2 : 1,
        links: [linkA]
      }
      const itemBWarmup: LiveBotItem = {
        number: 20,
        uid: 'uid20',
        title: 'Task B',
        status: 'in_progress',
        owner: { name: 'alpha' },
        version: 1,
        updatedAt: 1000,
        links: [v.cachedLinkB]
      }
      const bridge: BotBridge = {
        list: async () => [
          { name: 'alpha', agent: 'codex', purpose: 'test', chatsCount: 0, paused: false },
          { name: 'empty', agent: 'codex', purpose: 'test', chatsCount: 0, paused: false }
        ],
        chats: async () => [],
        send: async () => ({ messageId: 'm1' }),
        listActiveBots: async () => [
          { name: 'alpha', agent: 'codex', purpose: 'test', chatsCount: 0, paused: false },
          { name: 'empty', agent: 'codex', purpose: 'test', chatsCount: 0, paused: false }
        ],
        listBotItemsDetailed: async (botName) => {
          if (botName !== 'alpha') return { items: [], truncated: false }
          if (step === 'warmup') return { items: [itemBWarmup], truncated: false }
          if (step === 'handoff') {
            return {
              items: [
                itemAInList,
                {
                  number: 20,
                  uid: 'uid20',
                  title: 'Task B',
                  status: 'in_progress',
                  owner: { name: 'alpha' },
                  version: 2,
                  updatedAt: 2050,
                  links: v.listLinksB
                }
              ],
              truncated: false
            }
          }
          return { items: [itemAInShow], truncated: false }
        },
        showBotItem: async (num) => {
          if (num === 20) {
            if (step === 'warmup') return itemBWarmup
            return {
              number: 20,
              uid: 'uid20',
              title: 'Task B',
              status: v.closeStatus,
              owner: { name: 'alpha' },
              version: 3,
              updatedAt: 2100,
              links: []
            }
          }
          return itemAInShow
        },
        listLiveWorktreesDetailed: async () => {
          if (step === 'warmup') {
            return { worktrees: [wtB], truncated: false, partial: false }
          }
          const wtA = makeWtA(v.withExplicitItem10Ref === true)
          return {
            worktrees: v.includeC ? [wtA, wtC] : [wtA],
            truncated: false,
            partial: false
          }
        }
      }

      const w = await mountLiveWorker(ws, bridge)
      try {
        if (!v.skipWarmup) {
          await w.request('cognivein.refreshLiveMissions', { force: true })
          const openB = await w.request('cognivein.sandbox.openInEditor', {
            sandboxId: 'live_item_20'
          })
          assert.equal(countMarkers(readFileSync(openB.filePath!, 'utf8'), bMarkers), 5)
          step = 'handoff'
        }

        // Normal (non-forced) refresh triggers handoff + closing show
        await w.request('cognivein.refreshLiveMissions', { force: false })
        const openA = await w.request('cognivein.sandbox.openInEditor', {
          sandboxId: 'live_item_10'
        })
        assert.equal(openA.opened, true, `${v.name}: openA error=${openA.error ?? ''}`)
        const fileText = readFileSync(openA.filePath!, 'utf8')
        const parsed = JSON.parse(fileText) as CogniVeinSandbox
        const dispatchBranch = parsed.branches.find((b) => b.id === 'b_item_10_d_ctx_10')
        assert.ok(dispatchBranch, `${v.name}: expected dispatch branch b_item_10_d_ctx_10`)
        const branchText = JSON.stringify(dispatchBranch)

        assert.deepEqual(
          [
            countMarkers(branchText, bMarkers),
            countMarkers(branchText, aMarkers),
            countMarkers(branchText, cMarkers)
          ],
          v.expectedBranch,
          `${v.name}: dispatch branch B/A/C mismatch`
        )
        assert.deepEqual(
          [
            countMarkers(fileText, bMarkers),
            countMarkers(fileText, aMarkers),
            countMarkers(fileText, cMarkers)
          ],
          v.expectedFile,
          `${v.name}: mirror file B/A/C mismatch`
        )

        // Subsequent force refresh after B is gone must remain identical
        step = 'after'
        await w.request('cognivein.refreshLiveMissions', { force: true })
        const openA2 = await w.request('cognivein.sandbox.openInEditor', {
          sandboxId: 'live_item_10'
        })
        const fileText2 = readFileSync(openA2.filePath!, 'utf8')
        const parsed2 = JSON.parse(fileText2) as CogniVeinSandbox
        const branchText2 = JSON.stringify(
          parsed2.branches.find((b) => b.id === 'b_item_10_d_ctx_10')
        )
        assert.deepEqual(
          [
            countMarkers(branchText2, bMarkers),
            countMarkers(branchText2, aMarkers),
            countMarkers(branchText2, cMarkers)
          ],
          v.expectedBranch,
          `${v.name} (after re-force): dispatch branch B/A/C mismatch`
        )
      } finally {
        await w.deactivate()
      }
    } finally {
      rmSync(ws, { recursive: true, force: true })
    }
  }
})

test('Round-13 P2: opening a verified UID target NEVER overwrites protected identityConflict/identityUnverified live mirrors in place (main repo + linked worktree, open succeed & reject)', async () => {
  const initRepo = (prefix: string) => {
    const dir = mkdtempSync(join(tmpdir(), prefix))
    execFileSync('git', ['init', '-b', 'main'], { cwd: dir, stdio: 'pipe' })
    execFileSync('git', ['config', 'user.email', 'r13@example.com'], { cwd: dir, stdio: 'pipe' })
    execFileSync('git', ['config', 'user.name', 'R13'], { cwd: dir, stdio: 'pipe' })
    writeFileSync(join(dir, 'README.md'), 'init\n')
    execFileSync('git', ['add', 'README.md'], { cwd: dir, stdio: 'pipe' })
    execFileSync('git', ['commit', '-m', 'init'], { cwd: dir, stdio: 'pipe' })
    return dir
  }

  const setupWorkspace = (repoKind: 'main' | 'linked', tag: string) => {
    const mainRepo = initRepo(`cognivein-r13-p2-${tag}-${repoKind}-`)
    if (repoKind === 'main') {
      return {
        wsDir: mainRepo,
        cleanup: () => rmSync(mainRepo, { recursive: true, force: true })
      }
    }
    const wtParent = mkdtempSync(join(tmpdir(), `cognivein-r13-p2-wt-${tag}-`))
    const linkedWt = join(wtParent, 'linked')
    execFileSync('git', ['worktree', 'add', '-b', 'wt-r13', linkedWt], {
      cwd: mainRepo,
      stdio: 'pipe'
    })
    return {
      wsDir: linkedWt,
      cleanup: () => {
        rmSync(wtParent, { recursive: true, force: true })
        rmSync(mainRepo, { recursive: true, force: true })
      }
    }
  }

  const mountForWs = async (
    wsPath: string,
    getItem: () => LiveBotItem,
    shouldRejectOpen: () => boolean
  ) => {
    const openedPaths: string[] = []
    const host = mockHost({
      capabilities: [
        'storage:own',
        'settings:own',
        'workspace:read',
        'workspace:write',
        'agent:read',
        'notifications:show'
      ],
      results: {
        'workspace.readContext': {
          workspaceId: 'ws_r13_p2',
          displayName: 'r13-p2',
          branch: 'main',
          terminals: []
        },
        'workspace.list': {
          workspaces: [
            {
              id: 'ws_r13_p2',
              name: 'r13-p2',
              kind: 'worktree',
              branch: 'main',
              path: wsPath,
              hostId: 'local'
            }
          ],
          truncated: false
        },
        'editor.open': (input: unknown) => {
          const relPath = String((input as { path?: string })?.path ?? '')
          openedPaths.push(relPath)
          if (shouldRejectOpen()) {
            throw new Error('host refused editor.open')
          }
          return { opened: true }
        },
        'statusBar.update': { ok: true },
        'notifications.show': { delivered: true }
      }
    })
    const bridge: BotBridge = {
      list: async () => [
        { name: 'neon4', agent: 'codex', purpose: 'test', chatsCount: 0, paused: false }
      ],
      chats: async () => [],
      send: async () => ({ messageId: 'm1' }),
      listActiveBots: async () => [
        { name: 'neon4', agent: 'codex', purpose: 'test', chatsCount: 0, paused: false }
      ],
      listBotItemsDetailed: async () => ({ items: [getItem()], truncated: false }),
      showBotItem: async () => getItem(),
      listLiveWorktreesDetailed: async () => ({ worktrees: [], truncated: false, partial: false })
    }
    const w = await mountWorker(
      {
        default: (loft) =>
          registerWorker(loft, bridge, writeSnapshot, undefined, {
            disableInitialAutoRefresh: true,
            cooldownMs: 0
          })
      },
      { host, commands, events }
    )
    return { w, openedPaths }
  }

  for (const repoKind of ['main', 'linked'] as const) {
    for (const rejectOnFinalOpen of [false, true] as const) {
      // Row 1: U1 -> UID-less (1st fallback unverifiedExpectedUid=U1) -> U2
      {
        const env = setupWorkspace(repoKind, 'row1')
        try {
          let curItem: LiveBotItem = {
            number: 77,
            uid: 'U1',
            title: 'Item 77 U1',
            status: 'in_progress',
            owner: { name: 'neon4' }
          }
          let rejectOpen = false
          const { w } = await mountForWs(
            env.wsDir,
            () => curItem,
            () => rejectOpen
          )
          try {
            await w.request('cognivein.refreshLiveMissions', { force: true })
            const openU1 = await w.request('cognivein.sandbox.openInEditor', {
              sandboxId: 'live_item_77'
            })
            assert.equal(openU1.opened, true, `openU1 error=${openU1.error ?? ''}`)

            curItem = {
              number: 77,
              title: 'Item 77 UID-less',
              status: 'in_progress',
              owner: { name: 'neon4' }
            }
            await w.request('cognivein.refreshLiveMissions', { force: true })
            const openUnv = await w.request('cognivein.sandbox.openInEditor', {
              sandboxId: 'live_item_77'
            })
            assert.equal(openUnv.opened, true)
            assert.notEqual(openUnv.filePath, openU1.filePath)
            const lockedPath = openUnv.filePath!
            const lockedBytesBefore = readFileSync(lockedPath, 'utf8')
            const lockedParsedBefore = JSON.parse(lockedBytesBefore) as CogniVeinSandbox
            assert.equal(lockedParsedBefore.liveMission?.identityUnverified, true)
            assert.equal(lockedParsedBefore.liveMission?.unverifiedExpectedUid, 'U1')

            curItem = {
              number: 77,
              uid: 'U2',
              title: 'Item 77 U2',
              status: 'in_progress',
              owner: { name: 'neon4' }
            }
            await w.request('cognivein.refreshLiveMissions', { force: true })
            rejectOpen = rejectOnFinalOpen
            const openU2 = await w.request('cognivein.sandbox.openInEditor', {
              sandboxId: 'live_item_77'
            })
            assert.equal(openU2.opened, !rejectOnFinalOpen)
            assert.notEqual(
              openU2.filePath,
              lockedPath,
              `Row 1 (${repoKind}, reject=${rejectOnFinalOpen}): U2 MUST open a separate path, never the locked 1st fallback`
            )
            assert.notEqual(openU2.filePath, openU1.filePath)
            assert.equal(
              readFileSync(lockedPath, 'utf8'),
              lockedBytesBefore,
              `Row 1 (${repoKind}, reject=${rejectOnFinalOpen}): locked 1st fallback MUST stay 100% byte-identical`
            )
            const u2Parsed = JSON.parse(readFileSync(openU2.filePath!, 'utf8')) as CogniVeinSandbox
            assert.equal(u2Parsed.liveMission?.itemUid, 'U2')
          } finally {
            await w.deactivate()
          }
        } finally {
          env.cleanup()
        }
      }

      // Row 2: U2, U1 -> UID-less conflict (2nd fallback) -> U3
      {
        const env = setupWorkspace(repoKind, 'row2')
        try {
          let curItem: LiveBotItem = {
            number: 77,
            uid: 'U2',
            title: 'Item 77 U2',
            status: 'in_progress',
            owner: { name: 'neon4' }
          }
          let rejectOpen = false
          const { w } = await mountForWs(
            env.wsDir,
            () => curItem,
            () => rejectOpen
          )
          try {
            await w.request('cognivein.refreshLiveMissions', { force: true })
            const openU2 = await w.request('cognivein.sandbox.openInEditor', {
              sandboxId: 'live_item_77'
            })
            assert.equal(openU2.opened, true)

            curItem = {
              number: 77,
              uid: 'U1',
              title: 'Item 77 U1',
              status: 'in_progress',
              owner: { name: 'neon4' }
            }
            await w.request('cognivein.refreshLiveMissions', { force: true })
            const openU1 = await w.request('cognivein.sandbox.openInEditor', {
              sandboxId: 'live_item_77'
            })
            assert.equal(openU1.opened, true, `openU1 error=${openU1.error ?? ''}`)

            curItem = {
              number: 77,
              title: 'Item 77 conflict',
              status: 'in_progress',
              owner: { name: 'neon4' }
            }
            await w.request('cognivein.refreshLiveMissions', { force: true })
            const openConflict = await w.request('cognivein.sandbox.openInEditor', {
              sandboxId: 'live_item_77'
            })
            assert.equal(openConflict.opened, true)
            const conflictPath = openConflict.filePath!
            const conflictBytesBefore = readFileSync(conflictPath, 'utf8')
            const conflictDoc = JSON.parse(conflictBytesBefore) as CogniVeinSandbox
            assert.equal(conflictDoc.liveMission?.identityConflict, true)
            assert.equal(conflictDoc.liveMission?.identityUnverified, true)

            curItem = {
              number: 77,
              uid: 'U3',
              title: 'Item 77 U3',
              status: 'in_progress',
              owner: { name: 'neon4' }
            }
            await w.request('cognivein.refreshLiveMissions', { force: true })
            rejectOpen = rejectOnFinalOpen
            const openU3 = await w.request('cognivein.sandbox.openInEditor', {
              sandboxId: 'live_item_77'
            })
            assert.equal(openU3.opened, !rejectOnFinalOpen)
            assert.notEqual(openU3.filePath, conflictPath)
            assert.notEqual(openU3.filePath, openU2.filePath)
            assert.notEqual(openU3.filePath, openU1.filePath)
            assert.equal(
              readFileSync(conflictPath, 'utf8'),
              conflictBytesBefore,
              `Row 2 (${repoKind}, reject=${rejectOnFinalOpen}): conflict 2nd fallback MUST stay 100% byte-identical`
            )
            const u3Doc = JSON.parse(readFileSync(openU3.filePath!, 'utf8')) as CogniVeinSandbox
            assert.equal(u3Doc.liveMission?.itemUid, 'U3')
          } finally {
            await w.deactivate()
          }
        } finally {
          env.cleanup()
        }
      }

      // Row 3: Legacy root U2, U1 (committed) -> upgrade new-dir primary conflict file -> U2
      {
        const env = setupWorkspace(repoKind, 'row3')
        try {
          const makeLegacyMirror = (uid: string): CogniVeinSandbox => ({
            ...createSandbox({ title: `#77 · Legacy ${uid}`, goal: uid }),
            id: 'live_item_77',
            liveMission: {
              readonly: true,
              itemNumber: 77,
              itemUid: uid,
              ownerBot: 'neon4',
              itemStatus: 'in_progress',
              activeWorkersCount: 0,
              totalWorkersCount: 0,
              syncedAt: 1000,
              source: 'agent-loft-live'
            }
          })
          writeFileSync(
            join(env.wsDir, 'cognivein-live_item_77.cognivein.json'),
            JSON.stringify(makeLegacyMirror('U2'), null, 2) + '\n'
          )
          writeFileSync(
            join(env.wsDir, 'cognivein-live-mirror-77.cognivein.json'),
            JSON.stringify(makeLegacyMirror('U1'), null, 2) + '\n'
          )
          execFileSync(
            'git',
            [
              'add',
              'cognivein-live_item_77.cognivein.json',
              'cognivein-live-mirror-77.cognivein.json'
            ],
            { cwd: env.wsDir, stdio: 'pipe' }
          )
          execFileSync('git', ['commit', '-m', 'add legacy root mirrors'], {
            cwd: env.wsDir,
            stdio: 'pipe'
          })

          let curItem: LiveBotItem = {
            number: 77,
            title: 'Item 77 UID-less after upgrade',
            status: 'in_progress',
            owner: { name: 'neon4' }
          }
          let rejectOpen = false
          const { w } = await mountForWs(
            env.wsDir,
            () => curItem,
            () => rejectOpen
          )
          try {
            await w.request('cognivein.refreshLiveMissions', { force: true })
            const openConflict = await w.request('cognivein.sandbox.openInEditor', {
              sandboxId: 'live_item_77'
            })
            assert.equal(openConflict.opened, true)
            const primaryConflictPath = openConflict.filePath!
            const primaryConflictBytesBefore = readFileSync(primaryConflictPath, 'utf8')
            const primaryConflictDoc = JSON.parse(primaryConflictBytesBefore) as CogniVeinSandbox
            assert.equal(primaryConflictDoc.liveMission?.identityConflict, true)
            assert.equal(primaryConflictDoc.liveMission?.identityUnverified, true)

            curItem = {
              number: 77,
              uid: 'U2',
              title: 'Item 77 recovered U2',
              status: 'in_progress',
              owner: { name: 'neon4' }
            }
            await w.request('cognivein.refreshLiveMissions', { force: true })
            rejectOpen = rejectOnFinalOpen
            const openU2 = await w.request('cognivein.sandbox.openInEditor', {
              sandboxId: 'live_item_77'
            })
            assert.equal(openU2.opened, !rejectOnFinalOpen)
            assert.notEqual(
              openU2.filePath,
              primaryConflictPath,
              `Row 3 (${repoKind}, reject=${rejectOnFinalOpen}): recovered U2 MUST NOT overwrite new-dir primary conflict file`
            )
            assert.equal(
              readFileSync(primaryConflictPath, 'utf8'),
              primaryConflictBytesBefore,
              `Row 3 (${repoKind}, reject=${rejectOnFinalOpen}): primary conflict file MUST stay 100% byte-identical`
            )
            const u2Doc = JSON.parse(readFileSync(openU2.filePath!, 'utf8')) as CogniVeinSandbox
            assert.equal(u2Doc.liveMission?.itemUid, 'U2')
          } finally {
            await w.deactivate()
          }
        } finally {
          env.cleanup()
        }
      }
    }
  }

  // Legacy compatibility control: plain UID-less mirror (no identityConflict/identityUnverified/unverifiedExpectedUid) stays reusable in place
  {
    const dir = mkdtempSync(join(tmpdir(), 'cognivein-r13-p2-legacy-plain-'))
    try {
      const plainMirror: CogniVeinSandbox = {
        ...createSandbox({ title: '#77 · Plain Legacy', goal: 'plain' }),
        id: 'live_item_77',
        liveMission: {
          readonly: true,
          itemNumber: 77,
          ownerBot: 'neon4',
          itemStatus: 'in_progress',
          activeWorkersCount: 0,
          totalWorkersCount: 0,
          syncedAt: 1000,
          source: 'agent-loft-live'
        }
      }
      const primaryPath = join(dir, 'cognivein-live_item_77.cognivein.json')
      writeFileSync(primaryPath, JSON.stringify(plainMirror, null, 2) + '\n')

      const nextU1: CogniVeinSandbox = {
        ...plainMirror,
        title: '#77 · Upgraded U1',
        liveMission: {
          ...plainMirror.liveMission!,
          itemUid: 'U1',
          syncedAt: 2000
        }
      }
      const writtenPath = await writeSnapshot(
        dir,
        'cognivein-live_item_77',
        '.cognivein.json',
        () => JSON.stringify(nextU1, null, 2) + '\n',
        undefined,
        { overwriteLiveMirror: true }
      )
      assert.equal(
        writtenPath,
        primaryPath,
        'Plain legacy UID-less mirror without protection flags MUST remain reusable in place'
      )
      const parsed = JSON.parse(readFileSync(primaryPath, 'utf8')) as CogniVeinSandbox
      assert.equal(parsed.liveMission?.itemUid, 'U1')
    } finally {
      rmSync(dir, { recursive: true, force: true })
    }
  }
})

test('Round-14 Final Closeout: B0->B pane_B matrix (normal & forced), strengthened linkedItems proof, and pane-reuse positive/negative controls', async () => {
  const sharedTitle = 'Review repository build and release status'
  const b0Markers = ['PROMPT_200', 'ANSWER_200', 'TOOL_200', 'INPUT_200', 'branch-200']
  const bMarkers = ['PROMPT_20', 'ANSWER_20', 'TOOL_20', 'INPUT_20', 'branch-20']
  const aMarkers = ['PROMPT_10', 'ANSWER_10', 'TOOL_10', 'INPUT_10', 'branch-10']
  const cMarkers = ['PROMPT_30', 'ANSWER_30', 'TOOL_30', 'INPUT_30', 'branch-30']
  const countMarkers = (text: string, markers: string[]) =>
    markers.filter((m) => text.includes(m)).length

  const initGitWs = (prefix: string) => {
    const ws = mkdtempSync(join(tmpdir(), prefix))
    execFileSync('git', ['init', '-b', 'main'], { cwd: ws, stdio: 'pipe' })
    execFileSync('git', ['config', 'user.email', 'r14@example.com'], { cwd: ws, stdio: 'pipe' })
    execFileSync('git', ['config', 'user.name', 'R14'], { cwd: ws, stdio: 'pipe' })
    writeFileSync(join(ws, 'README.md'), 'init\n')
    execFileSync('git', ['add', 'README.md'], { cwd: ws, stdio: 'pipe' })
    execFileSync('git', ['commit', '-m', 'init'], { cwd: ws, stdio: 'pipe' })
    return ws
  }

  const mountLiveWorker = async (wsPath: string, bridgeArg: BotBridge) => {
    const host = mockHost({
      capabilities: [
        'storage:own',
        'settings:own',
        'workspace:read',
        'workspace:write',
        'agent:read',
        'notifications:show'
      ],
      results: {
        'workspace.readContext': {
          workspaceId: 'ws_r14',
          displayName: 'r14-closeout',
          branch: 'main',
          terminals: []
        },
        'workspace.list': {
          workspaces: [
            {
              id: 'ws_r14',
              name: 'r14-closeout',
              kind: 'worktree',
              branch: 'main',
              path: wsPath,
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
    return mountWorker(
      {
        default: (loft) =>
          registerWorker(loft, bridgeArg, writeSnapshot, undefined, {
            disableInitialAutoRefresh: true,
            cooldownMs: 0
          })
      },
      { host, commands, events }
    )
  }

  const makeAgent = (
    suffix: string,
    loftSessionId: string,
    paneKey: string,
    updatedAt: number
  ) => ({
    agentType: 'codex',
    state: 'working',
    loftSessionId,
    paneKey,
    taskTitle: sharedTitle,
    prompt: `PROMPT_${suffix}`,
    lastAssistantMessage: `ANSWER_${suffix}`,
    toolName: `TOOL_${suffix}`,
    toolInput: `INPUT_${suffix}`,
    updatedAt
  })

  const makeWt = (
    worktreeId: string,
    suffix: string,
    loftSessionId: string,
    paneKey: string,
    updatedAt: number,
    linkedItemRefs?: LiveWorktreeInfo['linkedItemRefs']
  ): LiveWorktreeInfo => ({
    worktreeId,
    hostId: 'local',
    bot: 'alpha',
    branch: `branch-${suffix}`,
    linkedItems: [],
    ...(linkedItemRefs ? { linkedItemRefs } : {}),
    agents: [makeAgent(suffix, loftSessionId, paneKey, updatedAt)]
  })

  // 1. Round-13 B0 -> B pane_B matrix: ALL 6 combinations (ref=pane_B & latest=pane_B x done/canceled/cancelled)
  // tested under BOTH { force: false } normal refresh AND { force: true } forced refresh,
  // plus subsequent forced refresh while session_B lingers (all 0/0/0), then exact session_A (0/5/0)!
  for (const keyMode of ['ref-pane', 'latest-pane'] as const) {
    for (const closeStatus of ['done', 'canceled', 'cancelled'] as const) {
      for (const forceMode of [false, true] as const) {
        const ws = initGitWs(`cognivein-r14-b0b-${keyMode}-${closeStatus}-${forceMode}-`)
        try {
          let phase: 'warmup' | 'handoff' | 'linger' | 'exact_a' = 'warmup'
          const itemA: LiveBotItem = {
            number: 10,
            uid: 'uid10',
            title: 'Task A',
            status: 'in_progress',
            owner: { name: 'alpha' },
            version: 1,
            updatedAt: 2000,
            links: [
              {
                kind: 'dispatch',
                ref: 'ctx_10',
                latest: 'session_A',
                state: 'working',
                agent: 'codex',
                title: sharedTitle
              }
            ]
          }
          const bHandoffLink: LiveBotItemLink =
            keyMode === 'ref-pane'
              ? {
                  kind: 'dispatch',
                  ref: 'pane_B',
                  state: 'working',
                  agent: 'codex',
                  title: sharedTitle
                }
              : {
                  kind: 'dispatch',
                  ref: 'ctx_20',
                  latest: 'pane_B',
                  state: 'working',
                  agent: 'codex',
                  title: sharedTitle
                }

          const bridge: BotBridge = {
            list: async () => [
              { name: 'alpha', agent: 'codex', purpose: 'test', chatsCount: 0, paused: false }
            ],
            chats: async () => [],
            send: async () => ({ messageId: 'm1' }),
            listActiveBots: async () => [
              { name: 'alpha', agent: 'codex', purpose: 'test', chatsCount: 0, paused: false }
            ],
            listBotItemsDetailed: async () => {
              if (phase === 'warmup') {
                return {
                  items: [
                    {
                      number: 20,
                      uid: 'uid20',
                      title: 'Task B',
                      status: 'in_progress',
                      owner: { name: 'alpha' },
                      version: 1,
                      updatedAt: 1000,
                      links: [
                        {
                          kind: 'dispatch',
                          ref: 'ctx_20',
                          latest: 'session_B0',
                          state: 'working',
                          agent: 'codex',
                          title: sharedTitle
                        }
                      ]
                    }
                  ],
                  truncated: false
                }
              }
              if (phase === 'handoff') {
                return {
                  items: [
                    itemA,
                    {
                      number: 20,
                      uid: 'uid20',
                      title: 'Task B',
                      status: 'in_progress',
                      owner: { name: 'alpha' },
                      version: 2,
                      updatedAt: 2000,
                      links: [bHandoffLink]
                    }
                  ],
                  truncated: false
                }
              }
              return { items: [itemA], truncated: false }
            },
            showBotItem: async (num) => {
              if (num === 20) {
                if (phase === 'warmup') {
                  return {
                    number: 20,
                    uid: 'uid20',
                    title: 'Task B',
                    status: 'in_progress',
                    owner: { name: 'alpha' },
                    version: 1,
                    updatedAt: 1000,
                    links: [
                      {
                        kind: 'dispatch',
                        ref: 'ctx_20',
                        latest: 'session_B0',
                        state: 'working',
                        agent: 'codex',
                        title: sharedTitle
                      }
                    ]
                  }
                }
                return {
                  number: 20,
                  uid: 'uid20',
                  title: 'Task B',
                  status: closeStatus,
                  owner: { name: 'alpha' },
                  version: 3,
                  updatedAt: 2200,
                  links: []
                }
              }
              return itemA
            },
            listLiveWorktreesDetailed: async () => {
              if (phase === 'warmup') {
                return {
                  worktrees: [makeWt('wt20', '200', 'session_B0', 'pane_B', 1000)],
                  truncated: false,
                  partial: false
                }
              }
              if (phase === 'exact_a') {
                return {
                  worktrees: [makeWt('wt20', '10', 'session_A', 'pane_B', 3000)],
                  truncated: false,
                  partial: false
                }
              }
              return {
                worktrees: [makeWt('wt20', '20', 'session_B', 'pane_B', 2000)],
                truncated: false,
                partial: false
              }
            }
          }

          const w = await mountLiveWorker(ws, bridge)
          try {
            await w.request('cognivein.refreshLiveMissions', { force: true })
            const openB = await w.request('cognivein.sandbox.openInEditor', {
              sandboxId: 'live_item_20'
            })
            assert.equal(countMarkers(readFileSync(openB.filePath!, 'utf8'), b0Markers), 5)

            phase = 'handoff'
            await w.request('cognivein.refreshLiveMissions', { force: forceMode })
            const openA1 = await w.request('cognivein.sandbox.openInEditor', {
              sandboxId: 'live_item_10'
            })
            const text1 = readFileSync(openA1.filePath!, 'utf8')
            assert.deepEqual(
              [
                countMarkers(text1, bMarkers),
                countMarkers(text1, aMarkers),
                countMarkers(text1, cMarkers)
              ],
              [0, 0, 0],
              `B0->B ${keyMode}/${closeStatus}/force=${forceMode}: handoff MUST be 0/0/0`
            )

            phase = 'linger'
            await w.request('cognivein.refreshLiveMissions', { force: true })
            const openA2 = await w.request('cognivein.sandbox.openInEditor', {
              sandboxId: 'live_item_10'
            })
            const text2 = readFileSync(openA2.filePath!, 'utf8')
            assert.deepEqual(
              [
                countMarkers(text2, bMarkers),
                countMarkers(text2, aMarkers),
                countMarkers(text2, cMarkers)
              ],
              [0, 0, 0],
              `B0->B ${keyMode}/${closeStatus}/force=${forceMode}: lingering session_B MUST stay 0/0/0`
            )

            phase = 'exact_a'
            await w.request('cognivein.refreshLiveMissions', { force: true })
            const openA3 = await w.request('cognivein.sandbox.openInEditor', {
              sandboxId: 'live_item_10'
            })
            const text3 = readFileSync(openA3.filePath!, 'utf8')
            assert.deepEqual(
              [
                countMarkers(text3, bMarkers),
                countMarkers(text3, aMarkers),
                countMarkers(text3, cMarkers)
              ],
              [0, 5, 0],
              `B0->B ${keyMode}/${closeStatus}/force=${forceMode}: exact session_A MUST recover 0/5/0`
            )
          } finally {
            await w.deactivate()
          }
        } finally {
          rmSync(ws, { recursive: true, force: true })
        }
      }
    }
  }

  // 2. Round-13 strengthened case #4: 1st ps carries explicit Bot-Item #20/uid20 linkedItemRef on
  // session_B, show closes B & starts A's dispatch, 2nd ps and next refresh drop linkedItemRefs ->
  // session_B stays permanently excluded as B (0/0/0), then exact/new session_A gets 0/5/0!
  for (const forceMode of [false, true] as const) {
    const ws = initGitWs(`cognivein-r14-case4-${forceMode}-`)
    try {
      let phase: 'warmup' | 'handoff' | 'linger' | 'switched_a' = 'warmup'
      let handoffPsCalls = 0
      const itemAInList: LiveBotItem = {
        number: 10,
        uid: 'uid10',
        title: 'Task A',
        status: 'in_progress',
        owner: { name: 'alpha' },
        version: 1,
        updatedAt: 2000,
        links: []
      }
      const itemAInShow: LiveBotItem = {
        ...itemAInList,
        version: 2,
        updatedAt: 2100,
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
      const bridge: BotBridge = {
        list: async () => [
          { name: 'alpha', agent: 'codex', purpose: 'test', chatsCount: 0, paused: false }
        ],
        chats: async () => [],
        send: async () => ({ messageId: 'm1' }),
        listActiveBots: async () => [
          { name: 'alpha', agent: 'codex', purpose: 'test', chatsCount: 0, paused: false }
        ],
        listBotItemsDetailed: async () => {
          if (phase === 'warmup') {
            return {
              items: [
                {
                  number: 20,
                  uid: 'uid20',
                  title: 'Task B',
                  status: 'in_progress',
                  owner: { name: 'alpha' },
                  version: 1,
                  updatedAt: 1000,
                  links: [
                    {
                      kind: 'dispatch',
                      ref: 'ctx_20',
                      latest: 'session_B0',
                      state: 'working',
                      agent: 'codex',
                      title: sharedTitle
                    }
                  ]
                }
              ],
              truncated: false
            }
          }
          if (phase === 'handoff') {
            return {
              items: [
                itemAInList,
                {
                  number: 20,
                  uid: 'uid20',
                  title: 'Task B',
                  status: 'in_progress',
                  owner: { name: 'alpha' },
                  version: 2,
                  updatedAt: 2000,
                  links: [
                    {
                      kind: 'dispatch',
                      ref: 'ctx_20',
                      latest: 'pane_B',
                      state: 'working',
                      agent: 'codex',
                      title: sharedTitle
                    }
                  ]
                }
              ],
              truncated: false
            }
          }
          return { items: [itemAInShow], truncated: false }
        },
        showBotItem: async (num) => {
          if (num === 20) {
            if (phase === 'warmup') {
              return {
                number: 20,
                uid: 'uid20',
                title: 'Task B',
                status: 'in_progress',
                owner: { name: 'alpha' },
                version: 1,
                updatedAt: 1000,
                links: [
                  {
                    kind: 'dispatch',
                    ref: 'ctx_20',
                    latest: 'session_B0',
                    state: 'working',
                    agent: 'codex',
                    title: sharedTitle
                  }
                ]
              }
            }
            return {
              number: 20,
              uid: 'uid20',
              title: 'Task B',
              status: 'done',
              owner: { name: 'alpha' },
              version: 3,
              updatedAt: 2100,
              links: []
            }
          }
          return itemAInShow
        },
        listLiveWorktreesDetailed: async () => {
          if (phase === 'warmup') {
            return {
              worktrees: [makeWt('wt20', '200', 'session_B0', 'pane_B', 1000)],
              truncated: false,
              partial: false
            }
          }
          if (phase === 'handoff') {
            handoffPsCalls += 1
            if (handoffPsCalls === 1) {
              return {
                worktrees: [
                  makeWt('wt20', '20', 'session_B', 'pane_B', 1850, [
                    { provider: 'agent-loft', type: 'bot_item', number: 20, uid: 'uid20' }
                  ])
                ],
                truncated: false,
                partial: false
              }
            }
            return {
              worktrees: [makeWt('wt20', '20', 'session_B', 'pane_B', 1850)],
              truncated: false,
              partial: false
            }
          }
          if (phase === 'linger') {
            return {
              worktrees: [makeWt('wt20', '20', 'session_B', 'pane_B', 1850)],
              truncated: false,
              partial: false
            }
          }
          return {
            worktrees: [makeWt('wt20', '10', 'session_A', 'pane_B', 3000)],
            truncated: false,
            partial: false
          }
        }
      }

      const w = await mountLiveWorker(ws, bridge)
      try {
        await w.request('cognivein.refreshLiveMissions', { force: true })
        phase = 'handoff'
        await w.request('cognivein.refreshLiveMissions', { force: forceMode })
        assert.equal(handoffPsCalls, 2, 'show activating A MUST trigger 2nd post-show ps')

        const openA1 = await w.request('cognivein.sandbox.openInEditor', {
          sandboxId: 'live_item_10'
        })
        const text1 = readFileSync(openA1.filePath!, 'utf8')
        assert.deepEqual(
          [
            countMarkers(text1, bMarkers),
            countMarkers(text1, aMarkers),
            countMarkers(text1, cMarkers)
          ],
          [0, 0, 0],
          `Case #4 force=${forceMode}: 1st ps linkedItem #20/uid20 MUST keep 2nd ps session_B 0/0/0`
        )

        phase = 'linger'
        await w.request('cognivein.refreshLiveMissions', { force: true })
        const openA2 = await w.request('cognivein.sandbox.openInEditor', {
          sandboxId: 'live_item_10'
        })
        const text2 = readFileSync(openA2.filePath!, 'utf8')
        assert.deepEqual(
          [
            countMarkers(text2, bMarkers),
            countMarkers(text2, aMarkers),
            countMarkers(text2, cMarkers)
          ],
          [0, 0, 0],
          `Case #4 force=${forceMode}: next refresh without linkedItems MUST keep session_B 0/0/0`
        )

        phase = 'switched_a'
        await w.request('cognivein.refreshLiveMissions', { force: true })
        const openA3 = await w.request('cognivein.sandbox.openInEditor', {
          sandboxId: 'live_item_10'
        })
        const text3 = readFileSync(openA3.filePath!, 'utf8')
        assert.deepEqual(
          [
            countMarkers(text3, bMarkers),
            countMarkers(text3, aMarkers),
            countMarkers(text3, cMarkers)
          ],
          [0, 5, 0],
          `Case #4 force=${forceMode}: brand-new session_A on reused pane_B MUST pass solo 0/5/0`
        )
      } finally {
        await w.deactivate()
      }
    } finally {
      rmSync(ws, { recursive: true, force: true })
    }
  }

  // 3. Post-show ps handoff: 1st ps saw session_B on list-claimed pane_B, show closes B & activates
  // A, 2nd ps switches pane_B to brand-new session_A -> solo A passes 0/5/0, A+C ties 0/0/0!
  for (const includeC of [false, true] as const) {
    const ws = initGitWs(`cognivein-r14-postshow-switch-c${includeC}-`)
    try {
      let phase: 'warmup' | 'handoff' = 'warmup'
      let handoffPsCalls = 0
      const itemAInList: LiveBotItem = {
        number: 10,
        uid: 'uid10',
        title: 'Task A',
        status: 'in_progress',
        owner: { name: 'alpha' },
        version: 1,
        updatedAt: 2000,
        links: []
      }
      const itemAInShow: LiveBotItem = {
        ...itemAInList,
        version: 2,
        updatedAt: 2100,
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
      const bridge: BotBridge = {
        list: async () => [
          { name: 'alpha', agent: 'codex', purpose: 'test', chatsCount: 0, paused: false }
        ],
        chats: async () => [],
        send: async () => ({ messageId: 'm1' }),
        listActiveBots: async () => [
          { name: 'alpha', agent: 'codex', purpose: 'test', chatsCount: 0, paused: false }
        ],
        listBotItemsDetailed: async () => {
          if (phase === 'warmup') {
            return {
              items: [
                {
                  number: 20,
                  uid: 'uid20',
                  title: 'Task B',
                  status: 'in_progress',
                  owner: { name: 'alpha' },
                  version: 1,
                  updatedAt: 1000,
                  links: [
                    {
                      kind: 'dispatch',
                      ref: 'ctx_20',
                      latest: 'session_B0',
                      state: 'working',
                      agent: 'codex',
                      title: sharedTitle
                    }
                  ]
                }
              ],
              truncated: false
            }
          }
          return {
            items: [
              itemAInList,
              {
                number: 20,
                uid: 'uid20',
                title: 'Task B',
                status: 'in_progress',
                owner: { name: 'alpha' },
                version: 2,
                updatedAt: 2000,
                links: [
                  {
                    kind: 'dispatch',
                    ref: 'ctx_20',
                    latest: 'pane_B',
                    state: 'working',
                    agent: 'codex',
                    title: sharedTitle
                  }
                ]
              }
            ],
            truncated: false
          }
        },
        showBotItem: async (num) => {
          if (num === 20) {
            if (phase === 'warmup') {
              return {
                number: 20,
                uid: 'uid20',
                title: 'Task B',
                status: 'in_progress',
                owner: { name: 'alpha' },
                version: 1,
                updatedAt: 1000,
                links: [
                  {
                    kind: 'dispatch',
                    ref: 'ctx_20',
                    latest: 'session_B0',
                    state: 'working',
                    agent: 'codex',
                    title: sharedTitle
                  }
                ]
              }
            }
            return {
              number: 20,
              uid: 'uid20',
              title: 'Task B',
              status: 'done',
              owner: { name: 'alpha' },
              version: 3,
              updatedAt: 2100,
              links: []
            }
          }
          return itemAInShow
        },
        listLiveWorktreesDetailed: async () => {
          if (phase === 'warmup') {
            return {
              worktrees: [makeWt('wt20', '200', 'session_B0', 'pane_B', 1000)],
              truncated: false,
              partial: false
            }
          }
          handoffPsCalls += 1
          const wtC = makeWt('wt30', '30', 'session_C', 'pane_Q', 2200)
          if (handoffPsCalls === 1) {
            const wtB = makeWt('wt20', '20', 'session_B', 'pane_B', 1900)
            return { worktrees: includeC ? [wtB, wtC] : [wtB], truncated: false, partial: false }
          }
          const wtA = makeWt('wt20', '10', 'session_A', 'pane_B', 2300)
          return { worktrees: includeC ? [wtA, wtC] : [wtA], truncated: false, partial: false }
        }
      }

      const w = await mountLiveWorker(ws, bridge)
      try {
        await w.request('cognivein.refreshLiveMissions', { force: true })
        phase = 'handoff'
        await w.request('cognivein.refreshLiveMissions', { force: false })
        assert.equal(handoffPsCalls, 2)
        const openA = await w.request('cognivein.sandbox.openInEditor', {
          sandboxId: 'live_item_10'
        })
        const text = readFileSync(openA.filePath!, 'utf8')
        assert.deepEqual(
          [
            countMarkers(text, bMarkers),
            countMarkers(text, aMarkers),
            countMarkers(text, cMarkers)
          ],
          includeC ? [0, 0, 0] : [0, 5, 0],
          `Post-show switch includeC=${includeC}: expected ${includeC ? '0/0/0' : '0/5/0'}`
        )
      } finally {
        await w.deactivate()
      }
    } finally {
      rmSync(ws, { recursive: true, force: true })
    }
  }

  // 4. Side-by-side Round-12 pane-reuse controls:
  //    - Cache-only P (list links: [], omitted links, or B disappeared) + wt20/P switched to session_A:
  //      solo A -> 0/5/0, A+C -> 0/0/0
  //    - List-claimed P + wt20/P switched to session_A + C (including wt20 linked to #10/uid10):
  //      dispatch branch 0/0/0 (C NEVER wins!)
  type ControlCase = {
    name: string
    listMode: 'empty_links' | 'omitted_links' | 'disappeared' | 'list_claims_p'
    includeC: boolean
    withItem10Ref?: boolean
    expectedBranch: [number, number, number]
    expectedFile: [number, number, number]
  }
  const controls: ControlCase[] = [
    {
      name: 'cache-only P (list links: []) + solo A -> 0/5/0',
      listMode: 'empty_links',
      includeC: false,
      expectedBranch: [0, 5, 0],
      expectedFile: [0, 5, 0]
    },
    {
      name: 'cache-only P (list omitted links) + solo A -> 0/5/0',
      listMode: 'omitted_links',
      includeC: false,
      expectedBranch: [0, 5, 0],
      expectedFile: [0, 5, 0]
    },
    {
      name: 'cache-only P (B disappeared from list) + solo A -> 0/5/0',
      listMode: 'disappeared',
      includeC: false,
      expectedBranch: [0, 5, 0],
      expectedFile: [0, 5, 0]
    },
    {
      name: 'cache-only P (list links: []) + A+C -> 0/0/0',
      listMode: 'empty_links',
      includeC: true,
      expectedBranch: [0, 0, 0],
      expectedFile: [0, 0, 0]
    },
    {
      name: 'list-claimed P + wt20/P switched + C -> dispatch branch 0/0/0',
      listMode: 'list_claims_p',
      includeC: true,
      expectedBranch: [0, 0, 0],
      expectedFile: [0, 0, 0]
    },
    {
      name: 'list-claimed P + wt20 linked to #10/uid10 + C -> dispatch branch 0/0/0, file 0/4/0',
      listMode: 'list_claims_p',
      includeC: true,
      withItem10Ref: true,
      expectedBranch: [0, 0, 0],
      expectedFile: [0, 4, 0]
    }
  ]
  for (const ctrl of controls) {
    const ws = initGitWs('cognivein-r14-ctrl-')
    try {
      let phase: 'warmup' | 'handoff' = 'warmup'
      const itemA: LiveBotItem = {
        number: 10,
        uid: 'uid10',
        title: 'Task A',
        status: 'in_progress',
        owner: { name: 'alpha' },
        version: 1,
        updatedAt: 2000,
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
      const itemBWarmup: LiveBotItem = {
        number: 20,
        uid: 'uid20',
        title: 'Task B',
        status: 'in_progress',
        owner: { name: 'alpha' },
        version: 1,
        updatedAt: 1000,
        links: [
          {
            kind: 'dispatch',
            ref: 'P',
            state: 'working',
            agent: 'codex',
            title: sharedTitle
          }
        ]
      }
      const bridge: BotBridge = {
        list: async () => [
          { name: 'alpha', agent: 'codex', purpose: 'test', chatsCount: 0, paused: false }
        ],
        chats: async () => [],
        send: async () => ({ messageId: 'm1' }),
        listActiveBots: async () => [
          { name: 'alpha', agent: 'codex', purpose: 'test', chatsCount: 0, paused: false }
        ],
        listBotItemsDetailed: async () => {
          if (phase === 'warmup') return { items: [itemBWarmup], truncated: false }
          if (ctrl.listMode === 'disappeared') return { items: [itemA], truncated: false }
          const itemBHandoff: LiveBotItem = {
            number: 20,
            uid: 'uid20',
            title: 'Task B',
            status: 'in_progress',
            owner: { name: 'alpha' },
            version: 2,
            updatedAt: 2050,
            ...(ctrl.listMode === 'empty_links'
              ? { links: [] }
              : ctrl.listMode === 'list_claims_p'
                ? {
                    links: [
                      {
                        kind: 'dispatch',
                        ref: 'P',
                        state: 'working',
                        agent: 'codex',
                        title: sharedTitle
                      }
                    ]
                  }
                : {})
          }
          return { items: [itemA, itemBHandoff], truncated: false }
        },
        showBotItem: async (num) => {
          if (num === 20) {
            if (phase === 'warmup') return itemBWarmup
            return {
              number: 20,
              uid: 'uid20',
              title: 'Task B',
              status: 'done',
              owner: { name: 'alpha' },
              version: 3,
              updatedAt: 2100,
              links: []
            }
          }
          return itemA
        },
        listLiveWorktreesDetailed: async () => {
          if (phase === 'warmup') {
            return {
              worktrees: [makeWt('wt20', '20', 'session_B', 'P', 1000)],
              truncated: false,
              partial: false
            }
          }
          const wtA = makeWt(
            'wt20',
            '10',
            'session_A',
            'P',
            2000,
            ctrl.withItem10Ref
              ? [{ provider: 'agent-loft', type: 'bot_item', number: 10, uid: 'uid10' }]
              : undefined
          )
          const wtC = makeWt('wt30', '30', 'session_C', 'Q', 2100)
          return {
            worktrees: ctrl.includeC ? [wtA, wtC] : [wtA],
            truncated: false,
            partial: false
          }
        }
      }

      const w = await mountLiveWorker(ws, bridge)
      try {
        await w.request('cognivein.refreshLiveMissions', { force: true })
        phase = 'handoff'
        await w.request('cognivein.refreshLiveMissions', { force: false })
        const openA = await w.request('cognivein.sandbox.openInEditor', {
          sandboxId: 'live_item_10'
        })
        const fileText = readFileSync(openA.filePath!, 'utf8')
        const parsed = JSON.parse(fileText) as CogniVeinSandbox
        const branchText = JSON.stringify(
          parsed.branches.find((b) => b.id === 'b_item_10_d_ctx_10')
        )
        assert.deepEqual(
          [
            countMarkers(branchText, bMarkers),
            countMarkers(branchText, aMarkers),
            countMarkers(branchText, cMarkers)
          ],
          ctrl.expectedBranch,
          `${ctrl.name}: dispatch branch mismatch`
        )
        assert.deepEqual(
          [
            countMarkers(fileText, bMarkers),
            countMarkers(fileText, aMarkers),
            countMarkers(fileText, cMarkers)
          ],
          ctrl.expectedFile,
          `${ctrl.name}: file mismatch`
        )
      } finally {
        await w.deactivate()
      }
    } finally {
      rmSync(ws, { recursive: true, force: true })
    }
  }
})

test('Round-15 Final Closeout: post-show closed-item attribution & ambiguous-pane guard (all 5 rows x normal/forced x ref/latest x done/canceled/cancelled)', async () => {
  const sharedTitle = 'Review repository build and release status'
  const b0Markers = ['PROMPT_200', 'ANSWER_200', 'TOOL_200', 'INPUT_200', 'branch-200']
  const bMarkers = ['PROMPT_20', 'ANSWER_20', 'TOOL_20', 'INPUT_20', 'branch-20']
  const aMarkers = ['PROMPT_10', 'ANSWER_10', 'TOOL_10', 'INPUT_10', 'branch-10']
  const cMarkers = ['PROMPT_30', 'ANSWER_30', 'TOOL_30', 'INPUT_30', 'branch-30']
  const countMarkers = (text: string, markers: string[]) =>
    markers.filter((m) => text.includes(m)).length

  const initGitWs = (prefix: string) => {
    const ws = mkdtempSync(join(tmpdir(), prefix))
    execFileSync('git', ['init', '-b', 'main'], { cwd: ws, stdio: 'pipe' })
    execFileSync('git', ['config', 'user.email', 'r15@example.com'], { cwd: ws, stdio: 'pipe' })
    execFileSync('git', ['config', 'user.name', 'R15'], { cwd: ws, stdio: 'pipe' })
    writeFileSync(join(ws, 'README.md'), 'init\n')
    execFileSync('git', ['add', 'README.md'], { cwd: ws, stdio: 'pipe' })
    execFileSync('git', ['commit', '-m', 'init'], { cwd: ws, stdio: 'pipe' })
    return ws
  }

  const resetLiveMirrors = (wsPath: string) => {
    rmSync(join(wsPath, '.git', 'cognivein-live'), { recursive: true, force: true })
  }

  const mountLiveWorker = async (wsPath: string, bridgeArg: BotBridge) => {
    const host = mockHost({
      capabilities: [
        'storage:own',
        'settings:own',
        'workspace:read',
        'workspace:write',
        'agent:read',
        'notifications:show'
      ],
      results: {
        'workspace.readContext': {
          workspaceId: 'ws_r15',
          displayName: 'r15-closeout',
          branch: 'main',
          terminals: []
        },
        'workspace.list': {
          workspaces: [
            {
              id: 'ws_r15',
              name: 'r15-closeout',
              kind: 'worktree',
              branch: 'main',
              path: wsPath,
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
    return mountWorker(
      {
        default: (loft) =>
          registerWorker(loft, bridgeArg, writeSnapshot, undefined, {
            disableInitialAutoRefresh: true,
            cooldownMs: 0
          })
      },
      { host, commands, events }
    )
  }

  const makeWt = (
    worktreeId: string,
    suffix: string,
    loftSessionId: string,
    paneKey: string,
    updatedAt: number,
    linkedItemRefs?: LiveWorktreeInfo['linkedItemRefs']
  ): LiveWorktreeInfo => ({
    worktreeId,
    hostId: 'local',
    bot: 'alpha',
    branch: `branch-${suffix}`,
    linkedItems: [],
    ...(linkedItemRefs ? { linkedItemRefs } : {}),
    agents: [
      {
        agentType: 'codex',
        state: 'working',
        loftSessionId,
        paneKey,
        taskTitle: sharedTitle,
        prompt: `PROMPT_${suffix}`,
        lastAssistantMessage: `ANSWER_${suffix}`,
        toolName: `TOOL_${suffix}`,
        toolInput: `INPUT_${suffix}`,
        updatedAt
      }
    ]
  })

  const makePaneLink = (
    keyMode: 'ref-pane' | 'latest-pane',
    state: 'working' | 'completed'
  ): LiveBotItemLink =>
    keyMode === 'ref-pane'
      ? {
          kind: 'dispatch',
          ref: 'pane_B',
          state,
          agent: 'codex',
          title: sharedTitle
        }
      : {
          kind: 'dispatch',
          ref: 'ctx_20',
          latest: 'pane_B',
          state,
          agent: 'codex',
          title: sharedTitle
        }

  const makeWarmupB = (): LiveBotItem => ({
    number: 20,
    uid: 'uid20',
    title: 'Task B',
    status: 'in_progress',
    owner: { name: 'alpha' },
    version: 1,
    updatedAt: 1000,
    links: [
      {
        kind: 'dispatch',
        ref: 'ctx_20',
        latest: 'session_B0',
        state: 'working',
        agent: 'codex',
        title: sharedTitle
      }
    ]
  })

  const makeItemAList = (): LiveBotItem => ({
    number: 10,
    uid: 'uid10',
    title: 'Task A',
    status: 'in_progress',
    owner: { name: 'alpha' },
    version: 1,
    updatedAt: 2000,
    links: []
  })

  const makeItemAShow = (latest?: string): LiveBotItem => ({
    number: 10,
    uid: 'uid10',
    title: 'Task A',
    status: 'in_progress',
    owner: { name: 'alpha' },
    version: 2,
    updatedAt: 2100,
    links: [
      {
        kind: 'dispatch',
        ref: 'ctx_10',
        ...(latest ? { latest } : {}),
        state: 'working',
        agent: 'codex',
        title: sharedTitle
      }
    ]
  })

  const readCounts = async (
    w: Awaited<ReturnType<typeof mountLiveWorker>>
  ): Promise<[number, number, number]> => {
    const opened = await w.request('cognivein.sandbox.openInEditor', {
      sandboxId: 'live_item_10'
    })
    const text = readFileSync(opened.filePath!, 'utf8')
    return [
      countMarkers(text, bMarkers),
      countMarkers(text, aMarkers),
      countMarkers(text, cMarkers)
    ]
  }

  const ws = initGitWs('cognivein-r15-closeout-')
  try {
    // Row 1: B list links empty or omitted, ONLY closing show claims pane_B;
    // normal refresh skips 1st ps (handoffPsCalls === 1), post-show ps sees session_B ->
    // 0/0/0 both this round AND subsequent normal/forced refreshes; exact session_A recovers 0/5/0!
    for (const listMode of ['empty_links', 'omitted_links'] as const) {
      for (const keyMode of ['ref-pane', 'latest-pane'] as const) {
        for (const closeStatus of ['done', 'canceled', 'cancelled'] as const) {
          for (const forceMode of [false, true] as const) {
            resetLiveMirrors(ws)
            let phase: 'warmup' | 'handoff' | 'linger' | 'exact_a' = 'warmup'
            let handoffPsCalls = 0
            const itemAShow = makeItemAShow()
            const itemAExact = makeItemAShow('session_A')
            const bridge: BotBridge = {
              list: async () => [
                { name: 'alpha', agent: 'codex', purpose: 'test', chatsCount: 0, paused: false }
              ],
              chats: async () => [],
              send: async () => ({ messageId: 'm1' }),
              listActiveBots: async () => [
                { name: 'alpha', agent: 'codex', purpose: 'test', chatsCount: 0, paused: false }
              ],
              listBotItemsDetailed: async () => {
                if (phase === 'warmup') return { items: [makeWarmupB()], truncated: false }
                if (phase === 'handoff') {
                  const itemBList: LiveBotItem = {
                    number: 20,
                    uid: 'uid20',
                    title: 'Task B',
                    status: 'in_progress',
                    owner: { name: 'alpha' },
                    version: 2,
                    updatedAt: 2000,
                    ...(listMode === 'empty_links' ? { links: [] } : {})
                  }
                  return { items: [makeItemAList(), itemBList], truncated: false }
                }
                return {
                  items: [phase === 'exact_a' ? itemAExact : itemAShow],
                  truncated: false
                }
              },
              showBotItem: async (num) => {
                if (num === 20) {
                  if (phase === 'warmup') return makeWarmupB()
                  return {
                    number: 20,
                    uid: 'uid20',
                    title: 'Task B',
                    status: closeStatus,
                    owner: { name: 'alpha' },
                    version: 3,
                    updatedAt: 2100,
                    links: [makePaneLink(keyMode, 'completed')]
                  }
                }
                return phase === 'exact_a' ? itemAExact : itemAShow
              },
              listLiveWorktreesDetailed: async () => {
                if (phase === 'warmup') {
                  return {
                    worktrees: [makeWt('wt20', '200', 'session_B0', 'pane_B', 1000)],
                    truncated: false,
                    partial: false
                  }
                }
                if (phase === 'handoff') {
                  handoffPsCalls += 1
                  return {
                    worktrees: [makeWt('wt20', '20', 'session_B', 'pane_B', 1850)],
                    truncated: false,
                    partial: false
                  }
                }
                if (phase === 'exact_a') {
                  return {
                    worktrees: [makeWt('wt20', '10', 'session_A', 'pane_B', 3000)],
                    truncated: false,
                    partial: false
                  }
                }
                return {
                  worktrees: [makeWt('wt20', '20', 'session_B', 'pane_B', 1850)],
                  truncated: false,
                  partial: false
                }
              }
            }

            const w = await mountLiveWorker(ws, bridge)
            try {
              await w.request('cognivein.refreshLiveMissions', { force: true })
              const openB = await w.request('cognivein.sandbox.openInEditor', {
                sandboxId: 'live_item_20'
              })
              assert.equal(countMarkers(readFileSync(openB.filePath!, 'utf8'), b0Markers), 5)

              phase = 'handoff'
              await w.request('cognivein.refreshLiveMissions', { force: forceMode })
              assert.equal(
                handoffPsCalls,
                forceMode ? 2 : 1,
                `Row1 ${listMode}/${keyMode}/${closeStatus}/force=${forceMode}: expected ${forceMode ? 2 : 1} ps calls`
              )
              assert.deepEqual(
                await readCounts(w),
                [0, 0, 0],
                `Row1 ${listMode}/${keyMode}/${closeStatus}/force=${forceMode}: handoff MUST be 0/0/0`
              )

              phase = 'linger'
              await w.request('cognivein.refreshLiveMissions', { force: false })
              assert.deepEqual(
                await readCounts(w),
                [0, 0, 0],
                `Row1 ${listMode}/${keyMode}/${closeStatus}/force=${forceMode}: next normal refresh MUST stay 0/0/0`
              )
              await w.request('cognivein.refreshLiveMissions', { force: true })
              assert.deepEqual(
                await readCounts(w),
                [0, 0, 0],
                `Row1 ${listMode}/${keyMode}/${closeStatus}/force=${forceMode}: next forced refresh MUST stay 0/0/0`
              )

              phase = 'exact_a'
              await w.request('cognivein.refreshLiveMissions', { force: true })
              assert.deepEqual(
                await readCounts(w),
                [0, 5, 0],
                `Row1 ${listMode}/${keyMode}/${closeStatus}/force=${forceMode}: exact session_A MUST recover 0/5/0`
              )
            } finally {
              await w.deactivate()
            }
          }
        }
      }
    }

    // Row 2: List claims pane_B, 1st ps empty OR unrelated worktree, 2nd ps sees session_B ->
    // 0/0/0 both this round AND subsequent normal/forced refreshes!
    for (const preShowMode of ['empty', 'unrelated'] as const) {
      for (const keyMode of ['ref-pane', 'latest-pane'] as const) {
        for (const closeStatus of ['done', 'canceled', 'cancelled'] as const) {
          for (const forceMode of [false, true] as const) {
            resetLiveMirrors(ws)
            let phase: 'warmup' | 'handoff' | 'linger' = 'warmup'
            let handoffPsCalls = 0
            const itemAShow = makeItemAShow()
            const bridge: BotBridge = {
              list: async () => [
                { name: 'alpha', agent: 'codex', purpose: 'test', chatsCount: 0, paused: false }
              ],
              chats: async () => [],
              send: async () => ({ messageId: 'm1' }),
              listActiveBots: async () => [
                { name: 'alpha', agent: 'codex', purpose: 'test', chatsCount: 0, paused: false }
              ],
              listBotItemsDetailed: async () => {
                if (phase === 'warmup') return { items: [makeWarmupB()], truncated: false }
                if (phase === 'handoff') {
                  return {
                    items: [
                      makeItemAList(),
                      {
                        number: 20,
                        uid: 'uid20',
                        title: 'Task B',
                        status: 'in_progress',
                        owner: { name: 'alpha' },
                        version: 2,
                        updatedAt: 2000,
                        links: [makePaneLink(keyMode, 'working')]
                      }
                    ],
                    truncated: false
                  }
                }
                return { items: [itemAShow], truncated: false }
              },
              showBotItem: async (num) => {
                if (num === 20) {
                  if (phase === 'warmup') return makeWarmupB()
                  return {
                    number: 20,
                    uid: 'uid20',
                    title: 'Task B',
                    status: closeStatus,
                    owner: { name: 'alpha' },
                    version: 3,
                    updatedAt: 2100,
                    links: []
                  }
                }
                return itemAShow
              },
              listLiveWorktreesDetailed: async () => {
                if (phase === 'warmup') {
                  return {
                    worktrees: [makeWt('wt20', '200', 'session_B0', 'pane_B', 1000)],
                    truncated: false,
                    partial: false
                  }
                }
                if (phase === 'handoff') {
                  handoffPsCalls += 1
                  if (handoffPsCalls === 1) {
                    return {
                      worktrees:
                        preShowMode === 'empty'
                          ? []
                          : [makeWt('wt99', '99', 'session_X', 'pane_X', 1900)],
                      truncated: false,
                      partial: false
                    }
                  }
                  return {
                    worktrees: [makeWt('wt20', '20', 'session_B', 'pane_B', 1850)],
                    truncated: false,
                    partial: false
                  }
                }
                return {
                  worktrees: [makeWt('wt20', '20', 'session_B', 'pane_B', 1850)],
                  truncated: false,
                  partial: false
                }
              }
            }

            const w = await mountLiveWorker(ws, bridge)
            try {
              await w.request('cognivein.refreshLiveMissions', { force: true })
              phase = 'handoff'
              await w.request('cognivein.refreshLiveMissions', { force: forceMode })
              assert.equal(handoffPsCalls, 2)
              assert.deepEqual(
                await readCounts(w),
                [0, 0, 0],
                `Row2 ${preShowMode}/${keyMode}/${closeStatus}/force=${forceMode}: handoff MUST be 0/0/0`
              )

              phase = 'linger'
              await w.request('cognivein.refreshLiveMissions', { force: false })
              assert.deepEqual(
                await readCounts(w),
                [0, 0, 0],
                `Row2 ${preShowMode}/${keyMode}/${closeStatus}/force=${forceMode}: next normal refresh MUST stay 0/0/0`
              )
              await w.request('cognivein.refreshLiveMissions', { force: true })
              assert.deepEqual(
                await readCounts(w),
                [0, 0, 0],
                `Row2 ${preShowMode}/${keyMode}/${closeStatus}/force=${forceMode}: next forced refresh MUST stay 0/0/0`
              )
            } finally {
              await w.deactivate()
            }
          }
        }
      }
    }

    // Row 3: List claims pane_B, 1st ps empty, 2nd ps sees session_B with explicit linkedItems
    // #20/uid20, next refresh ({ force: false } AND { force: true }) drops linkedItems ->
    // session_B stays permanently excluded as B (0/0/0), brand-new session_A recovers 0/5/0!
    for (const keyMode of ['ref-pane', 'latest-pane'] as const) {
      for (const closeStatus of ['done', 'canceled', 'cancelled'] as const) {
        for (const forceMode of [false, true] as const) {
          resetLiveMirrors(ws)
          let phase: 'warmup' | 'handoff' | 'linger' | 'switched_a' = 'warmup'
          let handoffPsCalls = 0
          const itemAShow = makeItemAShow()
          const bridge: BotBridge = {
            list: async () => [
              { name: 'alpha', agent: 'codex', purpose: 'test', chatsCount: 0, paused: false }
            ],
            chats: async () => [],
            send: async () => ({ messageId: 'm1' }),
            listActiveBots: async () => [
              { name: 'alpha', agent: 'codex', purpose: 'test', chatsCount: 0, paused: false }
            ],
            listBotItemsDetailed: async () => {
              if (phase === 'warmup') return { items: [makeWarmupB()], truncated: false }
              if (phase === 'handoff') {
                return {
                  items: [
                    makeItemAList(),
                    {
                      number: 20,
                      uid: 'uid20',
                      title: 'Task B',
                      status: 'in_progress',
                      owner: { name: 'alpha' },
                      version: 2,
                      updatedAt: 2000,
                      links: [makePaneLink(keyMode, 'working')]
                    }
                  ],
                  truncated: false
                }
              }
              return { items: [itemAShow], truncated: false }
            },
            showBotItem: async (num) => {
              if (num === 20) {
                if (phase === 'warmup') return makeWarmupB()
                return {
                  number: 20,
                  uid: 'uid20',
                  title: 'Task B',
                  status: closeStatus,
                  owner: { name: 'alpha' },
                  version: 3,
                  updatedAt: 2100,
                  links: []
                }
              }
              return itemAShow
            },
            listLiveWorktreesDetailed: async () => {
              if (phase === 'warmup') {
                return {
                  worktrees: [makeWt('wt20', '200', 'session_B0', 'pane_B', 1000)],
                  truncated: false,
                  partial: false
                }
              }
              if (phase === 'handoff') {
                handoffPsCalls += 1
                if (handoffPsCalls === 1) {
                  return { worktrees: [], truncated: false, partial: false }
                }
                return {
                  worktrees: [
                    makeWt('wt20', '20', 'session_B', 'pane_B', 1850, [
                      { provider: 'agent-loft', type: 'bot_item', number: 20, uid: 'uid20' }
                    ])
                  ],
                  truncated: false,
                  partial: false
                }
              }
              if (phase === 'linger') {
                return {
                  worktrees: [makeWt('wt20', '20', 'session_B', 'pane_B', 1850)],
                  truncated: false,
                  partial: false
                }
              }
              return {
                worktrees: [makeWt('wt20', '10', 'session_A', 'pane_B', 3000)],
                truncated: false,
                partial: false
              }
            }
          }

          const w = await mountLiveWorker(ws, bridge)
          try {
            await w.request('cognivein.refreshLiveMissions', { force: true })
            phase = 'handoff'
            await w.request('cognivein.refreshLiveMissions', { force: forceMode })
            assert.equal(handoffPsCalls, 2)
            assert.deepEqual(
              await readCounts(w),
              [0, 0, 0],
              `Row3 ${keyMode}/${closeStatus}/force=${forceMode}: handoff with post-show linkedItems MUST be 0/0/0`
            )

            phase = 'linger'
            await w.request('cognivein.refreshLiveMissions', { force: false })
            assert.deepEqual(
              await readCounts(w),
              [0, 0, 0],
              `Row3 ${keyMode}/${closeStatus}/force=${forceMode}: normal refresh after dropping linkedItems MUST stay 0/0/0`
            )
            await w.request('cognivein.refreshLiveMissions', { force: true })
            assert.deepEqual(
              await readCounts(w),
              [0, 0, 0],
              `Row3 ${keyMode}/${closeStatus}/force=${forceMode}: forced refresh after dropping linkedItems MUST stay 0/0/0`
            )

            phase = 'switched_a'
            await w.request('cognivein.refreshLiveMissions', { force: true })
            assert.deepEqual(
              await readCounts(w),
              [0, 5, 0],
              `Row3 ${keyMode}/${closeStatus}/force=${forceMode}: brand-new session_A on pane_B MUST recover 0/5/0`
            )
          } finally {
            await w.deactivate()
          }
        }
      }
    }

    // Row 4: 1st ps empty, 2nd ps sees session_B + same-title C, next refresh sees only session_B ->
    // 0/0/0 BOTH rounds (C cannot win round 1; B cannot win round 2)!
    for (const keyMode of ['ref-pane', 'latest-pane'] as const) {
      for (const closeStatus of ['done', 'canceled', 'cancelled'] as const) {
        for (const forceMode of [false, true] as const) {
          resetLiveMirrors(ws)
          let phase: 'warmup' | 'handoff' | 'linger' = 'warmup'
          let handoffPsCalls = 0
          const itemAShow = makeItemAShow()
          const bridge: BotBridge = {
            list: async () => [
              { name: 'alpha', agent: 'codex', purpose: 'test', chatsCount: 0, paused: false }
            ],
            chats: async () => [],
            send: async () => ({ messageId: 'm1' }),
            listActiveBots: async () => [
              { name: 'alpha', agent: 'codex', purpose: 'test', chatsCount: 0, paused: false }
            ],
            listBotItemsDetailed: async () => {
              if (phase === 'warmup') return { items: [makeWarmupB()], truncated: false }
              if (phase === 'handoff') {
                return {
                  items: [
                    makeItemAList(),
                    {
                      number: 20,
                      uid: 'uid20',
                      title: 'Task B',
                      status: 'in_progress',
                      owner: { name: 'alpha' },
                      version: 2,
                      updatedAt: 2000,
                      links: [makePaneLink(keyMode, 'working')]
                    }
                  ],
                  truncated: false
                }
              }
              return { items: [itemAShow], truncated: false }
            },
            showBotItem: async (num) => {
              if (num === 20) {
                if (phase === 'warmup') return makeWarmupB()
                return {
                  number: 20,
                  uid: 'uid20',
                  title: 'Task B',
                  status: closeStatus,
                  owner: { name: 'alpha' },
                  version: 3,
                  updatedAt: 2100,
                  links: []
                }
              }
              return itemAShow
            },
            listLiveWorktreesDetailed: async () => {
              if (phase === 'warmup') {
                return {
                  worktrees: [makeWt('wt20', '200', 'session_B0', 'pane_B', 1000)],
                  truncated: false,
                  partial: false
                }
              }
              if (phase === 'handoff') {
                handoffPsCalls += 1
                if (handoffPsCalls === 1) {
                  return { worktrees: [], truncated: false, partial: false }
                }
                return {
                  worktrees: [
                    makeWt('wt20', '20', 'session_B', 'pane_B', 1850),
                    makeWt('wt30', '30', 'session_C', 'pane_Q', 2150)
                  ],
                  truncated: false,
                  partial: false
                }
              }
              return {
                worktrees: [makeWt('wt20', '20', 'session_B', 'pane_B', 1850)],
                truncated: false,
                partial: false
              }
            }
          }

          const w = await mountLiveWorker(ws, bridge)
          try {
            await w.request('cognivein.refreshLiveMissions', { force: true })
            phase = 'handoff'
            await w.request('cognivein.refreshLiveMissions', { force: forceMode })
            assert.equal(handoffPsCalls, 2)
            assert.deepEqual(
              await readCounts(w),
              [0, 0, 0],
              `Row4 ${keyMode}/${closeStatus}/force=${forceMode}: round 1 with B+C MUST be 0/0/0`
            )

            phase = 'linger'
            await w.request('cognivein.refreshLiveMissions', { force: false })
            assert.deepEqual(
              await readCounts(w),
              [0, 0, 0],
              `Row4 ${keyMode}/${closeStatus}/force=${forceMode}: round 2 normal refresh with only B MUST stay 0/0/0`
            )
            await w.request('cognivein.refreshLiveMissions', { force: true })
            assert.deepEqual(
              await readCounts(w),
              [0, 0, 0],
              `Row4 ${keyMode}/${closeStatus}/force=${forceMode}: round 2 forced refresh with only B MUST stay 0/0/0`
            )
          } finally {
            await w.deactivate()
          }
        }
      }
    }

    // Row 5 (Positive Controls):
    // 5a) 1st ps saw session_B on pane_B, 2nd ps switched to brand-new session_A ->
    //     solo A gets 0/5/0, A+C ties 0/0/0 across ref/latest x done/canceled/cancelled x force!
    for (const keyMode of ['ref-pane', 'latest-pane'] as const) {
      for (const closeStatus of ['done', 'canceled', 'cancelled'] as const) {
        for (const forceMode of [false, true] as const) {
          for (const includeC of [false, true] as const) {
            resetLiveMirrors(ws)
            let phase: 'warmup' | 'handoff' = 'warmup'
            let handoffPsCalls = 0
            const itemAShow = makeItemAShow()
            const bridge: BotBridge = {
              list: async () => [
                { name: 'alpha', agent: 'codex', purpose: 'test', chatsCount: 0, paused: false }
              ],
              chats: async () => [],
              send: async () => ({ messageId: 'm1' }),
              listActiveBots: async () => [
                { name: 'alpha', agent: 'codex', purpose: 'test', chatsCount: 0, paused: false }
              ],
              listBotItemsDetailed: async () => {
                if (phase === 'warmup') return { items: [makeWarmupB()], truncated: false }
                return {
                  items: [
                    makeItemAList(),
                    {
                      number: 20,
                      uid: 'uid20',
                      title: 'Task B',
                      status: 'in_progress',
                      owner: { name: 'alpha' },
                      version: 2,
                      updatedAt: 2000,
                      links: [makePaneLink(keyMode, 'working')]
                    }
                  ],
                  truncated: false
                }
              },
              showBotItem: async (num) => {
                if (num === 20) {
                  if (phase === 'warmup') return makeWarmupB()
                  return {
                    number: 20,
                    uid: 'uid20',
                    title: 'Task B',
                    status: closeStatus,
                    owner: { name: 'alpha' },
                    version: 3,
                    updatedAt: 2100,
                    links: []
                  }
                }
                return itemAShow
              },
              listLiveWorktreesDetailed: async () => {
                if (phase === 'warmup') {
                  return {
                    worktrees: [makeWt('wt20', '200', 'session_B0', 'pane_B', 1000)],
                    truncated: false,
                    partial: false
                  }
                }
                handoffPsCalls += 1
                const wtC = makeWt('wt30', '30', 'session_C', 'pane_Q', 2200)
                if (handoffPsCalls === 1) {
                  const wtB = makeWt('wt20', '20', 'session_B', 'pane_B', 1900)
                  return {
                    worktrees: includeC ? [wtB, wtC] : [wtB],
                    truncated: false,
                    partial: false
                  }
                }
                const wtA = makeWt('wt20', '10', 'session_A', 'pane_B', 2300)
                return {
                  worktrees: includeC ? [wtA, wtC] : [wtA],
                  truncated: false,
                  partial: false
                }
              }
            }

            const w = await mountLiveWorker(ws, bridge)
            try {
              await w.request('cognivein.refreshLiveMissions', { force: true })
              phase = 'handoff'
              await w.request('cognivein.refreshLiveMissions', { force: forceMode })
              assert.equal(handoffPsCalls, 2)
              assert.deepEqual(
                await readCounts(w),
                includeC ? [0, 0, 0] : [0, 5, 0],
                `Row5a ${keyMode}/${closeStatus}/force=${forceMode}/includeC=${includeC}: expected ${includeC ? '0/0/0' : '0/5/0'}`
              )
            } finally {
              await w.deactivate()
            }
          }
        }
      }
    }

    // 5b) Tier-2 precedence: even when 1st ps is empty and closing B claimed pane_B,
    // an active item A with exact latest='session_A' STILL wins 0/5/0 (even alongside C)!
    for (const forceMode of [false, true] as const) {
      for (const includeC of [false, true] as const) {
        resetLiveMirrors(ws)
        let phase: 'warmup' | 'handoff' = 'warmup'
        let handoffPsCalls = 0
        const itemAExact = makeItemAShow('session_A')
        const bridge: BotBridge = {
          list: async () => [
            { name: 'alpha', agent: 'codex', purpose: 'test', chatsCount: 0, paused: false }
          ],
          chats: async () => [],
          send: async () => ({ messageId: 'm1' }),
          listActiveBots: async () => [
            { name: 'alpha', agent: 'codex', purpose: 'test', chatsCount: 0, paused: false }
          ],
          listBotItemsDetailed: async () => {
            if (phase === 'warmup') return { items: [makeWarmupB()], truncated: false }
            return {
              items: [
                makeItemAList(),
                {
                  number: 20,
                  uid: 'uid20',
                  title: 'Task B',
                  status: 'in_progress',
                  owner: { name: 'alpha' },
                  version: 2,
                  updatedAt: 2000,
                  links: [makePaneLink('latest-pane', 'working')]
                }
              ],
              truncated: false
            }
          },
          showBotItem: async (num) => {
            if (num === 20) {
              if (phase === 'warmup') return makeWarmupB()
              return {
                number: 20,
                uid: 'uid20',
                title: 'Task B',
                status: 'done',
                owner: { name: 'alpha' },
                version: 3,
                updatedAt: 2100,
                links: []
              }
            }
            return itemAExact
          },
          listLiveWorktreesDetailed: async () => {
            if (phase === 'warmup') {
              return {
                worktrees: [makeWt('wt20', '200', 'session_B0', 'pane_B', 1000)],
                truncated: false,
                partial: false
              }
            }
            handoffPsCalls += 1
            if (handoffPsCalls === 1) {
              return { worktrees: [], truncated: false, partial: false }
            }
            const wtA = makeWt('wt20', '10', 'session_A', 'pane_B', 2300)
            const wtC = makeWt('wt30', '30', 'session_C', 'pane_Q', 2200)
            return {
              worktrees: includeC ? [wtA, wtC] : [wtA],
              truncated: false,
              partial: false
            }
          }
        }

        const w = await mountLiveWorker(ws, bridge)
        try {
          await w.request('cognivein.refreshLiveMissions', { force: true })
          phase = 'handoff'
          await w.request('cognivein.refreshLiveMissions', { force: forceMode })
          assert.equal(handoffPsCalls, 2)
          assert.deepEqual(
            await readCounts(w),
            [0, 5, 0],
            `Row5b force=${forceMode}/includeC=${includeC}: exact Tier-2 session_A MUST win 0/5/0`
          )
        } finally {
          await w.deactivate()
        }
      }
    }
  } finally {
    rmSync(ws, { recursive: true, force: true })
  }
})

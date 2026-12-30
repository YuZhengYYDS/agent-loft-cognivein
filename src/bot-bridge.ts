// Agent Loft's generated tsconfig ships DOM and SDK types only. This module runs in Node.
// @ts-expect-error Node built-in in the trusted worker
import { execFile } from 'node:child_process'
import type {
  BotChatSummary,
  BotInfo,
  BotItemSummary,
  DispatchMode,
  LiveBotItem,
  LiveBotItemEvent,
  LiveBotItemLink,
  LiveBotItemPr,
  LiveBotItemReport,
  LiveWorktreeAgent,
  LiveWorktreeInfo,
  LiveWorktreeLinkedItemRef
} from './types'
import { check, required } from './graph'

declare const process: { env: Record<string, string | undefined> }

export interface Mail {
  botName: string
  chatId?: string
  mode: DispatchMode
  subject: string
  body: string
}

export interface LiveBotItemsResult {
  items: LiveBotItem[]
  truncated: boolean
  nextCursor?: string
}

export interface LiveWorktreeHostScope {
  hostIds: string[]
  omittedHostIds: string[]
}

export interface LiveWorktreesResult {
  worktrees: LiveWorktreeInfo[]
  truncated: boolean
  partial?: boolean
  totalCount?: number
  hostScope?: LiveWorktreeHostScope | string
}

export const DEFAULT_LIST_ACTIVE_BOTS = Symbol('cognivein.defaultListActiveBots')

export interface BotBridge {
  list(): Promise<BotInfo[]>
  listActiveBots?: (() => Promise<BotInfo[]>) & { [DEFAULT_LIST_ACTIVE_BOTS]?: true }
  chats(botName: string): Promise<BotChatSummary[]>
  items?(botName: string): Promise<BotItemSummary[]>
  listBotItems?(
    botName: string,
    statuses?: readonly string[],
    limit?: number
  ): Promise<LiveBotItem[]>
  listBotItemsDetailed?(
    botName: string,
    statuses?: readonly string[],
    options?: { limit?: number; maxPages?: number; maxItems?: number }
  ): Promise<LiveBotItemsResult>
  showBotItem?(itemNumber: number): Promise<LiveBotItem | null>
  listLiveWorktrees?(since?: string, limit?: number): Promise<LiveWorktreeInfo[]>
  listLiveWorktreesDetailed?(since?: string, limit?: number): Promise<LiveWorktreesResult>
  send(input: Mail): Promise<{ messageId: string; chatId?: string }>
}

export type RunCli = (args: string[], stdin?: string, timeoutMs?: number) => Promise<string>
const DEFAULT_CLI_TIMEOUT_MS = 12_000
const LIVE_CLI_TIMEOUT_MS = 8_000

const runCli: RunCli = (args, stdin, timeoutMs = DEFAULT_CLI_TIMEOUT_MS) =>
  new Promise((resolve, reject) => {
    const file = process.env.AGENT_LOFT_CLI_COMMAND || 'agent-loft'
    const child = execFile(
      file,
      args,
      {
        shell: false,
        windowsHide: true,
        encoding: 'utf8',
        timeout: timeoutMs,
        maxBuffer: 4 * 1024 * 1024
      },
      (
        error:
          | (Error & { killed?: boolean; code?: string | number; signal?: string | null })
          | null,
        stdout: string
      ) => {
        if (error && (error.killed || error.code === 'ETIMEDOUT' || Boolean(error.signal))) {
          reject(error)
          return
        }
        // Even failed commands can carry a structured { ok: false, error } response.
        if (error && !stdout.trim()) reject(error)
        else resolve(stdout)
      }
    )
    child.stdin.on('error', (error: Error & { code?: string }) => {
      if (error.code !== 'EPIPE') reject(error)
    })
    child.stdin.end(stdin)
  })

type RecordValue = Record<string, unknown>
function record(value: unknown): RecordValue {
  check(value && typeof value === 'object' && !Array.isArray(value), 'Agent Loft CLI 返回格式无效')
  return value as RecordValue
}

function asRecord(value: unknown): RecordValue | null {
  return value && typeof value === 'object' && !Array.isArray(value) ? (value as RecordValue) : null
}

function str(value: unknown): string {
  return typeof value === 'string' ? value : ''
}

function parseTimestamp(value: unknown): number | undefined {
  if (typeof value === 'number' && Number.isFinite(value) && value > 0) {
    return Math.floor(value)
  }
  if (typeof value === 'string' && value.trim()) {
    const parsed = Date.parse(value.trim())
    if (Number.isFinite(parsed) && parsed > 0) return Math.floor(parsed)
  }
  return undefined
}

function parsePositiveInt(value: unknown): number | undefined {
  if (typeof value === 'number' && Number.isSafeInteger(value) && value >= 0) return value
  if (typeof value === 'string' && /^\d+$/.test(value.trim())) {
    const n = Number(value.trim())
    if (Number.isSafeInteger(n) && n >= 0) return n
  }
  return undefined
}

function hasControlChar(value: string): boolean {
  for (let i = 0; i < value.length; i++) {
    const code = value.charCodeAt(i)
    if (code <= 0x1f || code === 0x7f) return true
  }
  return false
}

function bot(value: string): string {
  const name = required(value, 'Bot 名称')
  check(!name.startsWith('-') && !hasControlChar(name), 'Bot 名称无效')
  return name
}

function activeAgo(value: unknown): string {
  const ts = parseTimestamp(value)
  if (!ts) return ''
  const minutes = Math.floor((Date.now() - ts) / 60_000)
  if (minutes < 1) return '刚刚'
  if (minutes < 60) return `${minutes} 分钟前`
  if (minutes < 1440) return `${Math.floor(minutes / 60)} 小时前`
  return `${Math.floor(minutes / 1440)} 天前`
}

function parsePr(raw: unknown): LiveBotItemPr | undefined {
  const obj = asRecord(raw)
  if (!obj) return undefined
  const num = parsePositiveInt(obj.number)
  const url = str(obj.url).trim()
  const state = str(obj.state).trim()
  const checks = str(obj.checks).trim()
  const title = str(obj.title).trim()
  const worktreeId = str(obj.worktreeId).trim()
  if (!num && !url && !title && !worktreeId) return undefined
  return {
    ...(num !== undefined && { number: num }),
    ...(url && { url }),
    ...(state && { state }),
    ...(checks && { checks }),
    ...(title && { title }),
    ...(worktreeId && { worktreeId })
  }
}

function parseReport(raw: unknown): LiveBotItemReport | undefined {
  const obj = asRecord(raw)
  if (!obj) return undefined
  const subject = str(obj.subject).trim()
  const body = str(obj.body).trim()
  if (!subject && !body) return undefined
  return {
    ...(subject && { subject }),
    ...(body && { body })
  }
}

function parseLink(raw: unknown): LiveBotItemLink | null {
  const obj = asRecord(raw)
  if (!obj) return null
  const ref = str(obj.ref).trim() || str(obj.id).trim() || str(obj.url).trim()
  if (!ref) return null
  const kind = str(obj.kind).trim()
  const title = str(obj.title).trim()
  const state = str(obj.state).trim()
  const agent = str(obj.agent).trim()
  const worktreeObj = asRecord(obj.worktree)
  const worktreeId = str(obj.worktreeId).trim() || str(worktreeObj?.id).trim()
  const hostId = str(obj.hostId).trim()
  const host = str(obj.host).trim()
  const hostEnvironmentId = str(obj.hostEnvironmentId).trim()
  const latest =
    typeof obj.latest === 'boolean'
      ? obj.latest
      : typeof obj.latest === 'string' && obj.latest.trim()
        ? obj.latest.trim()
        : undefined
  const startedAt = parseTimestamp(obj.startedAt)
  const settledAt = parseTimestamp(obj.settledAt)
  const report = parseReport(obj.report)
  const pr = parsePr(obj.pr)
  return {
    ...(kind && { kind }),
    ref,
    ...(latest !== undefined && { latest }),
    ...(title && { title }),
    ...(state && { state }),
    ...(agent && { agent }),
    ...(worktreeId && { worktreeId }),
    ...(hostId && { hostId }),
    ...(host && { host }),
    ...(hostEnvironmentId && { hostEnvironmentId }),
    ...(startedAt !== undefined && { startedAt }),
    ...(settledAt !== undefined && { settledAt }),
    ...(report && { report }),
    ...(pr && { pr })
  }
}

function formatEventLinkEntry(entry: unknown): string {
  if (typeof entry === 'string') return entry.trim()
  const obj = asRecord(entry)
  if (!obj) return ''
  const title = str(obj.title).trim()
  if (title) return title
  const kind = str(obj.kind).trim()
  const ref = str(obj.ref).trim() || str(obj.id).trim() || str(obj.url).trim()
  if (kind && ref) return `${kind}:${ref}`
  return ref || kind
}

function resolveActorName(
  rawField: unknown,
  obj: RecordValue | null,
  botNameById?: ReadonlyMap<string, string>
): string {
  const direct = str(rawField).trim()
  if (direct) return direct
  const named = str(obj?.name).trim()
  if (named) return named
  const botId = str(obj?.botId).trim()
  if (botId) {
    const resolved = botNameById?.get(botId)
    if (resolved) return resolved
  }
  return str(obj?.kind).trim()
}

function parseEvent(
  raw: unknown,
  botNameById?: ReadonlyMap<string, string>
): LiveBotItemEvent | null {
  const obj = asRecord(raw)
  if (!obj) return null
  const authorObj = asRecord(obj.author)
  const actorObj = asRecord(obj.actor)
  const dataObj = asRecord(obj.data)
  const id = str(obj.id).trim()
  const kind = str(obj.kind).trim()
  const type = str(obj.type).trim()
  const actorKind = str(actorObj?.kind).trim() || str(authorObj?.kind).trim()
  const author = resolveActorName(obj.author, authorObj, botNameById)
  const actor = resolveActorName(obj.actor, actorObj, botNameById)

  const dataFrom = str(dataObj?.from).trim()
  const dataTo = str(dataObj?.to).trim()
  const dataTransition = dataFrom && dataTo ? `${dataFrom} → ${dataTo}` : ''
  const dataPrimary =
    str(dataObj?.text).trim() ||
    str(dataObj?.note).trim() ||
    str(dataObj?.reason).trim() ||
    str(dataObj?.summary).trim() ||
    str(dataObj?.body).trim() ||
    str(dataObj?.message).trim()
  let dataStructured = ''
  const kindLower = (kind || type).toLowerCase()
  if (!dataPrimary && dataObj) {
    if (kindLower === 'made') {
      const madeTitle = str(dataObj.title).trim()
      const madeDone = str(dataObj.doneMeans).trim()
      if (madeTitle) {
        dataStructured = madeDone
          ? `创建任务：${madeTitle}（完成标准：${madeDone.slice(0, 80)}${madeDone.length > 80 ? '…' : ''}）`
          : `创建任务：${madeTitle}`
      } else if (madeDone) {
        dataStructured = `创建任务（完成标准：${madeDone.slice(0, 100)}${madeDone.length > 100 ? '…' : ''}）`
      }
    } else if (kindLower === 'linked') {
      const rawLinks = Array.isArray(dataObj.links)
        ? dataObj.links
        : dataObj.link !== undefined
          ? [dataObj.link]
          : []
      const formatted = rawLinks.map(formatEventLinkEntry).filter(Boolean)
      if (formatted.length > 0) {
        dataStructured = `关联：${formatted.join(', ')}`
      }
    } else if (kindLower === 'edited') {
      const rawFields = dataObj.fields
      let fieldNames: string[] = []
      if (Array.isArray(rawFields)) {
        fieldNames = rawFields.map((f) => str(f).trim()).filter(Boolean)
      } else {
        const fieldsObj = asRecord(rawFields)
        if (fieldsObj) {
          fieldNames = Object.keys(fieldsObj).filter(Boolean)
        }
      }
      if (fieldNames.length > 0) {
        dataStructured = `更新：${fieldNames.join(', ')}`
      }
    }
  }
  const dataText = dataTransition
    ? dataPrimary
      ? `${dataTransition} · ${dataPrimary}`
      : dataTransition
    : dataPrimary || dataStructured

  const topText = str(obj.text).trim()
  const topBody = str(obj.body).trim()
  const topSummary = str(obj.summary).trim() || str(obj.note).trim() || str(obj.message).trim()
  const text = topText || dataText
  const body = topBody
  const summary = topSummary || (!topText && !topBody ? dataText : '')
  const at = parseTimestamp(obj.at) ?? parseTimestamp(obj.timestamp)
  const createdAt = parseTimestamp(obj.createdAt)
  if (!text && !body && !summary && !kind && !type) return null
  return {
    ...(id && { id }),
    ...(kind && { kind }),
    ...(type && { type }),
    ...(author && { author }),
    ...(actor && { actor }),
    ...(actorKind && { actorKind }),
    ...(text && { text }),
    ...(body && { body }),
    ...(summary && { summary }),
    ...(at !== undefined && { at }),
    ...(createdAt !== undefined && { createdAt })
  }
}

function parseQuestionDecision(raw: unknown): string {
  if (typeof raw === 'string') return raw.trim()
  const obj = asRecord(raw)
  if (!obj) return ''
  const q = str(obj.question).trim()
  const replies = Array.isArray(obj.replies)
    ? obj.replies
        .map((reply) => {
          if (typeof reply === 'string') return reply.trim()
          const rObj = asRecord(reply)
          if (!rObj) return ''
          const label = str(rObj.label).trim() || str(rObj.text).trim()
          if (!label) return ''
          return rObj.recommended === true ? `${label}（推荐）` : label
        })
        .filter(Boolean)
    : []
  if (q && replies.length > 0) return `${q}（${replies.join(' / ')}）`
  if (q) return q
  if (replies.length > 0) return replies.join(' / ')
  return str(obj.label).trim() || str(obj.text).trim()
}

export function parseLiveBotItem(
  raw: unknown,
  fallbackOwnerBot?: string,
  siblingEvents?: readonly unknown[],
  botNameById?: ReadonlyMap<string, string>
): LiveBotItem | null {
  const obj = asRecord(raw)
  if (!obj) return null
  const num = parsePositiveInt(obj.number)
  if (num === undefined) return null
  const uid = str(obj.uid).trim()
  const version = parsePositiveInt(obj.version)
  const lastEventId = str(obj.lastEventId).trim()
  const title = str(obj.title).trim()
  if (!title) return null
  const status = str(obj.status).trim() || 'in_progress'
  const doneMeans = str(obj.doneMeans).trim()
  const description = str(obj.description).trim() || str(obj.summary).trim()

  const hasWait = Object.prototype.hasOwnProperty.call(obj, 'wait')
  const waitObj = asRecord(obj.wait)
  const waitText = str(waitObj?.text).trim()
  const waitAt = parseTimestamp(waitObj?.at)
  const wait =
    waitText || waitAt !== undefined
      ? { ...(waitText && { text: waitText }), ...(waitAt !== undefined && { at: waitAt }) }
      : hasWait
        ? null
        : undefined

  const hasQuestion = Object.prototype.hasOwnProperty.call(obj, 'question')
  const qObj = asRecord(obj.question)
  const qText = str(qObj?.text).trim()
  const qGist = str(qObj?.gist).trim()
  const qDecisions = Array.isArray(qObj?.decisions)
    ? qObj.decisions.map(parseQuestionDecision).filter(Boolean)
    : undefined
  const question =
    qText || qGist || qDecisions?.length
      ? {
          ...(qText && { text: qText }),
          ...(qGist && { gist: qGist }),
          ...(qDecisions?.length && { decisions: qDecisions })
        }
      : hasQuestion
        ? null
        : undefined

  const ownerObj = asRecord(obj.owner)
  const ownerBotId = str(ownerObj?.botId).trim()
  const ownerName = str(ownerObj?.name).trim() || str(obj.owner).trim() || fallbackOwnerBot || ''
  const assigneeObj = asRecord(obj.assignee)
  const assigneeBotId = str(assigneeObj?.botId).trim()
  const assigneeName = str(assigneeObj?.name).trim() || str(obj.assignee).trim()
  const chatObj = asRecord(obj.chat)
  const chatTitle = str(chatObj?.title).trim()
  const chatId = str(chatObj?.id).trim() || str(obj.chatId).trim()

  let effectiveBotMap: ReadonlyMap<string, string> | undefined = botNameById
  if ((ownerBotId && ownerName) || (assigneeBotId && assigneeName)) {
    const mergedMap = new Map<string, string>(botNameById ?? [])
    if (ownerBotId && ownerName) mergedMap.set(ownerBotId, ownerName)
    if (assigneeBotId && assigneeName) mergedMap.set(assigneeBotId, assigneeName)
    effectiveBotMap = mergedMap
  }

  const links = Array.isArray(obj.links)
    ? obj.links.map(parseLink).filter((l): l is LiveBotItemLink => l !== null)
    : undefined
  const rawEvents = Array.isArray(siblingEvents)
    ? siblingEvents
    : Array.isArray(obj.events)
      ? obj.events
      : undefined
  const events =
    rawEvents !== undefined
      ? rawEvents
          .map((ev) => parseEvent(ev, effectiveBotMap))
          .filter((e): e is LiveBotItemEvent => e !== null)
      : undefined

  const updatedAt = parseTimestamp(obj.updatedAt)
  const lastActivityAt = parseTimestamp(obj.lastActivityAt)
  const createdAt = parseTimestamp(obj.createdAt)

  return {
    number: num,
    ...(uid && { uid }),
    ...(version !== undefined && { version }),
    ...(lastEventId && { lastEventId }),
    title,
    status,
    ...(doneMeans && { doneMeans }),
    ...(description && { description }),
    ...(wait !== undefined && { wait }),
    ...(question !== undefined && { question }),
    ...(hasWait && { hasWait: true }),
    ...(hasQuestion && { hasQuestion: true }),
    ...(ownerName || ownerBotId
      ? {
          owner: { ...(ownerName && { name: ownerName }), ...(ownerBotId && { botId: ownerBotId }) }
        }
      : {}),
    ...(assigneeName || assigneeBotId
      ? {
          assignee: {
            ...(assigneeName && { name: assigneeName }),
            ...(assigneeBotId && { botId: assigneeBotId })
          }
        }
      : {}),
    ...(chatTitle || chatId
      ? { chat: { ...(chatTitle && { title: chatTitle }), ...(chatId && { id: chatId }) } }
      : {}),
    ...(links !== undefined && { links }),
    ...(events !== undefined && { events }),
    ...(updatedAt !== undefined && { updatedAt }),
    ...(lastActivityAt !== undefined && { lastActivityAt }),
    ...(createdAt !== undefined && { createdAt })
  }
}

function parseWorktreeAgent(raw: unknown): LiveWorktreeAgent | null {
  const obj = asRecord(raw)
  if (!obj) return null
  const paneKey = str(obj.paneKey).trim()
  const loftSessionId = str(obj.loftSessionId).trim()
  const dispatchId = str(obj.dispatchId).trim() || str(obj.dispatchRef).trim()
  const hostId = str(obj.hostId).trim()
  const parentPaneKey = str(obj.parentPaneKey).trim()
  const state = str(obj.state).trim()
  const agentType = str(obj.agentType).trim()
  const prompt = str(obj.prompt).trim()
  const taskTitle = str(obj.taskTitle).trim()
  const conversationName = str(obj.conversationName).trim()
  const lastAssistantMessage = str(obj.lastAssistantMessage).trim()
  const toolName = str(obj.toolName).trim()
  const toolInput =
    typeof obj.toolInput === 'string'
      ? obj.toolInput.trim()
      : obj.toolInput && typeof obj.toolInput === 'object'
        ? JSON.stringify(obj.toolInput)
        : ''
  const updatedAt = parseTimestamp(obj.updatedAt)
  if (!paneKey && !loftSessionId && !dispatchId && !state && !agentType && !taskTitle && !prompt) {
    return null
  }
  return {
    ...(paneKey && { paneKey }),
    ...(loftSessionId && { loftSessionId }),
    ...(dispatchId && { dispatchId }),
    ...(hostId && { hostId }),
    ...(parentPaneKey && { parentPaneKey }),
    ...(state && { state }),
    ...(agentType && { agentType }),
    ...(prompt && { prompt }),
    ...(taskTitle && { taskTitle }),
    ...(conversationName && { conversationName }),
    ...(lastAssistantMessage && { lastAssistantMessage }),
    ...(toolName && { toolName }),
    ...(toolInput && { toolInput }),
    ...(updatedAt !== undefined && { updatedAt })
  }
}

export function parseLiveWorktree(raw: unknown): LiveWorktreeInfo | null {
  const obj = asRecord(raw)
  if (!obj) return null
  const worktreeId = str(obj.worktreeId).trim() || str(obj.id).trim()
  const hostId = str(obj.hostId).trim()
  const repo = str(obj.repo).trim()
  const path = str(obj.path).trim()
  const branch = str(obj.branch).trim()
  const botName = str(obj.bot).trim()
  const displayName = str(obj.displayName).trim()
  const status = str(obj.status).trim()

  const linkedItems: Array<number | string> = []
  const linkedItemRefs: LiveWorktreeLinkedItemRef[] = []
  if (Array.isArray(obj.linkedItems)) {
    for (const entry of obj.linkedItems) {
      if (typeof entry === 'number' && Number.isSafeInteger(entry)) {
        linkedItems.push(entry)
        linkedItemRefs.push({ number: entry })
      } else if (typeof entry === 'string' && entry.trim()) {
        const t = entry.trim()
        if (/^https?:\/\//i.test(t)) {
          linkedItemRefs.push({ url: t })
        } else {
          linkedItems.push(t)
          const numMatch = t.match(/^#?(\d+)$/)
          if (numMatch) {
            const parsedNum = Number(numMatch[1])
            if (Number.isSafeInteger(parsedNum)) linkedItemRefs.push({ number: parsedNum })
          } else {
            linkedItemRefs.push({ uid: t })
          }
        }
      } else {
        const r = asRecord(entry)
        if (!r) continue
        const n = parsePositiveInt(r.number)
        const u = str(r.uid).trim()
        const provider = str(r.provider).trim()
        const type = str(r.type).trim()
        const kind = str(r.kind).trim()
        const url = str(r.url).trim()
        if (n !== undefined || u || provider || type || kind || url) {
          linkedItemRefs.push({
            ...(n !== undefined && { number: n }),
            ...(u && { uid: u }),
            ...(provider && { provider }),
            ...(type && { type }),
            ...(kind && { kind }),
            ...(url && { url })
          })
          const isExternal =
            (provider !== '' && provider.toLowerCase() !== 'agent-loft') ||
            (type !== '' && type.toLowerCase() !== 'item' && type.toLowerCase() !== 'bot_item') ||
            (kind !== '' && kind.toLowerCase() !== 'item' && kind.toLowerCase() !== 'bot_item') ||
            /^https?:\/\//i.test(url)
          if (!isExternal) {
            if (n !== undefined) linkedItems.push(n)
            else if (u) linkedItems.push(u)
          }
        }
      }
    }
  }

  const agents = Array.isArray(obj.agents)
    ? obj.agents.map(parseWorktreeAgent).filter((a): a is LiveWorktreeAgent => a !== null)
    : []
  if (!worktreeId && !branch && !displayName && agents.length === 0) return null
  return {
    ...(worktreeId && { worktreeId }),
    ...(hostId && { hostId }),
    ...(repo && { repo }),
    ...(path && { path }),
    ...(branch && { branch }),
    ...(botName && { bot: botName }),
    ...(displayName && { displayName }),
    ...(status && { status }),
    ...(linkedItems.length > 0 && { linkedItems }),
    ...(linkedItemRefs.length > 0 && { linkedItemRefs }),
    agents
  }
}

export function createBotBridge(run: RunCli = runCli): BotBridge {
  const botNameById = new Map<string, string>()

  async function call(args: string[], body?: string, timeoutMs?: number) {
    const raw = await run([...args, '--json'], body, timeoutMs)
    let envelope: RecordValue
    try {
      envelope = record(JSON.parse(raw))
    } catch {
      throw new Error('Agent Loft CLI 未返回有效 JSON')
    }
    if (envelope.ok !== true) {
      const e = record(envelope.error)
      throw new Error(
        [str(e.code), str(e.message)].filter(Boolean).join(' · ') || 'Agent Loft CLI 调用失败'
      )
    }
    return record(envelope.result)
  }

  async function listBots(): Promise<BotInfo[]> {
    const { bots } = await call(
      ['bot', 'list', '--environment', 'local'],
      undefined,
      LIVE_CLI_TIMEOUT_MS
    )
    check(Array.isArray(bots), 'Bot 列表格式无效')
    // The v1 RPC has no --on/--on-client routing. Never alias a remote Bot to a local name.
    return bots
      .map(record)
      .filter((b) => !b.server && !b.client)
      .map((b) => {
        const count = b.chats && record(b.chats).count
        const name = required(str(b.name), 'Bot 名称')
        const id = str(b.id).trim()
        if (id) botNameById.set(id, name)
        return {
          name,
          agent: str(b.agent),
          purpose: str(b.specialty),
          chatsCount: typeof count === 'number' ? count : 0,
          paused: b.paused === true
        }
      })
  }

  const listActiveBots: NonNullable<BotBridge['listActiveBots']> = Object.assign(
    async () => {
      const bots = await listBots()
      return bots.filter((b) => !b.paused)
    },
    { [DEFAULT_LIST_ACTIVE_BOTS]: true as const }
  )

  async function listBotItemsDetailed(
    botName: string,
    statuses: readonly string[] = ['in_progress', 'waiting', 'needs_you'],
    options?: { limit?: number; maxPages?: number; maxItems?: number }
  ): Promise<LiveBotItemsResult> {
    const safeBot = bot(botName)
    const safeStatuses = statuses
      .map((s) => s.trim())
      .filter((s) => /^[a-z_]+$/i.test(s))
      .join(',')
    const pageLimit = Math.max(1, Math.min(100, Math.floor(options?.limit ?? 15)))
    const maxPages = Math.max(1, Math.min(10, Math.floor(options?.maxPages ?? 4)))
    const maxItems = Math.max(1, Math.min(200, Math.floor(options?.maxItems ?? 60)))

    const collected: LiveBotItem[] = []
    let cursor: string | undefined
    let truncated = false
    let trailingCursor: string | undefined

    for (let page = 0; page < maxPages; page += 1) {
      const remaining = maxItems - collected.length
      if (remaining <= 0) {
        truncated = true
        break
      }
      const args = ['bot', 'item', 'list', '--environment', 'local', '--bot', safeBot]
      if (safeStatuses) {
        args.push('--status', safeStatuses)
      }
      args.push('--limit', String(Math.min(pageLimit, remaining)))
      if (cursor) {
        args.push('--cursor', cursor)
      }
      const result = await call(args, undefined, LIVE_CLI_TIMEOUT_MS)
      check(Array.isArray(result.items), 'Bot 任务列表响应缺少 items 数组')
      const resBotId = str(result.botId).trim()
      const resBotName = str(result.botName).trim() || safeBot
      if (resBotId && resBotName) botNameById.set(resBotId, resBotName)
      for (const rawItem of result.items) {
        const parsed = parseLiveBotItem(rawItem, safeBot, undefined, botNameById)
        if (parsed) collected.push(parsed)
      }
      const nextCursor = str(result.nextCursor).trim()
      const pageTruncated = result.truncated === true || result.hasMore === true
      if (!nextCursor || nextCursor === cursor) {
        if (pageTruncated) truncated = true
        break
      }
      if (collected.length >= maxItems || page + 1 >= maxPages) {
        truncated = true
        trailingCursor = nextCursor
        break
      }
      cursor = nextCursor
    }

    return {
      items: collected,
      truncated,
      ...(trailingCursor && { nextCursor: trailingCursor })
    }
  }

  async function listLiveWorktreesDetailed(
    since = '24h',
    limit = 30
  ): Promise<LiveWorktreesResult> {
    const safeSince = /^[0-9]+[smhdw]$/i.test(since.trim()) ? since.trim() : '24h'
    const safeLimit = Math.max(1, Math.min(100, Math.floor(limit)))
    const result = await call(
      [
        'worktree',
        'ps',
        '--environment',
        'local',
        '--since',
        safeSince,
        '--limit',
        String(safeLimit)
      ],
      undefined,
      LIVE_CLI_TIMEOUT_MS
    )
    check(Array.isArray(result.worktrees), 'Worktree 列表响应缺少 worktrees 数组')
    const worktrees = result.worktrees
      .map(parseLiveWorktree)
      .filter((wt): wt is LiveWorktreeInfo => wt !== null)
    const totalCount = parsePositiveInt(result.totalCount)
    const truncated =
      result.truncated === true ||
      (totalCount !== undefined && totalCount > result.worktrees.length)
    const rawHostScope = result.hostScope
    let hostScope: LiveWorktreeHostScope | string | undefined
    if (typeof rawHostScope === 'string') {
      hostScope = rawHostScope.trim() || undefined
    } else {
      const hsObj = asRecord(rawHostScope)
      if (hsObj) {
        const hostIds = Array.isArray(hsObj.hostIds)
          ? hsObj.hostIds.map((v) => str(v).trim()).filter(Boolean)
          : []
        const omittedHostIds = Array.isArray(hsObj.omittedHostIds)
          ? hsObj.omittedHostIds.map((v) => str(v).trim()).filter(Boolean)
          : []
        if (hostIds.length > 0 || omittedHostIds.length > 0) {
          hostScope = { hostIds, omittedHostIds }
        }
      }
    }
    return {
      worktrees,
      truncated,
      ...(result.partial === true && { partial: true }),
      ...(totalCount !== undefined && { totalCount }),
      ...(hostScope && { hostScope })
    }
  }

  return {
    list: listBots,
    listActiveBots,
    async chats(botName) {
      const { chats } = await call(['bot', 'chats', '--bot', bot(botName)])
      check(Array.isArray(chats), 'Bot 聊天列表格式无效')
      return chats
        .map(record)
        .filter((c) => !c.closed)
        .map((c) => ({
          chatId: required(str(c.id), '聊天 ID'),
          title: str(c.title),
          activeAgo: activeAgo(c.lastActivityAt),
          ...(str(c.lastAsked) && { lastAsk: str(c.lastAsked) }),
          ...(str(c.lastSaid) && { lastReply: str(c.lastSaid) }),
          isHome: c.home === true
        }))
    },
    async items(botName) {
      const result = await call([
        'bot',
        'item',
        'list',
        '--environment',
        'local',
        '--bot',
        bot(botName),
        '--all',
        '--limit',
        '30'
      ])
      const raw = result.items
      if (!Array.isArray(raw)) return []
      return raw.map(record).flatMap((item) => {
        const num = parsePositiveInt(item.number)
        const uid = str(item.uid).trim()
        const id = uid || (num !== undefined ? String(num) : str(item.id).trim())
        const title = str(item.title).trim()
        if (!id || !title) return []
        const summary =
          str(item.doneMeans).trim() ||
          str(item.description).trim() ||
          str(item.summary).trim() ||
          str(item.body).trim() ||
          str(item.note).trim()
        const chatObj = asRecord(item.chat)
        const chatId = str(chatObj?.id) || str(item.chatId) || str(item.chat_id)
        const links = Array.isArray(item.links)
          ? item.links
              .map((l) =>
                typeof l === 'string'
                  ? l
                  : l && typeof l === 'object'
                    ? str((l as RecordValue).ref) ||
                      str(asRecord((l as RecordValue).pr)?.url) ||
                      str((l as RecordValue).url)
                    : ''
              )
              .filter(Boolean)
          : undefined
        const updatedAt = parseTimestamp(item.lastActivityAt) ?? parseTimestamp(item.updatedAt)
        return [
          {
            id,
            title,
            status: str(item.status) || 'open',
            ...(summary && { summary }),
            ...(chatId && { chatId }),
            ...(links?.length && { links }),
            ...(updatedAt !== undefined && { updatedAt })
          }
        ]
      })
    },
    listBotItemsDetailed,
    async listBotItems(
      botName,
      statuses = ['in_progress', 'waiting', 'needs_you'],
      limit = 15
    ): Promise<LiveBotItem[]> {
      const res = await listBotItemsDetailed(botName, statuses, {
        limit,
        maxPages: 4,
        maxItems: 60
      })
      return res.items
    },
    async showBotItem(itemNumber: number): Promise<LiveBotItem | null> {
      check(Number.isSafeInteger(itemNumber) && itemNumber > 0, 'Item 编号必须是正整数')
      const result = await call(
        ['bot', 'item', 'show', String(itemNumber), '--environment', 'local'],
        undefined,
        LIVE_CLI_TIMEOUT_MS
      )
      if (result.item === null) return null
      const rawItem = result.item ?? result
      const siblingEvents = Array.isArray(result.events) ? result.events : undefined
      return parseLiveBotItem(rawItem, undefined, siblingEvents, botNameById)
    },
    listLiveWorktreesDetailed,
    async listLiveWorktrees(since = '24h', limit = 30): Promise<LiveWorktreeInfo[]> {
      const res = await listLiveWorktreesDetailed(since, limit)
      return res.worktrees
    },
    async send({ botName, chatId, mode, subject, body }) {
      check(mode === 'handoff' || mode === 'question', '派发模式无效')
      const args = ['orchestration', 'send', '--to', `bot:${bot(botName)}`]
      if (chatId !== undefined) {
        check(/^(?:chat:)?[a-zA-Z0-9_][a-zA-Z0-9_.~-]*$/.test(chatId), '聊天 ID 无效')
        args.push('--chat', chatId)
      }
      // Use an argv vector and stdin. No shell interpolation and no message body in ps.
      args.push('--type', mode, '--subject', subject, '--body-file', '-', '--full')
      const result = await call(args, body)
      const message = result.message ? record(result.message) : {}
      const messageId = required(str(message.id) || str(result.messageId), '发送回执消息 ID')
      const recipient = str(message.to_handle).match(/^agent_loft_session_id:(.+)$/)?.[1]
      const target = str(result.chatId) || str(message.chatId) || recipient
      return { messageId, ...(target && { chatId: target }) }
    }
  }
}

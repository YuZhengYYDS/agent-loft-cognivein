/**
 * Pure projection engine for CogniVein v0.4.0 Live Mission Sync.
 * Transforms read-only Agent Loft CLI payloads (`bot item list/show` + `worktree ps`)
 * into deterministic, schema-valid, in-memory read-only `CogniVeinSandbox` mirrors.
 */

import { compileContextBrief, validateDocument } from './graph'
import type {
  BranchArtifact,
  BranchNode,
  BranchReply,
  BranchWorkItem,
  CogniVeinSandbox,
  LiveBotItem,
  LiveBotItemEvent,
  LiveBotItemLink,
  LiveMissionItemStatus,
  LiveMissionMeta,
  LiveSyncMeta,
  LiveWorktreeAgent,
  LiveWorktreeInfo,
  LiveWorktreeLinkedItemRef,
  MainNode
} from './types'

const CHILD_LANE_COLORS: readonly BranchNode['laneColor'][] = [
  'indigo',
  'emerald',
  'violet',
  'amber',
  'rose',
  'teal'
]

const STATUS_LABELS: Record<LiveMissionItemStatus, string> = {
  in_progress: '进行中',
  needs_you: '待拍板',
  waiting: '等待中'
}

const MAX_TIMELINE_EVENTS = 10
const MAX_TEXT_CHARS = 240
const MAX_REPLY_CHARS = 1200

export function isLiveMissionSandbox(sandbox: CogniVeinSandbox | null | undefined): boolean {
  return sandbox?.liveMission?.readonly === true
}

export function isActiveLiveStatus(status: string): status is LiveMissionItemStatus {
  return status === 'in_progress' || status === 'waiting' || status === 'needs_you'
}

function shortHash(input: string): string {
  let hash = 0x811c9dc5
  for (let i = 0; i < input.length; i += 1) {
    hash ^= input.charCodeAt(i)
    hash = Math.imul(hash, 0x01000193)
  }
  return (hash >>> 0).toString(16).padStart(8, '0')
}

function normalizeUrl(url: string): string {
  return url.trim().replace(/\/+$/, '')
}

export function resolveLiveMirrorSandboxId(
  itemNumber: number,
  itemUid: string | undefined,
  reservedIds?: ReadonlySet<string>
): string {
  const primary = `live_item_${itemNumber}`
  if (!reservedIds?.has(primary)) return primary
  const mirror = `live_mirror_item_${itemNumber}`
  if (!reservedIds.has(mirror)) return mirror
  if (itemUid?.trim()) {
    const withUid = `live_mirror_item_${itemNumber}_${shortHash(itemUid.trim())}`
    if (!reservedIds.has(withUid)) return withUid
  }
  let suffix = 2
  while (reservedIds.has(`live_mirror_item_${itemNumber}_${suffix}`)) {
    suffix += 1
  }
  return `live_mirror_item_${itemNumber}_${suffix}`
}

function truncate(text: string, maxChars = MAX_TEXT_CHARS): string {
  const cleaned = text.replace(/\r\n?/g, '\n').trim()
  if (cleaned.length <= maxChars) return cleaned
  return `${cleaned.slice(0, Math.max(1, maxChars - 1)).trimEnd()}…`
}

function oneLine(text: string, maxChars = MAX_TEXT_CHARS): string {
  return truncate(text.replace(/\s+/g, ' '), maxChars)
}

function sanitizeIdPart(raw: string, fallback: string): string {
  const cleaned = raw
    .trim()
    .replace(/[^a-zA-Z0-9_.~-]+/g, '_')
    .replace(/^_+|_+$/g, '')
    .slice(0, 48)
  return cleaned || fallback
}

function computeSealHash(
  branchId: string,
  conclusion: string,
  constraints: readonly string[]
): string {
  const payload = `${branchId}\n${conclusion.trim()}\n${constraints.map((c) => c.trim()).join('\n')}`
  let hash = 0x811c9dc5
  for (let i = 0; i < payload.length; i += 1) {
    hash ^= payload.charCodeAt(i)
    hash = Math.imul(hash, 0x01000193)
  }
  return (hash >>> 0).toString(16).padStart(8, '0')
}

export function inferDispatchRole(title: string): 'coder' | 'reviewer' | 'researcher' {
  const lower = title.toLowerCase()
  if (/(review|audit|qa|verify|check|blind|审|验|查|评)/i.test(lower)) return 'reviewer'
  if (/(research|investigate|explore|plan|design|survey|调研|排查|方案|设计)/i.test(lower)) {
    return 'researcher'
  }
  return 'coder'
}

function itemRichnessScore(item: LiveBotItem): number {
  let score = 0
  score += (item.events?.length ?? 0) * 10
  score += (item.links?.length ?? 0) * 5
  for (const link of item.links ?? []) {
    if (link.report?.body) score += 4
    if (link.pr?.url) score += 2
  }
  if (item.doneMeans) score += 2
  if (item.description) score += 2
  if (item.question?.text || item.question?.gist) score += 2
  if (item.wait?.text) score += 1
  return score
}

function itemActivityTime(item: LiveBotItem): number {
  return Math.max(item.lastActivityAt ?? 0, item.updatedAt ?? 0, item.createdAt ?? 0)
}

/**
 * Deduplicates items across multiple bots by integer `number`, preferring the richest payload
 * (and newest activity timestamp on ties). Never blends fields across mismatched `uid`s.
 */
export function deduplicateLiveItems(items: readonly LiveBotItem[]): LiveBotItem[] {
  const byNumber = new Map<number, LiveBotItem>()
  for (const item of items) {
    if (!Number.isSafeInteger(item.number) || item.number < 0) continue
    if (!isActiveLiveStatus(item.status)) continue
    const existing = byNumber.get(item.number)
    if (!existing) {
      byNumber.set(item.number, item)
      continue
    }
    const existingScore = itemRichnessScore(existing)
    const nextScore = itemRichnessScore(item)
    const nextWins =
      nextScore > existingScore ||
      (nextScore === existingScore && itemActivityTime(item) > itemActivityTime(existing))
    const uidMismatch = Boolean(existing.uid && item.uid && existing.uid !== item.uid)
    if (uidMismatch) {
      // Never bleed wait/question/links across two different UIDs sharing a number.
      if (nextWins) byNumber.set(item.number, item)
      continue
    }
    if (nextWins) {
      byNumber.set(item.number, {
        ...existing,
        ...item,
        owner: item.owner ?? existing.owner,
        assignee: item.assignee ?? existing.assignee,
        chat: item.chat ?? existing.chat,
        links: item.links !== undefined ? item.links : existing.links,
        events: item.events !== undefined ? item.events : existing.events
      })
    }
  }
  return Array.from(byNumber.values())
}

function isAgentWorking(agent: LiveWorktreeAgent): boolean {
  const s = (agent.state ?? '').trim().toLowerCase()
  return s === 'working' || s === 'running' || s === 'busy' || s === 'active' || s === 'thinking'
}

function isVerifiedLocalWorktree(wt: LiveWorktreeInfo): boolean {
  return wt.hostId?.trim() === 'local'
}

function isVerifiedLocalAgent(wt: LiveWorktreeInfo, agent: LiveWorktreeAgent): boolean {
  if (!isVerifiedLocalWorktree(wt)) return false
  if (agent.hostId && agent.hostId.trim() !== 'local') return false
  return true
}

function agentIdentityKey(wt: LiveWorktreeInfo, agent: LiveWorktreeAgent): string {
  const host = wt.hostId?.trim() || 'local'
  if (agent.loftSessionId?.trim()) return `session:${host}:${agent.loftSessionId.trim()}`
  if (agent.dispatchId?.trim()) return `dispatch:${host}:${agent.dispatchId.trim()}`
  if (agent.paneKey?.trim())
    return `pane:${host}:${wt.worktreeId?.trim() || ''}:${agent.paneKey.trim()}`
  return ''
}

export interface AgentProvenanceOwner {
  itemKey: string
  dispatchRef: string
  dispatchLatest: string
  loftSessionId?: string
  lastContentDigest?: string
}

export interface CompletedDispatchOwner {
  itemKey: string
  dispatchRef: string
  dispatchLatest: string
  worktreeId?: string
}

export interface MatchedAgentOwnerRecord {
  keys: string[]
  owner: AgentProvenanceOwner
  viaTier0: boolean
  explicitWorktreeItemMatch?: boolean
  explicitWorktreeItemMismatch?: boolean
}

export function extractAgentProvenanceKeys(
  wt: LiveWorktreeInfo,
  agent: LiveWorktreeAgent
): string[] {
  const host = wt.hostId?.trim() || 'local'
  const keys: string[] = []
  const sessionId = agent.loftSessionId?.trim() || ''
  const dispatchId = agent.dispatchId?.trim() || ''
  const dispatchRef = agent.dispatchRef?.trim() || ''
  const paneKey = agent.paneKey?.trim() || ''
  if (sessionId) keys.push(`session:${host}:${sessionId}`)
  if (dispatchId) keys.push(`dispatch:${host}:${dispatchId}`)
  if (dispatchRef && dispatchRef !== dispatchId) keys.push(`dispatch:${host}:${dispatchRef}`)
  if (paneKey) keys.push(`pane:${host}:${wt.worktreeId?.trim() || ''}:${paneKey}`)
  return keys
}

export function computeAgentContentDigest(wt: LiveWorktreeInfo, agent: LiveWorktreeAgent): string {
  return JSON.stringify([
    wt.worktreeId ?? '',
    wt.branch ?? '',
    agent.loftSessionId ?? '',
    agent.paneKey ?? '',
    agent.taskTitle ?? '',
    agent.prompt ?? '',
    agent.lastAssistantMessage ?? '',
    agent.toolName ?? '',
    agent.toolInput ?? '',
    agent.updatedAt ?? 0
  ])
}

function isSameDispatchOwner(
  owner: { itemKey: string; dispatchRef: string; dispatchLatest: string },
  candidate: { itemKey: string; dispatchRef: string; dispatchLatest: string }
): boolean {
  if (owner.dispatchRef || candidate.dispatchRef) {
    if (owner.dispatchRef !== candidate.dispatchRef) return false
    if (candidate.dispatchLatest && owner.dispatchLatest !== candidate.dispatchLatest) {
      return false
    }
    return true
  }
  if (owner.dispatchLatest || candidate.dispatchLatest) {
    return owner.dispatchLatest === candidate.dispatchLatest
  }
  return owner.itemKey === candidate.itemKey
}

function isSettledDispatchState(state: string | undefined): boolean {
  const st = (state || '').trim().toLowerCase()
  return (
    st === 'completed' ||
    st === 'failed' ||
    st === 'done' ||
    st === 'canceled' ||
    st === 'cancelled'
  )
}

function collectCompletedDispatchOwners(
  rawItems: readonly LiveBotItem[],
  base?: ReadonlyMap<string, CompletedDispatchOwner>
): Map<string, CompletedDispatchOwner> {
  const map = new Map<string, CompletedDispatchOwner>(base ?? [])
  for (const item of rawItems) {
    if (!Number.isSafeInteger(item.number) || item.number < 0) continue
    const itemClosed = !isActiveLiveStatus(item.status)
    const itemKey = `${item.number}:${item.uid?.trim() ?? ''}`
    for (const link of item.links ?? []) {
      if (!isDispatchLink(link)) continue
      if (!itemClosed && !isSettledDispatchState(link.state)) continue
      const dispatchRef = link.ref?.trim() || ''
      const dispatchLatest = typeof link.latest === 'string' ? link.latest.trim() : ''
      if (!dispatchRef && !dispatchLatest) continue
      const worktreeId = link.worktreeId?.trim() || undefined
      const owner: CompletedDispatchOwner = {
        itemKey,
        dispatchRef,
        dispatchLatest,
        ...(worktreeId ? { worktreeId } : {})
      }
      if (dispatchRef) map.set(dispatchRef, owner)
      if (dispatchLatest) map.set(dispatchLatest, owner)
    }
  }
  return map
}

type CompletedDispatchExclusion = 'none' | 'direct' | 'closed-pane'

function checkAgentCompletedDispatchExclusion(
  wt: LiveWorktreeInfo,
  agent: LiveWorktreeAgent,
  candidate: { itemKey: string; dispatchRef: string; dispatchLatest: string },
  completedByToken?: ReadonlyMap<string, CompletedDispatchOwner>,
  agentProvenanceByKey?: ReadonlyMap<string, AgentProvenanceOwner>
): CompletedDispatchExclusion {
  if (!completedByToken || completedByToken.size === 0) return 'none'
  const directTokens = [
    agent.dispatchId?.trim() || '',
    agent.dispatchRef?.trim() || '',
    agent.loftSessionId?.trim() || ''
  ].filter(Boolean)
  for (const token of directTokens) {
    const owner = completedByToken.get(token)
    if (owner && !isSameDispatchOwner(owner, candidate)) {
      return 'direct'
    }
  }
  const paneKey = agent.paneKey?.trim() || ''
  if (paneKey) {
    const owner = completedByToken.get(paneKey)
    if (owner && !isSameDispatchOwner(owner, candidate)) {
      const host = wt.hostId?.trim() || 'local'
      const wtId = wt.worktreeId?.trim() || ''
      const wtIdMismatch = Boolean(owner.worktreeId && wtId && owner.worktreeId !== wtId)
      if (!wtIdMismatch) {
        const sessionId = agent.loftSessionId?.trim() || ''
        const paneProvenance = agentProvenanceByKey?.get(`pane:${host}:${wtId}:${paneKey}`)
        if (paneProvenance) {
          if (
            isSameDispatchOwner(paneProvenance, candidate) &&
            (!paneProvenance.loftSessionId ||
              !sessionId ||
              paneProvenance.loftSessionId === sessionId)
          ) {
            return 'none'
          }
          if (
            sessionId &&
            paneProvenance.loftSessionId &&
            paneProvenance.loftSessionId !== sessionId
          ) {
            return 'none'
          }
        }
        return 'closed-pane'
      }
    }
  }
  return 'none'
}

function isAgentOwnedByDifferentDispatch(
  wt: LiveWorktreeInfo,
  agent: LiveWorktreeAgent,
  candidate: { itemKey: string; dispatchRef: string; dispatchLatest: string },
  agentProvenanceByKey?: ReadonlyMap<string, AgentProvenanceOwner>
): boolean {
  if (!agentProvenanceByKey || agentProvenanceByKey.size === 0) return false
  const host = wt.hostId?.trim() || 'local'
  const sessionId = agent.loftSessionId?.trim() || ''
  const dispatchId = agent.dispatchId?.trim() || ''
  const dispatchRef = agent.dispatchRef?.trim() || ''
  const paneKey = agent.paneKey?.trim() || ''
  const wtId = wt.worktreeId?.trim() || ''

  const directKeys: string[] = []
  if (sessionId) directKeys.push(`session:${host}:${sessionId}`)
  if (dispatchId) directKeys.push(`dispatch:${host}:${dispatchId}`)
  if (dispatchRef && dispatchRef !== dispatchId) directKeys.push(`dispatch:${host}:${dispatchRef}`)

  for (const key of directKeys) {
    const owner = agentProvenanceByKey.get(key)
    if (owner && !isSameDispatchOwner(owner, candidate)) {
      return true
    }
  }

  if (paneKey) {
    const paneRecordKey = `pane:${host}:${wtId}:${paneKey}`
    const owner = agentProvenanceByKey.get(paneRecordKey)
    if (owner && !isSameDispatchOwner(owner, candidate)) {
      if (sessionId && owner.loftSessionId && owner.loftSessionId !== sessionId) {
        return false
      }
      return true
    }
  }

  return false
}

function isAgentAmbiguousClosedSession(
  wt: LiveWorktreeInfo,
  agent: LiveWorktreeAgent,
  ambiguousClosedSessionKeys?: ReadonlySet<string>
): boolean {
  if (!ambiguousClosedSessionKeys || ambiguousClosedSessionKeys.size === 0) return false
  const sessionId = agent.loftSessionId?.trim() || ''
  if (!sessionId) return false
  const host = wt.hostId?.trim() || 'local'
  return (
    ambiguousClosedSessionKeys.has(`session:${host}:${sessionId}`) ||
    ambiguousClosedSessionKeys.has(sessionId)
  )
}

function isExternalLinkedAttachment(
  ref: NonNullable<LiveWorktreeInfo['linkedItemRefs']>[number]
): boolean {
  const provider = (ref.provider ?? '').trim().toLowerCase()
  const type = (ref.type ?? '').trim().toLowerCase()
  const kind = (ref.kind ?? '').trim().toLowerCase()
  const url = (ref.url ?? '').trim()
  if (provider && provider !== 'agent-loft') return true
  if (type && type !== 'item' && type !== 'bot_item') return true
  if (kind && kind !== 'item' && kind !== 'bot_item') return true
  if (/^https?:\/\//i.test(url)) return true
  return false
}

function isExplicitBotItemRef(
  ref: NonNullable<LiveWorktreeInfo['linkedItemRefs']>[number]
): boolean {
  if (isExternalLinkedAttachment(ref)) return false
  const provider = (ref.provider ?? '').trim().toLowerCase()
  const type = (ref.type ?? '').trim().toLowerCase()
  const kind = (ref.kind ?? '').trim().toLowerCase()
  return (
    kind === 'item' ||
    kind === 'bot_item' ||
    type === 'item' ||
    type === 'bot_item' ||
    provider === 'agent-loft'
  )
}

function worktreeLinkedToItem(wt: LiveWorktreeInfo, item: LiveBotItem): boolean {
  if (!isVerifiedLocalWorktree(wt)) return false
  if (wt.linkedItemRefs?.length) {
    for (const ref of wt.linkedItemRefs) {
      if (isExternalLinkedAttachment(ref)) continue
      const hasMismatchedUid = Boolean(ref.uid && item.uid && ref.uid !== item.uid)
      if (hasMismatchedUid) continue
      const hasMatchingUid = Boolean(ref.uid && item.uid && ref.uid === item.uid)
      if (hasMatchingUid) {
        if (ref.number === undefined || ref.number === item.number) return true
        continue
      }
      if (isExplicitBotItemRef(ref)) {
        if (ref.number !== undefined && ref.number === item.number) return true
      }
    }
    return false
  }
  if (!wt.linkedItems?.length || !item.uid) return false
  for (const linked of wt.linkedItems) {
    if (typeof linked === 'string' && linked.trim() === item.uid) {
      return true
    }
  }
  return false
}

function isLocalHostToken(value: string | undefined): boolean {
  const trimmed = value?.trim().toLowerCase()
  return !trimmed || trimmed === 'local'
}

function isRemoteDispatchLink(link: LiveBotItemLink): boolean {
  return (
    !isLocalHostToken(link.hostId) ||
    !isLocalHostToken(link.host) ||
    !isLocalHostToken(link.hostEnvironmentId)
  )
}

function isDispatchLink(link: LiveBotItemLink): boolean {
  return link.kind?.trim().toLowerCase() === 'dispatch'
}

function dispatchLinkScore(link: LiveBotItemLink): number {
  let score = 0
  const latestStr = typeof link.latest === 'string' ? link.latest.trim() : ''
  const isChainHead = !latestStr || latestStr === link.ref.trim()
  if (isChainHead) score += 15
  if (link.latest === true) score += 10
  const st = (link.state || '').toLowerCase()
  if (st === 'working' || st === 'running') score += 5
  else if (st === 'completed' || st === 'failed') score += 4
  if (link.report?.body) score += 3
  if (link.report?.subject) score += 2
  if (link.pr?.url) score += 2
  if (link.title) score += 1
  return score
}

function dispatchHostKey(link: LiveBotItemLink): string {
  if (!isRemoteDispatchLink(link)) return 'local'
  return [
    link.hostId?.trim().toLowerCase() || '',
    link.host?.trim().toLowerCase() || '',
    link.hostEnvironmentId?.trim().toLowerCase() || ''
  ].join('|')
}

function deduplicateDispatchLinks(links: readonly LiveBotItemLink[]): LiveBotItemLink[] {
  const nextByHostRef = new Map<string, string>()
  for (const link of links) {
    if (!isDispatchLink(link)) continue
    const ref = link.ref.trim()
    const latestRef = typeof link.latest === 'string' ? link.latest.trim() : ''
    if (ref && latestRef && latestRef !== ref) {
      nextByHostRef.set(`${dispatchHostKey(link)}::${ref}`, latestRef)
    }
  }
  const resolveChainKey = (link: LiveBotItemLink): string => {
    const hostKey = dispatchHostKey(link)
    let cur =
      typeof link.latest === 'string' && link.latest.trim() ? link.latest.trim() : link.ref.trim()
    const visited = new Set<string>()
    while (cur && !visited.has(cur) && nextByHostRef.has(`${hostKey}::${cur}`)) {
      visited.add(cur)
      cur = nextByHostRef.get(`${hostKey}::${cur}`)!
    }
    return cur ? `${hostKey}::${cur}` : ''
  }

  const byChain = new Map<string, LiveBotItemLink>()
  for (const link of links) {
    if (!isDispatchLink(link)) continue
    const key = resolveChainKey(link)
    if (!key) continue
    const existing = byChain.get(key)
    if (!existing) {
      byChain.set(key, link)
      continue
    }
    const existingScore = dispatchLinkScore(existing)
    const nextScore = dispatchLinkScore(link)
    const existingTs = existing.settledAt ?? existing.startedAt ?? 0
    const nextTs = link.settledAt ?? link.startedAt ?? 0
    if (nextScore > existingScore || (nextScore === existingScore && nextTs > existingTs)) {
      byChain.set(key, {
        ...existing,
        ...link,
        report: link.report ?? existing.report,
        pr: link.pr ?? existing.pr
      })
    } else {
      byChain.set(key, {
        ...existing,
        report: existing.report ?? link.report,
        pr: existing.pr ?? link.pr
      })
    }
  }
  return Array.from(byChain.values())
}

function matchAgentForDispatchLink(
  link: LiveBotItemLink,
  localWorktrees: readonly LiveWorktreeInfo[],
  usedAgentKeys: ReadonlySet<string>
): { worktree: LiveWorktreeInfo; agent: LiveWorktreeAgent; key: string } | null {
  // Reject remote dispatches from pulling local worktree ps agent content.
  if (isRemoteDispatchLink(link)) return null

  const candidateIds = new Set<string>()
  const ref = link.ref.trim()
  if (ref) candidateIds.add(ref)
  if (typeof link.latest === 'string' && link.latest.trim()) {
    candidateIds.add(link.latest.trim())
  }
  if (candidateIds.size === 0) return null

  const linkWtId = link.worktreeId?.trim() || ''
  const linkState = (link.state || '').trim().toLowerCase()
  const isSettled = linkState === 'completed' || linkState === 'failed'

  let best: {
    tier: number
    subScore: number
    updatedAt: number
    worktree: LiveWorktreeInfo
    agent: LiveWorktreeAgent
    key: string
  } | null = null

  for (const wt of localWorktrees) {
    if (!isVerifiedLocalWorktree(wt)) continue
    const wtIdMismatch = Boolean(
      linkWtId && wt.worktreeId?.trim() && wt.worktreeId.trim() !== linkWtId
    )

    for (const agent of wt.agents) {
      if (!isVerifiedLocalAgent(wt, agent)) continue
      const key = agentIdentityKey(wt, agent)
      if (key && usedAgentKeys.has(key)) continue

      const agentDispatchId = agent.dispatchId?.trim() || ''
      const agentSessionId = agent.loftSessionId?.trim() || ''
      const agentPaneKey = agent.paneKey?.trim() || ''

      // Strictly require verified dispatch/session/pane identity; never match solely by
      // pr.worktreeId or same agentType + colliding item number.
      const matchesDispatchOrSession = Boolean(
        (agentDispatchId && candidateIds.has(agentDispatchId)) ||
        (agentSessionId && candidateIds.has(agentSessionId))
      )
      const matchesPane = Boolean(!wtIdMismatch && agentPaneKey && candidateIds.has(agentPaneKey))

      const tier = matchesDispatchOrSession ? 2 : matchesPane ? 1 : 0
      if (tier === 0) continue

      let subScore = 0
      if (
        link.agent &&
        agent.agentType &&
        agent.agentType.trim().toLowerCase() === link.agent.trim().toLowerCase()
      ) {
        subScore += 2
      }
      if (!isSettled && isAgentWorking(agent)) {
        subScore += 1
      }
      const updatedAt = agent.updatedAt ?? 0

      if (
        !best ||
        tier > best.tier ||
        (tier === best.tier && subScore > best.subScore) ||
        (tier === best.tier && subScore === best.subScore && updatedAt > best.updatedAt)
      ) {
        best = { tier, subScore, updatedAt, worktree: wt, agent, key }
      }
    }
  }

  return best ? { worktree: best.worktree, agent: best.agent, key: best.key } : null
}

function buildEventWorkItem(
  ev: LiveBotItemEvent,
  itemNumber: number,
  index: number,
  fallbackActor: string,
  fallbackTs: number
): BranchWorkItem | null {
  const text = ev.summary || ev.text || ev.body || ''
  if (!text.trim()) return null
  const kindRaw = (ev.kind || ev.type || '').toLowerCase()
  const kind: BranchWorkItem['kind'] =
    kindRaw.includes('decision') || kindRaw.includes('answer')
      ? 'decision'
      : kindRaw.includes('test')
        ? 'test'
        : kindRaw.includes('code') || kindRaw.includes('pr')
          ? 'code'
          : 'note'
  const status: BranchWorkItem['status'] =
    kindRaw.includes('block') || kindRaw.includes('fail')
      ? 'blocked'
      : kindRaw.includes('wait') || kindRaw.includes('question') || kindRaw.includes('needs_you')
        ? 'in_progress'
        : 'done'
  const actor = ev.actor || ev.author || fallbackActor
  const timestamp = ev.at ?? ev.createdAt ?? fallbackTs + index
  return {
    id: `w_item_${itemNumber}_ev_${sanitizeIdPart(ev.id || String(index), String(index))}`,
    kind,
    status,
    title: oneLine(text, 96),
    ...(text.length > 96 && { detail: truncate(text, MAX_TEXT_CHARS) }),
    actor,
    timestamp
  }
}

function parseMatchTitle(raw: string | undefined): { text: string; truncated: boolean } {
  if (!raw) return { text: '', truncated: false }
  const collapsed = raw.trim().replace(/\s+/g, ' ')
  if (!collapsed) return { text: '', truncated: false }
  const stripped = collapsed.replace(/(?:\.{3}|…)+$/, '').trim()
  const truncated = stripped.length < collapsed.length
  return { text: stripped.toLowerCase(), truncated }
}

function titlesMatchForTier0(
  linkTitle: string | undefined,
  agentTitle: string | undefined
): boolean {
  const a = parseMatchTitle(linkTitle)
  const b = parseMatchTitle(agentTitle)
  if (!a.text || !b.text) return false
  if (!a.truncated && !b.truncated) {
    return a.text === b.text
  }
  if (a.text === b.text) {
    return a.truncated === b.truncated || a.text.length >= 24
  }
  if (a.text.length < b.text.length) {
    return a.truncated && a.text.length >= 24 && b.text.startsWith(a.text)
  }
  if (b.text.length < a.text.length) {
    return b.truncated && b.text.length >= 24 && a.text.startsWith(b.text)
  }
  return false
}

function isLinkActivelyWorking(link: LiveBotItemLink): boolean {
  const s = (link.state || '').trim().toLowerCase()
  return s === 'working' || s === 'running'
}

function isExternalWorktreeLinkedItemRef(ref: LiveWorktreeLinkedItemRef): boolean {
  const provider = (ref.provider || '').trim().toLowerCase()
  const type = (ref.type || '').trim().toLowerCase()
  const kind = (ref.kind || '').trim().toLowerCase()
  const url = (ref.url || '').trim()
  return (
    (provider !== '' && provider !== 'agent-loft') ||
    (type !== '' && type !== 'item' && type !== 'bot_item') ||
    (kind !== '' && kind !== 'item' && kind !== 'bot_item') ||
    /^https?:\/\//i.test(url)
  )
}

interface ExplicitBotItemRef {
  number?: number
  uid?: string
}

function extractExplicitBotItemLinks(wt: LiveWorktreeInfo): ExplicitBotItemRef[] {
  const refs: ExplicitBotItemRef[] = []
  if (wt.linkedItemRefs && wt.linkedItemRefs.length > 0) {
    for (const ref of wt.linkedItemRefs) {
      if (isExternalWorktreeLinkedItemRef(ref)) continue
      const num =
        typeof ref.number === 'number' && Number.isSafeInteger(ref.number) && ref.number > 0
          ? ref.number
          : undefined
      const uid = typeof ref.uid === 'string' && ref.uid.trim() ? ref.uid.trim() : undefined
      if (num !== undefined || uid !== undefined) {
        refs.push({ ...(num !== undefined && { number: num }), ...(uid !== undefined && { uid }) })
      }
    }
    return refs
  }
  for (const entry of wt.linkedItems ?? []) {
    if (typeof entry === 'number' && Number.isSafeInteger(entry) && entry > 0) {
      refs.push({ number: entry })
    } else if (typeof entry === 'string') {
      const t = entry.trim()
      if (!t || /^https?:\/\//i.test(t)) continue
      const m = t.match(/^#?(\d+)$/)
      if (m) {
        const parsed = Number(m[1])
        if (Number.isSafeInteger(parsed) && parsed > 0) refs.push({ number: parsed })
      } else {
        refs.push({ uid: t })
      }
    }
  }
  return refs
}

function explicitBotItemRefMatchesItem(
  ref: ExplicitBotItemRef,
  itemNumber: number,
  itemUid: string
): boolean {
  if (ref.number !== undefined && ref.number !== itemNumber) return false
  if (ref.uid !== undefined && (!itemUid || ref.uid !== itemUid)) return false
  return ref.number !== undefined || ref.uid !== undefined
}

function explicitBotItemRefConflictsWithItem(
  ref: ExplicitBotItemRef,
  itemNumber: number,
  itemUid: string
): boolean {
  if (ref.number !== undefined && ref.number === itemNumber && ref.uid !== undefined) {
    return !itemUid || ref.uid !== itemUid
  }
  if (ref.uid !== undefined && itemUid && ref.uid === itemUid && ref.number !== undefined) {
    return ref.number !== itemNumber
  }
  return false
}

function worktreeExplicitlyMatchesItemCleanly(
  wt: LiveWorktreeInfo,
  itemNumber: number,
  itemUid: string,
  itemOwnerBot?: string
): boolean {
  const normalizedUid = itemUid.trim()
  const wtBot = wt.bot?.trim().toLowerCase() || ''
  const ownerBot = itemOwnerBot?.trim().toLowerCase() || ''
  if (wtBot && ownerBot && wtBot !== ownerBot) return false

  if (wt.linkedItemRefs && wt.linkedItemRefs.length > 0) {
    let hasExplicitMatch = false
    for (const ref of wt.linkedItemRefs) {
      if (isExternalWorktreeLinkedItemRef(ref)) continue
      const num =
        typeof ref.number === 'number' && Number.isSafeInteger(ref.number) && ref.number > 0
          ? ref.number
          : undefined
      const uid = typeof ref.uid === 'string' && ref.uid.trim() ? ref.uid.trim() : undefined
      if (num === undefined && uid === undefined) continue
      const parsedRef: ExplicitBotItemRef = {
        ...(num !== undefined && { number: num }),
        ...(uid !== undefined && { uid })
      }
      if (explicitBotItemRefConflictsWithItem(parsedRef, itemNumber, normalizedUid)) {
        return false
      }
      if (!explicitBotItemRefMatchesItem(parsedRef, itemNumber, normalizedUid)) {
        return false
      }
      if (
        isExplicitBotItemRef(ref) ||
        (uid !== undefined && normalizedUid !== '' && uid === normalizedUid)
      ) {
        hasExplicitMatch = true
      }
    }
    return hasExplicitMatch
  }

  if (wt.linkedItems && wt.linkedItems.length > 0 && normalizedUid) {
    let hasUidMatch = false
    for (const entry of wt.linkedItems) {
      if (typeof entry === 'number' && Number.isSafeInteger(entry) && entry > 0) {
        if (entry !== itemNumber) return false
      } else if (typeof entry === 'string') {
        const t = entry.trim()
        if (!t || /^https?:\/\//i.test(t)) continue
        const m = t.match(/^#?(\d+)$/)
        if (m) {
          if (Number(m[1]) !== itemNumber) return false
        } else if (t === normalizedUid) {
          hasUidMatch = true
        } else {
          return false
        }
      }
    }
    return hasUidMatch
  }

  return false
}

function worktreeExplicitlyTargetsDifferentItem(
  wt: LiveWorktreeInfo,
  itemNumber: number,
  itemUid: string
): boolean {
  const normalizedUid = itemUid.trim()
  const refs = extractExplicitBotItemLinks(wt)
  if (refs.length === 0) return false
  if (refs.some((ref) => explicitBotItemRefConflictsWithItem(ref, itemNumber, normalizedUid))) {
    return true
  }
  return !refs.some((ref) => explicitBotItemRefMatchesItem(ref, itemNumber, normalizedUid))
}

interface Tier0MatchCandidate {
  worktree: LiveWorktreeInfo
  agent: LiveWorktreeAgent
  key: string
}

/**
 * Strict, fail-closed Tier-0 fallback for Agent Loft 1.8.1 where `worktree ps` omits
 * `dispatchId`/`dispatchRef`. Matches ONLY local actively-working dispatch links to
 * verified-local actively-working agents when candidate sets are complete, ALL identity
 * anchors (`wt.bot` == `item.owner`, `agent.agentType` == `link.agent`) are present and
 * equal, no conflicting explicit identity exists, and titles match with global 1-to-1 uniqueness.
 */
function buildTier0FallbackMatches(
  items: readonly LiveBotItem[],
  localWorktrees: readonly LiveWorktreeInfo[],
  freshBotsNormalized?: ReadonlySet<string>,
  identityConflictedItemKeys?: ReadonlySet<string>,
  agentProvenanceByKey?: ReadonlyMap<string, AgentProvenanceOwner>,
  completedDispatchOwnersByToken?: ReadonlyMap<string, CompletedDispatchOwner>,
  ambiguousClosedSessionKeys?: ReadonlySet<string>
): Map<string, Tier0MatchCandidate> {
  const result = new Map<string, Tier0MatchCandidate>()
  if (items.length === 0 || localWorktrees.length === 0) return result

  // First reserve any agent keys that already have a strict Tier-2/Tier-1 identity match.
  const identityClaimedKeys = new Set<string>()
  const conflictedLinkKeys = new Set<string>()
  const pendingLinks: Array<{
    linkKey: string
    itemNumber: number
    itemUid: string
    ownerBot: string
    link: LiveBotItemLink
  }> = []

  for (const item of items) {
    if (!isActiveLiveStatus(item.status)) continue
    const ownerBot = (item.owner?.name?.trim() || '').toLowerCase()
    const itemIdentityKey = `${item.number}:${item.uid?.trim() ?? ''}`
    const isIdentityConflicted = identityConflictedItemKeys?.has(itemIdentityKey) === true
    const dispatchLinks = deduplicateDispatchLinks(item.links ?? [])
    for (let li = 0; li < dispatchLinks.length; li += 1) {
      const link = dispatchLinks[li]
      const identityMatch = matchAgentForDispatchLink(link, localWorktrees, identityClaimedKeys)
      if (identityMatch) {
        if (identityMatch.key) identityClaimedKeys.add(identityMatch.key)
        continue
      }
      if (!ownerBot) continue
      if (freshBotsNormalized && !freshBotsNormalized.has(ownerBot)) continue
      if (isRemoteDispatchLink(link) || !isLinkActivelyWorking(link)) continue
      if (!link.agent?.trim()) continue
      if (!parseMatchTitle(link.title).text) continue
      const linkKey = `${item.number}:${item.uid ?? ''}:${li}:${link.ref.trim()}`
      if (isIdentityConflicted) {
        // Retain conflicted items as Tier-0 title competitors so another item sharing the same
        // title still sees ambiguity (tie -> fail closed), while refusing to assign any match TO
        // the conflicted item itself at final assignment.
        conflictedLinkKeys.add(linkKey)
      }
      pendingLinks.push({
        linkKey,
        itemNumber: item.number,
        itemUid: item.uid?.trim() || '',
        ownerBot,
        link
      })
    }
  }

  if (pendingLinks.length === 0) return result

  const eligibleAgents: Array<
    Tier0MatchCandidate & {
      uniqueId: string
      wtBot: string
      agentType: string
      explicitDispatch: string
      wtBotItemRefs: ExplicitBotItemRef[]
    }
  > = []
  let fallbackIdx = 0
  for (const wt of localWorktrees) {
    if (!isVerifiedLocalWorktree(wt)) continue
    const wtBot = wt.bot?.trim().toLowerCase() || ''
    if (!wtBot) continue
    const wtBotItemRefs = extractExplicitBotItemLinks(wt)
    for (const agent of wt.agents) {
      if (!isVerifiedLocalAgent(wt, agent)) continue
      if (!isAgentWorking(agent)) continue
      const agentType = agent.agentType?.trim().toLowerCase() || ''
      if (!agentType) continue
      const key = agentIdentityKey(wt, agent)
      if (key && identityClaimedKeys.has(key)) continue
      if (!parseMatchTitle(agent.taskTitle).text) continue
      const explicitDispatch = agent.dispatchId?.trim() || agent.dispatchRef?.trim() || ''
      const uniqueId = key || `tier0_anon_${fallbackIdx++}`
      eligibleAgents.push({
        worktree: wt,
        agent,
        key,
        uniqueId,
        wtBot,
        agentType,
        explicitDispatch,
        wtBotItemRefs
      })
    }
  }

  if (eligibleAgents.length === 0) return result

  const agentsByLink = new Map<
    string,
    Array<Tier0MatchCandidate & { uniqueId: string; excludedByClosedPane: boolean }>
  >()
  const linksByAgent = new Map<string, Set<string>>()

  for (const entry of pendingLinks) {
    const linkWtId = entry.link.worktreeId?.trim() || ''
    const linkAgent = entry.link.agent?.trim().toLowerCase() || ''
    if (!linkAgent) continue
    const linkDispatchIds = new Set<string>()
    if (entry.link.ref.trim()) linkDispatchIds.add(entry.link.ref.trim())
    if (typeof entry.link.latest === 'string' && entry.link.latest.trim()) {
      linkDispatchIds.add(entry.link.latest.trim())
    }
    const candidateDispatch = {
      itemKey: `${entry.itemNumber}:${entry.itemUid}`,
      dispatchRef: entry.link.ref.trim(),
      dispatchLatest: typeof entry.link.latest === 'string' ? entry.link.latest.trim() : ''
    }
    const matchedAgents: Array<
      Tier0MatchCandidate & { uniqueId: string; excludedByClosedPane: boolean }
    > = []

    for (const cand of eligibleAgents) {
      if (
        linkWtId &&
        cand.worktree.worktreeId?.trim() &&
        cand.worktree.worktreeId.trim() !== linkWtId
      ) {
        continue
      }
      if (cand.explicitDispatch && !linkDispatchIds.has(cand.explicitDispatch)) {
        continue
      }
      const completedExclusion = checkAgentCompletedDispatchExclusion(
        cand.worktree,
        cand.agent,
        candidateDispatch,
        completedDispatchOwnersByToken,
        agentProvenanceByKey
      )
      if (
        completedExclusion === 'direct' ||
        isAgentOwnedByDifferentDispatch(
          cand.worktree,
          cand.agent,
          candidateDispatch,
          agentProvenanceByKey
        )
      ) {
        continue
      }
      if (cand.wtBotItemRefs.length > 0) {
        const hasConflict = cand.wtBotItemRefs.some((ref) =>
          explicitBotItemRefConflictsWithItem(ref, entry.itemNumber, entry.itemUid)
        )
        if (hasConflict) continue
        const hasCoherentMatch = cand.wtBotItemRefs.some((ref) =>
          explicitBotItemRefMatchesItem(ref, entry.itemNumber, entry.itemUid)
        )
        if (!hasCoherentMatch) continue
      }
      if (linkAgent !== cand.agentType) continue
      if (cand.wtBot !== entry.ownerBot) continue
      if (!titlesMatchForTier0(entry.link.title, cand.agent.taskTitle)) continue

      // Retain closed-pane / ambiguous-closed-session excluded candidates in the same-title
      // competition count so excluding an ambiguous reused pane can NEVER turn a `{A, C}` tie
      // into a false unique winner `C`; reject them at final assignment below.
      const isAmbiguousClosed = isAgentAmbiguousClosedSession(
        cand.worktree,
        cand.agent,
        ambiguousClosedSessionKeys
      )
      matchedAgents.push({
        ...cand,
        excludedByClosedPane: completedExclusion === 'closed-pane' || isAmbiguousClosed
      })
      let set = linksByAgent.get(cand.uniqueId)
      if (!set) {
        set = new Set<string>()
        linksByAgent.set(cand.uniqueId, set)
      }
      // Track distinct dispatch identities (`link.ref`) so the SAME dispatch linked across
      // multiple Bot Items (e.g. #164 and #167 both linked to `ctx_916379429e92`) matches cleanly,
      // while 2 distinct dispatches competing for 1 agent still fail closed.
      const dispatchIdentity = entry.link.ref.trim() || entry.linkKey
      set.add(dispatchIdentity)
    }

    if (matchedAgents.length > 0) {
      agentsByLink.set(entry.linkKey, matchedAgents)
    }
  }

  // Strictly accept ONLY unambiguous 1-to-1 pairs; fail closed on any tie in either direction
  // AND refuse assigning a Tier-0 match to any item whose `show` detail had an identity conflict
  // or to any candidate excluded by closed-pane ownership.
  for (const [linkKey, cands] of agentsByLink.entries()) {
    if (conflictedLinkKeys.has(linkKey)) continue
    if (cands.length !== 1) continue
    const sole = cands[0]
    if (sole.excludedByClosedPane) continue
    const competingLinks = linksByAgent.get(sole.uniqueId)
    if (!competingLinks || competingLinks.size !== 1) continue
    result.set(linkKey, {
      worktree: sole.worktree,
      agent: sole.agent,
      key: sole.key
    })
  }

  return result
}

export interface ProjectLiveMissionsOptions {
  allBotListsHealthy?: boolean
  freshBotNames?: ReadonlySet<string>
  worktreeListComplete?: boolean
  identityConflictedItemKeys?: ReadonlySet<string>
  agentProvenanceByKey?: ReadonlyMap<string, AgentProvenanceOwner>
  completedDispatchOwnersByToken?: ReadonlyMap<string, CompletedDispatchOwner>
  ambiguousClosedSessionKeys?: ReadonlySet<string>
}

export interface ProjectLiveMissionsResult {
  sandboxes: CogniVeinSandbox[]
  meta: LiveSyncMeta
  matchedAgentOwners?: MatchedAgentOwnerRecord[]
}

/**
 * Collects agent-to-dispatch ownership records for a `(items, worktrees)` snapshot without
 * building full sandbox documents — used for pre-`show` provenance attribution across handoffs.
 */
export function collectSnapshotAgentOwners(
  rawItems: readonly LiveBotItem[],
  worktrees: readonly LiveWorktreeInfo[],
  options?: ProjectLiveMissionsOptions
): MatchedAgentOwnerRecord[] {
  const completedDispatchOwnersByToken = collectCompletedDispatchOwners(
    rawItems,
    options?.completedDispatchOwnersByToken
  )
  const deduped = deduplicateLiveItems(rawItems)
  const localWorktrees = worktrees.filter(isVerifiedLocalWorktree)
  const allowTier0 =
    options?.allBotListsHealthy !== false && options?.worktreeListComplete !== false
  const freshBotsNormalized = options?.freshBotNames
    ? new Set(Array.from(options.freshBotNames, (n) => n.trim().toLowerCase()).filter(Boolean))
    : undefined
  const tier0Matches = allowTier0
    ? buildTier0FallbackMatches(
        deduped,
        localWorktrees,
        freshBotsNormalized,
        options?.identityConflictedItemKeys,
        options?.agentProvenanceByKey,
        completedDispatchOwnersByToken,
        options?.ambiguousClosedSessionKeys
      )
    : new Map<string, Tier0MatchCandidate>()

  const records: MatchedAgentOwnerRecord[] = []
  for (const item of deduped) {
    if (!isActiveLiveStatus(item.status)) continue
    const dispatchLinks = deduplicateDispatchLinks(item.links ?? [])
    const usedAgentKeys = new Set<string>()
    const itemKey = `${item.number}:${item.uid?.trim() ?? ''}`
    for (let li = 0; li < dispatchLinks.length; li += 1) {
      const link = dispatchLinks[li]
      const tier0Key = `${item.number}:${item.uid ?? ''}:${li}:${link.ref.trim()}`
      let matched = matchAgentForDispatchLink(link, localWorktrees, usedAgentKeys)
      let viaTier0 = false
      if (!matched) {
        const tier0Candidate = tier0Matches.get(tier0Key)
        if (tier0Candidate && (!tier0Candidate.key || !usedAgentKeys.has(tier0Candidate.key))) {
          matched = tier0Candidate
          viaTier0 = true
        }
      }
      if (!matched) continue
      if (matched.key) usedAgentKeys.add(matched.key)
      const keys = extractAgentProvenanceKeys(matched.worktree, matched.agent)
      if (keys.length === 0) continue
      const loftSessionId = matched.agent.loftSessionId?.trim() || undefined
      const explicitWorktreeItemMatch = worktreeExplicitlyMatchesItemCleanly(
        matched.worktree,
        item.number,
        item.uid?.trim() ?? '',
        item.owner?.name
      )
      const explicitWorktreeItemMismatch = worktreeExplicitlyTargetsDifferentItem(
        matched.worktree,
        item.number,
        item.uid?.trim() ?? ''
      )
      records.push({
        keys,
        viaTier0,
        ...(explicitWorktreeItemMatch ? { explicitWorktreeItemMatch: true } : {}),
        ...(explicitWorktreeItemMismatch ? { explicitWorktreeItemMismatch: true } : {}),
        owner: {
          itemKey,
          dispatchRef: link.ref.trim(),
          dispatchLatest: typeof link.latest === 'string' ? link.latest.trim() : '',
          ...(loftSessionId ? { loftSessionId } : {}),
          lastContentDigest: computeAgentContentDigest(matched.worktree, matched.agent)
        }
      })
    }
  }
  return records
}

/**
 * Pure projection from active Agent Loft items + live worktrees to ranked, schema-valid
 * in-memory read-only `CogniVeinSandbox` mirrors.
 */
export function projectLiveMissions(
  rawItems: readonly LiveBotItem[],
  worktrees: readonly LiveWorktreeInfo[],
  now = Date.now(),
  reservedIds?: ReadonlySet<string>,
  options?: ProjectLiveMissionsOptions
): ProjectLiveMissionsResult {
  const completedDispatchOwnersByToken = collectCompletedDispatchOwners(
    rawItems,
    options?.completedDispatchOwnersByToken
  )
  const deduped = deduplicateLiveItems(rawItems)
  const localWorktrees = worktrees.filter(isVerifiedLocalWorktree)
  const allowTier0 =
    options?.allBotListsHealthy !== false && options?.worktreeListComplete !== false
  const freshBotsNormalized = options?.freshBotNames
    ? new Set(Array.from(options.freshBotNames, (n) => n.trim().toLowerCase()).filter(Boolean))
    : undefined
  const tier0Matches = allowTier0
    ? buildTier0FallbackMatches(
        deduped,
        localWorktrees,
        freshBotsNormalized,
        options?.identityConflictedItemKeys,
        options?.agentProvenanceByKey,
        completedDispatchOwnersByToken,
        options?.ambiguousClosedSessionKeys
      )
    : new Map<string, Tier0MatchCandidate>()
  const matchedAgentOwners: MatchedAgentOwnerRecord[] = []

  interface RankedEntry {
    sandbox: CogniVeinSandbox
    priority: number
    activityAt: number
    itemNumber: number
    activeWorkersCount: number
    itemStatus: LiveMissionItemStatus
  }

  const entries: RankedEntry[] = []
  const usedSandboxIds = new Set<string>(reservedIds ?? [])
  const itemErrors: string[] = []

  for (const item of deduped) {
    if (!isActiveLiveStatus(item.status)) continue
    try {
      const itemStatus: LiveMissionItemStatus = item.status
      const ownerBot = item.owner?.name?.trim() || item.assignee?.name?.trim() || 'agent-loft'
      const createdAt = item.createdAt ?? item.updatedAt ?? item.lastActivityAt ?? 0
      const updatedAt = Math.max(createdAt, item.lastActivityAt ?? item.updatedAt ?? createdAt)
      const goalText = item.doneMeans || item.description || item.title
      const waitText = item.wait?.text?.trim() || undefined
      const questionGist =
        item.question?.gist?.trim() ||
        item.question?.text?.trim() ||
        item.question?.decisions?.[0] ||
        undefined
      const chatTitle = item.chat?.title?.trim() || undefined

      const goalNodeId = `n_item_${item.number}_goal`
      const statusLabel = STATUS_LABELS[itemStatus]
      const goalSummaryParts = [`[${statusLabel}] 负责 @${ownerBot}`]
      if (chatTitle) goalSummaryParts.push(`会话：${chatTitle}`)
      if (questionGist) goalSummaryParts.push(`待拍板：${oneLine(questionGist, 140)}`)
      if (waitText) goalSummaryParts.push(`等待：${oneLine(waitText, 140)}`)
      if (goalText && goalText !== item.title) goalSummaryParts.push(truncate(goalText, 320))

      const goalRefs: string[] = []
      const seenGoalRefs = new Set<string>()
      let primaryPrUrl: string | undefined
      const rootArtifacts: BranchArtifact[] = []
      const seenRootArtKeys = new Set<string>()
      const seenRootArtIds = new Set<string>()

      const pushRootArtifact = (artifact: BranchArtifact, dedupKey: string, addGoalRef = false) => {
        if (seenRootArtKeys.has(dedupKey)) return
        seenRootArtKeys.add(dedupKey)
        let uniqueId = artifact.id
        let suffix = 2
        while (seenRootArtIds.has(uniqueId)) {
          uniqueId = `${artifact.id}_${suffix}`
          suffix += 1
        }
        seenRootArtIds.add(uniqueId)
        rootArtifacts.push({ ...artifact, id: uniqueId })
        if (addGoalRef && !seenGoalRefs.has(artifact.ref)) {
          seenGoalRefs.add(artifact.ref)
          goalRefs.push(artifact.ref)
        }
      }

      const addPrRootArtifact = (
        urlRaw: string,
        prMeta?: { number?: number; title?: string; state?: string; checks?: string }
      ) => {
        const normalized = normalizeUrl(urlRaw)
        if (!normalized) return
        if (!primaryPrUrl) primaryPrUrl = normalized
        const prNum = prMeta?.number
        const prLabel = prNum
          ? `PR #${prNum}${prMeta?.title ? ` · ${oneLine(prMeta.title, 56)}` : ''}`
          : prMeta?.title || '关联 PR'
        const prNote = [prMeta?.state, prMeta?.checks].filter(Boolean).join(' · ')
        const prNumPart = sanitizeIdPart(String(prNum ?? 'link'), 'link')
        pushRootArtifact(
          {
            id: `art_pr_${shortHash(normalized)}_${prNumPart}`,
            label: prLabel,
            kind: 'pr',
            ref: normalized,
            ...(prNote && { note: prNote })
          },
          `pr:${normalized}`,
          true
        )
      }

      const allLinks = item.links ?? []
      const dispatchLinks = deduplicateDispatchLinks(allLinks)

      // Project PRs from dispatch links AND all non-dispatch links strictly as root artifacts/refs
      for (const link of allLinks) {
        if (isDispatchLink(link)) {
          if (link.pr?.url) {
            addPrRootArtifact(link.pr.url, link.pr)
          }
          continue
        }
        const kindLower = (link.kind || '').trim().toLowerCase()
        if (kindLower === 'pr' || link.pr?.url) {
          const url = link.pr?.url || link.ref
          addPrRootArtifact(url, link.pr ?? { title: link.title })
        } else if (kindLower === 'file') {
          const ref = link.ref.trim()
          pushRootArtifact(
            {
              id: `art_file_${shortHash(ref)}`,
              label: link.title?.trim() || ref,
              kind: 'file',
              ref
            },
            `file:${ref}`,
            true
          )
        } else if (kindLower === 'url') {
          const normalized = normalizeUrl(link.ref)
          pushRootArtifact(
            {
              id: `art_url_${shortHash(normalized)}`,
              label: link.title?.trim() || normalized,
              kind: 'link',
              ref: normalized
            },
            `url:${normalized}`,
            true
          )
        } else {
          const ref = link.ref.trim()
          pushRootArtifact(
            {
              id: `art_ref_${shortHash(`${kindLower}:${ref}`)}`,
              label: link.title?.trim() || (kindLower ? `${kindLower}: ${ref}` : ref),
              kind: 'link',
              ref,
              ...(kindLower && { note: kindLower })
            },
            `ref:${kindLower}:${ref}`,
            true
          )
        }
      }

      const linkedWorktrees = localWorktrees.filter((wt) => worktreeLinkedToItem(wt, item))
      for (let wi = 0; wi < linkedWorktrees.length; wi += 1) {
        const wt = linkedWorktrees[wi]
        const wtRef = wt.branch || wt.displayName || wt.worktreeId
        if (wtRef) {
          pushRootArtifact(
            {
              id: `a_item_${item.number}_wt_${sanitizeIdPart(wt.worktreeId || String(wi), String(wi))}`,
              label: wt.displayName || wt.repo || '关联工作区',
              kind: 'file',
              ref: wtRef,
              ...(wt.status && { note: `工作区状态：${wt.status}` })
            },
            `wt:${wtRef}`
          )
        }
      }

      const mainNodes: MainNode[] = [
        {
          id: goalNodeId,
          kind: 'goal',
          title: `#${item.number} · ${item.title}`,
          summary: goalSummaryParts.join('\n'),
          createdAt,
          updatedAt,
          ...(goalRefs.length > 0 && { refs: goalRefs })
        }
      ]

      // Root overview branch: timeline events, wait/question callout, linked artifacts
      const rootWorkLog: BranchWorkItem[] = []
      const rootReplies: BranchReply[] = []
      const seenRootWorkIds = new Set<string>()
      const seenRootReplyIds = new Set<string>()
      const recentEvents = (item.events ?? []).slice(-MAX_TIMELINE_EVENTS)
      for (let ei = 0; ei < recentEvents.length; ei += 1) {
        const ev = recentEvents[ei]
        const wi = buildEventWorkItem(ev, item.number, ei, ownerBot, createdAt)
        if (wi) {
          let wId = wi.id
          let sfx = 2
          while (seenRootWorkIds.has(wId)) {
            wId = `${wi.id}_${sfx}`
            sfx += 1
          }
          seenRootWorkIds.add(wId)
          rootWorkLog.push({ ...wi, id: wId })
        }
        const content = ev.body || ev.text || ev.summary || ''
        if (content.trim()) {
          const author = ev.actor || ev.author || ownerBot
          const actorKindLower = (ev.actorKind || '').toLowerCase()
          const role: BranchReply['role'] =
            actorKindLower === 'owner' ||
            actorKindLower === 'user' ||
            /^(owner|user|我|架构师)$/i.test(author) ||
            (ev.kind || '').toLowerCase().includes('owner')
              ? 'owner'
              : actorKindLower === 'system'
                ? 'system'
                : 'bot'
          let rId = `r_item_${item.number}_ev_${sanitizeIdPart(ev.id || String(ei), String(ei))}`
          let sfx = 2
          while (seenRootReplyIds.has(rId)) {
            rId = `${rId}_${sfx}`
            sfx += 1
          }
          seenRootReplyIds.add(rId)
          rootReplies.push({
            id: rId,
            author,
            role,
            source: 'bot-cli',
            capturedAt: ev.at ?? ev.createdAt ?? createdAt + ei,
            content: truncate(content, MAX_REPLY_CHARS)
          })
        }
      }

      if (itemStatus === 'needs_you' && (questionGist || item.question?.decisions?.length)) {
        const decisionsText = item.question?.decisions?.length
          ? `候选项：${item.question.decisions.join('；')}`
          : undefined
        const headline = questionGist || item.question?.decisions?.[0] || item.title
        rootWorkLog.push({
          id: `w_item_${item.number}_needs_you`,
          kind: 'decision',
          status: 'blocked',
          title: `待拍板：${oneLine(headline, 90)}`,
          ...(decisionsText && { detail: truncate(decisionsText, MAX_TEXT_CHARS) }),
          actor: ownerBot,
          timestamp: updatedAt
        })
        rootReplies.push({
          id: `r_item_${item.number}_question`,
          author: ownerBot,
          role: 'bot',
          source: 'bot-cli',
          capturedAt: updatedAt,
          content: truncate(
            [item.question?.text || questionGist, decisionsText].filter(Boolean).join('\n'),
            MAX_REPLY_CHARS
          )
        })
      } else if (itemStatus === 'waiting' && waitText) {
        rootWorkLog.push({
          id: `w_item_${item.number}_waiting`,
          kind: 'note',
          status: 'in_progress',
          title: `等待中：${oneLine(waitText, 90)}`,
          actor: ownerBot,
          timestamp: item.wait?.at ?? updatedAt
        })
        if (rootReplies.length === 0) {
          rootReplies.push({
            id: `r_item_${item.number}_wait`,
            author: ownerBot,
            role: 'system',
            source: 'bot-cli',
            capturedAt: item.wait?.at ?? updatedAt,
            content: `当前任务处于等待状态：${truncate(waitText, MAX_REPLY_CHARS)}`
          })
        }
      }

      if (rootWorkLog.length === 0) {
        rootWorkLog.push({
          id: `w_item_${item.number}_status`,
          kind: 'note',
          status: itemStatus === 'needs_you' ? 'blocked' : 'in_progress',
          title: `${statusLabel} · ${oneLine(item.title, 80)}`,
          ...(goalText &&
            goalText !== item.title && { detail: truncate(goalText, MAX_TEXT_CHARS) }),
          actor: ownerBot,
          timestamp: updatedAt
        })
      }

      const rootBranch: BranchNode = {
        id: `b_item_${item.number}_root`,
        parentMainNodeId: goalNodeId,
        title: item.title,
        question: truncate(
          item.question?.text || waitText || goalText || item.title,
          MAX_TEXT_CHARS
        ),
        assigneeBot: ownerBot,
        laneColor: 'teal',
        status: 'discussing',
        contextBrief: '',
        replies: rootReplies,
        workLog: rootWorkLog,
        ...(rootArtifacts.length > 0 && { artifacts: rootArtifacts }),
        createdAt,
        updatedAt
      }

      const branches: BranchNode[] = [rootBranch]
      const seenBranchIds = new Set<string>([rootBranch.id])
      const usedAgentKeys = new Set<string>()
      let activeWorkersCount = 0
      let totalWorkersCount = 0

      // Child branch strictly per deduplicated `kind === 'dispatch'` link
      for (let li = 0; li < dispatchLinks.length; li += 1) {
        const link = dispatchLinks[li]
        const safeRef = sanitizeIdPart(link.ref, String(li))
        let branchId = `b_item_${item.number}_d_${safeRef}`
        if (seenBranchIds.has(branchId)) {
          branchId = `b_item_${item.number}_d_${safeRef}_${li}`
        }
        seenBranchIds.add(branchId)

        const tier0Key = `${item.number}:${item.uid ?? ''}:${li}:${link.ref.trim()}`
        let matched = matchAgentForDispatchLink(link, localWorktrees, usedAgentKeys)
        let matchedViaTier0 = false
        if (!matched) {
          const tier0Candidate = tier0Matches.get(tier0Key)
          if (tier0Candidate && (!tier0Candidate.key || !usedAgentKeys.has(tier0Candidate.key))) {
            matched = tier0Candidate
            matchedViaTier0 = true
          }
        }
        if (matched?.key) {
          usedAgentKeys.add(matched.key)
        }
        if (matched) {
          const provenanceKeys = extractAgentProvenanceKeys(matched.worktree, matched.agent)
          if (provenanceKeys.length > 0) {
            const loftSessionId = matched.agent.loftSessionId?.trim() || undefined
            const explicitWorktreeItemMatch = worktreeExplicitlyMatchesItemCleanly(
              matched.worktree,
              item.number,
              item.uid?.trim() ?? '',
              item.owner?.name
            )
            const explicitWorktreeItemMismatch = worktreeExplicitlyTargetsDifferentItem(
              matched.worktree,
              item.number,
              item.uid?.trim() ?? ''
            )
            matchedAgentOwners.push({
              keys: provenanceKeys,
              viaTier0: matchedViaTier0,
              ...(explicitWorktreeItemMatch ? { explicitWorktreeItemMatch: true } : {}),
              ...(explicitWorktreeItemMismatch ? { explicitWorktreeItemMismatch: true } : {}),
              owner: {
                itemKey: `${item.number}:${item.uid?.trim() ?? ''}`,
                dispatchRef: link.ref.trim(),
                dispatchLatest: typeof link.latest === 'string' ? link.latest.trim() : '',
                ...(loftSessionId ? { loftSessionId } : {}),
                lastContentDigest: computeAgentContentDigest(matched.worktree, matched.agent)
              }
            })
          }
        }

        const linkState = (link.state || '').toLowerCase()
        const isWorking =
          linkState === 'working' ||
          linkState === 'running' ||
          (linkState !== 'completed' &&
            linkState !== 'failed' &&
            Boolean(matched && isAgentWorking(matched.agent)))
        const isCompleted = linkState === 'completed'
        const isFailed = linkState === 'failed'

        totalWorkersCount += 1
        if (isWorking) activeWorkersCount += 1

        const title = link.title?.trim() || matched?.agent.taskTitle?.trim() || link.ref
        const roleTag = inferDispatchRole(title)
        const assignedBot = link.agent?.trim() || matched?.agent.agentType?.trim() || ownerBot
        const bCreatedAt = link.startedAt ?? createdAt
        const bUpdatedAt = Math.max(
          bCreatedAt,
          matched?.agent.updatedAt ?? link.settledAt ?? updatedAt
        )

        const workLog: BranchWorkItem[] = []
        const replies: BranchReply[] = []
        const artifacts: BranchArtifact[] = []

        if (matched?.agent.prompt) {
          replies.push({
            id: `r_${branchId}_prompt`,
            author: ownerBot,
            role: 'owner',
            source: 'bot-cli',
            capturedAt: bCreatedAt,
            content: truncate(matched.agent.prompt, MAX_REPLY_CHARS)
          })
        }

        if (isWorking) {
          const activeTool = matched?.agent.toolName
            ? `执行工具 ${matched.agent.toolName}`
            : 'Worker 运行中'
          const detailParts = [
            matched?.agent.toolInput ? oneLine(matched.agent.toolInput, 140) : '',
            matched?.agent.lastAssistantMessage
              ? truncate(matched.agent.lastAssistantMessage, MAX_TEXT_CHARS)
              : ''
          ].filter(Boolean)
          workLog.push({
            id: `w_${branchId}_live`,
            kind: roleTag === 'reviewer' ? 'test' : roleTag === 'researcher' ? 'research' : 'code',
            status: 'in_progress',
            title: `${activeTool} · ${oneLine(title, 64)}`,
            ...(detailParts.length > 0 && { detail: detailParts.join(' — ') }),
            ...(matched?.worktree.branch && { evidence: matched.worktree.branch }),
            actor: assignedBot,
            timestamp: bUpdatedAt
          })
          if (matched?.agent.lastAssistantMessage) {
            replies.push({
              id: `r_${branchId}_live_msg`,
              author: assignedBot,
              role: 'bot',
              source: 'bot-cli',
              capturedAt: bUpdatedAt,
              content: truncate(matched.agent.lastAssistantMessage, MAX_REPLY_CHARS)
            })
          }
        } else if (isCompleted || isFailed) {
          const reportSubject =
            link.report?.subject?.trim() || (isFailed ? '执行失败' : '已完成回报')
          const reportBody = link.report?.body?.trim() || ''
          workLog.push({
            id: `w_${branchId}_settled`,
            kind: roleTag === 'reviewer' ? 'test' : roleTag === 'researcher' ? 'research' : 'code',
            status: isFailed ? 'blocked' : 'done',
            title: oneLine(reportSubject, 96),
            ...(reportBody && { detail: truncate(reportBody, MAX_TEXT_CHARS) }),
            ...(link.pr?.url
              ? { evidence: link.pr.url }
              : matched?.worktree.branch
                ? { evidence: matched.worktree.branch }
                : {}),
            actor: assignedBot,
            timestamp: bUpdatedAt
          })
          if (reportSubject || reportBody) {
            replies.push({
              id: `r_${branchId}_report`,
              author: assignedBot,
              role: 'bot',
              source: 'bot-cli',
              capturedAt: bUpdatedAt,
              content: truncate(
                [reportSubject, reportBody].filter(Boolean).join('\n\n'),
                MAX_REPLY_CHARS
              )
            })
          }
        } else {
          workLog.push({
            id: `w_${branchId}_state`,
            kind: 'note',
            status: 'in_progress',
            title: `${linkState || '已关联'} · ${oneLine(title, 80)}`,
            actor: assignedBot,
            timestamp: bUpdatedAt
          })
        }

        if (link.pr?.url) {
          const normalizedPrUrl = normalizeUrl(link.pr.url)
          artifacts.push({
            id: `a_${branchId}_pr_${shortHash(normalizedPrUrl)}_${sanitizeIdPart(String(link.pr.number ?? 'link'), 'link')}`,
            label: link.pr.number
              ? `PR #${link.pr.number}${link.pr.title ? ` · ${oneLine(link.pr.title, 48)}` : ''}`
              : link.pr.title || '关联 PR',
            kind: 'pr',
            ref: normalizedPrUrl,
            ...(link.pr.state || link.pr.checks
              ? { note: [link.pr.state, link.pr.checks].filter(Boolean).join(' · ') }
              : {})
          })
        }
        if (matched?.worktree.branch) {
          artifacts.push({
            id: `a_${branchId}_wt`,
            label: matched.worktree.displayName || matched.worktree.repo || 'Worktree 分支',
            kind: 'file',
            ref: matched.worktree.branch,
            ...(matched.worktree.status && { note: matched.worktree.status })
          })
        }

        const branchNode: BranchNode = {
          id: branchId,
          parentMainNodeId: goalNodeId,
          title,
          question: truncate(
            matched?.agent.taskTitle || matched?.agent.prompt || link.report?.subject || title,
            MAX_TEXT_CHARS
          ),
          assigneeBot: assignedBot,
          laneColor: CHILD_LANE_COLORS[li % CHILD_LANE_COLORS.length],
          status: isCompleted ? 'merged' : 'discussing',
          contextBrief: '',
          replies,
          workLog,
          ...(artifacts.length > 0 && { artifacts }),
          createdAt: bCreatedAt,
          updatedAt: bUpdatedAt
        }

        if (isCompleted) {
          const conclusion = truncate(
            link.report?.subject || link.report?.body || `${title} 已完成`,
            300
          )
          const constraints = link.pr?.url ? [`关联 PR：${link.pr.url}`] : []
          const sealHash = computeSealHash(branchId, conclusion, constraints)
          const mergeNodeId = `n_item_${item.number}_m_${safeRef}`
          const uniqueMergeId = mainNodes.some((n) => n.id === mergeNodeId)
            ? `${mergeNodeId}_${li}`
            : mergeNodeId
          branchNode.decision = {
            conclusion,
            constraints,
            rejectedOptions: [],
            lockedBy: assignedBot,
            lockedAt: bUpdatedAt,
            sealHash
          }
          branchNode.mergedMainNodeId = uniqueMergeId
          mainNodes.push({
            id: uniqueMergeId,
            kind: 'merge',
            title: `⤢ 完成：${oneLine(title, 60)}`,
            summary: truncate(link.report?.body || conclusion, 280),
            mergedFromBranchId: branchId,
            createdAt: bUpdatedAt,
            updatedAt: bUpdatedAt,
            ...(link.pr?.url && { refs: [link.pr.url] })
          })
        }

        branches.push(branchNode)
      }

      // Include any actively working local agent from verified linked worktrees not yet accounted for
      for (let wi = 0; wi < linkedWorktrees.length; wi += 1) {
        const wt = linkedWorktrees[wi]
        for (let ai = 0; ai < wt.agents.length; ai += 1) {
          const agent = wt.agents[ai]
          if (!isVerifiedLocalAgent(wt, agent)) continue
          const agentKey = agentIdentityKey(wt, agent)
          if (agentKey && usedAgentKeys.has(agentKey)) continue
          if (!isAgentWorking(agent)) continue
          if (agentKey) usedAgentKeys.add(agentKey)
          const safeKey = sanitizeIdPart(
            agent.loftSessionId || agent.dispatchId || agent.paneKey || `${wi}_${ai}`,
            `${wi}_${ai}`
          )
          const branchId = `b_item_${item.number}_wt_${safeKey}`
          if (seenBranchIds.has(branchId)) continue
          seenBranchIds.add(branchId)

          activeWorkersCount += 1
          totalWorkersCount += 1

          const title =
            agent.taskTitle?.trim() ||
            agent.conversationName?.trim() ||
            wt.displayName?.trim() ||
            `Worker ${agent.agentType || safeKey}`
          const assignedBot = agent.agentType?.trim() || wt.bot?.trim() || ownerBot
          const agentTs = agent.updatedAt ?? updatedAt
          const workLog: BranchWorkItem[] = [
            {
              id: `w_${branchId}_live`,
              kind: 'code',
              status: 'in_progress',
              title: agent.toolName
                ? `执行工具 ${agent.toolName} · ${oneLine(title, 60)}`
                : `运行中 · ${oneLine(title, 64)}`,
              ...(agent.lastAssistantMessage && {
                detail: truncate(agent.lastAssistantMessage, MAX_TEXT_CHARS)
              }),
              ...(wt.branch && { evidence: wt.branch }),
              actor: assignedBot,
              timestamp: agentTs
            }
          ]
          const replies: BranchReply[] = []
          if (agent.lastAssistantMessage) {
            replies.push({
              id: `r_${branchId}_msg`,
              author: assignedBot,
              role: 'bot',
              source: 'bot-cli',
              capturedAt: agentTs,
              content: truncate(agent.lastAssistantMessage, MAX_REPLY_CHARS)
            })
          }
          branches.push({
            id: branchId,
            parentMainNodeId: goalNodeId,
            title,
            question: truncate(agent.prompt || title, MAX_TEXT_CHARS),
            assigneeBot: assignedBot,
            laneColor: CHILD_LANE_COLORS[branches.length % CHILD_LANE_COLORS.length],
            status: 'discussing',
            contextBrief: '',
            replies,
            workLog,
            ...(wt.branch
              ? {
                  artifacts: [
                    {
                      id: `a_${branchId}_wt`,
                      label: wt.displayName || wt.repo || 'Worktree',
                      kind: 'file',
                      ref: wt.branch
                    }
                  ]
                }
              : {}),
            createdAt: createdAt,
            updatedAt: agentTs
          })
        }
      }

      const liveMission: LiveMissionMeta = {
        readonly: true,
        itemNumber: item.number,
        ...(item.uid && { itemUid: item.uid }),
        ownerBot,
        itemStatus,
        ...(chatTitle && { chatTitle }),
        ...(waitText && { waitText }),
        ...(questionGist && { questionGist }),
        ...(primaryPrUrl && { prUrl: primaryPrUrl }),
        activeWorkersCount,
        totalWorkersCount,
        syncedAt: now,
        source: 'agent-loft-live'
      }

      const sandboxId = resolveLiveMirrorSandboxId(item.number, item.uid, usedSandboxIds)
      const sandbox: CogniVeinSandbox = {
        schemaVersion: 1,
        id: sandboxId,
        title: `#${item.number} · ${item.title}`,
        goal: truncate(goalText, 400),
        status: 'active',
        mainTarget: {
          botName: ownerBot,
          ...(chatTitle && { chatTitle })
        },
        tags: ['实时任务', statusLabel, ownerBot],
        mainNodes,
        branches,
        liveMission,
        createdAt,
        updatedAt
      }

      for (const br of sandbox.branches) {
        br.contextBrief = compileContextBrief(sandbox, br)
      }

      validateDocument(sandbox)
      usedSandboxIds.add(sandboxId)

      const priority =
        itemStatus === 'in_progress' && activeWorkersCount > 0
          ? 0
          : itemStatus === 'needs_you'
            ? 1
            : itemStatus === 'in_progress'
              ? 2
              : 3

      entries.push({
        sandbox,
        priority,
        activityAt: itemActivityTime(item),
        itemNumber: item.number,
        activeWorkersCount,
        itemStatus
      })
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err)
      itemErrors.push(`任务 #${item.number} 投影失败：${msg}`)
    }
  }

  entries.sort((a, b) => {
    if (a.priority !== b.priority) return a.priority - b.priority
    if (a.activityAt !== b.activityAt) return b.activityAt - a.activityAt
    return b.itemNumber - a.itemNumber
  })

  const sandboxes = entries.map((e) => e.sandbox)
  const runningWorkersCount = entries.reduce((sum, e) => sum + e.activeWorkersCount, 0)
  const needsYouCount = entries.filter((e) => e.itemStatus === 'needs_you').length

  return {
    sandboxes,
    meta: {
      activeMissionsCount: sandboxes.length,
      runningWorkersCount,
      needsYouCount,
      lastSyncedAt: now,
      syncing: false,
      ...(itemErrors.length > 0 && { error: itemErrors[0] })
    },
    ...(matchedAgentOwners.length > 0 ? { matchedAgentOwners } : {})
  }
}

/**
 * Clones a read-only live mission mirror into a normal editable local CogniVeinSandbox
 * with a clean `sb_...` id and stripped `liveMission` metadata.
 */
export function promoteLiveSandbox(
  liveSandbox: CogniVeinSandbox,
  now = Date.now()
): CogniVeinSandbox {
  const cloned = structuredClone(liveSandbox)
  cloned.id = `sb_${crypto.randomUUID()}`
  delete cloned.liveMission
  delete cloned.filePath
  cloned.status = 'active'
  const cleanTags = cloned.tags.filter((t) => t !== '实时任务')
  if (!cleanTags.includes('已另存')) cleanTags.push('已另存')
  cloned.tags = cleanTags
  cloned.createdAt = now
  cloned.updatedAt = now
  validateDocument(cloned)
  return cloned
}

/**
 * Document sync & ID-level 3-way merge for `.cognivein.json`.
 * Integrates with Agent Loft's `loft.document.session()` and prevents echo/loop writes.
 */

import type { EditorContent, EditorSession } from 'agent-loft/frame'
import type { Disposable } from 'agent-loft/host'
import {
  createDefaultStarterDocument,
  normalizeDocument,
  type AuditBriefRecord,
  type BranchArtifact,
  type BranchNode,
  type BranchReply,
  type BranchStatus,
  type BranchStrikeState,
  type BranchWorkItem,
  type CogniVeinDocument,
  type DecisionLock,
  type GateReport,
  type MainNode,
  type StrikeEvent,
  type VerifierStatus
} from './types.ts'

const STATUS_RANK: Record<BranchStatus, number> = {
  draft: 0,
  discussing: 1,
  locked: 2,
  merged: 3,
  abandoned: 1
}

function canonicalizeJsonValue(value: unknown): unknown {
  if (value === null || typeof value !== 'object') return value
  if (Array.isArray(value)) return value.map((item) => canonicalizeJsonValue(item))
  const sorted: Record<string, unknown> = {}
  for (const key of Object.keys(value as Record<string, unknown>).sort()) {
    const v = (value as Record<string, unknown>)[key]
    if (v !== undefined) sorted[key] = canonicalizeJsonValue(v)
  }
  return sorted
}

export function canonicalJson(value: unknown): string {
  return JSON.stringify(canonicalizeJsonValue(value))
}

function stableJson(value: unknown): string {
  return canonicalJson(value)
}

function cloneDoc(doc: CogniVeinDocument): CogniVeinDocument {
  return JSON.parse(JSON.stringify(doc)) as CogniVeinDocument
}

function mergeStringSet(
  base: readonly string[],
  outside: readonly string[],
  mine: readonly string[]
): string[] {
  const baseSet = new Set(base)
  const outsideSet = new Set(outside)
  const mineSet = new Set(mine)

  const result: string[] = []
  const seen = new Set<string>()
  const push = (val: string) => {
    const trimmed = val.trim()
    if (!trimmed || seen.has(trimmed)) return
    seen.add(trimmed)
    result.push(trimmed)
  }

  for (const item of base) {
    if (outsideSet.has(item) && mineSet.has(item)) {
      push(item)
    }
  }
  for (const item of outside) {
    if (!baseSet.has(item)) {
      push(item)
    }
  }
  for (const item of mine) {
    if (!baseSet.has(item)) {
      push(item)
    }
  }
  return result
}

function mergeScalarField<T>(
  baseVal: T,
  outsideVal: T,
  mineVal: T,
  outsideUpdatedAt: number,
  mineUpdatedAt: number
): T {
  const outsideChanged = stableJson(outsideVal) !== stableJson(baseVal)
  const mineChanged = stableJson(mineVal) !== stableJson(baseVal)

  if (!outsideChanged && !mineChanged) return mineVal
  if (outsideChanged && !mineChanged) return outsideVal
  if (!outsideChanged && mineChanged) return mineVal
  if (stableJson(outsideVal) === stableJson(mineVal)) return mineVal
  return mineUpdatedAt >= outsideUpdatedAt ? mineVal : outsideVal
}

function mergeMainNode(
  base: MainNode | undefined,
  outside: MainNode | undefined,
  mine: MainNode | undefined
): MainNode | undefined {
  if (!outside && !mine) return undefined
  if (!base) {
    if (outside && !mine) return outside
    if (!outside && mine) return mine
    return mine!.updatedAt >= outside!.updatedAt ? mine! : outside!
  }
  if (!outside && mine) {
    // Deleted outside; keep if locally modified, otherwise respect deletion
    return stableJson(mine) !== stableJson(base) ? mine : undefined
  }
  if (outside && !mine) {
    // Deleted locally; keep if externally modified, otherwise respect deletion
    return stableJson(outside) !== stableJson(base) ? outside : undefined
  }

  const outNode = outside!
  const myNode = mine!
  const outChanged = stableJson(outNode) !== stableJson(base)
  const myChanged = stableJson(myNode) !== stableJson(base)
  if (!outChanged && !myChanged) return myNode
  if (outChanged && !myChanged) return outNode
  if (!outChanged && myChanged) return myNode

  const winner = myNode.updatedAt >= outNode.updatedAt ? myNode : outNode
  const mergedRefs = mergeStringSet(base.refs ?? [], outNode.refs ?? [], myNode.refs ?? [])
  const merged: MainNode = {
    ...winner,
    title: mergeScalarField(
      base.title,
      outNode.title,
      myNode.title,
      outNode.updatedAt,
      myNode.updatedAt
    ),
    summary: mergeScalarField(
      base.summary,
      outNode.summary,
      myNode.summary,
      outNode.updatedAt,
      myNode.updatedAt
    ),
    kind: mergeScalarField(
      base.kind,
      outNode.kind,
      myNode.kind,
      outNode.updatedAt,
      myNode.updatedAt
    ),
    mergedFromBranchId: mergeScalarField(
      base.mergedFromBranchId,
      outNode.mergedFromBranchId,
      myNode.mergedFromBranchId,
      outNode.updatedAt,
      myNode.updatedAt
    ),
    createdAt: Math.min(base.createdAt, outNode.createdAt, myNode.createdAt),
    updatedAt: Math.max(base.updatedAt, outNode.updatedAt, myNode.updatedAt)
  }
  if (mergedRefs.length > 0) {
    merged.refs = mergedRefs
  } else {
    delete merged.refs
  }
  if (!merged.mergedFromBranchId) {
    delete merged.mergedFromBranchId
  }
  return merged
}

function mergeReplies(
  base: readonly BranchReply[] | undefined,
  outside: readonly BranchReply[],
  mine: readonly BranchReply[]
): BranchReply[] {
  const outById = new Map(outside.map((r) => [r.id, r]))
  const myById = new Map(mine.map((r) => [r.id, r]))

  if (base) {
    const baseById = new Map(base.map((r) => [r.id, r]))
    const allIds = new Set<string>([...baseById.keys(), ...outById.keys(), ...myById.keys()])
    const merged: BranchReply[] = []
    for (const id of allIds) {
      const b = baseById.get(id)
      const o = outById.get(id)
      const m = myById.get(id)
      if (b && !o && m) {
        // Deleted in outside: honor deletion unless mine modified this reply since base
        if (stableJson(m) !== stableJson(b)) merged.push(m)
      } else if (b && o && !m) {
        // Deleted in mine: honor deletion unless outside modified this reply since base
        if (stableJson(o) !== stableJson(b)) merged.push(o)
      } else if (b && o && m) {
        const outChanged = stableJson(o) !== stableJson(b)
        const myChanged = stableJson(m) !== stableJson(b)
        if (outChanged && !myChanged) merged.push(o)
        else if (!outChanged && myChanged) merged.push(m)
        else if (outChanged && myChanged) {
          merged.push(m.capturedAt >= o.capturedAt ? m : o)
        } else {
          merged.push(m)
        }
      } else if (!b && o && !m) {
        merged.push(o)
      } else if (!b && !o && m) {
        merged.push(m)
      } else if (!b && o && m) {
        merged.push(m.capturedAt >= o.capturedAt ? m : o)
      }
    }
    return merged.sort((a, b) => {
      if (a.capturedAt !== b.capturedAt) return a.capturedAt - b.capturedAt
      return a.id.localeCompare(b.id)
    })
  }

  const allIds = new Set<string>([...outById.keys(), ...myById.keys()])
  const merged: BranchReply[] = []
  for (const id of allIds) {
    const o = outById.get(id)
    const m = myById.get(id)
    if (o && m) {
      merged.push(m.capturedAt >= o.capturedAt ? m : o)
    } else if (o) {
      merged.push(o)
    } else if (m) {
      merged.push(m)
    }
  }
  return merged.sort((a, b) => {
    if (a.capturedAt !== b.capturedAt) return a.capturedAt - b.capturedAt
    return a.id.localeCompare(b.id)
  })
}

function mergeWorkLog(
  base: readonly BranchWorkItem[] | undefined,
  outside: readonly BranchWorkItem[] | undefined,
  mine: readonly BranchWorkItem[] | undefined
): BranchWorkItem[] | undefined {
  const outList = outside ?? []
  const myList = mine ?? []
  if (outList.length === 0 && myList.length === 0) return undefined
  const outById = new Map(outList.map((item) => [item.id, item]))
  const myById = new Map(myList.map((item) => [item.id, item]))

  if (base) {
    const baseById = new Map(base.map((item) => [item.id, item]))
    const allIds = new Set<string>([...baseById.keys(), ...outById.keys(), ...myById.keys()])
    const merged: BranchWorkItem[] = []
    for (const id of allIds) {
      const b = baseById.get(id)
      const o = outById.get(id)
      const m = myById.get(id)
      if (b && !o && m) {
        if (stableJson(m) !== stableJson(b)) merged.push(m)
      } else if (b && o && !m) {
        if (stableJson(o) !== stableJson(b)) merged.push(o)
      } else if (b && o && m) {
        const outChanged = stableJson(o) !== stableJson(b)
        const myChanged = stableJson(m) !== stableJson(b)
        if (outChanged && !myChanged) merged.push(o)
        else if (!outChanged && myChanged) merged.push(m)
        else merged.push(m.timestamp >= o.timestamp ? m : o)
      } else if (o && !m) {
        merged.push(o)
      } else if (!o && m) {
        merged.push(m)
      } else if (o && m) {
        merged.push(m.timestamp >= o.timestamp ? m : o)
      }
    }
    return merged.length > 0
      ? merged.sort((a, b) => {
          if (a.timestamp !== b.timestamp) return a.timestamp - b.timestamp
          return a.id.localeCompare(b.id)
        })
      : undefined
  }

  const byId = new Map<string, BranchWorkItem>()
  for (const item of outList) {
    byId.set(item.id, item)
  }
  for (const item of myList) {
    const existing = byId.get(item.id)
    if (!existing || item.timestamp >= existing.timestamp) {
      byId.set(item.id, item)
    }
  }
  return Array.from(byId.values()).sort((a, b) => {
    if (a.timestamp !== b.timestamp) return a.timestamp - b.timestamp
    return a.id.localeCompare(b.id)
  })
}

function mergeArtifacts(
  base: readonly BranchArtifact[] | undefined,
  outside: readonly BranchArtifact[] | undefined,
  mine: readonly BranchArtifact[] | undefined,
  preferMine: boolean
): BranchArtifact[] | undefined {
  const outList = outside ?? []
  const myList = mine ?? []
  if (outList.length === 0 && myList.length === 0) return undefined
  const outById = new Map(outList.map((item) => [item.id, item]))
  const myById = new Map(myList.map((item) => [item.id, item]))

  if (base) {
    const baseById = new Map(base.map((item) => [item.id, item]))
    const allIds = new Set<string>([...baseById.keys(), ...outById.keys(), ...myById.keys()])
    const merged: BranchArtifact[] = []
    for (const id of allIds) {
      const b = baseById.get(id)
      const o = outById.get(id)
      const m = myById.get(id)
      if (b && !o && m) {
        if (stableJson(m) !== stableJson(b)) merged.push(m)
      } else if (b && o && !m) {
        if (stableJson(o) !== stableJson(b)) merged.push(o)
      } else if (b && o && m) {
        const outChanged = stableJson(o) !== stableJson(b)
        const myChanged = stableJson(m) !== stableJson(b)
        if (outChanged && !myChanged) merged.push(o)
        else if (!outChanged && myChanged) merged.push(m)
        else merged.push(preferMine ? m : o)
      } else if (o && !m) {
        merged.push(o)
      } else if (!o && m) {
        merged.push(m)
      } else if (o && m) {
        merged.push(preferMine ? m : o)
      }
    }
    return merged.length > 0 ? merged : undefined
  }

  const byId = new Map<string, BranchArtifact>()
  for (const item of outList) {
    byId.set(item.id, item)
  }
  for (const item of myList) {
    const existing = byId.get(item.id)
    if (!existing || preferMine) {
      byId.set(item.id, item)
    }
  }
  return Array.from(byId.values())
}

function mergeDecision(
  base: DecisionLock | undefined,
  outside: DecisionLock | undefined,
  mine: DecisionLock | undefined
): DecisionLock | undefined {
  if (!outside && !mine) return undefined
  if (outside && !mine) {
    // Prefer present decision over absent unless locally explicitly cleared from base while outside unchanged
    if (base && stableJson(outside) === stableJson(base)) return undefined
    return outside
  }
  if (!outside && mine) {
    if (base && stableJson(mine) === stableJson(base)) return undefined
    return mine
  }
  // Both present: prefer the one that changed vs base, or newer lockedAt
  const outChanged = stableJson(outside) !== stableJson(base)
  const myChanged = stableJson(mine) !== stableJson(base)
  if (outChanged && !myChanged) return outside
  if (!outChanged && myChanged) return mine
  return mine!.lockedAt >= outside!.lockedAt ? mine! : outside!
}

function mergeGateReport(
  base: GateReport | undefined,
  outside: GateReport | undefined,
  mine: GateReport | undefined
): GateReport | undefined {
  if (!outside && !mine) return undefined
  if (outside && !mine) {
    if (base && stableJson(outside) === stableJson(base)) return undefined
    return outside
  }
  if (!outside && mine) {
    if (base && stableJson(mine) === stableJson(base)) return undefined
    return mine
  }
  const outChanged = stableJson(outside) !== stableJson(base)
  const myChanged = stableJson(mine) !== stableJson(base)
  if (outChanged && !myChanged) return outside
  if (!outChanged && myChanged) return mine
  return mine!.checkedAt >= outside!.checkedAt ? mine! : outside!
}

function mergeStrikeHistory(
  outside: readonly StrikeEvent[] | undefined,
  mine: readonly StrikeEvent[] | undefined
): StrikeEvent[] {
  const byKey = new Map<string, StrikeEvent>()
  const insert = (ev: StrikeEvent) => {
    const key = `${ev.strike}:${ev.at}`
    const existing = byKey.get(key)
    if (!existing) {
      byKey.set(key, { ...ev })
      return
    }
    byKey.set(key, {
      ...existing,
      ...ev,
      actionTaken: ev.actionTaken ?? existing.actionTaken,
      commitSha: ev.commitSha ?? existing.commitSha,
      summary: ev.summary || existing.summary
    })
  }
  for (const ev of outside ?? []) insert(ev)
  for (const ev of mine ?? []) insert(ev)
  return Array.from(byKey.values()).sort((a, b) => {
    if (a.at !== b.at) return a.at - b.at
    return a.strike - b.strike
  })
}

function isExplicitNewerResetToOk(
  candidate: BranchStrikeState,
  haltedSide: BranchStrikeState,
  base: BranchStrikeState | undefined
): boolean {
  if (candidate.phase !== 'ok' || candidate.count !== 0) return false
  if (candidate.lastUpdatedAt > haltedSide.lastUpdatedAt) return true
  if (
    candidate.lastUpdatedAt === haltedSide.lastUpdatedAt &&
    base?.phase === 'strike_3_halted' &&
    stableJson(haltedSide) === stableJson(base)
  ) {
    return true
  }
  return false
}

function mergeStrikeState(
  base: BranchStrikeState | undefined,
  outside: BranchStrikeState | undefined,
  mine: BranchStrikeState | undefined
): BranchStrikeState | undefined {
  if (!outside && !mine) return undefined
  if (outside && !mine) {
    // Never silently drop strike_3_halted when the other side lacks strikeState
    if (outside.phase === 'strike_3_halted') return outside
    if (base && stableJson(outside) === stableJson(base)) return undefined
    return outside
  }
  if (!outside && mine) {
    if (mine.phase === 'strike_3_halted') return mine
    if (base && stableJson(mine) === stableJson(base)) return undefined
    return mine
  }

  const outS = outside!
  const myS = mine!
  const mergedHistory = mergeStrikeHistory(outS.history, myS.history)
  const outChanged = stableJson(outS) !== stableJson(base)
  const myChanged = stableJson(myS) !== stableJson(base)

  let winner: BranchStrikeState
  let other: BranchStrikeState
  if (outChanged && !myChanged) {
    winner = outS
    other = myS
  } else if (!outChanged && myChanged) {
    winner = myS
    other = outS
  } else if (myS.lastUpdatedAt >= outS.lastUpdatedAt) {
    winner = myS
    other = outS
  } else {
    winner = outS
    other = myS
  }

  // Contract §2.4: never silently overwrite strike_3_halted unless newer side explicitly reset to ok
  if (
    other.phase === 'strike_3_halted' &&
    winner.phase !== 'strike_3_halted' &&
    !isExplicitNewerResetToOk(winner, other, base)
  ) {
    return {
      ...other,
      history: mergedHistory
    }
  }

  return {
    ...winner,
    history: mergedHistory
  }
}

function isTerminalVerifierStatus(status: VerifierStatus): boolean {
  return status === 'passed' || status === 'changes_requested'
}

function mergeAuditBrief(
  base: AuditBriefRecord | undefined,
  outside: AuditBriefRecord | undefined,
  mine: AuditBriefRecord | undefined
): AuditBriefRecord | undefined {
  if (!outside && !mine) return undefined
  if (outside && !mine) {
    if (base && stableJson(outside) === stableJson(base)) return undefined
    return outside
  }
  if (!outside && mine) {
    if (base && stableJson(mine) === stableJson(base)) return undefined
    return mine
  }

  const outB = outside!
  const myB = mine!
  const outChanged = stableJson(outB) !== stableJson(base)
  const myChanged = stableJson(myB) !== stableJson(base)

  let winner: AuditBriefRecord
  let other: AuditBriefRecord
  if (outChanged && !myChanged) {
    winner = outB
    other = myB
  } else if (!outChanged && myChanged) {
    winner = myB
    other = outB
  } else if (myB.generatedAt >= outB.generatedAt) {
    winner = myB
    other = outB
  } else {
    winner = outB
    other = myB
  }

  // Contract §2.4: preserve terminal verifierStatus (passed / changes_requested) for same commitSha
  if (
    winner.commitSha &&
    other.commitSha &&
    winner.commitSha === other.commitSha &&
    !isTerminalVerifierStatus(winner.verifierStatus) &&
    isTerminalVerifierStatus(other.verifierStatus)
  ) {
    const mergedBrief: AuditBriefRecord = {
      ...winner,
      verifierStatus: other.verifierStatus
    }
    if (other.verifierBot) mergedBrief.verifierBot = other.verifierBot
    if (other.verifierDispatchId) mergedBrief.verifierDispatchId = other.verifierDispatchId
    return mergedBrief
  }

  return winner
}

function mergeBranchNode(
  base: BranchNode | undefined,
  outside: BranchNode | undefined,
  mine: BranchNode | undefined
): BranchNode | undefined {
  if (!outside && !mine) return undefined
  if (!base) {
    if (outside && !mine) return outside
    if (!outside && mine) return mine
    const preferMine = mine!.updatedAt >= outside!.updatedAt
    const winner = preferMine ? mine! : outside!
    const mergedWorkLog = mergeWorkLog(undefined, outside!.workLog, mine!.workLog)
    const mergedArtifacts = mergeArtifacts(
      undefined,
      outside!.artifacts,
      mine!.artifacts,
      preferMine
    )
    const mergedGateReport = mergeGateReport(undefined, outside!.gateReport, mine!.gateReport)
    const mergedStrikeState = mergeStrikeState(undefined, outside!.strikeState, mine!.strikeState)
    const mergedAuditBrief = mergeAuditBrief(undefined, outside!.auditBrief, mine!.auditBrief)
    const mergedWorkspacePath =
      winner.workspacePath ?? (preferMine ? outside!.workspacePath : mine!.workspacePath)
    return {
      ...winner,
      replies: mergeReplies(undefined, outside!.replies, mine!.replies),
      ...(mergedWorkLog ? { workLog: mergedWorkLog } : {}),
      ...(mergedArtifacts ? { artifacts: mergedArtifacts } : {}),
      decision: mergeDecision(undefined, outside!.decision, mine!.decision),
      ...(mergedWorkspacePath ? { workspacePath: mergedWorkspacePath } : {}),
      ...(mergedGateReport ? { gateReport: mergedGateReport } : {}),
      ...(mergedStrikeState ? { strikeState: mergedStrikeState } : {}),
      ...(mergedAuditBrief ? { auditBrief: mergedAuditBrief } : {})
    }
  }
  if (!outside && mine) {
    return stableJson(mine) !== stableJson(base) ? mine : undefined
  }
  if (outside && !mine) {
    return stableJson(outside) !== stableJson(base) ? outside : undefined
  }

  const outB = outside!
  const myB = mine!
  const outChanged = stableJson(outB) !== stableJson(base)
  const myChanged = stableJson(myB) !== stableJson(base)
  if (!outChanged && !myChanged) return myB
  if (outChanged && !myChanged) return outB
  if (!outChanged && myChanged) return myB

  const preferMine = myB.updatedAt >= outB.updatedAt
  const winner = preferMine ? myB : outB
  const mergedReplies = mergeReplies(base.replies, outB.replies, myB.replies)
  const mergedWorkLog = mergeWorkLog(base.workLog ?? [], outB.workLog, myB.workLog)
  const mergedArtifacts = mergeArtifacts(
    base.artifacts ?? [],
    outB.artifacts,
    myB.artifacts,
    preferMine
  )
  const mergedDecision = mergeDecision(base.decision, outB.decision, myB.decision)
  const mergedWorkspacePath = mergeScalarField(
    base.workspacePath,
    outB.workspacePath,
    myB.workspacePath,
    outB.updatedAt,
    myB.updatedAt
  )
  const mergedGateReport = mergeGateReport(base.gateReport, outB.gateReport, myB.gateReport)
  const mergedStrikeState = mergeStrikeState(base.strikeState, outB.strikeState, myB.strikeState)
  const mergedAuditBrief = mergeAuditBrief(base.auditBrief, outB.auditBrief, myB.auditBrief)

  let mergedStatus = mergeScalarField(
    base.status,
    outB.status,
    myB.status,
    outB.updatedAt,
    myB.updatedAt
  )
  // If both changed status at the same timestamp, prefer more advanced lifecycle state
  if (
    outB.status !== base.status &&
    myB.status !== base.status &&
    outB.status !== myB.status &&
    outB.updatedAt === myB.updatedAt
  ) {
    mergedStatus = STATUS_RANK[myB.status] >= STATUS_RANK[outB.status] ? myB.status : outB.status
  }
  if (mergedDecision && mergedStatus === 'draft') {
    mergedStatus = 'locked'
  }

  const merged: BranchNode = {
    ...winner,
    parentMainNodeId: mergeScalarField(
      base.parentMainNodeId,
      outB.parentMainNodeId,
      myB.parentMainNodeId,
      outB.updatedAt,
      myB.updatedAt
    ),
    mergedMainNodeId: mergeScalarField(
      base.mergedMainNodeId,
      outB.mergedMainNodeId,
      myB.mergedMainNodeId,
      outB.updatedAt,
      myB.updatedAt
    ),
    title: mergeScalarField(base.title, outB.title, myB.title, outB.updatedAt, myB.updatedAt),
    question: mergeScalarField(
      base.question,
      outB.question,
      myB.question,
      outB.updatedAt,
      myB.updatedAt
    ),
    assigneeBot: mergeScalarField(
      base.assigneeBot,
      outB.assigneeBot,
      myB.assigneeBot,
      outB.updatedAt,
      myB.updatedAt
    ),
    laneColor: mergeScalarField(
      base.laneColor,
      outB.laneColor,
      myB.laneColor,
      outB.updatedAt,
      myB.updatedAt
    ),
    contextBrief: mergeScalarField(
      base.contextBrief,
      outB.contextBrief,
      myB.contextBrief,
      outB.updatedAt,
      myB.updatedAt
    ),
    dispatch: mergeScalarField(
      base.dispatch,
      outB.dispatch,
      myB.dispatch,
      outB.updatedAt,
      myB.updatedAt
    ),
    status: mergedStatus,
    replies: mergedReplies,
    createdAt: Math.min(base.createdAt, outB.createdAt, myB.createdAt),
    updatedAt: Math.max(base.updatedAt, outB.updatedAt, myB.updatedAt)
  }

  if (mergedWorkLog && mergedWorkLog.length > 0) {
    merged.workLog = mergedWorkLog
  } else {
    delete merged.workLog
  }
  if (mergedArtifacts && mergedArtifacts.length > 0) {
    merged.artifacts = mergedArtifacts
  } else {
    delete merged.artifacts
  }
  if (mergedDecision) {
    merged.decision = mergedDecision
  } else {
    delete merged.decision
  }
  if (mergedWorkspacePath) {
    merged.workspacePath = mergedWorkspacePath
  } else {
    delete merged.workspacePath
  }
  if (mergedGateReport) {
    merged.gateReport = mergedGateReport
  } else {
    delete merged.gateReport
  }
  if (mergedStrikeState) {
    merged.strikeState = mergedStrikeState
  } else {
    delete merged.strikeState
  }
  if (mergedAuditBrief) {
    merged.auditBrief = mergedAuditBrief
  } else {
    delete merged.auditBrief
  }
  if (!merged.mergedMainNodeId) {
    delete merged.mergedMainNodeId
  }
  if (!merged.dispatch) {
    delete merged.dispatch
  }
  return merged
}

/**
 * Deterministic ID-level 3-way merge matching CONTRACT.md §3.
 * Never merges mainNodes or branches by array index.
 */
export function mergeDocuments(
  base: CogniVeinDocument,
  outside: CogniVeinDocument,
  mine: CogniVeinDocument
): CogniVeinDocument {
  const baseMainById = new Map(base.mainNodes.map((n) => [n.id, n]))
  const outMainById = new Map(outside.mainNodes.map((n) => [n.id, n]))
  const myMainById = new Map(mine.mainNodes.map((n) => [n.id, n]))

  const mainIdOrder: string[] = []
  const seenMain = new Set<string>()
  const addMainId = (id: string) => {
    if (seenMain.has(id)) return
    seenMain.add(id)
    mainIdOrder.push(id)
  }
  for (const n of base.mainNodes) addMainId(n.id)
  for (const n of outside.mainNodes) addMainId(n.id)
  for (const n of mine.mainNodes) addMainId(n.id)

  const mergedMainNodes: MainNode[] = []
  for (const id of mainIdOrder) {
    const merged = mergeMainNode(baseMainById.get(id), outMainById.get(id), myMainById.get(id))
    if (merged) mergedMainNodes.push(merged)
  }

  const baseBranchById = new Map(base.branches.map((b) => [b.id, b]))
  const outBranchById = new Map(outside.branches.map((b) => [b.id, b]))
  const myBranchById = new Map(mine.branches.map((b) => [b.id, b]))

  const branchIdOrder: string[] = []
  const seenBranch = new Set<string>()
  const addBranchId = (id: string) => {
    if (seenBranch.has(id)) return
    seenBranch.add(id)
    branchIdOrder.push(id)
  }
  for (const b of base.branches) addBranchId(b.id)
  for (const b of outside.branches) addBranchId(b.id)
  for (const b of mine.branches) addBranchId(b.id)

  const mergedBranches: BranchNode[] = []
  for (const id of branchIdOrder) {
    const merged = mergeBranchNode(
      baseBranchById.get(id),
      outBranchById.get(id),
      myBranchById.get(id)
    )
    if (merged) mergedBranches.push(merged)
  }

  const mergedStatus = mergeScalarField(
    base.status,
    outside.status,
    mine.status,
    outside.updatedAt,
    mine.updatedAt
  )
  const mergedArchive = mergeScalarField(
    base.archive,
    outside.archive,
    mine.archive,
    outside.updatedAt,
    mine.updatedAt
  )
  const mergedMainTarget = mergeScalarField(
    base.mainTarget,
    outside.mainTarget,
    mine.mainTarget,
    outside.updatedAt,
    mine.updatedAt
  )
  const mergedFilePath = mergeScalarField(
    base.filePath,
    outside.filePath,
    mine.filePath,
    outside.updatedAt,
    mine.updatedAt
  )
  const mergedLiveMission = mergeScalarField(
    base.liveMission,
    outside.liveMission,
    mine.liveMission,
    outside.updatedAt,
    mine.updatedAt
  )

  const mergedDoc: CogniVeinDocument = {
    schemaVersion: 1,
    id: mine.id || outside.id || base.id,
    title: mergeScalarField(
      base.title,
      outside.title,
      mine.title,
      outside.updatedAt,
      mine.updatedAt
    ),
    goal: mergeScalarField(base.goal, outside.goal, mine.goal, outside.updatedAt, mine.updatedAt),
    status: mergedStatus,
    tags: mergeStringSet(base.tags, outside.tags, mine.tags),
    mainNodes: mergedMainNodes,
    branches: mergedBranches,
    createdAt: Math.min(base.createdAt, outside.createdAt, mine.createdAt),
    updatedAt: Math.max(base.updatedAt, outside.updatedAt, mine.updatedAt)
  }

  if (mergedMainTarget) mergedDoc.mainTarget = mergedMainTarget
  if (mergedFilePath) mergedDoc.filePath = mergedFilePath
  if (mergedArchive) mergedDoc.archive = mergedArchive
  if (mergedLiveMission) mergedDoc.liveMission = mergedLiveMission

  return mergedDoc
}

export interface HostFileBaselineIds {
  mainNodeIds: string[]
  branches: Record<
    string,
    {
      replyIds: string[]
      workLogIds: string[]
      artifactIds: string[]
    }
  >
}

/**
 * Builds the initial `lastConfirmedHostDoc` baseline for an editor mounting a bound file.
 * Excludes host-only unseen items (e.g. `UNSEEN_NEW`) that are neither in the persisted
 * `GATE_META_KEY` file baseline nor in the local disk document so cold reopen NEVER treats
 * unseen host additions as local disk deletions.
 */
export function buildInitialConfirmedHostBaseline(
  hostSandbox: CogniVeinDocument,
  localDoc: CogniVeinDocument,
  fileBaselineIds?: HostFileBaselineIds
): CogniVeinDocument {
  if (localDoc.id !== hostSandbox.id) {
    return cloneDoc(hostSandbox)
  }
  const base = cloneDoc(hostSandbox)
  const localMainIds = new Set(localDoc.mainNodes.map((n) => n.id))
  const localBranchById = new Map(localDoc.branches.map((b) => [b.id, b]))
  const alignBranchLifecycle = (pruned: BranchNode, hBr: BranchNode, localBr?: BranchNode) => {
    if (!localBr) return
    if (
      (hBr.decision ||
        hBr.status === 'locked' ||
        hBr.status === 'merged' ||
        hBr.status === 'abandoned') &&
      !localBr.decision &&
      localBr.status !== hBr.status
    ) {
      pruned.status = localBr.status
      delete pruned.decision
      if (!localBr.mergedMainNodeId) delete pruned.mergedMainNodeId
    } else if (!hBr.decision && localBr.decision && localBr.decision.lockedAt < hBr.updatedAt) {
      pruned.status = localBr.status
      pruned.decision = JSON.parse(JSON.stringify(localBr.decision)) as BranchNode['decision']
    }
  }

  if (fileBaselineIds) {
    const fbMainIds = new Set(fileBaselineIds.mainNodeIds)
    base.mainNodes = base.mainNodes.filter((n) => fbMainIds.has(n.id) || localMainIds.has(n.id))
    const nextBranches: BranchNode[] = []
    for (const hBr of base.branches) {
      const localBr = localBranchById.get(hBr.id)
      const fbBr = fileBaselineIds.branches[hBr.id]
      if (!fbBr && !localBr) continue
      const fbReplyIds = new Set(fbBr?.replyIds ?? [])
      const fbWorkIds = new Set(fbBr?.workLogIds ?? [])
      const fbArtIds = new Set(fbBr?.artifactIds ?? [])
      const localReplyIds = new Set((localBr?.replies ?? []).map((r) => r.id))
      const localWorkIds = new Set((localBr?.workLog ?? []).map((w) => w.id))
      const localArtIds = new Set((localBr?.artifacts ?? []).map((a) => a.id))
      const pruned = cloneDoc({ ...base, branches: [hBr] }).branches[0]
      alignBranchLifecycle(pruned, hBr, localBr)
      pruned.replies = pruned.replies.filter((r) => fbReplyIds.has(r.id) || localReplyIds.has(r.id))
      if (pruned.workLog) {
        const filtered = pruned.workLog.filter((w) => fbWorkIds.has(w.id) || localWorkIds.has(w.id))
        if (filtered.length > 0) pruned.workLog = filtered
        else delete pruned.workLog
      }
      if (pruned.artifacts) {
        const filtered = pruned.artifacts.filter((a) => fbArtIds.has(a.id) || localArtIds.has(a.id))
        if (filtered.length > 0) pruned.artifacts = filtered
        else delete pruned.artifacts
      }
      nextBranches.push(pruned)
    }
    base.branches = nextBranches
    return base
  }

  // No persisted fileBaselineIds available (legacy fixture / mock bridge): intersect with localDoc
  // so host-only unseen replies are never misinterpreted as local deletions.
  base.mainNodes = base.mainNodes.filter((n) => localMainIds.has(n.id))
  const nextBranches: BranchNode[] = []
  for (const hBr of base.branches) {
    const localBr = localBranchById.get(hBr.id)
    if (!localBr) continue
    const localReplyIds = new Set(localBr.replies.map((r) => r.id))
    const localWorkIds = new Set((localBr.workLog ?? []).map((w) => w.id))
    const localArtIds = new Set((localBr.artifacts ?? []).map((a) => a.id))
    const pruned = cloneDoc({ ...base, branches: [hBr] }).branches[0]
    alignBranchLifecycle(pruned, hBr, localBr)
    pruned.replies = pruned.replies.filter((r) => localReplyIds.has(r.id))
    if (pruned.workLog) {
      const filtered = pruned.workLog.filter((w) => localWorkIds.has(w.id))
      if (filtered.length > 0) pruned.workLog = filtered
      else delete pruned.workLog
    }
    if (pruned.artifacts) {
      const filtered = pruned.artifacts.filter((a) => localArtIds.has(a.id))
      if (filtered.length > 0) pruned.artifacts = filtered
      else delete pruned.artifacts
    }
    nextBranches.push(pruned)
  }
  base.branches = nextBranches
  return base
}

/**
 * 3-way merges an authoritative host sandbox response into the editor's current document,
 * preserving newer local/external user edits (e.g., USER_EXTERNAL_REPLY) while overlaying
 * host-owned trust fields (`dispatch`, `gateReport`, `strikeState`, `auditBrief`) strictly from hostSandbox.
 */
export function mergeHostAuthoritativeDocument(
  base: CogniVeinDocument | undefined,
  localDoc: CogniVeinDocument,
  hostSandbox: CogniVeinDocument
): CogniVeinDocument {
  if (localDoc.id !== hostSandbox.id) {
    return normalizeDocument(hostSandbox)
  }
  const effectiveBase = base && base.id === localDoc.id ? base : localDoc
  const merged = mergeDocuments(effectiveBase, localDoc, hostSandbox)
  const hostBranchById = new Map(hostSandbox.branches.map((b) => [b.id, b]))
  for (const br of merged.branches) {
    const hostBr = hostBranchById.get(br.id)
    if (!hostBr) continue
    if (hostBr.dispatch) br.dispatch = JSON.parse(JSON.stringify(hostBr.dispatch))
    else delete br.dispatch
    if (hostBr.gateReport) br.gateReport = JSON.parse(JSON.stringify(hostBr.gateReport))
    else delete br.gateReport
    if (hostBr.strikeState) br.strikeState = JSON.parse(JSON.stringify(hostBr.strikeState))
    else delete br.strikeState
    if (hostBr.auditBrief) br.auditBrief = JSON.parse(JSON.stringify(hostBr.auditBrief))
    else delete br.auditBrief
  }
  return normalizeDocument(merged)
}

export interface DecodeResult {
  document: CogniVeinDocument
  recoveredFromMalformed: boolean
  warning?: string
  preMigrationDocument?: CogniVeinDocument
  starterMigrated?: boolean
}

const LEGACY_STARTER_SANDBOX_ID = 'sb_cognivein_starter_01'
const LEGACY_STARTER_BRANCH_IDS = new Set(['b_sync_01', 'b_canvas_02', 'b_archive_03'])

interface StarterV03GateSeed {
  gateReport: GateReport
  strikeState: BranchStrikeState
  auditBrief?: AuditBriefRecord
}

function buildStarterV03GateSeed(branchId: string, anchor: number): StarterV03GateSeed | null {
  const safeAnchor = Number.isFinite(anchor) && anchor > 7_200_000 ? anchor : 1_766_899_200_000
  const t2 = safeAnchor - 3_600_000
  const t3 = safeAnchor - 1_800_000
  const makePassChecks = (checkedAt: number): GateReport['checks'] =>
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

  if (branchId === 'b_sync_01') {
    const ts = t2 - 180_000
    return {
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
        checkedAt: ts,
        checks: makePassChecks(ts),
        violations: [],
        totalViolations: 0
      },
      strikeState: {
        count: 0,
        phase: 'ok',
        lastUpdatedAt: ts,
        history: []
      }
    }
  }
  if (branchId === 'b_canvas_02') {
    const ts = t3 - 180_000
    return {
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
        checkedAt: ts,
        checks: makePassChecks(ts),
        violations: [],
        totalViolations: 0
      },
      strikeState: {
        count: 0,
        phase: 'ok',
        lastUpdatedAt: ts,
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
    }
  }
  if (branchId === 'b_archive_03') {
    const ts = safeAnchor - 150_000
    return {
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
        checkedAt: ts,
        checks: makePassChecks(ts),
        violations: [],
        totalViolations: 0
      },
      strikeState: {
        count: 0,
        phase: 'ok',
        lastUpdatedAt: ts,
        history: []
      }
    }
  }
  return null
}

const STORAGE_QUOTA_BYTES = 256 * 1024

/**
 * Pure deterministic upgrade helper for legacy v0.1.0 & v0.2.x `sb_cognivein_starter_01` documents.
 * - Backfills `workLog`, `artifacts`, and multi-turn `replies` for v0.1.0 starter branches when empty.
 * - Backfills consistent v0.3.0 `gateReport`, `strikeState`, and `auditBrief` (identical to Worker `src/graph.ts`)
 *   when absent on v0.1.0 / v0.2.x starter branches while strictly preserving any existing user-run reports.
 * - Enforces the exact same 256 KiB host storage ceiling as Worker so near-limit legacy documents are
 *   never expanded (avoiding locked/merged branch backfill and syncDoc conflicts).
 */
export function migrateLegacyStarterSandbox(doc: CogniVeinDocument): CogniVeinDocument {
  if (!doc || doc.id !== LEGACY_STARTER_SANDBOX_ID) return doc
  const anchor = doc.updatedAt > 7_200_000 ? doc.updatedAt : 1_766_899_200_000
  const seedDoc = createDefaultStarterDocument(anchor)
  const seedById = new Map(seedDoc.branches.map((b) => [b.id, b]))

  let changed = false
  const nextBranches = doc.branches.map((branch) => {
    if (!LEGACY_STARTER_BRANCH_IDS.has(branch.id)) return branch
    const seed = seedById.get(branch.id)
    if (!seed) return branch

    let updatedBranch: BranchNode = branch
    let branchChanged = false

    // 1. Legacy v0.1.0 backfill: workLog, artifacts, multi-turn replies (never overwrite existing user replies by ID)
    if ((branch.workLog?.length ?? 0) === 0 && (branch.artifacts?.length ?? 0) === 0) {
      branchChanged = true
      const existingReplyIds = new Set(branch.replies.map((r) => r.id))
      const missingSeedReplies = seed.replies.filter((r) => !existingReplyIds.has(r.id))
      const mergedReplies = [...branch.replies, ...missingSeedReplies]
        .map((r) => ({ ...r }))
        .sort((a, b) =>
          a.capturedAt !== b.capturedAt ? a.capturedAt - b.capturedAt : a.id.localeCompare(b.id)
        )

      const seal = branch.decision?.sealHash
      const workLog = (seed.workLog ?? []).map((item) => {
        if (!seal) return { ...item }
        if (item.id === 'w_sync_04') {
          return {
            ...item,
            title: `拍板锁死并合入主线节点 #${seal}`,
            evidence: `seal #${seal} → n_merge_03`
          }
        }
        if (item.id === 'w_canvas_04') {
          return {
            ...item,
            title: `拍板锁死确定性画布布局方案 #${seal}`,
            evidence: `seal #${seal}`
          }
        }
        return { ...item }
      })

      const artifacts = (seed.artifacts ?? []).map((art) => ({ ...art }))
      updatedBranch = {
        ...updatedBranch,
        workLog,
        artifacts,
        replies: mergedReplies
      }
    }

    // 2. Legacy v0.1.0 & v0.2.x backfill: v0.3.0 gateReport / strikeState / auditBrief
    // Strictly idempotent: never overwrite existing user-run gateReport, strikeState, or auditBrief
    const hadExistingGateOrStrike = Boolean(branch.gateReport || branch.strikeState)
    const fallbackV03 = buildStarterV03GateSeed(branch.id, anchor)
    const seedGateReport = seed.gateReport ?? fallbackV03?.gateReport
    const seedStrikeState = seed.strikeState ?? fallbackV03?.strikeState
    const seedAuditBrief = seed.auditBrief ?? fallbackV03?.auditBrief

    if (!updatedBranch.gateReport && seedGateReport) {
      branchChanged = true
      updatedBranch = {
        ...updatedBranch,
        gateReport: JSON.parse(JSON.stringify(seedGateReport)) as GateReport
      }
    }
    if (!updatedBranch.strikeState && seedStrikeState) {
      branchChanged = true
      updatedBranch = {
        ...updatedBranch,
        strikeState: JSON.parse(JSON.stringify(seedStrikeState)) as BranchStrikeState
      }
    }
    if (!updatedBranch.auditBrief && !hadExistingGateOrStrike && seedAuditBrief) {
      branchChanged = true
      updatedBranch = {
        ...updatedBranch,
        auditBrief: JSON.parse(JSON.stringify(seedAuditBrief)) as AuditBriefRecord
      }
    }

    if (branchChanged) changed = true
    return updatedBranch
  })

  if (!changed) return doc
  const candidate: CogniVeinDocument = {
    ...cloneDoc(doc),
    branches: nextBranches
  }
  const projectedStore = {
    activeSandboxId: candidate.id,
    sandboxes: [candidate],
    updatedAt: Math.max(Date.now(), candidate.updatedAt + 1)
  }
  const projectedBytes = new TextEncoder().encode(JSON.stringify(projectedStore)).length
  if (projectedBytes > STORAGE_QUOTA_BYTES) {
    return doc
  }
  return candidate
}

export function decodeDocumentWithStatus(
  content: EditorContent,
  options?: { skipStarterMigration?: boolean }
): DecodeResult {
  if (content.kind !== 'text') {
    return {
      document: createDefaultStarterDocument(),
      recoveredFromMalformed: true,
      warning: '检测到非文本内容，已回退为默认智脉模板。'
    }
  }
  const rawText = content.text.trim()
  if (!rawText) {
    return {
      document: createDefaultStarterDocument(),
      recoveredFromMalformed: true,
      warning: '文档为空，已自动载入智脉默认起始沙盘。'
    }
  }
  try {
    const parsed: unknown = JSON.parse(rawText)
    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
      return {
        document: createDefaultStarterDocument(),
        recoveredFromMalformed: true,
        warning: 'JSON 根节点不是对象，已回退为默认智脉模板。'
      }
    }
    const normalized = normalizeDocument(parsed)
    if (options?.skipStarterMigration) {
      return {
        document: normalized,
        recoveredFromMalformed: false
      }
    }
    const migrated = migrateLegacyStarterSandbox(normalized)
    const starterMigrated = stableJson(migrated) !== stableJson(normalized)
    return {
      document: migrated,
      recoveredFromMalformed: false,
      ...(starterMigrated ? { preMigrationDocument: normalized, starterMigrated: true } : {})
    }
  } catch (err) {
    const detail = err instanceof Error ? err.message : String(err)
    return {
      document: createDefaultStarterDocument(),
      recoveredFromMalformed: true,
      warning: `JSON 解析失败（${detail}），已安全回退为默认模板，未覆盖原文件。`
    }
  }
}

export function decodeDocument(content: EditorContent): CogniVeinDocument {
  return decodeDocumentWithStatus(content).document
}

export function encodeDocument(doc: CogniVeinDocument): EditorContent {
  return {
    kind: 'text',
    text: `${JSON.stringify(doc, null, 2)}\n`
  }
}

export interface EditorSyncController {
  readonly readOnly: boolean
  readonly recoveredFromMalformed: boolean
  readonly recoveryLocked: boolean
  readonly recoveryWarning?: string
  readonly starterMigrated: boolean
  getPreMigrationValue(): CogniVeinDocument | null
  /**
   * Reverts the in-memory working draft back to the un-expanded pre-migration document
   * WITHOUT emitting `session.change` or marking dirty (used when host skips legacy migration
   * due to multi-sandbox quota so subsequent edits draft cleanly without leaked demo fields).
   */
  revertToPreMigrationWithoutWrite(): CogniVeinDocument | null
  /**
   * Confirms whether the host storage quota permits legacy starter migration.
   * When `deferStarterMigration` is enabled on `startEditorSync`, the working draft stays strictly
   * on the un-expanded raw document until this call resolves.
   */
  confirmStarterMigration(allowMigration: boolean): CogniVeinDocument | null
  getValue(): CogniVeinDocument
  isDirty(): boolean
  /** Applies a local mutation, bumps updatedAt, and schedules debounced persistence. */
  update(mutator: (draft: CogniVeinDocument) => CogniVeinDocument | void): CogniVeinDocument
  /** Replaces the local value with a full normalized document (e.g. returned from worker RPC). */
  applyRemoteResult(next: CogniVeinDocument): CogniVeinDocument
  /** Unlocks recovery protection after explicit user confirmation and commits the template. */
  confirmRecoveryOverwrite(nextDoc?: CogniVeinDocument): CogniVeinDocument
  flush(): Promise<void>
  /** Fires strictly AFTER `session.flush()` resolves cleanly for a committed revision (never before flush or on rejection). */
  onFlush(handler: (flushedDoc: CogniVeinDocument) => void | Promise<void>): Disposable
  onExternalChange(handler: (doc: CogniVeinDocument) => void): Disposable
  dispose(): void
}

export interface StartEditorSyncOptions {
  debounceMs?: number
  deferStarterMigration?: boolean
  onParseWarning?: (message: string) => void
}

/**
 * Starts live document sync backed by `loft.document.session()`.
 */
export async function startEditorSync(
  options: StartEditorSyncOptions = {}
): Promise<EditorSyncController> {
  if (typeof loft === 'undefined' || !loft.document) {
    return createStandaloneSync(createDefaultStarterDocument())
  }

  let recoveredFromMalformed = false
  let recoveryLocked = false
  let recoveryWarning: string | undefined
  let starterMigrated = false
  let preMigrationDoc: CogniVeinDocument | null = null
  let starterMigrationDeferred = Boolean(options.deferStarterMigration)
  let suppressStarterMigration = false
  let workingValueOverride: CogniVeinDocument | null = null

  const userDebounceMs = Math.max(0, options.debounceMs ?? 200)
  // Give the underlying session a slightly longer backup debounce so our own timer drives
  // `session.flush()` at `userDebounceMs` and observes the exact post-flush resolution/rejection.
  const session: EditorSession<CogniVeinDocument> = await loft.document.session<CogniVeinDocument>({
    debounceMs: userDebounceMs + 50,
    decode: (content) => {
      const result = decodeDocumentWithStatus(content, {
        skipStarterMigration: suppressStarterMigration || starterMigrationDeferred
      })
      recoveredFromMalformed = result.recoveredFromMalformed
      recoveryLocked = result.recoveredFromMalformed
      recoveryWarning = result.warning
      starterMigrated = Boolean(result.starterMigrated)
      preMigrationDoc = result.preMigrationDocument ? cloneDoc(result.preMigrationDocument) : null
      if (result.recoveredFromMalformed && result.warning && options.onParseWarning) {
        options.onParseWarning(result.warning)
      }
      return result.document
    },
    encode: encodeDocument,
    merge: mergeDocuments
  })

  const activeValue = (): CogniVeinDocument => workingValueOverride ?? session.value
  const isReadOnlyLiveMirror = (): boolean => Boolean(activeValue()?.liveMission?.readonly === true)

  let dirty = false
  let lastSerialized = stableJson(session.value)
  let changeSeq = 0
  let debounceTimer: ReturnType<typeof setTimeout> | null = null
  let inFlightFlush: Promise<void> | null = null
  let disposed = false
  const listeners = new Set<(doc: CogniVeinDocument) => void>()
  const flushListeners = new Set<(doc: CogniVeinDocument) => void | Promise<void>>()

  const clearDebounceTimer = (): void => {
    if (debounceTimer !== null) {
      clearTimeout(debounceTimer)
      debounceTimer = null
    }
  }

  const notifyFlushed = async (flushedDoc: CogniVeinDocument): Promise<void> => {
    for (const listener of Array.from(flushListeners)) {
      await listener(cloneDoc(flushedDoc))
    }
  }

  const flushInternal = async (): Promise<void> => {
    clearDebounceTimer()
    if (disposed || session.readOnly || recoveryLocked || isReadOnlyLiveMirror()) return
    if (inFlightFlush) {
      await inFlightFlush
      if (!dirty || disposed) return
    }
    const startSeq = changeSeq
    const hadPendingDirty = dirty
    const candidateDoc = cloneDoc(activeValue())
    const run = (async () => {
      await session.flush()
      if (disposed) return
      if (changeSeq === startSeq) {
        dirty = false
        lastSerialized = stableJson(activeValue())
      }
      if (hadPendingDirty) {
        await notifyFlushed(candidateDoc)
      }
    })()
    inFlightFlush = run
    try {
      await run
    } finally {
      if (inFlightFlush === run) {
        inFlightFlush = null
      }
    }
  }

  const scheduleDebounceFlush = (): void => {
    clearDebounceTimer()
    if (disposed) return
    debounceTimer = setTimeout(() => {
      debounceTimer = null
      if (!disposed && dirty) {
        void flushInternal().catch(() => {
          // Keep dirty=true and skip onFlush on refused background flush; caller/host handles errors.
        })
      }
    }, userDebounceMs)
  }

  const editorFlushDisposable =
    typeof loft.on === 'function'
      ? loft.on('editor.flush', () => (dirty ? flushInternal() : undefined))
      : null

  const replaceDisposable = session.onReplace((externalDoc) => {
    clearDebounceTimer()
    workingValueOverride = null
    const serialized = stableJson(externalDoc)
    lastSerialized = serialized
    dirty = false
    for (const listener of listeners) {
      listener(cloneDoc(externalDoc))
    }
  })

  const commitChange = (nextDoc: CogniVeinDocument): CogniVeinDocument => {
    // Unified write guard: never emit session.change or set dirty while readOnly, recoveryLocked, or live mirror!
    if (session.readOnly || recoveryLocked || isReadOnlyLiveMirror()) {
      return cloneDoc(activeValue())
    }
    const normalized = normalizeDocument(nextDoc)
    const serialized = stableJson(normalized)
    if (serialized === lastSerialized) {
      return cloneDoc(activeValue())
    }
    workingValueOverride = null
    lastSerialized = serialized
    changeSeq += 1
    dirty = true
    session.change(normalized)
    scheduleDebounceFlush()
    return cloneDoc(normalized)
  }

  return {
    get readOnly() {
      return session.readOnly
    },
    get recoveredFromMalformed() {
      return recoveredFromMalformed
    },
    get recoveryLocked() {
      return recoveryLocked
    },
    get recoveryWarning() {
      return recoveryWarning
    },
    get starterMigrated() {
      return starterMigrated
    },
    getPreMigrationValue() {
      return preMigrationDoc ? cloneDoc(preMigrationDoc) : null
    },
    revertToPreMigrationWithoutWrite() {
      if (!preMigrationDoc) return null
      starterMigrationDeferred = false
      suppressStarterMigration = true
      starterMigrated = false
      workingValueOverride = normalizeDocument(cloneDoc(preMigrationDoc))
      lastSerialized = stableJson(workingValueOverride)
      dirty = false
      return cloneDoc(workingValueOverride)
    },
    confirmStarterMigration(allowMigration: boolean) {
      starterMigrationDeferred = false
      if (!allowMigration) {
        suppressStarterMigration = true
        starterMigrated = false
        if (preMigrationDoc) {
          workingValueOverride = normalizeDocument(cloneDoc(preMigrationDoc))
          lastSerialized = stableJson(workingValueOverride)
          dirty = false
        }
        return null
      }
      if (dirty || session.readOnly || recoveryLocked) {
        return null
      }
      const cur = activeValue()
      const migrated = migrateLegacyStarterSandbox(cur)
      if (stableJson(migrated) === stableJson(cur)) {
        return null
      }
      preMigrationDoc = cloneDoc(cur)
      starterMigrated = true
      return cloneDoc(migrated)
    },
    getValue() {
      return cloneDoc(activeValue())
    },
    isDirty() {
      return dirty
    },
    update(mutator) {
      if (session.readOnly || recoveryLocked || isReadOnlyLiveMirror())
        return cloneDoc(activeValue())
      const baseVal = activeValue()
      const draft = cloneDoc(baseVal)
      const before = stableJson(draft)
      const returned = mutator(draft)
      const candidate = returned ?? draft
      if (stableJson(candidate) === before) {
        return cloneDoc(baseVal)
      }
      candidate.updatedAt = Math.max(Date.now(), baseVal.updatedAt + 1)
      return commitChange(candidate)
    },
    applyRemoteResult(next) {
      if (session.readOnly || recoveryLocked || isReadOnlyLiveMirror())
        return cloneDoc(activeValue())
      return commitChange(next)
    },
    confirmRecoveryOverwrite(nextDoc) {
      if (session.readOnly) return cloneDoc(activeValue())
      recoveryLocked = false
      recoveredFromMalformed = false
      workingValueOverride = null
      const target = normalizeDocument(nextDoc ?? session.value)
      const serialized = stableJson(target)
      lastSerialized = serialized
      changeSeq += 1
      dirty = true
      session.change(target)
      scheduleDebounceFlush()
      return cloneDoc(target)
    },
    async flush() {
      await flushInternal()
    },
    onFlush(handler) {
      flushListeners.add(handler)
      return {
        dispose() {
          flushListeners.delete(handler)
        }
      }
    },
    onExternalChange(handler) {
      listeners.add(handler)
      return {
        dispose() {
          listeners.delete(handler)
        }
      }
    },
    dispose() {
      disposed = true
      clearDebounceTimer()
      editorFlushDisposable?.dispose()
      replaceDisposable.dispose()
      listeners.clear()
      flushListeners.clear()
      session.dispose()
    }
  }
}

/**
 * In-memory sync controller for standalone preview or fallback environments without `loft.document`.
 */
export function createStandaloneSync(
  initialDoc: CogniVeinDocument = createDefaultStarterDocument(),
  readOnly = false
): EditorSyncController {
  let current = normalizeDocument(initialDoc)
  let dirty = false
  const listeners = new Set<(doc: CogniVeinDocument) => void>()
  const flushListeners = new Set<(doc: CogniVeinDocument) => void | Promise<void>>()

  return {
    readOnly,
    recoveredFromMalformed: false,
    recoveryLocked: false,
    starterMigrated: false,
    getPreMigrationValue() {
      return null
    },
    revertToPreMigrationWithoutWrite() {
      return null
    },
    confirmStarterMigration() {
      return null
    },
    getValue() {
      return cloneDoc(current)
    },
    isDirty() {
      return dirty
    },
    update(mutator) {
      if (readOnly) return cloneDoc(current)
      const draft = cloneDoc(current)
      const before = stableJson(draft)
      const returned = mutator(draft)
      const candidate = returned ?? draft
      if (stableJson(candidate) === before) {
        return cloneDoc(current)
      }
      candidate.updatedAt = Math.max(Date.now(), current.updatedAt + 1)
      current = normalizeDocument(candidate)
      dirty = true
      return cloneDoc(current)
    },
    applyRemoteResult(next) {
      if (readOnly) return cloneDoc(current)
      current = normalizeDocument(next)
      dirty = true
      return cloneDoc(current)
    },
    confirmRecoveryOverwrite(nextDoc) {
      if (readOnly) return cloneDoc(current)
      current = normalizeDocument(nextDoc ?? current)
      dirty = true
      return cloneDoc(current)
    },
    async flush() {
      const hadPendingDirty = dirty
      dirty = false
      if (hadPendingDirty) {
        const snapshot = cloneDoc(current)
        for (const listener of Array.from(flushListeners)) {
          await listener(cloneDoc(snapshot))
        }
      }
    },
    onFlush(handler) {
      flushListeners.add(handler)
      return {
        dispose() {
          flushListeners.delete(handler)
        }
      }
    },
    onExternalChange(handler) {
      listeners.add(handler)
      return {
        dispose() {
          listeners.delete(handler)
        }
      }
    },
    dispose() {
      listeners.clear()
      flushListeners.clear()
    }
  }
}

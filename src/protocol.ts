import type {
  AuditBriefRecord,
  BotChatSummary,
  BotInfo,
  BranchArtifact,
  BranchArtifactKind,
  BranchNode,
  BranchReply,
  BranchStrikeState,
  BranchWorkItem,
  BranchWorkKind,
  BranchWorkStatus,
  CogniVeinSandbox,
  CogniVeinStoreState,
  DispatchMode,
  GateReport,
  LiveSyncMeta,
  MainNode,
  RepairDispatchMode,
  StrikePhase,
  VerifyVerdict
} from './types'

export const COGNIVEIN_PROTOCOL_VERSION = '0.3' as const
export const GATE_MAX_VIOLATIONS = 30 as const

export const COGNIVEIN_EVENTS = {
  updated: 'cognivein.updated'
} as const

export const COGNIVEIN_COMMANDS = {
  openCanvas: 'cognivein.openCanvas',
  newSandbox: 'cognivein.newSandbox',
  archiveActive: 'cognivein.archiveActive',
  runGate: 'cognivein.runGate',
  generateAuditBrief: 'cognivein.generateAuditBrief'
} as const

export const COGNIVEIN_ERROR_CODES = {
  SELF_APPROVAL_BLOCKED: 'SELF_APPROVAL_BLOCKED',
  STRIKE_3_HALTED: 'STRIKE_3_HALTED',
  VERIFICATION_UNTRUSTED: 'VERIFICATION_UNTRUSTED',
  GATE_TARGET_MISSING: 'GATE_TARGET_MISSING',
  GATE_EXECUTION_FAILED: 'GATE_EXECUTION_FAILED',
  READONLY_LIVE_MISSION: 'READONLY_LIVE_MISSION',
  ITEM_UID_MISMATCH: 'ITEM_UID_MISMATCH',
  INVALID_PARAMS: 'invalid_params',
  CONFLICT: 'conflict'
} as const

export const COGNIVEIN_V03_RPC_METHODS = [
  'cognivein.branch.runGate',
  'cognivein.branch.dispatchRepair',
  'cognivein.branch.resetStrike',
  'cognivein.branch.generateAuditBrief',
  'cognivein.branch.dispatchBlindVerify',
  'cognivein.branch.recordVerifyVerdict'
] as const

type Request<I, O> = { input: I; output: O }
type State = { state: CogniVeinStoreState }
type Sandbox = { sandbox: CogniVeinSandbox }
type Branch = Sandbox & { branch: BranchNode }
type Dispatched = Branch & { dispatched: boolean; dispatchError?: string }
type SandboxId = { sandboxId: string }
type BranchId = SandboxId & { branchId: string }
type Brief = SandboxId & Pick<BranchNode, 'parentMainNodeId' | 'title' | 'question' | 'assigneeBot'>

export interface BranchRunGateInput extends BranchId {
  targetPath?: string
  baseRef?: string
  requireTools?: string[]
  receiptId?: string
}

export interface BranchRunGateOutput extends Sandbox {
  branch?: BranchNode
  report: GateReport
  strikeState: BranchStrikeState
}

export interface BranchDispatchRepairInput extends BranchId {
  mode: RepairDispatchMode
  escalateBotName?: string
  expectedCheckId?: number
  expectedCheckedAt?: number
  expectedCommitSha?: string
  expectedStage?: StrikePhase
  expectedWorkspacePath?: string
  expectedHasGateReport?: boolean
}

export interface BranchDispatchRepairOutput extends Sandbox {
  branch?: BranchNode
  dispatched: boolean
  mode: RepairDispatchMode
  targetBot: string
  compactPrompt: string
  note: string
}

export interface BranchResetStrikeInput extends BranchId {
  reason?: string
}

export interface BranchResetStrikeOutput extends Sandbox {
  branch?: BranchNode
}

export interface BranchGenerateAuditBriefInput extends BranchId {
  targetPath?: string
  baseRef?: string
}

export interface BranchGenerateAuditBriefOutput extends Sandbox {
  branch?: BranchNode
  auditBrief: AuditBriefRecord
}

export interface BranchDispatchBlindVerifyInput extends BranchId {
  verifierBot: string
  expectedCheckId?: number
  expectedCheckedAt?: number
  expectedCommitSha?: string
  expectedBriefGeneratedAt?: number
  expectedWorkspacePath?: string
  expectedHasGateReport?: boolean
}

export interface BranchDispatchBlindVerifyOutput extends Sandbox {
  branch?: BranchNode
  dispatched: boolean
  auditBrief: AuditBriefRecord
  note: string
}

export interface BranchRecordVerifyVerdictInput extends BranchId {
  verifierBot: string
  verdict: VerifyVerdict
  summary: string
  verifierDispatchId?: string
}

export interface BranchRecordVerifyVerdictOutput extends Sandbox {
  branch?: BranchNode
}

export interface Updated {
  activeSandboxId: string | null
  activeBranches: number
  lockedPendingMerge: number
  archivedCount: number
  updatedAt: number
  /** Optional v0.3.0 gate & circuit-breaker counters (backward-compatible) */
  gateFailedBranches?: number
  haltedBranches?: number
  pendingBlindAudits?: number
  /** Optional v0.4.0 live mission sync counters (backward-compatible) */
  activeMissionsCount?: number
  runningWorkersCount?: number
  needsYouCount?: number
  lastSyncedAt?: number | null
}

export interface Requests {
  'cognivein.state.get': Request<
    { refreshIfStale?: boolean },
    State & {
      bots: BotInfo[]
      workspace: { workspaceId?: string; displayName: string; branch: string } | null
      verifiedAuditBranches?: Record<string, boolean>
      migrationSkippedDueToQuota?: boolean
      liveMeta?: LiveSyncMeta
    }
  >
  'cognivein.refreshLiveMissions': Request<
    { force?: boolean },
    State & {
      bots: BotInfo[]
      workspace: { workspaceId?: string; displayName: string; branch: string } | null
      verifiedAuditBranches?: Record<string, boolean>
      migrationSkippedDueToQuota?: boolean
      liveMeta: LiveSyncMeta
    }
  >
  'cognivein.promoteLiveMission': Request<
    SandboxId & { expectedItemUid?: string },
    {
      ok: boolean
      sandbox?: CogniVeinSandbox
      state?: CogniVeinStoreState
      opened?: boolean
      openError?: string
      pathPersistWarning?: string
      error?: string
    }
  >
  'cognivein.bots.list': Request<
    { refresh?: boolean },
    {
      bots: BotInfo[]
      source: 'live-cli' | 'fallback'
      error?: string
    }
  >
  'cognivein.bots.chats': Request<{ botName: string }, { chats: BotChatSummary[]; error?: string }>
  'cognivein.sandbox.create': Request<
    {
      title: string
      goal: string
      mainBot?: string
      tags?: string[]
    },
    Sandbox & State
  >
  'cognivein.sandbox.select': Request<SandboxId, State>
  'cognivein.sandbox.syncDoc': Request<Sandbox, Sandbox & State>
  'cognivein.main.addNode': Request<
    SandboxId & {
      kind: 'milestone' | 'note'
      title: string
      summary: string
      refs?: string[]
    },
    { node: MainNode } & Sandbox
  >
  'cognivein.branch.previewBrief': Request<Brief, { brief: string }>
  'cognivein.branch.fork': Request<
    Brief & {
      laneColor?: BranchNode['laneColor']
      customBrief?: string
      dispatchNow?: boolean
      dispatchMode?: DispatchMode
    },
    Dispatched
  >
  'cognivein.branch.dispatch': Request<
    BranchId & { mode?: DispatchMode; customBrief?: string },
    Dispatched
  >
  'cognivein.branch.syncReply': Request<
    BranchId,
    Branch & { newReplyAdded: boolean; error?: string }
  >
  'cognivein.branch.addManualReply': Request<
    BranchId & { author: string; content: string; role?: BranchReply['role'] },
    Branch
  >
  'cognivein.branch.addWorkItem': Request<
    BranchId & {
      kind: BranchWorkKind
      status: BranchWorkStatus
      title: string
      detail?: string
      evidence?: string
      actor?: string
    },
    Branch & { workItem: BranchWorkItem }
  >
  'cognivein.branch.toggleWorkItem': Request<
    BranchId & {
      workItemId: string
      status: BranchWorkStatus
    },
    Branch & { workItem: BranchWorkItem }
  >
  'cognivein.branch.addArtifact': Request<
    BranchId & {
      label: string
      kind: BranchArtifactKind
      ref: string
      note?: string
    },
    Branch & { artifact: BranchArtifact }
  >
  'cognivein.branch.sendFollowup': Request<
    BranchId & {
      content: string
      sendToBot?: boolean
    },
    Branch & { reply: BranchReply; sent: boolean; sendError?: string }
  >
  'cognivein.branch.lock': Request<
    BranchId & {
      conclusion: string
      constraints?: string[]
      rejectedOptions?: string[]
      lockedBy?: string
    },
    Branch
  >
  'cognivein.branch.reopen': Request<BranchId, Branch>
  'cognivein.branch.merge': Request<
    BranchId & {
      deliverToMain?: boolean
      mainBot?: string
      mainChatId?: string
    },
    Branch & { mergeNode: MainNode; digest: string; delivered: boolean; deliveryError?: string }
  >
  'cognivein.branch.runGate': Request<BranchRunGateInput, BranchRunGateOutput>
  'cognivein.branch.dispatchRepair': Request<BranchDispatchRepairInput, BranchDispatchRepairOutput>
  'cognivein.branch.resetStrike': Request<BranchResetStrikeInput, BranchResetStrikeOutput>
  'cognivein.branch.generateAuditBrief': Request<
    BranchGenerateAuditBriefInput,
    BranchGenerateAuditBriefOutput
  >
  'cognivein.branch.dispatchBlindVerify': Request<
    BranchDispatchBlindVerifyInput,
    BranchDispatchBlindVerifyOutput
  >
  'cognivein.branch.recordVerifyVerdict': Request<
    BranchRecordVerifyVerdictInput,
    BranchRecordVerifyVerdictOutput
  >
  'cognivein.sandbox.archive': Request<
    SandboxId & {
      archiveSummary?: string
      tags?: string[]
      writeFile?: boolean
    },
    Sandbox & State & { markdown: string; filePath?: string }
  >
  'cognivein.sandbox.forkFromArchive': Request<
    {
      archiveSandboxId: string
      newTitle: string
      newGoal?: string
    },
    Sandbox & State
  >
  'cognivein.sandbox.exportMarkdown': Request<SandboxId, { filename: string; markdown: string }>
  'cognivein.sandbox.openInEditor': Request<
    SandboxId,
    { opened: boolean; filePath?: string; error?: string; migrationSkippedDueToQuota?: boolean }
  >
}

export type Input<K extends keyof Requests> = Requests[K]['input']
export type Output<K extends keyof Requests> = Requests[K]['output']

declare module 'agent-loft' {
  interface PluginRequests extends Requests {}
  interface PluginPanelEvents {
    'cognivein.updated': Updated
  }
}

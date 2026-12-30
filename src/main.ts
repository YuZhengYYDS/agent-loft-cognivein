import type { JsonValue, LoftWorkerApi } from 'agent-loft/worker'
// @ts-expect-error Node built-in
import { execFile } from 'node:child_process'
// @ts-expect-error Node built-in
import { createHash } from 'node:crypto'
// @ts-expect-error Node built-in
import { existsSync, realpathSync, statSync } from 'node:fs'
// @ts-expect-error Node built-ins are available in trusted workers but omitted from plugin types
import { mkdir, writeFile, lstat, readFile, readdir, rmdir, unlink } from 'node:fs/promises'
// @ts-expect-error Node built-in
import { homedir, tmpdir } from 'node:os'
// @ts-expect-error Node built-in
import { basename, dirname, isAbsolute, join, relative, resolve } from 'node:path'
import { createBotBridge, DEFAULT_LIST_ACTIVE_BOTS, type BotBridge } from './bot-bridge'
import type { GateRunWithContextResult, RunGateOptions } from './gate/index.mjs'
import {
  active,
  addArtifact,
  addNode,
  addReply,
  addWorkItem,
  archiveSandbox,
  check,
  compileContextBrief,
  counts,
  createSandbox,
  editable,
  exportMarkdown,
  forkBranch,
  forkFromArchive,
  lockBranch,
  mergeBranch,
  mergeDocuments,
  migrateLegacyStarterSandbox,
  recordWorkMilestone,
  reopenBranch,
  required,
  same,
  syncDocument,
  tick,
  toggleWorkItem,
  validateDocument,
  validateStore,
  welcome
} from './graph'
import {
  collectSnapshotAgentOwners,
  deduplicateLiveItems,
  isLiveMissionSandbox,
  projectLiveMissions,
  promoteLiveSandbox,
  resolveLiveMirrorSandboxId,
  type AgentProvenanceOwner,
  type CompletedDispatchOwner,
  type MatchedAgentOwnerRecord
} from './live-missions'
import type {
  AuditBriefRecord,
  BotInfo,
  BranchNode,
  BranchStrikeState,
  CogniVeinSandbox as Sandbox,
  CogniVeinStoreState as State,
  DispatchMode,
  GateReport,
  LiveBotItem,
  LiveSyncMeta,
  LiveWorktreeInfo,
  RepairDispatchMode
} from './types'
import {
  COGNIVEIN_ERROR_CODES,
  GATE_MAX_VIOLATIONS,
  type Input,
  type Output,
  type Updated
} from './protocol'

export const STORE_KEY = 'cognivein.store.v1'
export const GATE_META_KEY = 'cognivein.gate-meta.v1'
export const MAX_RECEIPT_ID_BYTES = 128
const AUDIT_BRIEF_MAX_BYTES = 12 * 1024
const MAX_RECEIPTS = 64
const MAX_SHOW_DETAIL_CACHE = 128
const LIVE_BOT_LIST_TTL_MS = 45_000
const WORKTREE_PS_IDLE_TTL_MS = 20_000
const UI_ACTIVE_WINDOW_MS = 60_000

type GateModule = typeof import('./gate/index.mjs')
let gateModulePromise: Promise<GateModule> | null = null
function loadGateModule(): Promise<GateModule> {
  if (!gateModulePromise) {
    gateModulePromise = import('./gate/index.mjs')
  }
  return gateModulePromise
}
const MAX_WORKTREE_HASH_FILE_BYTES = 2 * 1024 * 1024
const STORAGE_QUOTA_BYTES = 256 * 1024
const GATE_META_CHANGED_FILES_MAX_BYTES = 24 * 1024
const GATE_META_DIFF_STAT_MAX_BYTES = 8 * 1024
const GATE_META_TOTAL_MAX_BYTES = 200 * 1024
const MAX_LEDGER_ENTRIES = 24
const MAX_META_BRANCHES = 64
const MAX_FILE_BASELINES = 16

export type ParsedReviewerVerdict = 'passed' | 'changes_requested' | null

const VERDICT_PENDING_LINE_PATTERNS: readonly RegExp[] = [
  /\bverdict\s*[:：]\s*pending\b/i,
  /\breview\s+pending\b/i,
  /\bno\s+verdict(?:\s+yet)?\b/i,
  /\bstill\s+reviewing\b/i,
  /\bunder\s+review\b/i,
  /审核还在进行|仍在审核|正在复核|请不要登记任何结论|尚未得出.*结论|暂未给出.*结论|(?:审核|盲审|复核)尚未完成(?!的)|裁决\s*[:：]\s*待定|审核结论\s*[:：]\s*待定/
]

const VERDICT_PASSED_STRUCTURED_PATTERNS: readonly RegExp[] = [
  /^VERDICT\s*[:：]\s*(?:PASSED|PASS|READY_TO_MERGE|PASS\s*\/\s*READY_TO_MERGE)$/i,
  /^(?:裁决|审核结论)\s*[:：]\s*(?:通过|盲审通过)$/
]

const VERDICT_PASSED_BARE_PATTERNS: readonly RegExp[] = [
  /^(?:passed|PASS|READY_TO_MERGE|PASS\s*\/\s*READY_TO_MERGE)$/i,
  /^盲审通过$/
]

const VERDICT_CHANGES_REQUESTED_STRUCTURED_PATTERNS: readonly RegExp[] = [
  /^VERDICT\s*[:：]\s*CHANGES_REQUESTED$/i,
  /^(?:裁决|审核结论)\s*[:：]\s*(?:退回|需要修改)$/
]

const VERDICT_CHANGES_REQUESTED_BARE_PATTERNS: readonly RegExp[] = [/^changes_requested$/i]

const HISTORICAL_OR_NEGATED_CLAUSE_EN_RE =
  /\b(?:disagree\w*|oppos\w*|reject\w*|overturn\w*|revers\w*|retract\w*|withdraw\w*|rescind\w*|quot(?:e|ed|ing)|cit(?:e|ed|ing)|example|instead\s+of|previous|prior|earlier|former|old|historical|outdated|superseded|stale|original|preceding|above|last\s+(?:round(?:'s)?|verdict|review|result|decision|conclusion|audit)|not\s+(?:current|my(?:\s+current)?|this(?:\s+round(?:'s)?)?|the\s+current|final|valid|applicable|a\s+current|an?\s+actual)|no\s+longer|non-?current|invalid|unverified|do\s+not\s+(?:use|apply|accept|merge|record))\b/i

const HISTORICAL_OR_NEGATED_CLAUSE_ZH_RE =
  /(?:不同意|反对|推翻|驳回|质疑|撤回|引用|摘录|原话|示例|上轮|上一轮|上次|上一次|历史|此前|先前|之前|旧(?:版本?)?的?(?:盲审|审核|评审|复核|裁决|结论|意见|结果)|原(?:版本?|来)?的?(?:盲审|审核|评审|复核|裁决|结论|意见|结果)|原先|已过期|已作废|过时|非本轮|不是本轮|并非本轮|非当前|不是当前|非最终|不是最终|非正式|不是我的|并非我的|不代表本轮|无效|作废|勿用|不要使用|请勿)/

const CURRENT_VERDICT_INTRO_EN_RE =
  /\b(?:current|final|new|my|updated|latest|this\s+round(?:'s)?)(?:\s+(?:independent|final|updated|new|blind|review|audit|round(?:'s)?))*\s+(?:verdict|review|result|decision|conclusion)\b/i

const CURRENT_VERDICT_INTRO_ZH_RE =
  /(?:本轮|本次|当前|最新|最终|现给出|更新后的?)(?:的|独立|最终|正式|完整|盲审|审核|评审|新|本轮|本次|当前){0,4}(?:裁决|结论|审核结论|盲审结论|评审结论)/

const VERDICT_NOUN_RE =
  /\b(?:verdict|review|result|decision|conclusion|audit)\b|(?:裁决|结论|审核|盲审|评审|复核)/i

function leadingIndentColumns(line: string): number {
  let col = 0
  for (let i = 0; i < line.length; i += 1) {
    const ch = line[i]
    if (ch === ' ') col += 1
    else if (ch === '\t') col += 4 - (col % 4)
    else break
  }
  return col
}

function splitLeadInClauses(body: string): string[] {
  const clauses: string[] = []
  let cur = ''
  let depth = 0
  for (let i = 0; i < body.length; i += 1) {
    const ch = body[i]
    if (ch === '(' || ch === '（' || ch === '[' || ch === '【') {
      depth += 1
      cur += ch
    } else if (ch === ')' || ch === '）' || ch === ']' || ch === '】') {
      depth = Math.max(0, depth - 1)
      cur += ch
    } else if (depth === 0 && /[，,。.;；]/.test(ch)) {
      const trimmed = cur.trim()
      if (trimmed) clauses.push(trimmed)
      cur = ''
    } else {
      cur += ch
    }
  }
  const tail = cur.trim()
  if (tail) clauses.push(tail)
  return clauses
}

function normalizeVerdictLeadInLine(
  trimmedLine: string,
  isSetextHeading = false
): {
  text: string
  isHeadingOrLabel: boolean
  endsWithColon: boolean
} {
  let line = trimmedLine.trim()
  const isHeading = isSetextHeading || /^#{1,6}\s+/.test(line)
  if (/^#{1,6}\s+/.test(line)) {
    line = line
      .replace(/^#{1,6}\s+/, '')
      .replace(/\s+#{1,6}$/, '')
      .trim()
  }
  // Strip optional leading Markdown list marker (`- `, `* `, `+ `, `1. `, `1) `)
  const isListItem = /^(?:[-*+]|\d+[.)])\s+/.test(line)
  if (isListItem) {
    line = line.replace(/^(?:[-*+]|\d+[.)])\s+/, '').trim()
  }

  // Standalone emphasis/code label line (e.g. `**Previous verdict**`, `___Previous verdict___`, `**上轮裁决**`)
  const withoutOuterColon = line.replace(/[:：]\s*$/, '').trim()
  const isStandaloneLabel =
    /^(\*{1,3}|_{1,3}|`)[\s\S]+\1$/.test(withoutOuterColon) &&
    !/[.。!！?？]\s*(?:\*{1,3}|_{1,3}|`)\s*$/.test(withoutOuterColon)

  // Strip Markdown bold/italic/code wrappers cleanly without breaking snake_case tokens
  let prev = ''
  while (prev !== line) {
    prev = line
    line = line
      .replace(/\*\*\*([^*]+)\*\*\*/g, '$1')
      .replace(/___([^_]+)___/g, '$1')
      .replace(/\*\*([^*]+)\*\*/g, '$1')
      .replace(/__([^_]+)__/g, '$1')
      .replace(/`([^`]+)`/g, '$1')
      .replace(
        /(^|[\s([（【{「『"'])\*([^*]+)\*(?=$|[\s)\]）】}」』"'.,;:!?，。；：！？])/g,
        '$1$2'
      )
      .replace(/(^|[\s([（【{「『"'])_([^_]+)_(?=$|[\s)\]）】}」』"'.,;:!?，。；：！？])/g, '$1$2')
      .trim()
  }
  line = line
    .replace(/^(?:\*+|_+|`)+/, '')
    .replace(/(?:\*+|_+|`)+$/, '')
    .trim()

  const endsWithColon = /[:：]\s*$/.test(line)
  const isListLabel = isListItem && !/[.。!！?？]\s*$/.test(line)
  return {
    text: line,
    isHeadingOrLabel: isHeading || isStandaloneLabel || isListLabel,
    endsWithColon
  }
}

function isPriorVerdictIntroLine(trimmedLine: string, isSetextHeading = false): boolean {
  const { text, isHeadingOrLabel, endsWithColon } = normalizeVerdictLeadInLine(
    trimmedLine,
    isSetextHeading
  )
  if (!text) return false

  const body = text.replace(/[:：]\s*$/, '').trim()
  if (!body) return false

  const isBareVerdictLabel =
    !endsWithColon &&
    !isHeadingOrLabel &&
    !/[.。!！?？]\s*$/.test(body) &&
    body.length <= 80 &&
    VERDICT_NOUN_RE.test(body)

  if (!endsWithColon && !isHeadingOrLabel && !isBareVerdictLabel) return false

  const clauses = splitLeadInClauses(body)
  const finalClause = clauses.length > 0 ? clauses[clauses.length - 1] : body

  // Historical / negated / opposed / quoted markers ALWAYS take precedence WITHIN the same final phrase,
  // even when the phrase also contains words like `本轮裁决` (e.g. `非本轮裁决`) or `最终裁决` (e.g. `上轮最终裁决`).
  if (
    HISTORICAL_OR_NEGATED_CLAUSE_EN_RE.test(finalClause) ||
    HISTORICAL_OR_NEGATED_CLAUSE_ZH_RE.test(finalClause)
  ) {
    return true
  }

  // Only when the final clause has ZERO historical/negation markers AND explicitly announces a
  // current verdict (e.g. `现给出本轮独立裁决`, `current verdict`) does it override an earlier clause.
  if (
    CURRENT_VERDICT_INTRO_EN_RE.test(finalClause) ||
    CURRENT_VERDICT_INTRO_ZH_RE.test(finalClause)
  ) {
    return false
  }

  return (
    HISTORICAL_OR_NEGATED_CLAUSE_EN_RE.test(body) || HISTORICAL_OR_NEGATED_CLAUSE_ZH_RE.test(body)
  )
}

function normalizeStandaloneVerdictLine(trimmedLine: string): string {
  // Strip optional leading markdown heading (`# `, `## `, etc.)
  let line = trimmedLine.replace(/^#{1,6}\s+/, '').trim()
  // Strip optional trailing sentence period (`.` or `。`) outside bold wrapper
  line = line.replace(/[.。]$/, '').trim()
  // Strip optional single balanced markdown bold wrapper (`**...**` or `__...__`)
  if (
    (line.startsWith('**') && line.endsWith('**') && line.length > 4) ||
    (line.startsWith('__') && line.endsWith('__') && line.length > 4)
  ) {
    line = line.slice(2, -2).trim()
    line = line.replace(/[.。]$/, '').trim()
  }
  return line
}

/**
 * Strict standalone unambiguous reviewer verdict line parser shared identically
 * by BOTH `passed` and `changes_requested` recording paths:
 * - Ignores lines inside fenced code blocks (``` / ~~~), CommonMark indented code blocks
 *   (leading visual indentation >= 4 columns using 4-column tab stops), and markdown blockquotes (`>`).
 * - Bare tokens (`passed`, `PASS`, `READY_TO_MERGE`, `PASS / READY_TO_MERGE`, `盲审通过`,
 *   `changes_requested`, `CHANGES_REQUESTED`) are ONLY allowed when the entire trimmed reply is a
 *   single non-empty line; in multi-line replies, ONLY explicit structured key-value verdict lines
 *   (`VERDICT: ...`, `裁决：...`, `审核结论：...`) match.
 * - HARD RULE 1 (Fail-Closed Conflict Rejection): If ANY conflicting top-level `passed` AND
 *   `changes_requested` verdict lines both appear outside blockquotes/code blocks anywhere in the
 *   reply, immediately returns `null` (rejects BOTH directions).
 * - HARD RULE 2 (Historical / Negated Lead-In Guard): Rejects a top-level verdict line immediately
 *   introduced by a historical, negated, opposed, or quoted lead-in phrase.
 * - Returns `null` when 0 verdict lines match or when any non-code/non-blockquote line explicitly
 *   declares review-status pending.
 */
export function parseReviewerVerdict(replyText: string): ParsedReviewerVerdict {
  const rawLines = replyText.replace(/\r\n?/g, '\n').split('\n')
  let firstNonEmpty = 0
  while (firstNonEmpty < rawLines.length && !rawLines[firstNonEmpty].trim()) firstNonEmpty += 1
  let lastNonEmpty = rawLines.length - 1
  while (lastNonEmpty >= firstNonEmpty && !rawLines[lastNonEmpty].trim()) lastNonEmpty -= 1
  if (firstNonEmpty > lastNonEmpty) return null

  const lines = rawLines.slice(firstNonEmpty, lastNonEmpty + 1)
  const isSingleLineReply = lines.length === 1
  let activeFenceChar: '`' | '~' | null = null
  let activeFenceLen = 0
  let prevNonEmptyLine = ''
  let prevLineWasBlank = false
  let prevWasSetextHeading = false
  const candidates: Array<{
    verdict: 'passed' | 'changes_requested'
    leadInLine: string
    leadInWasSetextHeading: boolean
  }> = []

  for (const rawLine of lines) {
    const trimmed = rawLine.trim()
    const indentCols = leadingIndentColumns(rawLine)

    // Ignore fenced code blocks (``` or ~~~)
    if (activeFenceChar !== null) {
      if (indentCols < 4) {
        const closeMatch = /^(`{3,}|~{3,})\s*$/.exec(trimmed)
        if (
          closeMatch &&
          closeMatch[1][0] === activeFenceChar &&
          closeMatch[1].length >= activeFenceLen
        ) {
          activeFenceChar = null
          activeFenceLen = 0
        }
      }
      continue
    }

    // Ignore Markdown indented code lines (>= 4 CommonMark visual columns) BEFORE trimming
    if (indentCols >= 4) {
      if (trimmed) {
        prevNonEmptyLine = ''
        prevWasSetextHeading = false
        prevLineWasBlank = false
      } else {
        prevLineWasBlank = true
      }
      continue
    }

    const openMatch = /^(`{3,}|~{3,})/.exec(trimmed)
    if (openMatch) {
      activeFenceChar = openMatch[1][0] as '`' | '~'
      activeFenceLen = openMatch[1].length
      prevNonEmptyLine = ''
      prevWasSetextHeading = false
      prevLineWasBlank = false
      continue
    }

    // Ignore empty lines (preserve prevNonEmptyLine across blank lines so colon/heading intros still guard)
    if (!trimmed) {
      prevLineWasBlank = true
      continue
    }

    // Ignore markdown blockquotes (`>`)
    if (trimmed.startsWith('>')) {
      prevNonEmptyLine = ''
      prevWasSetextHeading = false
      prevLineWasBlank = false
      continue
    }

    // CommonMark Setext heading underline (`===` or `---` directly under text) vs thematic break (`<hr>`)
    if (/^(?:={3,}|-{3,})$/.test(trimmed)) {
      if (!prevLineWasBlank && prevNonEmptyLine) {
        prevWasSetextHeading = true
      } else {
        prevNonEmptyLine = ''
        prevWasSetextHeading = false
        prevLineWasBlank = false
      }
      continue
    }

    // Any explicit review-status pending / no-verdict declaration rejects BOTH directions
    if (VERDICT_PENDING_LINE_PATTERNS.some((re) => re.test(trimmed))) {
      return null
    }

    const leadInLine = prevNonEmptyLine
    const leadInWasSetextHeading = prevWasSetextHeading
    prevNonEmptyLine = trimmed
    prevWasSetextHeading = false
    prevLineWasBlank = false

    // Reject lines containing inline quotes so quoted verdicts never fire
    if (/["'“”‘’`「」『』]/.test(trimmed)) continue

    const candidate = normalizeStandaloneVerdictLine(trimmed)
    if (!candidate) continue

    const matchedPassed =
      VERDICT_PASSED_STRUCTURED_PATTERNS.some((re) => re.test(candidate)) ||
      (isSingleLineReply && VERDICT_PASSED_BARE_PATTERNS.some((re) => re.test(candidate)))
    const matchedChanges =
      VERDICT_CHANGES_REQUESTED_STRUCTURED_PATTERNS.some((re) => re.test(candidate)) ||
      (isSingleLineReply &&
        VERDICT_CHANGES_REQUESTED_BARE_PATTERNS.some((re) => re.test(candidate)))

    if (matchedPassed) {
      candidates.push({ verdict: 'passed', leadInLine, leadInWasSetextHeading })
    } else if (matchedChanges) {
      candidates.push({ verdict: 'changes_requested', leadInLine, leadInWasSetextHeading })
    }
  }

  if (candidates.length === 0) return null

  // HARD RULE 1: ANY conflicting top-level `passed` AND `changes_requested` verdict lines outside
  // blockquotes/code blocks ALWAYS reject BOTH directions (fail-closed conflict rejection).
  const hasPassed = candidates.some((c) => c.verdict === 'passed')
  const hasChanges = candidates.some((c) => c.verdict === 'changes_requested')
  if (hasPassed && hasChanges) return null

  // HARD RULE 2: Reject top-level verdict lines introduced by historical/negated/disagreed lead-ins.
  const activeCandidates = candidates.filter(
    (c) => !(c.leadInLine && isPriorVerdictIntroLine(c.leadInLine, c.leadInWasSetextHeading))
  )
  if (activeCandidates.length === 0) return null
  return activeCandidates[0].verdict
}

function isUnambiguousPreSendRejection(err: unknown): boolean {
  const code =
    typeof (err as { code?: unknown } | null)?.code === 'string'
      ? String((err as { code?: string }).code).trim()
      : ''
  const msg = errorText(err)
  // Any timeout, connection reset, pipe break, kill signal, or malformed reply means delivery is unknown!
  if (
    /ETIMEDOUT|timed?\s*out|ECONNRESET|ECONNABORTED|EPIPE|socket hang up|aborted|SIGTERM|SIGKILL|killed|未返回有效 JSON/i.test(
      `${code} ${msg}`
    )
  ) {
    return false
  }
  const unambiguousCodes = new Set([
    'invalid_params',
    'INVALID_PARAMS',
    'not_permitted',
    'unauthorized',
    'forbidden',
    'not_found',
    'ENOENT',
    'EACCES'
  ])
  if (unambiguousCodes.has(code)) return true
  return /Bot 名称无效|派发模式无效|聊天 ID 无效|UNKNOWN_BOT|BOT_NOT_FOUND|not_permitted|invalid_params|ENOENT|EACCES/i.test(
    msg
  )
}

interface PersistedTrustedAuthorDispatch {
  bot: string
  messageId: string
  chatId?: string
  issuedAt: number
}

interface PersistedGateReceiptRecord {
  receiptId: string
  checkId: number
  report: GateReport
  strikeState: BranchStrikeState
  workLogWritten: boolean
  recordedAt: number
}

interface PersistedOperationRecord {
  opKey: string
  kind: 'repair' | 'blind_verify'
  state: 'pending' | 'sent'
  checkId: number
  targetBot: string
  mode?: RepairDispatchMode
  commitSha?: string
  bridgeReceiptId?: string
  bridgeChatId?: string
  createdAt: number
  updatedAt: number
}

interface PersistedTrustedAuditRecord {
  checkId: number
  generatedAt: number
  commitSha: string
  baseRef?: string
  baseCommitSha?: string
  diffFingerprint: string
  targetPath: string
  repoRoot?: string
  authorBot: string
  authorDispatchId?: string
  verifierBot?: string
  verifierDispatchId?: string
  verifierChatId?: string
  verifierChatTitle?: string
  verifierStatus: AuditBriefRecord['verifierStatus']
  verifiedReplyEvidence?: string
  verifiedVerdict?: 'passed' | 'changes_requested'
  verifiedReplyHash?: string
  verifiedAt?: number
}

interface PersistedGateCheckSnapshot {
  version: 2
  sandboxId: string
  branchId: string
  checkId: number
  targetPath: string
  repoRoot?: string
  isGitRepo: boolean
  baseRef?: string
  baseCommitSha?: string
  commitSha?: string
  diffFingerprint: string
  worktreeHash: string
  requireTools: string[]
  changedFiles: string[]
  totalChangedFilesCount: number
  diffStat: string
  checkedAt: number
  reportStatus: GateReport['status']
  midRunDrifted?: boolean
  excludedSnapshotPaths?: string[]
  receipts?: Record<string, PersistedGateReceiptRecord>
  operations?: Record<string, PersistedOperationRecord>
  audit?: PersistedTrustedAuditRecord
}

interface CompactBranchBaseline {
  hash: string
  updatedAt: number
  fields: {
    title: string
    question: string
    contextBrief: string
    assigneeBot: string
    laneColor: string
    workspacePath: string
  }
  replies: Record<string, string>
  workLog: Record<string, string>
  artifacts: Record<string, string>
}

interface PersistedFileSnapshotBaseline {
  sandboxId: string
  filePath: string
  writtenAt: number
  diskHash?: string
  diskEqualsHost: boolean
  sandboxFields: {
    title: string
    goal: string
    mainTarget: string
    tags: string
    archive: string
  }
  mainNodes: Record<string, string>
  branches: Record<string, CompactBranchBaseline>
}

interface PersistedGateMetaStore {
  __metaVersion: 2
  nextCheckId: number
  revision: number
  branches: Record<string, PersistedGateCheckSnapshot>
  trustedAuthorDispatches?: Record<string, PersistedTrustedAuthorDispatch>
  strike2RescueBots?: Record<string, string[]>
  fileBaselines?: Record<string, PersistedFileSnapshotBaseline>
}

const utf8Encoder = new TextEncoder()
function utf8Bytes(text: string): number {
  return utf8Encoder.encode(text).length
}

function truncateUtf8Bytes(text: string, maxBytes: number): string {
  if (utf8Bytes(text) <= maxBytes) return text
  let lo = 0
  let hi = text.length
  while (lo < hi) {
    const mid = Math.ceil((lo + hi) / 2)
    if (utf8Bytes(text.slice(0, mid)) <= maxBytes) lo = mid
    else hi = mid - 1
  }
  return text.slice(0, lo)
}

function boundChangedFilesByUtf8Bytes(
  files: string[],
  maxBytes = GATE_META_CHANGED_FILES_MAX_BYTES
): { changedFiles: string[]; totalChangedFilesCount: number } {
  const totalChangedFilesCount = files.length
  const bounded: string[] = []
  let used = 2
  for (const file of files) {
    const entryBytes = utf8Bytes(JSON.stringify(file)) + 1
    if (used + entryBytes > maxBytes) break
    bounded.push(file)
    used += entryBytes
  }
  return { changedFiles: bounded, totalChangedFilesCount }
}

function reconcileTruncatedFilesInBrief(
  markdown: string,
  snapshotCount: number,
  totalCount: number
): string {
  const omittedInSnapshot = Math.max(0, totalCount - snapshotCount)
  if (omittedInSnapshot <= 0) return markdown

  // Case 1: compileAuditBrief truncated the snapshot list to a subset with "... (N more files truncated to 12 KiB budget)"
  const moreRe = /\.\.\. \((\d+) more files truncated to 12 KiB budget\)/
  const moreMatch = moreRe.exec(markdown)
  if (moreMatch) {
    const trueOmitted = Number(moreMatch[1]) + omittedInSnapshot
    const updated = markdown.replace(
      moreRe,
      `... (${trueOmitted} more files truncated to 12 KiB budget)`
    )
    if (utf8Bytes(updated) <= AUDIT_BRIEF_MAX_BYTES) return updated
  }

  // Case 2: compileAuditBrief collapsed changedFiles to "(N changed files truncated to 12 KiB budget; run git diff --stat locally)"
  const allRe = /\((\d+) changed files truncated to 12 KiB budget; run git diff --stat locally\)/
  if (allRe.test(markdown)) {
    const updated = markdown.replace(
      allRe,
      `(${totalCount} changed files truncated to 12 KiB budget; run git diff --stat locally)`
    )
    if (utf8Bytes(updated) <= AUDIT_BRIEF_MAX_BYTES) return updated
  }

  // Case 3: all snapshot files fit in the 12 KiB brief, but snapshot itself omitted files from totalCount
  const header = '## Changed Files\n\n'
  const startIdx = markdown.indexOf(header)
  const nextSecIdx = markdown.indexOf('\n\n## 0-Token Gate Summary', startIdx)
  if (startIdx >= 0 && nextSecIdx > startIdx) {
    const bodyStart = startIdx + header.length
    const sectionBody = markdown.slice(bodyStart, nextSecIdx)
    const lines = sectionBody.split('\n')
    const statIdx = lines.findIndex((l) => l.startsWith('```'))
    const fileLines = (statIdx >= 0 ? lines.slice(0, statIdx) : lines).filter((l) =>
      l.startsWith('- `')
    )
    const tail = statIdx >= 0 ? '\n\n' + lines.slice(statIdx).join('\n') : ''

    let keep = fileLines.length
    while (keep >= 0) {
      const totalOmitted = omittedInSnapshot + (fileLines.length - keep)
      const noteLine = `- \`... (${totalOmitted} more files truncated; total ${totalCount} changed files — run git diff --name-only locally)\``
      const rebuiltFiles = [...fileLines.slice(0, keep), noteLine].join('\n')
      const candidate =
        markdown.slice(0, bodyStart) + rebuiltFiles + tail + markdown.slice(nextSecIdx)
      if (utf8Bytes(candidate) <= AUDIT_BRIEF_MAX_BYTES) return candidate
      keep -= 1
    }
  }
  return markdown
}

function ensureStandaloneVerdictInstruction(markdown: string): string {
  if (
    markdown.includes('VERDICT: PASSED') &&
    markdown.includes('VERDICT: CHANGES_REQUESTED') &&
    markdown.includes('blockquote')
  ) {
    return markdown
  }
  const existingBulletRe = /^- \[ \] Record an explicit independent verdict[^\n]*$/m
  const newBullet =
    '- [ ] Record an explicit independent verdict with concise evidence, including ONE isolated top-level verdict line (`VERDICT: PASSED` or `VERDICT: CHANGES_REQUESTED`, no extra prose on that line; if citing a prior verdict, place it inside a `>` blockquote or code fence—replies containing multiple conflicting top-level verdict lines are rejected in both directions).'
  const shortBullet =
    '- [ ] Record an explicit independent verdict with ONE isolated top-level line (`VERDICT: PASSED` or `VERDICT: CHANGES_REQUESTED`); quote any prior verdict in a `>` blockquote or code fence.'
  if (existingBulletRe.test(markdown)) {
    const candidate = markdown.replace(existingBulletRe, newBullet)
    if (utf8Bytes(candidate) <= AUDIT_BRIEF_MAX_BYTES) return candidate
    const shortCandidate = markdown.replace(existingBulletRe, shortBullet)
    if (utf8Bytes(shortCandidate) <= AUDIT_BRIEF_MAX_BYTES) return shortCandidate
  }
  if (markdown.includes('VERDICT: PASSED') && markdown.includes('VERDICT: CHANGES_REQUESTED')) {
    return markdown
  }
  const suffix = `\n${shortBullet}\n`
  if (utf8Bytes(markdown + suffix) <= AUDIT_BRIEF_MAX_BYTES) {
    return markdown + suffix
  }
  return markdown
}

function computeDiffFingerprint(params: {
  repoRoot: string
  targetPath: string
  baseRef?: string
  baseCommitSha?: string
  headSha?: string
  requireTools: string[]
  changedFiles: string[]
  worktreeHash: string
}): string {
  return createHash('sha256')
    .update(
      JSON.stringify({
        repoRoot: resolve(params.repoRoot),
        targetPath: resolve(params.targetPath),
        baseRef: params.baseRef ?? '',
        baseCommitSha: params.baseCommitSha ?? '',
        headSha: params.headSha ?? '',
        requireTools: [...params.requireTools].sort(),
        changedFiles: [...params.changedFiles].sort(),
        worktreeHash: params.worktreeHash
      })
    )
    .digest('hex')
}

function computeFallbackWorktreeHash(changedFiles: string[], diffStat: string): string {
  return createHash('sha256')
    .update(JSON.stringify({ changedFiles: [...changedFiles].sort(), diffStat }))
    .digest('hex')
}

function canonicalDir(p: string): string {
  const resolved = resolve(p)
  try {
    return realpathSync(resolved)
  } catch {
    return resolved
  }
}

function canonicalFilePath(p: string): string {
  const resolved = resolve(p)
  try {
    return realpathSync(resolved)
  } catch {
    return join(canonicalDir(dirname(resolved)), basename(resolved))
  }
}

function resolveExcludedSnapshotPaths(sandbox: Sandbox, repoRoot: string): string[] {
  if (!sandbox.filePath || !isAbsolute(sandbox.filePath)) return []
  const canonFile = canonicalFilePath(sandbox.filePath)
  if (!canonFile.endsWith('.cognivein.json')) return []
  const canonRepo = canonicalDir(repoRoot)
  const rel = relative(canonRepo, canonFile).replace(/\\/g, '/')
  if (!rel || rel.startsWith('..') || isAbsolute(rel)) return []
  return [rel]
}

async function inspectLiveWorkingTreeHash(
  targetPath: string,
  expectedRepoRoot?: string,
  baseCommitSha?: string,
  excludedRelPaths?: string[]
): Promise<
  | { ok: true; repoRoot: string; commitSha: string; worktreeHash: string }
  | { ok: false; error: string }
> {
  const cwd = resolve(targetPath)
  if (!existsSync(cwd)) {
    return { ok: false, error: `Target directory does not exist: ${cwd}` }
  }
  try {
    if (!statSync(cwd).isDirectory()) {
      return { ok: false, error: `Target path is not a directory: ${cwd}` }
    }
  } catch {
    return { ok: false, error: `Target directory is unreadable: ${cwd}` }
  }
  const { verifyLiveGitHead, discoverGit, execSafe, withIsolatedGitIndex } = await loadGateModule()
  const live = await verifyLiveGitHead(cwd)
  if (!live.ok) return { ok: false, error: live.error }
  const repoRoot = canonicalDir(live.repoRoot)
  if (expectedRepoRoot && canonicalDir(expectedRepoRoot) !== repoRoot) {
    return {
      ok: false,
      error: `Target directory resolved to repo ${repoRoot}, expected ${canonicalDir(expectedRepoRoot)}`
    }
  }
  const gitFound = discoverGit()
  if (!gitFound.path) {
    return { ok: false, error: 'git executable unavailable' }
  }

  const excludedNormalized = [
    ...new Set(
      (excludedRelPaths ?? [])
        .map((p) => p.replace(/\\/g, '/').replace(/^\.\//, ''))
        .filter((p) => Boolean(p) && !p.startsWith('..') && !isAbsolute(p))
    )
  ].sort()
  const excludedSet = new Set(excludedNormalized)

  const diffTarget = baseCommitSha?.trim() || 'HEAD'
  const diffArgs =
    excludedNormalized.length > 0
      ? [
          'diff',
          '--no-color',
          '--no-ext-diff',
          diffTarget,
          '--',
          '.',
          ...excludedNormalized.map((p) => `:(exclude)${p}`)
        ]
      : ['diff', '--no-color', '--no-ext-diff', diffTarget, '--']

  let statusRes: { exitCode: number; stdout: string }
  let diffRes: { exitCode: number; stdout: string } | null
  try {
    const isolated = await withIsolatedGitIndex(
      repoRoot,
      async ({ gitEnv }) => {
        const runIsolatedGit = (args: string[]) =>
          execSafe(gitFound.path!, ['--no-optional-locks', '-c', 'core.quotepath=false', ...args], {
            cwd: repoRoot,
            env: gitEnv
          })
        const statusOut = await runIsolatedGit([
          'status',
          '--porcelain=v1',
          '-z',
          '--untracked-files=all'
        ])
        if (statusOut.exitCode !== 0) {
          return { statusRes: statusOut, diffRes: null }
        }
        const diffOut = await runIsolatedGit(diffArgs)
        return { statusRes: statusOut, diffRes: diffOut }
      },
      { gitPath: gitFound.path }
    )
    statusRes = isolated.statusRes
    diffRes = isolated.diffRes
  } catch (e) {
    return { ok: false, error: `git index isolation failed: ${errorText(e)}` }
  }
  if (statusRes.exitCode !== 0) {
    return { ok: false, error: `git status failed (exit ${statusRes.exitCode})` }
  }
  if (!diffRes || diffRes.exitCode !== 0) {
    return { ok: false, error: `git diff failed (exit ${diffRes?.exitCode ?? -1})` }
  }

  // Parse NUL-delimited status records while excluding CogniVein's own bound snapshot file
  const rawEntries = statusRes.stdout.split('\0').filter(Boolean)
  const keptStatusRecords: string[] = []
  const untrackedPaths: string[] = []
  for (let i = 0; i < rawEntries.length; i++) {
    const entry = rawEntries[i]
    const statusCode = entry.slice(0, 2)
    const relPath = entry.slice(3).replace(/\\/g, '/')
    if (/^[RC]/.test(statusCode)) {
      const origPath = (rawEntries[i + 1] ?? '').replace(/\\/g, '/')
      i += 1
      if (excludedSet.has(relPath) && (!origPath || excludedSet.has(origPath))) continue
      keptStatusRecords.push(`${statusCode} ${relPath}\0${origPath}`)
    } else {
      if (excludedSet.has(relPath)) continue
      keptStatusRecords.push(entry)
      if (entry.startsWith('?? ')) {
        untrackedPaths.push(relPath)
      }
    }
  }

  const hasher = createHash('sha256')
  hasher.update('HEAD:').update(live.commitSha).update('\0')
  hasher.update('BASE:').update(diffTarget).update('\0')
  hasher.update('STATUS:').update(keptStatusRecords.join('\0')).update('\0')
  hasher.update('DIFF:').update(diffRes.stdout).update('\0')

  // Hash raw bytes of ALL untracked files up to the exact 2 MiB gate scan limit; fail closed on > 2 MiB or unreadable!
  untrackedPaths.sort()
  for (const rel of untrackedPaths) {
    hasher.update('UNTRACKED:').update(rel).update('\0')
    try {
      const full = join(repoRoot, rel)
      const st = await lstat(full)
      if (st.isFile()) {
        if (st.size > MAX_WORKTREE_HASH_FILE_BYTES) {
          return {
            ok: false,
            error: `Untracked file exceeds 2 MiB fingerprint ceiling (${rel}: ${st.size} bytes)`
          }
        }
        const rawBytes = await readFile(full)
        hasher.update(rawBytes).update('\0')
      } else if (!st.isDirectory()) {
        return {
          ok: false,
          error: `Unsupported non-regular untracked entry in working tree: ${rel}`
        }
      }
    } catch (e) {
      return {
        ok: false,
        error: `Unreadable untracked file ${rel}: ${errorText(e)}`
      }
    }
  }
  return { ok: true, repoRoot, commitSha: live.commitSha, worktreeHash: hasher.digest('hex') }
}

function emptyGateMetaStore(): PersistedGateMetaStore {
  return {
    __metaVersion: 2,
    nextCheckId: 1,
    revision: 0,
    branches: {},
    trustedAuthorDispatches: {},
    strike2RescueBots: {},
    fileBaselines: {}
  }
}

function parseGateMetaStore(raw: unknown): PersistedGateMetaStore {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return emptyGateMetaStore()
  const obj = raw as Record<string, unknown>
  if (
    obj.__metaVersion !== 2 ||
    typeof obj.nextCheckId !== 'number' ||
    typeof obj.revision !== 'number' ||
    !obj.branches ||
    typeof obj.branches !== 'object' ||
    Array.isArray(obj.branches)
  ) {
    return emptyGateMetaStore()
  }
  const cloned = structuredClone(raw) as unknown as PersistedGateMetaStore
  if (
    !cloned.trustedAuthorDispatches ||
    typeof cloned.trustedAuthorDispatches !== 'object' ||
    Array.isArray(cloned.trustedAuthorDispatches)
  ) {
    cloned.trustedAuthorDispatches = {}
  }
  if (
    !cloned.strike2RescueBots ||
    typeof cloned.strike2RescueBots !== 'object' ||
    Array.isArray(cloned.strike2RescueBots)
  ) {
    cloned.strike2RescueBots = {}
  }
  if (
    !cloned.fileBaselines ||
    typeof cloned.fileBaselines !== 'object' ||
    Array.isArray(cloned.fileBaselines)
  ) {
    cloned.fileBaselines = {}
  }
  return cloned
}

function trimLedger<T extends { recordedAt?: number; updatedAt?: number; createdAt?: number }>(
  map: Record<string, T> | undefined,
  maxEntries = MAX_LEDGER_ENTRIES
): Record<string, T> | undefined {
  if (!map) return undefined
  const entries = Object.entries(map)
  if (entries.length <= maxEntries) return map
  entries.sort(
    (a, b) =>
      (a[1].updatedAt ?? a[1].recordedAt ?? a[1].createdAt ?? 0) -
      (b[1].updatedAt ?? b[1].recordedAt ?? b[1].createdAt ?? 0)
  )
  return Object.fromEntries(entries.slice(entries.length - maxEntries))
}

function pruneGateMetaStore(
  store: PersistedGateMetaStore,
  protectedBranchKey?: string,
  protectedSandboxId?: string
): PersistedGateMetaStore {
  const keys = Object.keys(store.branches)
  if (keys.length > MAX_META_BRANCHES) {
    const removable = keys
      .filter((k) => k !== protectedBranchKey)
      .sort((a, b) => (store.branches[a]?.checkedAt ?? 0) - (store.branches[b]?.checkedAt ?? 0))
    for (const k of removable.slice(0, keys.length - MAX_META_BRANCHES)) {
      delete store.branches[k]
    }
  }
  if (store.trustedAuthorDispatches) {
    const tdKeys = Object.keys(store.trustedAuthorDispatches)
    if (tdKeys.length > MAX_META_BRANCHES) {
      const removable = tdKeys
        .filter((k) => k !== protectedBranchKey)
        .sort(
          (a, b) =>
            (store.trustedAuthorDispatches![a]?.issuedAt ?? 0) -
            (store.trustedAuthorDispatches![b]?.issuedAt ?? 0)
        )
      for (const k of removable.slice(0, tdKeys.length - MAX_META_BRANCHES)) {
        delete store.trustedAuthorDispatches[k]
      }
    }
  }
  if (store.strike2RescueBots) {
    const rbKeys = Object.keys(store.strike2RescueBots)
    if (rbKeys.length > MAX_META_BRANCHES) {
      const removable = rbKeys.filter((k) => k !== protectedBranchKey)
      for (const k of removable.slice(0, rbKeys.length - MAX_META_BRANCHES)) {
        delete store.strike2RescueBots[k]
      }
    }
  }
  if (store.fileBaselines) {
    const fbKeys = Object.keys(store.fileBaselines)
    if (fbKeys.length > MAX_FILE_BASELINES) {
      const removable = fbKeys
        .filter((k) => k !== protectedSandboxId)
        .sort(
          (a, b) =>
            (store.fileBaselines![a]?.writtenAt ?? 0) - (store.fileBaselines![b]?.writtenAt ?? 0)
        )
      for (const k of removable.slice(0, fbKeys.length - MAX_FILE_BASELINES)) {
        delete store.fileBaselines[k]
      }
    }
  }
  if (utf8Bytes(JSON.stringify(store)) <= GATE_META_TOTAL_MAX_BYTES) return store

  // Evict oldest non-protected file baselines first if over budget
  if (store.fileBaselines) {
    const removableFb = Object.keys(store.fileBaselines)
      .filter((k) => k !== protectedSandboxId)
      .sort(
        (a, b) =>
          (store.fileBaselines![a]?.writtenAt ?? 0) - (store.fileBaselines![b]?.writtenAt ?? 0)
      )
    for (const k of removableFb) {
      delete store.fileBaselines[k]
      if (utf8Bytes(JSON.stringify(store)) <= GATE_META_TOTAL_MAX_BYTES) return store
    }
  }

  // Shrink secondary text fields on older branches first, then evict oldest non-protected branches
  const others = Object.keys(store.branches)
    .filter((k) => k !== protectedBranchKey)
    .sort((a, b) => (store.branches[a]?.checkedAt ?? 0) - (store.branches[b]?.checkedAt ?? 0))
  for (const k of others) {
    const snap = store.branches[k]
    if (!snap) continue
    snap.diffStat = ''
    snap.changedFiles = snap.changedFiles.slice(0, 16)
    snap.receipts = trimLedger(snap.receipts, 4)
    snap.operations = trimLedger(snap.operations, 6)
    if (utf8Bytes(JSON.stringify(store)) <= GATE_META_TOTAL_MAX_BYTES) return store
  }
  for (const k of others) {
    delete store.branches[k]
    if (utf8Bytes(JSON.stringify(store)) <= GATE_META_TOTAL_MAX_BYTES) return store
  }
  if (protectedBranchKey && store.branches[protectedBranchKey]) {
    const snap = store.branches[protectedBranchKey]
    snap.diffStat = truncateUtf8Bytes(snap.diffStat, 2048)
    if (utf8Bytes(JSON.stringify(store)) > GATE_META_TOTAL_MAX_BYTES) {
      snap.changedFiles = boundChangedFilesByUtf8Bytes(snap.changedFiles, 8 * 1024).changedFiles
    }
    // Evict oldest explicit receiptId ledger entries by UTF-8 byte budget so long diagnostics never exceed 256 KiB!
    if (snap.receipts && utf8Bytes(JSON.stringify(store)) > GATE_META_TOTAL_MAX_BYTES) {
      const sortedReceiptIds = Object.entries(snap.receipts)
        .sort((a, b) => (a[1].recordedAt ?? 0) - (b[1].recordedAt ?? 0))
        .map(([id]) => id)
      for (const id of sortedReceiptIds) {
        if (utf8Bytes(JSON.stringify(store)) <= GATE_META_TOTAL_MAX_BYTES) break
        if (Object.keys(snap.receipts).length <= 1) {
          // Compact the last remaining receipt's violations before dropping it completely
          const last = snap.receipts[id]
          if (last && last.report.violations.length > 0) {
            last.report = { ...last.report, violations: [] }
          }
          if (utf8Bytes(JSON.stringify(store)) <= GATE_META_TOTAL_MAX_BYTES) break
        }
        delete snap.receipts[id]
      }
    }
    // If still over budget, evict oldest completed `sent` operations (never evicting `pending` or active audit receipt)
    if (snap.operations && utf8Bytes(JSON.stringify(store)) > GATE_META_TOTAL_MAX_BYTES) {
      const activeVerifyId = snap.audit?.verifierDispatchId
      const evictableOps = Object.entries(snap.operations)
        .filter(
          ([, op]) =>
            op.state === 'sent' && (!activeVerifyId || op.bridgeReceiptId !== activeVerifyId)
        )
        .sort((a, b) => (a[1].updatedAt ?? a[1].createdAt) - (b[1].updatedAt ?? b[1].createdAt))
      for (const [opKey] of evictableOps) {
        if (utf8Bytes(JSON.stringify(store)) <= GATE_META_TOTAL_MAX_BYTES) break
        delete snap.operations[opKey]
      }
    }
  }
  return store
}

function serializedStoreBytes(state: State, projectedUpdatedAt?: number): number {
  const probe =
    projectedUpdatedAt !== undefined ? { ...state, updatedAt: projectedUpdatedAt } : state
  return utf8Bytes(JSON.stringify(probe))
}

function assertProjectedCapacity(state: State, mutateProbe?: (draft: State) => void): void {
  const probe = structuredClone(state)
  if (mutateProbe) mutateProbe(probe)
  probe.updatedAt = Math.max(Date.now(), probe.updatedAt + 1)
  validateStore(probe)
  check(
    serializedStoreBytes(probe) <= STORAGE_QUOTA_BYTES,
    '沙盘存储超过宿主单键上限 256 KiB，请缩短内容。原有数据已保留。',
    'too_large'
  )
}
const defaultDirectory = '~/agent-loft/archives/cognivein'
const errorText = (e: unknown) => (e instanceof Error ? e.message : String(e))
const filename = (s: Sandbox) => `cognivein-${s.id}.md`
type Save = (beforeCommit?: () => Promise<void>) => Promise<void>
type ReloadLatestStore = () => Promise<{ current: State | null; matchesPrior: boolean }>
type Files = (
  dir: string,
  stem: string,
  ext: string,
  render: (path: string) => string
) => Promise<string>
export type GateRunner = (options: RunGateOptions) => Promise<GateRunWithContextResult>
interface Disk {
  mkdir(path: string, options: { recursive: true; mode: number }): Promise<unknown>
  writeFile(path: string, text: string, options: { flag: 'wx' | 'w'; mode: number }): Promise<void>
  lstat(path: string): Promise<{
    isFile(): boolean
    isDirectory?(): boolean
    isSymbolicLink?(): boolean
    size: number
  }>
  readFile(path: string, encoding: 'utf8'): Promise<string>
}

const UUID_DUPLICATE_RE =
  /-[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}\.cognivein\.json$/i
const SAFE_DOC_BASENAME_RE = /^[a-zA-Z0-9_.~-]+\.cognivein\.json$/

function isSameCogniVeinDocument(existingText: string, nextText: string): boolean {
  try {
    const prev = JSON.parse(existingText) as { schemaVersion?: unknown; id?: unknown } | null
    const next = JSON.parse(nextText) as { schemaVersion?: unknown; id?: unknown } | null
    return Boolean(
      prev &&
      typeof prev === 'object' &&
      !Array.isArray(prev) &&
      next &&
      typeof next === 'object' &&
      !Array.isArray(next) &&
      prev.schemaVersion === 1 &&
      typeof prev.id === 'string' &&
      prev.id === next.id
    )
  } catch {
    return false
  }
}

function resolveSnapshotStem(s: Sandbox, dir: string, local: boolean): string {
  const safeId = s.id.replace(/[^a-zA-Z0-9_.~-]/g, '_') || 'sandbox'
  const fallbackStem = `cognivein-${safeId}`
  if (!local || !s.filePath || !isAbsolute(s.filePath)) return fallbackStem
  const resolved = resolve(s.filePath)
  if (dirname(resolved) !== dir) return fallbackStem
  const name = basename(resolved)
  if (!SAFE_DOC_BASENAME_RE.test(name) || UUID_DUPLICATE_RE.test(name)) return fallbackStem
  return name.slice(0, -'.cognivein.json'.length)
}

function canonicalizeForHash(value: unknown): unknown {
  if (value === null || typeof value !== 'object') return value
  if (Array.isArray(value)) return value.map((item) => canonicalizeForHash(item))
  const sorted: Record<string, unknown> = {}
  for (const key of Object.keys(value as Record<string, unknown>).sort()) {
    const v = (value as Record<string, unknown>)[key]
    if (v !== undefined) sorted[key] = canonicalizeForHash(v)
  }
  return sorted
}

function hashValue(value: unknown): string {
  const encoded = value === undefined ? '__undefined__' : JSON.stringify(canonicalizeForHash(value))
  return createHash('sha256').update(encoded).digest('hex').slice(0, 16)
}

function buildCompactSandboxBaseline(
  filePath: string,
  hostDoc: Sandbox,
  diskHash: string | undefined,
  diskEqualsHost: boolean
): PersistedFileSnapshotBaseline {
  const mainNodes: Record<string, string> = {}
  for (const node of hostDoc.mainNodes) {
    mainNodes[node.id] = hashValue(node)
  }
  const branches: Record<string, CompactBranchBaseline> = {}
  for (const br of hostDoc.branches) {
    const replies: Record<string, string> = {}
    for (const r of br.replies) replies[r.id] = hashValue(r)
    const workLog: Record<string, string> = {}
    for (const w of br.workLog ?? []) workLog[w.id] = hashValue(w)
    const artifacts: Record<string, string> = {}
    for (const a of br.artifacts ?? []) artifacts[a.id] = hashValue(a)
    branches[br.id] = {
      hash: hashValue(br),
      updatedAt: br.updatedAt,
      fields: {
        title: hashValue(br.title),
        question: hashValue(br.question),
        contextBrief: hashValue(br.contextBrief),
        assigneeBot: hashValue(br.assigneeBot),
        laneColor: hashValue(br.laneColor),
        workspacePath: hashValue(br.workspacePath)
      },
      replies,
      workLog,
      artifacts
    }
  }
  return {
    sandboxId: hostDoc.id,
    filePath: canonicalFilePath(filePath),
    writtenAt: Date.now(),
    ...(diskHash ? { diskHash } : {}),
    diskEqualsHost,
    sandboxFields: {
      title: hashValue(hostDoc.title),
      goal: hashValue(hostDoc.goal),
      mainTarget: hashValue(hostDoc.mainTarget),
      tags: hashValue(hostDoc.tags),
      archive: hashValue(hostDoc.archive)
    },
    mainNodes,
    branches
  }
}

/**
 * Monotonically augments a persisted file baseline with mutually visible IDs present in BOTH
 * the current host sandbox and the editor's committed document (e.g. after `syncReply` merges
 * `HOST_NEW` + `Bot response` into `session.change`). Never removes previously confirmed IDs
 * (so user deletions stay deleted), never adds host-only unseen IDs (so concurrent `UNSEEN_NEW`
 * stays preserved), and never writes `STORE_KEY`.
 */
function augmentFileBaselineWithMutuallyVisibleIds(
  existingBase: PersistedFileSnapshotBaseline | undefined,
  filePath: string,
  hostDoc: Sandbox,
  editorDoc: Sandbox
): PersistedFileSnapshotBaseline {
  const canonPath = canonicalFilePath(filePath)
  const editorMainById = new Map(editorDoc.mainNodes.map((n) => [n.id, n]))
  const editorBranchById = new Map(editorDoc.branches.map((b) => [b.id, b]))

  const nextMainNodes: Record<string, string> = existingBase ? { ...existingBase.mainNodes } : {}
  for (const hNode of hostDoc.mainNodes) {
    const eNode = editorMainById.get(hNode.id)
    if (!eNode) continue
    if (!nextMainNodes[hNode.id] || same(eNode, hNode)) {
      nextMainNodes[hNode.id] = hashValue(hNode)
    }
  }

  const nextBranches: Record<string, CompactBranchBaseline> = existingBase
    ? structuredClone(existingBase.branches)
    : {}
  for (const hBr of hostDoc.branches) {
    const eBr = editorBranchById.get(hBr.id)
    if (!eBr) continue
    const existingBr = nextBranches[hBr.id]
    const replies: Record<string, string> = existingBr ? { ...existingBr.replies } : {}
    const eReplyById = new Map(eBr.replies.map((r) => [r.id, r]))
    for (const hReply of hBr.replies) {
      const eReply = eReplyById.get(hReply.id)
      if (!eReply) continue
      if (!replies[hReply.id] || same(eReply, hReply)) {
        replies[hReply.id] = hashValue(hReply)
      }
    }
    const workLog: Record<string, string> = existingBr ? { ...existingBr.workLog } : {}
    const eWorkById = new Map((eBr.workLog ?? []).map((w) => [w.id, w]))
    for (const hWork of hBr.workLog ?? []) {
      const eWork = eWorkById.get(hWork.id)
      if (!eWork) continue
      if (!workLog[hWork.id] || same(eWork, hWork)) {
        workLog[hWork.id] = hashValue(hWork)
      }
    }
    const artifacts: Record<string, string> = existingBr ? { ...existingBr.artifacts } : {}
    const eArtById = new Map((eBr.artifacts ?? []).map((a) => [a.id, a]))
    for (const hArt of hBr.artifacts ?? []) {
      const eArt = eArtById.get(hArt.id)
      if (!eArt) continue
      if (!artifacts[hArt.id] || same(eArt, hArt)) {
        artifacts[hArt.id] = hashValue(hArt)
      }
    }
    const nextFields = existingBr
      ? {
          title: same(eBr.title, hBr.title) ? hashValue(hBr.title) : existingBr.fields.title,
          question: same(eBr.question, hBr.question)
            ? hashValue(hBr.question)
            : existingBr.fields.question,
          contextBrief: same(eBr.contextBrief, hBr.contextBrief)
            ? hashValue(hBr.contextBrief)
            : existingBr.fields.contextBrief,
          assigneeBot: same(eBr.assigneeBot, hBr.assigneeBot)
            ? hashValue(hBr.assigneeBot)
            : existingBr.fields.assigneeBot,
          laneColor: same(eBr.laneColor, hBr.laneColor)
            ? hashValue(hBr.laneColor)
            : existingBr.fields.laneColor,
          workspacePath: same(eBr.workspacePath, hBr.workspacePath)
            ? hashValue(hBr.workspacePath)
            : existingBr.fields.workspacePath
        }
      : {
          title: hashValue(hBr.title),
          question: hashValue(hBr.question),
          contextBrief: hashValue(hBr.contextBrief),
          assigneeBot: hashValue(hBr.assigneeBot),
          laneColor: hashValue(hBr.laneColor),
          workspacePath: hashValue(hBr.workspacePath)
        }
    nextBranches[hBr.id] = {
      hash: existingBr ? existingBr.hash : hashValue(hBr),
      updatedAt: existingBr ? existingBr.updatedAt : hBr.updatedAt,
      fields: nextFields,
      replies,
      workLog,
      artifacts
    }
  }

  return {
    sandboxId: hostDoc.id,
    filePath: canonPath,
    writtenAt: Date.now(),
    diskEqualsHost: false,
    sandboxFields: existingBase
      ? {
          title: same(editorDoc.title, hostDoc.title)
            ? hashValue(hostDoc.title)
            : existingBase.sandboxFields.title,
          goal: same(editorDoc.goal, hostDoc.goal)
            ? hashValue(hostDoc.goal)
            : existingBase.sandboxFields.goal,
          mainTarget: same(editorDoc.mainTarget, hostDoc.mainTarget)
            ? hashValue(hostDoc.mainTarget)
            : existingBase.sandboxFields.mainTarget,
          tags: same(editorDoc.tags, hostDoc.tags)
            ? hashValue(hostDoc.tags)
            : existingBase.sandboxFields.tags,
          archive: same(editorDoc.archive, hostDoc.archive)
            ? hashValue(hostDoc.archive)
            : existingBase.sandboxFields.archive
        }
      : {
          title: hashValue(hostDoc.title),
          goal: hashValue(hostDoc.goal),
          mainTarget: hashValue(hostDoc.mainTarget),
          tags: hashValue(hostDoc.tags),
          archive: hashValue(hostDoc.archive)
        },
    mainNodes: nextMainNodes,
    branches: nextBranches
  }
}

/**
 * Builds a file baseline from `syncDoc` containing ONLY IDs/content actually present in `incomingDoc`
 * (intersected with `hostDoc`). NEVER inserts host-only unseen items (such as `UNSEEN_NEW`) into
 * `GATE_META_KEY` file baseline if `incomingDoc` did not contain them.
 */
function buildSyncDocFileBaseline(
  filePath: string,
  hostDoc: Sandbox,
  incomingDoc: Sandbox
): PersistedFileSnapshotBaseline {
  const hostMainById = new Map(hostDoc.mainNodes.map((n) => [n.id, n]))
  const mainNodes: Record<string, string> = {}
  for (const eNode of incomingDoc.mainNodes) {
    if (!hostMainById.has(eNode.id)) continue
    mainNodes[eNode.id] = hashValue(eNode)
  }

  const hostBranchById = new Map(hostDoc.branches.map((b) => [b.id, b]))
  const branches: Record<string, CompactBranchBaseline> = {}
  for (const eBr of incomingDoc.branches) {
    const hBr = hostBranchById.get(eBr.id)
    if (!hBr) continue
    const hReplyIds = new Set(hBr.replies.map((r) => r.id))
    const replies: Record<string, string> = {}
    for (const r of eBr.replies) {
      if (hReplyIds.has(r.id)) replies[r.id] = hashValue(r)
    }
    const hWorkIds = new Set((hBr.workLog ?? []).map((w) => w.id))
    const workLog: Record<string, string> = {}
    for (const w of eBr.workLog ?? []) {
      if (hWorkIds.has(w.id)) workLog[w.id] = hashValue(w)
    }
    const hArtIds = new Set((hBr.artifacts ?? []).map((a) => a.id))
    const artifacts: Record<string, string> = {}
    for (const a of eBr.artifacts ?? []) {
      if (hArtIds.has(a.id)) artifacts[a.id] = hashValue(a)
    }
    branches[eBr.id] = {
      hash: hashValue(eBr),
      updatedAt: eBr.updatedAt,
      fields: {
        title: hashValue(eBr.title),
        question: hashValue(eBr.question),
        contextBrief: hashValue(eBr.contextBrief),
        assigneeBot: hashValue(eBr.assigneeBot),
        laneColor: hashValue(eBr.laneColor),
        workspacePath: hashValue(eBr.workspacePath)
      },
      replies,
      workLog,
      artifacts
    }
  }

  return {
    sandboxId: hostDoc.id,
    filePath: canonicalFilePath(filePath),
    writtenAt: Date.now(),
    diskEqualsHost: same(incomingDoc, hostDoc),
    sandboxFields: {
      title: hashValue(incomingDoc.title),
      goal: hashValue(incomingDoc.goal),
      mainTarget: hashValue(incomingDoc.mainTarget),
      tags: hashValue(incomingDoc.tags),
      archive: hashValue(incomingDoc.archive)
    },
    mainNodes,
    branches
  }
}

/**
 * Builds an in-memory per-panel common ancestor for `syncDoc` containing ONLY items present in
 * `incomingDoc`, so subsequent `syncDoc` calls from an editor that has not yet received host-only
 * unseen replies never treat those unseen replies as editor deletions.
 */
function buildSyncDocCommonAncestor(hostDoc: Sandbox, incomingDoc: Sandbox): Sandbox {
  const ancestor = structuredClone(hostDoc)
  const incMainIds = new Set(incomingDoc.mainNodes.map((n) => n.id))
  ancestor.mainNodes = ancestor.mainNodes.filter((n) => incMainIds.has(n.id))
  const incBranchById = new Map(incomingDoc.branches.map((b) => [b.id, b]))
  ancestor.branches = ancestor.branches
    .filter((b) => incBranchById.has(b.id))
    .map((b) => {
      const incBr = incBranchById.get(b.id)!
      const incReplyIds = new Set(incBr.replies.map((r) => r.id))
      const incWorkIds = new Set((incBr.workLog ?? []).map((w) => w.id))
      const incArtIds = new Set((incBr.artifacts ?? []).map((a) => a.id))
      const pruned = structuredClone(b)
      pruned.replies = pruned.replies.filter((r) => incReplyIds.has(r.id))
      if (pruned.workLog) {
        const filtered = pruned.workLog.filter((w) => incWorkIds.has(w.id))
        if (filtered.length > 0) pruned.workLog = filtered
        else delete pruned.workLog
      }
      if (pruned.artifacts) {
        const filtered = pruned.artifacts.filter((a) => incArtIds.has(a.id))
        if (filtered.length > 0) pruned.artifacts = filtered
        else delete pruned.artifacts
      }
      return pruned
    })
  return ancestor
}

/**
 * True 3-way merge for `syncDoc` using the persisted compact file baseline from `GATE_META_KEY`:
 * - Items in `base` and absent in `incoming` -> genuine disk deletions (deleted from merged host).
 * - Items NOT in `base`, absent in `incoming`, present in `saved` -> unseen host additions (PRESERVED).
 * - Preserves branch lifecycle/decision edits from `incoming` so `syncDocument`'s post-merge
 *   invariants (`strike_3_halted`, locked/abandoned, dispatched target, stale seal) still enforce cleanly.
 */
function mergeIncomingDocWithFileBaseline(
  base: PersistedFileSnapshotBaseline,
  saved: Sandbox,
  incoming: Sandbox
): Sandbox {
  const merged = structuredClone(saved)

  for (const key of ['title', 'goal', 'mainTarget', 'tags', 'archive'] as const) {
    const bHash = base.sandboxFields[key]
    const diskChanged = hashValue(incoming[key]) !== bHash
    const hostChanged = hashValue(saved[key]) !== bHash
    if (
      (diskChanged && !hostChanged) ||
      (diskChanged && hostChanged && incoming.updatedAt >= saved.updatedAt)
    ) {
      if (incoming[key] === undefined) delete merged[key]
      else Object.assign(merged, { [key]: structuredClone(incoming[key]) })
    }
  }
  if (incoming.status !== saved.status && incoming.updatedAt > saved.updatedAt) {
    merged.status = incoming.status
  }

  // MainNodes 3-way merge
  const baseMain = base.mainNodes
  const diskMainMap = new Map(incoming.mainNodes.map((n) => [n.id, n]))
  const hostMainMap = new Map(saved.mainNodes.map((n) => [n.id, n]))
  const mainIds = new Set<string>([...hostMainMap.keys(), ...diskMainMap.keys()])
  const mainOut: Sandbox['mainNodes'] = []
  for (const id of mainIds) {
    const bHash = baseMain[id]
    const d = diskMainMap.get(id)
    const h = hostMainMap.get(id)
    if (d && h) {
      if (bHash) {
        const diskChanged = hashValue(d) !== bHash
        const hostChanged = hashValue(h) !== bHash
        if (diskChanged && !hostChanged) mainOut.push(structuredClone(d))
        else if (!diskChanged && hostChanged) mainOut.push(structuredClone(h))
        else if (diskChanged && hostChanged) {
          mainOut.push(structuredClone(d.updatedAt >= h.updatedAt ? d : h))
        } else {
          mainOut.push(structuredClone(h))
        }
      } else {
        mainOut.push(structuredClone(d.updatedAt >= h.updatedAt ? d : h))
      }
    } else if (d && !h) {
      if (!(bHash && hashValue(d) === bHash)) {
        mainOut.push(structuredClone(d))
      }
    } else if (!d && h) {
      if (!(bHash && hashValue(h) === bHash)) {
        mainOut.push(structuredClone(h))
      }
    }
  }
  if (mainOut.length > 0) merged.mainNodes = mainOut

  // Branches 3-way merge (branches are append-only so every saved branch survives)
  const baseBranches = base.branches
  const diskBranchMap = new Map(incoming.branches.map((b) => [b.id, b]))
  const hostBranchMap = new Map(saved.branches.map((b) => [b.id, b]))
  const branchIds = new Set<string>([...hostBranchMap.keys(), ...diskBranchMap.keys()])
  const mergedBranches: BranchNode[] = []
  for (const id of branchIds) {
    const b = baseBranches[id]
    const d = diskBranchMap.get(id)
    const h = hostBranchMap.get(id)
    if (d && h) {
      const next = structuredClone(h)
      const pickScalar = <
        K extends
          | 'title'
          | 'question'
          | 'contextBrief'
          | 'assigneeBot'
          | 'laneColor'
          | 'workspacePath'
      >(
        key: K
      ): void => {
        if (b) {
          const bHash = b.fields[key]
          const diskChanged = hashValue(d[key]) !== bHash
          const hostChanged = hashValue(h[key]) !== bHash
          if (
            (diskChanged && !hostChanged) ||
            (diskChanged && hostChanged && d.updatedAt >= h.updatedAt)
          ) {
            if (d[key] === undefined) delete next[key]
            else next[key] = structuredClone(d[key])
          }
        } else if (!same(d[key], h[key]) && d.updatedAt > h.updatedAt) {
          if (d[key] === undefined) delete next[key]
          else next[key] = structuredClone(d[key])
        }
      }
      for (const key of [
        'title',
        'question',
        'contextBrief',
        'assigneeBot',
        'laneColor',
        'workspacePath'
      ] as const) {
        pickScalar(key)
      }
      if (!same(d.parentMainNodeId, h.parentMainNodeId) && d.updatedAt > h.updatedAt) {
        next.parentMainNodeId = d.parentMainNodeId
      }
      if (d.decision && !h.decision) {
        next.decision = structuredClone(d.decision)
        next.status = d.status
        if (d.mergedMainNodeId) next.mergedMainNodeId = d.mergedMainNodeId
      } else if (d.decision && h.decision && !same(d.decision, h.decision)) {
        if (d.updatedAt >= h.updatedAt) next.decision = structuredClone(d.decision)
      }
      if (d.status !== h.status && d.updatedAt > h.updatedAt) {
        next.status = d.status
      }
      if (d.mergedMainNodeId && !h.mergedMainNodeId) {
        next.mergedMainNodeId = d.mergedMainNodeId
      }
      next.replies = mergeBranchRepliesThreeWay(b?.replies, d, h)
      const nextWorkLog = mergeBranchWorkLogThreeWay(b?.workLog, d, h)
      if (nextWorkLog) next.workLog = nextWorkLog
      else delete next.workLog
      const nextArtifacts = mergeBranchArtifactsThreeWay(b?.artifacts, d, h)
      if (nextArtifacts) next.artifacts = nextArtifacts
      else delete next.artifacts
      next.updatedAt = Math.max(d.updatedAt, h.updatedAt)
      mergedBranches.push(next)
    } else if (d && !h) {
      mergedBranches.push(structuredClone(d))
    } else if (h) {
      mergedBranches.push(structuredClone(h))
    }
  }
  merged.branches = mergedBranches
  merged.updatedAt = Math.max(saved.updatedAt, incoming.updatedAt)
  return merged
}

function sameFileBaselineContent(
  a: PersistedFileSnapshotBaseline | undefined,
  b: PersistedFileSnapshotBaseline | undefined
): boolean {
  if (!a || !b) return false
  const { writtenAt: _wa, ...restA } = a
  const { writtenAt: _wb, ...restB } = b
  return same(restA, restB)
}

const standaloneSnapshotBaselineByPath = new Map<string, PersistedFileSnapshotBaseline>()

function rememberStandaloneBaseline(file: string, baseline: PersistedFileSnapshotBaseline): void {
  standaloneSnapshotBaselineByPath.delete(file)
  standaloneSnapshotBaselineByPath.set(file, structuredClone(baseline))
  if (standaloneSnapshotBaselineByPath.size > 64) {
    const oldest = standaloneSnapshotBaselineByPath.keys().next().value
    if (oldest) standaloneSnapshotBaselineByPath.delete(oldest)
  }
}

function estimateHostLastNonGateEditAt(branch: BranchNode): number {
  const timestamps: number[] = [branch.createdAt]
  for (const r of branch.replies) timestamps.push(r.capturedAt)
  for (const w of branch.workLog ?? []) {
    if (
      w.actor !== '0-Token Gate' &&
      !w.title.startsWith('生成冷启动盲审简报') &&
      !w.title.startsWith('派发冷启动盲审') &&
      !w.title.startsWith('独立盲审结论') &&
      !w.title.startsWith('Strike-') &&
      !w.title.startsWith('人工重置 3-Strike')
    ) {
      timestamps.push(w.timestamp)
    }
  }
  return Math.max(...timestamps)
}

function mergeBranchRepliesThreeWay(
  baseReplies: Record<string, string> | undefined,
  diskBr: BranchNode,
  hostBr: BranchNode,
  hostBeforeBr?: BranchNode
): BranchNode['replies'] {
  const diskMap = new Map(diskBr.replies.map((r) => [r.id, r]))
  const hostMap = new Map(hostBr.replies.map((r) => [r.id, r]))
  const hostBeforeMap = hostBeforeBr ? new Map(hostBeforeBr.replies.map((r) => [r.id, r])) : null

  if (baseReplies) {
    const allIds = new Set<string>([
      ...Object.keys(baseReplies),
      ...diskMap.keys(),
      ...hostMap.keys()
    ])
    const merged: BranchNode['replies'] = []
    for (const id of allIds) {
      const bHash = baseReplies[id]
      const d = diskMap.get(id)
      const h = hostMap.get(id)
      if (bHash && !d && h) {
        // Deleted on disk: honor deletion unless host modified this reply since base
        if (hashValue(h) !== bHash) merged.push(structuredClone(h))
      } else if (bHash && d && !h) {
        // Deleted on host: honor deletion unless disk modified this reply since base
        if (hashValue(d) !== bHash) merged.push(structuredClone(d))
      } else if (bHash && d && h) {
        const diskChanged = hashValue(d) !== bHash
        const hostChanged = hashValue(h) !== bHash
        if (diskChanged && !hostChanged) merged.push(structuredClone(d))
        else if (!diskChanged && hostChanged) merged.push(structuredClone(h))
        else if (diskChanged && hostChanged) {
          merged.push(structuredClone(d.capturedAt >= h.capturedAt ? d : h))
        } else {
          merged.push(structuredClone(h))
        }
      } else if (!bHash && d && !h) {
        merged.push(structuredClone(d))
      } else if (!bHash && !d && h) {
        merged.push(structuredClone(h))
      } else if (!bHash && d && h) {
        merged.push(structuredClone(d.capturedAt >= h.capturedAt ? d : h))
      }
    }
    return merged.sort((a, b) => a.capturedAt - b.capturedAt || a.id.localeCompare(b.id))
  }

  // No baseline available (legacy storage): preserve disk same-ID edits and merge host-only replies
  // added after disk's last edit while still honoring deletions when disk is strictly newer than all host edits.
  const hostNonGateAt = estimateHostLastNonGateEditAt(hostBr)
  const diskNewerThanHostUserEdit = diskBr.updatedAt > hostNonGateAt
  const allIds = new Set<string>([...diskMap.keys(), ...hostMap.keys()])
  const merged: BranchNode['replies'] = []
  for (const id of allIds) {
    const d = diskMap.get(id)
    const h = hostMap.get(id)
    if (d && h) {
      if (same(d, h)) {
        merged.push(structuredClone(h))
      } else {
        const hostBeforeReply = hostBeforeMap?.get(id)
        const hostOpUntouched = Boolean(hostBeforeReply && same(hostBeforeReply, h))
        merged.push(structuredClone(d.capturedAt >= h.capturedAt || hostOpUntouched ? d : h))
      }
    } else if (d && !h) {
      merged.push(structuredClone(d))
    } else if (!d && h) {
      if (!(diskNewerThanHostUserEdit && h.capturedAt <= diskBr.updatedAt)) {
        merged.push(structuredClone(h))
      }
    }
  }
  return merged.sort((a, b) => a.capturedAt - b.capturedAt || a.id.localeCompare(b.id))
}

function mergeBranchWorkLogThreeWay(
  baseWorkLog: Record<string, string> | undefined,
  diskBr: BranchNode,
  hostBr: BranchNode
): BranchNode['workLog'] {
  const diskList = diskBr.workLog ?? []
  const hostList = hostBr.workLog ?? []
  if (diskList.length === 0 && hostList.length === 0) return undefined

  const diskMap = new Map(diskList.map((w) => [w.id, w]))
  const hostMap = new Map(hostList.map((w) => [w.id, w]))
  const allIds = new Set<string>([
    ...(baseWorkLog ? Object.keys(baseWorkLog) : []),
    ...diskMap.keys(),
    ...hostMap.keys()
  ])
  const merged: NonNullable<BranchNode['workLog']> = []

  for (const id of allIds) {
    const bHash = baseWorkLog?.[id]
    const d = diskMap.get(id)
    const h = hostMap.get(id)
    if (baseWorkLog && bHash && !d && h) {
      if (hashValue(h) !== bHash) merged.push(structuredClone(h))
    } else if (baseWorkLog && bHash && d && !h) {
      if (hashValue(d) !== bHash) merged.push(structuredClone(d))
    } else if (d && h) {
      if (baseWorkLog && bHash) {
        const diskChanged = hashValue(d) !== bHash
        const hostChanged = hashValue(h) !== bHash
        if (diskChanged && !hostChanged) merged.push(structuredClone(d))
        else if (!diskChanged && hostChanged) merged.push(structuredClone(h))
        else merged.push(structuredClone(h.timestamp >= d.timestamp ? h : d))
      } else {
        merged.push(structuredClone(d.timestamp > h.timestamp ? d : h))
      }
    } else if (d) {
      merged.push(structuredClone(d))
    } else if (h) {
      merged.push(structuredClone(h))
    }
  }
  return merged.length > 0
    ? merged.sort((a, b) => a.timestamp - b.timestamp || a.id.localeCompare(b.id))
    : undefined
}

function mergeBranchArtifactsThreeWay(
  baseArtifacts: Record<string, string> | undefined,
  diskBr: BranchNode,
  hostBr: BranchNode
): BranchNode['artifacts'] {
  const diskList = diskBr.artifacts ?? []
  const hostList = hostBr.artifacts ?? []
  if (diskList.length === 0 && hostList.length === 0) return undefined

  const diskMap = new Map(diskList.map((a) => [a.id, a]))
  const hostMap = new Map(hostList.map((a) => [a.id, a]))
  const allIds = new Set<string>([
    ...(baseArtifacts ? Object.keys(baseArtifacts) : []),
    ...diskMap.keys(),
    ...hostMap.keys()
  ])
  const merged: NonNullable<BranchNode['artifacts']> = []

  for (const id of allIds) {
    const bHash = baseArtifacts?.[id]
    const d = diskMap.get(id)
    const h = hostMap.get(id)
    if (baseArtifacts && bHash && !d && h) {
      if (hashValue(h) !== bHash) merged.push(structuredClone(h))
    } else if (baseArtifacts && bHash && d && !h) {
      if (hashValue(d) !== bHash) merged.push(structuredClone(d))
    } else if (d && h) {
      if (baseArtifacts && bHash) {
        const diskChanged = hashValue(d) !== bHash
        const hostChanged = hashValue(h) !== bHash
        if (diskChanged && !hostChanged) merged.push(structuredClone(d))
        else merged.push(structuredClone(h))
      } else {
        merged.push(structuredClone(d))
      }
    } else if (d) {
      merged.push(structuredClone(d))
    } else if (h) {
      merged.push(structuredClone(h))
    }
  }
  return merged.length > 0 ? merged : undefined
}

function mergeBranchForDiskSnapshot(
  baseBr: CompactBranchBaseline | undefined,
  diskBr: BranchNode,
  hostBr: BranchNode,
  hostBeforeBr?: BranchNode
): BranchNode {
  const merged = structuredClone(hostBr)
  const hostNonGateAt = estimateHostLastNonGateEditAt(hostBr)
  const preferDiskNoBase = !baseBr && diskBr.updatedAt > hostNonGateAt

  const pickUserScalar = <
    K extends 'title' | 'question' | 'contextBrief' | 'assigneeBot' | 'laneColor' | 'workspacePath'
  >(
    key: K
  ): void => {
    if (baseBr) {
      const bHash = baseBr.fields[key]
      const diskChanged = hashValue(diskBr[key]) !== bHash
      const hostChanged = hashValue(hostBr[key]) !== bHash
      if (diskChanged && !hostChanged) {
        if (diskBr[key] === undefined) delete merged[key]
        else merged[key] = structuredClone(diskBr[key])
      } else if (diskChanged && hostChanged && diskBr.updatedAt >= hostBr.updatedAt) {
        if (diskBr[key] === undefined) delete merged[key]
        else merged[key] = structuredClone(diskBr[key])
      }
    } else {
      const hostOpUntouched = Boolean(hostBeforeBr && same(hostBeforeBr[key], hostBr[key]))
      if ((preferDiskNoBase || hostOpUntouched) && !same(diskBr[key], hostBr[key])) {
        if (diskBr[key] === undefined) delete merged[key]
        else merged[key] = structuredClone(diskBr[key])
      }
    }
  }

  for (const key of [
    'title',
    'question',
    'contextBrief',
    'assigneeBot',
    'laneColor',
    'workspacePath'
  ] as const) {
    pickUserScalar(key)
  }

  merged.replies = mergeBranchRepliesThreeWay(baseBr?.replies, diskBr, hostBr, hostBeforeBr)
  const nextWorkLog = mergeBranchWorkLogThreeWay(baseBr?.workLog, diskBr, hostBr)
  if (nextWorkLog) merged.workLog = nextWorkLog
  else delete merged.workLog
  const nextArtifacts = mergeBranchArtifactsThreeWay(baseBr?.artifacts, diskBr, hostBr)
  if (nextArtifacts) merged.artifacts = nextArtifacts
  else delete merged.artifacts

  // Strictly overlay host-trusted fields from hostBr
  if (hostBr.dispatch) merged.dispatch = structuredClone(hostBr.dispatch)
  else delete merged.dispatch
  if (hostBr.gateReport) merged.gateReport = structuredClone(hostBr.gateReport)
  else delete merged.gateReport
  if (hostBr.strikeState) merged.strikeState = structuredClone(hostBr.strikeState)
  else delete merged.strikeState
  if (hostBr.auditBrief) merged.auditBrief = structuredClone(hostBr.auditBrief)
  else delete merged.auditBrief

  merged.updatedAt = Math.max(diskBr.updatedAt, hostBr.updatedAt)
  return merged
}

function mergeDiskSnapshotPreservingUserEdits(
  base: PersistedFileSnapshotBaseline | undefined,
  existingDoc: Sandbox,
  hostNextDoc: Sandbox,
  hostBeforeOp?: Sandbox
): Sandbox {
  const merged = structuredClone(hostNextDoc)

  // Sandbox-level user-editable fields (true 3-way merge using persisted compact baseline)
  const hostNonGateSandboxAt = Math.max(
    hostNextDoc.createdAt,
    ...hostNextDoc.branches.map((b) => estimateHostLastNonGateEditAt(b)),
    ...hostNextDoc.mainNodes.map((n) => n.updatedAt)
  )
  const preferDiskNoBase = !base && existingDoc.updatedAt > hostNonGateSandboxAt

  for (const key of ['title', 'goal', 'mainTarget', 'tags', 'archive'] as const) {
    if (base) {
      const bHash = base.sandboxFields[key]
      const diskChanged = hashValue(existingDoc[key]) !== bHash
      const hostChanged = hashValue(hostNextDoc[key]) !== bHash
      if (diskChanged && !hostChanged) {
        if (existingDoc[key] === undefined) delete merged[key]
        else Object.assign(merged, { [key]: structuredClone(existingDoc[key]) })
      } else if (diskChanged && hostChanged && existingDoc.updatedAt >= hostNextDoc.updatedAt) {
        if (existingDoc[key] === undefined) delete merged[key]
        else Object.assign(merged, { [key]: structuredClone(existingDoc[key]) })
      }
    } else {
      const hostOpUntouched = Boolean(hostBeforeOp && same(hostBeforeOp[key], hostNextDoc[key]))
      if ((preferDiskNoBase || hostOpUntouched) && !same(existingDoc[key], hostNextDoc[key])) {
        if (existingDoc[key] === undefined) delete merged[key]
        else Object.assign(merged, { [key]: structuredClone(existingDoc[key]) })
      }
    }
  }

  // MainNodes 3-way merge
  if (base) {
    const baseMain = base.mainNodes
    const diskMainMap = new Map(existingDoc.mainNodes.map((n) => [n.id, n]))
    const hostMainMap = new Map(hostNextDoc.mainNodes.map((n) => [n.id, n]))
    const mainIds = new Set<string>([
      ...Object.keys(baseMain),
      ...diskMainMap.keys(),
      ...hostMainMap.keys()
    ])
    const mainOut: Sandbox['mainNodes'] = []
    for (const id of mainIds) {
      const bHash = baseMain[id]
      const d = diskMainMap.get(id)
      const h = hostMainMap.get(id)
      if (bHash && !d && h) {
        if (hashValue(h) !== bHash) mainOut.push(structuredClone(h))
      } else if (bHash && d && !h) {
        if (hashValue(d) !== bHash) mainOut.push(structuredClone(d))
      } else if (bHash && d && h) {
        const diskChanged = hashValue(d) !== bHash
        const hostChanged = hashValue(h) !== bHash
        if (diskChanged && !hostChanged) mainOut.push(structuredClone(d))
        else if (!diskChanged && hostChanged) mainOut.push(structuredClone(h))
        else mainOut.push(structuredClone(h.updatedAt >= d.updatedAt ? h : d))
      } else if (d) {
        mainOut.push(structuredClone(d))
      } else if (h) {
        mainOut.push(structuredClone(h))
      }
    }
    if (mainOut.length > 0) merged.mainNodes = mainOut
  } else {
    merged.mainNodes = mergeDocuments(undefined, existingDoc, hostNextDoc).mainNodes
  }

  // Branches true 3-way merge preserving same-ID edits, title edits, additions, AND deletions
  const baseBranches = base?.branches ?? {}
  const diskBranchMap = new Map(existingDoc.branches.map((b) => [b.id, b]))
  const hostBranchMap = new Map(hostNextDoc.branches.map((b) => [b.id, b]))
  const hostBeforeBranchMap = hostBeforeOp
    ? new Map(hostBeforeOp.branches.map((b) => [b.id, b]))
    : null
  const branchIds = new Set<string>([
    ...hostBranchMap.keys(),
    ...diskBranchMap.keys(),
    ...(base ? Object.keys(baseBranches) : [])
  ])
  const mergedBranches: BranchNode[] = []
  for (const id of branchIds) {
    const b = base ? baseBranches[id] : undefined
    const d = diskBranchMap.get(id)
    const h = hostBranchMap.get(id)
    if (d && h) {
      mergedBranches.push(mergeBranchForDiskSnapshot(b, d, h, hostBeforeBranchMap?.get(id)))
    } else if (base && b && !d && h) {
      if (hashValue(h) !== b.hash) mergedBranches.push(structuredClone(h))
    } else if (base && b && d && !h) {
      if (hashValue(d) !== b.hash) {
        const copy = structuredClone(d)
        delete copy.dispatch
        delete copy.gateReport
        delete copy.strikeState
        delete copy.auditBrief
        mergedBranches.push(copy)
      }
    } else if (d && !h) {
      const copy = structuredClone(d)
      delete copy.dispatch
      delete copy.gateReport
      delete copy.strikeState
      delete copy.auditBrief
      mergedBranches.push(copy)
    } else if (h) {
      mergedBranches.push(structuredClone(h))
    }
  }
  merged.branches = mergedBranches

  if (hostNextDoc.status === 'active' && hostNextDoc.filePath) {
    merged.filePath = hostNextDoc.filePath
  }
  merged.updatedAt = Math.max(existingDoc.updatedAt, hostNextDoc.updatedAt)
  validateDocument(merged)
  return merged
}

export interface WriteSnapshotOptions {
  baseline?: PersistedFileSnapshotBaseline
  hostBeforeOp?: Sandbox
  overwriteLiveMirror?: boolean
  verifyCandidatePath?: (candidateFile: string) => Promise<boolean>
  onSkippedLiveUid?: (uid: string) => void
  onSkippedLiveIdentityConflict?: () => void
  onWritten?: (info: {
    file: string
    diskHash: string
    diskEqualsHost: boolean
    finalDoc: Sandbox
    hostDoc: Sandbox
  }) => void
}

function extractLiveMirrorIdentityForItem(
  existingText: string,
  itemNumber: number
): { uid?: string; conflict?: boolean } {
  try {
    const existingDoc = JSON.parse(existingText) as Sandbox
    validateDocument(existingDoc)
    if (!isLiveMissionSandbox(existingDoc) || !existingDoc.liveMission) return {}
    if (existingDoc.liveMission.itemNumber !== itemNumber) return {}
    if (existingDoc.liveMission.identityConflict === true) {
      return { conflict: true }
    }
    const uid =
      existingDoc.liveMission.itemUid?.trim() ||
      existingDoc.liveMission.unverifiedExpectedUid?.trim() ||
      undefined
    return uid ? { uid } : {}
  } catch {
    return {}
  }
}

function isVerifiedMatchingLiveMirror(
  existingText: string,
  targetDoc: Sandbox,
  incomingConflict = targetDoc.liveMission?.identityConflict === true
): boolean {
  if (!isLiveMissionSandbox(targetDoc) || !targetDoc.liveMission) return false
  try {
    const existingDoc = JSON.parse(existingText) as Sandbox
    validateDocument(existingDoc)
    if (!isLiveMissionSandbox(existingDoc) || !existingDoc.liveMission) return false
    if (existingDoc.liveMission.itemNumber !== targetDoc.liveMission.itemNumber) return false
    const existingUid = existingDoc.liveMission.itemUid?.trim() || ''
    const incomingUid = targetDoc.liveMission.itemUid?.trim() || ''
    if (existingUid) {
      return Boolean(incomingUid && incomingUid === existingUid)
    }
    const existingConflict = existingDoc.liveMission.identityConflict === true
    const existingUnverified =
      existingDoc.liveMission.identityUnverified === true ||
      Boolean(existingDoc.liveMission.unverifiedExpectedUid?.trim())
    if (existingConflict) {
      return !incomingUid && incomingConflict
    }
    if (existingUnverified) {
      return !incomingUid
    }
    return true
  } catch {
    return false
  }
}

function buildLiveMirrorCandidateStems(primaryStem: string, targetDoc: Sandbox): string[] {
  const itemNumber = targetDoc.liveMission?.itemNumber ?? 0
  const itemUid = targetDoc.liveMission?.itemUid?.trim()
  const candidates: string[] = []
  const pushUnique = (s: string) => {
    if (s && !candidates.includes(s)) candidates.push(s)
  }
  pushUnique(primaryStem)
  pushUnique(`cognivein-live-mirror-${itemNumber}`)
  pushUnique(`cognivein-live-mirror-${itemNumber}-alt`)
  if (itemUid) {
    const uidHash = createHash('sha256').update(itemUid).digest('hex').slice(0, 8)
    pushUnique(`cognivein-live-mirror-${itemNumber}-${uidHash}`)
  }
  for (let slot = 2; slot <= 8; slot += 1) {
    pushUnique(`cognivein-live-mirror-${itemNumber}-alt${slot}`)
  }
  return candidates
}

// Only host workspace roots or the user's archive setting choose where to write.
// An imported document's filePath and title never become filesystem instructions.
export async function writeSnapshot(
  dir: string,
  stem: string,
  ext: string,
  render: (path: string) => string,
  disk: Disk = { mkdir, writeFile, lstat, readFile },
  options?: WriteSnapshotOptions
): Promise<string> {
  const directory = dir === '~' || dir.startsWith('~/') ? join(homedir(), dir.slice(2)) : dir
  check(isAbsolute(directory), '归档目录须为绝对路径或以 ~/ 开头')
  await disk.mkdir(directory, { recursive: true, mode: 0o700 })

  // Dedicated verified-live-mirror writer: NEVER falls through to 3-way merge, NEVER modifies
  // manual files/symlinks/mismatched items, and reuses a single deterministic fallback path.
  if (options?.overwriteLiveMirror === true && ext === '.cognivein.json') {
    const dirInfo = await disk.lstat(directory)
    check(
      (dirInfo.isDirectory ? dirInfo.isDirectory() : true) &&
        !(dirInfo.isSymbolicLink ? dirInfo.isSymbolicLink() : false),
      '实时任务镜像目标目录不是有效常规目录，已拒绝写入',
      COGNIVEIN_ERROR_CODES.CONFLICT
    )
    const probeFile = join(directory, stem + ext)
    const probeContent = render(probeFile)
    const targetDoc = JSON.parse(probeContent) as Sandbox
    validateDocument(targetDoc)
    check(isLiveMissionSandbox(targetDoc), '实时任务镜像文档缺少只读元数据')
    const incomingHasUid = Boolean(targetDoc.liveMission?.itemUid?.trim())
    const itemNumber = targetDoc.liveMission!.itemNumber
    let hasIdentityConflict = targetDoc.liveMission?.identityConflict === true
    const discoveredSkippedUids = new Set<string>()
    if (!hasIdentityConflict && targetDoc.liveMission?.unverifiedExpectedUid?.trim()) {
      discoveredSkippedUids.add(targetDoc.liveMission.unverifiedExpectedUid.trim())
    }
    const recordSkippedIdentity = (info: { uid?: string; conflict?: boolean }): void => {
      if (incomingHasUid) return
      if (info.conflict) {
        hasIdentityConflict = true
        discoveredSkippedUids.clear()
        options.onSkippedLiveIdentityConflict?.()
        return
      }
      if (!info.uid || hasIdentityConflict) return
      discoveredSkippedUids.add(info.uid)
      if (discoveredSkippedUids.size >= 2) {
        hasIdentityConflict = true
        discoveredSkippedUids.clear()
        options.onSkippedLiveIdentityConflict?.()
      }
    }
    const applyDiscoveredIdentityToContent = (rawContent: string): string => {
      if (incomingHasUid) return rawContent
      if (hasIdentityConflict) {
        const parsedCand = JSON.parse(rawContent) as Sandbox
        if (parsedCand.liveMission) {
          parsedCand.liveMission.identityUnverified = true
          parsedCand.liveMission.identityConflict = true
          delete parsedCand.liveMission.unverifiedExpectedUid
          return JSON.stringify(parsedCand, null, 2) + '\n'
        }
      } else if (discoveredSkippedUids.size === 1) {
        const onlyUid = Array.from(discoveredSkippedUids)[0]
        const parsedCand = JSON.parse(rawContent) as Sandbox
        if (parsedCand.liveMission && !parsedCand.liveMission.unverifiedExpectedUid) {
          parsedCand.liveMission.identityUnverified = true
          parsedCand.liveMission.unverifiedExpectedUid = onlyUid
          return JSON.stringify(parsedCand, null, 2) + '\n'
        }
      }
      return rawContent
    }
    const notifyFinalIdentity = (): void => {
      if (incomingHasUid) return
      if (hasIdentityConflict) {
        options.onSkippedLiveIdentityConflict?.()
      } else if (discoveredSkippedUids.size === 1) {
        options.onSkippedLiveUid?.(Array.from(discoveredSkippedUids)[0])
      }
    }
    const candidateStems = buildLiveMirrorCandidateStems(stem, targetDoc)
    let skippedUnsafeCount = 0
    for (const candidateStem of candidateStems) {
      const candidateFile = join(directory, candidateStem + ext)
      if (options.verifyCandidatePath) {
        const pathSafe = await options.verifyCandidatePath(candidateFile)
        if (!pathSafe) {
          skippedUnsafeCount += 1
          if (!incomingHasUid) {
            try {
              const info = await disk.lstat(candidateFile)
              if (info.isFile() && info.size <= Math.max(probeContent.length * 4, 512 * 1024)) {
                const existing = await disk.readFile(candidateFile, 'utf8')
                recordSkippedIdentity(extractLiveMirrorIdentityForItem(existing, itemNumber))
              }
            } catch {
              // Ignore unreadable or absent unsafe candidate
            }
          }
          continue
        }
      }
      let candidateContent = candidateFile === probeFile ? probeContent : render(candidateFile)
      candidateContent = applyDiscoveredIdentityToContent(candidateContent)
      try {
        await disk.writeFile(candidateFile, candidateContent, { flag: 'wx', mode: 0o600 })
        notifyFinalIdentity()
        return candidateFile
      } catch (e) {
        if ((e as { code?: string }).code !== 'EEXIST') throw e
        const info = await disk.lstat(candidateFile)
        if (info.isFile() && info.size <= Math.max(candidateContent.length * 4, 512 * 1024)) {
          const existing = await disk.readFile(candidateFile, 'utf8')
          if (isVerifiedMatchingLiveMirror(existing, targetDoc, hasIdentityConflict)) {
            if (!incomingHasUid) {
              const existingIdentity = extractLiveMirrorIdentityForItem(existing, itemNumber)
              if (existingIdentity.conflict || existingIdentity.uid) {
                recordSkippedIdentity(existingIdentity)
                candidateContent = applyDiscoveredIdentityToContent(
                  candidateFile === probeFile ? probeContent : render(candidateFile)
                )
              }
            }
            if (existing !== candidateContent) {
              await disk.writeFile(candidateFile, candidateContent, { flag: 'w', mode: 0o600 })
            }
            notifyFinalIdentity()
            return candidateFile
          }
          if (!incomingHasUid) {
            recordSkippedIdentity(extractLiveMirrorIdentityForItem(existing, itemNumber))
          }
        }
        // Foreign manual file, symlink, corrupt JSON, or mismatched item/uid: keep untouched and
        // try the next deterministic reusable fallback slot.
      }
    }
    if (skippedUnsafeCount > 0) {
      throw Object.assign(
        new Error('工作区候选路径已被 Git 跟踪或未被忽略，已拒绝写入以避免污染工作树'),
        { code: 'LIVE_MIRROR_GIT_UNSAFE' }
      )
    }
    check(
      false,
      '实时任务镜像备用路径均已被其他手工文件占用，未覆盖现有文件',
      COGNIVEIN_ERROR_CODES.CONFLICT
    )
  }

  const file = join(directory, stem + ext)
  const content = render(file)
  const recordWritten = (writtenContent: string, finalDoc: Sandbox, hostDoc: Sandbox): void => {
    const diskHash = createHash('sha256').update(writtenContent).digest('hex')
    const diskEqualsHost = same(finalDoc, hostDoc)
    if (options) {
      options.onWritten?.({ file, diskHash, diskEqualsHost, finalDoc, hostDoc })
    } else {
      rememberStandaloneBaseline(
        file,
        buildCompactSandboxBaseline(file, hostDoc, diskHash, diskEqualsHost)
      )
    }
  }
  try {
    await disk.writeFile(file, content, { flag: 'wx', mode: 0o600 })
    if (ext === '.cognivein.json') {
      try {
        const parsed = JSON.parse(content) as Sandbox
        validateDocument(parsed)
        recordWritten(content, parsed, parsed)
      } catch {
        // Non-CogniVein JSON test fixture; skip snapshot baseline
      }
    }
    return file
  } catch (e) {
    if ((e as { code?: string }).code !== 'EEXIST') throw e
    const info = await disk.lstat(file)
    if (info.isFile() && info.size <= Math.max(content.length * 4, 512 * 1024)) {
      const existing = await disk.readFile(file, 'utf8')
      if (existing === content) {
        if (ext === '.cognivein.json') {
          try {
            const parsed = JSON.parse(content) as Sandbox
            validateDocument(parsed)
            recordWritten(content, parsed, parsed)
          } catch {
            // Non-CogniVein JSON test fixture
          }
        }
        return file
      }
      if (ext === '.cognivein.json' && isSameCogniVeinDocument(existing, content)) {
        try {
          const existingDoc = JSON.parse(existing) as Sandbox
          const nextDoc = JSON.parse(content) as Sandbox
          validateDocument(existingDoc)
          validateDocument(nextDoc)
          const existingHash = createHash('sha256').update(existing).digest('hex')
          const baseline = options ? options.baseline : standaloneSnapshotBaselineByPath.get(file)
          let finalDoc = nextDoc
          let finalContent = content
          const diskMatchesCleanHost =
            baseline !== undefined &&
            baseline.diskHash !== undefined &&
            baseline.diskHash === existingHash &&
            baseline.diskEqualsHost
          if (!diskMatchesCleanHost) {
            // True 3-way merge using persisted compact host baseline (when present), or legacy
            // no-baseline merge (never treating unseen host replies as deleted on disk!)
            finalDoc = mergeDiskSnapshotPreservingUserEdits(
              baseline,
              existingDoc,
              nextDoc,
              options?.hostBeforeOp
            )
            finalContent = JSON.stringify(finalDoc, null, 2) + '\n'
          }
          await disk.writeFile(file, finalContent, { flag: 'w', mode: 0o600 })
          recordWritten(finalContent, finalDoc, nextDoc)
          return file
        } catch {
          // Existing file failed strict schema validation; keep it untouched and write a copy
        }
      }
    }
    // Keep external edits, symlinks, and unrelated files intact.
    const copy = join(directory, `${stem}-${crypto.randomUUID()}${ext}`)
    await disk.writeFile(copy, render(copy), { flag: 'wx', mode: 0o600 })
    return copy
  }
}

function findSandbox(state: State, id: string | null) {
  const s = state.sandboxes.find((s) => s.id === id)
  check(s, '找不到指定沙盘')
  return s
}

function findBranch(state: State, input: { sandboxId: string; branchId: string }) {
  const sandbox = findSandbox(state, input.sandboxId)
  const branch = sandbox.branches.find((b) => b.id === input.branchId)
  check(branch, '找不到指定分叉')
  return { sandbox, branch }
}

function insert(state: State, sandbox: Sandbox) {
  state.sandboxes.push(sandbox)
  state.activeSandboxId = sandbox.id
  return { sandbox, state }
}

export interface LiveSyncOptions {
  debounceMs?: number
  cooldownMs?: number
  maxDetailItems?: number
  openCanvasStaleMs?: number
  openCanvasRefreshTimeoutMs?: number
  disableInitialAutoRefresh?: boolean
}

function raceWithTimeout<T>(promise: Promise<T>, timeoutMs: number): Promise<T | undefined> {
  if (timeoutMs <= 0) return promise
  return new Promise((resolveRace) => {
    let settled = false
    const timer = setTimeout(() => {
      if (settled) return
      settled = true
      resolveRace(undefined)
    }, timeoutMs)
    ;(timer as { unref?: () => void }).unref?.()
    promise.then(
      (val) => {
        if (settled) return
        settled = true
        clearTimeout(timer)
        resolveRace(val)
      },
      () => {
        if (settled) return
        settled = true
        clearTimeout(timer)
        resolveRace(undefined)
      }
    )
  })
}

async function mapWithConcurrency<T, R>(
  items: readonly T[],
  concurrency: number,
  fn: (item: T, index: number) => Promise<R>
): Promise<PromiseSettledResult<R>[]> {
  if (items.length === 0) return []
  const limit = Math.max(1, Math.min(concurrency, items.length))
  const results = Array.from<PromiseSettledResult<R>>({ length: items.length })
  let nextIndex = 0
  const workers = Array.from({ length: limit }, async () => {
    while (nextIndex < items.length) {
      const idx = nextIndex
      nextIndex += 1
      try {
        const value = await fn(items[idx], idx)
        results[idx] = { status: 'fulfilled', value }
      } catch (reason) {
        results[idx] = { status: 'rejected', reason }
      }
    }
  })
  await Promise.all(workers)
  return results
}

export default function activate(loft: LoftWorkerApi) {
  return registerWorker(loft, createBotBridge())
}

async function resolveGitCommonDir(startDir: string): Promise<{
  gitRoot: string
  gitDir: string
  gitCommonDir: string
  dotGitIsDir: boolean
  dotGitIsSymlink: boolean
} | null> {
  let cur = resolve(startDir)
  for (;;) {
    const dotGit = join(cur, '.git')
    try {
      const lst = await lstat(dotGit)
      if (lst.isSymbolicLink()) {
        return {
          gitRoot: cur,
          gitDir: dotGit,
          gitCommonDir: dotGit,
          dotGitIsDir: false,
          dotGitIsSymlink: true
        }
      }
      if (lst.isDirectory()) {
        return {
          gitRoot: cur,
          gitDir: dotGit,
          gitCommonDir: dotGit,
          dotGitIsDir: true,
          dotGitIsSymlink: false
        }
      }
      if (lst.isFile()) {
        const text = await readFile(dotGit, 'utf8')
        const match = text.match(/^gitdir:\s*(.+)$/im)
        if (match?.[1]) {
          const gitDir = resolve(cur, match[1].trim())
          const commonDirFile = join(gitDir, 'commondir')
          let gitCommonDir = gitDir
          if (existsSync(commonDirFile)) {
            try {
              const rawCommon = (await readFile(commonDirFile, 'utf8')).trim()
              if (rawCommon) gitCommonDir = resolve(gitDir, rawCommon)
            } catch {
              // Keep gitDir as fallback
            }
          }
          return {
            gitRoot: cur,
            gitDir,
            gitCommonDir,
            dotGitIsDir: false,
            dotGitIsSymlink: false
          }
        }
      }
    } catch (e) {
      if ((e as { code?: string }).code !== 'ENOENT') return null
    }
    const parent = dirname(cur)
    if (parent === cur) return null
    cur = parent
  }
}

function runGitCheckIgnore(gitRoot: string, relPath: string): Promise<boolean> {
  const candidates = ['git', '/usr/bin/git', '/opt/homebrew/bin/git', '/usr/local/bin/git']
  const runOne = (bin: string): Promise<{ ok: boolean; enoent: boolean }> =>
    new Promise((resolveRun) => {
      execFile(
        bin,
        ['--no-optional-locks', 'check-ignore', '-q', '--', relPath],
        {
          cwd: gitRoot,
          env: {
            ...(globalThis as unknown as { process?: { env?: Record<string, string | undefined> } })
              .process?.env,
            GIT_OPTIONAL_LOCKS: '0'
          },
          timeout: 3000,
          windowsHide: true
        },
        (err: (Error & { code?: string | number }) | null) => {
          if (!err) {
            resolveRun({ ok: true, enoent: false })
            return
          }
          resolveRun({ ok: false, enoent: err.code === 'ENOENT' })
        }
      )
    })
  return (async () => {
    for (const bin of candidates) {
      const res = await runOne(bin)
      if (res.ok) return true
      if (!res.enoent) return false
    }
    return false
  })()
}

function runGitLsFilesTracked(
  gitRoot: string,
  relPath: string
): Promise<'tracked' | 'untracked' | 'error'> {
  const candidates = ['git', '/usr/bin/git', '/opt/homebrew/bin/git', '/usr/local/bin/git']
  const runOne = (
    bin: string
  ): Promise<{ state: 'tracked' | 'untracked' | 'error'; enoent: boolean }> =>
    new Promise((resolveRun) => {
      execFile(
        bin,
        ['--no-optional-locks', 'ls-files', '--error-unmatch', '--', relPath],
        {
          cwd: gitRoot,
          env: {
            ...(globalThis as unknown as { process?: { env?: Record<string, string | undefined> } })
              .process?.env,
            GIT_OPTIONAL_LOCKS: '0'
          },
          timeout: 3000,
          windowsHide: true
        },
        (err: (Error & { code?: string | number }) | null) => {
          if (!err) {
            resolveRun({ state: 'tracked', enoent: false })
            return
          }
          if (err.code === 'ENOENT') {
            resolveRun({ state: 'error', enoent: true })
            return
          }
          if (err.code === 1) {
            resolveRun({ state: 'untracked', enoent: false })
            return
          }
          resolveRun({ state: 'error', enoent: false })
        }
      )
    })
  return (async () => {
    for (const bin of candidates) {
      const res = await runOne(bin)
      if (!res.enoent) return res.state
    }
    return 'error'
  })()
}

async function isGitCandidateSafeForLiveMirror(
  gitRoot: string,
  candidateFile: string
): Promise<boolean> {
  const relPath = relative(gitRoot, candidateFile).replace(/\\/g, '/')
  if (!relPath || relPath.startsWith('..') || isAbsolute(relPath)) return false
  const trackedState = await runGitLsFilesTracked(gitRoot, relPath)
  if (trackedState !== 'untracked') return false
  return runGitCheckIgnore(gitRoot, relPath)
}

type LiveMirrorLocation =
  | {
      kind: 'workspace'
      dir: string
      gitWorktreeGuard?: {
        gitRoot: string
        rollbackExclude?: () => Promise<void>
      }
    }
  | { kind: 'safe_external'; dir: string; reason: string }

function buildSafeExternalLiveMirrorDir(workspaceDir: string): string {
  const repoHash = createHash('sha256').update(resolve(workspaceDir)).digest('hex').slice(0, 12)
  return join(tmpdir(), 'agent-loft-cognivein-live', repoHash)
}

async function isRealNonSymlinkDirOrAbsent(targetPath: string): Promise<boolean> {
  try {
    const st = await lstat(targetPath)
    return st.isDirectory() && !st.isSymbolicLink()
  } catch (e) {
    return (e as { code?: string }).code === 'ENOENT'
  }
}

async function resolveLiveMirrorLocation(
  workspaceDir: string,
  sampleFileName: string
): Promise<LiveMirrorLocation> {
  const gitInfo = await resolveGitCommonDir(workspaceDir)
  if (!gitInfo) return { kind: 'workspace', dir: workspaceDir }

  const safeExternal = (reason: string): LiveMirrorLocation => ({
    kind: 'safe_external',
    dir: buildSafeExternalLiveMirrorDir(workspaceDir),
    reason
  })

  // Main Git repository: store inside `<repo>/.git/cognivein-live/`!
  // Relative path `.git/cognivein-live/...` satisfies Agent Loft's `editor.open` inside-workspace
  // requirement while staying 100% invisible to Git under ANY `.gitignore` (even `!*/` / `!*.json`)
  // and NEVER touching `.git/info/exclude` (immune to read-only or symlinked `info/exclude`).
  if (
    gitInfo.dotGitIsDir &&
    !gitInfo.dotGitIsSymlink &&
    resolve(gitInfo.gitRoot) === resolve(workspaceDir)
  ) {
    const dotGitLiveDir = join(workspaceDir, '.git', 'cognivein-live')
    if (!(await isRealNonSymlinkDirOrAbsent(dotGitLiveDir))) {
      return safeExternal(
        '仓库 .git/cognivein-live 不是有效常规目录，已将只读镜像保存至安全临时目录'
      )
    }
    try {
      await mkdir(dotGitLiveDir, { recursive: true, mode: 0o700 })
      const st = await lstat(dotGitLiveDir)
      if (st.isDirectory() && !st.isSymbolicLink()) {
        return { kind: 'workspace', dir: dotGitLiveDir }
      }
    } catch {
      // Fall through to safe external cache without ever writing to Git working tree root.
    }
    return safeExternal('Git 元数据目录不可写，已将只读镜像保存至安全临时目录以避免污染工作树')
  }

  // Linked Git worktree or Git subdirectory: `.git` is not a local directory inside workspaceDir,
  // and Agent Loft's `editor.open` strictly requires a workspace-relative path without `..`.
  // ONLY use `<workspaceDir>/.cognivein-live/` when verified ignored by `git check-ignore -q`
  // and without following any symlinked `info/exclude`; NEVER fall back to workspace root!
  if (gitInfo.dotGitIsSymlink) {
    return safeExternal(
      '检测到符号链接 .git 目录，已将只读镜像保存至安全临时目录以避免修改仓库文件'
    )
  }

  const candidateDir = join(workspaceDir, '.cognivein-live')
  if (!(await isRealNonSymlinkDirOrAbsent(candidateDir))) {
    return safeExternal('工作区 .cognivein-live 不是有效常规目录，已将只读镜像保存至安全临时目录')
  }

  const relSamplePath = relative(gitInfo.gitRoot, join(candidateDir, sampleFileName)).replace(
    /\\/g,
    '/'
  )
  if (!relSamplePath || relSamplePath.startsWith('..') || isAbsolute(relSamplePath)) {
    return safeExternal('无法解析工作区相对路径，已将只读镜像保存至安全临时目录')
  }

  // Fast path: already ignored (e.g. rule already present even if info/exclude is read-only 0444).
  if (await runGitCheckIgnore(gitInfo.gitRoot, relSamplePath)) {
    return {
      kind: 'workspace',
      dir: candidateDir,
      gitWorktreeGuard: { gitRoot: gitInfo.gitRoot }
    }
  }

  // Verify gitCommonDir, info/, and info/exclude are NOT symlinks before attempting to update exclude.
  try {
    const commonSt = await lstat(gitInfo.gitCommonDir)
    if (!commonSt.isDirectory() || commonSt.isSymbolicLink()) {
      return safeExternal('Git 公共目录为符号链接或无效目录，已将只读镜像保存至安全临时目录')
    }
  } catch {
    return safeExternal('Git 公共目录不可访问，已将只读镜像保存至安全临时目录')
  }

  const excludeDir = join(gitInfo.gitCommonDir, 'info')
  if (!(await isRealNonSymlinkDirOrAbsent(excludeDir))) {
    return safeExternal('Git info 目录为符号链接或无效目录，已将只读镜像保存至安全临时目录')
  }

  const excludeFile = join(excludeDir, 'exclude')
  let hadExcludeFile = false
  let prevExcludeBytes: Uint8Array = new Uint8Array(0)
  try {
    const excludeSt = await lstat(excludeFile)
    if (!excludeSt.isFile() || excludeSt.isSymbolicLink()) {
      return safeExternal(
        '检测到 .git/info/exclude 为符号链接或非常规文件，已拒绝修改并将只读镜像保存至安全临时目录'
      )
    }
    hadExcludeFile = true
    const raw = (await readFile(excludeFile)) as Uint8Array
    prevExcludeBytes = new Uint8Array(raw.buffer, raw.byteOffset, raw.byteLength).slice()
  } catch (e) {
    if ((e as { code?: string }).code !== 'ENOENT') {
      return safeExternal(
        '.git/info/exclude 不可读取，已将只读镜像保存至安全临时目录以避免污染工作树'
      )
    }
  }

  const rule = '.cognivein-live/'
  const latin1Lines = Array.from(prevExcludeBytes, (b) => String.fromCharCode(b))
    .join('')
    .split(/\r?\n/)
    .map((line) => line.trim())
  let wroteExclude = false
  if (!latin1Lines.includes(rule) && !latin1Lines.includes('.cognivein-live')) {
    try {
      await mkdir(excludeDir, { recursive: true })
      const needsLeadingNewline =
        prevExcludeBytes.length > 0 && prevExcludeBytes[prevExcludeBytes.length - 1] !== 0x0a
      const appendAscii = `${needsLeadingNewline ? '\n' : ''}${rule}\n`
      const nextBytes = new Uint8Array(prevExcludeBytes.length + appendAscii.length)
      nextBytes.set(prevExcludeBytes, 0)
      for (let i = 0; i < appendAscii.length; i += 1) {
        nextBytes[prevExcludeBytes.length + i] = appendAscii.charCodeAt(i)
      }
      await writeFile(excludeFile, nextBytes)
      wroteExclude = true
    } catch {
      return safeExternal(
        '.git/info/exclude 不可写，已将只读镜像保存至安全临时目录以避免污染工作树'
      )
    }
  }

  const rollbackExclude = async () => {
    if (!wroteExclude) return
    try {
      if (hadExcludeFile) {
        await writeFile(excludeFile, prevExcludeBytes)
      } else {
        await unlink(excludeFile)
      }
    } catch {
      // Best-effort rollback
    }
  }

  if (await runGitCheckIgnore(gitInfo.gitRoot, relSamplePath)) {
    return {
      kind: 'workspace',
      dir: candidateDir,
      gitWorktreeGuard: { gitRoot: gitInfo.gitRoot, rollbackExclude }
    }
  }

  // `.gitignore` allowlist (e.g. `!*/` or `!*.json`) overrode `info/exclude`: roll back our
  // exclude edit cleanly (restoring exact raw bytes!) and store outside the working tree.
  await rollbackExclude()
  return safeExternal(
    '当前仓库的 .gitignore 规则覆盖了局部忽略，为避免污染 Git 工作树，已将只读镜像保存至安全临时目录'
  )
}

type LegacyLiveUidScanResult =
  | { kind: 'none' }
  | { kind: 'unique'; uid: string }
  | { kind: 'conflict' }

function isLegacyLiveMirrorFilenameForItem(
  fileName: string,
  itemNumber: number,
  stem?: string
): boolean {
  if (!fileName.endsWith('.cognivein.json')) return false
  if (stem && fileName === `${stem}.cognivein.json`) return true
  const renamedMirrorPattern = new RegExp(
    `^cognivein-live_(?:item_${itemNumber}|mirror_item_${itemNumber}(?:_(?:[0-9a-f]{8}|[2-9]|[1-9][0-9]+))?)\\.cognivein\\.json$`
  )
  if (renamedMirrorPattern.test(fileName)) return true
  const fallbackMirrorPattern = new RegExp(
    `^cognivein-live-mirror-${itemNumber}(?:-(?:alt|alt[2-8]|[0-9a-f]{8}))?\\.cognivein\\.json$`
  )
  return fallbackMirrorPattern.test(fileName)
}

async function inspectLegacyRootLiveUid(
  workspaceDir: string,
  targetDir: string | null,
  stem: string,
  itemNumber: number
): Promise<LegacyLiveUidScanResult> {
  const dirsToScan = [
    workspaceDir,
    join(workspaceDir, '.cognivein-live'),
    join(workspaceDir, '.git', 'cognivein-live'),
    buildSafeExternalLiveMirrorDir(workspaceDir)
  ]
  const resolvedExcludedDir = targetDir ? resolve(targetDir) : null
  const foundUids = new Set<string>()
  const visitedDirs = new Set<string>()

  for (const dirPath of dirsToScan) {
    const resolvedDir = resolve(dirPath)
    if (visitedDirs.has(resolvedDir)) continue
    visitedDirs.add(resolvedDir)
    if (resolvedExcludedDir && resolvedDir === resolvedExcludedDir) continue
    try {
      const dirSt = await lstat(resolvedDir)
      if (!dirSt.isDirectory() || dirSt.isSymbolicLink()) continue
      const entries = (await readdir(resolvedDir)) as string[]
      for (const entry of entries) {
        if (!isLegacyLiveMirrorFilenameForItem(entry, itemNumber, stem)) continue
        const candidatePath = join(resolvedDir, entry)
        try {
          const st = await lstat(candidatePath)
          if (!st.isFile() || st.isSymbolicLink() || st.size > 2 * 1024 * 1024) continue
          const text = await readFile(candidatePath, 'utf8')
          const identity = extractLiveMirrorIdentityForItem(text, itemNumber)
          if (identity.conflict) return { kind: 'conflict' }
          if (identity.uid) foundUids.add(identity.uid)
        } catch {
          // Unreadable candidate; keep scanning remaining candidates
        }
      }
    } catch {
      // Absent or unreadable directory
    }
  }

  if (foundUids.size === 0) return { kind: 'none' }
  if (foundUids.size === 1) return { kind: 'unique', uid: Array.from(foundUids)[0] }
  return { kind: 'conflict' }
}

export function registerWorker(
  loft: LoftWorkerApi,
  bridge: BotBridge,
  write: Files = writeSnapshot,
  gateRunner?: GateRunner,
  liveOptions: LiveSyncOptions = {}
) {
  const logError = (e: unknown) => loft.log(`智脉 · ${errorText(e)}`)
  const liveMaxDetailItems = liveOptions.maxDetailItems ?? 8
  const openCanvasStaleMs = liveOptions.openCanvasStaleMs ?? 3000
  const openCanvasRefreshTimeoutMs = liveOptions.openCanvasRefreshTimeoutMs ?? 1800

  let lastUiActivityAt = 0
  const markUiActivity = () => {
    lastUiActivityAt = Date.now()
  }
  const getEffectiveLiveCooldownMs = (): number => {
    if (liveOptions.cooldownMs !== undefined) return liveOptions.cooldownMs
    const uiActive = lastUiActivityAt > 0 && Date.now() - lastUiActivityAt <= UI_ACTIVE_WINDOW_MS
    return uiActive ? 5_000 : 15_000
  }
  const getEffectiveLiveDebounceMs = (): number => {
    if (liveOptions.debounceMs !== undefined) return liveOptions.debounceMs
    const uiActive = lastUiActivityAt > 0 && Date.now() - lastUiActivityAt <= UI_ACTIVE_WINDOW_MS
    return uiActive ? 1_500 : 2_000
  }
  const getEffectiveLiveMaxWaitMs = (): number => {
    if (liveOptions.debounceMs !== undefined) return Math.max(liveOptions.debounceMs * 2, 100)
    const uiActive = lastUiActivityAt > 0 && Date.now() - lastUiActivityAt <= UI_ACTIVE_WINDOW_MS
    return uiActive ? 4_000 : 6_000
  }

  const liveMaxConcurrency = 4
  let liveSandboxes: Sandbox[] = []
  let activeLiveSandboxId: string | null = null
  let activeLiveSandboxUid: string | null = null
  let activeLiveSandboxItemNumber: number | null = null
  let activeLiveTargetRemoved = false
  let manualSelectionPinned = false
  let liveSelectionEpoch = 0
  const knownLiveUidByItemNumber = new Map<number, string>()
  const unverifiedDowngradeUidBySandboxId = new Map<string, string>()
  const conflictedIdentityBySandboxId = new Set<string>()
  const conflictedIdentityByItemNumber = new Set<number>()
  const cachedItemsByBot = new Map<string, LiveBotItem[]>()
  const showDetailCache = new Map<
    string,
    { version?: number; lastEventId?: string; updatedAt?: number; detail: LiveBotItem }
  >()
  const MAX_OBSERVED_AGENT_OWNERS = 256
  const MAX_CLOSED_DISPATCH_OWNERS = 256
  const MAX_AMBIGUOUS_CLOSED_SESSIONS = 256
  const observedAgentOwnerByKey = new Map<string, AgentProvenanceOwner>()
  const closedDispatchOwnersByToken = new Map<string, CompletedDispatchOwner>()
  const ambiguousClosedSessionKeys = new Set<string>()
  const setBoundedEntry = <K, V>(map: Map<K, V>, key: K, value: V, maxSize: number): void => {
    if (map.has(key)) map.delete(key)
    map.set(key, value)
    while (map.size > maxSize) {
      const oldest = map.keys().next().value
      if (oldest !== undefined) map.delete(oldest)
      else break
    }
  }
  const addBoundedSetEntry = <K>(set: Set<K>, key: K, maxSize: number): void => {
    if (set.has(key)) set.delete(key)
    set.add(key)
    while (set.size > maxSize) {
      const oldest = set.values().next().value
      if (oldest !== undefined) set.delete(oldest)
      else break
    }
  }
  const recordClosedDispatchLinksForItem = (item: LiveBotItem, forceAllLinks: boolean): void => {
    const itemKey = `${item.number}:${item.uid?.trim() ?? ''}`
    for (const link of item.links ?? []) {
      if (link.kind?.trim().toLowerCase() !== 'dispatch') continue
      const st = (link.state || '').trim().toLowerCase()
      const isSettled =
        st === 'completed' ||
        st === 'failed' ||
        st === 'done' ||
        st === 'canceled' ||
        st === 'cancelled'
      if (!forceAllLinks && !isSettled) continue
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
      if (dispatchRef) {
        setBoundedEntry(closedDispatchOwnersByToken, dispatchRef, owner, MAX_CLOSED_DISPATCH_OWNERS)
      }
      if (dispatchLatest) {
        setBoundedEntry(
          closedDispatchOwnersByToken,
          dispatchLatest,
          owner,
          MAX_CLOSED_DISPATCH_OWNERS
        )
      }
    }
  }
  const isExactDispatchOrSessionOwnerMatch = (rec: MatchedAgentOwnerRecord): boolean => {
    if (rec.viaTier0) return false
    if (rec.explicitWorktreeItemMatch === true) return true
    const linkTokens = new Set<string>()
    if (rec.owner.dispatchRef) linkTokens.add(rec.owner.dispatchRef)
    if (rec.owner.dispatchLatest) linkTokens.add(rec.owner.dispatchLatest)
    if (linkTokens.size === 0) return false
    if (rec.owner.loftSessionId && linkTokens.has(rec.owner.loftSessionId)) {
      return true
    }
    for (const key of rec.keys) {
      if (key.startsWith('dispatch:')) {
        const sep = key.indexOf(':', 'dispatch:'.length)
        if (sep !== -1) {
          const dispatchToken = key.slice(sep + 1)
          if (dispatchToken && linkTokens.has(dispatchToken)) {
            return true
          }
        }
      }
    }
    return false
  }
  const recordMatchedAgentOwners = (
    records: readonly MatchedAgentOwnerRecord[] | undefined
  ): void => {
    if (!records || records.length === 0) return
    for (const rec of records) {
      const exact = isExactDispatchOrSessionOwnerMatch(rec)
      for (const key of rec.keys) {
        setBoundedEntry(observedAgentOwnerByKey, key, rec.owner, MAX_OBSERVED_AGENT_OWNERS)
        if (exact && key.startsWith('session:')) {
          ambiguousClosedSessionKeys.delete(key)
        }
      }
    }
  }
  let cachedWorktrees: LiveWorktreeInfo[] = []
  let cachedWorktreesTruncated = false
  let cachedWorktreesAt = 0
  let liveSyncMeta: LiveSyncMeta = {
    activeMissionsCount: 0,
    runningWorkersCount: 0,
    needsYouCount: 0,
    lastSyncedAt: null,
    syncing: false
  }
  let liveRefreshInFlight: Promise<void> | null = null
  let liveRefreshInFlightIsForced = false
  let queuedForcedRefreshPromise: Promise<void> | null = null
  let liveRefreshDebounceTimer: ReturnType<typeof setTimeout> | null = null
  let liveRefreshScheduledFireAt: number | null = null
  let firstPendingEventAt: number | null = null
  let pendingForcedRefresh = false
  let refreshPendingAgain = false

  function hasLiveMissionBridge(): boolean {
    return Boolean(bridge.listBotItemsDetailed || bridge.listBotItems)
  }

  function findLiveSandbox(id: string | null | undefined): Sandbox | undefined {
    if (!id) return undefined
    return liveSandboxes.find((s) => s.id === id && isLiveMissionSandbox(s))
  }

  function reconcileLiveSandboxIds(manualState: State): void {
    if (liveSandboxes.length === 0) return
    const manualIds = new Set(manualState.sandboxes.map((s) => s.id))
    const taken = new Set<string>(manualIds)
    for (let i = 0; i < liveSandboxes.length; i += 1) {
      const live = liveSandboxes[i]
      if (!taken.has(live.id)) {
        taken.add(live.id)
        continue
      }
      const oldId = live.id
      const newId = resolveLiveMirrorSandboxId(
        live.liveMission?.itemNumber ?? i,
        live.liveMission?.itemUid,
        taken
      )
      taken.add(newId)
      liveSandboxes[i] = { ...live, id: newId }
      if (activeLiveSandboxId === oldId) {
        activeLiveSandboxId = newId
      }
    }
  }

  function matchesActiveLiveSandbox(live: Sandbox): boolean {
    if (!activeLiveSandboxId || live.id !== activeLiveSandboxId) return false
    if (activeLiveSandboxUid && live.liveMission?.itemUid?.trim() !== activeLiveSandboxUid) {
      return false
    }
    return true
  }

  function findVerifiedActiveLiveSandbox(): Sandbox | undefined {
    if (!activeLiveSandboxId) return undefined
    return liveSandboxes.find((s) => matchesActiveLiveSandbox(s))
  }

  function setActiveLiveSelection(target: Sandbox, removed = false): void {
    const itemNum = target.liveMission?.itemNumber ?? null
    const explicitUid = target.liveMission?.itemUid?.trim() || null
    const hasConflict =
      conflictedIdentityBySandboxId.has(target.id) ||
      (itemNum !== null && conflictedIdentityByItemNumber.has(itemNum))
    const unverifiedUid =
      !explicitUid && !hasConflict && itemNum !== null
        ? unverifiedDowngradeUidBySandboxId.get(target.id) ||
          (activeLiveSandboxItemNumber === itemNum && activeLiveSandboxUid
            ? activeLiveSandboxUid
            : undefined) ||
          knownLiveUidByItemNumber.get(itemNum) ||
          null
        : null
    activeLiveSandboxId = target.id
    activeLiveSandboxItemNumber = itemNum
    if (explicitUid) {
      activeLiveSandboxUid = explicitUid
      if (itemNum !== null && !hasConflict) knownLiveUidByItemNumber.set(itemNum, explicitUid)
      unverifiedDowngradeUidBySandboxId.delete(target.id)
      activeLiveTargetRemoved = removed
    } else if (hasConflict) {
      activeLiveSandboxUid = null
      unverifiedDowngradeUidBySandboxId.delete(target.id)
      activeLiveTargetRemoved = true
    } else if (unverifiedUid) {
      activeLiveSandboxUid = unverifiedUid
      unverifiedDowngradeUidBySandboxId.set(target.id, unverifiedUid)
      activeLiveTargetRemoved = true
    } else {
      activeLiveSandboxUid = null
      activeLiveTargetRemoved = removed
    }
    manualSelectionPinned = false
    liveSelectionEpoch += 1
  }

  function clearActiveLiveSelection(expectedEpoch?: number): void {
    if (expectedEpoch !== undefined && liveSelectionEpoch !== expectedEpoch) {
      return
    }
    activeLiveSandboxId = null
    activeLiveSandboxUid = null
    activeLiveSandboxItemNumber = null
    activeLiveTargetRemoved = false
    manualSelectionPinned = true
    liveSelectionEpoch += 1
  }

  function resolveStateActiveId(manualState: State): string | null {
    reconcileLiveSandboxIds(manualState)
    const activeLive = findVerifiedActiveLiveSandbox()
    if (activeLive) {
      return activeLive.id
    }
    if (liveSandboxes.length === 0) return manualState.activeSandboxId
    if (!manualSelectionPinned) {
      return liveSandboxes[0].id
    }
    return manualState.activeSandboxId
  }

  function resolveCommandActiveId(manualState: State): string | null {
    reconcileLiveSandboxIds(manualState)
    if (activeLiveSandboxId) {
      return activeLiveSandboxId
    }
    if (liveSandboxes.length === 0) return manualState.activeSandboxId
    if (!manualSelectionPinned) {
      return liveSandboxes[0].id
    }
    return manualState.activeSandboxId
  }

  function assertNotLiveMission(
    sandboxId: string | null | undefined,
    manualState?: State,
    options?: { allowRemovedActiveLiveGuard?: boolean }
  ) {
    if (manualState) reconcileLiveSandboxIds(manualState)
    const live = findLiveSandbox(sandboxId)
    const manual = manualState?.sandboxes.find((s) => s.id === sandboxId)
    const isProtectedActiveLive = Boolean(
      options?.allowRemovedActiveLiveGuard &&
      activeLiveSandboxId &&
      sandboxId === activeLiveSandboxId &&
      (activeLiveTargetRemoved || !liveSandboxes.some((s) => matchesActiveLiveSandbox(s)))
    )
    check(
      !live && !isProtectedActiveLive && !isLiveMissionSandbox(manual),
      '当前为实时同步任务（只读镜像），请先点击「另存为可编辑沙盘」后再进行修改。',
      COGNIVEIN_ERROR_CODES.READONLY_LIVE_MISSION
    )
  }

  function findLiveOrManualSandbox(state: State, id: string | null): Sandbox {
    reconcileLiveSandboxIds(state)
    const live = findLiveSandbox(id)
    if (live) return live
    return findSandbox(state, id)
  }

  function mergeStateWithLive(manualState: State): State {
    reconcileLiveSandboxIds(manualState)
    if (liveSandboxes.length === 0) return manualState
    const resolvedActiveId = resolveStateActiveId(manualState)
    return {
      activeSandboxId: resolvedActiveId,
      sandboxes: [...liveSandboxes.map((s) => structuredClone(s)), ...manualState.sandboxes],
      updatedAt: Math.max(manualState.updatedAt, liveSyncMeta.lastSyncedAt ?? 0)
    }
  }
  const settings = async () => {
    const options = await loft.settings.get()
    const rawStrict = typeof options.gateStrictTools === 'string' ? options.gateStrictTools : ''
    const gateStrictTools = rawStrict
      .split(',')
      .map((s) => s.trim().toLowerCase())
      .filter(Boolean)
    return {
      mainBot: typeof options.defaultMainBot === 'string' ? options.defaultMainBot.trim() : 'neon4',
      mode:
        options.defaultDispatchMode === 'question' ? ('question' as const) : ('handoff' as const),
      archiveDir:
        (typeof options.archiveDir === 'string' && options.archiveDir.trim()) || defaultDirectory,
      autoWrite: options.autoWriteArchiveFile !== false,
      oxlintPath: typeof options.oxlintPath === 'string' ? options.oxlintPath.trim() : '',
      gateStrictTools
    }
  }

  let announced = false
  let lastStatusBarKey = ''
  let lastAnnouncedPanelDigest = ''
  function computeLiveContentDigest(): string {
    const stableLive = liveSandboxes.map((s) =>
      s.liveMission ? { ...s, liveMission: { ...s.liveMission, syncedAt: 0 } } : s
    )
    return JSON.stringify({
      sandboxes: stableLive,
      activeLiveSandboxId,
      activeLiveSandboxUid,
      activeLiveTargetRemoved,
      activeMissionsCount: liveSyncMeta.activeMissionsCount,
      runningWorkersCount: liveSyncMeta.runningWorkersCount,
      needsYouCount: liveSyncMeta.needsYouCount,
      error: liveSyncMeta.error ?? '',
      truncated: liveSyncMeta.truncated === true,
      worktreesTruncated: liveSyncMeta.worktreesTruncated === true
    })
  }
  async function announce(
    state: State,
    opts?: { forceStatusBar?: boolean; forcePanelPost?: boolean }
  ) {
    const baseCounts = counts(state)
    const update: Updated = {
      ...baseCounts,
      activeMissionsCount: liveSyncMeta.activeMissionsCount,
      runningWorkersCount: liveSyncMeta.runningWorkersCount,
      needsYouCount: liveSyncMeta.needsYouCount,
      lastSyncedAt: liveSyncMeta.lastSyncedAt
    }
    const halted = update.haltedBranches ?? 0
    const failed = update.gateFailedBranches ?? 0
    let statusText: string
    let tone: 'accent' | 'warning' | 'danger'
    let tooltip: string
    if (liveSyncMeta.activeMissionsCount > 0) {
      if (liveSyncMeta.needsYouCount > 0) {
        statusText = `智脉 · ${liveSyncMeta.activeMissionsCount} 任务 · ${liveSyncMeta.needsYouCount} 待拍板`
        tone = 'warning'
      } else if (liveSyncMeta.runningWorkersCount > 0) {
        statusText = `智脉 · ${liveSyncMeta.activeMissionsCount} 任务 · ${liveSyncMeta.runningWorkersCount} 运行中`
        tone = 'accent'
      } else {
        statusText = `智脉 · ${liveSyncMeta.activeMissionsCount} 任务`
        tone = 'accent'
      }
      tooltip = `智脉实时任务 · ${liveSyncMeta.activeMissionsCount} 活跃任务 · ${liveSyncMeta.runningWorkersCount} 运行中 · ${liveSyncMeta.needsYouCount} 待拍板，点击打开可视化沙盘`
    } else {
      statusText = halted > 0 ? `智脉 · ${update.activeBranches} 分叉 · ${halted} 熔断` : '智脉'
      tone = halted > 0 ? 'danger' : failed > 0 ? 'warning' : 'accent'
      tooltip = `智脉 · ${update.archivedCount} 个沙盘已归档 · ${failed} 项门禁失败 · ${halted} 项熔断，点击打开可视化沙盘`
    }
    const statusBarKey = `${statusText}\0${tone}\0${tooltip}`
    const effectiveActiveId = resolveStateActiveId(state) ?? ''
    const panelDigest = `${state.updatedAt}\0${state.activeSandboxId ?? ''}\0${effectiveActiveId}\0${manualSelectionPinned ? '1' : '0'}\0${JSON.stringify(baseCounts)}\0${computeLiveContentDigest()}`
    try {
      if (!announced || opts?.forcePanelPost || panelDigest !== lastAnnouncedPanelDigest) {
        loft.panels.post('cognivein.updated', update)
        lastAnnouncedPanelDigest = panelDigest
        announced = true
      }
      if (opts?.forceStatusBar || statusBarKey !== lastStatusBarKey) {
        await loft.host.call('statusBar.update', {
          id: 'status',
          text: statusText,
          tone,
          tooltip
        })
        lastStatusBarKey = statusBarKey
      }
    } catch (e) {
      logError(e)
    }
  }

  // Single writer per worker. Re-read on every turn and check the preimage again
  // after any awaited I/O. A failed operation must never poison later requests.
  let lastMigrationSkippedDueToQuota = false
  let pending = Promise.resolve()
  function run<T>(
    task: (state: State, save: Save, reloadLatestStore: ReloadLatestStore) => T | Promise<T>,
    signal?: AbortSignal
  ): Promise<T> {
    const next = pending.then(async () => {
      signal?.throwIfAborted()
      let prior: unknown = await loft.storage.get(STORE_KEY)
      if (prior !== null) validateStore(prior)
      let state = prior?.sandboxes.length
        ? structuredClone(prior)
        : welcome((await settings()).mainBot)
      let migrated = false
      let migrationSkipped = false
      for (let i = 0; i < state.sandboxes.length; i++) {
        const nextSandbox = migrateLegacyStarterSandbox(state.sandboxes[i])
        if (nextSandbox !== state.sandboxes[i]) {
          state.sandboxes[i] = nextSandbox
          migrated = true
        }
      }
      // Guard against exceeding the 256 KiB single-key storage quota using the EXACT final serialized
      // payload (including the bumped updatedAt timestamp that save() will write).
      if (migrated && prior?.sandboxes.length) {
        const projectedUpdatedAt = Math.max(Date.now(), state.updatedAt + 1)
        const migratedBytes = serializedStoreBytes(state, projectedUpdatedAt)
        if (migratedBytes > STORAGE_QUOTA_BYTES) {
          state = structuredClone(prior)
          migrated = false
          migrationSkipped = true
        }
      }
      lastMigrationSkippedDueToQuota = migrationSkipped
      const reloadLatestStore: ReloadLatestStore = async () => {
        const current = await loft.storage.get(STORE_KEY)
        if (current !== null) validateStore(current)
        return {
          current: current ? structuredClone(current) : null,
          matchesPrior: same(current, prior)
        }
      }
      async function save(beforeCommit?: () => Promise<void>) {
        if (same(prior, state)) return
        validateStore(state)
        const current = await loft.storage.get(STORE_KEY)
        check(same(current, prior), '存储已被修改，请刷新后重试', 'conflict')
        if (beforeCommit) {
          await beforeCommit()
        }
        const nextUpdatedAt = Math.max(Date.now(), state.updatedAt + 1)
        const encoded = JSON.stringify({ ...state, updatedAt: nextUpdatedAt })
        check(
          utf8Bytes(encoded) <= STORAGE_QUOTA_BYTES,
          '沙盘存储超过宿主单键上限 256 KiB，请缩短内容。原有数据已保留。',
          'too_large'
        )
        const snapshot: JsonValue = JSON.parse(encoded)
        await loft.storage.set(STORE_KEY, snapshot)
        state.updatedAt = nextUpdatedAt
        prior = snapshot
        await announce(state)
      }
      if (!prior?.sandboxes.length || migrated) await save()
      signal?.throwIfAborted()
      const result = await task(state, save, reloadLatestStore)
      await save()
      return result
    })
    pending = next.then(
      () => {},
      () => {}
    )
    return next
  }

  let cached: BotInfo[] | undefined
  let validUntil = 0
  let liveBotsValidUntil = 0
  let botListInFlight: Promise<BotInfo[]> | null = null
  async function fetchAllBots(
    refresh = false,
    ttlMode: 'roster' | 'live' = 'roster'
  ): Promise<BotInfo[]> {
    const expiry = ttlMode === 'live' ? liveBotsValidUntil : validUntil
    if (!refresh && cached && Date.now() < expiry) {
      return structuredClone(cached)
    }
    if (botListInFlight) {
      return structuredClone(await botListInFlight)
    }
    botListInFlight = bridge
      .list()
      .then((res) => {
        const now = Date.now()
        cached = res
        validUntil = now + 30_000
        liveBotsValidUntil = now + LIVE_BOT_LIST_TTL_MS
        return res
      })
      .finally(() => {
        botListInFlight = null
      })
    return structuredClone(await botListInFlight)
  }

  async function list(refresh = false): Promise<Output<'cognivein.bots.list'>> {
    try {
      const bots = await fetchAllBots(refresh)
      return { bots, source: 'live-cli' }
    } catch (e) {
      return { bots: structuredClone(cached ?? []), source: 'fallback', error: errorText(e) }
    }
  }

  function fastList(timeoutMs = 1500): Promise<Output<'cognivein.bots.list'>> {
    const pendingList = list()
    return new Promise((resolveList) => {
      let settled = false
      const timer = setTimeout(() => {
        if (settled) return
        settled = true
        resolveList({ bots: structuredClone(cached ?? []), source: 'fallback' })
      }, timeoutMs)
      pendingList.then(
        (res) => {
          if (settled) return
          settled = true
          clearTimeout(timer)
          resolveList(res)
        },
        () => {
          if (settled) return
          settled = true
          clearTimeout(timer)
          resolveList({ bots: structuredClone(cached ?? []), source: 'fallback' })
        }
      )
    })
  }

  async function workspace() {
    const context = await loft.host.call('workspace.readContext')
    if (!context) return null
    const { workspaceId, displayName, branch } = context
    return { ...(workspaceId && { workspaceId }), displayName, branch }
  }

  async function activeLocalWorkspace() {
    try {
      const id = (await workspace())?.workspaceId
      if (!id) return null
      const target = (await loft.host.call('workspace.list')).workspaces.find((w) => w.id === id)
      return target &&
        (!target.hostId || target.hostId === 'local') &&
        isAbsolute(target.path) &&
        !/^[\\/]{2}wsl[.$]/i.test(target.path)
        ? target
        : null
    } catch {
      return null
    }
  }

  async function resolveGateTargetPath(branch: BranchNode, explicit?: string) {
    const candidate =
      explicit?.trim() || branch.workspacePath?.trim() || (await activeLocalWorkspace())?.path
    check(
      candidate,
      '未找到可运行 0-Token 门禁的本地仓库路径，请先聚焦本地工作区或传入 targetPath',
      COGNIVEIN_ERROR_CODES.GATE_TARGET_MISSING
    )
    return candidate
  }

  const workerFileBaselines = new Map<string, PersistedFileSnapshotBaseline>()

  async function loadFileBaseline(
    sandboxId: string,
    file: string
  ): Promise<PersistedFileSnapshotBaseline | undefined> {
    const canonFile = canonicalFilePath(file)
    const cached = workerFileBaselines.get(sandboxId)
    if (cached && (!cached.filePath || cached.filePath === canonFile)) {
      return structuredClone(cached)
    }
    const metaStore = await loadGateMetaStore()
    const persisted = metaStore.fileBaselines?.[sandboxId]
    if (persisted && persisted.sandboxId === sandboxId) {
      if (!persisted.filePath || canonicalFilePath(persisted.filePath) === canonFile) {
        workerFileBaselines.set(sandboxId, structuredClone(persisted))
        return structuredClone(persisted)
      }
    }
    return undefined
  }

  async function persistFileBaseline(
    baseline: PersistedFileSnapshotBaseline,
    activeSandboxIds?: Set<string>
  ): Promise<void> {
    workerFileBaselines.set(baseline.sandboxId, structuredClone(baseline))
    if (workerFileBaselines.size > MAX_FILE_BASELINES * 2) {
      const oldest = workerFileBaselines.keys().next().value
      if (oldest) workerFileBaselines.delete(oldest)
    }
    const metaStore = await loadGateMetaStore()
    metaStore.fileBaselines ??= {}
    let prunedDeleted = false
    if (activeSandboxIds) {
      for (const existingId of Object.keys(metaStore.fileBaselines)) {
        if (!activeSandboxIds.has(existingId) && existingId !== baseline.sandboxId) {
          delete metaStore.fileBaselines[existingId]
          workerFileBaselines.delete(existingId)
          prunedDeleted = true
        }
      }
    }
    const existing = metaStore.fileBaselines[baseline.sandboxId]
    if (!prunedDeleted && sameFileBaselineContent(existing, baseline)) {
      return
    }
    metaStore.fileBaselines[baseline.sandboxId] = structuredClone(baseline)
    await saveGateMetaStore(metaStore, undefined, baseline.sandboxId)
  }

  async function syncBoundSnapshot(s: Sandbox, hostBeforeOp?: Sandbox, state?: State) {
    if (!s.filePath || !isAbsolute(s.filePath)) return
    try {
      const local = await activeLocalWorkspace()
      if (!local) return
      const dir = resolve(local.path)
      const resolved = resolve(s.filePath)
      if (dirname(resolved) !== dir) return
      const stem = resolveSnapshotStem(s, dir, true)
      const render = (path: string) =>
        JSON.stringify(s.status === 'active' ? { ...s, filePath: path } : s, null, 2) + '\n'
      if (write === writeSnapshot) {
        const persistedBaseline = await loadFileBaseline(s.id, resolved)
        let writtenInfo: Parameters<NonNullable<WriteSnapshotOptions['onWritten']>>[0] | undefined
        await writeSnapshot(dir, stem, '.cognivein.json', render, undefined, {
          baseline: persistedBaseline,
          hostBeforeOp,
          onWritten: (info) => {
            writtenInfo = info
          }
        })
        if (writtenInfo) {
          const activeIds = state ? new Set(state.sandboxes.map((item) => item.id)) : undefined
          await persistFileBaseline(
            buildCompactSandboxBaseline(
              writtenInfo.file,
              writtenInfo.hostDoc,
              writtenInfo.diskHash,
              writtenInfo.diskEqualsHost
            ),
            activeIds
          )
        }
      } else {
        await write(dir, stem, '.cognivein.json', render)
      }
    } catch (e) {
      logError(e)
    }
  }

  async function open(state: State, s: Sandbox): Promise<Output<'cognivein.sandbox.openInEditor'>> {
    let filePath: string | undefined
    try {
      const isLive = isLiveMissionSandbox(s)
      const local = await activeLocalWorkspace()
      const workspaceDir = local ? resolve(local.path) : (await settings()).archiveDir
      const liveStem = `cognivein-${s.id.replace(/[^a-zA-Z0-9_.~-]/g, '_')}`
      const liveLocation: LiveMirrorLocation =
        isLive && local
          ? await resolveLiveMirrorLocation(workspaceDir, `${liveStem}.cognivein.json`)
          : { kind: 'workspace', dir: workspaceDir }
      const dir = liveLocation.dir
      let docToWrite = s
      if (isLive && s.liveMission && !s.liveMission.itemUid?.trim()) {
        const itemNum = s.liveMission.itemNumber
        let hasConflictingLegacyIdentity =
          conflictedIdentityBySandboxId.has(s.id) || conflictedIdentityByItemNumber.has(itemNum)
        let priorKnownUid: string | undefined
        if (!hasConflictingLegacyIdentity && local) {
          const legacyScan = await inspectLegacyRootLiveUid(workspaceDir, null, liveStem, itemNum)
          if (legacyScan.kind === 'conflict') {
            hasConflictingLegacyIdentity = true
          } else if (legacyScan.kind === 'unique') {
            priorKnownUid = legacyScan.uid
          }
        }
        if (!hasConflictingLegacyIdentity) {
          const memUid =
            unverifiedDowngradeUidBySandboxId.get(s.id) ||
            (activeLiveSandboxItemNumber === itemNum && activeLiveSandboxUid
              ? activeLiveSandboxUid
              : undefined) ||
            knownLiveUidByItemNumber.get(itemNum)
          if (memUid && priorKnownUid && memUid !== priorKnownUid) {
            hasConflictingLegacyIdentity = true
            priorKnownUid = undefined
          } else {
            priorKnownUid = priorKnownUid || memUid
          }
        }
        if (hasConflictingLegacyIdentity) {
          conflictedIdentityBySandboxId.add(s.id)
          conflictedIdentityByItemNumber.add(itemNum)
          unverifiedDowngradeUidBySandboxId.delete(s.id)
          knownLiveUidByItemNumber.delete(itemNum)
          if (activeLiveSandboxItemNumber === itemNum) {
            activeLiveSandboxUid = null
            activeLiveTargetRemoved = true
          }
          const nextMeta = {
            ...s.liveMission,
            identityUnverified: true,
            identityConflict: true
          }
          delete nextMeta.unverifiedExpectedUid
          docToWrite = {
            ...s,
            liveMission: nextMeta
          }
        } else if (priorKnownUid) {
          knownLiveUidByItemNumber.set(itemNum, priorKnownUid)
          unverifiedDowngradeUidBySandboxId.set(s.id, priorKnownUid)
          if (activeLiveSandboxId === s.id && !activeLiveSandboxUid) {
            activeLiveSandboxUid = priorKnownUid
            activeLiveTargetRemoved = true
          }
          docToWrite = {
            ...s,
            liveMission: {
              ...s.liveMission,
              identityUnverified: true,
              unverifiedExpectedUid: priorKnownUid
            }
          }
        }
      }
      const stem = isLive ? liveStem : resolveSnapshotStem(s, dir, Boolean(local))
      const render = (path: string) =>
        JSON.stringify(
          !isLive && docToWrite.status === 'active'
            ? { ...docToWrite, filePath: path }
            : docToWrite,
          null,
          2
        ) + '\n'
      let writtenInfo: Parameters<NonNullable<WriteSnapshotOptions['onWritten']>>[0] | undefined
      let fellBackToSafeExternalReason: string | undefined
      if (write === writeSnapshot) {
        const targetFile = join(dir, `${stem}.cognivein.json`)
        const persistedBaseline =
          local && !isLive ? await loadFileBaseline(s.id, targetFile) : undefined
        const gitWorktreeGuard =
          isLive && liveLocation.kind === 'workspace' ? liveLocation.gitWorktreeGuard : undefined
        const hadCandidateDirBefore = gitWorktreeGuard ? existsSync(dir) : true
        const liveWriteOpts: WriteSnapshotOptions = {
          baseline: persistedBaseline,
          overwriteLiveMirror: isLive,
          ...(gitWorktreeGuard
            ? {
                verifyCandidatePath: (candidateFile: string) =>
                  isGitCandidateSafeForLiveMirror(gitWorktreeGuard.gitRoot, candidateFile)
              }
            : {}),
          onSkippedLiveUid:
            isLive && s.liveMission && !s.liveMission.itemUid?.trim()
              ? (skippedUid) => {
                  const itemNum = s.liveMission!.itemNumber
                  if (
                    conflictedIdentityBySandboxId.has(s.id) ||
                    conflictedIdentityByItemNumber.has(itemNum)
                  ) {
                    return
                  }
                  const existingTracked =
                    unverifiedDowngradeUidBySandboxId.get(s.id) ||
                    knownLiveUidByItemNumber.get(itemNum)
                  if (existingTracked && existingTracked !== skippedUid) {
                    conflictedIdentityBySandboxId.add(s.id)
                    conflictedIdentityByItemNumber.add(itemNum)
                    unverifiedDowngradeUidBySandboxId.delete(s.id)
                    knownLiveUidByItemNumber.delete(itemNum)
                    if (activeLiveSandboxItemNumber === itemNum) {
                      activeLiveSandboxUid = null
                      activeLiveTargetRemoved = true
                    }
                    return
                  }
                  unverifiedDowngradeUidBySandboxId.set(s.id, skippedUid)
                  knownLiveUidByItemNumber.set(itemNum, skippedUid)
                }
              : undefined,
          onSkippedLiveIdentityConflict:
            isLive && s.liveMission && !s.liveMission.itemUid?.trim()
              ? () => {
                  const itemNum = s.liveMission!.itemNumber
                  conflictedIdentityBySandboxId.add(s.id)
                  conflictedIdentityByItemNumber.add(itemNum)
                  unverifiedDowngradeUidBySandboxId.delete(s.id)
                  knownLiveUidByItemNumber.delete(itemNum)
                  if (activeLiveSandboxItemNumber === itemNum) {
                    activeLiveSandboxUid = null
                    activeLiveTargetRemoved = true
                  }
                }
              : undefined,
          onWritten: (info) => {
            writtenInfo = info
          }
        }
        try {
          filePath = await writeSnapshot(
            dir,
            stem,
            '.cognivein.json',
            render,
            undefined,
            liveWriteOpts
          )
        } catch (writeErr) {
          const errCode = (writeErr as { code?: string }).code
          if (gitWorktreeGuard && errCode === 'LIVE_MIRROR_GIT_UNSAFE') {
            await gitWorktreeGuard.rollbackExclude?.()
            if (!hadCandidateDirBefore) {
              await rmdir(dir).catch(() => {})
            }
            const safeDir = buildSafeExternalLiveMirrorDir(workspaceDir)
            filePath = await writeSnapshot(safeDir, stem, '.cognivein.json', render, undefined, {
              overwriteLiveMirror: true,
              onSkippedLiveUid: liveWriteOpts.onSkippedLiveUid,
              onSkippedLiveIdentityConflict: liveWriteOpts.onSkippedLiveIdentityConflict
            })
            fellBackToSafeExternalReason =
              '当前仓库的工作区候选路径已被 Git 跟踪或未被忽略，为避免污染 Git 工作树，已将只读镜像保存至安全临时目录'
          } else {
            throw writeErr
          }
        }
      } else {
        filePath = await write(dir, stem, '.cognivein.json', render)
      }
      if (!local)
        return {
          opened: false,
          filePath,
          error: '请先聚焦本地工作区，已在归档目录保存沙盘副本',
          migrationSkippedDueToQuota: lastMigrationSkippedDueToQuota
        }
      if (fellBackToSafeExternalReason) {
        return {
          opened: false,
          filePath,
          error: fellBackToSafeExternalReason,
          migrationSkippedDueToQuota: lastMigrationSkippedDueToQuota
        }
      }
      if (liveLocation.kind === 'safe_external') {
        return {
          opened: false,
          filePath,
          error: liveLocation.reason,
          migrationSkippedDueToQuota: lastMigrationSkippedDueToQuota
        }
      }
      await loft.host.call('editor.open', {
        workspaceId: local.id,
        path: relative(workspaceDir, filePath)
      })
      if (!isLive && s.status === 'active' && s.filePath !== filePath) {
        const probe = structuredClone(state)
        const probeSb = probe.sandboxes.find((item) => item.id === s.id)
        if (probeSb) probeSb.filePath = filePath
        const nextUpdatedAt = Math.max(Date.now(), probe.updatedAt + 1)
        if (serializedStoreBytes(probe, nextUpdatedAt) <= STORAGE_QUOTA_BYTES) {
          s.filePath = filePath
        }
      }
      if (!isLive && writtenInfo) {
        try {
          await persistFileBaseline(
            buildCompactSandboxBaseline(
              writtenInfo.file,
              writtenInfo.hostDoc,
              writtenInfo.diskHash,
              writtenInfo.diskEqualsHost
            ),
            new Set(state.sandboxes.map((item) => item.id))
          )
        } catch (baselineErr) {
          logError(baselineErr)
        }
      }
      return { opened: true, filePath, migrationSkippedDueToQuota: lastMigrationSkippedDueToQuota }
    } catch (e) {
      return {
        opened: false,
        ...(filePath && { filePath }),
        error: errorText(e),
        migrationSkippedDueToQuota: lastMigrationSkippedDueToQuota
      }
    }
  }

  async function archive(state: State, input: Input<'cognivein.sandbox.archive'>) {
    const sandbox = findSandbox(state, input.sandboxId)
    const options = await settings()
    archiveSandbox(sandbox, input)
    const markdown = exportMarkdown(sandbox)
    let filePath: string | undefined
    if (input.writeFile ?? options.autoWrite) {
      try {
        filePath = await write(options.archiveDir, `cognivein-${sandbox.id}`, '.md', () => markdown)
        sandbox.archive!.markdownPath = filePath
      } catch (e) {
        logError(e)
        await loft.host
          .call('notifications.show', {
            title: '智脉 · 归档文件写入失败',
            body: `请手动导出 Markdown。${errorText(e)}`
          })
          .catch(logError)
      }
    }
    return { sandbox, state: mergeStateWithLive(state), markdown, ...(filePath && { filePath }) }
  }

  // A transport success followed by a storage failure is not a failed send.
  // Reuse the receipt for this branch until the worker commits it.
  const receipts = new Map<
    string,
    {
      brief: string
      bot: string
      dispatch: NonNullable<BranchNode['dispatch']>
    }
  >()
  async function dispatch(
    state: State,
    sandbox: Sandbox,
    branch: BranchNode,
    save: Save,
    mode?: DispatchMode,
    customBrief?: string
  ): Promise<Output<'cognivein.branch.dispatch'>> {
    editable(sandbox, branch)
    if (branch.strikeState) {
      ;(await loadGateModule()).assertRepairAllowed(branch.strikeState)
    }
    if (branch.strikeState?.phase === 'strike_2_escalate') {
      check(
        false,
        '当前分叉已进入 Strike-2 升级阶段，禁止向作者派发普通会话；请使用 strike2_cold_escalate 派发给独立救援 Bot',
        COGNIVEIN_ERROR_CODES.CONFLICT
      )
    }
    const key = `${sandbox.id}/${branch.id}`
    if (branch.dispatch) {
      receipts.delete(key)
      return { sandbox, branch, dispatched: true }
    }
    mode ??= (await settings()).mode
    check(mode === 'handoff' || mode === 'question', '派发模式无效')
    if (customBrief?.trim() && customBrief.trim() !== branch.contextBrief) {
      branch.contextBrief = customBrief.trim()
      tick(sandbox, branch)
    }
    const previous = receipts.get(key)
    if (previous) {
      check(
        previous.brief === branch.contextBrief && previous.bot === branch.assigneeBot,
        '已派发但尚未保存回执，请核对原分叉后重试',
        'conflict'
      )
      branch.dispatch = previous.dispatch
    } else {
      // Prune any receipt whose branch already has a persisted dispatch in current store.
      for (const sItem of state.sandboxes) {
        for (const bItem of sItem.branches) {
          if (bItem.dispatch) {
            receipts.delete(`${sItem.id}/${bItem.id}`)
          }
        }
      }
      if (receipts.size >= MAX_RECEIPTS) {
        check(
          false,
          '未落盘派发回执缓存已满（64 条），请先释放存储空间或重试已有分叉后再发起新派发',
          'UNSETTLED_RECEIPTS_LIMIT'
        )
      }
      await save() // A failed CLI call must leave an editable, retryable draft.
      const subject = `智脉 [${crypto.randomUUID().slice(0, 12)}] ${branch.title.replace(/\s+/g, ' ').slice(0, 50)}`
      try {
        const receipt = await bridge.send({
          botName: branch.assigneeBot,
          chatId: 'new',
          mode,
          subject,
          body: branch.contextBrief
        })
        branch.dispatch = { ...receipt, mode, chatTitle: subject, dispatchedAt: Date.now() }
        receipts.set(key, {
          brief: branch.contextBrief,
          bot: branch.assigneeBot,
          dispatch: branch.dispatch
        })
      } catch (e) {
        return { sandbox, branch, dispatched: false, dispatchError: errorText(e) }
      }
    }
    branch.status = 'discussing'
    // First author dispatch invalidates any pre-existing auditBrief generated prior to author dispatch
    // (which lacked authorDispatchId) AND clears stale cached blind-verify receipts for that old brief!
    const hadPreDispatchBrief = Boolean(branch.auditBrief)
    if (hadPreDispatchBrief) {
      delete branch.auditBrief
    }
    recordWorkMilestone(sandbox, branch, {
      kind: 'note',
      status: 'done',
      title: `派发独立会话给 @${branch.assigneeBot}`,
      detail: `模式：${mode}，已携带前情提要建立分支深聊`,
      evidence: branch.dispatch.chatTitle || branch.dispatch.messageId,
      actor: '智脉'
    })
    tick(sandbox, branch)
    await save()
    receipts.delete(key)
    if (hadPreDispatchBrief) {
      await invalidateBranchAuditAndVerifyOps(key)
    }
    if (branch.dispatch.messageId?.trim()) {
      await recordTrustedAuthorDispatch(key, {
        bot: branch.assigneeBot,
        messageId: branch.dispatch.messageId.trim(),
        ...(branch.dispatch.chatId ? { chatId: branch.dispatch.chatId } : {}),
        issuedAt: branch.dispatch.dispatchedAt
      })
    }
    return { sandbox, branch, dispatched: true }
  }

  async function syncReply(
    sandbox: Sandbox,
    branch: BranchNode
  ): Promise<Output<'cognivein.branch.syncReply'>> {
    editable(sandbox, branch)
    const dispatch = branch.dispatch
    try {
      check(dispatch, '分叉尚未派发')
      const chats = await bridge.chats(branch.assigneeBot)
      const matches = chats.filter((chat) =>
        dispatch.chatId
          ? chat.chatId === dispatch.chatId
          : dispatch.chatTitle && chat.title === dispatch.chatTitle
      )
      check(matches.length === 1, '找不到唯一的分叉聊天，请核实派发信息')
      const chat = matches[0]
      let newReplyAdded = false
      const askText = chat.lastAsk?.trim()
      if (
        askText &&
        askText !== dispatch.chatTitle &&
        askText !== chat.title &&
        !branch.replies.some((r) => r.content.trim() === askText)
      ) {
        if (addReply(sandbox, branch, '我', askText, 'bot-cli', 'owner')) {
          newReplyAdded = true
        }
      }
      if (chat.lastReply?.trim()) {
        if (addReply(sandbox, branch, branch.assigneeBot, chat.lastReply, 'bot-cli', 'bot')) {
          newReplyAdded = true
          recordWorkMilestone(sandbox, branch, {
            kind: 'note',
            status: 'done',
            title: `同步 @${branch.assigneeBot} 最新分支回复`,
            detail: chat.lastReply.replace(/\s+/g, ' ').trim().slice(0, 120),
            evidence: chat.chatId,
            actor: branch.assigneeBot
          })
        }
      }
      if (typeof bridge.items === 'function') {
        const items = await bridge.items(branch.assigneeBot).catch(() => [])
        const topic = branch.title.trim().toLowerCase()
        const linked = items.filter(
          (item) =>
            (item.chatId && item.chatId === chat.chatId) ||
            (topic.length >= 4 && item.title.toLowerCase().includes(topic))
        )
        for (const item of linked.slice(0, 3)) {
          const marker = `item:${item.id}`
          const mappedStatus = /done|closed|complete/i.test(item.status)
            ? 'done'
            : /block|need/i.test(item.status)
              ? 'blocked'
              : 'in_progress'
          const existing = branch.workLog?.find((w) => w.evidence === marker)
          if (existing) {
            if (
              existing.status !== mappedStatus ||
              (item.summary && existing.detail !== item.summary)
            ) {
              existing.status = mappedStatus
              if (item.summary) existing.detail = item.summary
              existing.timestamp = tick(sandbox, branch)
            }
          } else {
            recordWorkMilestone(sandbox, branch, {
              kind: 'research',
              status: mappedStatus,
              title: `[${item.status}] ${item.title}`,
              detail: item.summary,
              evidence: marker,
              actor: branch.assigneeBot
            })
          }
        }
      }
      dispatch.chatId = chat.chatId
      dispatch.chatTitle = chat.title
      dispatch.lastSyncedAt = tick(sandbox, branch)
      return { sandbox, branch, newReplyAdded }
    } catch (e) {
      return { sandbox, branch, newReplyAdded: false, error: errorText(e) }
    }
  }

  async function sendFollowup(
    sandbox: Sandbox,
    branch: BranchNode,
    input: Input<'cognivein.branch.sendFollowup'>,
    save: Save
  ): Promise<Output<'cognivein.branch.sendFollowup'>> {
    editable(sandbox, branch)
    if (branch.strikeState) {
      ;(await loadGateModule()).assertRepairAllowed(branch.strikeState)
    }
    const content = input.content.trim()
    check(content.length > 0, '追问内容不能为空')
    const shouldSend = input.sendToBot !== false && Boolean(branch.dispatch)
    // Once escalated to Strike-2, disallow sending followup repair prompts into the author's original session
    if (shouldSend && branch.strikeState?.phase === 'strike_2_escalate') {
      check(
        false,
        '当前分叉已进入 Strike-2 升级阶段，禁止向作者原会话发送追问；请使用 strike2_cold_escalate 派发给独立救援 Bot，或设置 sendToBot: false 仅记录人工备注',
        COGNIVEIN_ERROR_CODES.CONFLICT
      )
    }
    addReply(sandbox, branch, '我', content, 'manual', 'owner')
    const reply = branch.replies[branch.replies.length - 1]
    if (!shouldSend) {
      return { sandbox, branch, reply, sent: false }
    }
    await save()
    try {
      const dispatch = branch.dispatch!
      const subject = `智脉追问 · ${branch.title.replace(/\s+/g, ' ').slice(0, 60)}`
      const receipt = await bridge.send({
        botName: branch.assigneeBot,
        ...(dispatch.chatId && { chatId: dispatch.chatId }),
        mode: dispatch.mode,
        subject,
        body: content
      })
      if (receipt.chatId && !dispatch.chatId) dispatch.chatId = receipt.chatId
      dispatch.messageId = receipt.messageId
      // Author's active dispatch changed -> invalidate any prior auditBrief bound to an older authorDispatchId
      if (branch.auditBrief) {
        delete branch.auditBrief
      }
      const branchKey = `${sandbox.id}/${branch.id}`
      await updateGateSnapshotAudit(branchKey, undefined)
      recordWorkMilestone(sandbox, branch, {
        kind: 'note',
        status: 'in_progress',
        title: `分支内追问 @${branch.assigneeBot}`,
        detail: content.replace(/\s+/g, ' ').slice(0, 100),
        evidence: receipt.messageId,
        actor: '我'
      })
      tick(sandbox, branch)
      await save()
      if (receipt.messageId?.trim()) {
        await recordTrustedAuthorDispatch(branchKey, {
          bot: branch.assigneeBot,
          messageId: receipt.messageId.trim(),
          ...(dispatch.chatId ? { chatId: dispatch.chatId } : {}),
          issuedAt: Date.now()
        })
      }
      return { sandbox, branch, reply, sent: true }
    } catch (e) {
      return { sandbox, branch, reply, sent: false, sendError: errorText(e) }
    }
  }

  async function loadGateMetaStore(): Promise<PersistedGateMetaStore> {
    try {
      const raw = await loft.storage.get(GATE_META_KEY)
      return parseGateMetaStore(raw)
    } catch {
      return emptyGateMetaStore()
    }
  }

  async function saveGateMetaStore(
    store: PersistedGateMetaStore,
    protectedBranchKey?: string,
    protectedSandboxId?: string
  ): Promise<void> {
    const pruned = pruneGateMetaStore(store, protectedBranchKey, protectedSandboxId)
    pruned.revision += 1
    await loft.storage.set(GATE_META_KEY, JSON.parse(JSON.stringify(pruned)) as JsonValue)
  }

  async function getGateSnapshot(branchKey: string): Promise<PersistedGateCheckSnapshot | null> {
    const store = await loadGateMetaStore()
    const snap = store.branches[branchKey]
    return snap && snap.version === 2 ? snap : null
  }

  async function deleteGateSnapshot(branchKey: string): Promise<void> {
    const store = await loadGateMetaStore()
    if (!(branchKey in store.branches)) return
    delete store.branches[branchKey]
    await saveGateMetaStore(store)
  }

  async function updateGateSnapshotAudit(
    branchKey: string,
    audit: PersistedTrustedAuditRecord | undefined
  ): Promise<void> {
    const store = await loadGateMetaStore()
    const snap = store.branches[branchKey]
    if (!snap || snap.version !== 2) return
    if (audit === undefined) {
      delete snap.audit
    } else {
      snap.audit = structuredClone(audit)
    }
    await saveGateMetaStore(store, branchKey)
  }

  async function invalidateBranchAuditAndVerifyOps(branchKey: string): Promise<void> {
    const store = await loadGateMetaStore()
    const snap = store.branches[branchKey]
    if (!snap || snap.version !== 2) return
    delete snap.audit
    if (snap.operations) {
      for (const [opKey, op] of Object.entries(snap.operations)) {
        if (op.kind === 'blind_verify') {
          delete snap.operations[opKey]
        }
      }
    }
    await saveGateMetaStore(store, branchKey)
  }

  async function recordTrustedAuthorDispatch(
    branchKey: string,
    entry: PersistedTrustedAuthorDispatch
  ): Promise<void> {
    const store = await loadGateMetaStore()
    store.trustedAuthorDispatches ??= {}
    store.trustedAuthorDispatches[branchKey] = {
      bot: entry.bot.trim(),
      messageId: entry.messageId.trim(),
      ...(entry.chatId ? { chatId: entry.chatId } : {}),
      issuedAt: entry.issuedAt
    }
    await saveGateMetaStore(store, branchKey)
  }

  async function clearTrustedAuthorDispatch(branchKey: string): Promise<void> {
    const store = await loadGateMetaStore()
    if (!store.trustedAuthorDispatches || !(branchKey in store.trustedAuthorDispatches)) return
    delete store.trustedAuthorDispatches[branchKey]
    await saveGateMetaStore(store, branchKey)
  }

  async function recordStrike2RescueBot(branchKey: string, rescueBot: string): Promise<void> {
    const norm = rescueBot.trim().toLowerCase()
    if (!norm) return
    const store = await loadGateMetaStore()
    store.strike2RescueBots ??= {}
    const existing = store.strike2RescueBots[branchKey] ?? []
    if (!existing.includes(norm)) {
      store.strike2RescueBots[branchKey] = [...existing, norm]
      await saveGateMetaStore(store, branchKey)
    }
  }

  function hasValidHostAuthorDispatch(
    metaStore: PersistedGateMetaStore,
    branchKey: string,
    branch: BranchNode
  ): boolean {
    const currentMsgId = branch.dispatch?.messageId?.trim()
    const currentBot = branch.assigneeBot.trim().toLowerCase()
    if (!currentMsgId || !currentBot) return false
    const trusted = metaStore.trustedAuthorDispatches?.[branchKey]
    if (!trusted) return false
    return (
      trusted.bot.trim().toLowerCase() === currentBot && trusted.messageId.trim() === currentMsgId
    )
  }

  function assertHostIssuedAuthorDispatch(
    metaStore: PersistedGateMetaStore,
    branchKey: string,
    branch: BranchNode
  ): void {
    check(
      hasValidHostAuthorDispatch(metaStore, branchKey, branch),
      '缺少宿主签发的作者派发回执（历史导入或欢迎演示回执仅作展示，不可用于盲审派发或签核），请先通过宿主向作者 Bot 派发任务',
      COGNIVEIN_ERROR_CODES.VERIFICATION_UNTRUSTED
    )
  }

  function assertNotStrike2RescueBot(
    metaStore: PersistedGateMetaStore,
    branchKey: string,
    branch: BranchNode,
    verifierBot: string
  ): void {
    const normVerifier = verifierBot.trim().toLowerCase()
    if (!normVerifier) return
    const rescueBots = new Set<string>(metaStore.strike2RescueBots?.[branchKey] ?? [])
    const snap = metaStore.branches[branchKey]
    if (snap?.operations) {
      for (const op of Object.values(snap.operations)) {
        if (op.kind === 'repair' && op.mode === 'strike2_cold_escalate' && op.state === 'sent') {
          rescueBots.add(op.targetBot.trim().toLowerCase())
        }
      }
    }
    for (const ev of branch.strikeState?.history ?? []) {
      const m = /^strike2_cold_escalate\s*->\s*@([^\s(]+)/i.exec(ev.actionTaken ?? '')
      if (m?.[1]) rescueBots.add(m[1].trim().toLowerCase())
    }
    if (rescueBots.has(normVerifier)) {
      check(
        false,
        `禁止自审：@${verifierBot.trim()} 曾在本分叉承担 Strike-2 冷启动救援任务，不可担任独立盲审官`,
        COGNIVEIN_ERROR_CODES.SELF_APPROVAL_BLOCKED
      )
    }
  }

  async function mutateBranchOperation(
    branchKey: string,
    opKey: string,
    updater: (
      snap: PersistedGateCheckSnapshot,
      existing: PersistedOperationRecord | undefined
    ) => PersistedOperationRecord | null
  ): Promise<boolean> {
    const store = await loadGateMetaStore()
    const snap = store.branches[branchKey]
    if (!snap || snap.version !== 2) return false
    snap.operations ??= {}
    const next = updater(snap, snap.operations[opKey])
    if (next === null) {
      delete snap.operations[opKey]
    } else {
      snap.operations[opKey] = next
      snap.operations = trimLedger(snap.operations, MAX_LEDGER_ENTRIES)
    }
    await saveGateMetaStore(store, branchKey)
    return true
  }

  function assertGateSnapshotMatchesPrimary(
    branch: BranchNode,
    snapshot: PersistedGateCheckSnapshot | null,
    errorCode: string
  ): PersistedGateCheckSnapshot {
    check(
      snapshot &&
        snapshot.version === 2 &&
        typeof snapshot.checkId === 'number' &&
        snapshot.checkId > 0 &&
        Boolean(snapshot.diffFingerprint),
      '宿主缺少匹配的受检门禁快照（可能来自旧版存储或未完成写入），请先重新运行 0-Token 门禁',
      errorCode
    )
    check(
      Boolean(branch.gateReport),
      '当前分叉缺少已持久化的 0-Token 门禁报告，请先运行门禁',
      errorCode
    )
    const report = branch.gateReport!
    check(
      snapshot.checkedAt === report.checkedAt &&
        snapshot.reportStatus === report.status &&
        (snapshot.commitSha ?? '') === (report.commitSha ?? '') &&
        (snapshot.baseRef ?? '') === (report.baseRef ?? ''),
      '主存储门禁状态与宿主受检快照版本不一致（存在分裂或过期），请先重新运行 0-Token 门禁',
      errorCode
    )
    const boundPath = branch.workspacePath?.trim() || report.targetPath?.trim()
    check(
      Boolean(boundPath) && resolve(boundPath) === resolve(snapshot.targetPath),
      '分叉绑定工作区路径与最近一次受检快照路径不一致，请先重新运行 0-Token 门禁',
      errorCode
    )
    return snapshot
  }

  async function assertLiveGitMatchesSnapshot(
    snapshot: PersistedGateCheckSnapshot,
    expectedCommitSha: string | undefined,
    errorCode: string,
    opts: { checkWorktreeHash?: boolean; sandbox?: Sandbox } = { checkWorktreeHash: true }
  ): Promise<void> {
    check(
      snapshot.midRunDrifted !== true,
      '上次门禁执行期间工作区内容发生变化，受检快照已失效，请重新运行 0-Token 门禁',
      errorCode
    )
    if (!snapshot.isGitRepo) {
      check(
        existsSync(resolve(snapshot.targetPath)) &&
          statSync(resolve(snapshot.targetPath)).isDirectory(),
        `受检目标目录不存在或不可读：${snapshot.targetPath}`,
        errorCode
      )
      return
    }
    check(
      expectedCommitSha && expectedCommitSha.trim().length > 0,
      '缺少冻结 Commit SHA，禁止基于未冻结提交执行受信操作',
      errorCode
    )
    const excludedRelPaths = [
      ...(snapshot.excludedSnapshotPaths ?? []),
      ...(opts.sandbox && snapshot.repoRoot
        ? resolveExcludedSnapshotPaths(opts.sandbox, snapshot.repoRoot)
        : [])
    ]
    const live = await inspectLiveWorkingTreeHash(
      snapshot.targetPath,
      snapshot.repoRoot,
      snapshot.baseCommitSha,
      excludedRelPaths
    )
    check(live.ok, `目标工作区或仓库 HEAD 复核失败（${live.ok ? '' : live.error}）`, errorCode)
    check(
      live.commitSha === expectedCommitSha,
      `仓库 HEAD (${live.commitSha.slice(0, 8)}) 已漂移，与受检 Commit (${expectedCommitSha.slice(0, 8)}) 不一致`,
      errorCode
    )
    if (opts.checkWorktreeHash !== false) {
      check(
        live.worktreeHash === snapshot.worktreeHash,
        '同 Commit 下工作区文件或差异已发生变化，原受检快照已失效，请重新运行 0-Token 门禁',
        errorCode
      )
    }
  }

  async function reverifyBranchGitSnapshot(
    branchKey: string,
    branch: BranchNode,
    snapshot: PersistedGateCheckSnapshot,
    expectedCommitSha: string | undefined,
    errorCode: string,
    sandbox: Sandbox,
    save: Save
  ): Promise<void> {
    try {
      await assertLiveGitMatchesSnapshot(snapshot, expectedCommitSha, errorCode, {
        checkWorktreeHash: true,
        sandbox
      })
    } catch (e) {
      if (branch.auditBrief) {
        delete branch.auditBrief
        tick(sandbox, branch)
        await save()
      }
      await updateGateSnapshotAudit(branchKey, undefined)
      throw e
    }
  }

  async function assertLatestStoreMatchesAndNotHalted(
    reloadLatestStore: ReloadLatestStore,
    sandboxId: string,
    branchId: string
  ): Promise<BranchNode> {
    const { current, matchesPrior } = await reloadLatestStore()
    const liveBranch = current?.sandboxes
      .find((s) => s.id === sandboxId)
      ?.branches.find((b) => b.id === branchId)
    if (liveBranch?.strikeState?.phase === 'strike_3_halted') {
      ;(await loadGateModule()).assertRepairAllowed(liveBranch.strikeState)
    }
    check(
      matchesPrior && Boolean(liveBranch),
      '存储已被并发操作修改（可能已变更门禁状态或触发熔断），已中止派发，请刷新后重试',
      COGNIVEIN_ERROR_CODES.CONFLICT
    )
    return liveBranch!
  }

  async function runBranchGate(
    state: State,
    sandbox: Sandbox,
    branch: BranchNode,
    input: Omit<Input<'cognivein.branch.runGate'>, 'sandboxId' | 'branchId'>,
    save: Save
  ): Promise<Output<'cognivein.branch.runGate'>> {
    active(sandbox)
    const hostBeforeOp = structuredClone(sandbox)
    const branchKey = `${sandbox.id}/${branch.id}`
    const explicitReceiptId = input.receiptId?.trim() || undefined
    const metaStoreBefore = await loadGateMetaStore()
    const prevSnapshot =
      metaStoreBefore.branches[branchKey]?.version === 2
        ? metaStoreBefore.branches[branchKey]
        : null

    // Persistent explicit receiptId replay: return exact original recorded result IMMEDIATELY
    // BEFORE running gateRunner or mutating checkedAt / workLog / strikeState
    // (applies uniformly to failing, strike_3_halted, AND passing branches).
    if (explicitReceiptId && prevSnapshot?.receipts?.[explicitReceiptId]) {
      const recorded = prevSnapshot.receipts[explicitReceiptId]
      return {
        sandbox,
        branch,
        report: structuredClone(recorded.report),
        strikeState: structuredClone(recorded.strikeState)
      }
    }

    const targetPath = await resolveGateTargetPath(branch, input.targetPath)
    const options = await settings()
    const requireTools = [
      ...new Set([
        ...options.gateStrictTools,
        ...(input.requireTools ?? []).map((t) => t.trim().toLowerCase()).filter(Boolean)
      ])
    ].sort()

    const gateMod = await loadGateModule()
    // Capture pre-run working-tree state BEFORE gateRunner executes to detect mid-run mutations
    const preGitHead = existsSync(resolve(targetPath))
      ? await gateMod.verifyLiveGitHead(resolve(targetPath))
      : null
    const preExcludedPaths =
      preGitHead && preGitHead.ok ? resolveExcludedSnapshotPaths(sandbox, preGitHead.repoRoot) : []
    const preLive =
      preGitHead && preGitHead.ok
        ? await inspectLiveWorkingTreeHash(
            targetPath,
            preGitHead.repoRoot,
            undefined,
            preExcludedPaths
          )
        : null

    let out: GateRunWithContextResult
    let rawReport: GateReport
    try {
      const effectiveGateRunner = gateRunner ?? gateMod.runGateWithContext
      out = await effectiveGateRunner({
        targetPath,
        ...(input.baseRef?.trim() && { baseRef: input.baseRef.trim() }),
        ...(requireTools.length > 0 && { requireTools }),
        ...(options.oxlintPath && { oxlintPath: options.oxlintPath }),
        strikeCount: branch.strikeState?.count ?? 0
      })
      rawReport = {
        ...out.report,
        violations: out.report.violations.slice(0, GATE_MAX_VIOLATIONS)
      }
    } catch (e) {
      const code = (e as { code?: string }).code
      if (
        code === COGNIVEIN_ERROR_CODES.GATE_TARGET_MISSING ||
        code === COGNIVEIN_ERROR_CODES.INVALID_PARAMS
      ) {
        throw e
      }
      throw Object.assign(new Error(`0-Token 门禁执行失败：${errorText(e)}`), {
        code: COGNIVEIN_ERROR_CODES.GATE_EXECUTION_FAILED
      })
    }

    // Isolate CogniVein's own bound .cognivein.json snapshot file from changedFiles & self-inflicted violations
    const initialRepoRoot = out.repoRoot
      ? resolve(out.repoRoot)
      : preGitHead?.ok
        ? preGitHead.repoRoot
        : undefined
    const excludedSnapshotPaths = initialRepoRoot
      ? resolveExcludedSnapshotPaths(sandbox, initialRepoRoot)
      : preExcludedPaths
    const excludedSet = new Set(excludedSnapshotPaths)
    const rawChangedFiles = out.changedFiles ?? []
    const allChangedFiles =
      excludedSet.size > 0
        ? rawChangedFiles.filter(
            (f) => !excludedSet.has(f.replace(/\\/g, '/').replace(/^\.\//, ''))
          )
        : rawChangedFiles

    if (excludedSet.size > 0) {
      const normRel = (f: string) => f.replace(/\\/g, '/').replace(/^\.\//, '')
      const removedFromList = rawReport.violations.filter((v) => excludedSet.has(normRel(v.file)))
      if (removedFromList.length > 0) {
        const hadUntruncatedViolations = out.report.totalViolations === out.report.violations.length
        const keptViolations = rawReport.violations.filter((v) => !excludedSet.has(normRel(v.file)))
        const removedByCheck = new Map<string, number>()
        for (const v of removedFromList) {
          removedByCheck.set(v.checkId, (removedByCheck.get(v.checkId) ?? 0) + 1)
        }
        const nextChecks = rawReport.checks.map((c) => {
          const dec = removedByCheck.get(c.id) ?? 0
          if (dec <= 0) return c
          const nextCount = Math.max(0, c.violationCount - dec)
          if (hadUntruncatedViolations && c.status === 'fail' && nextCount === 0) {
            return { ...c, status: 'pass' as const, violationCount: 0, summary: '0 violations' }
          }
          return { ...c, violationCount: nextCount }
        })
        const nextTotal = Math.max(0, rawReport.totalViolations - removedFromList.length)
        const anyFailedCheck = nextChecks.some((c) => c.status === 'fail')
        const nextStatus =
          hadUntruncatedViolations &&
          rawReport.status === 'fail' &&
          !anyFailedCheck &&
          nextTotal === 0
            ? ('pass' as const)
            : rawReport.status
        rawReport = {
          ...rawReport,
          status: nextStatus,
          oxlintStatus: nextChecks.find((c) => c.id === 'oxlint')?.status ?? rawReport.oxlintStatus,
          changedFilesCount: allChangedFiles.length,
          checks: nextChecks,
          violations: keptViolations,
          totalViolations: nextTotal
        }
      } else if (allChangedFiles.length !== rawChangedFiles.length) {
        rawReport = { ...rawReport, changedFilesCount: allChangedFiles.length }
      }
    }

    // Scope failure deduplication by normalized targetPath so checking root vs src subdir never returns root's stale report
    const prevTargetPath =
      prevSnapshot?.targetPath || branch.gateReport?.targetPath || branch.workspacePath
    const sameTargetPath =
      Boolean(prevTargetPath) && resolve(targetPath) === resolve(prevTargetPath!)
    const activeWindow = (branch.strikeState?.history ?? []).slice(
      -(branch.strikeState?.count ?? 0)
    )
    const repairEpoch = activeWindow.filter(
      (ev) => typeof ev.actionTaken === 'string' && ev.actionTaken.trim().length > 0
    ).length
    const targetScopeHash = createHash('sha256')
      .update(resolve(targetPath))
      .digest('hex')
      .slice(0, 12)
    const effectiveStrikeReceipt =
      explicitReceiptId ??
      `wsfp:${targetScopeHash}:${rawReport.commitSha ?? ''}:${gateMod.computeFailureFingerprint(rawReport)}:r${repairEpoch}`

    const {
      report,
      strikeState,
      deduplicated: rawDedup
    } = gateMod.applyGateToStrikeState(branch.strikeState, rawReport, {
      receiptId: effectiveStrikeReceipt
    })

    // Also deduplicate repeated identical failures on an already strike_3_halted branch without explicit receiptId
    const haltedSameFingerprint =
      !explicitReceiptId &&
      sameTargetPath &&
      branch.strikeState?.phase === 'strike_3_halted' &&
      Boolean(branch.gateReport) &&
      rawReport.status !== 'pass' &&
      (rawReport.commitSha ?? '') === (branch.gateReport!.commitSha ?? '') &&
      gateMod.computeFailureFingerprint(rawReport) ===
        gateMod.computeFailureFingerprint(branch.gateReport!)
    const deduplicated = rawDedup || haltedSameFingerprint

    // Replay of an already-recorded failure fingerprint on the SAME targetPath is strictly idempotent:
    // preserve existing authoritative diagnostics, checkedAt & workLog without overwriting newer state.
    if (deduplicated && sameTargetPath && branch.gateReport) {
      return {
        sandbox,
        branch,
        report: branch.gateReport,
        strikeState: branch.strikeState ?? strikeState
      }
    }

    // Ensure checkedAt is strictly monotonic per branch so distinct checks never collide within the same ms
    const monotonicCheckedAt = Math.max(
      report.checkedAt,
      (branch.gateReport?.checkedAt ?? 0) + 1,
      (prevSnapshot?.checkedAt ?? 0) + 1
    )
    let finalReport: GateReport = { ...report, checkedAt: monotonicCheckedAt }
    const finalStrikeState: BranchStrikeState = {
      ...strikeState,
      lastUpdatedAt: Math.max(strikeState.lastUpdatedAt, monotonicCheckedAt)
    }

    const nextReqTools = out.requireTools ?? requireTools
    const isGitRepo = out.isGitRepo ?? Boolean(finalReport.commitSha)
    const diffStatRaw = out.diffStat ?? ''

    let resolvedRepoRoot = initialRepoRoot
    let worktreeHash = computeFallbackWorktreeHash(allChangedFiles, diffStatRaw)
    let midRunDrifted = false
    if (isGitRepo && finalReport.commitSha) {
      const postNoBaseLive = await inspectLiveWorkingTreeHash(
        targetPath,
        resolvedRepoRoot,
        undefined,
        excludedSnapshotPaths
      )
      if (
        preLive?.ok &&
        postNoBaseLive.ok &&
        (preLive.commitSha !== postNoBaseLive.commitSha ||
          preLive.worktreeHash !== postNoBaseLive.worktreeHash)
      ) {
        midRunDrifted = true
      }
      const postBaseLive = out.pinnedBaseSha
        ? await inspectLiveWorkingTreeHash(
            targetPath,
            resolvedRepoRoot,
            out.pinnedBaseSha,
            excludedSnapshotPaths
          )
        : postNoBaseLive
      if (postBaseLive.ok) {
        resolvedRepoRoot = postBaseLive.repoRoot
        worktreeHash = postBaseLive.worktreeHash
      } else if (finalReport.status === 'pass') {
        // Fail closed when live working-tree hashing cannot read all files (e.g. > 2 MiB or unreadable)
        finalReport = { ...finalReport, status: 'blocked' }
      }
      if (midRunDrifted && finalReport.status === 'pass') {
        // Mid-run working-tree mutation invalidates the stale pass instead of binding a brief to changed inputs
        finalReport = { ...finalReport, status: 'blocked' }
      }
    }

    const diffFingerprint = computeDiffFingerprint({
      repoRoot: resolvedRepoRoot ?? resolve(targetPath),
      targetPath: resolve(targetPath),
      baseRef: finalReport.baseRef,
      baseCommitSha: out.pinnedBaseSha,
      headSha: finalReport.commitSha,
      requireTools: nextReqTools,
      changedFiles: allChangedFiles,
      worktreeHash
    })

    const checkSummary = finalReport.checks.map((c) => `${c.id}:${c.status}`).join(' · ')
    const statusLabel =
      finalReport.status === 'pass'
        ? '通过'
        : finalStrikeState.phase === 'strike_3_halted'
          ? '熔断阻断'
          : finalReport.status === 'blocked'
            ? '受阻'
            : '失败'

    // Pre-check 256 KiB primary store capacity BEFORE mutating STORE_KEY or GATE_META_KEY (prevents two-key split!).
    // If a failed/blocked recheck hits too_large, durably invalidate any prior `pass` / `auditBrief` BEFORE rethrowing!
    try {
      assertProjectedCapacity(state, (draft) => {
        const ds = draft.sandboxes.find((s) => s.id === sandbox.id)
        const db = ds?.branches.find((b) => b.id === branch.id)
        if (!ds || !db) return
        db.workspacePath = targetPath
        db.gateReport = finalReport
        db.strikeState = finalStrikeState
        delete db.auditBrief
        recordWorkMilestone(ds, db, {
          kind: 'test',
          status: finalReport.status === 'pass' ? 'done' : 'blocked',
          title: `0-Token 门禁${statusLabel} (${finalReport.totalViolations} 违规 · Strike ${finalStrikeState.count}/3)`,
          detail: checkSummary.slice(0, 180),
          evidence: `gate:${finalReport.status} · oxlint:${finalReport.oxlintStatus}`,
          actor: '0-Token Gate'
        })
        tick(ds, db)
      })
    } catch (capErr) {
      if ((capErr as { code?: string })?.code === 'too_large' && finalReport.status !== 'pass') {
        const invMeta = await loadGateMetaStore()
        const invSnap = invMeta.branches[branchKey]
        if (invSnap && invSnap.version === 2) {
          delete invSnap.audit
          invSnap.reportStatus = finalReport.status
          invSnap.checkedAt = monotonicCheckedAt
          await saveGateMetaStore(invMeta, branchKey)
        }
        const hadPriorPassOrBrief =
          Boolean(branch.auditBrief) || branch.gateReport?.status === 'pass'
        if (hadPriorPassOrBrief) {
          delete branch.auditBrief
          if (branch.gateReport?.status === 'pass') {
            delete branch.gateReport
          }
          tick(sandbox, branch)
          try {
            await save()
          } catch {
            // Even if STORE_KEY could not shrink enough to save, GATE_META_KEY already invalidated the pass!
          }
        }
      }
      throw capErr
    }

    branch.workspacePath = targetPath
    branch.gateReport = finalReport
    branch.strikeState = finalStrikeState
    // Every new non-deduplicated gate check creates a new checkId version and invalidates prior auditBrief/verdict
    if (branch.auditBrief) {
      delete branch.auditBrief
    }

    recordWorkMilestone(sandbox, branch, {
      kind: 'test',
      status: finalReport.status === 'pass' ? 'done' : 'blocked',
      title: `0-Token 门禁${statusLabel} (${finalReport.totalViolations} 违规 · Strike ${finalStrikeState.count}/3)`,
      detail: checkSummary.slice(0, 180),
      evidence: `gate:${finalReport.status} · oxlint:${finalReport.oxlintStatus}`,
      actor: '0-Token Gate'
    })
    tick(sandbox, branch)

    // Persist primary STORE_KEY FIRST so a conflict or too_large never leaves a split GATE_META_KEY
    await save()

    // Now persist matching v2 check snapshot in host-only GATE_META_KEY with UTF-8 byte-bounded changedFiles
    const metaStore = await loadGateMetaStore()
    const checkId = metaStore.nextCheckId
    metaStore.nextCheckId = checkId + 1
    const priorReceipts =
      metaStore.branches[branchKey]?.version === 2
        ? structuredClone(metaStore.branches[branchKey].receipts ?? {})
        : {}
    const priorOps =
      metaStore.branches[branchKey]?.version === 2
        ? structuredClone(metaStore.branches[branchKey].operations ?? {})
        : {}
    if (explicitReceiptId) {
      priorReceipts[explicitReceiptId] = {
        receiptId: explicitReceiptId,
        checkId,
        report: structuredClone(finalReport),
        strikeState: structuredClone(finalStrikeState),
        workLogWritten: true,
        recordedAt: monotonicCheckedAt
      }
    }
    const { changedFiles: boundedFiles, totalChangedFilesCount } =
      boundChangedFilesByUtf8Bytes(allChangedFiles)

    metaStore.branches[branchKey] = {
      version: 2,
      sandboxId: sandbox.id,
      branchId: branch.id,
      checkId,
      targetPath: resolve(targetPath),
      ...(resolvedRepoRoot ? { repoRoot: resolvedRepoRoot } : {}),
      isGitRepo,
      ...(finalReport.baseRef ? { baseRef: finalReport.baseRef } : {}),
      ...(out.pinnedBaseSha ? { baseCommitSha: out.pinnedBaseSha } : {}),
      ...(finalReport.commitSha ? { commitSha: finalReport.commitSha } : {}),
      diffFingerprint,
      worktreeHash,
      requireTools: nextReqTools,
      changedFiles: boundedFiles,
      totalChangedFilesCount,
      diffStat: truncateUtf8Bytes(diffStatRaw, GATE_META_DIFF_STAT_MAX_BYTES),
      checkedAt: finalReport.checkedAt,
      reportStatus: finalReport.status,
      ...(midRunDrifted ? { midRunDrifted: true } : {}),
      ...(excludedSnapshotPaths.length > 0 ? { excludedSnapshotPaths } : {}),
      receipts: trimLedger(priorReceipts, MAX_LEDGER_ENTRIES),
      operations: trimLedger(priorOps, MAX_LEDGER_ENTRIES)
    }
    await saveGateMetaStore(metaStore, branchKey)

    await syncBoundSnapshot(sandbox, hostBeforeOp, state)
    return { sandbox, branch, report: finalReport, strikeState: finalStrikeState }
  }

  async function dispatchRepair(
    state: State,
    sandbox: Sandbox,
    branch: BranchNode,
    input: Omit<Input<'cognivein.branch.dispatchRepair'>, 'sandboxId' | 'branchId'>,
    save: Save,
    reloadLatestStore: ReloadLatestStore
  ): Promise<Output<'cognivein.branch.dispatchRepair'>> {
    editable(sandbox, branch)
    const hostBeforeOp = structuredClone(sandbox)
    check(
      input.mode === 'strike1_local' || input.mode === 'strike2_cold_escalate',
      '修复派发模式无效'
    )
    const gateMod = await loadGateModule()
    gateMod.assertRepairAllowed(branch.strikeState)
    check(
      branch.gateReport &&
        branch.gateReport.status !== 'pass' &&
        branch.gateReport.status !== 'idle',
      '当前分叉门禁未处于失败状态，无需派发修复',
      COGNIVEIN_ERROR_CODES.CONFLICT
    )
    check(
      branch.strikeState && branch.strikeState.count > 0 && branch.strikeState.phase !== 'ok',
      '当前分叉处于 ok (0/3) 状态，请先运行门禁确认失败后再派发修复',
      COGNIVEIN_ERROR_CODES.CONFLICT
    )

    // Strict phase matrix: strike_1_repair allows ONLY strike1_local; strike_2_escalate allows ONLY strike2_cold_escalate
    if (branch.strikeState.phase === 'strike_1_repair' && input.mode !== 'strike1_local') {
      check(
        false,
        '当前分叉处于 Strike-1 阶段，仅允许使用 strike1_local 局部修复，禁止提前升级至 Strike-2',
        COGNIVEIN_ERROR_CODES.CONFLICT
      )
    }
    if (
      branch.strikeState.phase === 'strike_2_escalate' &&
      input.mode !== 'strike2_cold_escalate'
    ) {
      check(
        false,
        '当前分叉已进入 Strike-2 升级阶段，必须使用 strike2_cold_escalate 派发给独立救援 Bot',
        COGNIVEIN_ERROR_CODES.CONFLICT
      )
    }

    const branchKey = `${sandbox.id}/${branch.id}`
    const snapshot = assertGateSnapshotMatchesPrimary(
      branch,
      await getGateSnapshot(branchKey),
      COGNIVEIN_ERROR_CODES.CONFLICT
    )

    // Reject stale UI requests whose expected check/commit/stage/workspace/report presence no longer matches host state
    if (input.expectedHasGateReport !== undefined) {
      check(
        Boolean(branch.gateReport) === input.expectedHasGateReport,
        '界面门禁状态与宿主不一致，请刷新后核对最新失败诊断再派发修复',
        COGNIVEIN_ERROR_CODES.CONFLICT
      )
    }
    if (input.expectedWorkspacePath !== undefined) {
      const expWs = input.expectedWorkspacePath.trim()
      const hostWs = branch.workspacePath?.trim() || snapshot.targetPath
      check(
        Boolean(expWs) &&
          resolve(expWs) === resolve(hostWs) &&
          resolve(expWs) === resolve(snapshot.targetPath),
        '界面绑定的工作区路径与宿主当前受检路径不一致，请刷新后重试',
        COGNIVEIN_ERROR_CODES.CONFLICT
      )
    }
    if (input.expectedCheckId !== undefined) {
      check(
        snapshot.checkId === input.expectedCheckId,
        '界面门禁检查版本已过期，请刷新后核对最新失败诊断再派发修复',
        COGNIVEIN_ERROR_CODES.CONFLICT
      )
    }
    if (input.expectedCheckedAt !== undefined) {
      check(
        branch.gateReport.checkedAt === input.expectedCheckedAt,
        '界面门禁结果已过期，请刷新后核对最新失败诊断再派发修复',
        COGNIVEIN_ERROR_CODES.CONFLICT
      )
    }
    if (input.expectedCommitSha !== undefined) {
      check(
        (branch.gateReport.commitSha ?? '') === input.expectedCommitSha,
        '界面目标 Commit 已变更，请刷新后核对最新失败诊断再派发修复',
        COGNIVEIN_ERROR_CODES.CONFLICT
      )
    }
    if (input.expectedStage !== undefined) {
      check(
        branch.strikeState.phase === input.expectedStage,
        '分支 Strike 阶段已变更，请刷新后重试',
        COGNIVEIN_ERROR_CODES.CONFLICT
      )
    }

    const authorNorm = branch.assigneeBot.trim().toLowerCase()
    let targetBot = branch.assigneeBot
    if (input.mode === 'strike2_cold_escalate') {
      const requested = input.escalateBotName?.trim()
      if (requested) {
        check(
          requested.toLowerCase() !== authorNorm,
          `Strike-2 冷启动升级禁止回退给作者 Bot (@${branch.assigneeBot})，请选择独立救援 Bot`,
          COGNIVEIN_ERROR_CODES.SELF_APPROVAL_BLOCKED
        )
        targetBot = requested
      }
    }

    // Reject repair if bound workspace directory vanished, live Git HEAD drifted, OR working-tree diffFingerprint changed since the failed gate check!
    await assertLiveGitMatchesSnapshot(
      snapshot,
      snapshot.commitSha,
      COGNIVEIN_ERROR_CODES.CONFLICT,
      {
        checkWorktreeHash: true,
        sandbox
      }
    )

    if (input.mode === 'strike2_cold_escalate' && !input.escalateBotName?.trim()) {
      const roster = (await fastList(600)).bots
      const distinct = roster.find((b) => !b.paused && b.name.trim().toLowerCase() !== authorNorm)
      if (distinct) {
        targetBot = distinct.name
      } else if (
        sandbox.mainTarget?.botName &&
        sandbox.mainTarget.botName.trim().toLowerCase() !== authorNorm
      ) {
        targetBot = sandbox.mainTarget.botName
      } else {
        check(
          false,
          `Strike-2 冷启动升级需要与作者 (@${branch.assigneeBot}) 不同的独立 Bot，当前无可用候选，已拒绝回退给作者原会话`,
          COGNIVEIN_ERROR_CODES.CONFLICT
        )
      }
    }

    const compactPrompt = gateMod.buildCompactRepairPrompt({
      branchTitle: branch.title,
      branchQuestion: branch.question,
      report: branch.gateReport,
      mode: input.mode,
      strikeCount: branch.strikeState.count
    })

    const chatId =
      input.mode === 'strike2_cold_escalate' ? 'new' : (branch.dispatch?.chatId ?? 'new')
    const subject =
      input.mode === 'strike2_cold_escalate'
        ? `智脉冷启动升级修复 · ${branch.title.replace(/\s+/g, ' ').slice(0, 50)}`
        : `智脉门禁修复 · ${branch.title.replace(/\s+/g, ' ').slice(0, 50)}`

    // Reload latest primary store + GATE_META_KEY AFTER async lookups and BEFORE reserving/sending (dual-Worker safety!)
    await assertLatestStoreMatchesAndNotHalted(reloadLatestStore, sandbox.id, branch.id)
    const freshMeta = await loadGateMetaStore()
    const freshSnap = freshMeta.branches[branchKey]
    check(
      freshSnap &&
        freshSnap.version === 2 &&
        freshSnap.checkId === snapshot.checkId &&
        freshSnap.checkedAt === snapshot.checkedAt,
      '门禁快照已被并发更新，已中止修复派发，请刷新后重试',
      COGNIVEIN_ERROR_CODES.CONFLICT
    )

    const opKey = `repair|check:${snapshot.checkId}|mode:${input.mode}|strike:${branch.strikeState.count}`
    const existingOp = freshSnap.operations?.[opKey]
    let receipt: { messageId: string; chatId?: string }

    if (existingOp?.state === 'sent' && existingOp.bridgeReceiptId) {
      check(
        existingOp.targetBot.trim().toLowerCase() === targetBot.trim().toLowerCase(),
        `本阶段修复已派发给 @${existingOp.targetBot}，如需更换目标请先重新运行门禁`,
        COGNIVEIN_ERROR_CODES.CONFLICT
      )
      const alreadyRecorded =
        branch.strikeState.history.some((ev) =>
          ev.actionTaken?.includes(existingOp.bridgeReceiptId!)
        ) || branch.workLog?.some((w) => w.evidence === existingOp.bridgeReceiptId)
      if (alreadyRecorded) {
        return {
          sandbox,
          branch,
          dispatched: true,
          mode: input.mode,
          targetBot: existingOp.targetBot,
          compactPrompt,
          note: `已复核持久操作记录：本阶段修复已派发给 @${existingOp.targetBot} (${existingOp.bridgeReceiptId})`
        }
      }
      // Recover persisted sent receipt into primary store without firing a second bridge.send
      receipt = {
        messageId: existingOp.bridgeReceiptId,
        ...(existingOp.bridgeChatId ? { chatId: existingOp.bridgeChatId } : {})
      }
    } else if (existingOp?.state === 'pending') {
      check(
        false,
        `检测到本阶段修复操作处于未确认状态 (pending, target: @${existingOp.targetBot})，可能已发送但落库失败；禁止自动重发，请先人工核对或重新运行门禁`,
        COGNIVEIN_ERROR_CODES.CONFLICT
      )
      return {
        sandbox,
        branch,
        dispatched: false,
        mode: input.mode,
        targetBot,
        compactPrompt,
        note: '操作待核对'
      }
    } else {
      // Pre-check 256 KiB storage capacity using worst-case JSON-escaped MAX_RECEIPT_ID_BYTES (2x backslash expansion) BEFORE reserving & sending
      const placeholderReceiptId = '\\'.repeat(MAX_RECEIPT_ID_BYTES)
      assertProjectedCapacity(state, (draft) => {
        const ds = draft.sandboxes.find((s) => s.id === sandbox.id)
        const db = ds?.branches.find((b) => b.id === branch.id)
        if (!ds || !db) return
        const actionNote = `${input.mode} -> @${targetBot} (${placeholderReceiptId})`
        if (db.strikeState?.history.length) {
          db.strikeState.history[db.strikeState.history.length - 1].actionTaken = actionNote
          db.strikeState.lastUpdatedAt = tick(ds, db)
        }
        recordWorkMilestone(ds, db, {
          kind: 'code',
          status: 'in_progress',
          title:
            input.mode === 'strike2_cold_escalate'
              ? `Strike-2 冷启动升级修复 -> @${targetBot}`
              : `Strike-1 紧凑诊断派发修复 -> @${targetBot}`,
          detail: `已派发 ${branch.gateReport!.violations.length} 条压缩违规诊断（零原始日志）`,
          evidence: placeholderReceiptId,
          actor: '智脉'
        })
        tick(ds, db)
      })

      // Persist durable `pending` operation reservation BEFORE invoking bridge.send
      const reserveAt = Date.now()
      freshSnap.operations ??= {}
      freshSnap.operations[opKey] = {
        opKey,
        kind: 'repair',
        state: 'pending',
        checkId: snapshot.checkId,
        targetBot,
        mode: input.mode,
        commitSha: snapshot.commitSha,
        createdAt: reserveAt,
        updatedAt: reserveAt
      }
      freshSnap.operations = trimLedger(freshSnap.operations, MAX_LEDGER_ENTRIES)
      await saveGateMetaStore(freshMeta, branchKey)

      // Confirm primary store did not concurrently race during reservation write
      try {
        await assertLatestStoreMatchesAndNotHalted(reloadLatestStore, sandbox.id, branch.id)
      } catch (e) {
        await mutateBranchOperation(branchKey, opKey, (_s, cur) =>
          cur?.state === 'pending' && cur.createdAt === reserveAt ? null : (cur ?? null)
        )
        throw e
      }

      try {
        receipt = await bridge.send({
          botName: targetBot,
          chatId,
          mode: 'handoff',
          subject,
          body: compactPrompt
        })
      } catch (e) {
        if (isUnambiguousPreSendRejection(e)) {
          await mutateBranchOperation(branchKey, opKey, (_s, cur) =>
            cur?.state === 'pending' && cur.createdAt === reserveAt ? null : (cur ?? null)
          )
          return {
            sandbox,
            branch,
            dispatched: false,
            mode: input.mode,
            targetBot,
            compactPrompt,
            note: `派发失败：${errorText(e)}`
          }
        }
        // Ambiguous / timeout error: delivery status is unknown -> KEEP durable `pending` marker to prevent double-send!
        await mutateBranchOperation(branchKey, opKey, (_s, cur) =>
          cur ? { ...cur, updatedAt: Date.now() } : null
        )
        return {
          sandbox,
          branch,
          dispatched: false,
          mode: input.mode,
          targetBot,
          compactPrompt,
          note: `派发结果未知（可能已送达，已保留 pending 防重发）：${errorText(e)}`
        }
      }

      // Enforce raw AND JSON-escaped receipt ID ceilings; if exceeded, KEEP durable `pending` marker so retries/restarts NEVER double-send!
      const escapedReceiptBytes = utf8Bytes(JSON.stringify(receipt.messageId)) - 2
      if (
        utf8Bytes(receipt.messageId) > MAX_RECEIPT_ID_BYTES ||
        escapedReceiptBytes > MAX_RECEIPT_ID_BYTES * 2
      ) {
        await mutateBranchOperation(branchKey, opKey, (_s, cur) =>
          cur ? { ...cur, updatedAt: Date.now() } : null
        )
        check(
          false,
          `桥接返回的回执 ID 超过上限 ${MAX_RECEIPT_ID_BYTES} 字节，操作已保留 pending 标记以防重发，请人工核对`,
          'too_large'
        )
      }

      // Persist durable `sent` receipt BEFORE writing STORE_KEY so post-send failures never cause a second bridge.send
      await mutateBranchOperation(branchKey, opKey, (_s, cur) => ({
        opKey,
        kind: 'repair',
        state: 'sent',
        checkId: snapshot.checkId,
        targetBot,
        mode: input.mode,
        commitSha: snapshot.commitSha,
        bridgeReceiptId: receipt.messageId,
        ...(receipt.chatId ? { bridgeChatId: receipt.chatId } : {}),
        createdAt: cur?.createdAt ?? reserveAt,
        updatedAt: Date.now()
      }))
    }

    if (input.mode === 'strike2_cold_escalate') {
      await recordStrike2RescueBot(branchKey, targetBot)
    }

    const actionNote = `${input.mode} -> @${targetBot} (${receipt.messageId})`
    if (branch.strikeState?.history.length) {
      branch.strikeState.history[branch.strikeState.history.length - 1].actionTaken = actionNote
      branch.strikeState.lastUpdatedAt = tick(sandbox, branch)
    }
    recordWorkMilestone(sandbox, branch, {
      kind: 'code',
      status: 'in_progress',
      title:
        input.mode === 'strike2_cold_escalate'
          ? `Strike-2 冷启动升级修复 -> @${targetBot}`
          : `Strike-1 紧凑诊断派发修复 -> @${targetBot}`,
      detail: `已派发 ${branch.gateReport.violations.length} 条压缩违规诊断（零原始日志）`,
      evidence: receipt.messageId,
      actor: '智脉'
    })
    tick(sandbox, branch)
    await save()
    await syncBoundSnapshot(sandbox, hostBeforeOp, state)
    return {
      sandbox,
      branch,
      dispatched: true,
      mode: input.mode,
      targetBot,
      compactPrompt,
      note: `已派发给 @${targetBot} (${receipt.messageId})`
    }
  }

  async function resetBranchStrike(
    state: State,
    sandbox: Sandbox,
    branch: BranchNode,
    reason: string | undefined,
    save: Save
  ): Promise<Output<'cognivein.branch.resetStrike'>> {
    active(sandbox)
    const hostBeforeOp = structuredClone(sandbox)
    branch.strikeState = (await loadGateModule()).resetStrikeState(branch.strikeState, { reason })
    recordWorkMilestone(sandbox, branch, {
      kind: 'decision',
      status: 'done',
      title: '人工重置 3-Strike 熔断状态为 ok (0/3)',
      detail: reason?.trim() || '人工介入排查后解除熔断保护',
      evidence: 'strike:reset',
      actor: '我'
    })
    tick(sandbox, branch)
    await save()
    await syncBoundSnapshot(sandbox, hostBeforeOp, state)
    return { sandbox, branch }
  }

  async function generateBranchAuditBrief(
    state: State,
    sandbox: Sandbox,
    branch: BranchNode,
    input: Omit<Input<'cognivein.branch.generateAuditBrief'>, 'sandboxId' | 'branchId'>,
    save: Save
  ): Promise<Output<'cognivein.branch.generateAuditBrief'>> {
    active(sandbox)
    const hostBeforeOp = structuredClone(sandbox)
    const explicitTarget = input.targetPath?.trim()
    const explicitBase = input.baseRef?.trim()
    const branchKey = `${sandbox.id}/${branch.id}`

    // Eliminate unpersisted implicit-gate bypass: if no gateReport exists yet, route through the exact
    // same persisted runBranchGate flow so failures & snapshots are always persisted atomically!
    if (!branch.gateReport) {
      await runBranchGate(
        state,
        sandbox,
        branch,
        {
          ...(explicitTarget ? { targetPath: explicitTarget } : {}),
          ...(explicitBase ? { baseRef: explicitBase } : {})
        },
        save
      )
    }

    const snapshot = assertGateSnapshotMatchesPrimary(
      branch,
      await getGateSnapshot(branchKey),
      COGNIVEIN_ERROR_CODES.CONFLICT
    )

    if (branch.gateReport!.status !== 'pass' || snapshot.reportStatus !== 'pass') {
      if (branch.auditBrief) {
        delete branch.auditBrief
        tick(sandbox, branch)
        await save()
      }
      await updateGateSnapshotAudit(branchKey, undefined)
      check(
        false,
        `当前分叉 0-Token 门禁尚未通过（status: ${branch.gateReport!.status}），禁止生成可信盲审简报`,
        COGNIVEIN_ERROR_CODES.CONFLICT
      )
    }

    if (explicitTarget && resolve(explicitTarget) !== resolve(snapshot.targetPath)) {
      check(
        false,
        `目标路径 (${explicitTarget}) 与最近一次门禁受检路径 (${snapshot.targetPath}) 不一致，请先重新运行 0-Token 门禁`,
        COGNIVEIN_ERROR_CODES.CONFLICT
      )
    }
    if (
      explicitBase &&
      explicitBase !== (snapshot.baseRef ?? '') &&
      explicitBase !== (snapshot.baseCommitSha ?? '')
    ) {
      check(
        false,
        `对比基线 (${explicitBase}) 与最近一次门禁受检基线 (${snapshot.baseRef || snapshot.baseCommitSha || 'auto'}) 不一致，请先重新运行 0-Token 门禁`,
        COGNIVEIN_ERROR_CODES.CONFLICT
      )
    }

    // Re-verify target directory exists, resolves to exact repoRoot, HEAD matches, AND working-tree diffFingerprint matches!
    await reverifyBranchGitSnapshot(
      branchKey,
      branch,
      snapshot,
      snapshot.commitSha,
      COGNIVEIN_ERROR_CODES.CONFLICT,
      sandbox,
      save
    )

    // Strictly compile from branch metadata + deterministic persisted gate snapshot only (zero replies / repair logs).
    const compiled = (await loadGateModule()).compileAuditBrief({
      title: branch.title,
      authorBot: branch.assigneeBot,
      authorDispatchId: branch.dispatch?.messageId,
      report: branch.gateReport!,
      changedFiles: snapshot.changedFiles,
      diffStat: snapshot.diffStat,
      pinnedBaseSha: snapshot.baseCommitSha,
      requireTools: snapshot.requireTools
    })
    const auditBrief: AuditBriefRecord = {
      ...compiled,
      briefMarkdown: ensureStandaloneVerdictInstruction(
        reconcileTruncatedFilesInBrief(
          compiled.briefMarkdown,
          snapshot.changedFiles.length,
          snapshot.totalChangedFilesCount
        )
      )
    }

    branch.auditBrief = auditBrief
    recordWorkMilestone(sandbox, branch, {
      kind: 'note',
      status: 'done',
      title: `生成冷启动盲审简报 AUDIT_INDEX.md (${auditBrief.riskLevel} · ${auditBrief.reviewTrack})`,
      detail: '仅含冻结 Commit、变更清单、门禁表与必跑命令，已严格剥离作者重试记录',
      evidence: auditBrief.commitSha || 'working-tree',
      actor: '智脉'
    })
    tick(sandbox, branch)
    await save()

    await updateGateSnapshotAudit(branchKey, {
      checkId: snapshot.checkId,
      generatedAt: auditBrief.generatedAt,
      commitSha: auditBrief.commitSha ?? '',
      ...(auditBrief.baseRef ? { baseRef: auditBrief.baseRef } : {}),
      ...(snapshot.baseCommitSha ? { baseCommitSha: snapshot.baseCommitSha } : {}),
      diffFingerprint: snapshot.diffFingerprint,
      targetPath: snapshot.targetPath,
      ...(snapshot.repoRoot ? { repoRoot: snapshot.repoRoot } : {}),
      authorBot: branch.assigneeBot,
      ...(branch.dispatch?.messageId ? { authorDispatchId: branch.dispatch.messageId } : {}),
      verifierStatus: auditBrief.verifierStatus
    })

    await syncBoundSnapshot(sandbox, hostBeforeOp, state)
    return { sandbox, branch, auditBrief }
  }

  async function dispatchBlindVerify(
    state: State,
    sandbox: Sandbox,
    branch: BranchNode,
    input: Omit<Input<'cognivein.branch.dispatchBlindVerify'>, 'sandboxId' | 'branchId'>,
    save: Save,
    reloadLatestStore: ReloadLatestStore
  ): Promise<Output<'cognivein.branch.dispatchBlindVerify'>> {
    active(sandbox)
    const hostBeforeOp = structuredClone(sandbox)
    const gateMod = await loadGateModule()
    gateMod.assertRepairAllowed(branch.strikeState)
    gateMod.assertNotSelfApproval({
      authorBot: branch.assigneeBot,
      auditAuthorBot: branch.auditBrief?.authorBot,
      verifierBot: input.verifierBot
    })
    const verifierBot = input.verifierBot.trim()

    const branchKey = `${sandbox.id}/${branch.id}`
    const preMetaStore = await loadGateMetaStore()

    // Exclude Strike-2 rescue Bot on this branch from serving as independent blind verifier
    assertNotStrike2RescueBot(preMetaStore, branchKey, branch, verifierBot)
    // Early author provenance check: reject immediately if host never issued a genuine author dispatch
    assertHostIssuedAuthorDispatch(preMetaStore, branchKey, branch)

    // Reject stale UI requests BEFORE generating a new brief so a stale button click can never mutate host state
    if (input.expectedHasGateReport !== undefined) {
      check(
        Boolean(branch.gateReport) === input.expectedHasGateReport,
        '界面门禁状态与宿主不一致（宿主已产生或清空门禁报告），请刷新后重试',
        COGNIVEIN_ERROR_CODES.CONFLICT
      )
    }
    if (input.expectedWorkspacePath !== undefined) {
      const expWs = input.expectedWorkspacePath.trim()
      const hostWs = branch.workspacePath?.trim() || branch.gateReport?.targetPath?.trim() || ''
      if (expWs && hostWs) {
        check(
          resolve(expWs) === resolve(hostWs),
          '界面绑定的工作区路径与宿主当前受检路径不一致，请刷新后重试',
          COGNIVEIN_ERROR_CODES.CONFLICT
        )
      } else if (expWs !== hostWs && (expWs !== '' || Boolean(branch.gateReport))) {
        check(
          false,
          '界面绑定的工作区路径与宿主当前受检路径不一致，请刷新后重试',
          COGNIVEIN_ERROR_CODES.CONFLICT
        )
      }
    }
    if (input.expectedCheckedAt !== undefined) {
      check(
        branch.gateReport?.checkedAt === input.expectedCheckedAt,
        '界面门禁检查已过期，请刷新后重新核对简报再派发盲审',
        COGNIVEIN_ERROR_CODES.CONFLICT
      )
    }
    if (input.expectedCommitSha !== undefined && branch.gateReport) {
      check(
        (branch.auditBrief?.commitSha ?? branch.gateReport.commitSha ?? '') ===
          input.expectedCommitSha,
        '界面盲审目标 Commit 已变更，请刷新后重试',
        COGNIVEIN_ERROR_CODES.CONFLICT
      )
    }
    if (input.expectedCheckId !== undefined) {
      const preSnap =
        preMetaStore.branches[branchKey]?.version === 2 ? preMetaStore.branches[branchKey] : null
      check(
        preSnap?.checkId === input.expectedCheckId,
        '界面门禁版本已过期，请刷新后重新核对简报再派发盲审',
        COGNIVEIN_ERROR_CODES.CONFLICT
      )
    }

    // Invalidate any stale auditBrief generated before author dispatch (missing or mismatched authorDispatchId)
    const liveAuthorDispatchId = branch.dispatch?.messageId?.trim() ?? ''
    if (
      branch.auditBrief &&
      (!branch.auditBrief.authorDispatchId?.trim() ||
        branch.auditBrief.authorDispatchId.trim() !== liveAuthorDispatchId)
    ) {
      delete branch.auditBrief
      tick(sandbox, branch)
      await save()
      await invalidateBranchAuditAndVerifyOps(branchKey)
    }

    if (!branch.auditBrief) {
      check(
        input.expectedBriefGeneratedAt === undefined,
        '界面引用的盲审简报已失效或被移除，请刷新后重新生成简报',
        COGNIVEIN_ERROR_CODES.CONFLICT
      )
      await generateBranchAuditBrief(state, sandbox, branch, {}, save)
    }
    const auditBrief = branch.auditBrief!
    const snapshot = assertGateSnapshotMatchesPrimary(
      branch,
      await getGateSnapshot(branchKey),
      COGNIVEIN_ERROR_CODES.CONFLICT
    )

    // Require passing gate AND host-trusted audit metadata matching current check snapshot
    check(
      branch.gateReport?.status === 'pass' && snapshot.reportStatus === 'pass',
      '当前分叉 0-Token 门禁尚未通过，禁止派发冷启动盲审',
      COGNIVEIN_ERROR_CODES.CONFLICT
    )
    if (
      !snapshot.audit ||
      snapshot.audit.checkId !== snapshot.checkId ||
      snapshot.audit.generatedAt !== auditBrief.generatedAt ||
      snapshot.audit.commitSha !== (auditBrief.commitSha ?? '') ||
      snapshot.audit.diffFingerprint !== snapshot.diffFingerprint
    ) {
      delete branch.auditBrief
      tick(sandbox, branch)
      await save()
      await updateGateSnapshotAudit(branchKey, undefined)
      check(
        false,
        '当前盲审简报缺少宿主受检绑定或已过期，请重新生成简报后再派发盲审',
        COGNIVEIN_ERROR_CODES.CONFLICT
      )
    }

    // Reject stale UI requests whose expected check / commit / brief timestamp / workspace no longer matches host state
    if (input.expectedWorkspacePath !== undefined && input.expectedWorkspacePath.trim()) {
      check(
        resolve(input.expectedWorkspacePath.trim()) === resolve(snapshot.targetPath),
        '界面绑定的工作区路径与宿主当前受检路径不一致，请刷新后重试',
        COGNIVEIN_ERROR_CODES.CONFLICT
      )
    }
    if (input.expectedCheckId !== undefined) {
      check(
        snapshot.checkId === input.expectedCheckId,
        '界面门禁版本已过期，请刷新后重新核对简报再派发盲审',
        COGNIVEIN_ERROR_CODES.CONFLICT
      )
    }
    if (input.expectedCheckedAt !== undefined) {
      check(
        branch.gateReport.checkedAt === input.expectedCheckedAt,
        '界面门禁检查已过期，请刷新后重新核对简报再派发盲审',
        COGNIVEIN_ERROR_CODES.CONFLICT
      )
    }
    if (input.expectedCommitSha !== undefined) {
      check(
        (auditBrief.commitSha ?? '') === input.expectedCommitSha,
        '界面盲审目标 Commit 已变更，请刷新后重试',
        COGNIVEIN_ERROR_CODES.CONFLICT
      )
    }
    if (input.expectedBriefGeneratedAt !== undefined) {
      check(
        auditBrief.generatedAt === input.expectedBriefGeneratedAt,
        '界面盲审简报已过期，请刷新后核对新简报再派发',
        COGNIVEIN_ERROR_CODES.CONFLICT
      )
    }

    // Re-verify live target dir, repoRoot, HEAD, and working-tree diffFingerprint
    await reverifyBranchGitSnapshot(
      branchKey,
      branch,
      snapshot,
      auditBrief.commitSha,
      COGNIVEIN_ERROR_CODES.CONFLICT,
      sandbox,
      save
    )

    gateMod.assertNotSelfApproval({
      authorBot: branch.assigneeBot,
      auditAuthorBot: auditBrief.authorBot,
      verifierBot
    })

    // Reload latest primary store + GATE_META_KEY right before reserving & sending (dual-Worker safety!)
    await assertLatestStoreMatchesAndNotHalted(reloadLatestStore, sandbox.id, branch.id)
    const freshMeta = await loadGateMetaStore()
    const freshSnap = freshMeta.branches[branchKey]
    check(
      freshSnap &&
        freshSnap.version === 2 &&
        freshSnap.checkId === snapshot.checkId &&
        freshSnap.audit?.generatedAt === auditBrief.generatedAt,
      '盲审快照已被并发修改，已中止派发，请刷新后重试',
      COGNIVEIN_ERROR_CODES.CONFLICT
    )

    const opKey = `blind_verify|check:${snapshot.checkId}|brief:${auditBrief.generatedAt}|sha:${auditBrief.commitSha ?? ''}`
    const existingOp = freshSnap.operations?.[opKey]
    const subject = `智脉冷启动盲审 [${crypto.randomUUID().slice(0, 8)}] · ${branch.title.replace(/\s+/g, ' ').slice(0, 40)}`
    let receipt: { messageId: string; chatId?: string }

    if (existingOp?.state === 'sent' && existingOp.bridgeReceiptId) {
      check(
        existingOp.targetBot.trim().toLowerCase() === verifierBot.toLowerCase(),
        `当前简报已派发给独立盲审官 @${existingOp.targetBot}，如需更换盲审官请先重新生成简报`,
        COGNIVEIN_ERROR_CODES.CONFLICT
      )
      const isTerminalPrimary =
        auditBrief.verifierStatus === 'passed' || auditBrief.verifierStatus === 'changes_requested'
      const isTerminalMeta =
        freshSnap.audit?.verifierStatus === 'passed' ||
        freshSnap.audit?.verifierStatus === 'changes_requested'
      if (isTerminalPrimary || isTerminalMeta) {
        // Terminal verdicts are IMMUTABLE on replay: never revert passed / changes_requested back to dispatched!
        const terminalStatus = isTerminalMeta
          ? freshSnap.audit!.verifierStatus
          : auditBrief.verifierStatus
        if (
          auditBrief.verifierStatus !== terminalStatus ||
          auditBrief.verifierDispatchId !== existingOp.bridgeReceiptId
        ) {
          auditBrief.verifierBot = existingOp.targetBot
          auditBrief.verifierDispatchId = existingOp.bridgeReceiptId
          auditBrief.verifierStatus = terminalStatus
          tick(sandbox, branch)
          await save()
          await syncBoundSnapshot(sandbox, hostBeforeOp, state)
        }
        return {
          sandbox,
          branch,
          dispatched: true,
          auditBrief,
          note: `已复核持久操作记录：盲审已完成终态裁决 (${terminalStatus})，保持原裁决不变 (${existingOp.bridgeReceiptId})`
        }
      }
      if (
        auditBrief.verifierStatus === 'dispatched' &&
        auditBrief.verifierDispatchId === existingOp.bridgeReceiptId
      ) {
        return {
          sandbox,
          branch,
          dispatched: true,
          auditBrief,
          note: `已复核持久操作记录：盲审简报已派发给 @${existingOp.targetBot} (${existingOp.bridgeReceiptId})`
        }
      }
      receipt = {
        messageId: existingOp.bridgeReceiptId,
        ...(existingOp.bridgeChatId ? { chatId: existingOp.bridgeChatId } : {})
      }
    } else if (existingOp?.state === 'pending') {
      check(
        false,
        `检测到盲审派发操作处于未确认状态 (pending, target: @${existingOp.targetBot})，可能已发送但落库失败；禁止自动重发，请先人工核对或重新生成简报`,
        COGNIVEIN_ERROR_CODES.CONFLICT
      )
      return {
        sandbox,
        branch,
        dispatched: false,
        auditBrief,
        note: '盲审操作待核对'
      }
    } else {
      // Pre-check 256 KiB storage quota using worst-case JSON-escaped MAX_RECEIPT_ID_BYTES (2x backslash expansion) BEFORE reserving & sending
      const placeholderReceiptId = '\\'.repeat(MAX_RECEIPT_ID_BYTES)
      assertProjectedCapacity(state, (draft) => {
        const ds = draft.sandboxes.find((s) => s.id === sandbox.id)
        const db = ds?.branches.find((b) => b.id === branch.id)
        if (!ds || !db || !db.auditBrief) return
        db.auditBrief.verifierBot = verifierBot
        db.auditBrief.verifierDispatchId = placeholderReceiptId
        db.auditBrief.verifierStatus = 'dispatched'
        recordWorkMilestone(ds, db, {
          kind: 'test',
          status: 'in_progress',
          title: `派发冷启动盲审给独立 Bot @${verifierBot}`,
          detail: '已通过 --chat new 仅投递无噪声 AUDIT_INDEX.md 简报',
          evidence: placeholderReceiptId,
          actor: '智脉'
        })
        tick(ds, db)
      })

      // Persist durable `pending` operation reservation BEFORE invoking bridge.send
      const reserveAt = Date.now()
      freshSnap.operations ??= {}
      freshSnap.operations[opKey] = {
        opKey,
        kind: 'blind_verify',
        state: 'pending',
        checkId: snapshot.checkId,
        targetBot: verifierBot,
        commitSha: auditBrief.commitSha,
        createdAt: reserveAt,
        updatedAt: reserveAt
      }
      freshSnap.operations = trimLedger(freshSnap.operations, MAX_LEDGER_ENTRIES)
      await saveGateMetaStore(freshMeta, branchKey)

      try {
        await assertLatestStoreMatchesAndNotHalted(reloadLatestStore, sandbox.id, branch.id)
      } catch (e) {
        await mutateBranchOperation(branchKey, opKey, (_s, cur) =>
          cur?.state === 'pending' && cur.createdAt === reserveAt ? null : (cur ?? null)
        )
        throw e
      }

      try {
        receipt = await bridge.send({
          botName: verifierBot,
          chatId: 'new',
          mode: 'handoff',
          subject,
          body: auditBrief.briefMarkdown
        })
      } catch (e) {
        if (isUnambiguousPreSendRejection(e)) {
          await mutateBranchOperation(branchKey, opKey, (_s, cur) =>
            cur?.state === 'pending' && cur.createdAt === reserveAt ? null : (cur ?? null)
          )
          return {
            sandbox,
            branch,
            dispatched: false,
            auditBrief,
            note: `盲审派发失败：${errorText(e)}`
          }
        }
        // Ambiguous / timeout error: delivery status is unknown -> KEEP durable `pending` marker to prevent double-send!
        await mutateBranchOperation(branchKey, opKey, (_s, cur) =>
          cur ? { ...cur, updatedAt: Date.now() } : null
        )
        return {
          sandbox,
          branch,
          dispatched: false,
          auditBrief,
          note: `盲审派发结果未知（可能已送达，已保留 pending 防重发）：${errorText(e)}`
        }
      }

      // Enforce raw AND JSON-escaped receipt ID ceilings; if exceeded, KEEP durable `pending` marker so retries/restarts NEVER double-send!
      const escapedReceiptBytes = utf8Bytes(JSON.stringify(receipt.messageId)) - 2
      if (
        utf8Bytes(receipt.messageId) > MAX_RECEIPT_ID_BYTES ||
        escapedReceiptBytes > MAX_RECEIPT_ID_BYTES * 2
      ) {
        await mutateBranchOperation(branchKey, opKey, (_s, cur) =>
          cur ? { ...cur, updatedAt: Date.now() } : null
        )
        check(
          false,
          `桥接返回的盲审回执 ID 超过上限 ${MAX_RECEIPT_ID_BYTES} 字节，操作已保留 pending 标记以防重发，请人工核对`,
          'too_large'
        )
      }

      // Persist durable `sent` op & host-trusted verifier binding BEFORE writing STORE_KEY
      const sentMeta = await loadGateMetaStore()
      const sentSnap = sentMeta.branches[branchKey]
      if (sentSnap && sentSnap.version === 2) {
        sentSnap.operations ??= {}
        sentSnap.operations[opKey] = {
          opKey,
          kind: 'blind_verify',
          state: 'sent',
          checkId: snapshot.checkId,
          targetBot: verifierBot,
          commitSha: auditBrief.commitSha,
          bridgeReceiptId: receipt.messageId,
          ...(receipt.chatId ? { bridgeChatId: receipt.chatId } : {}),
          createdAt: sentSnap.operations[opKey]?.createdAt ?? reserveAt,
          updatedAt: Date.now()
        }
        sentSnap.operations = trimLedger(sentSnap.operations, MAX_LEDGER_ENTRIES)
        if (sentSnap.audit) {
          sentSnap.audit = {
            ...sentSnap.audit,
            verifierBot,
            verifierDispatchId: receipt.messageId,
            ...(receipt.chatId ? { verifierChatId: receipt.chatId } : {}),
            verifierChatTitle: subject,
            verifierStatus: 'dispatched'
          }
        }
        await saveGateMetaStore(sentMeta, branchKey)
      }
    }

    auditBrief.verifierBot = verifierBot
    auditBrief.verifierDispatchId = receipt.messageId
    auditBrief.verifierStatus = 'dispatched'
    recordWorkMilestone(sandbox, branch, {
      kind: 'test',
      status: 'in_progress',
      title: `派发冷启动盲审给独立 Bot @${verifierBot}`,
      detail: '已通过 --chat new 仅投递无噪声 AUDIT_INDEX.md 简报',
      evidence: receipt.messageId,
      actor: '智脉'
    })
    tick(sandbox, branch)
    await save()
    await syncBoundSnapshot(sandbox, hostBeforeOp, state)
    return {
      sandbox,
      branch,
      dispatched: true,
      auditBrief,
      note: `已向独立盲审 Bot @${verifierBot} 派发冷启动简报 (${receipt.messageId})`
    }
  }

  async function recordVerifyVerdict(
    state: State,
    sandbox: Sandbox,
    branch: BranchNode,
    input: Omit<Input<'cognivein.branch.recordVerifyVerdict'>, 'sandboxId' | 'branchId'>,
    save: Save
  ): Promise<Output<'cognivein.branch.recordVerifyVerdict'>> {
    active(sandbox)
    const hostBeforeOp = structuredClone(sandbox)
    const gateMod = await loadGateModule()
    gateMod.assertRepairAllowed(branch.strikeState)
    check(input.verdict === 'passed' || input.verdict === 'changes_requested', '盲审结论无效')
    const summary = required(input.summary, '盲审结论说明')

    // Anti-self-approval check runs first so self-approval attempts always report SELF_APPROVAL_BLOCKED
    gateMod.assertNotSelfApproval({
      authorBot: branch.assigneeBot,
      auditAuthorBot: branch.auditBrief?.authorBot,
      verifierBot: input.verifierBot,
      authorDispatchId: branch.auditBrief?.authorDispatchId ?? branch.dispatch?.messageId,
      verifierDispatchId: input.verifierDispatchId?.trim() || branch.auditBrief?.verifierDispatchId
    })

    // Host-bound trust verification: require an active dispatched auditBrief with host-recorded identity, commitSha & receipt
    const auditBrief = branch.auditBrief
    check(
      auditBrief && auditBrief.verifierStatus === 'dispatched',
      '仅允许对宿主已派发（dispatched）的冷启动盲审记录裁决，请先调用 dispatchBlindVerify',
      COGNIVEIN_ERROR_CODES.VERIFICATION_UNTRUSTED
    )
    const expectedVerifier = auditBrief.verifierBot?.trim()
    const expectedDispatchId = auditBrief.verifierDispatchId?.trim()
    const expectedCommitSha = auditBrief.commitSha?.trim()
    check(
      Boolean(expectedVerifier && expectedDispatchId && expectedCommitSha),
      '宿主盲审派发记录缺少 verifierBot、verifierDispatchId 或冻结 commitSha，无法验证独立盲审来源',
      COGNIVEIN_ERROR_CODES.VERIFICATION_UNTRUSTED
    )

    // Require caller to explicitly supply the matching pinned verifierDispatchId
    const suppliedDispatchId = input.verifierDispatchId?.trim()
    check(
      Boolean(suppliedDispatchId && suppliedDispatchId === expectedDispatchId),
      '必须显式传入与当前宿主派发回执完全一致的 verifierDispatchId',
      COGNIVEIN_ERROR_CODES.VERIFICATION_UNTRUSTED
    )

    // Strictly verify host-owned GATE_META_KEY v2 snapshot, trusted author provenance & trusted audit record
    const branchKey = `${sandbox.id}/${branch.id}`
    const fullMetaStore = await loadGateMetaStore()
    assertNotStrike2RescueBot(fullMetaStore, branchKey, branch, input.verifierBot)
    assertHostIssuedAuthorDispatch(fullMetaStore, branchKey, branch)

    const rawMetaSnap =
      fullMetaStore.branches[branchKey]?.version === 2 ? fullMetaStore.branches[branchKey] : null
    const snapshot = assertGateSnapshotMatchesPrimary(
      branch,
      rawMetaSnap,
      COGNIVEIN_ERROR_CODES.VERIFICATION_UNTRUSTED
    )
    if (input.verdict === 'passed') {
      check(
        branch.gateReport?.status === 'pass' && snapshot.reportStatus === 'pass',
        '当前分叉 0-Token 门禁尚未通过或快照未确认 pass，禁止登记盲审通过（passed）裁决',
        COGNIVEIN_ERROR_CODES.VERIFICATION_UNTRUSTED
      )
    }

    const trustedAudit = snapshot.audit
    check(
      Boolean(
        trustedAudit &&
        trustedAudit.checkId === snapshot.checkId &&
        trustedAudit.generatedAt === auditBrief.generatedAt &&
        trustedAudit.commitSha === expectedCommitSha &&
        trustedAudit.diffFingerprint === snapshot.diffFingerprint &&
        trustedAudit.verifierStatus === 'dispatched' &&
        trustedAudit.verifierDispatchId === expectedDispatchId &&
        trustedAudit.verifierBot?.trim().toLowerCase() === expectedVerifier!.toLowerCase()
      ),
      '宿主盲审元数据缺失或与当前检查版本不匹配（历史旧存储记录仅作展示，需重新运行门禁并派发盲审）',
      COGNIVEIN_ERROR_CODES.VERIFICATION_UNTRUSTED
    )

    // Require a durable host-recorded `sent` blind_verify operation matching expectedDispatchId
    const hasSentVerifyOp = Object.values(snapshot.operations ?? {}).some(
      (op) =>
        op.kind === 'blind_verify' &&
        op.state === 'sent' &&
        op.checkId === snapshot.checkId &&
        op.bridgeReceiptId === expectedDispatchId &&
        op.targetBot.trim().toLowerCase() === expectedVerifier!.toLowerCase()
    )
    check(
      hasSentVerifyOp,
      '宿主操作台账中未找到对应的盲审派发回执记录，禁止签核未核验记录',
      COGNIVEIN_ERROR_CODES.VERIFICATION_UNTRUSTED
    )

    // Require host-verified author provenance: non-empty authorBot & authorDispatchId matching current branch state
    const currentAuthorBot = branch.assigneeBot.trim()
    const currentAuthorDispatchId = branch.dispatch?.messageId?.trim()
    check(
      Boolean(
        currentAuthorBot &&
        currentAuthorDispatchId &&
        auditBrief.authorBot.trim().toLowerCase() === currentAuthorBot.toLowerCase() &&
        trustedAudit!.authorBot.trim().toLowerCase() === currentAuthorBot.toLowerCase() &&
        auditBrief.authorDispatchId?.trim() === currentAuthorDispatchId &&
        trustedAudit!.authorDispatchId?.trim() === currentAuthorDispatchId
      ),
      '分支作者或作者派发回执缺失/已变更（可能未派发作者、已追问更新或经 syncDoc 改派），原盲审简报已失效',
      COGNIVEIN_ERROR_CODES.VERIFICATION_UNTRUSTED
    )

    // Re-verify live Git target dir, repoRoot, HEAD, and working-tree diffFingerprint before certifying verdict
    await reverifyBranchGitSnapshot(
      branchKey,
      branch,
      snapshot,
      expectedCommitSha,
      COGNIVEIN_ERROR_CODES.VERIFICATION_UNTRUSTED,
      sandbox,
      save
    )

    gateMod.assertNotSelfApproval({
      authorBot: branch.assigneeBot,
      auditAuthorBot: auditBrief.authorBot,
      verifierBot: input.verifierBot,
      authorDispatchId: currentAuthorDispatchId,
      verifierDispatchId: suppliedDispatchId!
    })

    const verifierBot = input.verifierBot.trim()
    check(
      verifierBot.toLowerCase() === expectedVerifier!.toLowerCase(),
      `盲审官身份不匹配：宿主派发目标为 @${expectedVerifier}，拒绝由 @${verifierBot} 代签裁决`,
      COGNIVEIN_ERROR_CODES.VERIFICATION_UNTRUSTED
    )

    // Require real verifier reply evidence from the host bridge matching this blind-review session for BOTH passed & changes_requested
    let verifierChats: Awaited<ReturnType<BotBridge['chats']>>
    try {
      verifierChats = await bridge.chats(expectedVerifier!)
    } catch (e) {
      check(
        false,
        `无法查询盲审官 @${expectedVerifier} 的会话回复证据（${errorText(e)}），拒绝登记盲审裁决`,
        COGNIVEIN_ERROR_CODES.VERIFICATION_UNTRUSTED
      )
      return { sandbox, branch }
    }
    const matchedChats = verifierChats.filter((chat) =>
      trustedAudit!.verifierChatId
        ? chat.chatId === trustedAudit!.verifierChatId
        : Boolean(trustedAudit!.verifierChatTitle && chat.title === trustedAudit!.verifierChatTitle)
    )
    check(
      matchedChats.length === 1,
      `未在宿主桥接中找到唯一匹配的盲审会话（@${expectedVerifier} · ${expectedDispatchId}），拒绝无回复代签裁决`,
      COGNIVEIN_ERROR_CODES.VERIFICATION_UNTRUSTED
    )
    const rawReplyText = matchedChats[0].lastReply ?? ''
    const trimmedReplyText = rawReplyText.trim()
    check(
      trimmedReplyText.length > 0 && trimmedReplyText !== auditBrief.briefMarkdown.trim(),
      `尚未收到盲审官 @${expectedVerifier} 在盲审会话中的实际回复，禁止登记归属于审核者的盲审裁决`,
      COGNIVEIN_ERROR_CODES.VERIFICATION_UNTRUSTED
    )
    const parsedReplyVerdict = parseReviewerVerdict(rawReplyText)
    const parsedLabel = parsedReplyVerdict ?? 'none'
    if (input.verdict === 'passed') {
      check(
        parsedReplyVerdict === 'passed',
        `盲审官 @${expectedVerifier} 的实际回复未给出独立明确通过裁决行（解析结果：${parsedLabel}），禁止登记 passed 签核`,
        COGNIVEIN_ERROR_CODES.VERIFICATION_UNTRUSTED
      )
    } else {
      check(
        parsedReplyVerdict === 'changes_requested',
        `盲审官 @${expectedVerifier} 的实际回复未给出独立明确退回/需修改裁决行（解析结果：${parsedLabel}），禁止登记 changes_requested 裁决`,
        COGNIVEIN_ERROR_CODES.VERIFICATION_UNTRUSTED
      )
    }
    const verifiedReplyHash = createHash('sha256').update(rawReplyText).digest('hex')
    const verifiedReplyEvidence = trimmedReplyText.slice(0, 200)

    const prevWorkLogLen = branch.workLog?.length ?? 0
    const prevBrief = structuredClone(auditBrief)
    auditBrief.verifierBot = expectedVerifier
    auditBrief.verifierStatus = input.verdict
    recordWorkMilestone(sandbox, branch, {
      kind: 'decision',
      status: input.verdict === 'passed' ? 'done' : 'blocked',
      title: `独立盲审结论：${input.verdict === 'passed' ? '通过 (passed)' : '需修改 (changes_requested)'} · @${expectedVerifier}`,
      detail: summary.slice(0, 180),
      evidence: expectedDispatchId!,
      actor: expectedVerifier!
    })
    tick(sandbox, branch)

    // Final write-window guard: re-verify live Git HEAD + worktreeHash AFTER reloading latest storage and IMMEDIATELY BEFORE storage.set!
    try {
      await save(async () => {
        await assertLiveGitMatchesSnapshot(
          snapshot,
          expectedCommitSha,
          COGNIVEIN_ERROR_CODES.VERIFICATION_UNTRUSTED,
          { checkWorktreeHash: true, sandbox }
        )
      })
    } catch (e) {
      if ((e as { code?: string })?.code === COGNIVEIN_ERROR_CODES.VERIFICATION_UNTRUSTED) {
        if (branch.workLog && branch.workLog.length > prevWorkLogLen) {
          branch.workLog.length = prevWorkLogLen
        }
        delete branch.auditBrief
        tick(sandbox, branch)
        try {
          await save()
        } catch {
          // Restore prior in-memory brief only if cleanup save fails
          branch.auditBrief = prevBrief
        }
        await updateGateSnapshotAudit(branchKey, undefined)
      }
      throw e
    }

    await updateGateSnapshotAudit(branchKey, {
      ...trustedAudit!,
      verifierBot: expectedVerifier,
      verifierStatus: input.verdict,
      verifiedVerdict: input.verdict,
      verifiedReplyHash,
      verifiedAt: Date.now(),
      ...(verifiedReplyEvidence ? { verifiedReplyEvidence } : {})
    })
    await syncBoundSnapshot(sandbox, hostBeforeOp, state)
    return { sandbox, branch }
  }

  async function merge(state: State, input: Input<'cognivein.branch.merge'>, save: Save) {
    const { sandbox, branch } = findBranch(state, input)
    const { mergeNode, digest } = mergeBranch(sandbox, branch)
    const result = { sandbox, branch, mergeNode, digest, delivered: false }
    if (input.deliverToMain !== true) return result
    await save() // A second click cannot deliver the same commit twice.
    try {
      const target = sandbox.mainTarget
      const botName = input.mainBot?.trim() || target?.botName || (await settings()).mainBot
      const chatId =
        input.mainChatId?.trim() || (botName === target?.botName ? target.chatId : undefined)
      check(botName && chatId !== 'new', '请指定有效的主线 Bot 和已有聊天')
      await bridge.send({
        botName,
        chatId,
        mode: 'handoff',
        subject: `智脉合回 · ${branch.title.replace(/\s+/g, ' ').slice(0, 80)}`,
        body: digest
      })
      return { ...result, delivered: true }
    } catch (e) {
      return { ...result, deliveryError: errorText(e) }
    }
  }

  function hasWorkingDispatchLink(items: readonly LiveBotItem[]): boolean {
    for (const item of items) {
      const itemStatus = (item.status || '').trim().toLowerCase()
      if (itemStatus === 'done' || itemStatus === 'canceled' || itemStatus === 'cancelled') {
        continue
      }
      for (const link of item.links ?? []) {
        if (link.kind?.trim().toLowerCase() !== 'dispatch') continue
        const st = (link.state || '').trim().toLowerCase()
        if (st === 'working' || st === 'running') return true
      }
    }
    return false
  }

  function collectWorkingDispatchRefs(items: readonly LiveBotItem[]): Set<string> {
    const refs = new Set<string>()
    for (const item of items) {
      const itemStatus = (item.status || '').trim().toLowerCase()
      if (itemStatus === 'done' || itemStatus === 'canceled' || itemStatus === 'cancelled') {
        continue
      }
      for (const link of item.links ?? []) {
        if (link.kind?.trim().toLowerCase() !== 'dispatch') continue
        const st = (link.state || '').trim().toLowerCase()
        if (st === 'working' || st === 'running') {
          const ref = link.ref?.trim() || ''
          const latest = typeof link.latest === 'string' ? link.latest.trim() : ''
          const dispatchIdentity = ref || latest ? `${ref}::${latest}` : link.title?.trim() || ''
          refs.add(`${item.number}:${dispatchIdentity}`)
        }
      }
    }
    return refs
  }

  function showCacheKey(item: LiveBotItem): string {
    return `${item.number}:${item.uid?.trim() ?? ''}`
  }

  async function refreshLiveMissions(opts?: { force?: boolean }): Promise<void> {
    if (!hasLiveMissionBridge()) return
    const isForced = opts?.force === true
    if (liveRefreshInFlight) {
      if (isForced && !liveRefreshInFlightIsForced) {
        if (liveRefreshDebounceTimer !== null) {
          clearTimeout(liveRefreshDebounceTimer)
          liveRefreshDebounceTimer = null
          liveRefreshScheduledFireAt = null
        }
        pendingForcedRefresh = false
        if (!queuedForcedRefreshPromise) {
          queuedForcedRefreshPromise = liveRefreshInFlight
            .catch(() => {})
            .then(() => {
              queuedForcedRefreshPromise = null
              return refreshLiveMissions({ force: true })
            })
        }
        return queuedForcedRefreshPromise
      }
      return liveRefreshInFlight
    }
    const effectiveCooldown = getEffectiveLiveCooldownMs()
    if (
      !isForced &&
      liveSyncMeta.lastSyncedAt !== null &&
      Date.now() - liveSyncMeta.lastSyncedAt < effectiveCooldown
    ) {
      return
    }
    if (liveRefreshDebounceTimer !== null) {
      clearTimeout(liveRefreshDebounceTimer)
      liveRefreshDebounceTimer = null
      liveRefreshScheduledFireAt = null
    }
    pendingForcedRefresh = false
    firstPendingEventAt = null
    const exec = async () => {
      liveSyncMeta = { ...liveSyncMeta, syncing: true }
      const errors: string[] = []
      let reusableManualState: State | null = null
      try {
        const useSharedBotList =
          !bridge.listActiveBots || bridge.listActiveBots[DEFAULT_LIST_ACTIVE_BOTS] === true
        const botsRes = await Promise.allSettled([
          useSharedBotList
            ? fetchAllBots(isForced, 'live').then((all) => all.filter((b) => !b.paused))
            : bridge.listActiveBots!()
        ]).then((r) => r[0])

        if (botsRes.status === 'rejected') {
          // NEVER falsely wipe warm cache when bot list fails.
          errors.unshift(errorText(botsRes.reason))
          liveSyncMeta = {
            ...liveSyncMeta,
            syncing: false,
            error: errors[0] || '读取 Bot 列表失败'
          }
        } else {
          const activeBots: BotInfo[] = botsRes.value
          const activeBotNames = new Set(activeBots.map((b) => b.name))
          for (const cachedBotName of Array.from(cachedItemsByBot.keys())) {
            if (!activeBotNames.has(cachedBotName)) {
              cachedItemsByBot.delete(cachedBotName)
            }
          }

          const rawItems: LiveBotItem[] = []
          const freshCompleteBots = new Set<string>()
          const freshlyListedItemKeys = new Set<string>()
          let allItemQueriesFailed = activeBots.length > 0
          let anyItemQueryFailed = false
          let itemsTruncated = false

          if (activeBots.length > 0) {
            const itemResults = await mapWithConcurrency(
              activeBots,
              liveMaxConcurrency,
              async (b) => {
                if (bridge.listBotItemsDetailed) {
                  return bridge.listBotItemsDetailed(
                    b.name,
                    ['in_progress', 'waiting', 'needs_you'],
                    { limit: 15, maxPages: 4, maxItems: 60 }
                  )
                }
                const items = await bridge.listBotItems!(
                  b.name,
                  ['in_progress', 'waiting', 'needs_you'],
                  15
                )
                return { items, truncated: false }
              }
            )
            for (let bi = 0; bi < itemResults.length; bi += 1) {
              const botName = activeBots[bi].name
              const res = itemResults[bi]
              if (res.status === 'fulfilled') {
                allItemQueriesFailed = false
                cachedItemsByBot.set(botName, [...res.value.items])
                rawItems.push(...res.value.items)
                if (res.value.truncated) {
                  itemsTruncated = true
                } else {
                  freshCompleteBots.add(botName.trim().toLowerCase())
                }
                for (const listedItem of res.value.items) {
                  freshlyListedItemKeys.add(showCacheKey(listedItem))
                }
              } else {
                anyItemQueryFailed = true
                const msg = errorText(res.reason)
                if (/not[_\s-]?found|unknown\s+bot|找不到|no\s+such\s+bot/i.test(msg)) {
                  liveBotsValidUntil = 0
                }
                errors.push(msg)
                // Preserve warm cached items for the failed bot instead of wiping them.
                const prevCached = cachedItemsByBot.get(botName)
                if (prevCached?.length) rawItems.push(...prevCached)
              }
            }
          }

          if (allItemQueriesFailed && activeBots.length > 0) {
            liveSyncMeta = {
              ...liveSyncMeta,
              syncing: false,
              error: errors[0] || '读取 Bot 任务失败'
            }
          } else {
            const deduped = deduplicateLiveItems(rawItems)
            if (!anyItemQueryFailed) {
              const activeKeys = new Set(deduped.map(showCacheKey))
              for (const [k, cachedEntry] of Array.from(showDetailCache.entries())) {
                if (!activeKeys.has(k)) {
                  recordClosedDispatchLinksForItem(cachedEntry.detail, true)
                  showDetailCache.delete(k)
                }
              }
            }

            const byActivity = [...deduped].sort((a, b) => {
              const ta = Math.max(a.lastActivityAt ?? 0, a.updatedAt ?? 0, a.createdAt ?? 0)
              const tb = Math.max(b.lastActivityAt ?? 0, b.updatedAt ?? 0, b.createdAt ?? 0)
              return tb - ta || b.number - a.number
            })

            const hasWorktreeBridge = Boolean(
              bridge.listLiveWorktreesDetailed || bridge.listLiveWorktrees
            )
            const shouldFetchWorktrees =
              hasWorktreeBridge &&
              (isForced ||
                (deduped.length > 0 &&
                  (hasWorkingDispatchLink(deduped) ||
                    Date.now() - cachedWorktreesAt >= WORKTREE_PS_IDLE_TTL_MS)))

            if (deduped.length === 0 && !shouldFetchWorktrees) {
              cachedWorktrees = []
              cachedWorktreesTruncated = false
              cachedWorktreesAt = 0
            }

            const worktreePromise = shouldFetchWorktrees
              ? (bridge.listLiveWorktreesDetailed
                  ? bridge.listLiveWorktreesDetailed('24h', 30)
                  : bridge.listLiveWorktrees!('24h', 30).then((wt) => ({
                      worktrees: wt,
                      truncated: false,
                      partial: false
                    }))
                )
                  .then((value) => ({ status: 'fulfilled' as const, value }))
                  .catch((reason) => ({ status: 'rejected' as const, reason }))
              : Promise.resolve(null)

            const reconcileExplicitListFieldsIntoDetail = (
              baseItem: LiveBotItem,
              targetDetail: LiveBotItem
            ): void => {
              if (baseItem.status) targetDetail.status = baseItem.status
              if (baseItem.links !== undefined && baseItem.links.length === 0) {
                targetDetail.links = []
              }
              const listHasQuestion =
                baseItem.hasQuestion === true ||
                Object.prototype.hasOwnProperty.call(baseItem, 'question')
              if (listHasQuestion) {
                if (baseItem.question) targetDetail.question = structuredClone(baseItem.question)
                else delete targetDetail.question
              } else if ((baseItem.status || '').trim().toLowerCase() !== 'needs_you') {
                delete targetDetail.question
              }
              const listHasWait =
                baseItem.hasWait === true || Object.prototype.hasOwnProperty.call(baseItem, 'wait')
              if (listHasWait) {
                if (baseItem.wait) targetDetail.wait = structuredClone(baseItem.wait)
                else delete targetDetail.wait
              } else if ((baseItem.status || '').trim().toLowerCase() !== 'waiting') {
                delete targetDetail.wait
              }
            }

            // Capture pre-reconciliation cached `show` details so if `show` later closes an item
            // with `links: []` (even after list cleared `links: []`), we still retain ALL known
            // dispatch keys from the same-identity cached `show` entry for Tier-0 exclusion.
            const preReconcileCachedShowByKey = new Map<string, LiveBotItem>()

            // Reconcile explicit list clears (`links: []`, `question: null`, `wait: null`, status
            // transitions) against cached `show` entries BEFORE the top-N `show` budget filter so
            // items outside the top-8 budget AND items whose `show` fails during a forced or
            // truncated refresh can NEVER resurrect stale fields on a later omitted-field cycle.
            for (const baseItem of byActivity) {
              const key = showCacheKey(baseItem)
              if (!freshlyListedItemKeys.has(key)) continue
              const cachedEntry = showDetailCache.get(key)
              const statusLower = (baseItem.status || '').trim().toLowerCase()
              if (
                statusLower === 'done' ||
                statusLower === 'canceled' ||
                statusLower === 'cancelled'
              ) {
                if (cachedEntry) {
                  recordClosedDispatchLinksForItem(cachedEntry.detail, true)
                  showDetailCache.delete(key)
                }
                recordClosedDispatchLinksForItem(baseItem, true)
                continue
              }
              if (!cachedEntry) continue
              preReconcileCachedShowByKey.set(key, structuredClone(cachedEntry.detail))
              const reconciled = structuredClone(cachedEntry.detail)
              reconcileExplicitListFieldsIntoDetail(baseItem, reconciled)
              showDetailCache.set(key, {
                ...cachedEntry,
                detail: reconciled
              })
            }

            const detailedByNumber = new Map<number, LiveBotItem>(deduped.map((i) => [i.number, i]))
            const itemsToFetch: LiveBotItem[] = []
            if (bridge.showBotItem && byActivity.length > 0) {
              const topItems = byActivity.slice(0, liveMaxDetailItems)
              for (const baseItem of topItems) {
                const key = showCacheKey(baseItem)
                const ownerBotLower = (baseItem.owner?.name?.trim() || '').toLowerCase()
                const listWasFreshComplete =
                  freshlyListedItemKeys.has(key) &&
                  (ownerBotLower ? freshCompleteBots.has(ownerBotLower) : !anyItemQueryFailed)
                const cachedEntry = showDetailCache.get(key)
                const hasVersionToken =
                  baseItem.version !== undefined || Boolean(baseItem.lastEventId?.trim())
                const canReuseShowCache =
                  !isForced &&
                  listWasFreshComplete &&
                  hasVersionToken &&
                  cachedEntry !== undefined &&
                  cachedEntry.version === baseItem.version &&
                  (cachedEntry.lastEventId ?? '') === (baseItem.lastEventId ?? '') &&
                  cachedEntry.updatedAt === baseItem.updatedAt
                if (canReuseShowCache) {
                  const reused = structuredClone(cachedEntry.detail)
                  reconcileExplicitListFieldsIntoDetail(baseItem, reused)
                  detailedByNumber.set(baseItem.number, reused)
                } else {
                  itemsToFetch.push(baseItem)
                }
              }
            }

            // Capture all active working/running dispatch identities (`ref::latest`) known BEFORE
            // `bot item show` runs. When `list` omitted `links` (`links === undefined`), fall back
            // to any already-reconciled `showDetailCache` entry so forced refreshes don't fire a
            // redundant double `ps` for an unchanged dispatch, while ANY new `ref` or changed
            // string `latest` STILL triggers a post-`show` fresh `ps`.
            const preShowItemsSnapshot = Array.from(detailedByNumber.values()).map((item) => {
              if (item.links === undefined) {
                const cached = showDetailCache.get(showCacheKey(item))
                if (cached) return cached.detail
              }
              return item
            })
            const preShowWorkingDispatchRefs = collectWorkingDispatchRefs(preShowItemsSnapshot)

            const [detailResults, wtRes] = await Promise.all([
              itemsToFetch.length > 0
                ? mapWithConcurrency(itemsToFetch, liveMaxConcurrency, (item) =>
                    bridge.showBotItem!(item.number)
                  )
                : Promise.resolve([]),
              worktreePromise
            ])

            const preShowWorktrees =
              wtRes && wtRes.status === 'fulfilled' ? wtRes.value.worktrees : null
            const preShowObservedPaneKeys = new Set<string>()
            if (preShowWorktrees) {
              for (const wt of preShowWorktrees) {
                if (wt.hostId?.trim() !== 'local') continue
                const wtId = wt.worktreeId?.trim() || ''
                for (const agent of wt.agents) {
                  if (agent.hostId && agent.hostId.trim() !== 'local') continue
                  const st = (agent.state ?? '').trim().toLowerCase()
                  if (
                    st !== 'working' &&
                    st !== 'running' &&
                    st !== 'busy' &&
                    st !== 'active' &&
                    st !== 'thinking'
                  ) {
                    continue
                  }
                  const paneKey = agent.paneKey?.trim() || ''
                  if (paneKey) {
                    preShowObservedPaneKeys.add(`pane:local:${wtId}:${paneKey}`)
                  }
                }
              }
            }
            const closedAttributionSourcesThisCycle: Array<{
              allSources: LiveBotItem[]
              freshThisCycleSources: LiveBotItem[]
            }> = []
            const attributeClosedSourcesAgainstWorktrees = (
              sources: ReadonlyArray<{
                allSources: LiveBotItem[]
                freshThisCycleSources: LiveBotItem[]
              }>,
              targetWorktrees: readonly LiveWorktreeInfo[],
              skipObservedPaneKeys?: ReadonlySet<string>
            ): void => {
              if (sources.length === 0 || targetWorktrees.length === 0) return
              for (const entry of sources) {
                // Step A (Exact owner proof): match exact dispatchId, dispatchRef, loftSessionId,
                // or explicit non-conflicting worktree Bot-Item (number, uid) links.
                // Never reverse-stamp a reused pane's new loftSessionId (or overwrite an existing
                // pane->priorSessionId record) solely from a pane-only closing link;
                // closedDispatchOwnersByToken already holds the closed pane key for closed-pane
                // exclusion + same-title ambiguity protection.
                for (const src of entry.allSources) {
                  if (!src.links?.length) continue
                  const closedOwners = collectSnapshotAgentOwners(
                    [{ ...src, status: 'in_progress' }],
                    targetWorktrees,
                    {
                      allBotListsHealthy: false,
                      worktreeListComplete: false,
                      agentProvenanceByKey: observedAgentOwnerByKey,
                      completedDispatchOwnersByToken: closedDispatchOwnersByToken
                    }
                  )
                  recordMatchedAgentOwners(closedOwners.filter(isExactDispatchOrSessionOwnerMatch))
                }

                // Step B (Active claim on THIS cycle's fresh list or closing show):
                // If closing item B's own fresh this-cycle list or closing show explicitly
                // claimed a pane key whose agent has a different loftSessionId without exact ID /
                // worktree Bot-Item proof, record that session as ambiguous (retained in Tier-0
                // same-title ambiguity counts so C can never win, excluded from winning Tier-0
                // itself, without overwriting pane->priorSessionId).
                // When running on post-show worktrees, skip panes that ALREADY had a working
                // agent in preShowWorktrees so a genuine post-show handoff from session_B to a
                // brand-new session_A on that pane is never falsely flagged ambiguous.
                for (const src of entry.freshThisCycleSources) {
                  const freshClosedOwners = collectSnapshotAgentOwners(
                    [{ ...src, status: 'in_progress' }],
                    targetWorktrees,
                    {
                      allBotListsHealthy: false,
                      worktreeListComplete: false,
                      agentProvenanceByKey: observedAgentOwnerByKey,
                      completedDispatchOwnersByToken: closedDispatchOwnersByToken
                    }
                  )
                  for (const rec of freshClosedOwners) {
                    if (rec.viaTier0) continue
                    if (isExactDispatchOrSessionOwnerMatch(rec)) continue
                    if (rec.explicitWorktreeItemMismatch) continue
                    if (skipObservedPaneKeys && skipObservedPaneKeys.size > 0) {
                      const paneRecordKey = rec.keys.find((k) => k.startsWith('pane:'))
                      if (paneRecordKey && skipObservedPaneKeys.has(paneRecordKey)) continue
                    }
                    const sessionKey = rec.keys.find((k) => k.startsWith('session:'))
                    if (sessionKey) {
                      addBoundedSetEntry(
                        ambiguousClosedSessionKeys,
                        sessionKey,
                        MAX_AMBIGUOUS_CLOSED_SESSIONS
                      )
                    }
                  }
                }
              }
            }

            let worktrees: LiveWorktreeInfo[] = cachedWorktrees
            let worktreesTruncated = cachedWorktreesTruncated
            let worktreePsAttemptedThisCycle = shouldFetchWorktrees
            let worktreePsFetchedThisCycle = false
            let worktreePsComplete = false
            if (wtRes) {
              if (wtRes.status === 'fulfilled') {
                worktrees = wtRes.value.worktrees
                worktreesTruncated = wtRes.value.truncated === true
                worktreePsComplete = wtRes.value.truncated !== true && wtRes.value.partial !== true
                worktreePsFetchedThisCycle = true
                cachedWorktrees = worktrees
                cachedWorktreesTruncated = worktreesTruncated
                cachedWorktreesAt = Date.now()
              } else {
                errors.push(errorText(wtRes.reason))
                worktrees = []
                worktreesTruncated = false
                worktreePsComplete = false
                worktreePsFetchedThisCycle = false
              }
            }

            const identityConflictedItemKeys = new Set<string>()
            for (let i = 0; i < detailResults.length; i += 1) {
              const res = detailResults[i]
              const baseItem = itemsToFetch[i]
              if (res.status === 'rejected') {
                errors.push(`任务 #${baseItem.number} 详情读取失败：${errorText(res.reason)}`)
                continue
              }
              if (!res.value) {
                errors.push(`任务 #${baseItem.number} 详情为空，已保留列表数据`)
                continue
              }
              const detailItem = res.value
              const numberMismatch = detailItem.number !== baseItem.number
              const uidMismatch = Boolean(
                baseItem.uid && detailItem.uid && baseItem.uid !== detailItem.uid
              )
              if (numberMismatch || uidMismatch) {
                errors.push(`任务 #${baseItem.number} 详情身份不一致，已保留列表数据`)
                identityConflictedItemKeys.add(showCacheKey(baseItem))
                continue
              }
              const detailHasQuestion =
                detailItem.hasQuestion === true ||
                Object.prototype.hasOwnProperty.call(detailItem, 'question')
              const detailHasWait =
                detailItem.hasWait === true ||
                Object.prototype.hasOwnProperty.call(detailItem, 'wait')
              const nextStatusLower = (detailItem.status || baseItem.status || '')
                .trim()
                .toLowerCase()
              const mergedQuestion = detailHasQuestion
                ? (detailItem.question ?? undefined)
                : nextStatusLower !== 'needs_you'
                  ? undefined
                  : (baseItem.question ?? undefined)
              const mergedWait = detailHasWait
                ? (detailItem.wait ?? undefined)
                : nextStatusLower !== 'waiting'
                  ? undefined
                  : (baseItem.wait ?? undefined)
              const mergedDetail: LiveBotItem = {
                ...baseItem,
                ...detailItem,
                owner: detailItem.owner ?? baseItem.owner,
                assignee: detailItem.assignee ?? baseItem.assignee,
                chat: detailItem.chat ?? baseItem.chat,
                links: detailItem.links !== undefined ? detailItem.links : baseItem.links,
                events: detailItem.events !== undefined ? detailItem.events : baseItem.events
              }
              if (mergedQuestion) mergedDetail.question = mergedQuestion
              else delete mergedDetail.question
              if (mergedWait) mergedDetail.wait = mergedWait
              else delete mergedDetail.wait
              delete mergedDetail.hasQuestion
              delete mergedDetail.hasWait
              detailedByNumber.set(baseItem.number, mergedDetail)

              // Update per-bot warm cache with post-show verified details so later partial
              // failures never resurrect cleared dispatches (explicit links: []), stale
              // question/wait payloads, or closed items (done/canceled/cancelled).
              const detailStatusLower = (mergedDetail.status || '').trim().toLowerCase()
              const isClosedInDetail =
                detailStatusLower === 'done' ||
                detailStatusLower === 'canceled' ||
                detailStatusLower === 'cancelled'
              const cacheKey = showCacheKey(mergedDetail)
              const baseCacheKey = showCacheKey(baseItem)
              if (isClosedInDetail) {
                const canonicalUid = mergedDetail.uid?.trim() || baseItem.uid?.trim() || undefined
                const withCanonicalIdentity = (src: LiveBotItem): LiveBotItem => ({
                  ...src,
                  number: mergedDetail.number,
                  ...(canonicalUid ? { uid: canonicalUid } : {})
                })
                const closedSources: LiveBotItem[] = [withCanonicalIdentity(baseItem)]
                const seenCachedDetails = new Set<LiveBotItem>()
                const candidateCacheKeys =
                  baseCacheKey === cacheKey ? [cacheKey] : [cacheKey, baseCacheKey]
                for (const candKey of candidateCacheKeys) {
                  for (const cand of [
                    preReconcileCachedShowByKey.get(candKey),
                    showDetailCache.get(candKey)?.detail
                  ]) {
                    if (!cand || seenCachedDetails.has(cand)) continue
                    const compatibleUid =
                      !cand.uid || !canonicalUid || cand.uid.trim() === canonicalUid
                    if (cand.number === mergedDetail.number && compatibleUid) {
                      seenCachedDetails.add(cand)
                      closedSources.push(withCanonicalIdentity(cand))
                    }
                  }
                }
                closedSources.push(withCanonicalIdentity(mergedDetail))

                for (const src of closedSources) {
                  recordClosedDispatchLinksForItem(src, true)
                }
                const freshThisCycleClosedSources: LiveBotItem[] = []
                if (freshlyListedItemKeys.has(baseCacheKey) && baseItem.links?.length) {
                  freshThisCycleClosedSources.push(withCanonicalIdentity(baseItem))
                }
                if (detailItem.links?.length) {
                  freshThisCycleClosedSources.push(
                    withCanonicalIdentity({
                      ...baseItem,
                      ...detailItem,
                      owner: detailItem.owner ?? baseItem.owner,
                      assignee: detailItem.assignee ?? baseItem.assignee,
                      links: detailItem.links
                    })
                  )
                }
                const closedAttributionEntry = {
                  allSources: closedSources,
                  freshThisCycleSources: freshThisCycleClosedSources
                }
                closedAttributionSourcesThisCycle.push(closedAttributionEntry)
                if (preShowWorktrees && preShowWorktrees.length > 0) {
                  attributeClosedSourcesAgainstWorktrees([closedAttributionEntry], preShowWorktrees)
                }

                showDetailCache.delete(cacheKey)
                if (baseCacheKey !== cacheKey) {
                  const baseCached = showDetailCache.get(baseCacheKey)?.detail
                  if (
                    baseCached &&
                    baseCached.number === mergedDetail.number &&
                    (!baseCached.uid || !canonicalUid || baseCached.uid.trim() === canonicalUid)
                  ) {
                    showDetailCache.delete(baseCacheKey)
                  }
                }
              } else {
                recordClosedDispatchLinksForItem(mergedDetail, false)
                showDetailCache.delete(cacheKey)
                showDetailCache.set(cacheKey, {
                  version: mergedDetail.version ?? baseItem.version,
                  lastEventId: mergedDetail.lastEventId ?? baseItem.lastEventId,
                  updatedAt: mergedDetail.updatedAt ?? baseItem.updatedAt,
                  detail: structuredClone(mergedDetail)
                })
                while (showDetailCache.size > MAX_SHOW_DETAIL_CACHE) {
                  const oldest = showDetailCache.keys().next().value
                  if (oldest !== undefined) showDetailCache.delete(oldest)
                  else break
                }
              }
              for (const [cachedBotName, cachedList] of cachedItemsByBot.entries()) {
                let changed = false
                const nextList: LiveBotItem[] = []
                for (const cachedItem of cachedList) {
                  const sameNumber = cachedItem.number === mergedDetail.number
                  const compatibleUid =
                    !cachedItem.uid || !mergedDetail.uid || cachedItem.uid === mergedDetail.uid
                  if (sameNumber && compatibleUid) {
                    changed = true
                    if (!isClosedInDetail) {
                      nextList.push(structuredClone(mergedDetail))
                    }
                  } else {
                    nextList.push(cachedItem)
                  }
                }
                if (changed) {
                  cachedItemsByBot.set(cachedBotName, nextList)
                }
              }
            }

            // If `bot item show` discovered a NEW active working dispatch (or changed string
            // `latest`) that was NOT already present before `show` ran — even if a parallel
            // `worktree ps` already ran earlier in this cycle — re-fetch `worktree ps` NOW
            // strictly AFTER `show` completes so a stale pre-handoff `ps` snapshot can NEVER
            // cross-contaminate the newly started dispatch!
            // Also fetch if `worktree ps` was not attempted yet and any working dispatch exists.
            const mergedItems = Array.from(detailedByNumber.values())
            const postShowWorkingDispatchRefs = collectWorkingDispatchRefs(mergedItems)
            const hasNewWorkingDispatchFromShow = Array.from(postShowWorkingDispatchRefs).some(
              (ref) => !preShowWorkingDispatchRefs.has(ref)
            )
            if (hasNewWorkingDispatchFromShow && preShowWorktrees) {
              // Attribute exact Tier-2/Tier-1 ID matches from the pre-`show` `ps` snapshot to their
              // pre-handoff working dispatches (never speculative Tier-0 against unverified
              // pre-`show` list items, which could mis-attribute a brand-new A session if `list`
              // was stale while `ps` already switched to A).
              const preOwners = collectSnapshotAgentOwners(preShowItemsSnapshot, preShowWorktrees, {
                allBotListsHealthy: false,
                worktreeListComplete: false,
                agentProvenanceByKey: observedAgentOwnerByKey,
                completedDispatchOwnersByToken: closedDispatchOwnersByToken
              })
              recordMatchedAgentOwners(preOwners.filter(isExactDispatchOrSessionOwnerMatch))
            }
            if (
              hasWorktreeBridge &&
              (hasNewWorkingDispatchFromShow ||
                (!worktreePsAttemptedThisCycle && hasWorkingDispatchLink(mergedItems)))
            ) {
              worktreePsAttemptedThisCycle = true
              try {
                const freshWt = bridge.listLiveWorktreesDetailed
                  ? await bridge.listLiveWorktreesDetailed('24h', 30)
                  : {
                      worktrees: await bridge.listLiveWorktrees!('24h', 30),
                      truncated: false,
                      partial: false
                    }
                worktrees = freshWt.worktrees
                worktreesTruncated = freshWt.truncated === true
                worktreePsComplete = freshWt.truncated !== true && freshWt.partial !== true
                worktreePsFetchedThisCycle = true
                cachedWorktrees = worktrees
                cachedWorktreesTruncated = worktreesTruncated
                cachedWorktreesAt = Date.now()
                if (closedAttributionSourcesThisCycle.length > 0 && worktrees.length > 0) {
                  attributeClosedSourcesAgainstWorktrees(
                    closedAttributionSourcesThisCycle,
                    worktrees,
                    preShowObservedPaneKeys
                  )
                }
              } catch (wtErr) {
                errors.push(errorText(wtErr))
                worktrees = []
                worktreesTruncated = false
                worktreePsComplete = false
                worktreePsFetchedThisCycle = false
              }
            }

            const storedRaw = (await loft.storage.get(STORE_KEY).catch(() => null)) as State | null
            if (storedRaw && Array.isArray(storedRaw.sandboxes) && storedRaw.sandboxes.length > 0) {
              try {
                validateStore(storedRaw)
                reusableManualState = storedRaw
              } catch {
                reusableManualState = null
              }
            }
            const reservedIds = new Set<string>(
              Array.isArray(storedRaw?.sandboxes)
                ? storedRaw.sandboxes
                    .map((s) => (s && typeof s.id === 'string' ? s.id : ''))
                    .filter(Boolean)
                : []
            )

            const allBotListsHealthy = !anyItemQueryFailed && !itemsTruncated
            const projected = projectLiveMissions(mergedItems, worktrees, Date.now(), reservedIds, {
              allBotListsHealthy,
              freshBotNames: freshCompleteBots,
              worktreeListComplete: worktreePsFetchedThisCycle && worktreePsComplete,
              ...(identityConflictedItemKeys.size > 0 ? { identityConflictedItemKeys } : {}),
              ...(observedAgentOwnerByKey.size > 0
                ? { agentProvenanceByKey: observedAgentOwnerByKey }
                : {}),
              ...(closedDispatchOwnersByToken.size > 0
                ? { completedDispatchOwnersByToken: closedDispatchOwnersByToken }
                : {}),
              ...(ambiguousClosedSessionKeys.size > 0 ? { ambiguousClosedSessionKeys } : {})
            })
            recordMatchedAgentOwners(projected.matchedAgentOwners)
            liveSandboxes = projected.sandboxes
            if (activeLiveSandboxId) {
              if (liveSandboxes.some((s) => matchesActiveLiveSandbox(s))) {
                activeLiveTargetRemoved = false
              } else {
                // Keep tracking the removed/re-identified live mission until the user explicitly
                // switches to a local sandbox or promotes another live mission.
                activeLiveTargetRemoved = true
              }
            }
            const combinedError = errors[0] || projected.meta.error
            liveSyncMeta = {
              ...projected.meta,
              syncing: false,
              ...(itemsTruncated ? { truncated: true } : {}),
              ...(worktreesTruncated ? { worktreesTruncated: true } : {}),
              ...(combinedError ? { error: combinedError } : {})
            }
          }
        }
      } catch (e) {
        liveSyncMeta = {
          ...liveSyncMeta,
          syncing: false,
          error: errorText(e)
        }
      } finally {
        liveRefreshInFlight = null
        liveRefreshInFlightIsForced = false
      }
      if (reusableManualState) {
        await announce(reusableManualState).catch(logError)
      } else {
        await run((manualState) => announce(manualState)).catch(logError)
      }
      if (queuedForcedRefreshPromise) {
        refreshPendingAgain = false
      } else if (refreshPendingAgain) {
        refreshPendingAgain = false
        scheduleLiveRefresh(false)
      }
    }

    liveRefreshInFlightIsForced = isForced
    liveRefreshInFlight = exec()
    return liveRefreshInFlight
  }

  function scheduleLiveRefresh(forceAfterDebounce = false) {
    if (!hasLiveMissionBridge()) return
    const now = Date.now()
    if (firstPendingEventAt === null) {
      firstPendingEventAt = now
    }
    if (liveRefreshInFlight) {
      refreshPendingAgain = true
      if (forceAfterDebounce) pendingForcedRefresh = true
      if (liveRefreshDebounceTimer !== null) {
        clearTimeout(liveRefreshDebounceTimer)
        liveRefreshDebounceTimer = null
        liveRefreshScheduledFireAt = null
      }
      return
    }
    if (forceAfterDebounce) {
      pendingForcedRefresh = true
    }
    const useForce = pendingForcedRefresh
    const effectiveCooldown = getEffectiveLiveCooldownMs()
    const effectiveDebounce = getEffectiveLiveDebounceMs()
    const maxWaitMs = getEffectiveLiveMaxWaitMs()
    const maxWaitDeadline = firstPendingEventAt + maxWaitMs
    const cooldownDeadline =
      !useForce && liveSyncMeta.lastSyncedAt !== null
        ? liveSyncMeta.lastSyncedAt + effectiveCooldown
        : 0
    const hardFloor = Math.max(maxWaitDeadline, cooldownDeadline)
    const desiredFireAt = useForce
      ? Math.min(now + effectiveDebounce, maxWaitDeadline)
      : Math.max(cooldownDeadline, Math.min(now + effectiveDebounce, maxWaitDeadline))
    const delay = Math.max(0, desiredFireAt - now)

    // Once the scheduled timer is already at or past the max-wait/cooldown ceiling, keep it
    // armed instead of resetting it so continuous bursts (0.5s / 1.7s) never starve refreshes.
    if (
      liveRefreshDebounceTimer !== null &&
      liveRefreshScheduledFireAt !== null &&
      !forceAfterDebounce &&
      liveRefreshScheduledFireAt <= desiredFireAt &&
      desiredFireAt >= hardFloor
    ) {
      return
    }

    if (liveRefreshDebounceTimer !== null) {
      clearTimeout(liveRefreshDebounceTimer)
      liveRefreshDebounceTimer = null
      liveRefreshScheduledFireAt = null
    }

    liveRefreshScheduledFireAt = desiredFireAt
    liveRefreshDebounceTimer = setTimeout(() => {
      liveRefreshDebounceTimer = null
      liveRefreshScheduledFireAt = null
      const shouldForce = pendingForcedRefresh
      if (liveRefreshInFlight) {
        refreshPendingAgain = true
        return
      }
      // If cooldown grew while waiting (e.g. crossing the 60s active -> background boundary),
      // re-arm for the remaining cooldown instead of dropping the trailing refresh!
      const currentCooldown = getEffectiveLiveCooldownMs()
      if (!shouldForce && liveSyncMeta.lastSyncedAt !== null) {
        const elapsedNow = Math.max(0, Date.now() - liveSyncMeta.lastSyncedAt)
        if (elapsedNow < currentCooldown) {
          const remaining = Math.max(1, currentCooldown - elapsedNow)
          liveRefreshScheduledFireAt = Date.now() + remaining
          liveRefreshDebounceTimer = setTimeout(() => {
            liveRefreshDebounceTimer = null
            liveRefreshScheduledFireAt = null
            const rearmedForce = pendingForcedRefresh
            pendingForcedRefresh = false
            if (liveRefreshInFlight) {
              refreshPendingAgain = true
              return
            }
            void refreshLiveMissions({ force: rearmedForce })
          }, remaining)
          ;(liveRefreshDebounceTimer as { unref?: () => void }).unref?.()
          return
        }
      }
      pendingForcedRefresh = false
      void refreshLiveMissions({ force: shouldForce })
    }, delay)
    ;(liveRefreshDebounceTimer as { unref?: () => void }).unref?.()
  }

  async function buildStatePayload() {
    const [manualState, { bots }, context, metaStore] = await Promise.all([
      run((state) => state),
      fastList(),
      workspace().catch(() => null),
      loadGateMetaStore()
    ])
    const verifiedAuditBranches: Record<string, boolean> = {}
    for (const s of manualState.sandboxes) {
      for (const b of s.branches) {
        if (b.auditBrief?.verifierStatus !== 'passed') continue
        const branchKey = `${s.id}/${b.id}`
        const snap = metaStore.branches[branchKey]
        const audit = snap?.version === 2 ? snap.audit : undefined
        const hasVerifiedLedgerVerdict = Boolean(
          audit &&
          ((audit.verifiedVerdict === 'passed' &&
            Boolean(audit.verifiedReplyHash) &&
            Boolean(audit.verifiedReplyEvidence)) ||
            (!audit.verifiedVerdict &&
              typeof audit.verifiedReplyEvidence === 'string' &&
              parseReviewerVerdict(audit.verifiedReplyEvidence) === 'passed'))
        )
        const isHostVerified = Boolean(
          snap &&
          snap.version === 2 &&
          b.gateReport &&
          snap.checkedAt === b.gateReport.checkedAt &&
          snap.reportStatus === 'pass' &&
          (snap.commitSha ?? '') === (b.gateReport.commitSha ?? '') &&
          audit &&
          audit.checkId === snap.checkId &&
          audit.generatedAt === b.auditBrief.generatedAt &&
          audit.commitSha === (b.auditBrief.commitSha ?? '') &&
          audit.verifierStatus === 'passed' &&
          audit.verifierBot &&
          audit.verifierBot.trim().toLowerCase() ===
            (b.auditBrief.verifierBot ?? '').trim().toLowerCase() &&
          audit.verifierDispatchId &&
          audit.verifierDispatchId === b.auditBrief.verifierDispatchId &&
          hasVerifiedLedgerVerdict &&
          hasValidHostAuthorDispatch(metaStore, branchKey, b)
        )
        verifiedAuditBranches[branchKey] = isHostVerified
      }
    }
    const fileBaselines: Record<
      string,
      {
        mainNodeIds: string[]
        branches: Record<
          string,
          { replyIds: string[]; workLogIds: string[]; artifactIds: string[] }
        >
      }
    > = {}
    if (metaStore.fileBaselines) {
      for (const [sbId, fb] of Object.entries(metaStore.fileBaselines)) {
        const branches: Record<
          string,
          { replyIds: string[]; workLogIds: string[]; artifactIds: string[] }
        > = {}
        for (const [brId, brFb] of Object.entries(fb.branches)) {
          branches[brId] = {
            replyIds: Object.keys(brFb.replies),
            workLogIds: Object.keys(brFb.workLog),
            artifactIds: Object.keys(brFb.artifacts)
          }
        }
        fileBaselines[sbId] = {
          mainNodeIds: Object.keys(fb.mainNodes),
          branches
        }
      }
    }
    return {
      state: mergeStateWithLive(manualState),
      bots,
      workspace: context,
      verifiedAuditBranches,
      migrationSkippedDueToQuota: lastMigrationSkippedDueToQuota,
      fileBaselines,
      liveMeta: structuredClone(liveSyncMeta)
    }
  }

  const bases = new Map<string, Sandbox>()
  const panels = loft.panels
  panels.handle('cognivein.state.get', async (input) => {
    markUiActivity()
    if (input?.refreshIfStale === true && hasLiveMissionBridge()) {
      await refreshLiveMissions({ force: false })
    }
    return buildStatePayload()
  })
  panels.handle('cognivein.refreshLiveMissions', async (input) => {
    markUiActivity()
    await refreshLiveMissions({ force: input?.force !== false })
    return buildStatePayload()
  })
  panels.handle('cognivein.promoteLiveMission', (input, ctx) => {
    markUiActivity()
    return run(async (state, save) => {
      reconcileLiveSandboxIds(state)
      const targetId = required(input?.sandboxId ?? '', '实时任务 ID')
      const live = findLiveSandbox(targetId)
      check(live, '找不到指定实时任务，请先刷新实时任务列表')
      const expectedItemUid =
        typeof input?.expectedItemUid === 'string' ? input.expectedItemUid.trim() : ''
      let trackedDowngradeUid =
        unverifiedDowngradeUidBySandboxId.get(live.id) ||
        (live.id === activeLiveSandboxId && activeLiveSandboxUid ? activeLiveSandboxUid : '')
      if (!expectedItemUid) {
        const itemNum = live.liveMission?.itemNumber
        check(
          !conflictedIdentityBySandboxId.has(live.id) &&
            !(itemNum !== undefined && conflictedIdentityByItemNumber.has(itemNum)),
          '实时任务历史镜像存在多个冲突 UID，请刷新并确认身份后再另存为可编辑沙盘',
          COGNIVEIN_ERROR_CODES.ITEM_UID_MISMATCH
        )
        if (live.liveMission) {
          const localWs = await activeLocalWorkspace()
          if (localWs) {
            const liveStem = `cognivein-${live.id.replace(/[^a-zA-Z0-9_.~-]/g, '_')}`
            const legacyScan = await inspectLegacyRootLiveUid(
              resolve(localWs.path),
              null,
              liveStem,
              live.liveMission.itemNumber
            )
            if (legacyScan.kind === 'conflict') {
              conflictedIdentityBySandboxId.add(live.id)
              conflictedIdentityByItemNumber.add(live.liveMission.itemNumber)
              unverifiedDowngradeUidBySandboxId.delete(live.id)
              knownLiveUidByItemNumber.delete(live.liveMission.itemNumber)
              check(
                false,
                '实时任务历史镜像存在多个冲突 UID，请刷新并确认身份后再另存为可编辑沙盘',
                COGNIVEIN_ERROR_CODES.ITEM_UID_MISMATCH
              )
            }
            if (legacyScan.kind === 'unique') {
              if (trackedDowngradeUid && trackedDowngradeUid !== legacyScan.uid) {
                conflictedIdentityBySandboxId.add(live.id)
                conflictedIdentityByItemNumber.add(live.liveMission.itemNumber)
                unverifiedDowngradeUidBySandboxId.delete(live.id)
                knownLiveUidByItemNumber.delete(live.liveMission.itemNumber)
                check(
                  false,
                  '实时任务历史镜像存在多个冲突 UID，请刷新并确认身份后再另存为可编辑沙盘',
                  COGNIVEIN_ERROR_CODES.ITEM_UID_MISMATCH
                )
              }
              trackedDowngradeUid = trackedDowngradeUid || legacyScan.uid
            }
          }
        }
      }
      const effectiveExpectedUid = expectedItemUid || trackedDowngradeUid
      if (effectiveExpectedUid) {
        const currentItemUid = live.liveMission?.itemUid?.trim() ?? ''
        check(
          currentItemUid === effectiveExpectedUid,
          '实时任务身份已变更（UID 不匹配），请刷新后再另存为可编辑沙盘',
          COGNIVEIN_ERROR_CODES.ITEM_UID_MISMATCH
        )
      }
      const startLiveSelectionEpoch = liveSelectionEpoch
      const promoted = promoteLiveSandbox(live, Date.now())
      insert(state, promoted)
      // Persist to STORE_KEY FIRST before switching active selection so too_large leaves
      // active selection untouched.
      await save()
      unverifiedDowngradeUidBySandboxId.delete(live.id)
      conflictedIdentityBySandboxId.delete(live.id)
      if (live.liveMission) {
        conflictedIdentityByItemNumber.delete(live.liveMission.itemNumber)
      }
      clearActiveLiveSelection(startLiveSelectionEpoch)
      const prevFilePath = promoted.filePath
      const prevPromotedUpdatedAt = promoted.updatedAt
      const prevStateUpdatedAt = state.updatedAt
      const openResult = await open(state, promoted)
      let openError = openResult.error
      let pathPersistWarning: string | undefined
      if (promoted.filePath !== prevFilePath) {
        try {
          await save()
        } catch (pathErr) {
          // Non-fatal: promoted sandbox is already persisted in STORE_KEY; restore in-memory
          // filePath and timestamps to match prior committed snapshot so run()'s trailing save()
          // is a no-op and never issues a 3rd save attempt.
          if (prevFilePath === undefined) delete promoted.filePath
          else promoted.filePath = prevFilePath
          promoted.updatedAt = prevPromotedUpdatedAt
          state.updatedAt = prevStateUpdatedAt
          logError(pathErr)
          pathPersistWarning = `路径记录未持久化：${errorText(pathErr)}`
          if (!openError) {
            openError = pathPersistWarning
          }
        }
      }
      return {
        ok: true,
        sandbox: structuredClone(promoted),
        state: mergeStateWithLive(state),
        opened: openResult.opened,
        ...(openError && { openError }),
        ...(pathPersistWarning && { pathPersistWarning })
      }
    }, ctx.signal)
  })
  panels.handle('cognivein.bots.list', (input) => list(input?.refresh))
  panels.handle('cognivein.bots.chats', async (input) => {
    try {
      return { chats: await bridge.chats(input.botName) }
    } catch (e) {
      return { chats: [], error: errorText(e) }
    }
  })

  async function create(state: State, input: Input<'cognivein.sandbox.create'>, save: Save) {
    const mainBot = input.mainBot?.trim() || (await settings()).mainBot
    const startLiveSelectionEpoch = liveSelectionEpoch
    const prevActiveSandboxId = state.activeSandboxId
    const created = insert(state, createSandbox({ ...input, mainBot }))
    try {
      await save()
    } catch (err) {
      state.activeSandboxId = prevActiveSandboxId
      throw err
    }
    clearActiveLiveSelection(startLiveSelectionEpoch)
    return { sandbox: created.sandbox, state: mergeStateWithLive(created.state) }
  }
  panels.handle('cognivein.sandbox.create', (input, ctx) =>
    run((state, save) => create(state, input, save), ctx.signal)
  )
  panels.handle('cognivein.sandbox.select', (input, ctx) =>
    run(async (state, save) => {
      reconcileLiveSandboxIds(state)
      const live = findLiveSandbox(input.sandboxId)
      if (live) {
        setActiveLiveSelection(live, false)
        await announce(state)
        return { state: mergeStateWithLive(state) }
      }
      // Validate requested manual sandbox and persist BEFORE clearing live read-only protection.
      const manualTarget = findSandbox(state, input.sandboxId)
      const startLiveSelectionEpoch = liveSelectionEpoch
      const prevActiveSandboxId = state.activeSandboxId
      state.activeSandboxId = manualTarget.id
      try {
        await save()
      } catch (err) {
        state.activeSandboxId = prevActiveSandboxId
        throw err
      }
      clearActiveLiveSelection(startLiveSelectionEpoch)
      await announce(state)
      return { state: mergeStateWithLive(state) }
    }, ctx.signal)
  )
  async function confirmMutuallyVisibleFileBaseline(state: State, editorSandbox: Sandbox) {
    const hostSandbox = state.sandboxes.find((s) => s.id === editorSandbox.id)
    if (!hostSandbox || !hostSandbox.filePath || !isAbsolute(hostSandbox.filePath)) {
      return { confirmed: false, hostSandbox }
    }
    const existingBaseline = await loadFileBaseline(hostSandbox.id, hostSandbox.filePath)
    const nextBaseline = augmentFileBaselineWithMutuallyVisibleIds(
      existingBaseline,
      hostSandbox.filePath,
      hostSandbox,
      editorSandbox
    )
    await persistFileBaseline(nextBaseline, new Set(state.sandboxes.map((s) => s.id)))
    return { confirmed: true, hostSandbox }
  }

  panels.handle('cognivein.sandbox.confirmFileBaseline', (input, ctx) =>
    run(async (state) => {
      const payload = input as { sandbox?: Sandbox } | undefined
      check(payload?.sandbox, '缺少确认基线的沙盘文档')
      reconcileLiveSandboxIds(state)
      if (isLiveMissionSandbox(payload!.sandbox!)) {
        return { confirmed: false }
      }
      const incoming = structuredClone(payload!.sandbox!)
      validateDocument(incoming)
      const { confirmed } = await confirmMutuallyVisibleFileBaseline(state, incoming)
      return { confirmed }
    }, ctx.signal)
  )

  panels.handle('cognivein.sandbox.syncDoc', (input, ctx) =>
    run(async (state, save) => {
      const incoming = structuredClone(input.sandbox)
      validateDocument(incoming)
      reconcileLiveSandboxIds(state)
      if (isLiveMissionSandbox(incoming)) {
        const liveMatch = findLiveSandbox(incoming.id)
        return { sandbox: liveMatch ?? incoming, state: mergeStateWithLive(state) }
      }
      const syncOpts = input as {
        sandbox: Sandbox
        baselineOnly?: boolean
        deferBaselineConfirm?: boolean
        originalDiskBaseline?: Sandbox
      }
      if (syncOpts.baselineOnly === true) {
        const { hostSandbox } = await confirmMutuallyVisibleFileBaseline(state, incoming)
        return { sandbox: hostSandbox ?? incoming, state }
      }
      let diskBaselineDoc: Sandbox | undefined
      if (syncOpts.originalDiskBaseline) {
        diskBaselineDoc = structuredClone(syncOpts.originalDiskBaseline)
        validateDocument(diskBaselineDoc)
      }
      const key = `${ctx.panel.id}/${incoming.id}`
      const i = state.sandboxes.findIndex((s) => s.id === incoming.id)
      const prevBranchById =
        i >= 0 ? new Map(state.sandboxes[i].branches.map((b) => [b.id, structuredClone(b)])) : null
      if (i < 0) {
        // Zero import exemptions (including sb_cognivein_starter_01): strip ALL untrusted
        // externally imported dispatch/gate/strike/audit fields before inserting into host store.
        for (const br of incoming.branches) {
          delete br.dispatch
          delete br.gateReport
          delete br.strikeState
          delete br.auditBrief
        }
      }
      const existingHost = i >= 0 ? state.sandboxes[i] : undefined
      const persistedBaseline =
        existingHost && existingHost.filePath && isAbsolute(existingHost.filePath)
          ? await loadFileBaseline(existingHost.id, existingHost.filePath)
          : undefined
      const sandbox =
        i < 0
          ? incoming
          : syncDocument(
              state.sandboxes[i],
              incoming,
              bases.get(key),
              persistedBaseline
                ? (outside, mine) =>
                    mergeIncomingDocWithFileBaseline(persistedBaseline, outside, mine)
                : undefined
            )
      if (i < 0) insert(state, sandbox)
      else if (!same(sandbox, state.sandboxes[i])) {
        state.sandboxes[i] = sandbox
        if (sandbox.status === 'active') tick(sandbox)
      }
      await save()
      // Whenever workspacePath or assigneeBot changed via syncDoc, invalidate secondary GATE_META_KEY immediately
      if (prevBranchById) {
        for (const br of sandbox.branches) {
          const prev = prevBranchById.get(br.id)
          if (!prev) continue
          const branchKey = `${sandbox.id}/${br.id}`
          if ((prev.workspacePath ?? '') !== (br.workspacePath ?? '')) {
            await deleteGateSnapshot(branchKey)
          } else if (
            prev.assigneeBot.trim().toLowerCase() !== br.assigneeBot.trim().toLowerCase()
          ) {
            await updateGateSnapshotAudit(branchKey, undefined)
            await clearTrustedAuthorDispatch(branchKey)
          }
        }
      }
      // Persist compact file baseline in auxiliary GATE_META_KEY ONLY for items actually present on
      // disk (NEVER inserting host-only unseen items like UNSEEN_NEW or host-replaced locked-branch
      // additions before Editor's `session.flush()` actually succeeds).
      if (sandbox.filePath && isAbsolute(sandbox.filePath)) {
        if (syncOpts.deferBaselineConfirm !== true) {
          await persistFileBaseline(
            buildSyncDocFileBaseline(sandbox.filePath, sandbox, diskBaselineDoc ?? incoming),
            new Set(state.sandboxes.map((s) => s.id))
          )
        } else if (diskBaselineDoc) {
          await persistFileBaseline(
            buildSyncDocFileBaseline(sandbox.filePath, sandbox, diskBaselineDoc),
            new Set(state.sandboxes.map((s) => s.id))
          )
        }
      }
      // Keep a bounded common ancestor per editor instance containing ONLY items actually on disk.
      const baselineRefDoc = diskBaselineDoc ?? incoming
      bases.delete(key)
      bases.set(key, buildSyncDocCommonAncestor(sandbox, baselineRefDoc))
      if (bases.size > 32) bases.delete(bases.keys().next().value!)
      return { sandbox, state: mergeStateWithLive(state) }
    }, ctx.signal)
  )

  panels.handle('cognivein.main.addNode', (input, ctx) =>
    run((state) => {
      assertNotLiveMission(input.sandboxId, state)
      const sandbox = findSandbox(state, input.sandboxId)
      return { sandbox, node: addNode(sandbox, input) }
    }, ctx.signal)
  )
  panels.handle('cognivein.branch.previewBrief', (input) =>
    run((state) => ({
      brief: compileContextBrief(findLiveOrManualSandbox(state, input.sandboxId), input)
    }))
  )
  panels.handle('cognivein.branch.fork', (input, ctx) =>
    run(async (state, save) => {
      assertNotLiveMission(input.sandboxId, state)
      const sandbox = findSandbox(state, input.sandboxId)
      const branch = forkBranch(sandbox, input)
      if (input.dispatchNow === true) {
        return dispatch(state, sandbox, branch, save, input.dispatchMode)
      }
      return { sandbox, branch, dispatched: false }
    }, ctx.signal)
  )
  panels.handle('cognivein.branch.dispatch', (input, ctx) =>
    run((state, save) => {
      assertNotLiveMission(input.sandboxId, state)
      const { sandbox, branch } = findBranch(state, input)
      return dispatch(state, sandbox, branch, save, input.mode, input.customBrief)
    }, ctx.signal)
  )
  panels.handle('cognivein.branch.syncReply', (input, ctx) =>
    run((state) => {
      assertNotLiveMission(input.sandboxId, state)
      const { sandbox, branch } = findBranch(state, input)
      return syncReply(sandbox, branch)
    }, ctx.signal)
  )
  panels.handle('cognivein.branch.addManualReply', (input, ctx) =>
    run((state) => {
      assertNotLiveMission(input.sandboxId, state)
      const pair = findBranch(state, input)
      addReply(pair.sandbox, pair.branch, input.author, input.content, 'manual', input.role)
      return pair
    }, ctx.signal)
  )
  panels.handle('cognivein.branch.addWorkItem', (input, ctx) =>
    run((state) => {
      assertNotLiveMission(input.sandboxId, state)
      const { sandbox, branch } = findBranch(state, input)
      const workItem = addWorkItem(sandbox, branch, input)
      return { sandbox, branch, workItem }
    }, ctx.signal)
  )
  panels.handle('cognivein.branch.toggleWorkItem', (input, ctx) =>
    run((state) => {
      assertNotLiveMission(input.sandboxId, state)
      const { sandbox, branch } = findBranch(state, input)
      const workItem = toggleWorkItem(sandbox, branch, input.workItemId, input.status)
      return { sandbox, branch, workItem }
    }, ctx.signal)
  )
  panels.handle('cognivein.branch.addArtifact', (input, ctx) =>
    run((state) => {
      assertNotLiveMission(input.sandboxId, state)
      const { sandbox, branch } = findBranch(state, input)
      const artifact = addArtifact(sandbox, branch, input)
      return { sandbox, branch, artifact }
    }, ctx.signal)
  )
  panels.handle('cognivein.branch.sendFollowup', (input, ctx) =>
    run((state, save) => {
      assertNotLiveMission(input.sandboxId, state)
      const { sandbox, branch } = findBranch(state, input)
      return sendFollowup(sandbox, branch, input, save)
    }, ctx.signal)
  )
  panels.handle('cognivein.branch.lock', (input, ctx) =>
    run((state) => {
      assertNotLiveMission(input.sandboxId, state)
      const pair = findBranch(state, input)
      lockBranch(pair.sandbox, pair.branch, input)
      return pair
    }, ctx.signal)
  )
  panels.handle('cognivein.branch.reopen', (input, ctx) =>
    run((state) => {
      assertNotLiveMission(input.sandboxId, state)
      const pair = findBranch(state, input)
      reopenBranch(pair.sandbox, pair.branch)
      return pair
    }, ctx.signal)
  )
  panels.handle('cognivein.branch.merge', (input, ctx) =>
    run((state, save) => {
      assertNotLiveMission(input.sandboxId, state)
      return merge(state, input, save)
    }, ctx.signal)
  )
  panels.handle('cognivein.branch.runGate', (input, ctx) =>
    run((state, save) => {
      assertNotLiveMission(input.sandboxId, state)
      const { sandbox, branch } = findBranch(state, input)
      return runBranchGate(state, sandbox, branch, input, save)
    }, ctx.signal)
  )
  panels.handle('cognivein.branch.dispatchRepair', (input, ctx) =>
    run((state, save, reloadLatestStore) => {
      assertNotLiveMission(input.sandboxId, state)
      const { sandbox, branch } = findBranch(state, input)
      return dispatchRepair(state, sandbox, branch, input, save, reloadLatestStore)
    }, ctx.signal)
  )
  panels.handle('cognivein.branch.resetStrike', (input, ctx) =>
    run((state, save) => {
      assertNotLiveMission(input.sandboxId, state)
      const { sandbox, branch } = findBranch(state, input)
      return resetBranchStrike(state, sandbox, branch, input.reason, save)
    }, ctx.signal)
  )
  panels.handle('cognivein.branch.generateAuditBrief', (input, ctx) =>
    run((state, save) => {
      assertNotLiveMission(input.sandboxId, state)
      const { sandbox, branch } = findBranch(state, input)
      return generateBranchAuditBrief(state, sandbox, branch, input, save)
    }, ctx.signal)
  )
  panels.handle('cognivein.branch.dispatchBlindVerify', (input, ctx) =>
    run((state, save, reloadLatestStore) => {
      assertNotLiveMission(input.sandboxId, state)
      const { sandbox, branch } = findBranch(state, input)
      return dispatchBlindVerify(state, sandbox, branch, input, save, reloadLatestStore)
    }, ctx.signal)
  )
  panels.handle('cognivein.branch.recordVerifyVerdict', (input, ctx) =>
    run((state, save) => {
      assertNotLiveMission(input.sandboxId, state)
      const { sandbox, branch } = findBranch(state, input)
      return recordVerifyVerdict(state, sandbox, branch, input, save)
    }, ctx.signal)
  )
  panels.handle('cognivein.sandbox.archive', (input, ctx) =>
    run((state) => {
      assertNotLiveMission(input.sandboxId, state)
      return archive(state, input)
    }, ctx.signal)
  )
  panels.handle('cognivein.sandbox.forkFromArchive', (input, ctx) =>
    run(async (state, save) => {
      assertNotLiveMission(input.archiveSandboxId, state)
      const source = findSandbox(state, input.archiveSandboxId)
      const startLiveSelectionEpoch = liveSelectionEpoch
      const prevActiveSandboxId = state.activeSandboxId
      const forked = insert(state, forkFromArchive(source, input.newTitle, input.newGoal))
      try {
        await save()
      } catch (err) {
        state.activeSandboxId = prevActiveSandboxId
        throw err
      }
      clearActiveLiveSelection(startLiveSelectionEpoch)
      return { sandbox: forked.sandbox, state: mergeStateWithLive(forked.state) }
    }, ctx.signal)
  )
  panels.handle('cognivein.sandbox.exportMarkdown', (input) =>
    run((state) => {
      const sandbox = findLiveOrManualSandbox(state, input.sandboxId)
      return { filename: filename(sandbox), markdown: exportMarkdown(sandbox) }
    })
  )
  panels.handle('cognivein.sandbox.openInEditor', (input, ctx) => {
    markUiActivity()
    return run(async (state, save) => {
      const target = findLiveOrManualSandbox(state, input.sandboxId)
      const result = await open(state, target)
      if (result.opened) {
        if (isLiveMissionSandbox(target)) {
          reconcileLiveSandboxIds(state)
          const targetUid = target.liveMission?.itemUid?.trim() || ''
          const stillLive = liveSandboxes.find(
            (s) =>
              s.id === target.id && (!targetUid || s.liveMission?.itemUid?.trim() === targetUid)
          )
          setActiveLiveSelection(target, !stillLive)
          await announce(state)
        } else if (activeLiveSandboxId !== null || activeLiveTargetRemoved) {
          const startLiveSelectionEpoch = liveSelectionEpoch
          const prevActiveSandboxId = state.activeSandboxId
          if (target.status === 'active') {
            state.activeSandboxId = target.id
          }
          try {
            await save()
          } catch (err) {
            state.activeSandboxId = prevActiveSandboxId
            throw err
          }
          clearActiveLiveSelection(startLiveSelectionEpoch)
          await announce(state)
        }
      }
      return result
    }, ctx.signal)
  })

  loft.commands.register('cognivein.openCanvas', async (args, ctx) => {
    markUiActivity()
    const explicitSandboxId =
      args &&
      typeof args === 'object' &&
      typeof (args as { sandboxId?: unknown }).sandboxId === 'string'
        ? (args as { sandboxId: string }).sandboxId.trim()
        : ''
    if (!explicitSandboxId && hasLiveMissionBridge()) {
      const stale =
        liveSyncMeta.lastSyncedAt === null ||
        Date.now() - liveSyncMeta.lastSyncedAt > openCanvasStaleMs
      if (stale) {
        await raceWithTimeout(refreshLiveMissions({ force: true }), openCanvasRefreshTimeoutMs)
      }
    }
    return run(async (state, save) => {
      reconcileLiveSandboxIds(state)
      const activeLive = findVerifiedActiveLiveSandbox()
      const target = explicitSandboxId
        ? findLiveOrManualSandbox(state, explicitSandboxId)
        : activeLive
          ? activeLive
          : liveSandboxes.length > 0
            ? liveSandboxes[0]
            : findSandbox(state, state.activeSandboxId)
      const result = await open(state, target)
      if (result.opened) {
        if (isLiveMissionSandbox(target)) {
          reconcileLiveSandboxIds(state)
          const targetUid = target.liveMission?.itemUid?.trim() || ''
          const stillLive = liveSandboxes.find(
            (s) =>
              s.id === target.id && (!targetUid || s.liveMission?.itemUid?.trim() === targetUid)
          )
          setActiveLiveSelection(target, !stillLive)
          await announce(state)
        } else if (activeLiveSandboxId !== null || activeLiveTargetRemoved) {
          const startLiveSelectionEpoch = liveSelectionEpoch
          const prevActiveSandboxId = state.activeSandboxId
          if (target.status === 'active') {
            state.activeSandboxId = target.id
          }
          try {
            await save()
          } catch (err) {
            state.activeSandboxId = prevActiveSandboxId
            throw err
          }
          clearActiveLiveSelection(startLiveSelectionEpoch)
          await announce(state)
        }
      }
      return result.opened
        ? '已打开智脉沙盘'
        : [result.error, result.filePath].filter(Boolean).join(' · ')
    }, ctx.signal)
  })
  loft.commands.register('cognivein.newSandbox', (args, ctx) =>
    run(async (state, save) => {
      const input = args as Partial<Input<'cognivein.sandbox.create'>> | undefined
      const { sandbox } = await create(
        state,
        {
          title: input?.title || '新建智脉沙盘',
          goal: input?.goal || '在这里记录主线目标和里程碑。',
          mainBot: input?.mainBot,
          tags: input?.tags
        },
        save
      )
      return `已创建「${sandbox.title}」`
    }, ctx.signal)
  )
  loft.commands.register('cognivein.archiveActive', (_, ctx) =>
    run(async (state) => {
      const effectiveId = resolveCommandActiveId(state)
      assertNotLiveMission(effectiveId, state, { allowRemovedActiveLiveGuard: true })
      const { sandbox, filePath } = await archive(state, {
        sandboxId: findSandbox(state, effectiveId).id,
        writeFile: true
      })
      return `已归档「${sandbox.title}」· ${filePath || '请从归档中手动导出 Markdown'}`
    }, ctx.signal)
  )
  loft.commands.register('cognivein.runGate', (args, ctx) =>
    run(async (state, save) => {
      const input = args as Partial<Input<'cognivein.branch.runGate'>> | undefined
      const isImplicit = !input?.sandboxId
      const targetId = input?.sandboxId ?? resolveCommandActiveId(state)
      assertNotLiveMission(targetId, state, { allowRemovedActiveLiveGuard: isImplicit })
      const sandbox = findSandbox(state, targetId)
      const branch = input?.branchId
        ? sandbox.branches.find((b) => b.id === input.branchId)
        : (sandbox.branches.find((b) => b.status === 'discussing' || b.status === 'draft') ??
          sandbox.branches[0])
      check(branch, '当前沙盘暂无可运行门禁的分叉')
      const { report, strikeState } = await runBranchGate(
        state,
        sandbox,
        branch,
        {
          targetPath: input?.targetPath,
          baseRef: input?.baseRef,
          requireTools: input?.requireTools,
          receiptId: input?.receiptId
        },
        save
      )
      return `门禁完成「${branch.title}」· ${report.status.toUpperCase()} (${report.totalViolations} 违规 · Strike ${strikeState.count}/3)`
    }, ctx.signal)
  )
  loft.commands.register('cognivein.generateAuditBrief', (args, ctx) =>
    run(async (state, save) => {
      const input = args as Partial<Input<'cognivein.branch.generateAuditBrief'>> | undefined
      const isImplicit = !input?.sandboxId
      const targetId = input?.sandboxId ?? resolveCommandActiveId(state)
      assertNotLiveMission(targetId, state, { allowRemovedActiveLiveGuard: isImplicit })
      const sandbox = findSandbox(state, targetId)
      const branch = input?.branchId
        ? sandbox.branches.find((b) => b.id === input.branchId)
        : (sandbox.branches.find((b) => b.status === 'discussing' || b.status === 'locked') ??
          sandbox.branches[0])
      check(branch, '当前沙盘暂无可生成盲审简报的分叉')
      const { auditBrief } = await generateBranchAuditBrief(
        state,
        sandbox,
        branch,
        {
          targetPath: input?.targetPath,
          baseRef: input?.baseRef
        },
        save
      )
      return `已生成冷启动盲审简报「${branch.title}」· ${auditBrief.riskLevel} (${auditBrief.reviewTrack})`
    }, ctx.signal)
  )

  loft.events.on('agent.status.changed', () => {
    if (!hasLiveMissionBridge()) {
      validUntil = 0
    }
    scheduleLiveRefresh(false)
  })
  loft.events.on('workspace.changed', () => {
    void run((state) => announce(state, { forceStatusBar: true }))
    scheduleLiveRefresh(false)
  })
  return run((state) => {
    if (!announced) return announce(state)
  })
    .then(() => {
      if (hasLiveMissionBridge() && !liveOptions.disableInitialAutoRefresh) {
        void refreshLiveMissions({ force: true }).catch(logError)
      }
    })
    .catch(logError)
}

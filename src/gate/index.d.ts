import type {
  AuditBriefRecord,
  BranchStrikeState,
  GateReport,
  GateViolation,
  RepairDispatchMode
} from '../types'

export interface ExecResult {
  exitCode: number
  stdout: string
  stderr: string
  durationMs: number
  errorCode?: string
  timedOut?: boolean
}

export type SafeExecFn = (
  command: string,
  args: string[],
  opts?: {
    cwd?: string
    env?: Record<string, string | undefined>
    home?: string
    timeout?: number
    maxBuffer?: number
  }
) => Promise<ExecResult>

export interface RunGateOptions {
  targetPath: string
  baseRef?: string
  requireTools?: string[]
  oxlintPath?: string
  oxfmtPath?: string
  tscPath?: string
  gitPath?: string
  systemGitPaths?: string[]
  strikeCount?: number
  env?: Record<string, string | undefined>
  home?: string
  exec?: SafeExecFn
}

export interface GateRunWithContextResult {
  report: GateReport
  changedFiles: string[]
  diffStat: string
  repoRoot?: string
  pinnedBaseSha?: string
  isGitRepo?: boolean
  requireTools?: string[]
}

export interface ApplyStrikeResult {
  strikeState: BranchStrikeState
  report: GateReport
  deduplicated: boolean
  downstreamBlockedNotice?: string
}

export declare const GATE_MAX_VIOLATIONS: 30
export declare const ALLOWED_REQUIRE_TOOLS: ReadonlySet<string>
export declare const TRUSTED_SYSTEM_GIT_PATHS: readonly string[]
export declare const EMPTY_TREE_SHA: string
export declare const STRIKE_3_HALTED_CODE: 'STRIKE_3_HALTED'
export declare const SELF_APPROVAL_BLOCKED_CODE: 'SELF_APPROVAL_BLOCKED'
export declare const AUDIT_BRIEF_MAX_BYTES: number
export declare const UNPINNED_LONG_BASE_REF_NOTE: string

export declare function hasControlChars(value: string): boolean
export declare function assertSafeArg(value: string, label?: string): string
export declare function assertSafePathInput(value: string, label?: string): string
export declare function assertSafeRef(ref: string): string
export declare function assertSafeRelPath(relPath: string): string
export declare function isValidCommitSha(value: unknown): boolean
export type TestRunnerProfile = 'agent-loft-plugin' | 'vitest-jest' | 'node' | 'unknown'
export declare function detectTestRunnerProfile(
  repoRoot?: string,
  opts?: { hasPluginManifest?: boolean; packageJsonContent?: string }
): TestRunnerProfile
export declare function isPotentialTestFile(filePath: string): boolean
export declare function isDiscoverableTestFile(
  filePath: string,
  runnerProfile?: TestRunnerProfile,
  opts?: { nodeTestTargets?: string[] }
): boolean
export declare function discoverTowerNodeBinDirs(home?: string): string[]
export declare function buildToolEnv(
  baseEnv?: Record<string, string | undefined>,
  home?: string
): Record<string, string | undefined>
export declare function execSafe(
  command: string,
  args: string[],
  opts?: {
    cwd?: string
    env?: Record<string, string | undefined>
    home?: string
    timeout?: number
    maxBuffer?: number
  }
): Promise<ExecResult>
export declare function discoverGit(opts?: {
  explicitPath?: string
  env?: Record<string, string | undefined>
  home?: string
  systemGitPaths?: string[]
}): { path: string | null; source: string; missingExplicitPath?: string }
export declare function discoverTool(
  tool: string,
  opts?: {
    targetPath?: string
    explicitPath?: string
    envVar?: string
    env?: Record<string, string | undefined>
    home?: string
  }
): { path: string | null; source: string; missingExplicitPath?: string }
export declare function withIsolatedGitIndex<T>(
  repoDir: string,
  fn: (ctx: { gitEnv: Record<string, string | undefined>; tmpIndex?: string }) => Promise<T>,
  opts?: {
    exec?: SafeExecFn
    gitPath?: string
    env?: Record<string, string | undefined>
    home?: string
  }
): Promise<T>
export declare function inspectGitContext(
  targetPath: string,
  requestedBaseRef?: string,
  opts?: {
    exec?: SafeExecFn
    env?: Record<string, string | undefined>
    home?: string
    gitPath?: string
    systemGitPaths?: string[]
  }
): Promise<{
  isGitRepo: boolean
  isUnbornRepo: boolean
  repoRoot: string
  commitSha?: string
  baseRef?: string
  pinnedBaseSha?: string
  diffText: string
  diffStat: string
  numstatAddedLines: number
  numstatByFile: Map<string, { added: number; deleted?: number; isBinary: boolean }>
  renames: Map<string, string>
  changedFiles: string[]
  untrackedFiles: string[]
  deletedFiles: string[]
  typeChangedFiles?: string[]
  stagedDeleteUntrackedConflicts?: string[]
  gitErrors: string[]
}>

export declare function verifyLiveGitHead(
  targetPath: string,
  opts?: {
    exec?: SafeExecFn
    env?: Record<string, string | undefined>
    home?: string
    gitPath?: string
    systemGitPaths?: string[]
  }
): Promise<{ ok: true; repoRoot: string; commitSha: string } | { ok: false; error: string }>

export declare function parseOxlintJson(stdout: string, targetPath: string): GateViolation[] | null
export declare function parseTscDiagnostics(output: string, targetPath: string): GateViolation[]

export declare function parseUnifiedDiff(diffText: string): Array<{
  file: string
  oldFile?: string
  isNew: boolean
  isDeleted: boolean
  hasTruncatedHunk?: boolean
  addedLines: Array<{ line: number; text: string }>
  removedLines: Array<{ line: number; text: string }>
  hunks: Array<{
    oldStart: number
    oldCount: number
    newStart: number
    newCount: number
    added: Array<{ line: number; text: string }>
    removed: Array<{ line: number; text: string }>
    contextLines?: Array<{ line: number; text: string }>
  }>
}>
export declare function syntheticAddedFile(
  file: string,
  content: string
): ReturnType<typeof parseUnifiedDiff>[number]
export declare function syntheticModifiedFile(
  file: string,
  baseContent: string,
  headContent: string
): ReturnType<typeof parseUnifiedDiff>[number]

export declare function scanJsLexical(source: string): {
  codeLines: string[]
  comments: Array<{
    kind: 'line' | 'block' | 'jsdoc'
    startLine: number
    endLine: number
    column: number
    text: string
  }>
  balanced: boolean
}

export declare function scanAntiGaming(input: {
  parsedDiff: ReturnType<typeof parseUnifiedDiff>
  fileContents: Map<string, string>
  baseFileContents?: Map<string, string>
  deletedTestFiles?: string[]
  renames?: Map<string, string>
  runnerProfile?: TestRunnerProfile
  nodeTestTargets?: string[]
  candidateRunnerProfile?: TestRunnerProfile
  candidateNodeTestTargets?: string[]
}): GateViolation[]

export declare function scanAntiGamingAsync(input: {
  parsedDiff: ReturnType<typeof parseUnifiedDiff>
  fileContents: Map<string, string>
  baseFileContents?: Map<string, string>
  deletedTestFiles?: string[]
  renames?: Map<string, string>
  runnerProfile?: TestRunnerProfile
  nodeTestTargets?: string[]
  candidateRunnerProfile?: TestRunnerProfile
  candidateNodeTestTargets?: string[]
}): Promise<GateViolation[]>

export declare function scanCommentNoise(input: {
  parsedDiff: ReturnType<typeof parseUnifiedDiff>
  fileContents: Map<string, string>
}): GateViolation[]

export declare function scanPathHygiene(input: {
  parsedDiff: ReturnType<typeof parseUnifiedDiff>
  changedFiles?: string[]
  deletedFiles?: string[]
}): GateViolation[]

export declare function scanArchBoundaries(input: {
  targetPath: string
  isGitRepo: boolean
  pinnedBaseSha?: string
  filesToCheck: string[]
  fileContents: Map<string, string>
  gitShow?: (
    targetPath: string,
    ref: string,
    relPath: string
  ) => Promise<{ exists: boolean; content?: string; error?: string }>
  manifestRescanFiles?: Set<string>
}): Promise<GateViolation[]>

export declare function runGate(options: RunGateOptions): Promise<GateReport>
export declare function runGateWithContext(
  options: RunGateOptions
): Promise<GateRunWithContextResult>

export declare function computeFailureFingerprint(report: GateReport): string
export declare function initialStrikeState(now?: number): BranchStrikeState
export declare function applyGateToStrikeState(
  prev: BranchStrikeState | undefined,
  report: GateReport,
  opts?: { receiptId?: string; now?: number }
): ApplyStrikeResult
export declare function resetStrikeState(
  prev: BranchStrikeState | undefined,
  opts?: { reason?: string; now?: number }
): BranchStrikeState
export declare function assertRepairAllowed(strikeState: BranchStrikeState | undefined): void
export declare function buildCompactRepairPrompt(input: {
  branchTitle: string
  branchQuestion?: string
  report: GateReport
  mode: RepairDispatchMode
  strikeCount?: number
}): string

export declare function normalizeBotIdentity(value: unknown): string
export declare function assertNotSelfApproval(input: {
  authorBot: string
  auditAuthorBot?: string
  verifierBot: string
  authorDispatchId?: string
  verifierDispatchId?: string
}): void
export declare function shellQuoteArg(value: unknown): string
export declare function defaultMandatoryCommands(
  report?: GateReport,
  opts?: { pinnedBaseSha?: string; requireTools?: string[] }
): string[]
export declare function compileAuditBrief(input: {
  title: string
  authorBot: string
  authorDispatchId?: string
  report: GateReport
  changedFiles?: string[]
  diffStat?: string
  pinnedBaseSha?: string
  requireTools?: string[]
  mandatoryCommands?: string[]
  now?: number
}): AuditBriefRecord

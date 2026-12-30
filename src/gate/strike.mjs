import { shellQuoteArg } from './audit.mjs'

export const STRIKE_3_HALTED_CODE = 'STRIKE_3_HALTED'

function fnv1aHex(text) {
  let hash = 0x811c9dc5
  const bytes = new TextEncoder().encode(text)
  for (let i = 0; i < bytes.length; i++) {
    hash = Math.imul(hash ^ bytes[i], 0x01000193)
  }
  return (hash >>> 0).toString(16).padStart(8, '0')
}

function stripAnsiCodes(str) {
  let out = ''
  for (let i = 0; i < str.length; i++) {
    if (str.charCodeAt(i) === 0x1b && str[i + 1] === '[') {
      i += 2
      while (i < str.length && !/[A-Za-z]/.test(str[i])) i++
      continue
    }
    out += str[i]
  }
  return out
}

function sanitizeLine(value, maxLen = 180) {
  const cleaned = stripAnsiCodes(String(value ?? ''))
    .replace(/\r?\n/g, ' ')
    .replace(/\s+/g, ' ')
    .trim()
  if (cleaned.length <= maxLen) return cleaned
  return `${cleaned.slice(0, Math.max(0, maxLen - 1))}…`
}

export function computeFailureFingerprint(report) {
  const failedChecks = (report.checks || [])
    .filter((c) => c.status === 'fail')
    .map((c) => `${c.id}:${c.violationCount}`)
    .sort()
  const violationKeys = (report.violations || [])
    .map(
      (v) =>
        `${v.checkId}|${v.severity}|${v.rule}|${v.file}|${v.line}|${v.column ?? ''}|${sanitizeLine(v.message, 80)}`
    )
    .sort()
  return fnv1aHex(JSON.stringify([report.commitSha || '', failedChecks, violationKeys]))
}

export function initialStrikeState(now = Date.now()) {
  return {
    count: 0,
    phase: 'ok',
    lastUpdatedAt: now,
    history: []
  }
}

function getActiveWindowEvents(history, activeCount) {
  if (!Array.isArray(history) || activeCount <= 0) return []
  return history.slice(-activeCount)
}

export function applyGateToStrikeState(prev, report, opts = {}) {
  const now = opts.now ?? report.checkedAt ?? Date.now()
  const current = prev
    ? {
        count: prev.count,
        phase: prev.phase,
        ...(prev.haltedReason !== undefined ? { haltedReason: prev.haltedReason } : {}),
        lastUpdatedAt: prev.lastUpdatedAt,
        history: Array.isArray(prev.history) ? prev.history.map((e) => ({ ...e })) : []
      }
    : initialStrikeState(now)

  // Already halted -> stay halted and block gate report until explicit resetStrike
  if (current.phase === 'strike_3_halted') {
    const nextReport = { ...report, status: 'blocked' }
    return {
      strikeState: {
        ...current,
        count: 3,
        phase: 'strike_3_halted',
        haltedReason:
          current.haltedReason ||
          '已触发 3-Strike 熔断，下游自动派发已阻断，请人工介入后调用 resetStrike。',
        lastUpdatedAt: Math.max(now, current.lastUpdatedAt)
      },
      report: nextReport,
      deduplicated: false,
      downstreamBlockedNotice: '3-Strike 熔断生效中：禁止自动派发修复或下游流转，请人工排查后重置。'
    }
  }

  // Passing gate auto-recovers to ok while preserving audit history
  if (report.status === 'pass') {
    const nextState = {
      count: 0,
      phase: 'ok',
      lastUpdatedAt: Math.max(now, current.lastUpdatedAt),
      history: current.history
    }
    return {
      strikeState: nextState,
      report,
      deduplicated: false,
      downstreamBlockedNotice: undefined
    }
  }

  // Failing / blocked gate -> deduplicate against ALL receipts in the current active strike window.
  // When a repair attempt has been dispatched (actionTaken recorded on an active strike event),
  // repairEpoch increments so a subsequent failure counts as a NEW attempt even if diagnostics are identical.
  const activeWindow = getActiveWindowEvents(current.history, current.count)
  const repairEpoch = activeWindow.filter(
    (ev) => typeof ev.actionTaken === 'string' && ev.actionTaken.trim().length > 0
  ).length
  const explicitReceipt = opts.receiptId?.trim()
  const dedupToken = explicitReceipt
    ? `receipt:${explicitReceipt}`
    : `fp:${computeFailureFingerprint(report)}:r${repairEpoch}`
  const tokenMarker = `[${dedupToken}]`
  const reportCommit = report.commitSha ?? ''
  const matchedPrevious = activeWindow.some((ev) => {
    if (typeof ev.summary !== 'string' || !ev.summary.includes(tokenMarker)) return false
    if (explicitReceipt) return true
    return (ev.commitSha ?? '') === reportCommit
  })

  if (current.count > 0 && matchedPrevious) {
    const nextReport =
      current.phase === 'strike_3_halted' ? { ...report, status: 'blocked' } : report
    return {
      strikeState: {
        ...current,
        lastUpdatedAt: Math.max(now, current.lastUpdatedAt)
      },
      report: nextReport,
      deduplicated: true,
      downstreamBlockedNotice:
        current.phase === 'strike_3_halted'
          ? '3-Strike 熔断生效中：禁止自动派发修复或下游流转，请人工排查后重置。'
          : undefined
    }
  }

  const nextCount = /** @type {1 | 2 | 3} */ (Math.min(3, current.count + 1))
  const nextPhase =
    nextCount === 1 ? 'strike_1_repair' : nextCount === 2 ? 'strike_2_escalate' : 'strike_3_halted'

  const failedLabels =
    (report.checks || [])
      .filter((c) => c.status === 'fail')
      .map((c) => `${c.id}(${c.violationCount})`)
      .join(', ') || report.status

  const event = {
    strike: nextCount,
    at: now,
    phase: nextPhase,
    summary: `门禁失败：${sanitizeLine(failedLabels, 120)} ${tokenMarker}`,
    violationCount: report.totalViolations,
    ...(report.commitSha ? { commitSha: report.commitSha } : {})
  }

  const nextHistory = [...current.history, event]
  const isHalted = nextCount === 3
  const haltedReason = isHalted
    ? `连续 3 次 0-Token 门禁失败（${sanitizeLine(failedLabels, 120)}），触发 3-Strike 熔断；已阻断自动修复与下游流转，请人工介入后重置。`
    : undefined

  const nextState = {
    count: nextCount,
    phase: nextPhase,
    ...(haltedReason ? { haltedReason } : {}),
    lastUpdatedAt: Math.max(now, current.lastUpdatedAt),
    history: nextHistory
  }

  const nextReport = isHalted ? { ...report, status: 'blocked' } : report

  return {
    strikeState: nextState,
    report: nextReport,
    deduplicated: false,
    downstreamBlockedNotice: isHalted
      ? '3-Strike 熔断已触发：下游自动派发与修复已阻断，请人工排查并调用 cognivein.branch.resetStrike。'
      : undefined
  }
}

export function resetStrikeState(prev, opts = {}) {
  const now = opts.now ?? Date.now()
  return {
    count: 0,
    phase: 'ok',
    lastUpdatedAt: Math.max(now, prev?.lastUpdatedAt ?? 0),
    history: Array.isArray(prev?.history) ? prev.history.map((e) => ({ ...e })) : []
  }
}

export function assertRepairAllowed(strikeState) {
  if (strikeState?.phase === 'strike_3_halted') {
    const reason =
      strikeState.haltedReason ||
      '分支已触发 3-Strike 熔断，禁止自动派发修复；下游已阻断，请先人工排查并重置。'
    throw Object.assign(new Error(reason), { code: STRIKE_3_HALTED_CODE })
  }
}

export function buildCompactRepairPrompt({
  branchTitle,
  branchQuestion,
  report,
  mode,
  strikeCount
}) {
  const safeTitle = sanitizeLine(branchTitle, 120)
  const safeQuestion = sanitizeLine(branchQuestion || branchTitle, 240)
  const failedChecks = (report.checks || [])
    .filter((c) => c.status === 'fail')
    .map((c) => `- **${c.id}**: ${sanitizeLine(c.summary, 140)} (${c.violationCount} violations)`)

  const formatFixHint = (v) => {
    if (
      v.rule === 'oxfmt/format' &&
      typeof v.file === 'string' &&
      v.file.trim() &&
      (!v.fixHint || /^Run oxfmt --write (?!.*-- )/.test(v.fixHint))
    ) {
      return `Run oxfmt --write -- ${shellQuoteArg(v.file)}`
    }
    return sanitizeLine(v.fixHint, 140)
  }

  const violationLines = (report.violations || [])
    .slice(0, 30)
    .map(
      (v) =>
        `- \`${sanitizeLine(v.file, 120)}:${v.line}\` · \`${sanitizeLine(v.rule, 60)}\` (${v.severity}): ${sanitizeLine(v.message, 160)} — Fix: ${formatFixHint(v)}`
    )

  if (mode === 'strike2_cold_escalate') {
    return [
      `# [Strike-2 Cold-Start Escalation] ${safeTitle}`,
      `- Pinned Commit: \`${report.commitSha || 'working-tree'}\``,
      `- Base Ref: \`${report.baseRef || 'auto'}\``,
      `- Strike Count: ${strikeCount ?? 2}/3 (clean cold-start session; prior retry logs intentionally omitted)`,
      '## Branch Goal',
      safeQuestion,
      '## Failed 0-Token Gate Checks',
      failedChecks.length ? failedChecks.join('\n') : '- Gate status failed',
      '## Compact Gate Diagnostics (Capped)',
      violationLines.length ? violationLines.join('\n') : '- No itemised diagnostics',
      '## Instructions',
      'Fix the root cause directly against the pinned commit without adding lint/type suppressions, test skips, or vacuous assertions. Re-run the 0-Token Gate until all checks pass.'
    ].join('\n\n')
  }

  return [
    `# [Strike-1 Local Repair] ${safeTitle}`,
    `- Pinned Commit: \`${report.commitSha || 'working-tree'}\``,
    `- Base Ref: \`${report.baseRef || 'auto'}\``,
    `- Gate Status: \`${report.status}\` · Violations: ${report.totalViolations} (showing ${violationLines.length})`,
    '## Failed Checks',
    failedChecks.length ? failedChecks.join('\n') : '- Gate status failed',
    '## Compact Violations',
    violationLines.length ? violationLines.join('\n') : '- No itemised diagnostics',
    '## Repair Rules',
    'Fix each violation cleanly at the source. Never suppress lint/type errors, never skip tests, and never relax assertions.'
  ].join('\n\n')
}

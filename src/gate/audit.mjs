import { hasControlChars } from './runtime.mjs'

export const SELF_APPROVAL_BLOCKED_CODE = 'SELF_APPROVAL_BLOCKED'
export const AUDIT_BRIEF_MAX_BYTES = 12 * 1024

export function normalizeBotIdentity(value) {
  return typeof value === 'string' ? value.trim().toLowerCase() : ''
}

export function assertNotSelfApproval({
  authorBot,
  auditAuthorBot,
  verifierBot,
  authorDispatchId,
  verifierDispatchId
}) {
  const normVerifier = normalizeBotIdentity(verifierBot)
  const normAuthor = normalizeBotIdentity(authorBot)
  const normAuditAuthor = normalizeBotIdentity(auditAuthorBot)

  if (!normVerifier || verifierBot.trim().startsWith('-') || hasControlChars(verifierBot)) {
    throw Object.assign(new Error('盲审校验 Bot 身份为空或不可核验，已拒绝自审/盲审操作'), {
      code: SELF_APPROVAL_BLOCKED_CODE
    })
  }
  if (!normAuthor) {
    throw Object.assign(new Error('分支作者 Bot 身份为空或不可核验，无法验证独立盲审'), {
      code: SELF_APPROVAL_BLOCKED_CODE
    })
  }
  if (normVerifier === normAuthor || (normAuditAuthor && normVerifier === normAuditAuthor)) {
    throw Object.assign(
      new Error(`禁止自审：盲审 Bot (${verifierBot.trim()}) 与作者 Bot (${authorBot.trim()}) 相同`),
      { code: SELF_APPROVAL_BLOCKED_CODE }
    )
  }
  const normAuthorDispatch = normalizeBotIdentity(authorDispatchId)
  const normVerifierDispatch = normalizeBotIdentity(verifierDispatchId)
  if (normAuthorDispatch && normVerifierDispatch && normAuthorDispatch === normVerifierDispatch) {
    throw Object.assign(new Error('禁止自审：盲审派发 ID 与作者派发 ID 相同'), {
      code: SELF_APPROVAL_BLOCKED_CODE
    })
  }
}

const MAX_SAFE_UNPINNED_BASE_REF_LEN = 200
export const UNPINNED_LONG_BASE_REF_NOTE = '(unpinned: baseRef exceeded safe length)'

export function shellQuoteArg(value) {
  const str = String(value ?? '')
  if (/^[A-Za-z0-9._/@:~^-]+$/.test(str)) return str
  return `'${str.replace(/'/g, `'\\''`)}'`
}

export function defaultMandatoryCommands(report, opts = {}) {
  const pinnedBase = opts.pinnedBaseSha?.trim()
  const rawBase = pinnedBase || report?.baseRef?.trim() || ''
  const unpinnedTooLong = !pinnedBase && rawBase.length > MAX_SAFE_UNPINNED_BASE_REF_LEN
  const safeBase = rawBase && !unpinnedTooLong ? rawBase : ''
  const baseArg = safeBase ? ` --base ${shellQuoteArg(safeBase)}` : ''
  const requireTools = Array.isArray(opts.requireTools)
    ? [
        ...new Set(opts.requireTools.map((t) => String(t).trim().toLowerCase()).filter(Boolean))
      ].sort()
    : []
  const reqArgs = requireTools.map((t) => ` --require-tool ${shellQuoteArg(t)}`).join('')
  const unpinnedSuffix = unpinnedTooLong ? ` # ${UNPINNED_LONG_BASE_REF_NOTE}` : ''
  return [
    `node bin/cognivein-gate.mjs check --repo .${baseArg}${reqArgs} --json${unpinnedSuffix}`,
    'agent-loft plugin validate . --json',
    'agent-loft plugin test . --json'
  ]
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

function sanitizeBriefText(value, maxLen = 160) {
  const cleaned = stripAnsiCodes(String(value ?? ''))
    .replace(/\|/g, '\\|')
    .replace(/\r?\n/g, ' ')
    .replace(/\s+/g, ' ')
    .trim()
  if (cleaned.length <= maxLen) return cleaned
  return `${cleaned.slice(0, Math.max(0, maxLen - 1))}…`
}

function renderAuditMarkdown({
  title,
  generatedAt,
  commitSha,
  baseRef,
  authorBot,
  report,
  changedFiles,
  diffStat,
  mandatoryCommands,
  maxSummaryLen = 160,
  maxReasons = 12
}) {
  const safeTitle = sanitizeBriefText(title || 'Untitled Branch', 120)
  const iso = new Date(generatedAt).toISOString()

  const filesSection =
    changedFiles.length > 0
      ? changedFiles.map((f) => `- \`${f}\``).join('\n')
      : '- (No working-tree or base-ref diff detected)'

  const statBlock = diffStat?.trim() ? `\n\n\`\`\`text\n${diffStat.trim()}\n\`\`\`` : ''

  const tableHeader = [
    '| Check | Status | Violations | Duration | Summary |',
    '| --- | --- | ---: | ---: | --- |'
  ]
  const tableRows = (report.checks || []).map((c) => {
    const cleanSummary = sanitizeBriefText(c.summary || '', maxSummaryLen)
    return `| \`${c.id}\` | \`${c.status}\` | ${c.violationCount} | ${c.durationMs}ms | ${cleanSummary} |`
  })

  const rawReasons = Array.isArray(report.riskReasons) ? report.riskReasons : []
  const shownReasons = rawReasons
    .slice(0, maxReasons)
    .map((r) => `- ${sanitizeBriefText(r, maxSummaryLen)}`)
  if (rawReasons.length > maxReasons) {
    shownReasons.push(`- ... (${rawReasons.length - maxReasons} more risk reason(s) truncated)`)
  }
  const reasonsBlock =
    shownReasons.length > 0
      ? `\n\n**Risk Reasons**:\n${shownReasons.join('\n')}`
      : '\n\n**Risk Reasons**:\n- None (low-risk deterministic pass)'

  const commandsBlock = mandatoryCommands.map((cmd) => `- \`${cmd}\``).join('\n')

  const safeCommit = sanitizeBriefText(commitSha || 'working-tree', 80)
  const safeBaseRef = sanitizeBriefText(baseRef || 'auto', 80)

  return (
    [
      `# AUDIT_INDEX · ${safeTitle}`,
      [
        `- **Pinned Commit**: \`${safeCommit}\``,
        `- **Base Ref**: \`${safeBaseRef}\``,
        `- **Author Bot**: \`${sanitizeBriefText(authorBot, 80)}\``,
        `- **Risk Level**: \`${report.riskLevel}\``,
        `- **Review Track**: \`${report.reviewTrack}\``,
        `- **Generated At**: \`${iso}\``
      ].join('\n'),
      `## Changed Files\n\n${filesSection}${statBlock}`,
      `## 0-Token Gate Summary\n\n${[...tableHeader, ...tableRows].join('\n')}${reasonsBlock}`,
      `## Mandatory Verification Commands\n\n${commandsBlock}`,
      [
        '## Blind Review Checklist',
        '',
        '- [ ] Inspect the pinned commit diff independently without relying on author commentary.',
        '- [ ] Verify correctness, edge cases, error handling, and backward compatibility.',
        '- [ ] Confirm zero anti-gaming patterns (skipped tests, weakened assertions, lint suppressions).',
        '- [ ] Re-run every mandatory verification command above and confirm clean pass.',
        '- [ ] Record an explicit independent verdict with concise evidence, including ONE isolated top-level verdict line (`VERDICT: PASSED` or `VERDICT: CHANGES_REQUESTED`, no extra prose on that line; if citing a prior verdict, place it inside a `>` blockquote or code fence—replies containing multiple conflicting top-level verdict lines are rejected in both directions).'
      ].join('\n')
    ].join('\n\n') + '\n'
  )
}

function capBriefMarkdown(parts) {
  const encoder = new TextEncoder()
  const fits = (text) => encoder.encode(text).length <= AUDIT_BRIEF_MAX_BYTES

  let md = renderAuditMarkdown(parts)
  if (fits(md)) return md

  // 1. Trim diffStat first while preserving all 6 sections intact
  if (parts.diffStat && parts.diffStat.length > 1200) {
    const trimmedStat =
      parts.diffStat.slice(0, 1200) + '\n... (diffstat truncated to 12 KiB budget)'
    md = renderAuditMarkdown({ ...parts, diffStat: trimmedStat })
    if (fits(md)) return md
  }

  // 2. Drop diffStat completely
  md = renderAuditMarkdown({ ...parts, diffStat: '' })
  if (fits(md)) return md

  // 3. Progressively trim middle changedFiles list down to 0 files (+ count note)
  const totalFiles = parts.changedFiles.length
  let keepCount = Math.min(totalFiles, Math.floor(totalFiles / 2))
  while (keepCount > 0) {
    const sliced = [
      ...parts.changedFiles.slice(0, keepCount),
      `... (${totalFiles - keepCount} more files truncated to 12 KiB budget)`
    ]
    md = renderAuditMarkdown({ ...parts, changedFiles: sliced, diffStat: '' })
    if (fits(md)) return md
    keepCount = keepCount > 1 ? Math.floor(keepCount / 2) : 0
  }

  // 4. Compact changedFiles to a single count line, keeping Mandatory Verification Commands & Blind Review Checklist intact
  const compactFiles =
    totalFiles > 0
      ? [`(${totalFiles} changed files truncated to 12 KiB budget; run git diff --stat locally)`]
      : []
  for (const [maxSummaryLen, maxReasons] of [
    [120, 8],
    [72, 4],
    [40, 2]
  ]) {
    md = renderAuditMarkdown({
      ...parts,
      changedFiles: compactFiles,
      diffStat: '',
      maxSummaryLen,
      maxReasons
    })
    if (fits(md)) return md
  }

  // 5. Absolute minimal structured fallback preserving Mandatory Verification Commands & Blind Review Checklist
  md = renderAuditMarkdown({
    ...parts,
    title: sanitizeBriefText(parts.title || 'Untitled Branch', 48),
    baseRef: sanitizeBriefText(parts.baseRef || 'auto', 48),
    changedFiles: compactFiles,
    diffStat: '',
    maxSummaryLen: 24,
    maxReasons: 1
  })
  if (fits(md)) return md

  // 6. Hard guarantee: if caller passed oversized custom commands, bound them so output is ALWAYS <= 12 KiB
  const boundedCommands = (parts.mandatoryCommands || [])
    .slice(0, 6)
    .map((cmd) => sanitizeBriefText(cmd, 180))
  md = renderAuditMarkdown({
    ...parts,
    title: sanitizeBriefText(parts.title || 'Untitled Branch', 40),
    baseRef: sanitizeBriefText(parts.baseRef || 'auto', 40),
    changedFiles: [],
    diffStat: '',
    mandatoryCommands: boundedCommands,
    maxSummaryLen: 20,
    maxReasons: 0
  })
  if (fits(md)) return md

  // Final UTF-8 byte-safe clamp (never exceeds AUDIT_BRIEF_MAX_BYTES)
  let out = md
  while (!fits(out) && out.length > 0) {
    out = out.slice(0, Math.floor(out.length * 0.9))
  }
  return out
}

/**
 * Compiles a strictly clean cold-start AUDIT_INDEX.md record.
 * By design, this function accepts NO branch replies and NO Strike-1/Strike-2 repair logs,
 * guaranteeing zero leakage of author retry chatter into the blind verifier session.
 */
export function compileAuditBrief({
  title,
  authorBot,
  authorDispatchId,
  report,
  changedFiles = [],
  diffStat = '',
  pinnedBaseSha,
  requireTools,
  mandatoryCommands,
  now = Date.now()
}) {
  const safeAuthor = String(authorBot || 'unknown').trim() || 'unknown'
  const trimmedPinned = pinnedBaseSha?.trim() || ''
  const rawBaseRef = report.baseRef?.trim() || ''
  const unpinnedTooLong = !trimmedPinned && rawBaseRef.length > MAX_SAFE_UNPINNED_BASE_REF_LEN
  const effectiveBaseRef =
    trimmedPinned || (unpinnedTooLong ? UNPINNED_LONG_BASE_REF_NOTE : rawBaseRef || undefined)
  const commands =
    Array.isArray(mandatoryCommands) && mandatoryCommands.length > 0
      ? mandatoryCommands
      : defaultMandatoryCommands(report, { pinnedBaseSha, requireTools })

  const briefMarkdown = capBriefMarkdown({
    title,
    generatedAt: now,
    commitSha: report.commitSha,
    baseRef: effectiveBaseRef,
    authorBot: safeAuthor,
    report,
    changedFiles,
    diffStat,
    mandatoryCommands: commands
  })

  return {
    generatedAt: now,
    ...(report.commitSha ? { commitSha: report.commitSha } : {}),
    ...(effectiveBaseRef ? { baseRef: sanitizeBriefText(effectiveBaseRef, 128) } : {}),
    riskLevel: report.riskLevel,
    reviewTrack: report.reviewTrack,
    authorBot: safeAuthor,
    ...(authorDispatchId ? { authorDispatchId } : {}),
    verifierStatus: report.riskLevel === 'high' ? 'pending' : 'not_needed',
    briefMarkdown,
    mandatoryCommands: commands
  }
}

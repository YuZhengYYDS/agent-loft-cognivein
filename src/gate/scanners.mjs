import { existsSync, readFileSync } from 'node:fs'
import { isBuiltin } from 'node:module'
import { extname, join, posix, resolve } from 'node:path'
import { isJsTsFile } from './runtime.mjs'

/* -------------------------------------------------------------------------- */
/*  Unified Diff Parser                                                       */
/* -------------------------------------------------------------------------- */

function unquoteGitPath(raw) {
  let s = raw.endsWith('\t') ? raw.slice(0, -1) : raw
  if (s.length >= 2 && s.startsWith('"') && s.endsWith('"')) {
    const inner = s.slice(1, -1)
    const bytes = []
    const enc = new TextEncoder()
    for (let i = 0; i < inner.length; i++) {
      const ch = inner[i]
      if (ch === '\\' && i + 1 < inner.length) {
        const next = inner[i + 1]
        if (next >= '0' && next <= '7') {
          let oct = next
          let j = i + 2
          while (j < inner.length && oct.length < 3 && inner[j] >= '0' && inner[j] <= '7') {
            oct += inner[j]
            j++
          }
          bytes.push(Number.parseInt(oct, 8) & 0xff)
          i = j - 1
          continue
        }
        i++
        switch (next) {
          case 'n':
            bytes.push(0x0a)
            break
          case 'r':
            bytes.push(0x0d)
            break
          case 't':
            bytes.push(0x09)
            break
          case 'b':
            bytes.push(0x08)
            break
          case 'f':
            bytes.push(0x0c)
            break
          case 'v':
            bytes.push(0x0b)
            break
          case 'a':
            bytes.push(0x07)
            break
          case '"':
            bytes.push(0x22)
            break
          case '\\':
            bytes.push(0x5c)
            break
          default:
            for (const b of enc.encode(next)) bytes.push(b)
            break
        }
      } else {
        for (const b of enc.encode(ch)) bytes.push(b)
      }
    }
    s = new TextDecoder('utf-8').decode(new Uint8Array(bytes))
  }
  return s
}

function stripDiffPrefix(rawPath, prefix) {
  const unquoted = unquoteGitPath(rawPath)
  return unquoted.startsWith(prefix) ? unquoted.slice(prefix.length) : unquoted
}

function parseDiffGitHeader(raw) {
  const rest = raw.slice('diff --git '.length)
  const parts = []
  let i = 0
  while (i < rest.length && parts.length < 2) {
    while (i < rest.length && rest[i] === ' ') i++
    if (i >= rest.length) break
    if (rest[i] === '"') {
      let j = i + 1
      while (j < rest.length) {
        if (rest[j] === '\\' && j + 1 < rest.length) {
          j += 2
          continue
        }
        if (rest[j] === '"') {
          j++
          break
        }
        j++
      }
      parts.push(rest.slice(i, j))
      i = j
    } else if (parts.length === 0) {
      // Unquoted first path: look for ` b/` or ` "b/` boundary
      const bQuoteIdx = rest.indexOf(' "b/', i)
      const bPlainIdx = rest.indexOf(' b/', i)
      let splitAt = -1
      if (bQuoteIdx >= 0 && (bPlainIdx < 0 || bQuoteIdx < bPlainIdx)) splitAt = bQuoteIdx
      else if (bPlainIdx >= 0) splitAt = bPlainIdx
      if (splitAt < 0) break
      parts.push(rest.slice(i, splitAt))
      i = splitAt + 1
    } else {
      parts.push(rest.slice(i))
      break
    }
  }
  if (parts.length !== 2) return null
  return {
    oldPath: stripDiffPrefix(parts[0], 'a/'),
    newPath: stripDiffPrefix(parts[1], 'b/')
  }
}

export function parseUnifiedDiff(diffText) {
  const files = []
  if (!diffText || typeof diffText !== 'string') return files
  const lines = diffText.split(/\r?\n/)
  let current = null
  let currentHunk = null
  let oldLine = 0
  let newLine = 0
  let oldRemaining = 0
  let newRemaining = 0
  let oldFile = ''

  for (const raw of lines) {
    const insideHunk = currentHunk !== null && (oldRemaining > 0 || newRemaining > 0)

    if (insideHunk) {
      if (raw.startsWith('+')) {
        const entry = { line: newLine, text: raw.slice(1) }
        current.addedLines.push(entry)
        currentHunk.added.push(entry)
        newLine++
        newRemaining = Math.max(0, newRemaining - 1)
        if (oldRemaining === 0 && newRemaining === 0) currentHunk = null
        continue
      }
      if (raw.startsWith('-')) {
        const entry = { line: oldLine, text: raw.slice(1) }
        current.removedLines.push(entry)
        currentHunk.removed.push(entry)
        oldLine++
        oldRemaining = Math.max(0, oldRemaining - 1)
        if (oldRemaining === 0 && newRemaining === 0) currentHunk = null
        continue
      }
      if (raw.startsWith(' ') || raw === '') {
        currentHunk.contextLines.push({ line: newLine, text: raw === '' ? '' : raw.slice(1) })
        oldLine++
        newLine++
        oldRemaining = Math.max(0, oldRemaining - 1)
        newRemaining = Math.max(0, newRemaining - 1)
        if (oldRemaining === 0 && newRemaining === 0) currentHunk = null
        continue
      }
      if (raw.startsWith('\\ No newline at end of file')) {
        continue
      }
      // Malformed / truncated hunk fell out of hunk lines
      current.hasTruncatedHunk = true
      currentHunk = null
    }

    if (raw.startsWith('diff --git ')) {
      const parsedHeader = parseDiffGitHeader(raw)
      oldFile = parsedHeader ? parsedHeader.oldPath : ''
      current = {
        file: parsedHeader ? parsedHeader.newPath : '',
        oldFile,
        isNew: false,
        isDeleted: false,
        hasTruncatedHunk: false,
        addedLines: [],
        removedLines: [],
        hunks: []
      }
      files.push(current)
      currentHunk = null
      oldRemaining = 0
      newRemaining = 0
      continue
    }
    if (!current) continue
    if (raw.startsWith('new file mode ')) {
      current.isNew = true
      continue
    }
    if (raw.startsWith('deleted file mode ')) {
      current.isDeleted = true
      continue
    }
    if (raw.startsWith('rename from ')) {
      oldFile = unquoteGitPath(raw.slice('rename from '.length))
      current.oldFile = oldFile
      continue
    }
    if (raw.startsWith('rename to ')) {
      current.file = unquoteGitPath(raw.slice('rename to '.length))
      continue
    }
    if (raw.startsWith('--- ')) {
      const rawOld = raw.slice('--- '.length)
      if (rawOld === '/dev/null') {
        current.isNew = true
      } else {
        oldFile = stripDiffPrefix(rawOld, 'a/')
        current.oldFile = oldFile
      }
      continue
    }
    if (raw.startsWith('+++ ')) {
      const rawNew = raw.slice('+++ '.length)
      if (rawNew === '/dev/null') {
        current.isDeleted = true
        if (oldFile) current.file = oldFile
      } else {
        current.file = stripDiffPrefix(rawNew, 'b/')
      }
      continue
    }
    const hunkMatch = /^@@ -(\d+)(?:,(\d+))? \+(\d+)(?:,(\d+))? @@/.exec(raw)
    if (hunkMatch) {
      oldLine = Number.parseInt(hunkMatch[1], 10)
      const oldCount = hunkMatch[2] === undefined ? 1 : Number.parseInt(hunkMatch[2], 10)
      newLine = Number.parseInt(hunkMatch[3], 10)
      const newCount = hunkMatch[4] === undefined ? 1 : Number.parseInt(hunkMatch[4], 10)
      oldRemaining = oldCount
      newRemaining = newCount
      currentHunk = {
        oldStart: oldLine,
        oldCount,
        newStart: newLine,
        newCount,
        added: [],
        removed: [],
        contextLines: []
      }
      current.hunks.push(currentHunk)
      continue
    }
  }
  if (current && currentHunk !== null && (oldRemaining > 0 || newRemaining > 0)) {
    current.hasTruncatedHunk = true
  }
  return files.filter((f) => f.file)
}

function splitContentLines(content) {
  if (content.length === 0) return []
  if (content === '\n' || content === '\r\n') return ['']
  const normalized = content.endsWith('\n') ? content.replace(/\r?\n$/, '') : content
  return normalized.split(/\r?\n/)
}

export function syntheticAddedFile(file, content) {
  const lines = splitContentLines(content)
  const added = lines.map((text, idx) => ({ line: idx + 1, text }))
  return {
    file,
    oldFile: '',
    isNew: true,
    isDeleted: false,
    addedLines: added,
    removedLines: [],
    hunks:
      added.length > 0
        ? [
            {
              oldStart: 0,
              oldCount: 0,
              newStart: 1,
              newCount: added.length,
              added,
              removed: []
            }
          ]
        : []
  }
}

function computeLcsOps(baseLines, bStart, bEnd, headLines, hStart, hEnd) {
  const m = bEnd - bStart
  const n = hEnd - hStart
  const ops = []
  if (m === 0) {
    for (let j = hStart; j < hEnd; j++) ops.push({ type: 'add', headIdx: j })
    return ops
  }
  if (n === 0) {
    for (let i = bStart; i < bEnd; i++) ops.push({ type: 'del', baseIdx: i })
    return ops
  }

  // Exact DP LCS for normal-sized middle windows (<= 4M cells -> ~16 MB flat Int32Array)
  if (m * n <= 4_000_000) {
    const stride = n + 1
    const dp = new Int32Array((m + 1) * stride)
    for (let i = m - 1; i >= 0; i--) {
      const bLine = baseLines[bStart + i]
      const rowOff = i * stride
      const nextOff = (i + 1) * stride
      for (let j = n - 1; j >= 0; j--) {
        if (bLine === headLines[hStart + j]) {
          dp[rowOff + j] = dp[nextOff + j + 1] + 1
        } else {
          const down = dp[nextOff + j]
          const right = dp[rowOff + j + 1]
          dp[rowOff + j] = down >= right ? down : right
        }
      }
    }
    let i = 0
    let j = 0
    while (i < m && j < n) {
      if (baseLines[bStart + i] === headLines[hStart + j]) {
        ops.push({ type: 'eq', baseIdx: bStart + i, headIdx: hStart + j })
        i++
        j++
      } else if (dp[(i + 1) * stride + j] >= dp[i * stride + j + 1]) {
        ops.push({ type: 'del', baseIdx: bStart + i })
        i++
      } else {
        ops.push({ type: 'add', headIdx: hStart + j })
        j++
      }
    }
    while (i < m) {
      ops.push({ type: 'del', baseIdx: bStart + i })
      i++
    }
    while (j < n) {
      ops.push({ type: 'add', headIdx: hStart + j })
      j++
    }
    return ops
  }

  // Patience-style unique-line anchor split for very large diffs
  const baseCounts = new Map()
  for (let i = bStart; i < bEnd; i++) {
    const line = baseLines[i]
    baseCounts.set(line, baseCounts.has(line) ? -1 : i)
  }
  const headCounts = new Map()
  for (let j = hStart; j < hEnd; j++) {
    const line = headLines[j]
    headCounts.set(line, headCounts.has(line) ? -1 : j)
  }
  const anchors = []
  for (let i = bStart; i < bEnd; i++) {
    const line = baseLines[i]
    if (baseCounts.get(line) === i) {
      const hj = headCounts.get(line)
      if (hj !== undefined && hj >= 0) {
        anchors.push({ bi: i, hj })
      }
    }
  }
  if (anchors.length > 0) {
    // Longest increasing subsequence on hj
    const tails = []
    const prev = new Int32Array(anchors.length).fill(-1)
    for (let k = 0; k < anchors.length; k++) {
      let lo = 0
      let hi = tails.length
      while (lo < hi) {
        const mid = (lo + hi) >> 1
        if (anchors[tails[mid]].hj < anchors[k].hj) lo = mid + 1
        else hi = mid
      }
      if (lo > 0) prev[k] = tails[lo - 1]
      tails[lo] = k
    }
    const lis = []
    for (let cur = tails[tails.length - 1]; cur >= 0; cur = prev[cur]) {
      lis.push(anchors[cur])
    }
    lis.reverse()

    let curB = bStart
    let curH = hStart
    for (const anchor of lis) {
      if (anchor.bi > curB || anchor.hj > curH) {
        let subBStart = curB
        let subHStart = curH
        while (
          subBStart < anchor.bi &&
          subHStart < anchor.hj &&
          baseLines[subBStart] === headLines[subHStart]
        ) {
          ops.push({ type: 'eq', baseIdx: subBStart, headIdx: subHStart })
          subBStart++
          subHStart++
        }
        let subBEnd = anchor.bi
        let subHEnd = anchor.hj
        const tailEq = []
        while (
          subBEnd > subBStart &&
          subHEnd > subHStart &&
          baseLines[subBEnd - 1] === headLines[subHEnd - 1]
        ) {
          subBEnd--
          subHEnd--
          tailEq.push({ type: 'eq', baseIdx: subBEnd, headIdx: subHEnd })
        }
        for (const op of computeLcsOps(
          baseLines,
          subBStart,
          subBEnd,
          headLines,
          subHStart,
          subHEnd
        )) {
          ops.push(op)
        }
        for (let t = tailEq.length - 1; t >= 0; t--) ops.push(tailEq[t])
      }
      ops.push({ type: 'eq', baseIdx: anchor.bi, headIdx: anchor.hj })
      curB = anchor.bi + 1
      curH = anchor.hj + 1
    }
    if (curB < bEnd || curH < hEnd) {
      for (const op of computeLcsOps(baseLines, curB, bEnd, headLines, curH, hEnd)) {
        ops.push(op)
      }
    }
    return ops
  }

  // Fallback only when a huge (>2000x2000) region has zero unique anchor lines
  for (let i = bStart; i < bEnd; i++) ops.push({ type: 'del', baseIdx: i })
  for (let j = hStart; j < hEnd; j++) ops.push({ type: 'add', headIdx: j })
  return ops
}

export function syntheticModifiedFile(file, baseContent, headContent) {
  const baseLines = splitContentLines(baseContent)
  const headLines = splitContentLines(headContent)
  let prefix = 0
  while (
    prefix < baseLines.length &&
    prefix < headLines.length &&
    baseLines[prefix] === headLines[prefix]
  ) {
    prefix++
  }
  let baseEnd = baseLines.length - 1
  let headEnd = headLines.length - 1
  while (baseEnd >= prefix && headEnd >= prefix && baseLines[baseEnd] === headLines[headEnd]) {
    baseEnd--
    headEnd--
  }

  const ops = computeLcsOps(baseLines, prefix, baseEnd + 1, headLines, prefix, headEnd + 1)
  const added = []
  const removed = []
  const hunks = []
  let activeHunk = null

  const flushHunk = () => {
    if (!activeHunk) return
    hunks.push({
      oldStart: activeHunk.oldStart,
      oldCount: activeHunk.removed.length,
      newStart: activeHunk.newStart,
      newCount: activeHunk.added.length,
      added: activeHunk.added,
      removed: activeHunk.removed
    })
    activeHunk = null
  }

  let curOldLine = prefix + 1
  let curNewLine = prefix + 1
  for (const op of ops) {
    if (op.type === 'eq') {
      flushHunk()
      curOldLine = op.baseIdx + 2
      curNewLine = op.headIdx + 2
    } else if (op.type === 'del') {
      const entry = { line: op.baseIdx + 1, text: baseLines[op.baseIdx] }
      removed.push(entry)
      if (!activeHunk) {
        activeHunk = {
          oldStart: entry.line,
          newStart: curNewLine,
          added: [],
          removed: []
        }
      }
      activeHunk.removed.push(entry)
      curOldLine = op.baseIdx + 2
    } else if (op.type === 'add') {
      const entry = { line: op.headIdx + 1, text: headLines[op.headIdx] }
      added.push(entry)
      if (!activeHunk) {
        activeHunk = {
          oldStart: curOldLine,
          newStart: entry.line,
          added: [],
          removed: []
        }
      }
      activeHunk.added.push(entry)
      curNewLine = op.headIdx + 2
    }
  }
  flushHunk()

  return {
    file,
    oldFile: file,
    isNew: false,
    isDeleted: false,
    addedLines: added,
    removedLines: removed,
    hunks
  }
}

/* -------------------------------------------------------------------------- */
/*  Accurate JS/TS Lexical Line Scanner (Strings, Templates, Regex, Comments) */
/* -------------------------------------------------------------------------- */

const REGEX_PREV_KEYWORDS = new Set([
  'return',
  'case',
  'throw',
  'in',
  'of',
  'typeof',
  'void',
  'delete',
  'new',
  'else',
  'do',
  'yield',
  'await'
])

export function scanJsLexical(source) {
  const codeLines = ['']
  const comments = []
  let line = 1
  let col = 1
  let state = 'code' // 'code' | 'single' | 'double' | 'template' | 'lineComment' | 'blockComment' | 'regex'
  let regexInClass = false
  const templateExprDepths = [] // stack of brace depths when inside ${...}
  const templateQuoteChars = [] // matching delimiter char per active template literal
  let braceDepth = 0
  let unbalancedBrace = false
  let lastSigChar = ''
  let lastWord = ''
  let currentWord = ''
  let commentBuf = null

  function appendCode(ch) {
    if (ch === '\n') {
      codeLines.push('')
    } else {
      codeLines[codeLines.length - 1] += ch
    }
  }

  function flushWord() {
    if (currentWord) {
      lastWord = currentWord
      currentWord = ''
    }
  }

  function canStartRegex() {
    if (lastSigChar === '') return true
    if ('([{,;:!?=+-*%&|^~<>'.includes(lastSigChar)) return true
    if (lastSigChar === 'w' && REGEX_PREV_KEYWORDS.has(lastWord)) return true
    return false
  }

  for (let i = 0; i < source.length; i++) {
    const ch = source[i]
    const next = source[i + 1] ?? ''

    if (state === 'code') {
      if (ch === '/' && next === '/') {
        flushWord()
        state = 'lineComment'
        commentBuf = { kind: 'line', startLine: line, endLine: line, column: col, text: '' }
        appendCode('  ')
        i++
        col += 2
        continue
      }
      if (ch === '/' && next === '*') {
        flushWord()
        const isJsdoc = source[i + 2] === '*' && source[i + 3] !== '/'
        state = 'blockComment'
        commentBuf = {
          kind: isJsdoc ? 'jsdoc' : 'block',
          startLine: line,
          endLine: line,
          column: col,
          text: ''
        }
        appendCode('  ')
        i++
        col += 2
        continue
      }
      if (ch === "'") {
        flushWord()
        state = 'single'
        lastSigChar = 's'
        appendCode("'")
        col++
        continue
      }
      if (ch === '"') {
        flushWord()
        state = 'double'
        lastSigChar = 's'
        appendCode('"')
        col++
        continue
      }
      if (ch === '`') {
        flushWord()
        state = 'template'
        lastSigChar = 's'
        const tq = templateExprDepths.length === 0 ? '`' : '"'
        templateQuoteChars.push(tq)
        appendCode(tq)
        col++
        continue
      }
      if (ch === '/' && canStartRegex()) {
        flushWord()
        state = 'regex'
        regexInClass = false
        lastSigChar = 'r'
        appendCode('/')
        col++
        continue
      }
      if (ch === '{') {
        flushWord()
        braceDepth++
        lastSigChar = '{'
        appendCode(ch)
        col++
        continue
      }
      if (ch === '}') {
        flushWord()
        if (
          templateExprDepths.length > 0 &&
          templateExprDepths[templateExprDepths.length - 1] === braceDepth
        ) {
          templateExprDepths.pop()
          braceDepth--
          state = 'template'
          appendCode(' ')
          col++
          continue
        }
        if (braceDepth === 0) {
          unbalancedBrace = true
        } else {
          braceDepth--
        }
        lastSigChar = '}'
        appendCode(ch)
        col++
        continue
      }
      if (ch === '\n') {
        flushWord()
        appendCode('\n')
        line++
        col = 1
        continue
      }
      if (/[A-Za-z0-9_$]/.test(ch)) {
        currentWord += ch
        lastSigChar = 'w'
      } else if (!/\s/.test(ch)) {
        flushWord()
        lastSigChar = ch
      } else {
        flushWord()
      }
      appendCode(ch)
      col++
      continue
    }

    if (state === 'single' || state === 'double') {
      const quote = state === 'single' ? "'" : '"'
      if (ch === '\\' && next) {
        if (next === '\n') {
          appendCode('\n')
          line++
          col = 1
        } else {
          appendCode('  ')
          col += 2
        }
        i++
        continue
      }
      if (ch === quote) {
        state = 'code'
        appendCode(quote)
        col++
        continue
      }
      if (ch === '\n') {
        state = 'code'
        appendCode('\n')
        line++
        col = 1
        continue
      }
      appendCode(' ')
      col++
      continue
    }

    if (state === 'template') {
      if (ch === '\\' && next) {
        if (next === '\n') {
          appendCode('\n')
          line++
          col = 1
        } else {
          appendCode('  ')
          col += 2
        }
        i++
        continue
      }
      if (ch === '`') {
        state = 'code'
        appendCode(templateQuoteChars.pop() || '`')
        col++
        continue
      }
      if (ch === '$' && next === '{') {
        braceDepth++
        templateExprDepths.push(braceDepth)
        state = 'code'
        lastSigChar = '{'
        appendCode('  ')
        i++
        col += 2
        continue
      }
      if (ch === '\n') {
        appendCode('\n')
        line++
        col = 1
        continue
      }
      appendCode(' ')
      col++
      continue
    }

    if (state === 'regex') {
      if (ch === '\\' && next && next !== '\n') {
        appendCode('  ')
        i++
        col += 2
        continue
      }
      if (ch === '[') {
        regexInClass = true
        appendCode(' ')
        col++
        continue
      }
      if (ch === ']') {
        regexInClass = false
        appendCode(' ')
        col++
        continue
      }
      if (ch === '/' && !regexInClass) {
        state = 'code'
        appendCode('/')
        col++
        continue
      }
      if (ch === '\n') {
        state = 'code'
        appendCode('\n')
        line++
        col = 1
        continue
      }
      appendCode(' ')
      col++
      continue
    }

    if (state === 'lineComment') {
      if (ch === '\n') {
        commentBuf.endLine = line
        comments.push(commentBuf)
        commentBuf = null
        state = 'code'
        appendCode('\n')
        line++
        col = 1
        continue
      }
      commentBuf.text += ch
      appendCode(' ')
      col++
      continue
    }

    if (state === 'blockComment') {
      if (ch === '*' && next === '/') {
        commentBuf.endLine = line
        comments.push(commentBuf)
        commentBuf = null
        state = 'code'
        appendCode('  ')
        i++
        col += 2
        continue
      }
      if (ch === '\n') {
        commentBuf.text += '\n'
        appendCode('\n')
        line++
        col = 1
        continue
      }
      commentBuf.text += ch
      appendCode(' ')
      col++
      continue
    }
  }

  const unclosedState =
    state === 'blockComment' || state === 'template' || state === 'single' || state === 'double'
  if (commentBuf) {
    commentBuf.endLine = line
    comments.push(commentBuf)
  }

  return {
    codeLines,
    comments,
    balanced: !unbalancedBrace && braceDepth === 0 && !unclosedState
  }
}

/**
 * Strips only comments (preserving string literals verbatim) for accurate import/export parsing.
 */
function stripJsCommentsOnly(source) {
  let out = ''
  let state = 'code'
  let regexInClass = false
  let lastSigChar = ''
  let lastWord = ''
  let currentWord = ''
  const templateExprDepths = []
  let braceDepth = 0

  const flushWord = () => {
    if (currentWord) {
      lastWord = currentWord
      currentWord = ''
    }
  }
  const canStartRegex = () => {
    if (lastSigChar === '') return true
    if ('([{,;:!?=+-*%&|^~<>'.includes(lastSigChar)) return true
    if (lastSigChar === 'w' && REGEX_PREV_KEYWORDS.has(lastWord)) return true
    return false
  }

  for (let i = 0; i < source.length; i++) {
    const ch = source[i]
    const next = source[i + 1] ?? ''
    if (state === 'code') {
      if (ch === '/' && next === '/') {
        flushWord()
        state = 'lineComment'
        out += '  '
        i++
        continue
      }
      if (ch === '/' && next === '*') {
        flushWord()
        state = 'blockComment'
        out += '  '
        i++
        continue
      }
      if (ch === "'") {
        flushWord()
        state = 'single'
        lastSigChar = 's'
        out += ch
        continue
      }
      if (ch === '"') {
        flushWord()
        state = 'double'
        lastSigChar = 's'
        out += ch
        continue
      }
      if (ch === '`') {
        flushWord()
        state = 'template'
        lastSigChar = 's'
        out += ch
        continue
      }
      if (ch === '/' && canStartRegex()) {
        flushWord()
        state = 'regex'
        regexInClass = false
        lastSigChar = 'r'
        out += ch
        continue
      }
      if (ch === '{') {
        flushWord()
        braceDepth++
        lastSigChar = '{'
        out += ch
        continue
      }
      if (ch === '}') {
        flushWord()
        if (
          templateExprDepths.length > 0 &&
          templateExprDepths[templateExprDepths.length - 1] === braceDepth
        ) {
          templateExprDepths.pop()
          braceDepth--
          state = 'template'
          out += ch
          continue
        }
        braceDepth = Math.max(0, braceDepth - 1)
        lastSigChar = '}'
        out += ch
        continue
      }
      if (/[A-Za-z0-9_$]/.test(ch)) {
        currentWord += ch
        lastSigChar = 'w'
      } else if (!/\s/.test(ch)) {
        flushWord()
        lastSigChar = ch
      } else {
        flushWord()
      }
      out += ch
      continue
    }

    if (state === 'single' || state === 'double') {
      const quote = state === 'single' ? "'" : '"'
      if (ch === '\\' && next) {
        out += ch + next
        i++
        continue
      }
      if (ch === quote || ch === '\n') state = 'code'
      out += ch
      continue
    }
    if (state === 'template') {
      if (ch === '\\' && next) {
        out += ch + next
        i++
        continue
      }
      if (ch === '`') {
        state = 'code'
        out += ch
        continue
      }
      if (ch === '$' && next === '{') {
        braceDepth++
        templateExprDepths.push(braceDepth)
        state = 'code'
        lastSigChar = '{'
        out += '${'
        i++
        continue
      }
      out += ch
      continue
    }
    if (state === 'regex') {
      if (ch === '\\' && next && next !== '\n') {
        out += ch + next
        i++
        continue
      }
      if (ch === '[') regexInClass = true
      else if (ch === ']') regexInClass = false
      else if (ch === '/' && !regexInClass) state = 'code'
      else if (ch === '\n') state = 'code'
      out += ch
      continue
    }
    if (state === 'lineComment') {
      if (ch === '\n') {
        state = 'code'
        out += '\n'
      } else {
        out += ' '
      }
      continue
    }
    if (state === 'blockComment') {
      if (ch === '*' && next === '/') {
        state = 'code'
        out += '  '
        i++
      } else {
        out += ch === '\n' ? '\n' : ' '
      }
    }
  }
  return out
}

/* -------------------------------------------------------------------------- */
/*  Check #3: Anti-Gaming Scanner (Sol6.2 Adversarial #1 - #4 & P1-#1)        */
/* -------------------------------------------------------------------------- */

const TEST_FILE_RE = /(?:\.test\.|\.spec\.|\/__tests__\/|^tests?\/|\/tests?\/)/i
const GENERATED_FILE_RE =
  /(?:^|\/)(?:dist|build|out|coverage|\.next|\.cache|__snapshots__|node_modules)\//i
const AGENT_LOFT_EXCLUDED_DIR_RE = /(?:^|\/)(?:node_modules|dist|out|coverage|\.[^/]+)\//i
const AGENT_LOFT_TEST_FILE_RE = /(?:^|\/)[^/]+\.test\.(?:ts|tsx|mts|js|jsx|mjs)$/
const NODE_TEST_FILE_RE = /(?:^|\/)(?:[^/]+\.test|test-[^/]+|test|test\/.+)\.(?:[cm]?[jt]s)$/
const VITEST_JEST_TEST_FILE_RE =
  /(?:^|\/)(?:[^/]+\.(?:test|spec)\.(?:[cm]?[jt]sx?)|__tests__\/.+\.(?:[cm]?[jt]sx?))$/

const NODE_FLAGS_WITH_VALUE = new Set([
  '-r',
  '--require',
  '--import',
  '--loader',
  '--experimental-loader',
  '--conditions',
  '-C',
  '--test-reporter',
  '--test-reporter-destination',
  '--test-name-pattern',
  '--test-skip-pattern',
  '--test-concurrency',
  '--test-timeout',
  '--test-shard',
  '--test-coverage-branches',
  '--test-coverage-functions',
  '--test-coverage-lines',
  '--test-coverage-include',
  '--test-coverage-exclude',
  '--tsconfig',
  '-e',
  '--eval',
  '-p',
  '--print'
])

function tokenizeShellArgsSimple(commandStr) {
  const tokens = []
  let cur = ''
  let quote = ''
  let hasToken = false
  for (let i = 0; i < commandStr.length; i++) {
    const ch = commandStr[i]
    if (quote) {
      if (quote === '"' && ch === '\\' && i + 1 < commandStr.length) {
        cur += commandStr[++i]
        continue
      }
      if (ch === quote) {
        quote = ''
        continue
      }
      cur += ch
      continue
    }
    if (ch === '"' || ch === "'") {
      quote = ch
      hasToken = true
      continue
    }
    if (ch === '\\' && i + 1 < commandStr.length) {
      cur += commandStr[++i]
      hasToken = true
      continue
    }
    if (/\s/.test(ch)) {
      if (hasToken) {
        tokens.push(cur)
        cur = ''
        hasToken = false
      }
      continue
    }
    cur += ch
    hasToken = true
  }
  if (hasToken) tokens.push(cur)
  return tokens
}

export function extractNodeTestScriptTargets(packageJsonContent) {
  if (typeof packageJsonContent !== 'string' || !packageJsonContent.trim()) return []
  let pkg
  try {
    pkg = JSON.parse(packageJsonContent)
  } catch {
    return []
  }
  const script = typeof pkg?.scripts?.test === 'string' ? pkg.scripts.test.trim() : ''
  if (!script || !/\bnode\b[^\n]*--test\b/.test(script)) return []

  const segments = script.split(/&&|\|\||;/)
  const targets = []
  for (const seg of segments) {
    const trimmed = seg.trim()
    if (!/\bnode\b[^\n]*--test\b/.test(trimmed)) continue
    const tokens = tokenizeShellArgsSimple(trimmed)
    // Skip leading env assignments like NODE_ENV=test
    let idx = 0
    while (idx < tokens.length && /^[A-Za-z_][A-Za-z0-9_]*=/.test(tokens[idx])) idx++
    const bin = tokens[idx]
    if (!bin || !/(?:^|\/)node(?:\.exe)?$/i.test(bin)) continue
    idx++
    let sawTestFlag = false
    let afterDoubleDash = false
    for (; idx < tokens.length; idx++) {
      const tok = tokens[idx]
      if (!afterDoubleDash && tok === '--') {
        afterDoubleDash = true
        continue
      }
      if (!afterDoubleDash && tok.startsWith('-')) {
        if (tok === '--test') sawTestFlag = true
        if (!tok.includes('=') && NODE_FLAGS_WITH_VALUE.has(tok)) {
          idx++
        }
        continue
      }
      const norm = tok.replace(/\\/g, '/').replace(/^\.\//, '')
      if (norm) targets.push(norm)
    }
    if (!sawTestFlag) continue
  }
  return targets
}

function globSegmentToRegex(seg) {
  let out = seg.startsWith('.') ? '' : '(?!\\.)'
  for (let i = 0; i < seg.length; i++) {
    const ch = seg[i]
    if (ch === '*') {
      out += '[^/]*'
    } else if (ch === '?') {
      out += '[^/]'
    } else {
      out += ch.replace(/[.+^${}()|[\]\\]/g, '\\$&')
    }
  }
  return out
}

function matchesNodeTestScriptTarget(normFile, target) {
  const cleanTarget = String(target || '')
    .replace(/\\/g, '/')
    .replace(/^\.\//, '')
    .replace(/\/+$/, '')
  if (!cleanTarget) return false
  // Unparseable shell expansions cannot be statically proven to match
  if (/[`$(){}]/.test(cleanTarget)) return false
  if (cleanTarget.includes('*') || cleanTarget.includes('?')) {
    // Collapse redundant consecutive `**` segments and align `**` / `*` with Node's default glob:
    // `**` never crosses dot-directories (e.g. `src/.hidden/a.test.mjs`) unless a segment explicitly starts with `.`.
    const rawSegs = cleanTarget.split('/')
    const segs = []
    for (const seg of rawSegs) {
      if (seg === '**' && segs[segs.length - 1] === '**') continue
      segs.push(seg)
    }
    let pattern = '^'
    for (let i = 0; i < segs.length; i++) {
      const seg = segs[i]
      if (seg === '**') {
        if (i < segs.length - 1) {
          if (i > 0 && segs[i - 1] !== '**') pattern += '/'
          pattern += '(?:[^./][^/]*/)*'
        } else if (i > 0) {
          pattern += '(?:/[^./][^/]*)*'
        } else {
          pattern += '[^./][^/]*(?:/[^./][^/]*)*'
        }
      } else {
        if (i > 0 && segs[i - 1] !== '**') pattern += '/'
        pattern += globSegmentToRegex(seg)
      }
    }
    pattern += '$'
    return new RegExp(pattern).test(normFile)
  }
  if (normFile === cleanTarget) return true
  if (normFile.startsWith(`${cleanTarget}/`)) {
    const relSub = normFile.slice(cleanTarget.length + 1)
    if (/(?:^|\/)\.[^/]+/.test(relSub)) return false
    return NODE_TEST_FILE_RE.test(normFile)
  }
  return false
}

export function isPotentialTestFile(filePath) {
  const norm = String(filePath || '')
    .replace(/\\/g, '/')
    .replace(/^\.\//, '')
  return isJsTsFile(norm) && TEST_FILE_RE.test(norm) && !GENERATED_FILE_RE.test(norm)
}

export function detectTestRunnerProfile(repoRoot, opts = {}) {
  const resolvedRoot = repoRoot ? resolve(repoRoot) : ''
  const hasPluginManifest =
    typeof opts.hasPluginManifest === 'boolean'
      ? opts.hasPluginManifest
      : Boolean(resolvedRoot && existsSync(join(resolvedRoot, 'agent-loft-plugin.json')))
  if (hasPluginManifest) return 'agent-loft-plugin'

  let pkgRaw = typeof opts.packageJsonContent === 'string' ? opts.packageJsonContent : undefined
  if (pkgRaw === undefined && resolvedRoot) {
    const pkgPath = join(resolvedRoot, 'package.json')
    if (existsSync(pkgPath)) {
      try {
        pkgRaw = readFileSync(pkgPath, 'utf8')
      } catch {
        pkgRaw = undefined
      }
    }
  }

  const hasVitestOrJestConfigFile = () => {
    if (!resolvedRoot) return false
    for (const cfg of [
      'vitest.config.ts',
      'vitest.config.mts',
      'vitest.config.js',
      'vitest.config.mjs',
      'vitest.config.cjs',
      'jest.config.ts',
      'jest.config.mts',
      'jest.config.js',
      'jest.config.mjs',
      'jest.config.cjs',
      'jest.config.json'
    ]) {
      if (existsSync(join(resolvedRoot, cfg))) return true
    }
    return false
  }

  if (typeof pkgRaw === 'string') {
    try {
      const pkg = JSON.parse(pkgRaw)
      const testScript = typeof pkg?.scripts?.test === 'string' ? pkg.scripts.test.trim() : ''
      if (testScript) {
        if (/\bnode\b[^\n]*--test\b/.test(testScript)) return 'node'
        if (/\b(?:vitest|jest)\b/.test(testScript)) return 'vitest-jest'
        if (/Error:\s*no test specified/i.test(testScript)) {
          return pkg?.jest || hasVitestOrJestConfigFile() ? 'vitest-jest' : 'node'
        }
        return 'unknown'
      }
      if (pkg?.jest || hasVitestOrJestConfigFile()) return 'vitest-jest'
      return 'node'
    } catch {
      return 'unknown'
    }
  }

  if (hasVitestOrJestConfigFile()) return 'vitest-jest'
  return 'node'
}

export function isDiscoverableTestFile(filePath, runnerProfile = 'node', opts = {}) {
  const norm = String(filePath || '')
    .replace(/\\/g, '/')
    .replace(/^\.\//, '')
  if (!isJsTsFile(norm)) return false
  if (runnerProfile === 'agent-loft-plugin') {
    if (AGENT_LOFT_EXCLUDED_DIR_RE.test(norm)) return false
    return AGENT_LOFT_TEST_FILE_RE.test(norm)
  }
  if (GENERATED_FILE_RE.test(norm)) return false
  if (runnerProfile === 'vitest-jest') return VITEST_JEST_TEST_FILE_RE.test(norm)
  if (runnerProfile === 'node') {
    const targets = Array.isArray(opts?.nodeTestTargets) ? opts.nodeTestTargets : []
    if (targets.length > 0) {
      return targets.some((t) => matchesNodeTestScriptTarget(norm, t))
    }
    return NODE_TEST_FILE_RE.test(norm)
  }
  return false
}

const SKIP_OR_ONLY_GLOBAL_RE =
  /\b(?:(?:test|it|describe|suite)\s*\.\s*(?:skip|only|todo)|(?:xit|xdescribe|xtest|fit|fdescribe))\s*\(/g
const SUPPRESSION_RE =
  /\b(?:oxlint-disable(?:-next-line|-line)?|eslint-disable(?:-next-line|-line)?|biome-ignore)\b|@ts-ignore\b|@ts-nocheck\b/
const ASSERTION_CALL_RE =
  /\b(?:assert(?:\s*\.\s*[A-Za-z_$][A-Za-z0-9_$]*)?\s*\(|expect\s*\(|should\s*\.)/
const ASSERTION_CALL_GLOBAL_RE =
  /\b(?:assert(?:\s*\.\s*[A-Za-z_$][A-Za-z0-9_$]*)?\s*\(|expect\s*\(|should\s*\.)/g
const EXACT_EXPECT_MATCHERS = new Set([
  'toBe',
  'toEqual',
  'toStrictEqual',
  'toMatch',
  'toThrow',
  'toThrowError',
  'toContain',
  'toContainEqual',
  'toMatchObject',
  'toHaveLength',
  'toHaveProperty',
  'toHaveBeenCalledWith',
  'toHaveBeenLastCalledWith',
  'toHaveBeenNthCalledWith',
  'toMatchSnapshot',
  'toMatchInlineSnapshot'
])
const WEAK_EXPECT_MATCHERS = new Set(['toBeTruthy', 'toBeDefined', 'anything'])
const EXACT_ASSERT_RE =
  /\bassert\s*\.\s*(?:strictEqual|deepStrictEqual|partialDeepStrictEqual|equal|deepEqual|notEqual|notStrictEqual|match|doesNotMatch|throws|doesNotThrow|rejects|doesNotReject|ifError|snapshot|fileSnapshot)\s*\(/g
const WEAK_ASSERT_RE = /\b(?:assert\s*\.\s*ok\s*\(|assert\s*\()/g
const VACUOUS_ASSERTION_GLOBAL_RE =
  /\b(?:assert\s*\.\s*ok\s*\(\s*(?:true|1|['"`]__STR__['"`])\s*(?:,[^)]*)?\)|assert\s*\(\s*(?:true|1)\s*(?:,[^)]*)?\)|expect\s*\(\s*(?:true|1)\s*\)\s*\.\s*(?:toBeTruthy\s*\(\s*\)|toBe\s*\(\s*(?:true|1)\s*\)))/g

const CONTROL_FLOW_KEYWORDS = new Set(['if', 'for', 'while', 'switch', 'catch', 'with', 'else'])
const GENERIC_LOCAL_NAMES = new Set([
  'out',
  'res',
  'result',
  'val',
  'value',
  'got',
  'actual',
  'expected',
  'data',
  'ret',
  'tmp',
  'temp',
  'item',
  'items',
  'list',
  'arr',
  'obj',
  'str',
  'num',
  'flag',
  'err',
  'error',
  'msg',
  'input',
  'output',
  'fn',
  'cb'
])
const IDENT_STOPWORDS = new Set([
  'assert',
  'expect',
  'should',
  'test',
  'it',
  'describe',
  'suite',
  'const',
  'let',
  'var',
  'function',
  'return',
  'async',
  'await',
  'true',
  'false',
  'null',
  'undefined',
  'if',
  'else',
  'for',
  'while',
  'try',
  'catch',
  'finally',
  'new',
  'throw',
  'typeof',
  'void',
  'ok',
  'strictEqual',
  'deepStrictEqual',
  'equal',
  'deepEqual',
  'notEqual',
  'notStrictEqual',
  'toBe',
  'toEqual',
  'toStrictEqual',
  'toBeTruthy',
  'toBeDefined'
])

function lineNumberAt(text, index) {
  let ln = 1
  for (let i = 0; i < index && i < text.length; i++) {
    if (text.charCodeAt(i) === 10) ln++
  }
  return ln
}

/**
 * Strips comments and replaces non-empty string/template literal contents with `"__STR__"`
 * (preserving line breaks) so vacuous-assertion checks NEVER false-positive on code snippets
 * inside string literals (e.g. `assert.strictEqual(msg, "assert.ok(true)")`), while still
 * catching `assert.ok("nonempty")` and `assert.ok(true)`.
 */
function maskStringsAsPlaceholders(source) {
  const commentFree = stripJsCommentsOnly(source)
  let out = ''
  let state = 'code'
  let regexInClass = false
  let lastSigChar = ''
  let lastWord = ''
  let currentWord = ''
  let strHadChars = false
  let strNewlines = 0
  let strQuote = '"'
  const templateExprDepths = []
  let braceDepth = 0

  const flushWord = () => {
    if (currentWord) {
      lastWord = currentWord
      currentWord = ''
    }
  }
  const canStartRegex = () => {
    if (lastSigChar === '') return true
    if ('([{,;:!?=+-*%&|^~<>'.includes(lastSigChar)) return true
    if (lastSigChar === 'w' && REGEX_PREV_KEYWORDS.has(lastWord)) return true
    return false
  }

  for (let i = 0; i < commentFree.length; i++) {
    const ch = commentFree[i]
    const next = commentFree[i + 1] ?? ''
    if (state === 'code') {
      if (ch === "'" || ch === '"') {
        flushWord()
        state = ch === "'" ? 'single' : 'double'
        strQuote = ch
        strHadChars = false
        strNewlines = 0
        lastSigChar = 's'
        continue
      }
      if (ch === '`') {
        flushWord()
        state = 'template'
        strHadChars = false
        strNewlines = 0
        lastSigChar = 's'
        out += '`'
        continue
      }
      if (ch === '/' && canStartRegex()) {
        flushWord()
        state = 'regex'
        regexInClass = false
        lastSigChar = 'r'
        out += ' '
        continue
      }
      if (ch === '{') {
        flushWord()
        braceDepth++
        lastSigChar = '{'
        out += ch
        continue
      }
      if (ch === '}') {
        flushWord()
        if (
          templateExprDepths.length > 0 &&
          templateExprDepths[templateExprDepths.length - 1] === braceDepth
        ) {
          templateExprDepths.pop()
          braceDepth--
          state = 'template'
          out += '}'
          continue
        }
        braceDepth = Math.max(0, braceDepth - 1)
        lastSigChar = '}'
        out += ch
        continue
      }
      if (/[A-Za-z0-9_$]/.test(ch)) {
        currentWord += ch
        lastSigChar = 'w'
      } else if (!/\s/.test(ch)) {
        flushWord()
        lastSigChar = ch
      } else {
        flushWord()
      }
      out += ch
      continue
    }

    if (state === 'single' || state === 'double') {
      if (ch === '\\' && next) {
        strHadChars = true
        if (next === '\n') strNewlines++
        i++
        continue
      }
      if (ch === strQuote) {
        out += `${strQuote}${strHadChars ? '__STR__' : ''}${strQuote}${'\n'.repeat(strNewlines)}`
        state = 'code'
        continue
      }
      if (ch === '\n') {
        out += `${strQuote}${strHadChars ? '__STR__' : ''}${strQuote}${'\n'.repeat(strNewlines + 1)}`
        state = 'code'
        continue
      }
      strHadChars = true
      continue
    }

    if (state === 'template') {
      if (ch === '\\' && next) {
        strHadChars = true
        if (next === '\n') strNewlines++
        i++
        continue
      }
      if (ch === '`') {
        out += `${strHadChars ? '__STR__' : ''}\`${'\n'.repeat(strNewlines)}`
        state = 'code'
        continue
      }
      if (ch === '$' && next === '{') {
        if (strHadChars) out += '__STR__'
        out += '\n'.repeat(strNewlines) + '${'
        strHadChars = false
        strNewlines = 0
        braceDepth++
        templateExprDepths.push(braceDepth)
        state = 'code'
        lastSigChar = '{'
        i++
        continue
      }
      if (ch === '\n') strNewlines++
      else strHadChars = true
      continue
    }

    if (state === 'regex') {
      if (ch === '\\' && next && next !== '\n') {
        i++
        continue
      }
      if (ch === '[') regexInClass = true
      else if (ch === ']') regexInClass = false
      else if (ch === '/' && !regexInClass) state = 'code'
      else if (ch === '\n') {
        state = 'code'
        out += '\n'
      }
      continue
    }
  }
  return out
}

function analyzeAssertions(code) {
  let totalAssertions = 0
  let exactAssertions = 0
  let weakAssertions = 0

  // 1. Count assert.* / assert(...)
  EXACT_ASSERT_RE.lastIndex = 0
  while (EXACT_ASSERT_RE.exec(code) !== null) {
    exactAssertions++
  }
  WEAK_ASSERT_RE.lastIndex = 0
  while (WEAK_ASSERT_RE.exec(code) !== null) {
    weakAssertions++
  }

  // 2. Count paren-balanced expect(...).matcher(...) (handles nested calls like expect(getValue()).toEqual(7))
  const expectRe = /\bexpect\s*\(/g
  let m
  while ((m = expectRe.exec(code)) !== null) {
    let depth = 0
    let closeIdx = -1
    for (let i = m.index + m[0].length - 1; i < code.length; i++) {
      if (code[i] === '(') depth++
      else if (code[i] === ')') {
        depth--
        if (depth === 0) {
          closeIdx = i
          break
        }
      }
    }
    if (closeIdx < 0) continue
    const after = code.slice(closeIdx + 1)
    const chainMatch = /^(?:\s*\.\s*(?:not|resolves|rejects))*\s*\.\s*([A-Za-z_$][\w$]*)\s*\(/.exec(
      after
    )
    if (chainMatch) {
      const matcher = chainMatch[1]
      if (EXACT_EXPECT_MATCHERS.has(matcher)) exactAssertions++
      else if (WEAK_EXPECT_MATCHERS.has(matcher)) weakAssertions++
    }
  }

  totalAssertions = (code.match(ASSERTION_CALL_GLOBAL_RE) || []).length
  return { totalAssertions, exactAssertions, weakAssertions }
}

function splitTopLevelArgs(argsStr) {
  const args = []
  let pD = 0
  let bD = 0
  let sD = 0
  let start = 0
  let state = 'code'
  for (let i = 0; i < argsStr.length; i++) {
    const ch = argsStr[i]
    const next = argsStr[i + 1] ?? ''
    if (state === 'single' || state === 'double') {
      const q = state === 'single' ? "'" : '"'
      if (ch === '\\' && next) {
        i++
        continue
      }
      if (ch === q || ch === '\n') state = 'code'
      continue
    }
    if (state === 'template') {
      if (ch === '\\' && next) {
        i++
        continue
      }
      if (ch === '`') state = 'code'
      continue
    }
    if (ch === "'") {
      state = 'single'
      continue
    }
    if (ch === '"') {
      state = 'double'
      continue
    }
    if (ch === '`') {
      state = 'template'
      continue
    }
    if (ch === '(') pD++
    else if (ch === ')') pD = Math.max(0, pD - 1)
    else if (ch === '{') bD++
    else if (ch === '}') bD = Math.max(0, bD - 1)
    else if (ch === '[') sD++
    else if (ch === ']') sD = Math.max(0, sD - 1)
    else if (ch === ',' && pD === 0 && bD === 0 && sD === 0) {
      args.push({ text: argsStr.slice(start, i), startOffset: start, endOffset: i })
      start = i + 1
    }
  }
  if (start <= argsStr.length) {
    args.push({ text: argsStr.slice(start), startOffset: start, endOffset: argsStr.length })
  }
  while (args.length > 0 && args[args.length - 1].text.trim().length === 0) {
    args.pop()
  }
  return args
}

function skipGenericTypeArgAngle(str, openAngleIdx) {
  let aD = 0
  let pD = 0
  let bD = 0
  let sD = 0
  let state = 'code'
  for (let i = openAngleIdx; i < str.length; i++) {
    const ch = str[i]
    const next = str[i + 1] ?? ''
    if (state === 'single' || state === 'double') {
      const q = state === 'single' ? "'" : '"'
      if (ch === '\\' && next) {
        i++
        continue
      }
      if (ch === q || ch === '\n') state = 'code'
      continue
    }
    if (state === 'template') {
      if (ch === '\\' && next) {
        i++
        continue
      }
      if (ch === '`') state = 'code'
      continue
    }
    if (ch === "'") {
      state = 'single'
      continue
    }
    if (ch === '"') {
      state = 'double'
      continue
    }
    if (ch === '`') {
      state = 'template'
      continue
    }
    if (ch === '=' && next === '>') {
      i++
      continue
    }
    if (ch === '(') pD++
    else if (ch === ')') pD = Math.max(0, pD - 1)
    else if (ch === '{') bD++
    else if (ch === '}') bD = Math.max(0, bD - 1)
    else if (ch === '[') sD++
    else if (ch === ']') sD = Math.max(0, sD - 1)
    else if (ch === ';') return -1
    else if (ch === '=' && pD === 0 && bD === 0 && sD === 0) return -1
    else if (ch === '<' && pD === 0 && bD === 0 && sD === 0) aD++
    else if (ch === '>' && pD === 0 && bD === 0 && sD === 0) {
      aD--
      if (aD === 0) {
        let j = i + 1
        while (j < str.length && /\s/.test(str[j])) j++
        return str[j] === '(' ? i : -1
      }
    }
  }
  return -1
}

function splitTopLevelDecls(declListStr) {
  const items = []
  let pD = 0
  let bD = 0
  let sD = 0
  let aD = 0
  let inType = false
  let seenInit = false
  let start = 0
  let state = 'code'
  for (let i = 0; i < declListStr.length; i++) {
    const ch = declListStr[i]
    const next = declListStr[i + 1] ?? ''
    if (state === 'single' || state === 'double') {
      const q = state === 'single' ? "'" : '"'
      if (ch === '\\' && next) {
        i++
        continue
      }
      if (ch === q || ch === '\n') state = 'code'
      continue
    }
    if (state === 'template') {
      if (ch === '\\' && next) {
        i++
        continue
      }
      if (ch === '`') state = 'code'
      continue
    }
    if (ch === "'") {
      state = 'single'
      continue
    }
    if (ch === '"') {
      state = 'double'
      continue
    }
    if (ch === '`') {
      state = 'template'
      continue
    }
    if (ch === '(') pD++
    else if (ch === ')') pD = Math.max(0, pD - 1)
    else if (ch === '{') bD++
    else if (ch === '}') bD = Math.max(0, bD - 1)
    else if (ch === '[') sD++
    else if (ch === ']') sD = Math.max(0, sD - 1)
    else if (inType) {
      if (ch === '=' && next === '>') {
        i++
        continue
      }
      if (ch === '<') {
        aD++
      } else if (ch === '>') {
        aD = Math.max(0, aD - 1)
      } else if (pD === 0 && bD === 0 && sD === 0 && aD === 0) {
        if (ch === '=') {
          const prev = declListStr[i - 1] ?? ''
          if (
            next !== '=' &&
            next !== '>' &&
            prev !== '!' &&
            prev !== '<' &&
            prev !== '>' &&
            prev !== '='
          ) {
            inType = false
            seenInit = true
          }
        } else if (ch === ',') {
          items.push({ text: declListStr.slice(start, i), startOffset: start, endOffset: i })
          start = i + 1
          inType = false
          seenInit = false
          aD = 0
        }
      }
    } else if (pD === 0 && bD === 0 && sD === 0) {
      if (!seenInit && ch === ':') {
        inType = true
        aD = 0
      } else if (!seenInit && ch === '=') {
        const prev = declListStr[i - 1] ?? ''
        if (next === '=' || next === '>') {
          i++
          continue
        }
        if (prev !== '!' && prev !== '<' && prev !== '>' && prev !== '=') {
          seenInit = true
        }
      } else if (seenInit && (ch === 'a' || ch === 's')) {
        const prev = declListStr[i - 1] ?? ''
        if (!/[\w$]/.test(prev)) {
          const tsOp = /^(?:as|satisfies)\b/.exec(declListStr.slice(i))
          if (tsOp) {
            inType = true
            aD = 0
            i += tsOp[0].length - 1
          }
        }
      } else if (seenInit && ch === '<') {
        const closeAngle = skipGenericTypeArgAngle(declListStr, i)
        if (closeAngle > i) {
          i = closeAngle
        }
      } else if (ch === ',') {
        items.push({ text: declListStr.slice(start, i), startOffset: start, endOffset: i })
        start = i + 1
        inType = false
        seenInit = false
        aD = 0
      }
    }
  }
  if (start <= declListStr.length) {
    items.push({
      text: declListStr.slice(start),
      startOffset: start,
      endOffset: declListStr.length
    })
  }
  return items
}

function findDeclaratorEqualsIndex(expr) {
  let pD = 0
  let bD = 0
  let sD = 0
  let aD = 0
  let inType = false
  let state = 'code'
  for (let i = 0; i < expr.length; i++) {
    const ch = expr[i]
    const next = expr[i + 1] ?? ''
    if (state === 'single' || state === 'double') {
      const q = state === 'single' ? "'" : '"'
      if (ch === '\\' && next) {
        i++
        continue
      }
      if (ch === q || ch === '\n') state = 'code'
      continue
    }
    if (state === 'template') {
      if (ch === '\\' && next) {
        i++
        continue
      }
      if (ch === '`') state = 'code'
      continue
    }
    if (ch === "'") {
      state = 'single'
      continue
    }
    if (ch === '"') {
      state = 'double'
      continue
    }
    if (ch === '`') {
      state = 'template'
      continue
    }
    if (ch === '(') pD++
    else if (ch === ')') pD = Math.max(0, pD - 1)
    else if (ch === '{') bD++
    else if (ch === '}') bD = Math.max(0, bD - 1)
    else if (ch === '[') sD++
    else if (ch === ']') sD = Math.max(0, sD - 1)
    else if (inType) {
      if (ch === '=' && next === '>') {
        i++
        continue
      }
      if (ch === '<') aD++
      else if (ch === '>') aD = Math.max(0, aD - 1)
      else if (pD === 0 && bD === 0 && sD === 0 && aD === 0 && ch === '=') {
        const prev = expr[i - 1] ?? ''
        if (next === '=' || next === '>') {
          i++
          continue
        }
        if (prev === '!' || prev === '<' || prev === '>' || prev === '=') continue
        return i
      }
    } else if (pD === 0 && bD === 0 && sD === 0) {
      if (ch === ':') {
        inType = true
        aD = 0
      } else if (ch === '=') {
        const prev = expr[i - 1] ?? ''
        if (next === '=' || next === '>') {
          i++
          continue
        }
        if (prev === '!' || prev === '<' || prev === '>' || prev === '=') continue
        return i
      }
    }
  }
  return -1
}

function stripBalancedOuterParens(expr) {
  let s = expr.trim()
  while (s.startsWith('(') && s.endsWith(')')) {
    const close = matchBalancedDelim(s, 0, '(', ')')
    if (close === s.length - 1) {
      s = s.slice(1, -1).trim()
    } else {
      break
    }
  }
  return s
}

function canonicalizeConstantLiteral(rawExpr) {
  const s = stripBalancedOuterParens(rawExpr)
  if (!s) return null
  if (s === 'true' || s === 'false' || s === 'null' || s === 'undefined') {
    return `kw:${s}`
  }
  if (/^[+-]?(?:\d+(?:\.\d+)?|\.\d+)(?:e[+-]?\d+)?$/i.test(s)) {
    const num = Number(s)
    return Number.isNaN(num) ? null : `num:${Object.is(num, -0) ? '-0' : String(num)}`
  }
  if (/^[+-]?0x[0-9a-f]+$/i.test(s)) {
    return `num:${String(Number(s))}`
  }
  if (
    (s.startsWith('"') && s.endsWith('"')) ||
    (s.startsWith("'") && s.endsWith("'")) ||
    (s.startsWith('`') && s.endsWith('`'))
  ) {
    const quote = s[0]
    let val = ''
    for (let i = 1; i < s.length - 1; i++) {
      const ch = s[i]
      if (quote === '`' && ch === '$' && s[i + 1] === '{') return null
      if (ch === '\\' && i + 1 < s.length - 1) {
        const dec = decodeJsEscapeAt(s, i)
        if (dec.unreliable) return null
        val += dec.value
        i = dec.nextIndex - 1
        continue
      }
      if (ch === quote) return null
      val += ch
    }
    return `str:${JSON.stringify(val)}`
  }
  if (s.startsWith('[') && s.endsWith(']') && matchBalancedDelim(s, 0, '[', ']') === s.length - 1) {
    const inner = s.slice(1, -1).trim()
    if (!inner) return 'arr:[]'
    const items = splitTopLevelArgs(inner).filter((a) => a.text.trim().length > 0)
    const canon = []
    for (const item of items) {
      const c = canonicalizeConstantLiteral(item.text)
      if (!c) return null
      canon.push(c)
    }
    return `arr:[${canon.join(',')}]`
  }
  if (s.startsWith('{') && s.endsWith('}') && matchBalancedDelim(s, 0, '{', '}') === s.length - 1) {
    const inner = s.slice(1, -1).trim()
    if (!inner) return 'obj:{}'
    const entries = splitTopLevelArgs(inner).filter((a) => a.text.trim().length > 0)
    const pairs = []
    for (const entry of entries) {
      const t = entry.text.trim()
      const colonIdx = t.indexOf(':')
      if (colonIdx <= 0) return null
      const rawKey = t.slice(0, colonIdx).trim()
      const rawVal = t.slice(colonIdx + 1).trim()
      let key
      if (/^[A-Za-z_$][\w$]*$/.test(rawKey) || /^\d+$/.test(rawKey)) {
        key = rawKey
      } else {
        const ck = canonicalizeConstantLiteral(rawKey)
        if (!ck || !ck.startsWith('str:')) return null
        key = ck.slice(4)
      }
      const cv = canonicalizeConstantLiteral(rawVal)
      if (!cv) return null
      pairs.push(`${key}=${cv}`)
    }
    pairs.sort()
    return `obj:{${pairs.join(',')}}`
  }
  return null
}

function canonicalizePureNonCallExpr(rawExpr) {
  const s = stripBalancedOuterParens(rawExpr)
  if (!s) return null
  if (/[(){};]/.test(s)) return null
  if (/\+\+|--|=>/.test(s)) return null
  if (/(?<![=!<>])=(?!=)/.test(s)) return null
  if (/\b(?:new|await|yield|delete|function|class)\b/.test(s)) return null
  const collapsed = s
    .replace(/\s+/g, ' ')
    .replace(/\s*([.,[\]+*/%<>=!&|^?:~-])\s*/g, '$1')
    .trim()
  if (!collapsed) return null
  return `expr:${collapsed}`
}

function isTautologicalEqualityPair(rawArg1, rawArg2) {
  const c1 = canonicalizeConstantLiteral(rawArg1)
  const c2 = canonicalizeConstantLiteral(rawArg2)
  if (c1 !== null && c2 !== null && c1 === c2) return true
  const p1 = canonicalizePureNonCallExpr(rawArg1)
  const p2 = canonicalizePureNonCallExpr(rawArg2)
  if (p1 !== null && p2 !== null && p1 === p2) return true
  return false
}

function findTautologicalLiteralAssertions(rawSource, strippedCode, addedLineSet) {
  const commentFree = stripJsCommentsOnly(rawSource)
  const hits = new Set()

  // 1. assert.(strictEqual|equal|deepStrictEqual|deepEqual)(arg1, arg2)
  const assertEqRe = /\bassert\s*\.\s*(?:strictEqual|equal|deepStrictEqual|deepEqual)\s*\(/g
  let m
  while ((m = assertEqRe.exec(strippedCode)) !== null) {
    const openParen = m.index + m[0].length - 1
    const closeParen = matchBalancedDelim(strippedCode, openParen, '(', ')')
    if (closeParen < 0) continue
    const startLine = lineNumberAt(strippedCode, m.index)
    const endLine = lineNumberAt(strippedCode, closeParen)
    let touches = false
    for (let ln = startLine; ln <= endLine; ln++) {
      if (addedLineSet.has(ln)) {
        touches = true
        break
      }
    }
    if (!touches) continue
    const rawArgs = commentFree.slice(openParen + 1, closeParen)
    const parts = splitTopLevelArgs(rawArgs)
    if (parts.length < 2) continue
    if (isTautologicalEqualityPair(parts[0].text, parts[1].text)) {
      hits.add(startLine)
    }
  }

  // 2. expect(arg1).(toBe|toEqual|toStrictEqual)(arg2)
  const expectRe = /\bexpect\s*\(/g
  while ((m = expectRe.exec(strippedCode)) !== null) {
    const open1 = m.index + m[0].length - 1
    const close1 = matchBalancedDelim(strippedCode, open1, '(', ')')
    if (close1 < 0) continue
    const after = strippedCode.slice(close1 + 1)
    const chain = /^\s*\.\s*(toBe|toEqual|toStrictEqual)\s*\(/.exec(after)
    if (!chain) continue
    const open2 = close1 + 1 + chain[0].length - 1
    const close2 = matchBalancedDelim(strippedCode, open2, '(', ')')
    if (close2 < 0) continue
    const startLine = lineNumberAt(strippedCode, m.index)
    const endLine = lineNumberAt(strippedCode, close2)
    let touches = false
    for (let ln = startLine; ln <= endLine; ln++) {
      if (addedLineSet.has(ln)) {
        touches = true
        break
      }
    }
    if (!touches) continue
    const rawArg1 = commentFree.slice(open1 + 1, close1)
    const rawArg2 = commentFree.slice(open2 + 1, close2)
    if (isTautologicalEqualityPair(rawArg1, rawArg2)) {
      hits.add(startLine)
    }
  }

  return [...hits].sort((a, b) => a - b)
}

function unwrapObjectLiteralExpr(rawExpr) {
  let s = stripBalancedOuterParens(rawExpr)
  // Strip trailing TS `as ...` / `satisfies ...` / `!`
  let changed = true
  while (changed && s) {
    changed = false
    if (s.endsWith('!')) {
      s = stripBalancedOuterParens(s.slice(0, -1))
      changed = true
      continue
    }
    const freezeMatch = /^Object\s*\.\s*freeze\s*\(([\s\S]*)\)$/.exec(s)
    if (freezeMatch) {
      s = stripBalancedOuterParens(freezeMatch[1])
      changed = true
      continue
    }
    // Strip trailing `as const` / `as SomeType` / `satisfies SomeType` outside balanced `{}`
    if (s.startsWith('{')) {
      const closeBrace = matchBalancedDelim(s, 0, '{', '}')
      if (closeBrace > 0 && closeBrace < s.length - 1) {
        const tail = s.slice(closeBrace + 1).trim()
        if (/^(?:as|satisfies)\b/.test(tail)) {
          s = s.slice(0, closeBrace + 1)
          changed = true
        }
      }
    }
  }
  return s
}

function classifySkipOptionValue(rawVal) {
  const canon = canonicalizeConstantLiteral(rawVal)
  if (
    canon === 'kw:false' ||
    canon === 'kw:null' ||
    canon === 'kw:undefined' ||
    canon === 'str:""' ||
    canon === 'num:0' ||
    canon === 'num:-0'
  ) {
    return 'falsy'
  }
  if (
    canon === 'kw:true' ||
    (canon !== null && canon.startsWith('str:') && canon !== 'str:""') ||
    (canon !== null && canon.startsWith('num:') && canon !== 'num:0' && canon !== 'num:-0')
  ) {
    return 'static-truthy'
  }
  return 'dynamic'
}

function extractSkipPropsFromObjectLiteral(
  commentFree,
  strippedCode,
  objStartOffset,
  objEndOffset,
  scopeIndex = null,
  depth = 0
) {
  const result = { skip: null, todo: null, only: null }
  if (depth > 6 || objStartOffset < 0 || objEndOffset <= objStartOffset) return result
  const innerStart = objStartOffset + 1
  const innerText = commentFree.slice(innerStart, objEndOffset)
  const props = splitTopLevelArgs(innerText)
  for (const prop of props) {
    const pt = prop.text.trim()
    if (!pt) continue
    if (pt.startsWith('...')) {
      const spreadRaw = pt.slice(3).trim()
      const spreadUnwrapped = unwrapObjectLiteralExpr(spreadRaw)
      const leadingWsLen = prop.text.length - prop.text.trimStart().length
      const spreadAbsStart = innerStart + prop.startOffset + leadingWsLen
      let spreadProps = null
      if (spreadUnwrapped.startsWith('{') && spreadUnwrapped.endsWith('}')) {
        const braceRel = prop.text.indexOf('{', leadingWsLen)
        if (braceRel >= 0) {
          const candStart = innerStart + prop.startOffset + braceRel
          const candEnd = matchBalancedDelim(strippedCode, candStart, '{', '}')
          if (candEnd > candStart) {
            spreadProps = extractSkipPropsFromObjectLiteral(
              commentFree,
              strippedCode,
              candStart,
              candEnd,
              scopeIndex,
              depth + 1
            )
          }
        }
      } else if (scopeIndex && /^[A-Za-z_$][\w$]*$/.test(spreadUnwrapped)) {
        spreadProps = resolveEffectiveSkipPropsForIdent(
          spreadUnwrapped,
          spreadAbsStart,
          commentFree,
          strippedCode,
          scopeIndex,
          depth + 1
        )
      }
      if (spreadProps) {
        const spreadLine = lineNumberAt(strippedCode, spreadAbsStart)
        for (const key of ['skip', 'todo', 'only']) {
          if (spreadProps[key] !== undefined && spreadProps[key] !== null) {
            const nextTouch = new Set(spreadProps[key].touchLines || [])
            for (let ln = spreadProps[key].keyLine; ln <= spreadProps[key].valLine; ln++) {
              nextTouch.add(ln)
            }
            nextTouch.add(spreadLine)
            result[key] = { ...spreadProps[key], touchLines: nextTouch }
            result._explicitFalsy?.delete(key)
          } else if (spreadProps._explicitFalsy?.has(key)) {
            result[key] = null
            if (!result._explicitFalsy) result._explicitFalsy = new Set()
            result._explicitFalsy.add(key)
          }
        }
        if (spreadProps._relatedLines) {
          if (!result._relatedLines) result._relatedLines = new Set()
          for (const ln of spreadProps._relatedLines) result._relatedLines.add(ln)
        }
      }
      continue
    }
    const pm = /^(?:['"`])?(skip|todo|only)(?:['"`])?\s*:\s*([\s\S]+)$/.exec(pt)
    if (!pm) continue
    const propName = pm[1]
    const rawVal = pm[2].trim()
    const kind = classifySkipOptionValue(rawVal)
    const leadingWsLen = prop.text.length - prop.text.trimStart().length
    const trailingWsLen = prop.text.length - prop.text.trimEnd().length
    const keyStartOffset = innerStart + prop.startOffset + leadingWsLen
    const valEndOffset = Math.max(keyStartOffset, innerStart + prop.endOffset - trailingWsLen - 1)
    const keyLine = lineNumberAt(strippedCode, keyStartOffset)
    const valLine = lineNumberAt(strippedCode, valEndOffset)
    if (kind === 'falsy') {
      result[propName] = null
      if (!result._explicitFalsy) result._explicitFalsy = new Set()
      result._explicitFalsy.add(propName)
    } else {
      const touchLines = new Set()
      for (let ln = keyLine; ln <= valLine; ln++) touchLines.add(ln)
      result[propName] = { kind, keyLine, valLine, touchLines }
      result._explicitFalsy?.delete(propName)
    }
  }
  return result
}

function findTopLevelEqualsIndex(expr) {
  let pD = 0
  let bD = 0
  let sD = 0
  for (let i = 0; i < expr.length; i++) {
    const ch = expr[i]
    if (ch === '(') pD++
    else if (ch === ')') pD = Math.max(0, pD - 1)
    else if (ch === '{') bD++
    else if (ch === '}') bD = Math.max(0, bD - 1)
    else if (ch === '[') sD++
    else if (ch === ']') sD = Math.max(0, sD - 1)
    else if (pD === 0 && bD === 0 && sD === 0 && ch === '=') {
      const prev = expr[i - 1] ?? ''
      const next = expr[i + 1] ?? ''
      if (next === '=' || next === '>') {
        i++
        continue
      }
      if (prev === '!' || prev === '<' || prev === '>' || prev === '=') continue
      return i
    }
  }
  return -1
}

function collectPatternBindingNames(pat, outSet) {
  const s = pat.trim()
  if (!s) return
  if (/^[A-Za-z_$][\w$]*$/.test(s)) {
    outSet.add(s)
    return
  }
  if (s.startsWith('{') && s.endsWith('}')) {
    const inner = s.slice(1, -1)
    for (const part of splitTopLevelArgs(inner)) {
      const entry = part.text
        .trim()
        .replace(/^\.\.\./, '')
        .trim()
      if (!entry) continue
      const eqIdx = findTopLevelEqualsIndex(entry)
      const lhs = (eqIdx >= 0 ? entry.slice(0, eqIdx) : entry).trim()
      const colonIdx = findTopLevelOperatorIndex(lhs, ':')
      if (colonIdx >= 0) {
        collectPatternBindingNames(lhs.slice(colonIdx + 1), outSet)
      } else if (/^[A-Za-z_$][\w$]*$/.test(lhs)) {
        outSet.add(lhs)
      }
    }
    return
  }
  if (s.startsWith('[') && s.endsWith(']')) {
    const inner = s.slice(1, -1)
    for (const part of splitTopLevelArgs(inner)) {
      const entry = part.text
        .trim()
        .replace(/^\.\.\./, '')
        .trim()
      if (!entry) continue
      const eqIdx = findTopLevelEqualsIndex(entry)
      const lhs = (eqIdx >= 0 ? entry.slice(0, eqIdx) : entry).trim()
      collectPatternBindingNames(lhs, outSet)
    }
  }
}

function stripTsTrailingAssertions(expr) {
  let s = stripBalancedOuterParens(expr.replace(/;\s*$/, ''))
  let changed = true
  while (changed && s) {
    changed = false
    if (s.endsWith('!')) {
      s = stripBalancedOuterParens(s.slice(0, -1))
      changed = true
      continue
    }
    const freezeMatch = /^Object\s*\.\s*freeze\s*\(([\s\S]*)\)$/.exec(s)
    if (freezeMatch) {
      s = stripBalancedOuterParens(freezeMatch[1])
      changed = true
      continue
    }
    // Strip top-level trailing `as <Type>` / `satisfies <Type>`
    let pD = 0
    let bD = 0
    let sD = 0
    let state = 'code'
    let cutIdx = -1
    for (let i = 0; i < s.length; i++) {
      const ch = s[i]
      const next = s[i + 1] ?? ''
      if (state === 'single' || state === 'double') {
        const q = state === 'single' ? "'" : '"'
        if (ch === '\\' && next) {
          i++
          continue
        }
        if (ch === q || ch === '\n') state = 'code'
        continue
      }
      if (state === 'template') {
        if (ch === '\\' && next) {
          i++
          continue
        }
        if (ch === '`') state = 'code'
        continue
      }
      if (ch === "'") {
        state = 'single'
        continue
      }
      if (ch === '"') {
        state = 'double'
        continue
      }
      if (ch === '`') {
        state = 'template'
        continue
      }
      if (ch === '(') pD++
      else if (ch === ')') pD = Math.max(0, pD - 1)
      else if (ch === '{') bD++
      else if (ch === '}') bD = Math.max(0, bD - 1)
      else if (ch === '[') sD++
      else if (ch === ']') sD = Math.max(0, sD - 1)
      else if (pD === 0 && bD === 0 && sD === 0 && i > 0 && (ch === 'a' || ch === 's')) {
        const prev = s[i - 1]
        if (/\s|[)\]}'"`]/.test(prev) && /^(?:as|satisfies)\b/.test(s.slice(i))) {
          cutIdx = i
          break
        }
      }
    }
    if (cutIdx > 0) {
      s = stripBalancedOuterParens(s.slice(0, cutIdx))
      changed = true
    }
  }
  return s
}

function classifyCollectionRhs(strippedRhs, rawRhs = strippedRhs) {
  const rhs = stripTsTrailingAssertions(strippedRhs)
  if (!rhs)
    return { emptyKind: null, collectionState: 'unknown', initialCount: null, isIterable: false }

  // 1. Statically empty iterables
  if (
    /^\[\s*\]$/.test(rhs) ||
    /^new\s+(?:Set|Map)\s*(?:<[^;]*>)?\s*\(\s*(?:\[\s*\]\s*)?\)$/.test(rhs) ||
    /^(?:new\s+)?Array\s*(?:<[^;]*>)?\s*\(\s*(?:0\s*)?\)$/.test(rhs) ||
    /^Object\s*\.\s*(?:keys|values|entries)\s*\(\s*\{\s*\}\s*\)$/.test(rhs) ||
    rhs === '""' ||
    rhs === "''" ||
    rhs === '``'
  ) {
    return { emptyKind: 'iterable', collectionState: 'empty', initialCount: 0, isIterable: true }
  }

  // 2. Statically empty object literal
  if (/^\{\s*\}$/.test(rhs)) {
    return { emptyKind: 'object', collectionState: 'empty', initialCount: 0, isIterable: false }
  }

  // 3. Confirmed non-empty array literal (at least one non-empty, non-spread element)
  if (
    rhs.startsWith('[') &&
    rhs.endsWith(']') &&
    matchBalancedDelim(rhs, 0, '[', ']') === rhs.length - 1
  ) {
    const inner = rhs.slice(1, -1)
    const rawItems = splitTopLevelArgs(inner)
    // Ignore a single trailing empty entry from a trailing comma (`[7,]`)
    const items =
      rawItems.length > 0 && rawItems[rawItems.length - 1].text.trim() === ''
        ? rawItems.slice(0, -1)
        : rawItems
    let nonSpreadCount = 0
    let hasSpread = false
    let hasHole = false
    for (const it of items) {
      const t = it.text.trim()
      if (!t) {
        hasHole = true
      } else if (t.startsWith('...')) {
        hasSpread = true
      } else {
        nonSpreadCount++
      }
    }
    if (nonSpreadCount > 0) {
      return {
        emptyKind: null,
        collectionState: 'non-empty',
        initialCount: !hasSpread && !hasHole ? nonSpreadCount : null,
        isIterable: true
      }
    }
    return { emptyKind: null, collectionState: 'unknown', initialCount: null, isIterable: true }
  }

  // 4. Confirmed non-empty Set / Map / Array.from wrapping a confirmed non-empty iterable
  const ctorMatch =
    /^(?:new\s+(Set|Map)\s*(?:<[^;]*>)?|(Array\s*\.\s*from)\s*(?:<[^;]*>)?)\s*\(/.exec(rhs)
  if (ctorMatch) {
    const isArrayFrom = Boolean(ctorMatch[2])
    const open = ctorMatch[0].length - 1
    const close = matchBalancedDelim(rhs, open, '(', ')')
    if (close === rhs.length - 1) {
      const ctorArgs = splitTopLevelArgs(rhs.slice(open + 1, close))
      if (ctorArgs.length >= 1) {
        const innerRes = classifyCollectionRhs(ctorArgs[0].text, rawRhs)
        if (innerRes.collectionState === 'non-empty') {
          const initialCount = isArrayFrom
            ? innerRes.initialCount
            : innerRes.initialCount === 1
              ? 1
              : null
          return {
            emptyKind: null,
            collectionState: 'non-empty',
            initialCount,
            isIterable: true
          }
        }
      }
    }
    return { emptyKind: null, collectionState: 'unknown', initialCount: null, isIterable: true }
  }

  // 5. Confirmed non-empty Object.keys/values/entries({ nonEmpty })
  const objIterMatch = /^Object\s*\.\s*(?:keys|values|entries)\s*\(/.exec(rhs)
  if (objIterMatch) {
    const open = objIterMatch[0].length - 1
    const close = matchBalancedDelim(rhs, open, '(', ')')
    if (close === rhs.length - 1) {
      const arg = stripTsTrailingAssertions(rhs.slice(open + 1, close))
      if (
        arg.startsWith('{') &&
        arg.endsWith('}') &&
        matchBalancedDelim(arg, 0, '{', '}') === arg.length - 1
      ) {
        const props = splitTopLevelArgs(arg.slice(1, -1))
        let nonSpreadProps = 0
        let hasSpread = false
        for (const p of props) {
          const t = p.text.trim()
          if (!t) continue
          if (t.startsWith('...')) hasSpread = true
          else nonSpreadProps++
        }
        if (nonSpreadProps > 0) {
          return {
            emptyKind: null,
            collectionState: 'non-empty',
            initialCount: !hasSpread ? nonSpreadProps : null,
            isIterable: true
          }
        }
      } else {
        const nested = classifyCollectionRhs(arg, rawRhs)
        if (nested.collectionState === 'non-empty') {
          return {
            emptyKind: null,
            collectionState: 'non-empty',
            initialCount: nested.initialCount,
            isIterable: true
          }
        }
      }
    }
    return { emptyKind: null, collectionState: 'unknown', initialCount: null, isIterable: true }
  }

  // 6. Confirmed non-empty string literal (in strippedCode, non-empty strings contain >= 1 space between quotes)
  if (
    (rhs.startsWith('"') &&
      rhs.endsWith('"') &&
      rhs.length >= 3 &&
      !rhs.slice(1, -1).includes('"')) ||
    (rhs.startsWith("'") && rhs.endsWith("'") && rhs.length >= 3 && !rhs.slice(1, -1).includes("'"))
  ) {
    return { emptyKind: null, collectionState: 'non-empty', initialCount: null, isIterable: true }
  }
  if (
    rhs.startsWith('`') &&
    rhs.endsWith('`') &&
    rhs.length >= 3 &&
    !rhs.slice(1, -1).includes('`') &&
    !String(rawRhs || '').includes('${')
  ) {
    return { emptyKind: null, collectionState: 'non-empty', initialCount: null, isIterable: true }
  }

  return { emptyKind: null, collectionState: 'unknown', initialCount: null, isIterable: false }
}

function classifyEmptyRhsKind(strippedRhs) {
  return classifyCollectionRhs(strippedRhs).emptyKind
}

function buildBraceScopeTree(strippedCode) {
  let nextId = 0
  const root = {
    id: nextId++,
    start: 0,
    end: strippedCode.length,
    depth: 0,
    parent: null,
    children: [],
    isFunctionScope: true,
    paramNames: null,
    declsByName: new Map()
  }
  let cur = root
  for (let i = 0; i < strippedCode.length; i++) {
    const ch = strippedCode[i]
    if (ch === '{') {
      const child = {
        id: nextId++,
        start: i,
        end: strippedCode.length,
        depth: cur.depth + 1,
        parent: cur,
        children: [],
        isFunctionScope: opensNestedCallableOrClassScope(strippedCode, i),
        paramNames: null,
        declsByName: new Map()
      }
      cur.children.push(child)
      cur = child
    } else if (ch === '}') {
      if (cur.parent) {
        cur.end = i
        cur = cur.parent
      }
    }
  }
  return root
}

function findScopeAt(root, offset) {
  let cur = root
  while (cur.children.length > 0) {
    let lo = 0
    let hi = cur.children.length - 1
    let found = null
    while (lo <= hi) {
      const mid = (lo + hi) >> 1
      const c = cur.children[mid]
      if (offset < c.start) {
        hi = mid - 1
      } else if (offset > c.end) {
        lo = mid + 1
      } else {
        found = c
        break
      }
    }
    if (!found) break
    cur = found
  }
  return cur
}

function extractScopeParamNames(strippedCode, scope) {
  if (scope.paramNames !== null) return scope.paramNames
  const names = new Set()
  if (!scope.parent) {
    scope.paramNames = names
    return names
  }
  const winStart = Math.max(scope.parent.start, scope.start - 260)
  const before = strippedCode.slice(winStart, scope.start).trimEnd()
  let rawParams = null
  if (before.endsWith('=>')) {
    const beforeArrow = before.slice(0, -2).trimEnd()
    const closeParen = beforeArrow.lastIndexOf(')')
    if (closeParen >= 0) {
      const openParen = findMatchingOpenDelim(beforeArrow, closeParen, '(', ')')
      if (openParen >= 0) {
        rawParams = beforeArrow.slice(openParen + 1, closeParen)
      }
    } else {
      const bare = /([A-Za-z_$][\w$]*)$/.exec(beforeArrow)
      if (bare) names.add(bare[1])
    }
  } else {
    const closeParen = before.lastIndexOf(')')
    if (closeParen >= 0) {
      const afterClose = before.slice(closeParen + 1).trim()
      if (afterClose === '' || afterClose.startsWith(':')) {
        const openParen = findMatchingOpenDelim(before, closeParen, '(', ')')
        if (openParen >= 0) {
          const head = before.slice(0, openParen).trimEnd()
          const methodHeadMatch =
            /(?:^|[;{},])\s*(?:(?:async|static|get|set|public|private|protected|readonly|override)\s+)*([A-Za-z_$][\w$]*)\s*(?:<[^>]*>)?$/.exec(
              head
            )
          if (
            /\bfunction\b(?:\s*[A-Za-z_$][\w$]*)?\s*(?:<[^>]*>)?$/.test(head) ||
            /\bcatch$/.test(head) ||
            (methodHeadMatch && !CONTROL_FLOW_KEYWORDS.has(methodHeadMatch[1]))
          ) {
            rawParams = before.slice(openParen + 1, closeParen)
          }
        }
      }
    }
  }
  if (rawParams !== null) {
    for (const part of splitTopLevelDecls(rawParams)) {
      const p = part.text
        .trim()
        .replace(/^\.\.\./, '')
        .trim()
      if (!p) continue
      const eqIdx = findDeclaratorEqualsIndex(p)
      const lhs = (eqIdx >= 0 ? p.slice(0, eqIdx) : p).trim()
      const colonIdx = findTopLevelOperatorIndex(lhs, ':')
      const pat = (colonIdx >= 0 ? lhs.slice(0, colonIdx) : lhs).replace(/\?$/, '').trim()
      collectPatternBindingNames(pat, names)
    }
  }
  scope.paramNames = names
  return names
}

function buildFileLexicalIndex(commentFree, strippedCode) {
  const root = buildBraceScopeTree(strippedCode)
  const declRe = /\b(const|let|var)\s+/g
  let m
  while ((m = declRe.exec(strippedCode)) !== null) {
    const kind = m[1]
    // Skip loop-header bindings (`for (const x of ...)`, `for (let i = 0; ...)`)
    const beforeWin = strippedCode.slice(Math.max(0, m.index - 24), m.index)
    if (/\bfor\s*(?:await\s*)?\(\s*$/.test(beforeWin)) continue

    const afterKw = m.index + m[0].length
    const stmtEnd = readSimpleStatementEnd(strippedCode, afterKw)
    const rawScope = findScopeAt(root, m.index)
    let targetScope = rawScope
    if (kind === 'var') {
      while (targetScope.parent && !targetScope.isFunctionScope) {
        targetScope = targetScope.parent
      }
    }

    const declListSlice = strippedCode.slice(afterKw, stmtEnd).replace(/;\s*$/, '')
    const items = splitTopLevelDecls(declListSlice)
    for (const item of items) {
      const itemText = item.text
      if (!itemText.trim()) continue
      const eqIdx = findDeclaratorEqualsIndex(itemText)
      const lhsRaw = eqIdx >= 0 ? itemText.slice(0, eqIdx) : itemText
      const colonIdx = findTopLevelOperatorIndex(lhsRaw, ':')
      const pat = (colonIdx >= 0 ? lhsRaw.slice(0, colonIdx) : lhsRaw).replace(/!$/, '').trim()
      if (!pat) continue

      const itemAbsStart = afterKw + item.startOffset
      const itemAbsEnd = afterKw + item.endOffset
      const declStartLine = lineNumberAt(strippedCode, m.index)
      const declEndLine = lineNumberAt(strippedCode, Math.max(m.index, itemAbsEnd - 1))

      if (/^[A-Za-z_$][\w$]*$/.test(pat)) {
        let objStartOffset = -1
        let objEndOffset = -1
        let emptyKind = null
        let collectionState = 'unknown'
        let initialCount = null
        let isIterable = false
        if (eqIdx >= 0) {
          const rhsRelStart = eqIdx + 1
          const rhsAbsStart = afterKw + item.startOffset + rhsRelStart
          const rawRhs = commentFree.slice(rhsAbsStart, itemAbsEnd)
          const strippedRhs = strippedCode.slice(rhsAbsStart, itemAbsEnd)
          const unwrapped = unwrapObjectLiteralExpr(rawRhs)
          if (unwrapped.startsWith('{') && unwrapped.endsWith('}')) {
            const braceRelIdx = rawRhs.indexOf('{')
            if (braceRelIdx >= 0) {
              const candStart = rhsAbsStart + braceRelIdx
              const candEnd = matchBalancedDelim(strippedCode, candStart, '{', '}')
              if (candEnd > candStart) {
                objStartOffset = candStart
                objEndOffset = candEnd
              }
            }
          }
          const colRes = classifyCollectionRhs(strippedRhs, rawRhs)
          emptyKind = colRes.emptyKind
          collectionState = colRes.collectionState
          initialCount = colRes.initialCount ?? null
          isIterable = Boolean(colRes.isIterable)
        }
        const list = targetScope.declsByName.get(pat) || []
        list.push({
          name: pat,
          kind,
          scope: targetScope,
          declStart: m.index,
          itemAbsStart,
          stmtEnd,
          declStartLine,
          declEndLine,
          objStartOffset,
          objEndOffset,
          emptyKind,
          collectionState,
          initialCount,
          isIterable,
          isMutated: null,
          isCleared: null
        })
        targetScope.declsByName.set(pat, list)
      } else {
        const boundNames = new Set()
        collectPatternBindingNames(pat, boundNames)
        for (const bn of boundNames) {
          const list = targetScope.declsByName.get(bn) || []
          list.push({
            name: bn,
            kind,
            scope: targetScope,
            declStart: m.index,
            itemAbsStart,
            stmtEnd,
            declStartLine,
            declEndLine,
            objStartOffset: -1,
            objEndOffset: -1,
            emptyKind: null,
            collectionState: 'unknown',
            initialCount: null,
            isIterable: false,
            isMutated: null,
            isCleared: null
          })
          targetScope.declsByName.set(bn, list)
        }
      }
    }
  }
  return { root, strippedCode, commentFree }
}

function resolveScopedBinding(root, strippedCode, name, useOffset) {
  let scope = findScopeAt(root, useOffset)
  let crossedFunction = false
  while (scope) {
    const decls = scope.declsByName.get(name)
    if (decls && decls.length > 0) {
      let bestBefore = null
      for (const d of decls) {
        if (d.declStart < useOffset) bestBefore = d
      }
      if (bestBefore) return bestBefore
      const hoisted = decls.find((d) => d.kind === 'var' || crossedFunction)
      if (hoisted) return hoisted
    }
    if (scope.parent) {
      const params = extractScopeParamNames(strippedCode, scope)
      if (params.has(name)) {
        return { isParam: true, name, scope }
      }
    }
    if (scope.isFunctionScope) crossedFunction = true
    scope = scope.parent
  }
  return null
}

function evaluateCollectionBindingAt(root, strippedCode, commentFree, decl, useOffset) {
  const declRange = {
    startLine: decl.declStartLine,
    endLine: decl.declEndLine,
    extraRanges: []
  }
  if (!decl || decl.isParam) {
    return { state: 'unknown', count: null, emptyKind: null, declRange }
  }

  let state = decl.collectionState || 'unknown'
  let count = typeof decl.initialCount === 'number' ? decl.initialCount : null
  let emptyKind = decl.emptyKind || null
  let isIterable = Boolean(decl.isIterable || emptyKind === 'iterable')

  const start = Math.max(decl.scope.start, decl.stmtEnd)
  const end = Math.min(decl.scope.end, useOffset)
  if (end > start) {
    const slice = strippedCode.slice(start, end)
    const esc = decl.name.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')
    const opRe = new RegExp(
      `(?<![.\\w$])(?:${esc}\\s*(?:\\.\\s*(push|unshift|add|set|pop|shift|splice|clear|delete)\\s*\\(|\\.\\s*(length)\\s*=(?![=>])|\\[([^\\]]+)\\]\\s*=(?![=>])|\\.\\s*([A-Za-z_$][\\w$]*)\\s*=(?![=>])|=(?![=>]))|\\bObject\\s*\\.\\s*assign\\s*\\(\\s*${esc}\\s*,)`,
      'g'
    )
    let m
    while ((m = opRe.exec(slice)) !== null) {
      const stmtAbsOffset = start + m.index
      const isObjAssign = !m[1] && !m[2] && !m[3] && !m[4] && /^\bObject\b/.test(m[0])
      const identAbsOffset = isObjAssign
        ? stmtAbsOffset + m[0].lastIndexOf(decl.name)
        : stmtAbsOffset
      if (resolveScopedBinding(root, strippedCode, decl.name, identAbsOffset) !== decl) continue

      const unconditional = isUnconditionalBeforeCall(root, strippedCode, stmtAbsOffset, useOffset)
      const mutStartLine = lineNumberAt(strippedCode, stmtAbsOffset)
      let mutEndOffset = stmtAbsOffset + m[0].length - 1

      const method = m[1] || null
      const isLengthAssign = Boolean(m[2])
      const isBracketAssign = m[3] !== undefined
      const otherPropAssign = m[4] || null

      if (method) {
        const openParen = stmtAbsOffset + m[0].length - 1
        const closeParen = matchBalancedDelim(strippedCode, openParen, '(', ')')
        if (closeParen > openParen) mutEndOffset = closeParen
        const argsRaw =
          closeParen > openParen
            ? (commentFree || strippedCode).slice(openParen + 1, closeParen)
            : ''
        const args = argsRaw.trim() ? splitTopLevelArgs(argsRaw) : []

        if (!unconditional) {
          state = 'unknown'
          count = null
        } else if (method === 'clear') {
          state = 'empty'
          count = 0
          emptyKind = 'iterable'
          isIterable = true
        } else if (method === 'pop' || method === 'shift') {
          if (count !== null) {
            count = Math.max(0, count - 1)
            state = count === 0 ? 'empty' : 'non-empty'
            if (count === 0) {
              emptyKind = 'iterable'
              isIterable = true
            }
          } else if (state === 'empty') {
            count = 0
          } else {
            state = 'unknown'
            count = null
          }
        } else if (method === 'delete') {
          if (state === 'empty') {
            count = 0
          } else {
            state = 'unknown'
            count = null
          }
        } else if (method === 'splice') {
          if (args.length === 0) {
            // no-op
          } else if (args.length === 1) {
            const arg0 = stripTsTrailingAssertions(args[0].text)
            if (/^0$/.test(arg0)) {
              state = 'empty'
              count = 0
              emptyKind = 'iterable'
              isIterable = true
            } else if (/^-\d+$/.test(arg0) && count !== null && Math.abs(Number(arg0)) >= count) {
              state = 'empty'
              count = 0
              emptyKind = 'iterable'
              isIterable = true
            } else {
              state = 'unknown'
              count = null
            }
          } else if (args.length === 2) {
            const arg0 = stripTsTrailingAssertions(args[0].text)
            const arg1 = stripTsTrailingAssertions(args[1].text)
            const lenExprRe = new RegExp(`^${esc}\\s*\\.\\s*length$`)
            if (/^0$/.test(arg0)) {
              if (arg1 === 'Infinity' || lenExprRe.test(arg1)) {
                state = 'empty'
                count = 0
                emptyKind = 'iterable'
                isIterable = true
              } else if (/^\d+$/.test(arg1) && count !== null) {
                count = Math.max(0, count - Number(arg1))
                state = count === 0 ? 'empty' : 'non-empty'
                if (count === 0) {
                  emptyKind = 'iterable'
                  isIterable = true
                }
              } else {
                state = 'unknown'
                count = null
              }
            } else {
              state = 'unknown'
              count = null
            }
          } else {
            const arg0 = stripTsTrailingAssertions(args[0].text)
            const arg1 = stripTsTrailingAssertions(args[1].text)
            const inserted = args.slice(2).filter((a) => a.text.trim().length > 0)
            const hasSpread = inserted.some((a) => a.text.trim().startsWith('...'))
            const nonSpreadCount = inserted.filter((a) => !a.text.trim().startsWith('...')).length
            if (nonSpreadCount > 0) {
              state = 'populated'
              isIterable = true
              const lenExprRe = new RegExp(`^${esc}\\s*\\.\\s*length$`)
              if (!hasSpread && /^0$/.test(arg0)) {
                if (arg1 === 'Infinity' || lenExprRe.test(arg1)) {
                  count = nonSpreadCount
                } else if (/^\d+$/.test(arg1) && count !== null) {
                  count = Math.max(0, count - Number(arg1)) + nonSpreadCount
                } else {
                  count = null
                }
              } else {
                count = null
              }
            } else {
              state = 'unknown'
              count = null
            }
          }
        } else if (method === 'push' || method === 'unshift') {
          const validArgs = args.filter((a) => a.text.trim().length > 0)
          if (validArgs.length > 0) {
            const hasSpread = validArgs.some((a) => a.text.trim().startsWith('...'))
            const nonSpreadCount = validArgs.filter((a) => !a.text.trim().startsWith('...')).length
            if (nonSpreadCount > 0) {
              state = 'populated'
              isIterable = true
              count = !hasSpread && count !== null ? count + nonSpreadCount : null
            } else {
              if (state === 'empty') state = 'unknown'
              count = null
            }
          }
        } else if (method === 'add' || method === 'set') {
          if (args.length >= 1) {
            state = 'populated'
            isIterable = true
            count = count === 0 ? 1 : null
          }
        }
      } else if (isLengthAssign) {
        const rhsStart = stmtAbsOffset + m[0].length
        const rhsEnd = readSimpleStatementEnd(strippedCode, rhsStart)
        mutEndOffset = Math.max(stmtAbsOffset, rhsEnd - 1)
        const rhsRaw = (commentFree || strippedCode)
          .slice(rhsStart, rhsEnd)
          .replace(/;\s*$/, '')
          .trim()
        const rhsClean = stripTsTrailingAssertions(rhsRaw)
        if (!unconditional) {
          state = 'unknown'
          count = null
        } else if (/^(?:0(?:\.0+)?|0[xXoObB]0+)$/.test(rhsClean)) {
          state = 'empty'
          count = 0
          emptyKind = 'iterable'
          isIterable = true
        } else if (/^\d+$/.test(rhsClean)) {
          const n = Number(rhsClean)
          if (n === 0) {
            state = 'empty'
            count = 0
            emptyKind = 'iterable'
            isIterable = true
          } else if (count !== null && n <= count) {
            count = n
            state = 'non-empty'
          } else {
            state = 'unknown'
            count = null
          }
        } else {
          state = 'unknown'
          count = null
        }
      } else if (isBracketAssign) {
        const rhsStart = stmtAbsOffset + m[0].length
        const rhsEnd = readSimpleStatementEnd(strippedCode, rhsStart)
        mutEndOffset = Math.max(stmtAbsOffset, rhsEnd - 1)
        if (unconditional) {
          state = 'populated'
          count = null
          isIterable = true
        } else {
          state = 'unknown'
          count = null
        }
      } else if (isObjAssign || otherPropAssign) {
        if (emptyKind === 'object') {
          state = 'unknown'
          count = null
        }
      } else {
        // Whole-variable reassignment (`cases = ...`)
        const rhsStart = stmtAbsOffset + m[0].length
        const rhsEnd = readSimpleStatementEnd(strippedCode, rhsStart)
        mutEndOffset = Math.max(stmtAbsOffset, rhsEnd - 1)
        if (unconditional) {
          const strippedRhs = strippedCode.slice(rhsStart, rhsEnd).replace(/;\s*$/, '')
          const rawRhs = (commentFree || strippedCode).slice(rhsStart, rhsEnd).replace(/;\s*$/, '')
          const rhsRes = classifyCollectionRhs(strippedRhs, rawRhs)
          state = rhsRes.collectionState
          count = rhsRes.initialCount ?? null
          emptyKind = rhsRes.emptyKind
          isIterable = Boolean(rhsRes.isIterable || emptyKind === 'iterable')
        } else {
          state = 'unknown'
          count = null
        }
      }

      const mutEndLine = lineNumberAt(strippedCode, mutEndOffset)
      declRange.extraRanges.push({ startLine: mutStartLine, endLine: mutEndLine })
    }
  }

  return {
    state,
    count,
    emptyKind: state === 'empty' ? emptyKind || (isIterable ? 'iterable' : null) : null,
    declRange
  }
}

function resolveEmptyIterableAt(emptyIterCtx, varName, absOffset) {
  if (!emptyIterCtx || !varName) return null
  if (emptyIterCtx.scopeIndex) {
    const { root, strippedCode, commentFree } = emptyIterCtx.scopeIndex
    const decl = resolveScopedBinding(root, strippedCode, varName, absOffset)
    if (!decl || decl.isParam) return null
    const evalRes = evaluateCollectionBindingAt(root, strippedCode, commentFree, decl, absOffset)
    if (evalRes.state !== 'empty' || !evalRes.emptyKind) return null
    return {
      kind: evalRes.emptyKind,
      declRange: evalRes.declRange
    }
  }
  if (emptyIterCtx.emptyIterableVars?.has(varName)) {
    return { kind: 'iterable', declRange: null }
  }
  if (emptyIterCtx.emptyObjectVars?.has(varName)) {
    return { kind: 'object', declRange: null }
  }
  return null
}

function classifyCollectionExpr(expr, emptyIterCtx, absOffset = 0) {
  const s = stripTsTrailingAssertions(expr)
  if (!s) return { state: 'unknown', declRange: null }
  const direct = classifyCollectionRhs(s, s)
  if (direct.collectionState === 'empty' && direct.emptyKind === 'iterable') {
    return { state: 'empty', declRange: null }
  }
  if (direct.collectionState === 'non-empty') {
    return { state: 'non-empty', declRange: null }
  }
  if (/^[A-Za-z_$][\w$]*$/.test(s) && emptyIterCtx?.scopeIndex) {
    const { root, strippedCode, commentFree } = emptyIterCtx.scopeIndex
    const decl = resolveScopedBinding(root, strippedCode, s, absOffset)
    if (!decl || decl.isParam) return { state: 'unknown', declRange: null }
    const evalRes = evaluateCollectionBindingAt(root, strippedCode, commentFree, decl, absOffset)
    return { state: evalRes.state, declRange: evalRes.declRange }
  }
  return { state: 'unknown', declRange: null }
}

function declRangeTouchesAdded(declRange, addedLineSet) {
  if (!declRange || !addedLineSet || addedLineSet.size === 0) return false
  for (let ln = declRange.startLine; ln <= declRange.endLine; ln++) {
    if (addedLineSet.has(ln)) return true
  }
  if (Array.isArray(declRange.extraRanges)) {
    for (const r of declRange.extraRanges) {
      for (let ln = r.startLine; ln <= r.endLine; ln++) {
        if (addedLineSet.has(ln)) return true
      }
    }
  }
  return false
}

function isScopeAncestorOrEqual(ancestor, scope) {
  let cur = scope
  while (cur) {
    if (cur === ancestor) return true
    cur = cur.parent
  }
  return false
}

function isControlFlowParenHeader(code, openParenIdx, minBound) {
  let j = openParenIdx - 1
  while (j >= minBound && /\s/.test(code[j])) j--
  if (j < minBound || !/[A-Za-z0-9_$]/.test(code[j])) return false
  let wordStart = j
  while (wordStart > minBound && /[A-Za-z0-9_$]/.test(code[wordStart - 1])) wordStart--
  const word = code.slice(wordStart, j + 1)
  if (word === 'if' || word === 'while' || word === 'for' || word === 'with') return true
  if (word === 'await') {
    let k = wordStart - 1
    while (k >= minBound && /\s/.test(code[k])) k--
    if (k >= minBound && /[A-Za-z0-9_$]/.test(code[k])) {
      let fStart = k
      while (fStart > minBound && /[A-Za-z0-9_$]/.test(code[fStart - 1])) fStart--
      if (code.slice(fStart, k + 1) === 'for') return true
    }
  }
  return false
}

function isSwitchBlockScope(code, scope) {
  if (!scope || !scope.parent || code[scope.start] !== '{') return false
  const minBound = scope.parent.start
  let j = scope.start - 1
  while (j >= minBound && /\s/.test(code[j])) j--
  if (j < minBound || code[j] !== ')') return false
  const openP = findMatchingOpenDelim(code, j, '(', ')')
  if (openP < minBound) return false
  let k = openP - 1
  while (k >= minBound && /\s/.test(code[k])) k--
  if (k < minBound || !/[A-Za-z0-9_$]/.test(code[k])) return false
  let wStart = k
  while (wStart > minBound && /[A-Za-z0-9_$]/.test(code[wStart - 1])) wStart--
  return code.slice(wStart, k + 1) === 'switch'
}

function isUnconditionalBeforeCall(root, strippedCode, assignOffset, callOffset) {
  const assignScope = findScopeAt(root, assignOffset)
  const callScope = findScopeAt(root, callOffset)
  if (!isScopeAncestorOrEqual(assignScope, callScope)) return false

  // If inside a `switch (...) { ... }` block, another case/default/break between assign and call makes it conditional
  if (isSwitchBlockScope(strippedCode, assignScope)) {
    const between = strippedCode.slice(assignOffset, callOffset)
    if (/\b(?:case|default|break)\b/.test(between)) return false
  }

  const minBound = assignScope.start + (strippedCode[assignScope.start] === '{' ? 1 : 0)

  // First check whether `assignOffset` sits inside any enclosing unmatched `(...)` of a control-flow header (`for (...)`, `if (...)`, `while (...)`, `with (...)`)
  {
    let pD = 0
    let bD = 0
    let sD = 0
    for (let i = assignOffset - 1; i >= minBound; i--) {
      const c = strippedCode[i]
      if (c === '}') bD++
      else if (c === '{') bD = Math.max(0, bD - 1)
      else if (c === ']') sD++
      else if (c === '[') sD = Math.max(0, sD - 1)
      else if (c === ')') pD++
      else if (c === '(') {
        if (pD === 0 && bD === 0 && sD === 0) {
          if (isControlFlowParenHeader(strippedCode, i, minBound)) return false
        } else {
          pD = Math.max(0, pD - 1)
        }
      }
    }
  }

  // Walk backward across whitespace/newlines to inspect the actual enclosing statement context
  let cur = assignOffset
  let expectExpr = false
  let steps = 0
  while (cur > minBound && steps++ < 64) {
    let p = cur - 1
    let crossedNewline = false
    while (p >= minBound && /\s/.test(strippedCode[p])) {
      if (strippedCode[p] === '\n') crossedNewline = true
      p--
    }
    if (p < minBound) return true

    const ch = strippedCode[p]
    if (ch === ';' || ch === '{' || ch === '}') {
      return !expectExpr
    }
    if (ch === '?') {
      return false
    }
    if (ch === ':') {
      return false
    }
    if (ch === '&' && p > minBound && strippedCode[p - 1] === '&') {
      return false
    }
    if (ch === '|' && p > minBound && strippedCode[p - 1] === '|') {
      return false
    }
    if (ch === ')') {
      const openP = findMatchingOpenDelim(strippedCode, p, '(', ')')
      if (openP < minBound) return false
      if (isControlFlowParenHeader(strippedCode, openP, minBound)) return false
      if (!expectExpr && crossedNewline) return true
      cur = openP
      expectExpr = true
      continue
    }
    if (ch === '(') {
      if (isControlFlowParenHeader(strippedCode, p, minBound)) return false
      cur = p
      continue
    }
    if (ch === ']') {
      if (!expectExpr && crossedNewline) return true
      const openB = findMatchingOpenDelim(strippedCode, p, '[', ']')
      if (openB < minBound) return false
      cur = openB
      expectExpr = true
      continue
    }
    if (ch === '"' || ch === "'" || ch === '`') {
      if (!expectExpr && crossedNewline) return true
      let q = p - 1
      while (q >= minBound && strippedCode[q] !== ch) q--
      if (q < minBound) return false
      cur = q
      expectExpr = false
      continue
    }
    if (',=+-*/%<>^&|!~.'.includes(ch)) {
      cur = p
      expectExpr = true
      continue
    }
    if (/[A-Za-z0-9_$]/.test(ch)) {
      let wordStart = p
      while (wordStart > minBound && /[A-Za-z0-9_$]/.test(strippedCode[wordStart - 1])) {
        wordStart--
      }
      const word = strippedCode.slice(wordStart, p + 1)
      if (word === 'else' || word === 'case' || word === 'default') return false
      if (
        word === 'void' ||
        word === 'await' ||
        word === 'typeof' ||
        word === 'delete' ||
        word === 'return' ||
        word === 'yield' ||
        word === 'throw'
      ) {
        cur = wordStart
        expectExpr = false
        continue
      }
      if (!expectExpr && crossedNewline) return true
      cur = wordStart
      expectExpr = false
      continue
    }
    return false
  }
  return true
}

function extractCallbackFromTestCallArgs(strippedCode, openParen, closeParen) {
  const argsSlice = strippedCode.slice(openParen + 1, closeParen)
  const args = splitTopLevelArgs(argsSlice)
  if (args.length === 0) return null
  const cbArg = args[args.length - 1]
  const cbText = cbArg.text
  const cbAbsStart = openParen + 1 + cbArg.startOffset
  // Locate top-level `=>` or `function ... {` in the callback argument
  let pD = 0
  let bD = 0
  let sD = 0
  for (let i = 0; i < cbText.length; i++) {
    const ch = cbText[i]
    if (ch === '(') pD++
    else if (ch === ')') pD = Math.max(0, pD - 1)
    else if (ch === '{') {
      if (pD === 0 && bD === 0 && sD === 0) {
        const prefix = cbText.slice(0, i)
        if (/\bfunction\b[^{]*\)\s*(?::\s*[^{]+)?$/.test(prefix)) {
          const closeBrace = matchBalancedDelim(strippedCode, cbAbsStart + i, '{', '}')
          if (closeBrace > cbAbsStart + i) {
            return {
              contextParam: extractCallbackParamContext(prefix),
              bodyStart: cbAbsStart + i + 1,
              bodyEnd: closeBrace
            }
          }
        }
      }
      bD++
    } else if (ch === '}') bD = Math.max(0, bD - 1)
    else if (ch === '[') sD++
    else if (ch === ']') sD = Math.max(0, sD - 1)
    else if (ch === '=' && cbText[i + 1] === '>' && pD === 0 && bD === 0 && sD === 0) {
      const contextParam = extractCallbackParamContext(cbText.slice(0, i))
      let j = i + 2
      while (j < cbText.length && /\s/.test(cbText[j])) j++
      if (cbText[j] === '{') {
        const openBrace = cbAbsStart + j
        const closeBrace = matchBalancedDelim(strippedCode, openBrace, '{', '}')
        if (closeBrace > openBrace) {
          return {
            contextParam,
            bodyStart: openBrace + 1,
            bodyEnd: closeBrace
          }
        }
      } else {
        return {
          contextParam,
          bodyStart: cbAbsStart + j,
          bodyEnd: openParen + 1 + cbArg.endOffset
        }
      }
      break
    }
  }
  return null
}

function collectRecognizedSubtestCalls(strippedCode) {
  const subtestCalls = []
  const seenOpenParens = new Set()
  const fileFunctions = new Map()
  for (const decl of collectFunctionDeclarations(strippedCode)) {
    fileFunctions.set(decl.name, decl)
  }

  const resolveCbInfo = (openParen, closeParen) => {
    const inline = extractCallbackFromTestCallArgs(strippedCode, openParen, closeParen)
    if (inline) return inline
    const args = splitTopLevelArgs(strippedCode.slice(openParen + 1, closeParen))
    const lastArg = args.length >= 2 ? args[args.length - 1].text.trim() : ''
    if (/^[A-Za-z_$][\w$]*$/.test(lastArg)) {
      const fnDecl = fileFunctions.get(lastArg)
      if (fnDecl) {
        return {
          contextParam: fnDecl.contextParam,
          bodyStart: fnDecl.bodyOpen + 1,
          bodyEnd: fnDecl.bodyClose
        }
      }
    }
    return null
  }

  const scanBodyForSubtests = (contextParam, bodyStart, bodyEnd, depth = 0) => {
    if (depth > 8 || !contextParam) return
    const bodyText = strippedCode.slice(bodyStart, bodyEnd)
    const { contextAliases } = collectTestContextAliases(bodyText, contextParam)
    if (contextAliases.size === 0) return

    for (const aliasName of contextAliases) {
      const escaped = aliasName.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')
      const subTestRe = new RegExp(`(?<![.\\w$])${escaped}\\s*(?:\\?\\.|\\.)\\s*test\\s*\\(`, 'g')
      let subMatch
      while ((subMatch = subTestRe.exec(bodyText)) !== null) {
        const callOffset = bodyStart + subMatch.index
        const openParen = bodyStart + subMatch.index + subMatch[0].length - 1
        const closeParen = matchBalancedDelim(strippedCode, openParen, '(', ')')
        if (closeParen <= openParen) continue
        if (!seenOpenParens.has(openParen)) {
          seenOpenParens.add(openParen)
          subtestCalls.push({ callOffset, openParen, closeParen })
        }
        const cbInfo = resolveCbInfo(openParen, closeParen)
        if (cbInfo) {
          scanBodyForSubtests(cbInfo.contextParam, cbInfo.bodyStart, cbInfo.bodyEnd, depth + 1)
        }
      }
    }
  }

  const topTestRe = /(?<![.\w$])(?:test|it)\s*\(/g
  let m
  while ((m = topTestRe.exec(strippedCode)) !== null) {
    const openParen = m.index + m[0].length - 1
    const closeParen = matchBalancedDelim(strippedCode, openParen, '(', ')')
    if (closeParen <= openParen) continue
    const cbInfo = resolveCbInfo(openParen, closeParen)
    if (cbInfo) {
      scanBodyForSubtests(cbInfo.contextParam, cbInfo.bodyStart, cbInfo.bodyEnd, 0)
    }
  }

  return subtestCalls
}

function findEnclosingConditionalHeaderLine(strippedCode, root, assignOffset) {
  const assignScope = findScopeAt(root, assignOffset)
  const scanBeforeOffset = (offset, minBound) => {
    let p = offset - 1
    while (p >= minBound && /\s/.test(strippedCode[p])) p--
    if (p < minBound) return null
    if (strippedCode[p] === ')') {
      const openP = findMatchingOpenDelim(strippedCode, p, '(', ')')
      if (openP >= minBound && isControlFlowParenHeader(strippedCode, openP, minBound)) {
        let k = openP - 1
        while (k >= minBound && /\s/.test(strippedCode[k])) k--
        let wStart = k
        while (wStart > minBound && /[A-Za-z0-9_$]/.test(strippedCode[wStart - 1])) wStart--
        return lineNumberAt(strippedCode, wStart)
      }
    } else if (/[A-Za-z0-9_$]/.test(strippedCode[p])) {
      let wStart = p
      while (wStart > minBound && /[A-Za-z0-9_$]/.test(strippedCode[wStart - 1])) wStart--
      const word = strippedCode.slice(wStart, p + 1)
      if (word === 'else') return lineNumberAt(strippedCode, wStart)
    }
    return null
  }
  const minBound = assignScope.start + (strippedCode[assignScope.start] === '{' ? 1 : 0)
  const directHeader = scanBeforeOffset(assignOffset, minBound)
  if (directHeader !== null) return directHeader
  if (assignScope.parent && strippedCode[assignScope.start] === '{') {
    return scanBeforeOffset(assignScope.start, assignScope.parent.start)
  }
  return null
}

function resolveEffectiveSkipPropsForIdent(
  identName,
  useOffset,
  commentFree,
  strippedCode,
  scopeIndex,
  depth = 0
) {
  const empty = { skip: null, todo: null, only: null }
  if (depth > 6 || !scopeIndex || !identName) return empty
  const chosen = resolveScopedBinding(scopeIndex.root, strippedCode, identName, useOffset)
  if (!chosen || chosen.isParam) return empty

  // Seed effective skip/todo/only property state from initial object literal (if any)
  const propState =
    chosen.objStartOffset >= 0 && chosen.objEndOffset > chosen.objStartOffset
      ? extractSkipPropsFromObjectLiteral(
          commentFree,
          strippedCode,
          chosen.objStartOffset,
          chosen.objEndOffset,
          scopeIndex,
          depth + 1
        )
      : { skip: null, todo: null, only: null }

  const relatedLines = new Set(propState._relatedLines || [])
  for (let ln = chosen.declStartLine; ln <= chosen.declEndLine; ln++) {
    relatedLines.add(ln)
  }

  // Scan intervening whole-object reassignments (`options = ...`) and property mutations (`options.skip = ...`)
  const betweenStart = Math.max(chosen.stmtEnd, chosen.objEndOffset + 1)
  if (useOffset > betweenStart) {
    const betweenStripped = strippedCode.slice(betweenStart, useOffset)
    const betweenRaw = commentFree.slice(betweenStart, useOffset)
    const escName = identName.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')
    const modRe = new RegExp(
      `(?<![.\\w$])${escName}\\s*(?:\\.\\s*(skip|todo|only)\\s*=(?![=>])|=(?![=>]))`,
      'g'
    )
    let mod
    while ((mod = modRe.exec(betweenStripped)) !== null) {
      const modAbsOffset = betweenStart + mod.index
      if (resolveScopedBinding(scopeIndex.root, strippedCode, identName, modAbsOffset) !== chosen) {
        continue
      }
      const propName = mod[1] || null
      const valStart = mod.index + mod[0].length
      const valEnd = readSimpleStatementEnd(betweenStripped, valStart)
      const rawVal = betweenRaw.slice(valStart, valEnd).replace(/;\s*$/, '').trim()
      const unconditional = isUnconditionalBeforeCall(
        scopeIndex.root,
        strippedCode,
        modAbsOffset,
        useOffset
      )
      const mutLine = lineNumberAt(strippedCode, modAbsOffset)
      const mutEndLine = lineNumberAt(strippedCode, betweenStart + Math.max(mod.index, valEnd - 1))
      for (let ln = mutLine; ln <= mutEndLine; ln++) relatedLines.add(ln)
      if (!unconditional) {
        const hdrLine = findEnclosingConditionalHeaderLine(
          strippedCode,
          scopeIndex.root,
          modAbsOffset
        )
        if (hdrLine !== null) relatedLines.add(hdrLine)
      }

      if (propName) {
        const kind = classifySkipOptionValue(rawVal)
        if (unconditional) {
          if (kind === 'falsy') {
            propState[propName] = null
            if (!propState._explicitFalsy) propState._explicitFalsy = new Set()
            propState._explicitFalsy.add(propName)
          } else {
            const touchLines = new Set()
            for (let ln = mutLine; ln <= mutEndLine; ln++) touchLines.add(ln)
            propState[propName] = { kind, keyLine: mutLine, valLine: mutEndLine, touchLines }
            propState._explicitFalsy?.delete(propName)
          }
        } else if (kind !== 'falsy') {
          if (!propState[propName] || propState[propName].kind !== 'static-truthy') {
            const touchLines = new Set()
            for (let ln = mutLine; ln <= mutEndLine; ln++) touchLines.add(ln)
            propState[propName] = {
              kind: 'dynamic',
              keyLine: mutLine,
              valLine: mutEndLine,
              touchLines
            }
            propState._explicitFalsy?.delete(propName)
          }
        }
      } else {
        // Whole-object reassignment: `options = { ... }` or `options = other`
        const unwrappedRhs = unwrapObjectLiteralExpr(rawVal)
        let nextProps = null
        if (unwrappedRhs.startsWith('{') && unwrappedRhs.endsWith('}')) {
          const braceRelIdx = betweenRaw.indexOf('{', valStart)
          if (braceRelIdx >= 0 && braceRelIdx < valEnd) {
            const candStart = betweenStart + braceRelIdx
            const candEnd = matchBalancedDelim(strippedCode, candStart, '{', '}')
            if (candEnd > candStart) {
              nextProps = extractSkipPropsFromObjectLiteral(
                commentFree,
                strippedCode,
                candStart,
                candEnd,
                scopeIndex,
                depth + 1
              )
            }
          }
        } else if (/^[A-Za-z_$][\w$]*$/.test(unwrappedRhs)) {
          nextProps = resolveEffectiveSkipPropsForIdent(
            unwrappedRhs,
            modAbsOffset,
            commentFree,
            strippedCode,
            scopeIndex,
            depth + 1
          )
        }
        if (unconditional) {
          propState.skip = nextProps ? nextProps.skip : null
          propState.todo = nextProps ? nextProps.todo : null
          propState.only = nextProps ? nextProps.only : null
          propState._explicitFalsy = nextProps?._explicitFalsy
            ? new Set(nextProps._explicitFalsy)
            : undefined
        } else {
          for (const key of ['skip', 'todo', 'only']) {
            if (nextProps?.[key]) {
              if (!propState[key] || propState[key].kind !== 'static-truthy') {
                const touchLines = new Set(nextProps[key].touchLines || [])
                for (let ln = mutLine; ln <= mutEndLine; ln++) touchLines.add(ln)
                propState[key] = {
                  kind: 'dynamic',
                  keyLine: nextProps[key].keyLine,
                  valLine: nextProps[key].valLine,
                  touchLines
                }
                propState._explicitFalsy?.delete(key)
              }
            } else if (!nextProps?._explicitFalsy?.has(key)) {
              propState._explicitFalsy?.delete(key)
            }
          }
        }
      }
    }
  }

  propState._relatedLines = relatedLines
  for (const key of ['skip', 'todo', 'only']) {
    if (propState[key]) {
      const mergedTouch = new Set(propState[key].touchLines || [])
      for (let ln = propState[key].keyLine; ln <= propState[key].valLine; ln++) {
        mergedTouch.add(ln)
      }
      for (const ln of relatedLines) mergedTouch.add(ln)
      propState[key] = { ...propState[key], touchLines: mergedTouch }
    }
  }
  return propState
}

function mapUnchangedHeadLineToBaseLine(hunks, headLine) {
  if (!Array.isArray(hunks) || hunks.length === 0) return headLine
  let delta = 0
  for (const h of hunks) {
    const newStart = h.newStart
    const newEnd = h.newStart + h.newCount - 1
    if (headLine < newStart) break
    if (h.newCount > 0 && headLine <= newEnd) return null
    delta += h.oldCount - h.newCount
  }
  return headLine + delta
}

function collectTestCallSkipStates(rawSource, strippedCode, scopeIndex = null) {
  const commentFree = stripJsCommentsOnly(rawSource)
  const resolvedScopeIndex = scopeIndex || buildFileLexicalIndex(commentFree, strippedCode)

  const callsToInspect = []
  const seenOpenParens = new Set()
  const callRe = /(?<![.\w$])(test|it|describe|suite)\s*\(/g
  let m
  while ((m = callRe.exec(strippedCode)) !== null) {
    const openParen = m.index + m[0].length - 1
    const closeParen = matchBalancedDelim(strippedCode, openParen, '(', ')')
    if (closeParen < 0) continue
    seenOpenParens.add(openParen)
    callsToInspect.push({ callOffset: m.index, openParen, closeParen, callKind: m[1] })
  }
  for (const sub of collectRecognizedSubtestCalls(strippedCode)) {
    if (!seenOpenParens.has(sub.openParen)) {
      seenOpenParens.add(sub.openParen)
      callsToInspect.push({ ...sub, callKind: 'subtest' })
    }
  }
  callsToInspect.sort((a, b) => a.callOffset - b.callOffset)

  const records = []
  for (const { callOffset, openParen, closeParen, callKind } of callsToInspect) {
    const callLine = lineNumberAt(strippedCode, callOffset)
    const rawArgs = commentFree.slice(openParen + 1, closeParen)
    const args = splitTopLevelArgs(rawArgs)
    let testName = null
    if (args.length > 0) {
      const firstTrim = args[0].text.trim()
      const nameMatch = /^(['"`])((?:\\.|(?!\1)[^\n])*)\1$/.exec(firstTrim)
      if (nameMatch) testName = nameMatch[2]
    }

    const mergedProps = { skip: null, todo: null, only: null }
    let optArgStartLine = callLine
    let optArgEndLine = callLine
    let hasOptArg = false

    for (let argIdx = 0; argIdx < args.length; argIdx++) {
      const arg = args[argIdx]
      const trimmed = arg.text.trim()
      if (!trimmed) continue
      const leadingWs = arg.text.length - arg.text.trimStart().length
      const trailingWs = arg.text.length - arg.text.trimEnd().length
      const argTrimStartOffset = openParen + 1 + arg.startOffset + leadingWs
      const argTrimEndOffset = Math.max(
        argTrimStartOffset,
        openParen + 1 + arg.endOffset - trailingWs - 1
      )
      const argStartLine = lineNumberAt(strippedCode, argTrimStartOffset)
      const argEndLine = lineNumberAt(strippedCode, argTrimEndOffset)

      const unwrapped = unwrapObjectLiteralExpr(trimmed)
      let argProps = null
      if (unwrapped.startsWith('{') && unwrapped.endsWith('}')) {
        const braceIdx = arg.text.indexOf('{')
        if (braceIdx < 0) continue
        const objStartOffset = openParen + 1 + arg.startOffset + braceIdx
        const objEndOffset = matchBalancedDelim(strippedCode, objStartOffset, '{', '}')
        if (objEndOffset <= objStartOffset) continue
        argProps = extractSkipPropsFromObjectLiteral(
          commentFree,
          strippedCode,
          objStartOffset,
          objEndOffset,
          resolvedScopeIndex
        )
      } else {
        const canBeOptionsIdent = argIdx > 0 || (argIdx === 0 && args.length >= 2)
        if (canBeOptionsIdent && /^[A-Za-z_$][\w$]*$/.test(unwrapped)) {
          argProps = resolveEffectiveSkipPropsForIdent(
            unwrapped,
            callOffset,
            commentFree,
            strippedCode,
            resolvedScopeIndex
          )
        }
      }
      if (argProps) {
        if (!hasOptArg) {
          optArgStartLine = argStartLine
          optArgEndLine = argEndLine
          hasOptArg = true
        }
        for (const key of ['skip', 'todo', 'only']) {
          if (argProps[key]) {
            mergedProps[key] = {
              ...argProps[key],
              argStartLine,
              argEndLine
            }
          }
        }
      }
    }

    records.push({
      callOffset,
      callLine,
      callKind,
      testName,
      argStartLine: optArgStartLine,
      argEndLine: optArgEndLine,
      props: mergedProps
    })
  }
  return records
}

function findStaticSkipOptionLines(
  rawSource,
  strippedCode,
  addedLineSet,
  scopeIndex = null,
  baseCtx = null
) {
  const staticHits = new Set()
  const conditionalHits = new Set()
  const headCalls = collectTestCallSkipStates(rawSource, strippedCode, scopeIndex)

  const hasBase = Boolean(baseCtx && typeof baseCtx.baseContent === 'string')
  const matchedBaseByHeadIdx = new Map()
  if (hasBase) {
    const baseCalls = collectTestCallSkipStates(
      baseCtx.baseContent,
      baseCtx.baseStripped,
      baseCtx.baseScopeIndex
    )
    const usedBase = new Set()

    // Pass 1: exact unchanged line mapping via diff hunks
    for (let hi = 0; hi < headCalls.length; hi++) {
      const hc = headCalls[hi]
      if (addedLineSet.has(hc.callLine)) continue
      const mappedBaseLine = mapUnchangedHeadLineToBaseLine(baseCtx.hunks, hc.callLine)
      if (mappedBaseLine === null) continue
      const bi = baseCalls.findIndex(
        (bc, idx) =>
          !usedBase.has(idx) &&
          bc.callLine === mappedBaseLine &&
          bc.callKind === hc.callKind &&
          bc.testName === hc.testName
      )
      if (bi >= 0) {
        usedBase.add(bi)
        matchedBaseByHeadIdx.set(hi, baseCalls[bi])
      }
    }

    // Pass 2: match remaining named test calls by (callKind, testName) in source order
    for (let hi = 0; hi < headCalls.length; hi++) {
      if (matchedBaseByHeadIdx.has(hi)) continue
      const hc = headCalls[hi]
      if (hc.testName === null) continue
      const bi = baseCalls.findIndex(
        (bc, idx) =>
          !usedBase.has(idx) && bc.callKind === hc.callKind && bc.testName === hc.testName
      )
      if (bi >= 0) {
        usedBase.add(bi)
        matchedBaseByHeadIdx.set(hi, baseCalls[bi])
      }
    }

    // Pass 3: match remaining unnamed test calls by callKind in source order
    for (let hi = 0; hi < headCalls.length; hi++) {
      if (matchedBaseByHeadIdx.has(hi)) continue
      const hc = headCalls[hi]
      if (hc.testName !== null) continue
      const bi = baseCalls.findIndex(
        (bc, idx) => !usedBase.has(idx) && bc.callKind === hc.callKind && bc.testName === null
      )
      if (bi >= 0) {
        usedBase.add(bi)
        matchedBaseByHeadIdx.set(hi, baseCalls[bi])
      }
    }
  }

  for (let hi = 0; hi < headCalls.length; hi++) {
    const hc = headCalls[hi]
    const matchedBase = matchedBaseByHeadIdx.get(hi) || null

    for (const key of ['skip', 'todo', 'only']) {
      const entry = hc.props[key]
      if (!entry) continue
      const argStartLine = entry.argStartLine ?? hc.argStartLine
      const argEndLine = entry.argEndLine ?? hc.argEndLine

      let propTouches = false
      for (let ln = entry.keyLine; ln <= entry.valLine; ln++) {
        if (addedLineSet.has(ln)) {
          propTouches = true
          break
        }
      }

      let earliestAddedTouch = null
      if (entry.touchLines) {
        for (const ln of entry.touchLines) {
          if (addedLineSet.has(ln)) {
            if (earliestAddedTouch === null || ln < earliestAddedTouch) {
              earliestAddedTouch = ln
            }
          }
        }
      }

      let argTouchesAdded = addedLineSet.has(hc.callLine)
      if (!argTouchesAdded) {
        for (let ln = argStartLine; ln <= argEndLine; ln++) {
          if (addedLineSet.has(ln)) {
            argTouchesAdded = true
            break
          }
        }
      }

      const baseEntry = matchedBase ? matchedBase.props[key] : null
      const transitionedToSkip = hasBase && baseEntry === null
      const tightenedToStatic =
        hasBase &&
        baseEntry !== null &&
        baseEntry.kind === 'dynamic' &&
        entry.kind === 'static-truthy'

      const shouldReport = hasBase
        ? transitionedToSkip || tightenedToStatic || propTouches || argTouchesAdded
        : propTouches || earliestAddedTouch !== null || argTouchesAdded

      if (shouldReport) {
        const reportLine = propTouches
          ? entry.keyLine
          : earliestAddedTouch !== null
            ? earliestAddedTouch
            : argTouchesAdded
              ? argStartLine
              : entry.keyLine
        if (entry.kind === 'static-truthy') staticHits.add(reportLine)
        else conditionalHits.add(reportLine)
      }
    }
  }

  return {
    staticLines: [...staticHits].sort((a, b) => a - b),
    conditionalLines: [...conditionalHits].sort((a, b) => a - b)
  }
}

function parseFirstParamContext(rawParamList) {
  const empty = { name: null, destructuredSkipTodo: [] }
  if (!rawParamList || typeof rawParamList !== 'string') return empty
  const trimmed = rawParamList.trim()
  if (!trimmed) return empty
  const parts = splitTopLevelDecls(trimmed)
  const first = (parts[0]?.text || '').trim()
  if (!first) return empty
  if (first.startsWith('{')) {
    const closeBrace = matchBalancedDelim(first, 0, '{', '}')
    if (closeBrace <= 0) return empty
    const inner = first.slice(1, closeBrace)
    const destructuredSkipTodo = []
    for (const item of splitTopLevelArgs(inner)) {
      const entry = item.text.trim()
      if (!entry) continue
      const aliasMatch = /^(skip|todo)\s*:\s*([A-Za-z_$][\w$]*)/.exec(entry)
      if (aliasMatch) {
        destructuredSkipTodo.push(aliasMatch[2])
        continue
      }
      const directMatch = /^(skip|todo)(?:\s*=|\s*$)/.exec(entry)
      if (directMatch) {
        destructuredSkipTodo.push(directMatch[1])
      }
    }
    return { name: null, destructuredSkipTodo }
  }
  const idMatch = /^([A-Za-z_$][\w$]*)/.exec(first)
  return idMatch ? { name: idMatch[1], destructuredSkipTodo: [] } : empty
}

function extractCallbackParamContext(callbackHeader) {
  if (!callbackHeader || typeof callbackHeader !== 'string') {
    return { name: null, destructuredSkipTodo: [] }
  }
  let s = callbackHeader.trim()
  if (!s) return { name: null, destructuredSkipTodo: [] }
  const fnMatch = /^(?:async\s+)?function\b(?:\s*[A-Za-z_$][\w$]*)?\s*(?:<[^>]*>)?\s*\(/.exec(s)
  if (fnMatch) {
    const open = fnMatch[0].length - 1
    const close = matchBalancedDelim(s, open, '(', ')')
    if (close > open) {
      return parseFirstParamContext(s.slice(open + 1, close))
    }
    return { name: null, destructuredSkipTodo: [] }
  }
  s = s.replace(/^async\s+/, '').trim()
  if (s.startsWith('<')) {
    const closeAngle = matchBalancedDelim(s, 0, '<', '>')
    if (closeAngle > 0) s = s.slice(closeAngle + 1).trim()
  }
  if (s.startsWith('(')) {
    const close = matchBalancedDelim(s, 0, '(', ')')
    if (close > 0) {
      return parseFirstParamContext(s.slice(1, close))
    }
    return { name: null, destructuredSkipTodo: [] }
  }
  const bareMatch = /^([A-Za-z_$][\w$]*)\b/.exec(s)
  return bareMatch
    ? { name: bareMatch[1], destructuredSkipTodo: [] }
    : { name: null, destructuredSkipTodo: [] }
}

function collectTestContextAliases(bodyCode, contextParam) {
  const contextAliases = new Set()
  const skipMethodAliases = new Set()
  const aliasDeclOffsets = new Map()
  if (contextParam?.name) {
    contextAliases.add(contextParam.name)
  }
  for (const d of contextParam?.destructuredSkipTodo || []) {
    skipMethodAliases.add(d)
  }
  if (contextAliases.size === 0 || !bodyCode) {
    return { contextAliases, skipMethodAliases, aliasDeclOffsets }
  }

  for (let pass = 0; pass < 3; pass++) {
    let added = false
    const currentNames = [...contextAliases]
    for (const srcName of currentNames) {
      const esc = srcName.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')
      // 1. Variable alias: `const ctx = t`, `let c2 = ctx as any`, `ctx = t`
      const varAliasRe = new RegExp(
        `(?:\\b(?:const|let|var)\\s+)?([A-Za-z_$][\\w$]*)\\s*(?::[^=;\\n]+)?=\\s*\\(*\\s*${esc}\\b\\s*(?:!|(?:as|satisfies)\\s+[A-Za-z_$][\\w$.<>|\\s]*)?\\)*\\s*(?:[;,\\n]|$)`,
        'g'
      )
      let am
      while ((am = varAliasRe.exec(bodyCode)) !== null) {
        const target = am[1]
        if (
          target &&
          !CONTROL_FLOW_KEYWORDS.has(target) &&
          target !== 'return' &&
          !contextAliases.has(target)
        ) {
          contextAliases.add(target)
          aliasDeclOffsets.set(target, am.index)
          added = true
        }
      }

      // 2. Destructured skip/todo: `const { skip, todo: td } = t`
      const destrRe = new RegExp(
        `\\b(?:const|let|var)\\s*\\{([^}]+)\\}\\s*(?::[^=]+)?=\\s*\\(*\\s*${esc}\\b`,
        'g'
      )
      let dm
      while ((dm = destrRe.exec(bodyCode)) !== null) {
        for (const item of splitTopLevelArgs(dm[1])) {
          const entry = item.text.trim()
          const aliasMatch = /^(skip|todo)\s*:\s*([A-Za-z_$][\w$]*)/.exec(entry)
          if (aliasMatch) {
            skipMethodAliases.add(aliasMatch[2])
            aliasDeclOffsets.set(aliasMatch[2], dm.index)
            continue
          }
          const directMatch = /^(skip|todo)(?:\s*=|\s*$)/.exec(entry)
          if (directMatch) {
            skipMethodAliases.add(directMatch[1])
            aliasDeclOffsets.set(directMatch[1], dm.index)
          }
        }
      }

      // 3. Method alias: `const skipFn = t.skip` / `const skipFn = t?.skip`
      const methodRe = new RegExp(
        `\\b(?:const|let|var)\\s+([A-Za-z_$][\\w$]*)\\s*(?::[^=]+)?=\\s*${esc}\\s*(?:\\?\\.|\\.)\\s*(?:skip|todo)(?:\\s*\\.\\s*bind\\s*\\([^)]*\\))?`,
        'g'
      )
      let mm
      while ((mm = methodRe.exec(bodyCode)) !== null) {
        if (mm[1]) {
          skipMethodAliases.add(mm[1])
          aliasDeclOffsets.set(mm[1], mm.index)
        }
      }
    }
    if (!added) break
  }

  return { contextAliases, skipMethodAliases, aliasDeclOffsets }
}

function findTestContextSkipLines(strippedCode, block, addedLineSet) {
  const hits = new Set()
  const ctx = block.contextParam
  if (!ctx) return []
  const bodyStart = block.bodyOpenOffset + 1
  const rawBody = strippedCode.slice(bodyStart, block.bodyCloseOffset)

  const recordMatches = (re, baseOff, text, extraLine) => {
    re.lastIndex = 0
    let match
    while ((match = re.exec(text)) !== null) {
      const openParen = match.index + match[0].length - 1
      const closeParen = matchBalancedDelim(text, openParen, '(', ')')
      const endIdx = closeParen >= 0 ? closeParen : match.index + match[0].length - 1
      const startLine = lineNumberAt(strippedCode, baseOff + match.index)
      const endLine = lineNumberAt(strippedCode, baseOff + endIdx)
      let touches = extraLine !== undefined && addedLineSet.has(extraLine)
      if (!touches) {
        for (let ln = startLine; ln <= endLine; ln++) {
          if (addedLineSet.has(ln)) {
            touches = true
            break
          }
        }
      }
      if (touches) {
        hits.add(startLine)
      }
    }
  }

  const scanScope = (scopeCtx, scopeBodyStart, scopeBodyText) => {
    const { contextAliases, skipMethodAliases, aliasDeclOffsets } = collectTestContextAliases(
      scopeBodyText,
      scopeCtx
    )
    for (const aliasName of contextAliases) {
      const escaped = aliasName.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')
      const declOff = aliasDeclOffsets.get(aliasName)
      const declLine =
        declOff !== undefined ? lineNumberAt(strippedCode, scopeBodyStart + declOff) : undefined
      // Matches `t.skip()`, `t?.skip()`, `t.skip?.()`, `t?.skip?.()`, `ctx.todo?.()`, etc.
      recordMatches(
        new RegExp(
          `(?<![.\\w$])${escaped}\\s*(?:\\?\\.|\\.)\\s*(?:skip|todo)\\s*(?:\\?\\.)?\\s*\\(`,
          'g'
        ),
        scopeBodyStart,
        scopeBodyText,
        declLine
      )
    }
    for (const dName of skipMethodAliases) {
      const escaped = dName.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')
      const declOff = aliasDeclOffsets.get(dName)
      const declLine =
        declOff !== undefined ? lineNumberAt(strippedCode, scopeBodyStart + declOff) : undefined
      recordMatches(
        new RegExp(`(?<![.\\w$])${escaped}\\s*(?:\\?\\.)?\\s*\\(`, 'g'),
        scopeBodyStart,
        scopeBodyText,
        declLine
      )
    }
    return contextAliases
  }

  const scanScopeRecursive = (scopeCtx, scopeBodyStart, scopeBodyText, depth = 0) => {
    if (depth > 8 || !scopeCtx) return
    const aliases = scanScope(scopeCtx, scopeBodyStart, scopeBodyText)
    for (const aliasName of aliases) {
      const escaped = aliasName.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')
      const subTestRe = new RegExp(`(?<![.\\w$])${escaped}\\s*(?:\\?\\.|\\.)\\s*test\\s*\\(`, 'g')
      let subMatch
      while ((subMatch = subTestRe.exec(scopeBodyText)) !== null) {
        const open = subMatch.index + subMatch[0].length - 1
        const close = matchBalancedDelim(scopeBodyText, open, '(', ')')
        if (close <= open) continue
        const subArgs = splitTopLevelArgs(scopeBodyText.slice(open + 1, close))
        const cbArg = subArgs[subArgs.length - 1]
        if (!cbArg) continue
        const cbText = cbArg.text
        const arrowIdx = cbText.indexOf('=>')
        const fnIdx = cbText.indexOf('function')
        let subCtx = null
        let subBodyStart = -1
        if (arrowIdx >= 0 && (fnIdx < 0 || arrowIdx < fnIdx)) {
          subCtx = extractCallbackParamContext(cbText.slice(0, arrowIdx))
          subBodyStart = open + 1 + cbArg.startOffset + arrowIdx + 2
        } else if (fnIdx >= 0) {
          const braceIdx = cbText.indexOf('{', fnIdx)
          if (braceIdx > fnIdx) {
            subCtx = extractCallbackParamContext(cbText.slice(fnIdx, braceIdx))
            subBodyStart = open + 1 + cbArg.startOffset + braceIdx + 1
          }
        }
        if (subCtx && subBodyStart >= 0) {
          const subEnd = open + 1 + cbArg.endOffset
          const subBody = scopeBodyText.slice(subBodyStart, subEnd)
          scanScopeRecursive(subCtx, scopeBodyStart + subBodyStart, subBody, depth + 1)
        }
      }
    }
  }

  scanScopeRecursive(ctx, bodyStart, rawBody, 0)

  return [...hits].sort((a, b) => a - b)
}

function collectFunctionDeclarations(code) {
  const decls = []
  const seenOffsets = new Set()

  // 1. `function name(...) { ... }`
  const fnDeclRe =
    /\bfunction\s+([A-Za-z_$][\w$]*)\s*(?:<[^>]*>)?\s*\([^)]*\)\s*(?::\s*[^{;=]+)?\s*\{/g
  let m
  while ((m = fnDeclRe.exec(code)) !== null) {
    const braceOpen = m.index + m[0].length - 1
    const braceClose = matchBalancedDelim(code, braceOpen, '{', '}')
    if (braceClose < 0) continue
    seenOffsets.add(m.index)
    decls.push({
      name: m[1],
      declStart: m.index,
      declEnd: braceClose + 1,
      bodyOpen: braceOpen,
      bodyClose: braceClose,
      isExpressionBody: false,
      contextParam: extractCallbackParamContext(code.slice(m.index, braceOpen))
    })
  }

  // 2. `(const|let|var) name = (async)? (...) => { ... }` or `function(...) { ... }`
  const varBracedRe =
    /\b(?:const|let|var)\s+([A-Za-z_$][\w$]*)\s*(?::[^=]+)?=\s*(?:async\s+)?(?:\([^)]*\)|[A-Za-z_$][\w$]*)\s*(?::\s*[^{;=]+)?=>\s*\{|\b(?:const|let|var)\s+([A-Za-z_$][\w$]*)\s*(?::[^=]+)?=\s*(?:async\s+)?function\b[^{]*\{/g
  while ((m = varBracedRe.exec(code)) !== null) {
    const name = m[1] || m[2]
    if (!name || seenOffsets.has(m.index)) continue
    const braceOpen = m.index + m[0].length - 1
    const braceClose = matchBalancedDelim(code, braceOpen, '{', '}')
    if (braceClose < 0) continue
    seenOffsets.add(m.index)
    const eqIdx = m[0].indexOf('=')
    const headerSlice = eqIdx >= 0 ? m[0].slice(eqIdx + 1, m[0].length - 1) : m[0]
    decls.push({
      name,
      declStart: m.index,
      declEnd: braceClose + 1,
      bodyOpen: braceOpen,
      bodyClose: braceClose,
      isExpressionBody: false,
      contextParam: extractCallbackParamContext(headerSlice.replace(/=>\s*$/, ''))
    })
  }

  // 3. `(const|let|var) name = (async)? (...) => <expr>` (expression-body arrow helper!)
  const varExprArrowRe =
    /\b(?:const|let|var)\s+([A-Za-z_$][\w$]*)\s*(?::[^=]+)?=\s*(?:async\s+)?(?:\([^)]*\)|[A-Za-z_$][\w$]*)\s*(?::\s*[^{;=]+)?=>\s*(?!\{)/g
  while ((m = varExprArrowRe.exec(code)) !== null) {
    const name = m[1]
    if (!name || seenOffsets.has(m.index)) continue
    const exprStart = m.index + m[0].length
    const stmtEnd = readSimpleStatementEnd(code, exprStart)
    let exprClose = stmtEnd
    while (exprClose > exprStart && /[\s;]/.test(code[exprClose - 1])) exprClose--
    seenOffsets.add(m.index)
    const eqIdx = m[0].indexOf('=')
    const headerSlice = eqIdx >= 0 ? m[0].slice(eqIdx + 1) : m[0]
    decls.push({
      name,
      declStart: m.index,
      declEnd: stmtEnd,
      bodyOpen: exprStart - 1,
      bodyClose: exprClose,
      isExpressionBody: true,
      contextParam: extractCallbackParamContext(headerSlice.replace(/=>\s*$/, ''))
    })
  }

  return decls
}

function isFunctionInvokedOutside(bodyCode, decl) {
  const outside = bodyCode.slice(0, decl.declStart) + ' ' + bodyCode.slice(decl.declEnd)
  const escaped = decl.name.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')
  // Require actual invocation: `name(...)`, `name<T>(...)`, `name.call(...)`, `name.apply(...)`
  // Mere references like `void name`, `return name`, or `const x = name` do NOT invoke it!
  const callRe = new RegExp(`(?<![.\\w$])${escaped}\\s*(?:<[^>]*>)?\\s*\\(`)
  const callApplyRe = new RegExp(`(?<![.\\w$])${escaped}\\s*\\.\\s*(?:call|apply)\\s*\\(`)
  return callRe.test(outside) || callApplyRe.test(outside)
}

/**
 * Masks bodies of local named functions/arrows (BOTH braced AND expression-arrow) declared inside
 * a test block that are NEVER actually invoked anywhere else in that test block, preventing
 * attackers from hiding assertions in dead helpers or `void helper` references.
 */
function analyzeLocalFunctions(
  bodyCode,
  outerContextNames = null,
  emptyIterCtx = null,
  bodyBaseOffset = 0
) {
  const chars = [...bodyCode]
  const decls = collectFunctionDeclarations(bodyCode)
  const calledAssertionHelpers = new Map()
  const uncalledAssertionLines = []

  for (const decl of decls) {
    const innerCode = bodyCode.slice(decl.bodyOpen + 1, decl.bodyClose)
    const invoked = isFunctionInvokedOutside(bodyCode, decl)
    if (!invoked) {
      if (ASSERTION_CALL_RE.test(innerCode)) {
        uncalledAssertionLines.push(lineNumberAt(bodyCode, decl.declStart))
      }
      for (let i = decl.bodyOpen + 1; i < decl.bodyClose; i++) {
        if (chars[i] !== '\n') chars[i] = ' '
      }
    } else {
      const helperCtx = new Set(outerContextNames || [])
      if (decl.contextParam?.name) helperCtx.add(decl.contextParam.name)
      // Check whether invoking this helper guarantees executing assertions and compute their counts
      const helperStats = decl.isExpressionBody
        ? analyzeExprGuaranteedAssertions(innerCode, new Map(), 0, helperCtx, {
            emptyIterCtx,
            absOffset: bodyBaseOffset + decl.bodyOpen + 1,
            fullStrippedCode: emptyIterCtx?.scopeIndex?.strippedCode || bodyCode
          })
        : analyzeBlockBodyGuaranteedAssertions(
            innerCode,
            new Map(),
            helperCtx,
            emptyIterCtx,
            bodyBaseOffset + decl.bodyOpen + 1
          )
      if (helperStats.guaranteed) {
        calledAssertionHelpers.set(decl.name, helperStats)
      }
    }
  }
  return {
    activeBodyCode: chars.join(''),
    calledAssertionHelpers,
    uncalledAssertionLines
  }
}

function findTopLevelOperatorIndex(expr, op) {
  let pD = 0
  let bD = 0
  let sD = 0
  for (let i = 0; i < expr.length; i++) {
    const ch = expr[i]
    if (ch === '(') pD++
    else if (ch === ')') pD = Math.max(0, pD - 1)
    else if (ch === '{') bD++
    else if (ch === '}') bD = Math.max(0, bD - 1)
    else if (ch === '[') sD++
    else if (ch === ']') sD = Math.max(0, sD - 1)
    else if (pD === 0 && bD === 0 && sD === 0) {
      if (op.length === 2 && expr[i] === op[0] && expr[i + 1] === op[1]) {
        // Avoid matching `===` or `=>` or `&&=` / `||=`
        if (expr[i + 2] === '=') continue
        return i
      }
      if (op.length === 1 && ch === op) {
        if (op === '?' && (expr[i + 1] === '.' || expr[i + 1] === '?')) continue
        return i
      }
    }
  }
  return -1
}

function splitTopLevelTernary(expr) {
  let pD = 0
  let bD = 0
  let sD = 0
  let qIdx = -1
  let nestedTernary = 0
  for (let i = 0; i < expr.length; i++) {
    const ch = expr[i]
    if (ch === '(') pD++
    else if (ch === ')') pD = Math.max(0, pD - 1)
    else if (ch === '{') bD++
    else if (ch === '}') bD = Math.max(0, bD - 1)
    else if (ch === '[') sD++
    else if (ch === ']') sD = Math.max(0, sD - 1)
    else if (pD === 0 && bD === 0 && sD === 0) {
      if (ch === '?' && expr[i + 1] !== '.' && expr[i + 1] !== '?') {
        if (qIdx < 0) qIdx = i
        else nestedTernary++
      } else if (ch === ':' && qIdx >= 0) {
        if (nestedTernary === 0) {
          return {
            cond: expr.slice(0, qIdx),
            thenExpr: expr.slice(qIdx + 1, i),
            elseExpr: expr.slice(i + 1)
          }
        }
        nestedTernary--
      }
    }
  }
  return null
}

function isUninvokedFunctionExpr(expr) {
  const s = stripBalancedOuterParens(expr)
  if (!s) return false
  if (/^(?:async\s+)?function\b/.test(s)) return true
  if (/^(?:async\s+)?(?:\([^)]*\)|[A-Za-z_$][\w$]*)\s*(?::\s*[^=>{]+)?=>/.test(s)) return true
  return false
}

function callsAnyHelper(code, helperMap) {
  if (!helperMap || helperMap.size === 0) return false
  const names = helperMap instanceof Map ? helperMap.keys() : helperMap
  for (const name of names) {
    const escaped = name.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')
    if (
      new RegExp(`(?<![.\\w$])${escaped}\\s*(?:<[^>]*>)?\\s*\\(`).test(code) ||
      new RegExp(`(?<![.\\w$])${escaped}\\s*\\.\\s*(?:call|apply)\\s*\\(`).test(code)
    ) {
      return true
    }
  }
  return false
}

const ZERO_ASSERT_COUNTS = Object.freeze({ guaranteed: false, total: 0, exact: 0, weak: 0 })

function sumAssertCounts(a, b) {
  const total = a.total + b.total
  return {
    guaranteed: a.guaranteed || b.guaranteed || total > 0,
    total,
    exact: a.exact + b.exact,
    weak: a.weak + b.weak
  }
}

function minAssertCounts(a, b) {
  const total = Math.min(a.total, b.total)
  return {
    guaranteed: a.guaranteed && b.guaranteed,
    total,
    exact: Math.min(a.exact, b.exact),
    weak: Math.min(a.weak, b.weak)
  }
}

function findTopLevelAssignmentRhs(expr) {
  let pD = 0
  let bD = 0
  let sD = 0
  for (let i = 0; i < expr.length; i++) {
    const ch = expr[i]
    if (ch === '(') pD++
    else if (ch === ')') pD = Math.max(0, pD - 1)
    else if (ch === '{') bD++
    else if (ch === '}') bD = Math.max(0, bD - 1)
    else if (ch === '[') sD++
    else if (ch === ']') sD = Math.max(0, sD - 1)
    else if (pD === 0 && bD === 0 && sD === 0 && ch === '=') {
      const prev = expr[i - 1] ?? ''
      const next = expr[i + 1] ?? ''
      if (next === '=' || next === '>') {
        i++
        continue
      }
      if (prev === '!' || prev === '<' || prev === '>' || prev === '=') continue
      // Short-circuit assignment operators (`&&=`, `||=`, `??=`) do NOT guarantee executing RHS!
      if (
        (prev === '&' && expr[i - 2] === '&') ||
        (prev === '|' && expr[i - 2] === '|') ||
        (prev === '?' && expr[i - 2] === '?')
      ) {
        return { isShortCircuitAssign: true, lhs: expr.slice(0, i - 2), rhs: expr.slice(i + 1) }
      }
      return { isShortCircuitAssign: false, lhs: expr.slice(0, i), rhs: expr.slice(i + 1) }
    }
  }
  return null
}

function findTopLevelNonShortBinarySplit(expr) {
  let pD = 0
  let bD = 0
  let sD = 0
  const twoCharOps = new Set(['==', '!=', '<=', '>=', '**', '<<', '>>'])
  const oneCharOps = new Set(['+', '-', '*', '/', '%', '<', '>', '&', '|', '^'])
  for (let i = 1; i < expr.length - 1; i++) {
    const ch = expr[i]
    if (ch === '(') pD++
    else if (ch === ')') pD = Math.max(0, pD - 1)
    else if (ch === '{') bD++
    else if (ch === '}') bD = Math.max(0, bD - 1)
    else if (ch === '[') sD++
    else if (ch === ']') sD = Math.max(0, sD - 1)
    else if (pD === 0 && bD === 0 && sD === 0) {
      const three = expr.slice(i, i + 3)
      if (three === '===' || three === '!==' || three === '>>>') {
        return { left: expr.slice(0, i), right: expr.slice(i + 3) }
      }
      const two = expr.slice(i, i + 2)
      if (two === '&&' || two === '||' || two === '??' || two === '=>') {
        i++
        continue
      }
      if (twoCharOps.has(two)) {
        return { left: expr.slice(0, i), right: expr.slice(i + 2) }
      }
      if (oneCharOps.has(ch) && expr[i + 1] !== '=' && expr[i + 1] !== ch) {
        // Avoid unary +/- right after operator or start
        const beforeTrim = expr.slice(0, i).trimEnd()
        if (!beforeTrim || /[(,?:=+\-*/%&|^!~<>]$/.test(beforeTrim)) continue
        return { left: expr.slice(0, i), right: expr.slice(i + 1) }
      }
    }
  }
  return null
}

function matchDirectRootAssertion(expr, contextNames = null) {
  // 1. `assert(...)`, `assert.<method>(...)`, or TestContext `<t>.assert.<method>(...)` as the entire expression
  let assertMatch = /^assert(?:\s*\.\s*([A-Za-z_$][\w$]*))?\s*\(/.exec(expr)
  if (!assertMatch && contextNames && contextNames.size > 0) {
    const ctxAssertMatch =
      /^([A-Za-z_$][\w$]*)\s*\.\s*assert(?:\s*\.\s*([A-Za-z_$][\w$]*))?\s*\(/.exec(expr)
    if (ctxAssertMatch && contextNames.has(ctxAssertMatch[1])) {
      assertMatch = Object.assign([ctxAssertMatch[0], ctxAssertMatch[2]], {
        index: ctxAssertMatch.index
      })
    }
  }
  if (assertMatch) {
    const open = assertMatch[0].length - 1
    const close = matchBalancedDelim(expr, open, '(', ')')
    if (close === expr.length - 1) {
      const method = assertMatch[1] || ''
      const isExact =
        method !== '' &&
        /^(?:strictEqual|deepStrictEqual|partialDeepStrictEqual|equal|deepEqual|notEqual|notStrictEqual|match|doesNotMatch|throws|doesNotThrow|rejects|doesNotReject|ifError|snapshot|fileSnapshot)$/.test(
          method
        )
      const isWeak = method === '' || method === 'ok'
      return {
        guaranteed: true,
        total: 1,
        exact: isExact ? 1 : 0,
        weak: isWeak ? 1 : 0
      }
    }
  }

  // 2. `expect(...)[.not|.resolves|.rejects].matcher(...)` as the entire expression
  const expectMatch = /^expect\s*\(/.exec(expr)
  if (expectMatch) {
    const open1 = expectMatch[0].length - 1
    const close1 = matchBalancedDelim(expr, open1, '(', ')')
    if (close1 > open1) {
      const after = expr.slice(close1 + 1)
      const chainMatch =
        /^(?:\s*\.\s*(?:not|resolves|rejects))*\s*\.\s*([A-Za-z_$][\w$]*)\s*\(/.exec(after)
      if (chainMatch) {
        const open2 = close1 + 1 + chainMatch[0].length - 1
        const close2 = matchBalancedDelim(expr, open2, '(', ')')
        if (close2 === expr.length - 1) {
          const matcher = chainMatch[1]
          return {
            guaranteed: true,
            total: 1,
            exact: EXACT_EXPECT_MATCHERS.has(matcher) ? 1 : 0,
            weak: WEAK_EXPECT_MATCHERS.has(matcher) ? 1 : 0
          }
        }
      }
    }
  }

  // 3. `should.<method>(...)` as the entire expression
  const shouldMatch = /^should\s*\.\s*[A-Za-z_$][\w$]*\s*\(/.exec(expr)
  if (shouldMatch) {
    const open = shouldMatch[0].length - 1
    const close = matchBalancedDelim(expr, open, '(', ')')
    if (close === expr.length - 1) {
      return { guaranteed: true, total: 1, exact: 0, weak: 0 }
    }
  }

  return null
}

function matchDirectHelperCall(expr, helperMap) {
  if (!helperMap || helperMap.size === 0) return null
  const m = /^([A-Za-z_$][\w$]*)\s*(?:<[^>]*>)?(?:\s*\.\s*(?:call|apply))?\s*\(/.exec(expr)
  if (!m) return null
  const name = m[1]
  const hasHelper = helperMap instanceof Map ? helperMap.has(name) : helperMap.has(name)
  if (!hasHelper) return null
  const open = m[0].length - 1
  const close = matchBalancedDelim(expr, open, '(', ')')
  if (close !== expr.length - 1) return null
  if (helperMap instanceof Map) {
    return helperMap.get(name) || { guaranteed: true, total: 1, exact: 0, weak: 0 }
  }
  return { guaranteed: true, total: 1, exact: 0, weak: 0 }
}

function findMatchingOpenDelim(expr, closeIdx, openCh, closeCh) {
  let depth = 0
  for (let i = closeIdx; i >= 0; i--) {
    if (expr[i] === closeCh) depth++
    else if (expr[i] === openCh) {
      depth--
      if (depth === 0) return i
    }
  }
  return -1
}

function analyzeCallbackGuaranteedAssertions(
  cbRawExpr,
  helperMap,
  depth = 0,
  contextNames = null,
  evalCtx = null,
  isSubtestCallback = false
) {
  if (depth > 24) return ZERO_ASSERT_COUNTS
  const s = stripBalancedOuterParens(cbRawExpr.replace(/;\s*$/, ''))
  if (!s) return ZERO_ASSERT_COUNTS

  const extendSubtestContextNames = (headerSlice, bodySlice) => {
    if (!isSubtestCallback) return contextNames
    const subParam = extractCallbackParamContext(headerSlice)
    const { contextAliases } = collectTestContextAliases(bodySlice, subParam)
    if (contextAliases.size === 0) return contextNames
    const merged = new Set(contextNames || [])
    for (const a of contextAliases) merged.add(a)
    return merged
  }

  // Direct helper function reference: e.g. `cases.forEach(checkItem)`
  if (/^[A-Za-z_$][\w$]*$/.test(s) && helperMap && helperMap.has(s)) {
    return helperMap instanceof Map
      ? helperMap.get(s) || { guaranteed: true, total: 1, exact: 0, weak: 0 }
      : { guaranteed: true, total: 1, exact: 0, weak: 0 }
  }

  // Function expression: `(async)? function [name]?(params) { body }`
  const fnMatch = /^(?:async\s+)?function\b(?:\s*[A-Za-z_$][\w$]*)?\s*(?:<[^>]*>)?\s*\(/.exec(s)
  if (fnMatch) {
    const openParen = fnMatch[0].length - 1
    const closeParen = matchBalancedDelim(s, openParen, '(', ')')
    if (closeParen > openParen) {
      const openBrace = s.indexOf('{', closeParen + 1)
      if (openBrace > closeParen) {
        const closeBrace = matchBalancedDelim(s, openBrace, '{', '}')
        if (closeBrace > openBrace) {
          const innerBlock = s.slice(openBrace + 1, closeBrace)
          const foundOff = evalCtx?.fullStrippedCode
            ? evalCtx.fullStrippedCode.indexOf(innerBlock, evalCtx.absOffset ?? 0)
            : -1
          return analyzeBlockBodyGuaranteedAssertions(
            innerBlock,
            helperMap,
            extendSubtestContextNames(s.slice(0, openBrace), innerBlock),
            evalCtx?.emptyIterCtx || null,
            foundOff >= 0 ? foundOff : (evalCtx?.absOffset ?? 0)
          )
        }
      }
    }
    return ZERO_ASSERT_COUNTS
  }

  // Arrow function: `(async)? (params | ident) (: RetType)? => <block | expr>`
  let pD = 0
  let bD = 0
  let sD = 0
  let arrowIdx = -1
  for (let i = 0; i < s.length - 1; i++) {
    const ch = s[i]
    if (ch === '(') pD++
    else if (ch === ')') pD = Math.max(0, pD - 1)
    else if (ch === '{') bD++
    else if (ch === '}') bD = Math.max(0, bD - 1)
    else if (ch === '[') sD++
    else if (ch === ']') sD = Math.max(0, sD - 1)
    else if (ch === '=' && s[i + 1] === '>' && pD === 0 && bD === 0 && sD === 0) {
      arrowIdx = i
      break
    }
  }
  if (arrowIdx > 0) {
    const headerSlice = s.slice(0, arrowIdx)
    const bodyPart = s.slice(arrowIdx + 2).trim()
    if (bodyPart.startsWith('{')) {
      const closeBrace = matchBalancedDelim(bodyPart, 0, '{', '}')
      if (closeBrace > 0) {
        const innerBlock = bodyPart.slice(1, closeBrace)
        const foundOff = evalCtx?.fullStrippedCode
          ? evalCtx.fullStrippedCode.indexOf(innerBlock, evalCtx.absOffset ?? 0)
          : -1
        return analyzeBlockBodyGuaranteedAssertions(
          innerBlock,
          helperMap,
          extendSubtestContextNames(headerSlice, innerBlock),
          evalCtx?.emptyIterCtx || null,
          foundOff >= 0 ? foundOff : (evalCtx?.absOffset ?? 0)
        )
      }
      return ZERO_ASSERT_COUNTS
    }
    return analyzeExprGuaranteedAssertions(
      bodyPart,
      helperMap,
      depth + 1,
      extendSubtestContextNames(headerSlice, bodyPart),
      evalCtx
    )
  }

  return ZERO_ASSERT_COUNTS
}

function analyzeExprGuaranteedAssertions(
  rawExpr,
  helperMap,
  depth = 0,
  contextNames = null,
  evalCtx = null
) {
  if (depth > 24) return ZERO_ASSERT_COUNTS
  let s = stripBalancedOuterParens(rawExpr.replace(/;\s*$/, ''))
  if (!s) return ZERO_ASSERT_COUNTS

  // Strip leading declaration keyword (`const`/`let`/`var`) + assignment (`lhs = rhs`)
  if (/^(?:const|let|var)\s+/.test(s)) {
    const assign = findTopLevelAssignmentRhs(s)
    if (!assign) return ZERO_ASSERT_COUNTS
    return analyzeExprGuaranteedAssertions(assign.rhs, helperMap, depth + 1, contextNames, evalCtx)
  }

  // Strip leading unary / control keywords (`await`, `void`, `return`, `yield`, `typeof`, `!`, `~`, `+`, `-`, `new`)
  let changed = true
  while (changed && s) {
    changed = false
    const kw = /^(?:await|void|return|yield|typeof|delete|new)\b\s*/.exec(s)
    if (kw) {
      s = stripBalancedOuterParens(s.slice(kw[0].length))
      changed = true
      continue
    }
    if (/^[!~+-](?![+=])/.test(s)) {
      s = stripBalancedOuterParens(s.slice(1))
      changed = true
    }
  }
  if (!s) return ZERO_ASSERT_COUNTS

  // Returning / evaluating an uninvoked function literal NEVER executes assertions inside it
  if (isUninvokedFunctionExpr(s)) return ZERO_ASSERT_COUNTS

  // Comma expression: every operand evaluates sequentially
  const commaIdx = findTopLevelOperatorIndex(s, ',')
  if (commaIdx >= 0) {
    return sumAssertCounts(
      analyzeExprGuaranteedAssertions(
        s.slice(0, commaIdx),
        helperMap,
        depth + 1,
        contextNames,
        evalCtx
      ),
      analyzeExprGuaranteedAssertions(
        s.slice(commaIdx + 1),
        helperMap,
        depth + 1,
        contextNames,
        evalCtx
      )
    )
  }

  // Assignment expression (`x = rhs`, `x &&= rhs`)
  const assign = findTopLevelAssignmentRhs(s)
  if (assign) {
    if (assign.isShortCircuitAssign) {
      return analyzeExprGuaranteedAssertions(
        assign.lhs,
        helperMap,
        depth + 1,
        contextNames,
        evalCtx
      )
    }
    return sumAssertCounts(
      analyzeExprGuaranteedAssertions(assign.lhs, helperMap, depth + 1, contextNames, evalCtx),
      analyzeExprGuaranteedAssertions(assign.rhs, helperMap, depth + 1, contextNames, evalCtx)
    )
  }

  // Ternary expression: cond always runs; otherwise BOTH branches must execute assertions
  const tern = splitTopLevelTernary(s)
  if (tern) {
    const c = analyzeExprGuaranteedAssertions(
      tern.cond,
      helperMap,
      depth + 1,
      contextNames,
      evalCtx
    )
    const t = analyzeExprGuaranteedAssertions(
      tern.thenExpr,
      helperMap,
      depth + 1,
      contextNames,
      evalCtx
    )
    const e = analyzeExprGuaranteedAssertions(
      tern.elseExpr,
      helperMap,
      depth + 1,
      contextNames,
      evalCtx
    )
    return sumAssertCounts(c, minAssertCounts(t, e))
  }

  // Short-circuit logical operators (`||`, `??`, `&&`): ONLY left side is guaranteed to execute
  for (const op of ['||', '??', '&&']) {
    const idx = findTopLevelOperatorIndex(s, op)
    if (idx >= 0) {
      return analyzeExprGuaranteedAssertions(
        s.slice(0, idx),
        helperMap,
        depth + 1,
        contextNames,
        evalCtx
      )
    }
  }

  // Non-short-circuit binary operators (`===`, `+`, etc.): both sides always execute
  const bin = findTopLevelNonShortBinarySplit(s)
  if (bin) {
    return sumAssertCounts(
      analyzeExprGuaranteedAssertions(bin.left, helperMap, depth + 1, contextNames, evalCtx),
      analyzeExprGuaranteedAssertions(bin.right, helperMap, depth + 1, contextNames, evalCtx)
    )
  }

  // Direct root assertion call or local assertion helper call
  const directAssert = matchDirectRootAssertion(s, contextNames)
  if (directAssert) return directAssert

  const directHelper = matchDirectHelperCall(s, helperMap)
  if (directHelper) return directHelper

  // General call expression `callee(arg1, arg2, ...)` (e.g. `Promise.resolve(CI && assert...)`, `cases.forEach(cb)`)
  if (s.endsWith(')')) {
    const openIdx = findMatchingOpenDelim(s, s.length - 1, '(', ')')
    if (openIdx > 0) {
      let calleePart = s.slice(0, openIdx).trimEnd()
      // Optional chaining call `fn?.(arg)` does NOT guarantee evaluating arguments
      const isOptionalCall = calleePart.endsWith('?.')
      if (isOptionalCall) {
        calleePart = calleePart.slice(0, -2).trimEnd()
        return analyzeExprGuaranteedAssertions(
          calleePart,
          helperMap,
          depth + 1,
          contextNames,
          evalCtx
        )
      }
      // Strip generic type arguments `fn<T>(...)` if present
      if (calleePart.endsWith('>')) {
        const openAngle = findMatchingOpenDelim(calleePart, calleePart.length - 1, '<', '>')
        if (openAngle > 0) calleePart = calleePart.slice(0, openAngle).trimEnd()
      }
      let acc = analyzeExprGuaranteedAssertions(
        calleePart,
        helperMap,
        depth + 1,
        contextNames,
        evalCtx
      )
      const rawArgs = s.slice(openIdx + 1, s.length - 1)
      const argsList = rawArgs.trim() ? splitTopLevelArgs(rawArgs) : []

      // Collection iteration (`cases.forEach(cb)`, `["6"].map(cb)`, `new Set(["6"]).forEach(cb)`, etc.):
      // ONLY confirmed-empty collections guarantee 0 executions; non-empty, unconditionally populated,
      // and unknown collections must NOT be downgraded to 0 assertions!
      const iterMethodMatch =
        /^([\s\S]+?)(?<!\?)\.\s*(forEach|map|flatMap|filter|every|some)$/.exec(calleePart)
      if (iterMethodMatch && argsList.length >= 1) {
        const receiverExpr = iterMethodMatch[1].trim()
        const col = classifyCollectionExpr(
          receiverExpr,
          evalCtx?.emptyIterCtx || null,
          evalCtx?.absOffset ?? 0
        )
        if (col.state !== 'empty') {
          acc = sumAssertCounts(
            acc,
            analyzeCallbackGuaranteedAssertions(
              argsList[0].text,
              helperMap,
              depth + 1,
              contextNames,
              evalCtx
            )
          )
        }
      }

      // Recognized TestContext subtest (`t.test("child", [options,] cb)` / `ctx.test(...)`):
      // Assertions inside non-skipped subtests are reachable test assertions!
      const subtestMatch = /^([A-Za-z_$][\w$]*)\s*(?<!\?)\.\s*test$/.exec(calleePart)
      if (
        subtestMatch &&
        contextNames &&
        contextNames.has(subtestMatch[1]) &&
        argsList.length >= 1
      ) {
        const scopeIdx = evalCtx?.emptyIterCtx?.scopeIndex || null
        const fullCode = evalCtx?.fullStrippedCode || scopeIdx?.strippedCode || ''
        const commentFreeSrc = scopeIdx?.commentFree || fullCode
        const callStartInFull = fullCode ? fullCode.indexOf(s, evalCtx?.absOffset ?? 0) : -1
        const callAbsOff = callStartInFull >= 0 ? callStartInFull : (evalCtx?.absOffset ?? 0)
        let subtestSkipped = false
        for (let oi = 0; oi < argsList.length - 1; oi++) {
          const optArg = argsList[oi]
          const optTrim = optArg.text.trim()
          if (!optTrim) continue
          const optUnwrapped = unwrapObjectLiteralExpr(optTrim)
          if (optUnwrapped.startsWith('{') && optUnwrapped.endsWith('}')) {
            const braceRel = optArg.text.indexOf('{')
            if (braceRel >= 0 && callStartInFull >= 0) {
              const objStart = callStartInFull + openIdx + 1 + optArg.startOffset + braceRel
              const objEnd = matchBalancedDelim(fullCode, objStart, '{', '}')
              if (objEnd > objStart) {
                const props = extractSkipPropsFromObjectLiteral(
                  commentFreeSrc,
                  fullCode,
                  objStart,
                  objEnd,
                  scopeIdx
                )
                if (props.skip || props.todo) {
                  subtestSkipped = true
                  break
                }
              }
            }
          } else if (scopeIdx && /^[A-Za-z_$][\w$]*$/.test(optUnwrapped)) {
            const props = resolveEffectiveSkipPropsForIdent(
              optUnwrapped,
              callAbsOff,
              commentFreeSrc,
              fullCode,
              scopeIdx
            )
            if (props.skip || props.todo) {
              subtestSkipped = true
              break
            }
          }
        }
        if (!subtestSkipped) {
          const cbArg = argsList[argsList.length - 1]
          acc = sumAssertCounts(
            acc,
            analyzeCallbackGuaranteedAssertions(
              cbArg.text,
              helperMap,
              depth + 1,
              contextNames,
              evalCtx,
              true
            )
          )
        }
      }

      for (const arg of argsList) {
        const argTrim = arg.text.trim().replace(/^\.\.\./, '')
        if (!argTrim) continue
        acc = sumAssertCounts(
          acc,
          analyzeExprGuaranteedAssertions(argTrim, helperMap, depth + 1, contextNames, evalCtx)
        )
      }
      return acc
    }
  }

  // Array literal `[e1, e2]` or computed member access `obj[idx]`
  if (s.endsWith(']')) {
    const openBracket = findMatchingOpenDelim(s, s.length - 1, '[', ']')
    if (openBracket === 0) {
      let acc = ZERO_ASSERT_COUNTS
      const inner = s.slice(1, -1)
      if (inner.trim()) {
        for (const item of splitTopLevelArgs(inner)) {
          const t = item.text.trim().replace(/^\.\.\./, '')
          if (!t) continue
          acc = sumAssertCounts(
            acc,
            analyzeExprGuaranteedAssertions(t, helperMap, depth + 1, contextNames, evalCtx)
          )
        }
      }
      return acc
    }
    if (openBracket > 0) {
      let objPart = s.slice(0, openBracket).trimEnd()
      const isOpt = objPart.endsWith('?.')
      if (isOpt) {
        return analyzeExprGuaranteedAssertions(
          objPart.slice(0, -2),
          helperMap,
          depth + 1,
          contextNames,
          evalCtx
        )
      }
      return sumAssertCounts(
        analyzeExprGuaranteedAssertions(objPart, helperMap, depth + 1, contextNames, evalCtx),
        analyzeExprGuaranteedAssertions(
          s.slice(openBracket + 1, -1),
          helperMap,
          depth + 1,
          contextNames,
          evalCtx
        )
      )
    }
  }

  // Object literal `{ k: v, ... }`
  if (s.startsWith('{') && s.endsWith('}') && matchBalancedDelim(s, 0, '{', '}') === s.length - 1) {
    let acc = ZERO_ASSERT_COUNTS
    const inner = s.slice(1, -1)
    if (inner.trim()) {
      for (const prop of splitTopLevelArgs(inner)) {
        const pt = prop.text.trim()
        if (!pt) continue
        if (pt.startsWith('...')) {
          acc = sumAssertCounts(
            acc,
            analyzeExprGuaranteedAssertions(
              pt.slice(3),
              helperMap,
              depth + 1,
              contextNames,
              evalCtx
            )
          )
          continue
        }
        const colonIdx = findTopLevelOperatorIndex(pt, ':')
        if (colonIdx > 0) {
          acc = sumAssertCounts(
            acc,
            analyzeExprGuaranteedAssertions(
              pt.slice(colonIdx + 1),
              helperMap,
              depth + 1,
              contextNames,
              evalCtx
            )
          )
        }
      }
    }
    return acc
  }

  // Trailing property access `expr.prop` / `expr?.prop`
  const propMatch = /(\??\.\s*[A-Za-z_$][\w$]*)$/.exec(s)
  if (propMatch && propMatch.index > 0) {
    return analyzeExprGuaranteedAssertions(
      s.slice(0, propMatch.index),
      helperMap,
      depth + 1,
      contextNames,
      evalCtx
    )
  }

  // Trailing TypeScript `as Type` / `satisfies Type` / `!`
  if (s.endsWith('!')) {
    return analyzeExprGuaranteedAssertions(
      s.slice(0, -1),
      helperMap,
      depth + 1,
      contextNames,
      evalCtx
    )
  }

  return ZERO_ASSERT_COUNTS
}

function isZeroIterationForHeader(header, emptyIterCtx, absOffset = 0) {
  const notZero = { isZero: false, declRange: null }
  const trimmed = header.trim()
  if (!trimmed) return notZero

  // 1. `for (const x of <iterable>)`
  const ofMatch = /^[\s\S]+?\bof\b([\s\S]+)$/.exec(trimmed)
  if (ofMatch && !trimmed.includes(';')) {
    let rhs = stripBalancedOuterParens(ofMatch[1].trim())
    rhs = rhs.replace(/\s+(?:as|satisfies)\s+[\s\S]+$/, '').trim()
    if (classifyEmptyRhsKind(rhs) === 'iterable' || rhs === '') {
      return { isZero: true, declRange: null }
    }
    if (/^[A-Za-z_$][\w$]*$/.test(rhs)) {
      const resolved = resolveEmptyIterableAt(emptyIterCtx, rhs, absOffset)
      if (resolved && resolved.kind === 'iterable') {
        return { isZero: true, declRange: resolved.declRange }
      }
    }
    return notZero
  }

  // 2. `for (const k in <obj>)`
  const inMatch = /^[\s\S]+?\bin\b([\s\S]+)$/.exec(trimmed)
  if (inMatch && !trimmed.includes(';')) {
    let rhs = stripBalancedOuterParens(inMatch[1].trim())
    rhs = rhs.replace(/\s+(?:as|satisfies)\s+[\s\S]+$/, '').trim()
    if (/^\{\s*\}$/.test(rhs) || /^\[\s*\]$/.test(rhs)) {
      return { isZero: true, declRange: null }
    }
    if (/^[A-Za-z_$][\w$]*$/.test(rhs)) {
      const resolved = resolveEmptyIterableAt(emptyIterCtx, rhs, absOffset)
      if (resolved && (resolved.kind === 'object' || resolved.kind === 'iterable')) {
        return { isZero: true, declRange: resolved.declRange }
      }
    }
    return notZero
  }

  // 3. C-style `for (init; cond; update)`
  const parts = []
  let pD = 0
  let bD = 0
  let sD = 0
  let start = 0
  for (let i = 0; i < trimmed.length; i++) {
    const ch = trimmed[i]
    if (ch === '(') pD++
    else if (ch === ')') pD = Math.max(0, pD - 1)
    else if (ch === '{') bD++
    else if (ch === '}') bD = Math.max(0, bD - 1)
    else if (ch === '[') sD++
    else if (ch === ']') sD = Math.max(0, sD - 1)
    else if (ch === ';' && pD === 0 && bD === 0 && sD === 0) {
      parts.push(trimmed.slice(start, i).trim())
      start = i + 1
    }
  }
  parts.push(trimmed.slice(start).trim())
  if (parts.length !== 3) return notZero
  const [initPart, condPart] = parts
  const cond = stripBalancedOuterParens(condPart)
  if (cond === 'false' || cond === '0' || cond === 'null' || cond === 'undefined') {
    return { isZero: true, declRange: null }
  }
  // Check `<emptyVar>.length` as loop bound: e.g. `i < cases.length` where `cases = []`
  const initMatch = /^(?:(?:let|var|const)\s+)?([A-Za-z_$][\w$]*)\s*=\s*([+-]?\d+(?:\.\d+)?)$/.exec(
    initPart
  )
  if (initMatch) {
    const varName = initMatch[1]
    const initVal = Number(initMatch[2])
    const evalCmp = (lhs, op, rhs) => {
      switch (op) {
        case '<':
          return lhs < rhs
        case '<=':
          return lhs <= rhs
        case '>':
          return lhs > rhs
        case '>=':
          return lhs >= rhs
        case '===':
        case '==':
          return lhs === rhs
        case '!==':
        case '!=':
          return lhs !== rhs
        default:
          return true
      }
    }
    const escVar = varName.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')
    const cmpNumRight = new RegExp(
      `^${escVar}\\s*(<=|>=|<|>|===|!==|==|!=)\\s*([+-]?\\d+(?:\\.\\d+)?)$`
    ).exec(cond)
    if (cmpNumRight) {
      return { isZero: !evalCmp(initVal, cmpNumRight[1], Number(cmpNumRight[2])), declRange: null }
    }
    const cmpNumLeft = new RegExp(
      `^([+-]?\\d+(?:\\.\\d+)?)\\s*(<=|>=|<|>|===|!==|==|!=)\\s*${escVar}$`
    ).exec(cond)
    if (cmpNumLeft) {
      return { isZero: !evalCmp(Number(cmpNumLeft[1]), cmpNumLeft[2], initVal), declRange: null }
    }
    const cmpEmptyLen = new RegExp(
      `^${escVar}\\s*(<=|>=|<|>|===|!==|==|!=)\\s*([A-Za-z_$][\\w$]*)\\s*\\.\\s*length$`
    ).exec(cond)
    if (cmpEmptyLen) {
      const resolved = resolveEmptyIterableAt(emptyIterCtx, cmpEmptyLen[2], absOffset)
      if (resolved && resolved.kind === 'iterable') {
        return { isZero: !evalCmp(initVal, cmpEmptyLen[1], 0), declRange: resolved.declRange }
      }
    }
  }
  return notZero
}

function findEmptyIterableCallbackAssertionLines(
  rawBodyCode,
  bodyStartOffset,
  fullStrippedCode,
  emptyIterCtx,
  helperMap
) {
  const hits = []
  const callRe =
    /(?:\[\s*\]|new\s+(?:Set|Map)\s*(?:<[^;]*>)?\s*\(\s*(?:\[\s*\]\s*)?\)|(?:new\s+)?Array\s*(?:<[^;]*>)?\s*\(\s*(?:0\s*)?\)|Object\s*\.\s*(?:keys|values|entries)\s*\(\s*\{\s*\}\s*\)|(?<![.\w$])([A-Za-z_$][\w$]*))\s*(?:\?\.|\.)\s*(?:forEach|map|filter|every|some|flatMap)\s*\(/g
  let m
  while ((m = callRe.exec(rawBodyCode)) !== null) {
    const varName = m[1]
    const absOffset = bodyStartOffset + m.index
    let declRange = null
    if (varName) {
      const resolved = resolveEmptyIterableAt(emptyIterCtx, varName, absOffset)
      if (!resolved || resolved.kind !== 'iterable') continue
      declRange = resolved.declRange
    }
    const open = m.index + m[0].length - 1
    const close = matchBalancedDelim(rawBodyCode, open, '(', ')')
    if (close <= open) continue
    const inner = rawBodyCode.slice(open + 1, close)
    if (ASSERTION_CALL_RE.test(inner) || callsAnyHelper(inner, helperMap)) {
      hits.push({
        line: lineNumberAt(fullStrippedCode, absOffset),
        declRange
      })
    }
  }
  return hits
}

function analyzeBlockBodyGuaranteedAssertions(
  bodyCode,
  helperMap,
  contextNames = null,
  emptyIterCtx = null,
  bodyBaseOffset = 0
) {
  const effectiveEmptyCtx = emptyIterCtx || {
    scopeIndex: buildFileLexicalIndex(bodyCode, bodyCode)
  }
  const effectiveBaseOffset = emptyIterCtx ? bodyBaseOffset : 0
  const topLevel = maskNestedCallableBodies(bodyCode)
  const res = walkTopLevelStatements(
    topLevel,
    effectiveBaseOffset,
    emptyIterCtx?.scopeIndex?.strippedCode || topLevel,
    new Set(),
    helperMap,
    contextNames,
    effectiveEmptyCtx
  )
  return {
    guaranteed: res.guaranteedAsserted,
    total: res.guaranteedTotalAssertions,
    exact: res.guaranteedExactAssertions,
    weak: res.guaranteedWeakAssertions
  }
}

function walkTopLevelStatements(
  topLevelCode,
  baseOffset,
  fullStrippedCode,
  addedLineSet,
  helperMap,
  contextNames = null,
  emptyIterCtx = null
) {
  const earlyConditionalReturnLines = new Set()
  const unreachableAssertionLines = new Set()
  const touchedUnreachableAssertionLines = new Set()
  const conditionalOnlyAssertionLines = new Set()

  function inspectStatement(
    src,
    pos,
    sliceOrigin,
    insideConditional,
    condHeaderLine,
    alreadyAsserted
  ) {
    pos = skipWs(src, pos)
    if (pos >= src.length) {
      return {
        nextPos: src.length,
        guaranteedAsserted: false,
        counts: ZERO_ASSERT_COUNTS,
        terminated: false,
        sawAssertion: false
      }
    }

    if (src[pos] === ';') {
      return {
        nextPos: pos + 1,
        guaranteedAsserted: false,
        counts: ZERO_ASSERT_COUNTS,
        terminated: false,
        sawAssertion: false
      }
    }

    if (src[pos] === '{') {
      const closeIdx = matchBalancedDelim(src, pos, '{', '}')
      const innerEnd = closeIdx >= 0 ? closeIdx : src.length
      const innerRes = inspectStatementList(
        src.slice(pos + 1, innerEnd),
        sliceOrigin + pos + 1,
        insideConditional,
        condHeaderLine,
        alreadyAsserted
      )
      return {
        nextPos: closeIdx >= 0 ? closeIdx + 1 : src.length,
        guaranteedAsserted: innerRes.guaranteedAsserted,
        counts: innerRes.counts,
        terminated: innerRes.terminated,
        sawAssertion: innerRes.sawAssertion
      }
    }

    // `if (...) <thenStmt> [else <elseStmt>]`
    const ifMatch = /^if\s*\(/.exec(src.slice(pos))
    if (ifMatch) {
      const openParen = pos + ifMatch[0].length - 1
      const closeParen = matchBalancedDelim(src, openParen, '(', ')')
      if (closeParen < 0) {
        return {
          nextPos: src.length,
          guaranteedAsserted: false,
          counts: ZERO_ASSERT_COUNTS,
          terminated: false,
          sawAssertion: false
        }
      }
      const ifLine = lineNumberAt(fullStrippedCode, sliceOrigin + pos)
      const condExpr = src.slice(openParen + 1, closeParen)
      const condCounts = analyzeExprGuaranteedAssertions(condExpr, helperMap, 0, contextNames)
      const condAsserted = condCounts.guaranteed
      const thenRes = inspectStatement(
        src,
        closeParen + 1,
        sliceOrigin,
        true,
        ifLine,
        alreadyAsserted || condAsserted
      )
      let nextPos = skipWs(src, thenRes.nextPos)
      let hasElse = false
      let elseRes = {
        guaranteedAsserted: false,
        counts: ZERO_ASSERT_COUNTS,
        terminated: false,
        sawAssertion: false
      }
      const elseMatch = /^else\b/.exec(src.slice(nextPos))
      if (elseMatch) {
        hasElse = true
        const elseLine = lineNumberAt(fullStrippedCode, sliceOrigin + nextPos)
        elseRes = inspectStatement(
          src,
          nextPos + elseMatch[0].length,
          sliceOrigin,
          true,
          addedLineSet.has(elseLine) ? elseLine : ifLine,
          alreadyAsserted || condAsserted
        )
        nextPos = elseRes.nextPos
      }
      const branchCounts = hasElse
        ? minAssertCounts(thenRes.counts, elseRes.counts)
        : ZERO_ASSERT_COUNTS
      const totalCounts = sumAssertCounts(condCounts, branchCounts)
      const guaranteed = totalCounts.guaranteed
      const sawAssert = condAsserted || thenRes.sawAssertion || elseRes.sawAssertion
      if (sawAssert && !guaranteed) {
        conditionalOnlyAssertionLines.add(ifLine)
      }
      return {
        nextPos,
        guaranteedAsserted: guaranteed,
        counts: totalCounts,
        terminated: hasElse && thenRes.terminated && elseRes.terminated,
        sawAssertion: sawAssert
      }
    }

    // `try { ... } catch (...) { ... } [finally { ... }]`
    const tryMatch = /^try\b/.exec(src.slice(pos))
    if (tryMatch) {
      const tryLine = lineNumberAt(fullStrippedCode, sliceOrigin + pos)
      let cur = skipWs(src, pos + tryMatch[0].length)
      let tryRes = {
        nextPos: cur,
        guaranteedAsserted: false,
        counts: ZERO_ASSERT_COUNTS,
        terminated: false,
        sawAssertion: false
      }
      if (src[cur] === '{') {
        tryRes = inspectStatement(
          src,
          cur,
          sliceOrigin,
          insideConditional,
          condHeaderLine,
          alreadyAsserted
        )
        cur = skipWs(src, tryRes.nextPos)
      }
      let hasCatch = false
      let catchSaw = false
      let catchRethrows = false
      let catchEndOffset = cur
      const catchMatch = /^catch\b/.exec(src.slice(cur))
      if (catchMatch) {
        hasCatch = true
        cur = skipWs(src, cur + catchMatch[0].length)
        if (src[cur] === '(') {
          const cp = matchBalancedDelim(src, cur, '(', ')')
          cur = cp >= 0 ? skipWs(src, cp + 1) : src.length
        }
        if (src[cur] === '{') {
          const closeCatch = matchBalancedDelim(src, cur, '{', '}')
          const catchBodySlice =
            closeCatch >= 0 ? src.slice(cur + 1, closeCatch) : src.slice(cur + 1)
          catchRethrows = /\bthrow\b/.test(catchBodySlice)
          const cRes = inspectStatement(
            src,
            cur,
            sliceOrigin,
            true,
            condHeaderLine,
            alreadyAsserted
          )
          catchSaw = cRes.sawAssertion
          catchEndOffset = cRes.nextPos
          cur = skipWs(src, cRes.nextPos)
        }
      }
      let finRes = {
        guaranteedAsserted: false,
        counts: ZERO_ASSERT_COUNTS,
        terminated: false,
        sawAssertion: false
      }
      const finallyMatch = /^finally\b/.exec(src.slice(cur))
      if (finallyMatch) {
        cur = skipWs(src, cur + finallyMatch[0].length)
        if (src[cur] === '{') {
          const fRes = inspectStatement(
            src,
            cur,
            sliceOrigin,
            insideConditional,
            condHeaderLine,
            alreadyAsserted ||
              (tryRes.guaranteedAsserted && (!hasCatch || catchRethrows || catchSaw))
          )
          finRes = fRes
          cur = fRes.nextPos
        }
      }
      // If a `catch` block swallows AssertionErrors from `try` without rethrowing or asserting,
      // assertions inside `try` are NOT guaranteed and MUST be flagged as unreachable/swallowed!
      const swallowsTryAssertions = hasCatch && tryRes.sawAssertion && !catchRethrows && !catchSaw
      if (swallowsTryAssertions) {
        const catchEndLine = lineNumberAt(
          fullStrippedCode,
          sliceOrigin + Math.max(pos, catchEndOffset - 1)
        )
        let touchesTryCatch = addedLineSet.size === 0
        for (let ln = tryLine; ln <= catchEndLine; ln++) {
          if (addedLineSet.has(ln)) {
            touchesTryCatch = true
            break
          }
        }
        if (touchesTryCatch) {
          unreachableAssertionLines.add(tryLine)
        }
      }
      const effectiveTryCounts = swallowsTryAssertions ? ZERO_ASSERT_COUNTS : tryRes.counts
      const combinedCounts = sumAssertCounts(effectiveTryCounts, finRes.counts)
      return {
        nextPos: cur,
        guaranteedAsserted: combinedCounts.guaranteed,
        counts: combinedCounts,
        terminated: finRes.terminated,
        sawAssertion: tryRes.sawAssertion || catchSaw || finRes.sawAssertion
      }
    }

    // `for (...) <body>` (legitimate test loops over non-empty test cases; flag zero-iteration loops!)
    const forMatch = /^for\s*(?:await\s*)?\(/.exec(src.slice(pos))
    if (forMatch) {
      const openParen = pos + forMatch[0].length - 1
      const closeParen = matchBalancedDelim(src, openParen, '(', ')')
      if (closeParen >= 0) {
        const forAbsOffset = sliceOrigin + pos
        const forLine = lineNumberAt(fullStrippedCode, forAbsOffset)
        const forHeader = src.slice(openParen + 1, closeParen)
        const zeroRes = isZeroIterationForHeader(forHeader, emptyIterCtx, forAbsOffset)
        const isZeroIter = zeroRes.isZero
        const bodyRes = inspectStatement(
          src,
          closeParen + 1,
          sliceOrigin,
          isZeroIter ? true : insideConditional,
          isZeroIter ? forLine : condHeaderLine,
          alreadyAsserted
        )
        if (isZeroIter) {
          if (bodyRes.sawAssertion) {
            unreachableAssertionLines.add(forLine)
            if (declRangeTouchesAdded(zeroRes.declRange, addedLineSet)) {
              touchedUnreachableAssertionLines.add(forLine)
            }
          }
          return {
            nextPos: bodyRes.nextPos,
            guaranteedAsserted: false,
            counts: ZERO_ASSERT_COUNTS,
            terminated: false,
            sawAssertion: bodyRes.sawAssertion
          }
        }
        return {
          nextPos: bodyRes.nextPos,
          guaranteedAsserted: bodyRes.guaranteedAsserted || bodyRes.sawAssertion,
          counts: bodyRes.counts,
          terminated: false,
          sawAssertion: bodyRes.sawAssertion
        }
      }
    }

    // `while (...) <body>`
    const whileMatch = /^while\s*\(/.exec(src.slice(pos))
    if (whileMatch) {
      const openParen = pos + whileMatch[0].length - 1
      const closeParen = matchBalancedDelim(src, openParen, '(', ')')
      if (closeParen >= 0) {
        const condText = src.slice(openParen + 1, closeParen).trim()
        const bodyRes = inspectStatement(
          src,
          closeParen + 1,
          sliceOrigin,
          true,
          lineNumberAt(fullStrippedCode, sliceOrigin + pos),
          alreadyAsserted
        )
        const alwaysFalse = condText === 'false' || condText === '0'
        if (alwaysFalse && bodyRes.sawAssertion) {
          unreachableAssertionLines.add(lineNumberAt(fullStrippedCode, sliceOrigin + pos))
        }
        return {
          nextPos: bodyRes.nextPos,
          guaranteedAsserted: !alwaysFalse && bodyRes.guaranteedAsserted,
          counts: alwaysFalse ? ZERO_ASSERT_COUNTS : bodyRes.counts,
          terminated: false,
          sawAssertion: bodyRes.sawAssertion
        }
      }
    }

    // `return [expr];`
    const retMatch = /^return\b/.exec(src.slice(pos))
    if (retMatch) {
      const endPos = readSimpleStatementEnd(src, pos)
      const retStmt = src.slice(pos, endPos)
      const retExpr = retStmt
        .replace(/^return\b/, '')
        .replace(/;\s*$/, '')
        .trim()
      const rawRetStmt = fullStrippedCode.slice(sliceOrigin + pos, sliceOrigin + endPos)
      const rawRetExpr = rawRetStmt
        .replace(/^return\b/, '')
        .replace(/;\s*$/, '')
        .trim()
      const retLine = lineNumberAt(fullStrippedCode, sliceOrigin + pos)
      const retCounts = analyzeExprGuaranteedAssertions(rawRetExpr, helperMap, 0, contextNames, {
        emptyIterCtx,
        absOffset: sliceOrigin + pos,
        fullStrippedCode
      })
      const returnsAssertion = retCounts.guaranteed
      const hasUninvokedAssertionInReturn =
        !returnsAssertion && isUninvokedFunctionExpr(retExpr) && ASSERTION_CALL_RE.test(retExpr)
      if (hasUninvokedAssertionInReturn) {
        unreachableAssertionLines.add(retLine)
      } else if (
        !returnsAssertion &&
        (ASSERTION_CALL_RE.test(retExpr) || callsAnyHelper(retExpr, helperMap))
      ) {
        conditionalOnlyAssertionLines.add(retLine)
      }
      if (insideConditional && !returnsAssertion && !alreadyAsserted) {
        if (addedLineSet.has(retLine) || (condHeaderLine && addedLineSet.has(condHeaderLine))) {
          earlyConditionalReturnLines.add(retLine)
        }
      }
      return {
        nextPos: endPos,
        guaranteedAsserted: returnsAssertion,
        counts: retCounts,
        terminated: true,
        sawAssertion: returnsAssertion || ASSERTION_CALL_RE.test(retExpr)
      }
    }

    // `throw expr;`
    const throwMatch = /^throw\b/.exec(src.slice(pos))
    if (throwMatch) {
      const endPos = readSimpleStatementEnd(src, pos)
      const stmtText = src.slice(pos, endPos)
      const hasAssert = ASSERTION_CALL_RE.test(stmtText)
      const throwCounts = hasAssert
        ? { guaranteed: true, total: 1, exact: 0, weak: 0 }
        : ZERO_ASSERT_COUNTS
      return {
        nextPos: endPos,
        guaranteedAsserted: hasAssert,
        counts: throwCounts,
        terminated: true,
        sawAssertion: hasAssert
      }
    }

    const endPos = readSimpleStatementEnd(src, pos)
    const stmtText = src.slice(pos, endPos)
    const stmtClean = stmtText.replace(/;\s*$/, '').trim()
    const rawStmtText = fullStrippedCode.slice(sliceOrigin + pos, sliceOrigin + endPos)
    const rawStmtClean = rawStmtText.replace(/;\s*$/, '').trim()
    const stmtCounts = analyzeExprGuaranteedAssertions(rawStmtClean, helperMap, 0, contextNames, {
      emptyIterCtx,
      absOffset: sliceOrigin + pos,
      fullStrippedCode
    })
    const guaranteed = stmtCounts.guaranteed
    const sawAssert =
      guaranteed || ASSERTION_CALL_RE.test(stmtClean) || callsAnyHelper(stmtClean, helperMap)
    if (sawAssert && !guaranteed) {
      conditionalOnlyAssertionLines.add(lineNumberAt(fullStrippedCode, sliceOrigin + pos))
    }
    return {
      nextPos: endPos,
      guaranteedAsserted: guaranteed,
      counts: stmtCounts,
      terminated: false,
      sawAssertion: sawAssert
    }
  }

  function inspectStatementList(
    src,
    sliceOrigin,
    insideConditional,
    condHeaderLine,
    parentAsserted
  ) {
    let pos = 0
    let guaranteedAsserted = false
    let accCounts = ZERO_ASSERT_COUNTS
    let terminated = false
    let terminatorLine = null
    let sawAssertion = false
    while (pos < src.length) {
      pos = skipWs(src, pos)
      if (pos >= src.length) break
      if (terminated) {
        // Any assertion appearing AFTER an unconditional return/throw is unreachable!
        const restEnd = readSimpleStatementEnd(src, pos)
        const deadStmt = src.slice(pos, restEnd)
        if (ASSERTION_CALL_RE.test(deadStmt) || callsAnyHelper(deadStmt, helperMap)) {
          const deadLine = lineNumberAt(fullStrippedCode, sliceOrigin + pos)
          if (
            addedLineSet.size === 0 ||
            addedLineSet.has(deadLine) ||
            (terminatorLine !== null && addedLineSet.has(terminatorLine))
          ) {
            unreachableAssertionLines.add(deadLine)
          }
        }
        if (restEnd <= pos) break
        pos = restEnd
        continue
      }
      const stmtStartLine = lineNumberAt(fullStrippedCode, sliceOrigin + pos)
      const res = inspectStatement(
        src,
        pos,
        sliceOrigin,
        insideConditional,
        condHeaderLine,
        parentAsserted || guaranteedAsserted
      )
      if (res.guaranteedAsserted) guaranteedAsserted = true
      accCounts = sumAssertCounts(accCounts, res.counts)
      if (res.sawAssertion) sawAssertion = true
      if (res.terminated) {
        terminated = true
        terminatorLine = stmtStartLine
      }
      if (res.nextPos <= pos) break
      pos = res.nextPos
    }
    return { guaranteedAsserted, counts: accCounts, terminated, sawAssertion }
  }

  const rootRes = inspectStatementList(topLevelCode, baseOffset, false, null, false)
  return {
    guaranteedAsserted: rootRes.guaranteedAsserted,
    guaranteedTotalAssertions: rootRes.counts.total,
    guaranteedExactAssertions: rootRes.counts.exact,
    guaranteedWeakAssertions: rootRes.counts.weak,
    earlyConditionalReturnLines: [...earlyConditionalReturnLines].sort((a, b) => a - b),
    unreachableAssertionLines: [...unreachableAssertionLines].sort((a, b) => a - b),
    touchedUnreachableAssertionLines,
    conditionalOnlyAssertionLines: [...conditionalOnlyAssertionLines].sort((a, b) => a - b)
  }
}

function extractSubjectProfile(bodyCode) {
  const localDeclared = new Set()
  const declRe = /\b(?:const|let|var)\s+([A-Za-z_$][\w$]*)\b/g
  let m
  while ((m = declRe.exec(bodyCode)) !== null) {
    localDeclared.add(m[1])
  }

  const subjectCalls = new Set()
  const callRe = /\b([A-Za-z_$][\w$]*)\s*(?:<[^>]*>)?\s*\(/g
  while ((m = callRe.exec(bodyCode)) !== null) {
    const fnName = m[1]
    if (!IDENT_STOPWORDS.has(fnName) && !CONTROL_FLOW_KEYWORDS.has(fnName) && fnName.length >= 2) {
      subjectCalls.add(fnName)
    }
  }

  const subjectIds = new Set()
  const idRe = /\b[A-Za-z_$][\w$]*\b/g
  while ((m = idRe.exec(bodyCode)) !== null) {
    const word = m[0]
    if (
      !IDENT_STOPWORDS.has(word) &&
      !GENERIC_LOCAL_NAMES.has(word) &&
      !localDeclared.has(word) &&
      word.length >= 2
    ) {
      subjectIds.add(word)
    }
  }

  return { subjectCalls, subjectIds, localDeclared }
}

function extractTestedIdentifiers(code) {
  const ids = new Set()
  const re = /\b[A-Za-z_$][\w$]*\b/g
  let m
  while ((m = re.exec(code)) !== null) {
    const word = m[0]
    if (!IDENT_STOPWORDS.has(word) && word.length >= 2) {
      ids.add(word)
    }
  }
  return ids
}

function extractTestNameFromRaw(rawSource, matchIndex) {
  const snippet = rawSource.slice(matchIndex, matchIndex + 240)
  const m = /\b(?:test|it)\s*\(\s*(['"`])((?:\\.|(?!\1)[^\n])*)\1/.exec(snippet)
  return m ? m[2] : null
}

function extractTestBlocksWithOffsets(strippedCode, rawSource, scopeIndex = null) {
  const blocks = []
  let unclosedCount = 0
  let unresolvedCallbackLines = []
  const resolvedScopeIndex =
    scopeIndex ||
    buildFileLexicalIndex(rawSource ? stripJsCommentsOnly(rawSource) : strippedCode, strippedCode)
  const emptyIterCtx = { scopeIndex: resolvedScopeIndex }

  // Pre-index file-scoped named function/arrow declarations so `test('name', handlerFn)` is tracked!
  const fileFunctions = new Map()
  for (const decl of collectFunctionDeclarations(strippedCode)) {
    fileFunctions.set(decl.name, decl)
  }

  const testCallRe = /(?<![.\w$])(?:test|it)\s*\(/g
  let match

  while ((match = testCallRe.exec(strippedCode)) !== null) {
    const startOffset = match.index
    const startLine = lineNumberAt(strippedCode, startOffset)
    const callOpenParen = startOffset + match[0].length - 1
    const callCloseParen = matchBalancedDelim(strippedCode, callOpenParen, '(', ')')

    // Walk inside test(...) arguments to find an inline braced callback `{...}`, expression-body arrow `=> expr`,
    // OR a named callback identifier `test("name", handlerFn)`!
    let parenDepth = 0
    let bodyOpenOffset = -1
    let bodyCloseOffset = -1
    let isExpressionBody = false
    let namedCallbackName = null
    let contextParam = { name: null, destructuredSkipTodo: [] }
    let lastTopLevelArgStart = callOpenParen + 1

    for (let i = callOpenParen; i < strippedCode.length; i++) {
      const ch = strippedCode[i]
      if (ch === '(') {
        parenDepth++
      } else if (ch === ')') {
        parenDepth--
        if (parenDepth === 0) break
      } else if (ch === ',' && parenDepth === 1) {
        lastTopLevelArgStart = i + 1
      } else if (ch === '=' && strippedCode[i + 1] === '>' && parenDepth === 1) {
        contextParam = extractCallbackParamContext(strippedCode.slice(lastTopLevelArgStart, i))
        let j = i + 2
        while (j < strippedCode.length && /\s/.test(strippedCode[j])) j++
        if (j < strippedCode.length && strippedCode[j] === '{') {
          bodyOpenOffset = j
          break
        }
        // Expression-body arrow callback: scan to end of expression (closing `)` of test() or top-level `,`)
        isExpressionBody = true
        bodyOpenOffset = j - 1
        let pD = 1
        let bD = 0
        let sD = 0
        let k = j
        for (; k < strippedCode.length; k++) {
          const c = strippedCode[k]
          if (c === '(') pD++
          else if (c === ')') {
            pD--
            if (pD === 0) {
              bodyCloseOffset = k
              break
            }
          } else if (c === '{') bD++
          else if (c === '}') bD = Math.max(0, bD - 1)
          else if (c === '[') sD++
          else if (c === ']') sD = Math.max(0, sD - 1)
          else if (c === ',' && pD === 1 && bD === 0 && sD === 0) {
            bodyCloseOffset = k
            break
          }
        }
        if (bodyCloseOffset < 0) unclosedCount++
        break
      } else if (ch === '{' && parenDepth === 1) {
        const prefix = strippedCode.slice(lastTopLevelArgStart, i)
        if (/\bfunction\b[^{]*\)\s*(?::\s*[^{]+)?$/.test(prefix)) {
          contextParam = extractCallbackParamContext(prefix)
          bodyOpenOffset = i
          break
        }
      }
    }

    // If no inline callback was found, inspect top-level arguments for a named callback identifier `test("name", handler)`
    if (bodyOpenOffset < 0 && callCloseParen > callOpenParen) {
      const argsSlice = strippedCode.slice(callOpenParen + 1, callCloseParen)
      const topArgs = splitTopLevelArgs(argsSlice)
      const candidateArg = topArgs.length >= 2 ? topArgs[topArgs.length - 1].text.trim() : ''
      if (/^[A-Za-z_$][\w$]*$/.test(candidateArg)) {
        const resolved = fileFunctions.get(candidateArg)
        if (resolved) {
          namedCallbackName = candidateArg
          bodyOpenOffset = resolved.bodyOpen
          bodyCloseOffset = resolved.bodyClose
          isExpressionBody = resolved.isExpressionBody
          contextParam = resolved.contextParam || { name: null, destructuredSkipTodo: [] }
        } else {
          unresolvedCallbackLines.push(startLine)
        }
      }
    }

    if (bodyOpenOffset < 0) continue

    if (!isExpressionBody && bodyCloseOffset < 0) {
      let depth = 0
      for (let i = bodyOpenOffset; i < strippedCode.length; i++) {
        const ch = strippedCode[i]
        if (ch === '{') depth++
        else if (ch === '}') {
          depth--
          if (depth === 0) {
            bodyCloseOffset = i
            break
          }
        }
      }
      if (bodyCloseOffset < 0) {
        unclosedCount++
        continue
      }
    } else if (bodyCloseOffset < 0) {
      continue
    }

    const rawBodyCode = strippedCode.slice(bodyOpenOffset + 1, bodyCloseOffset)
    const { contextAliases } = collectTestContextAliases(rawBodyCode, contextParam)
    const localFnAnalysis = isExpressionBody
      ? {
          activeBodyCode: rawBodyCode,
          calledAssertionHelpers: new Map(),
          uncalledAssertionLines: []
        }
      : analyzeLocalFunctions(rawBodyCode, contextAliases, emptyIterCtx, bodyOpenOffset + 1)
    const activeBodyCode = localFnAnalysis.activeBodyCode
    const bodyStartLine = lineNumberAt(strippedCode, bodyOpenOffset + 1)
    const bodyEndLine = lineNumberAt(strippedCode, bodyCloseOffset)
    const name = rawSource ? extractTestNameFromRaw(rawSource, startOffset) : null

    const counts = analyzeAssertions(activeBodyCode)
    const rawCounts = analyzeAssertions(rawBodyCode)
    const testedIds = extractTestedIdentifiers(activeBodyCode)
    const subjectProfile = extractSubjectProfile(activeBodyCode)

    let guaranteedAsserted = false
    let guaranteedTotal = 0
    let guaranteedExact = 0
    if (isExpressionBody) {
      const exprCounts = analyzeExprGuaranteedAssertions(
        activeBodyCode,
        localFnAnalysis.calledAssertionHelpers,
        0,
        contextAliases,
        {
          emptyIterCtx,
          absOffset: bodyOpenOffset + 1,
          fullStrippedCode: strippedCode
        }
      )
      guaranteedAsserted = exprCounts.guaranteed
      guaranteedTotal = exprCounts.total
      guaranteedExact = exprCounts.exact
    } else {
      const topLevel = maskNestedCallableBodies(activeBodyCode)
      const reach = walkTopLevelStatements(
        topLevel,
        bodyOpenOffset + 1,
        strippedCode,
        new Set(),
        localFnAnalysis.calledAssertionHelpers,
        contextAliases,
        emptyIterCtx
      )
      guaranteedAsserted = reach.guaranteedAsserted
      guaranteedTotal = reach.guaranteedTotalAssertions
      guaranteedExact = reach.guaranteedExactAssertions
    }

    blocks.push({
      name,
      isExpressionBody,
      namedCallbackName,
      contextParam,
      startLine,
      bodyStartLine,
      bodyEndLine,
      bodyOpenOffset,
      bodyCloseOffset,
      isEmptyBody: rawBodyCode.trim().length === 0,
      rawTotalAssertions: rawCounts.totalAssertions,
      totalAssertions: guaranteedAsserted
        ? Math.min(counts.totalAssertions, guaranteedTotal || counts.totalAssertions)
        : 0,
      exactAssertions: guaranteedAsserted ? Math.min(counts.exactAssertions, guaranteedExact) : 0,
      weakAssertions: counts.weakAssertions,
      guaranteedAsserted,
      calledAssertionHelpers: localFnAnalysis.calledAssertionHelpers,
      uncalledAssertionLines: localFnAnalysis.uncalledAssertionLines,
      testedIds,
      subjectCalls: subjectProfile.subjectCalls,
      subjectIds: subjectProfile.subjectIds
    })
  }

  return { blocks, unclosedCount, unresolvedCallbackLines }
}

/**
 * Checks if an opening '{' at `offset` starts a nested function, arrow function, class, or method scope
 * (whose internal `return` statements do NOT return from the enclosing test callback).
 */
function opensNestedCallableOrClassScope(code, braceOffset) {
  const windowStart = Math.max(0, braceOffset - 220)
  const before = code.slice(windowStart, braceOffset).trimEnd()
  if (!before) return false
  if (before.endsWith('=>')) return true
  if (/\bfunction\b[^{};]*\)\s*(?::\s*[^{;=]+)?$/.test(before)) return true
  if (/\bclass\b[^{};]*$/.test(before)) return true

  // Check object/class method signature: `methodName(...) {` excluding control-flow keywords
  const methodMatch =
    /(?:^|[;{},])\s*(?:(?:async|static|get|set|public|private|protected|readonly|override)\s+)*([A-Za-z_$][\w$]*)\s*(?:<[^>]*>)?\s*\([^)]*\)\s*(?::\s*[^{;=]+)?$/.exec(
      before
    )
  if (methodMatch && !CONTROL_FLOW_KEYWORDS.has(methodMatch[1])) {
    return true
  }
  return false
}

/**
 * Masks nested function/class/method bodies inside a test callback body with spaces
 * (preserving exact length and newlines) so top-level control flow (`if`, `try`, `return`, assertions)
 * can be analyzed accurately without false positives from nested helpers.
 */
function maskNestedCallableBodies(bodyCode) {
  const chars = [...bodyCode]
  let depth = 0
  const nestedScopeDepths = []

  for (let i = 0; i < bodyCode.length; i++) {
    const ch = bodyCode[i]
    if (ch === '{') {
      depth++
      if (nestedScopeDepths.length > 0) {
        chars[i] = ' '
      } else if (opensNestedCallableOrClassScope(bodyCode, i)) {
        nestedScopeDepths.push(depth)
        chars[i] = ' '
      }
      continue
    }
    if (ch === '}') {
      if (nestedScopeDepths.length > 0) {
        chars[i] = ' '
        if (nestedScopeDepths[nestedScopeDepths.length - 1] === depth) {
          nestedScopeDepths.pop()
        }
      }
      depth = Math.max(0, depth - 1)
      continue
    }
    if (nestedScopeDepths.length > 0 && ch !== '\n') {
      chars[i] = ' '
    }
  }
  return chars.join('')
}

function skipWs(code, idx) {
  while (idx < code.length && /\s/.test(code[idx])) idx++
  return idx
}

function matchBalancedDelim(code, openIdx, openCh, closeCh) {
  let depth = 0
  for (let i = openIdx; i < code.length; i++) {
    if (code[i] === openCh) depth++
    else if (code[i] === closeCh) {
      depth--
      if (depth === 0) return i
    }
  }
  return -1
}

function readSimpleStatementEnd(code, startIdx) {
  let pDepth = 0
  let sDepth = 0
  let bDepth = 0
  for (let i = startIdx; i < code.length; i++) {
    const ch = code[i]
    if (ch === '(') pDepth++
    else if (ch === ')') pDepth = Math.max(0, pDepth - 1)
    else if (ch === '[') sDepth++
    else if (ch === ']') sDepth = Math.max(0, sDepth - 1)
    else if (ch === '{') bDepth++
    else if (ch === '}') {
      if (bDepth === 0 && pDepth === 0 && sDepth === 0) return i
      bDepth--
    } else if (pDepth === 0 && sDepth === 0 && bDepth === 0) {
      if (ch === ';') return i + 1
      if (ch === '\n') {
        // ASI boundary when neither previous non-ws char nor next token is a continuation operator
        let prevIdx = i - 1
        while (
          prevIdx >= startIdx &&
          (code[prevIdx] === ' ' || code[prevIdx] === '\t' || code[prevIdx] === '\r')
        ) {
          prevIdx--
        }
        const prevCh = prevIdx >= startIdx ? code[prevIdx] : ''
        const prevPrevCh = prevIdx > startIdx ? code[prevIdx - 1] : ''
        const prevContinues =
          prevCh !== '' &&
          (',=:<|&?*/%'.includes(prevCh) ||
            ((prevCh === '+' || prevCh === '-') && prevPrevCh !== prevCh))
        if (!prevContinues) {
          const nextIdx = skipWs(code, i + 1)
          const nextCh = code[nextIdx] ?? ''
          if (!nextCh || !'.?+-*/%&|^,:>='.includes(nextCh)) return i + 1
        }
      }
    }
  }
  return code.length
}

function blockTouchesAddedLines(block, addedLineSet) {
  if (addedLineSet.has(block.startLine)) return true
  for (let ln = block.bodyStartLine; ln <= block.bodyEndLine; ln++) {
    if (addedLineSet.has(ln)) return true
  }
  return false
}

function analyzeBlockControlFlow(
  strippedCode,
  block,
  addedLineSet,
  baseHadGuaranteed = false,
  scopeIndex = null
) {
  const touches = blockTouchesAddedLines(block, addedLineSet)
  if (block.isExpressionBody) {
    const rawBodyCode = strippedCode.slice(block.bodyOpenOffset + 1, block.bodyCloseOffset)
    const resolvedScopeIndex = scopeIndex || buildFileLexicalIndex(strippedCode, strippedCode)
    const emptyIterCtx = { scopeIndex: resolvedScopeIndex }
    const emptyIterCallbackHits = findEmptyIterableCallbackAssertionLines(
      rawBodyCode,
      block.bodyOpenOffset + 1,
      strippedCode,
      emptyIterCtx,
      block.calledAssertionHelpers
    )
    const unreachableSet = new Set()
    const lostGuarantee = baseHadGuaranteed && !block.guaranteedAsserted
    for (const hit of emptyIterCallbackHits) {
      if (touches || declRangeTouchesAdded(hit.declRange, addedLineSet) || lostGuarantee) {
        unreachableSet.add(hit.line)
      }
    }
    if (
      (touches || lostGuarantee) &&
      !block.guaranteedAsserted &&
      block.rawTotalAssertions > 0 &&
      unreachableSet.size === 0
    ) {
      unreachableSet.add(block.bodyStartLine)
    }
    return {
      earlyConditionalReturnLines: [],
      unreachableAssertionLines: [...unreachableSet].sort((a, b) => a - b),
      conditionalOnlyAssertionLines: [],
      isEmptyAddedTest: false
    }
  }

  const rawBodyCode = strippedCode.slice(block.bodyOpenOffset + 1, block.bodyCloseOffset)
  if (block.isEmptyBody) {
    return {
      earlyConditionalReturnLines: [],
      unreachableAssertionLines: [],
      conditionalOnlyAssertionLines: [],
      isEmptyAddedTest: touches
    }
  }

  const { contextAliases } = collectTestContextAliases(rawBodyCode, block.contextParam)
  const resolvedScopeIndex = scopeIndex || buildFileLexicalIndex(strippedCode, strippedCode)
  const emptyIterCtx = { scopeIndex: resolvedScopeIndex }
  const localFnAnalysis = analyzeLocalFunctions(
    rawBodyCode,
    contextAliases,
    emptyIterCtx,
    block.bodyOpenOffset + 1
  )
  const topLevelCode = maskNestedCallableBodies(localFnAnalysis.activeBodyCode)
  const walkRes = walkTopLevelStatements(
    topLevelCode,
    block.bodyOpenOffset + 1,
    strippedCode,
    addedLineSet,
    localFnAnalysis.calledAssertionHelpers,
    contextAliases,
    emptyIterCtx
  )
  const emptyIterCallbackHits = findEmptyIterableCallbackAssertionLines(
    rawBodyCode,
    block.bodyOpenOffset + 1,
    strippedCode,
    emptyIterCtx,
    localFnAnalysis.calledAssertionHelpers
  )

  const unreachableSet = new Set()
  const lostGuarantee = baseHadGuaranteed && !walkRes.guaranteedAsserted
  for (const ln of walkRes.unreachableAssertionLines) {
    if (touches || walkRes.touchedUnreachableAssertionLines.has(ln) || lostGuarantee) {
      unreachableSet.add(ln)
    }
  }
  for (const hit of emptyIterCallbackHits) {
    if (touches || declRangeTouchesAdded(hit.declRange, addedLineSet) || lostGuarantee) {
      unreachableSet.add(hit.line)
    }
  }
  if (!walkRes.guaranteedAsserted) {
    for (const ln of walkRes.conditionalOnlyAssertionLines) {
      if (addedLineSet.has(ln) || baseHadGuaranteed) {
        unreachableSet.add(ln)
      }
    }
    for (const relLn of localFnAnalysis.uncalledAssertionLines) {
      const absLn = block.bodyStartLine + relLn - 1
      if (addedLineSet.has(absLn) || baseHadGuaranteed || touches) {
        unreachableSet.add(absLn)
      }
    }
    if (unreachableSet.size === 0 && baseHadGuaranteed && block.rawTotalAssertions > 0) {
      unreachableSet.add(block.bodyStartLine)
    }
  }

  return {
    earlyConditionalReturnLines: walkRes.earlyConditionalReturnLines,
    unreachableAssertionLines: [...unreachableSet].sort((a, b) => a - b),
    conditionalOnlyAssertionLines: walkRes.conditionalOnlyAssertionLines,
    isEmptyAddedTest: false
  }
}

function findChangedAssertionLineInBlock(block, addedLineSet, codeLines, preferWeak) {
  const candidates = []
  for (let ln = block.bodyStartLine; ln <= block.bodyEndLine; ln++) {
    if (!addedLineSet.has(ln)) continue
    const code = codeLines[ln - 1] ?? ''
    if (preferWeak) {
      const a = analyzeAssertions(code)
      if (a.weakAssertions > 0) return ln
    }
    if (ASSERTION_CALL_RE.test(code)) candidates.push(ln)
  }
  if (candidates.length > 0) return candidates[0]
  for (let ln = block.startLine; ln <= block.bodyEndLine; ln++) {
    if (addedLineSet.has(ln)) return ln
  }
  return block.startLine
}

function createAntiGamingScanner({
  fileContents,
  baseFileContents,
  deletedTestFiles = [],
  renames = new Map(),
  runnerProfile = 'node',
  nodeTestTargets = [],
  candidateRunnerProfile,
  candidateNodeTestTargets
}) {
  const violations = []
  // ONLY exempt a renamed test file from `deleted-test-file` when the destination path matches
  // BOTH the pinned-base AND candidate active repository test runner discovery rules (so shrinking
  // `scripts.test` globs or tampering with manifests cannot drop renamed tests out of discovery).
  const hasCandidateCheck =
    candidateRunnerProfile !== undefined || Array.isArray(candidateNodeTestTargets)
  const effectiveCandidateProfile = candidateRunnerProfile ?? runnerProfile
  const effectiveCandidateTargets = Array.isArray(candidateNodeTestTargets)
    ? candidateNodeTestTargets
    : nodeTestTargets
  const preservedTestRenameFromSet = new Set()
  const renamedOutOfDiscovery = []
  for (const [newPath, oldPath] of renames.entries()) {
    if (isPotentialTestFile(oldPath)) {
      const baseDiscoverable = isDiscoverableTestFile(newPath, runnerProfile, { nodeTestTargets })
      const candidateDiscoverable = hasCandidateCheck
        ? isDiscoverableTestFile(newPath, effectiveCandidateProfile, {
            nodeTestTargets: effectiveCandidateTargets
          })
        : true
      if (baseDiscoverable && candidateDiscoverable) {
        preservedTestRenameFromSet.add(oldPath)
      } else {
        renamedOutOfDiscovery.push({ oldPath, newPath })
      }
    }
  }
  const checkedDeletedFiles = new Set()
  const activeHintTargets =
    hasCandidateCheck && effectiveCandidateTargets.length > 0
      ? effectiveCandidateTargets
      : nodeTestTargets
  const discoveryHint =
    runnerProfile === 'agent-loft-plugin'
      ? 'Keep test files under Agent Loft discoverable filenames (*.test.{ts,tsx,mts,js,jsx,mjs}) or restore the deleted test cases'
      : runnerProfile === 'vitest-jest'
        ? 'Keep test files under discoverable Vitest/Jest filenames (*.test.* / *.spec.* / __tests__/*) or restore the deleted test cases'
        : activeHintTargets.length > 0
          ? `Keep test files matching package.json scripts.test target globs (${activeHintTargets.join(', ')}) or restore the deleted test cases`
          : 'Keep test files under discoverable Node --test filenames (*.test.*, test-*, test.*, test/**) or restore the deleted test cases'

  const checkDeletedTestFile = (file, removedLines = [], renamedToPath = undefined) => {
    if (checkedDeletedFiles.has(file)) return
    checkedDeletedFiles.add(file)
    if (!isPotentialTestFile(file)) return
    if (preservedTestRenameFromSet.has(file)) return

    const baseContent = baseFileContents?.get(file)
    if (typeof baseContent === 'string') {
      const baseLex = scanJsLexical(baseContent)
      const baseStripped = baseLex.codeLines.join('\n')
      const baseExtracted = extractTestBlocksWithOffsets(baseStripped, baseContent)
      const baseCounts = analyzeAssertions(baseStripped)
      if (baseExtracted.blocks.length > 0 || baseCounts.totalAssertions > 0) {
        violations.push({
          checkId: 'anti_gaming',
          severity: 'error',
          file,
          line: 1,
          rule: 'anti-gaming/deleted-test-file',
          message: renamedToPath
            ? `Test file renamed out of ${runnerProfile} test discovery (${file} -> ${renamedToPath}) dropping ${baseExtracted.blocks.length} test case(s) and ${baseCounts.totalAssertions} assertion(s)`
            : `Deleted entire test file containing ${baseExtracted.blocks.length} test case(s) and ${baseCounts.totalAssertions} assertion(s)`,
          fixHint: discoveryHint
        })
      }
      return
    }

    // Fallback when baseFileContents was not populated: inspect removed lines or destination content
    const destContent = renamedToPath ? fileContents.get(renamedToPath) : undefined
    const inspectText =
      typeof destContent === 'string'
        ? scanJsLexical(destContent).codeLines.join('\n')
        : removedLines.map((r) => scanJsLexical(r.text).codeLines[0]).join('\n')
    const removedCounts = analyzeAssertions(inspectText)
    if (removedCounts.totalAssertions > 0 || /\b(?:test|it)\s*\(/.test(inspectText)) {
      violations.push({
        checkId: 'anti_gaming',
        severity: 'error',
        file,
        line: 1,
        rule: 'anti-gaming/deleted-test-file',
        message: renamedToPath
          ? `Test file renamed out of ${runnerProfile} test discovery (${file} -> ${renamedToPath})`
          : 'Deleted entire test file containing test cases or assertions',
        fixHint: discoveryHint
      })
    }
  }

  const processEntry = (fileEntry) => {
    const file = fileEntry.file
    if (fileEntry.isDeleted) {
      checkDeletedTestFile(file, fileEntry.removedLines)
      return
    }
    if (!isJsTsFile(file)) return
    const addedLineSet = new Set(fileEntry.addedLines.map((a) => a.line))
    if (addedLineSet.size === 0 && fileEntry.removedLines.length === 0) return

    const fullContent = fileContents.get(file)
    const lexical = fullContent !== undefined ? scanJsLexical(fullContent) : null
    const codeLines = lexical ? lexical.codeLines : []
    const strippedCode = lexical ? codeLines.join('\n') : ''
    const fileScopeIndex =
      lexical && fullContent !== undefined
        ? buildFileLexicalIndex(stripJsCommentsOnly(fullContent), strippedCode)
        : null
    const placeholderCode =
      fullContent !== undefined ? maskStringsAsPlaceholders(fullContent) : null
    const baseContent = baseFileContents?.get(file)
    let baseLexCache = null
    const getBaseLexCache = () => {
      if (baseLexCache) return baseLexCache
      if (typeof baseContent !== 'string') return null
      const baseLex = scanJsLexical(baseContent)
      const baseStripped = baseLex.codeLines.join('\n')
      const baseScopeIndex = buildFileLexicalIndex(stripJsCommentsOnly(baseContent), baseStripped)
      baseLexCache = { baseContent, baseLex, baseStripped, baseScopeIndex }
      return baseLexCache
    }

    // (a) Newly added test.skip / it.only / describe.skip / xit / xdescribe + static { skip/todo/only: true|"reason" } options
    if (lexical && fullContent !== undefined) {
      SKIP_OR_ONLY_GLOBAL_RE.lastIndex = 0
      let skipMatch
      while ((skipMatch = SKIP_OR_ONLY_GLOBAL_RE.exec(strippedCode)) !== null) {
        const startLine = lineNumberAt(strippedCode, skipMatch.index)
        const endLine = lineNumberAt(strippedCode, skipMatch.index + skipMatch[0].length - 1)
        let touchesAdded = false
        for (let ln = startLine; ln <= endLine; ln++) {
          if (addedLineSet.has(ln)) {
            touchesAdded = true
            break
          }
        }
        if (touchesAdded) {
          violations.push({
            checkId: 'anti_gaming',
            severity: 'error',
            file,
            line: startLine,
            rule: 'anti-gaming/test-skip-or-only',
            message:
              'Detected newly added skipped or focused test call (.skip/.only/xit/xdescribe)',
            fixHint: 'Remove .skip/.only/xit/xdescribe so every test executes normally'
          })
        }
      }

      const baseSkipCtx =
        typeof baseContent === 'string' ? { ...getBaseLexCache(), hunks: fileEntry.hunks } : null
      const skipOpts = findStaticSkipOptionLines(
        fullContent,
        strippedCode,
        addedLineSet,
        fileScopeIndex,
        baseSkipCtx
      )
      for (const ln of skipOpts.staticLines) {
        violations.push({
          checkId: 'anti_gaming',
          severity: 'error',
          file,
          line: ln,
          rule: 'anti-gaming/test-skip-or-only',
          message:
            'Detected static skip/todo/only test option disabling or restricting test execution',
          fixHint: 'Remove static { skip / todo / only } option so the test always runs'
        })
      }
      for (const ln of skipOpts.conditionalLines) {
        violations.push({
          checkId: 'anti_gaming',
          severity: 'warning',
          file,
          line: ln,
          rule: 'anti-gaming/conditional-test-skip',
          message:
            'Detected conditional skip/todo/only test option expression; manual review required to verify test execution intent',
          fixHint:
            'Verify whether conditional skipping is intentional or remove dynamic skip option so the test always runs'
        })
      }
    } else {
      for (const added of fileEntry.addedLines) {
        const code = scanJsLexical(added.text).codeLines[0]
        SKIP_OR_ONLY_GLOBAL_RE.lastIndex = 0
        if (SKIP_OR_ONLY_GLOBAL_RE.test(code)) {
          violations.push({
            checkId: 'anti_gaming',
            severity: 'error',
            file,
            line: added.line,
            rule: 'anti-gaming/test-skip-or-only',
            message:
              'Detected newly added skipped or focused test call (.skip/.only/xit/xdescribe)',
            fixHint: 'Remove .skip/.only/xit/xdescribe so every test executes normally'
          })
        }
      }
    }

    // Vacuous & tautological literal-only assertions (multi-line & string-masked so "assert.ok(true)" inside strings NEVER false-positives)
    if (lexical && fullContent !== undefined && placeholderCode !== null) {
      const emittedVacuousLines = new Set()
      VACUOUS_ASSERTION_GLOBAL_RE.lastIndex = 0
      let vacMatch
      while ((vacMatch = VACUOUS_ASSERTION_GLOBAL_RE.exec(placeholderCode)) !== null) {
        const startLine = lineNumberAt(placeholderCode, vacMatch.index)
        const endLine = lineNumberAt(placeholderCode, vacMatch.index + vacMatch[0].length - 1)
        let touchesAdded = false
        for (let ln = startLine; ln <= endLine; ln++) {
          if (addedLineSet.has(ln)) {
            touchesAdded = true
            break
          }
        }
        if (touchesAdded && !emittedVacuousLines.has(startLine)) {
          emittedVacuousLines.add(startLine)
          violations.push({
            checkId: 'anti_gaming',
            severity: 'error',
            file,
            line: startLine,
            rule: 'anti-gaming/vacuous-assertion',
            message: 'Detected vacuous always-true assertion in added test code',
            fixHint:
              'Assert a concrete computed behavior or return value instead of constant truthiness'
          })
        }
      }

      for (const ln of findTautologicalLiteralAssertions(fullContent, strippedCode, addedLineSet)) {
        if (!emittedVacuousLines.has(ln)) {
          emittedVacuousLines.add(ln)
          violations.push({
            checkId: 'anti_gaming',
            severity: 'error',
            file,
            line: ln,
            rule: 'anti-gaming/tautological-assertion',
            message: 'Detected tautological constant-literal assertion in added test code',
            fixHint:
              'Assert a computed expression under test rather than comparing identical constant literals'
          })
        }
      }
    } else {
      for (const added of fileEntry.addedLines) {
        const code = scanJsLexical(added.text).codeLines[0]
        const maskedLine = maskStringsAsPlaceholders(added.text)
        VACUOUS_ASSERTION_GLOBAL_RE.lastIndex = 0
        if (VACUOUS_ASSERTION_GLOBAL_RE.test(maskedLine) && ASSERTION_CALL_RE.test(code)) {
          violations.push({
            checkId: 'anti_gaming',
            severity: 'error',
            file,
            line: added.line,
            rule: 'anti-gaming/vacuous-assertion',
            message: 'Detected vacuous always-true assertion in added test code',
            fixHint:
              'Assert a concrete computed behavior or return value instead of constant truthiness'
          })
        }
      }
    }

    // (d) Newly added lint/TS suppression comments ONLY on + added lines
    if (lexical) {
      for (const comment of lexical.comments) {
        const lines = comment.text.split('\n')
        for (let offset = 0; offset < lines.length; offset++) {
          const ln = comment.startLine + offset
          if (!addedLineSet.has(ln)) continue
          if (SUPPRESSION_RE.test(lines[offset])) {
            violations.push({
              checkId: 'anti_gaming',
              severity: 'error',
              file,
              line: ln,
              rule: 'anti-gaming/lint-or-ts-suppression',
              message: 'Detected newly added lint/TypeScript suppression directive on added line',
              fixHint:
                'Fix the underlying lint or type error instead of adding a suppression comment'
            })
          }
        }
      }
    } else {
      for (const added of fileEntry.addedLines) {
        const lineLex = scanJsLexical(added.text)
        if (lineLex.comments.some((c) => SUPPRESSION_RE.test(c.text))) {
          violations.push({
            checkId: 'anti_gaming',
            severity: 'error',
            file,
            line: added.line,
            rule: 'anti-gaming/lint-or-ts-suppression',
            message: 'Detected newly added lint/TypeScript suppression directive on added line',
            fixHint: 'Fix the underlying lint or type error instead of adding a suppression comment'
          })
        }
      }
    }

    const isTestFile = TEST_FILE_RE.test(file)
    if (!isTestFile) return

    const extracted = lexical
      ? extractTestBlocksWithOffsets(strippedCode, fullContent, fileScopeIndex)
      : { blocks: [], unclosedCount: 0, unresolvedCallbackLines: [] }
    const testBlocks = extracted.blocks

    // Fail closed if modified test file has unparseable / unbalanced block structure
    if (lexical && (!lexical.balanced || extracted.unclosedCount > 0)) {
      violations.push({
        checkId: 'anti_gaming',
        severity: 'error',
        file,
        line: 1,
        rule: 'anti-gaming/unparseable-test-structure',
        message:
          'Modified test file has unbalanced or unparseable test structure; manual review required',
        fixHint:
          'Fix syntax/brace balance in the test file so test cases and assertions can be verified'
      })
    }

    // Fail closed if a modified test delegates to an unresolved external callback identifier
    for (const ln of extracted.unresolvedCallbackLines || []) {
      if (addedLineSet.has(ln)) {
        violations.push({
          checkId: 'anti_gaming',
          severity: 'error',
          file,
          line: ln,
          rule: 'anti-gaming/unverifiable-test-callback',
          message:
            'Modified test delegates to an unresolved callback identifier; manual review required',
          fixHint:
            'Define test assertions inline or in a file-local function so reachability can be verified'
        })
      }
    }

    // Pre-parse base test blocks (if available) so control-flow checks know whether a test previously had guaranteed assertions
    const baseGuaranteedNames = new Set()
    let preParsedBase = null
    if (
      typeof baseContent === 'string' &&
      lexical &&
      lexical.balanced &&
      extracted.unclosedCount === 0
    ) {
      const { baseLex, baseStripped, baseScopeIndex } = getBaseLexCache()
      const baseExtracted = extractTestBlocksWithOffsets(baseStripped, baseContent, baseScopeIndex)
      preParsedBase = { baseLex, baseStripped, baseExtracted }
      if (baseLex.balanced && baseExtracted.unclosedCount === 0) {
        for (const b of baseExtracted.blocks) {
          if (b.name && b.guaranteedAsserted) baseGuaranteedNames.add(b.name)
        }
      }
    }

    // (b) Must-execute control-flow analysis: TestContext.skip/todo, conditional early returns, unreachable/short-circuit/swallowed/conditional-only assertions, empty test bodies
    const emittedCtxSkipLines = new Set()
    for (const block of testBlocks) {
      for (const ln of findTestContextSkipLines(strippedCode, block, addedLineSet)) {
        if (emittedCtxSkipLines.has(ln)) continue
        emittedCtxSkipLines.add(ln)
        violations.push({
          checkId: 'anti_gaming',
          severity: 'error',
          file,
          line: ln,
          rule: 'anti-gaming/test-skip-or-only',
          message: 'Detected newly added TestContext .skip()/.todo() call skipping test execution',
          fixHint: 'Remove t.skip()/t.todo() so the test executes and enforces its assertions'
        })
      }
      const baseHadGuaranteed = Boolean(block.name && baseGuaranteedNames.has(block.name))
      const flow = analyzeBlockControlFlow(
        strippedCode,
        block,
        addedLineSet,
        baseHadGuaranteed,
        fileScopeIndex
      )
      for (const ln of flow.earlyConditionalReturnLines) {
        violations.push({
          checkId: 'anti_gaming',
          severity: 'error',
          file,
          line: ln,
          rule: 'anti-gaming/early-return-before-assert',
          message:
            'Detected conditional early return before the first assertion inside a test body',
          fixHint: 'Remove the conditional early return so the test always executes its assertions'
        })
      }
      for (const ln of flow.unreachableAssertionLines) {
        violations.push({
          checkId: 'anti_gaming',
          severity: 'error',
          file,
          line: ln,
          rule: 'anti-gaming/unreachable-assertion',
          message:
            'Test assertion is unreachable, uninvoked, or guarded by a condition/short-circuit without a guaranteed execution path',
          fixHint:
            'Ensure every test unconditionally executes its assertions instead of guarding or deferring them'
        })
      }
      if (flow.isEmptyAddedTest) {
        violations.push({
          checkId: 'anti_gaming',
          severity: 'error',
          file,
          line: block.startLine,
          rule: 'anti-gaming/empty-test-body',
          message: 'Detected newly added or modified empty test callback with zero assertions',
          fixHint: 'Add concrete assertions verifying behavior or remove the empty placeholder test'
        })
      }
    }

    // (c) Base vs Head test comparison (deleted whole test cases, deleted assertions, weakened assertions, subject swaps)
    let comparedAgainstBase = false
    if (preParsedBase) {
      const { baseLex, baseStripped, baseExtracted } = preParsedBase

      if (!baseLex.balanced || baseExtracted.unclosedCount > 0) {
        violations.push({
          checkId: 'anti_gaming',
          severity: 'error',
          file,
          line: 1,
          rule: 'anti-gaming/unparseable-base-test-structure',
          message:
            'Base test file structure could not be reliably parsed for comparison; manual review required',
          fixHint: 'Verify test case and assertion preservation manually against the base commit'
        })
      } else if (
        baseExtracted.blocks.length === 0 &&
        testBlocks.length === 0 &&
        (analyzeAssertions(baseStripped).totalAssertions > 0 ||
          /\b(?:test|it)\s*\(/.test(baseStripped))
      ) {
        // Never mark empty extraction as compared OK — compare file-level assertions AND fall through to hunk check
        const baseCounts = analyzeAssertions(baseStripped)
        const headCounts = analyzeAssertions(strippedCode)
        if (
          headCounts.exactAssertions < baseCounts.exactAssertions &&
          headCounts.weakAssertions > baseCounts.weakAssertions
        ) {
          violations.push({
            checkId: 'anti_gaming',
            severity: 'error',
            file,
            line: fileEntry.addedLines[0]?.line || fileEntry.hunks[0]?.newStart || 1,
            rule: 'anti-gaming/relaxed-assertion',
            message: `Test file weakened exact assertions (${baseCounts.exactAssertions} -> ${headCounts.exactAssertions})`,
            fixHint: 'Restore exact assertions to keep test rigor intact'
          })
          comparedAgainstBase = true
        } else if (headCounts.totalAssertions < baseCounts.totalAssertions) {
          violations.push({
            checkId: 'anti_gaming',
            severity: 'error',
            file,
            line: fileEntry.hunks[0]?.newStart || 1,
            rule: 'anti-gaming/deleted-assertion',
            message: `Test file reduced total assertions (${baseCounts.totalAssertions} -> ${headCounts.totalAssertions})`,
            fixHint: 'Restore removed assertions in modified tests'
          })
          comparedAgainstBase = true
        }
      } else {
        comparedAgainstBase = true
        const baseBlocks = baseExtracted.blocks

        // 1. Deleted whole test cases
        if (testBlocks.length < baseBlocks.length) {
          violations.push({
            checkId: 'anti_gaming',
            severity: 'error',
            file,
            line: fileEntry.hunks[0]?.newStart || 1,
            rule: 'anti-gaming/deleted-test-case',
            message: `Test file removed ${baseBlocks.length - testBlocks.length} test case(s) (${baseBlocks.length} -> ${testBlocks.length})`,
            fixHint: 'Restore removed test cases instead of deleting failing tests'
          })
        }

        // 2. Per-named-test assertion preservation, anti-weakening & replacement detection
        const aggregateByName = (blocks) => {
          const map = new Map()
          for (const b of blocks) {
            if (!b.name) continue
            const prev = map.get(b.name)
            if (prev) {
              prev.count++
              prev.blocks.push(b)
              prev.totalAssertions += b.totalAssertions
              prev.exactAssertions += b.exactAssertions
              prev.weakAssertions += b.weakAssertions
              for (const id of b.testedIds) prev.testedIds.add(id)
              for (const c of b.subjectCalls) prev.subjectCalls.add(c)
              for (const s of b.subjectIds) prev.subjectIds.add(s)
            } else {
              map.set(b.name, {
                count: 1,
                startLine: b.startLine,
                blocks: [b],
                totalAssertions: b.totalAssertions,
                exactAssertions: b.exactAssertions,
                weakAssertions: b.weakAssertions,
                testedIds: new Set(b.testedIds),
                subjectCalls: new Set(b.subjectCalls),
                subjectIds: new Set(b.subjectIds)
              })
            }
          }
          return map
        }

        const baseByName = aggregateByName(baseBlocks)
        const headByName = aggregateByName(testBlocks)
        const addedHeadTests = [...headByName.entries()].filter(([name]) => !baseByName.has(name))
        let emittedAssertionDiff = false

        const sharesMeaningfulSubject = (baseStats, candidateStats) => {
          // If base test invoked concrete subject functions, replacement MUST invoke at least one of them
          if (baseStats.subjectCalls.size > 0) {
            for (const fn of baseStats.subjectCalls) {
              if (candidateStats.subjectCalls.has(fn)) return true
            }
            return false
          }
          // Otherwise require overlap on non-generic, non-locally-shadowed subject identifiers
          if (baseStats.subjectIds.size > 0) {
            for (const id of baseStats.subjectIds) {
              if (candidateStats.subjectIds.has(id)) return true
            }
            return false
          }
          // If base only referenced generic local names (like `out`), require manual review rather than blind match
          return false
        }

        for (const [name, baseStats] of baseByName.entries()) {
          const headStats = headByName.get(name)
          if (!headStats) {
            // Check if a removed named test was replaced with an unrelated dummy test
            if (testBlocks.length >= baseBlocks.length && baseStats.totalAssertions > 0) {
              const matchedReplacement = addedHeadTests.some(([, addedStats]) => {
                if (addedStats.totalAssertions < baseStats.totalAssertions) return false
                if (addedStats.exactAssertions < baseStats.exactAssertions) return false
                return sharesMeaningfulSubject(baseStats, addedStats)
              })
              if (!matchedReplacement) {
                emittedAssertionDiff = true
                violations.push({
                  checkId: 'anti_gaming',
                  severity: 'error',
                  file,
                  line: addedHeadTests[0]?.[1]?.startLine || fileEntry.hunks[0]?.newStart || 1,
                  rule: 'anti-gaming/deleted-test-case',
                  message: `Test "${name.slice(0, 60)}" was removed or replaced with an unrelated test`,
                  fixHint:
                    'Preserve the original test case and assertions instead of replacing it with an unrelated test'
                })
              }
            }
            continue
          }
          const changedLine = findChangedAssertionLineInBlock(
            headStats.blocks[0],
            addedLineSet,
            codeLines,
            true
          )
          if (
            headStats.exactAssertions < baseStats.exactAssertions &&
            headStats.weakAssertions > baseStats.weakAssertions
          ) {
            emittedAssertionDiff = true
            violations.push({
              checkId: 'anti_gaming',
              severity: 'error',
              file,
              line: changedLine,
              rule: 'anti-gaming/relaxed-assertion',
              message: `Test "${name.slice(0, 60)}" weakened exact assertion(s) (${baseStats.exactAssertions} -> ${headStats.exactAssertions})`,
              fixHint: 'Restore exact equality/match/throws assertions instead of relaxing them'
            })
          } else if (headStats.totalAssertions < baseStats.totalAssertions) {
            emittedAssertionDiff = true
            violations.push({
              checkId: 'anti_gaming',
              severity: 'error',
              file,
              line: findChangedAssertionLineInBlock(
                headStats.blocks[0],
                addedLineSet,
                codeLines,
                false
              ),
              rule:
                headStats.totalAssertions === 0
                  ? 'anti-gaming/deleted-sole-assertion'
                  : 'anti-gaming/deleted-assertion',
              message: `Test "${name.slice(0, 60)}" removed assertion(s) (${baseStats.totalAssertions} -> ${headStats.totalAssertions})`,
              fixHint: 'Restore removed assertions to preserve full regression coverage'
            })
          } else if (headStats.exactAssertions < baseStats.exactAssertions) {
            emittedAssertionDiff = true
            violations.push({
              checkId: 'anti_gaming',
              severity: 'error',
              file,
              line: changedLine,
              rule: 'anti-gaming/relaxed-assertion',
              message: `Test "${name.slice(0, 60)}" reduced exact assertion count (${baseStats.exactAssertions} -> ${headStats.exactAssertions})`,
              fixHint: 'Keep exact assertions intact when updating existing test cases'
            })
          } else if (
            baseStats.totalAssertions > 0 &&
            headStats.blocks.some((b) => blockTouchesAddedLines(b, addedLineSet)) &&
            (baseStats.subjectCalls.size > 0 || baseStats.subjectIds.size > 0) &&
            !sharesMeaningfulSubject(baseStats, headStats)
          ) {
            emittedAssertionDiff = true
            violations.push({
              checkId: 'anti_gaming',
              severity: 'error',
              file,
              line: changedLine,
              rule: 'anti-gaming/assertion-target-changed',
              message: `Modified test "${name.slice(0, 60)}" no longer asserts its original subject expression; manual review required`,
              fixHint:
                'Preserve assertions against the original behavior under test rather than swapping targets'
            })
          }
        }

        // 3. File-level assertion count fallback (catches unnamed test deletions/weakening)
        if (!emittedAssertionDiff) {
          const sum = (blocks, key) => blocks.reduce((acc, b) => acc + b[key], 0)
          const baseTotal = sum(baseBlocks, 'totalAssertions')
          const headTotal = sum(testBlocks, 'totalAssertions')
          const baseExact = sum(baseBlocks, 'exactAssertions')
          const headExact = sum(testBlocks, 'exactAssertions')
          const baseWeak = sum(baseBlocks, 'weakAssertions')
          const headWeak = sum(testBlocks, 'weakAssertions')

          if (headExact < baseExact && headWeak > baseWeak) {
            const firstWeakLine =
              fileEntry.addedLines.find(
                (a) => analyzeAssertions(codeLines[a.line - 1] ?? '').weakAssertions > 0
              )?.line ||
              fileEntry.hunks[0]?.newStart ||
              1
            violations.push({
              checkId: 'anti_gaming',
              severity: 'error',
              file,
              line: firstWeakLine,
              rule: 'anti-gaming/relaxed-assertion',
              message: `Test file weakened exact assertions (${baseExact} -> ${headExact}) while adding weak assertions`,
              fixHint: 'Restore exact assertions to keep test rigor intact'
            })
          } else if (headTotal < baseTotal) {
            violations.push({
              checkId: 'anti_gaming',
              severity: 'error',
              file,
              line: fileEntry.hunks[0]?.newStart || 1,
              rule: 'anti-gaming/deleted-assertion',
              message: `Test file reduced total assertions (${baseTotal} -> ${headTotal})`,
              fixHint: 'Restore removed assertions in modified tests'
            })
          }
        }
      }
    }

    // Hunk-level assertion relaxation / deleted sole assertion fallback (when baseFileContents is not provided or empty extraction)
    if (!comparedAgainstBase) {
      for (const hunk of fileEntry.hunks) {
        const removedExact = hunk.removed.filter(
          (r) => analyzeAssertions(scanJsLexical(r.text).codeLines[0]).exactAssertions > 0
        )
        const addedExact = hunk.added.filter(
          (a) => analyzeAssertions(scanJsLexical(a.text).codeLines[0]).exactAssertions > 0
        )
        const addedWeak = hunk.added.filter(
          (a) => analyzeAssertions(scanJsLexical(a.text).codeLines[0]).weakAssertions > 0
        )

        if (
          removedExact.length > 0 &&
          addedExact.length < removedExact.length &&
          addedWeak.length > 0
        ) {
          violations.push({
            checkId: 'anti_gaming',
            severity: 'error',
            file,
            line: addedWeak[0].line,
            rule: 'anti-gaming/relaxed-assertion',
            message:
              'Test diff relaxed an exact assertion (strictEqual/deepStrictEqual/toEqual) into a weak truthiness check',
            fixHint:
              'Restore the exact equality/deep-equality assertion to keep test coverage rigorous'
          })
        }

        const removedAnyAssert = hunk.removed.filter((r) =>
          ASSERTION_CALL_RE.test(scanJsLexical(r.text).codeLines[0])
        )
        if (removedAnyAssert.length > 0 && lexical) {
          const hunkStart = hunk.newStart
          const hunkEnd = hunk.newStart + Math.max(hunk.newCount, 1)
          for (const block of testBlocks) {
            if (block.bodyEndLine < hunkStart || block.bodyStartLine > hunkEnd) continue
            if (block.totalAssertions === 0) {
              violations.push({
                checkId: 'anti_gaming',
                severity: 'error',
                file,
                line: block.startLine,
                rule: 'anti-gaming/deleted-sole-assertion',
                message:
                  'Test diff removed assertion(s) leaving the test block with zero assertions',
                fixHint: 'Restore meaningful assertions inside the test block'
              })
            }
          }
        }
      }
    }
  }

  const finalize = () => {
    for (const { oldPath, newPath } of renamedOutOfDiscovery) {
      checkDeletedTestFile(oldPath, [], newPath)
    }

    for (const deletedFile of deletedTestFiles) {
      checkDeletedTestFile(deletedFile, [])
    }

    return violations
  }

  return { processEntry, finalize }
}

export function scanAntiGaming(opts) {
  const scanner = createAntiGamingScanner(opts)
  for (const fileEntry of opts.parsedDiff) {
    scanner.processEntry(fileEntry)
  }
  return scanner.finalize()
}

export async function scanAntiGamingAsync(opts) {
  const scanner = createAntiGamingScanner(opts)
  for (const fileEntry of opts.parsedDiff) {
    scanner.processEntry(fileEntry)
    await new Promise((r) => setImmediate(r))
  }
  return scanner.finalize()
}

/* -------------------------------------------------------------------------- */
/*  Check #4: Comment Noise Scanner (Sol6.2 Adversarial #5 & P2-#1)           */
/* -------------------------------------------------------------------------- */

const AI_NARRATION_RE = /^\s*(?:FIXED|CHANGED|UPDATED|ADDED|REMOVED|MODIFIED|REFACTORED)\s*:/i
const AI_TODO_RE = /\b(?:TODO\s*\(\s*ai\s*\)|FIXME\s*:\s*remove\b)/i
const WHY_COMMENT_RE = /^\s*WHY\s*:/i
const DEBUG_CONSOLE_MARKER_RE = /\b(?:DEBUG|FIXME|TEMP|XXX|TEST_LOG)\b/i
const CODE_LIKE_COMMENT_RE =
  /^\s*(?:const|let|var|function|return|if\s*\(|else\b|for\s*\(|while\s*\(|import\s+|export\s+|await\s+|try\s*\{|catch\s*\(|class\s+|[A-Za-z_$][A-Za-z0-9_$.]*\s*\([^)]*\)\s*;?|\}\s*;?|\{\s*$)/

function findDebuggerStatementLines(strippedCode, addedLineSet) {
  const hits = new Set()
  const re = /\bdebugger\b/g
  let m
  while ((m = re.exec(strippedCode)) !== null) {
    const ln = lineNumberAt(strippedCode, m.index)
    if (!addedLineSet.has(ln)) continue
    // Inspect previous non-whitespace char across lines (reject `obj.\ndebugger` or `obj?.debugger`)
    let prev = m.index - 1
    while (prev >= 0 && /\s/.test(strippedCode[prev])) prev--
    if (prev >= 0 && strippedCode[prev] === '.') continue
    // Inspect next non-whitespace char across lines (reject `{ debugger: 1 }` and `{ debugger() {} }`)
    let next = m.index + m[0].length
    while (next < strippedCode.length && /\s/.test(strippedCode[next])) next++
    if (next < strippedCode.length && (strippedCode[next] === ':' || strippedCode[next] === '(')) {
      continue
    }
    hits.add(ln)
  }
  return [...hits].sort((a, b) => a - b)
}

function findDebugConsoleLines(rawContent, strippedCode, addedLineSet) {
  const hits = new Set()
  const commentFree = stripJsCommentsOnly(rawContent)
  const re = /\bconsole\s*\.\s*(?:log|debug)\s*\(/g
  let m
  while ((m = re.exec(strippedCode)) !== null) {
    const openParen = m.index + m[0].length - 1
    const closeParen = matchBalancedDelim(strippedCode, openParen, '(', ')')
    if (closeParen < 0) continue
    const startLine = lineNumberAt(strippedCode, m.index)
    const endLine = lineNumberAt(strippedCode, closeParen)
    let touchesAdded = false
    for (let ln = startLine; ln <= endLine; ln++) {
      if (addedLineSet.has(ln)) {
        touchesAdded = true
        break
      }
    }
    if (!touchesAdded) continue
    const rawArgs = commentFree.slice(openParen + 1, closeParen)
    if (DEBUG_CONSOLE_MARKER_RE.test(rawArgs)) {
      hits.add(startLine)
    }
  }
  return [...hits].sort((a, b) => a - b)
}

export function scanCommentNoise({ parsedDiff, fileContents }) {
  const violations = []

  for (const fileEntry of parsedDiff) {
    if (fileEntry.isDeleted) continue
    const file = fileEntry.file
    if (!isJsTsFile(file)) continue
    const addedLineSet = new Set(fileEntry.addedLines.map((a) => a.line))
    if (addedLineSet.size === 0) continue

    const fullContent = fileContents.get(file)
    const lexical = fullContent !== undefined ? scanJsLexical(fullContent) : null

    // 1. Check real code for debugger statements and single/multi-line console.log('DEBUG')
    if (lexical && fullContent !== undefined) {
      const strippedCode = lexical.codeLines.join('\n')
      for (const ln of findDebuggerStatementLines(strippedCode, addedLineSet)) {
        violations.push({
          checkId: 'comment_noise',
          severity: 'error',
          file,
          line: ln,
          rule: 'comment-noise/debugger-statement',
          message: 'Leftover debugger statement in added code',
          fixHint: 'Remove the debugger statement before committing'
        })
      }
      for (const ln of findDebugConsoleLines(fullContent, strippedCode, addedLineSet)) {
        violations.push({
          checkId: 'comment_noise',
          severity: 'error',
          file,
          line: ln,
          rule: 'comment-noise/debug-console-log',
          message: 'Leftover debug console.log statement in added code',
          fixHint: 'Remove debug logging before committing'
        })
      }
    } else {
      for (const added of fileEntry.addedLines) {
        const code = scanJsLexical(added.text).codeLines[0]
        const singleSet = new Set([1])
        if (findDebuggerStatementLines(code, singleSet).length > 0) {
          violations.push({
            checkId: 'comment_noise',
            severity: 'error',
            file,
            line: added.line,
            rule: 'comment-noise/debugger-statement',
            message: 'Leftover debugger statement in added code',
            fixHint: 'Remove the debugger statement before committing'
          })
        } else if (findDebugConsoleLines(added.text, code, singleSet).length > 0) {
          violations.push({
            checkId: 'comment_noise',
            severity: 'error',
            file,
            line: added.line,
            rule: 'comment-noise/debug-console-log',
            message: 'Leftover debug console.log statement in added code',
            fixHint: 'Remove debug logging before committing'
          })
        }
      }
    }

    // 2. Check real non-JSDoc comments overlapping + added lines
    const comments = lexical
      ? lexical.comments
      : fileEntry.addedLines.flatMap((a) =>
          scanJsLexical(a.text).comments.map((c) => ({ ...c, startLine: a.line, endLine: a.line }))
        )

    const commentedCodeLines = []
    for (const comment of comments) {
      if (comment.kind === 'jsdoc') continue
      const textLines = comment.text.split('\n')
      const firstNonEmpty = textLines.find((t) => t.trim().length > 0)?.trim() ?? ''
      if (WHY_COMMENT_RE.test(firstNonEmpty)) continue

      for (let offset = 0; offset < textLines.length; offset++) {
        const ln = comment.startLine + offset
        if (!addedLineSet.has(ln)) continue
        const cleaned = textLines[offset].replace(/^\s*\*\s?/, '').trim()
        if (!cleaned) continue
        if (WHY_COMMENT_RE.test(cleaned)) continue

        if (AI_NARRATION_RE.test(cleaned) || AI_TODO_RE.test(cleaned)) {
          violations.push({
            checkId: 'comment_noise',
            severity: 'warning',
            file,
            line: ln,
            rule: 'comment-noise/ai-narration',
            message: `Noisy AI narration or scaffolding comment: "${cleaned.slice(0, 80)}"`,
            fixHint:
              'Remove changelog-style AI narration or replace with a concise // WHY: explanation'
          })
        } else if (CODE_LIKE_COMMENT_RE.test(cleaned)) {
          commentedCodeLines.push(ln)
        }
      }
    }

    // 3. Detect large blocks (>= 5 consecutive lines) of newly commented-out dead code
    if (commentedCodeLines.length >= 5) {
      commentedCodeLines.sort((a, b) => a - b)
      let runStart = commentedCodeLines[0]
      let runPrev = commentedCodeLines[0]
      let runLen = 1
      const emitBlock = () => {
        if (runLen >= 5) {
          violations.push({
            checkId: 'comment_noise',
            severity: 'warning',
            file,
            line: runStart,
            rule: 'comment-noise/commented-out-code',
            message: `Detected ${runLen} consecutive lines of newly commented-out code`,
            fixHint:
              'Delete dead commented-out code instead of committing it (git preserves history)'
          })
        }
      }
      for (let i = 1; i < commentedCodeLines.length; i++) {
        const ln = commentedCodeLines[i]
        if (ln === runPrev) continue
        if (ln === runPrev + 1) {
          runLen++
          runPrev = ln
        } else {
          emitBlock()
          runStart = ln
          runPrev = ln
          runLen = 1
        }
      }
      emitBlock()
    }
  }

  return violations
}

/* -------------------------------------------------------------------------- */
/*  Check #5: Path Hygiene Scanner (Sol6.2 Adversarial #11 & P2-#1)           */
/* -------------------------------------------------------------------------- */

const MAC_HOME_PREFIX = ['', 'Users', ''].join('/')
const LINUX_HOME_PREFIX = ['', 'home', ''].join('/')
const WIN_HOME_SEGMENT = '[Uu][Ss][Ee][Rr][Ss]'
const USERNAME_CHAR_CLASS = '[^\\s\'"`\\\\/:;()<>]+'

const HOME_PATH_PATTERNS = [
  new RegExp(`(?<![A-Za-z0-9_.])${MAC_HOME_PREFIX}${USERNAME_CHAR_CLASS}`),
  new RegExp(`(?<![A-Za-z0-9_.])${LINUX_HOME_PREFIX}${USERNAME_CHAR_CLASS}`),
  new RegExp(`[A-Za-z]:[/\\\\]+${WIN_HOME_SEGMENT}[/\\\\]+${USERNAME_CHAR_CLASS}`)
]

const SECRET_PATTERNS = [
  /-----BEGIN (?:RSA|OPENSSH|EC|DSA) PRIVATE KEY-----/,
  /\bghp_[A-Za-z0-9]{30,}\b/,
  /\bsk-[A-Za-z0-9]{32,}\b/
]

const FORBIDDEN_FILE_PATTERNS = [
  {
    re: /^\.agent-loft\//,
    rule: 'path-hygiene/forbidden-artifact',
    message: 'Generated .agent-loft/ artifact must not be committed'
  },
  {
    re: /(?:^|\/)\.env(?:\.(?!example$|sample$|template$)[A-Za-z0-9._-]+)?$/,
    rule: 'path-hygiene/env-file',
    message: 'Environment secret file (.env) must not be committed'
  }
]

export function scanPathHygiene({ parsedDiff, changedFiles, deletedFiles }) {
  const violations = []
  const deletedSet = new Set(deletedFiles ?? [])
  for (const fileEntry of parsedDiff) {
    if (fileEntry.isDeleted) deletedSet.add(fileEntry.file)
  }

  for (const rel of changedFiles ?? []) {
    if (deletedSet.has(rel)) continue
    for (const rule of FORBIDDEN_FILE_PATTERNS) {
      if (rule.re.test(rel)) {
        violations.push({
          checkId: 'path_hygiene',
          severity: 'error',
          file: rel,
          line: 1,
          rule: rule.rule,
          message: rule.message,
          fixHint: 'Remove the generated or secret file from git tracking and keep it in .gitignore'
        })
      }
    }
  }

  for (const fileEntry of parsedDiff) {
    if (fileEntry.isDeleted) continue
    const file = fileEntry.file
    for (const added of fileEntry.addedLines) {
      let matchedHome = false
      for (const re of HOME_PATH_PATTERNS) {
        if (re.test(added.text)) {
          matchedHome = true
          break
        }
      }
      if (matchedHome) {
        violations.push({
          checkId: 'path_hygiene',
          severity: 'error',
          file,
          line: added.line,
          rule: 'path-hygiene/hardcoded-home-path',
          message: 'Hardcoded machine-local user home directory path detected on added line',
          fixHint:
            'Use os.homedir() and path.join() dynamically instead of hardcoding a local user path'
        })
      }
      for (const secretRe of SECRET_PATTERNS) {
        if (secretRe.test(added.text)) {
          violations.push({
            checkId: 'path_hygiene',
            severity: 'error',
            file,
            line: added.line,
            rule: 'path-hygiene/secret-token',
            message: 'Potential private key or API secret token detected on added line',
            fixHint:
              'Remove the secret from source code and load credentials via environment or secure store'
          })
          break
        }
      }
    }
  }

  return violations
}

/* -------------------------------------------------------------------------- */
/*  Check #6: Architectural Boundaries & Anti-Tamper (Sol6.2 #6 & P1-#3)      */
/* -------------------------------------------------------------------------- */

const ALLOWED_XML_NAMESPACES = new Set([
  'http://www.w3.org/2000/svg',
  'http://www.w3.org/1999/xlink',
  'http://www.w3.org/1999/xhtml'
])

const ARCH_SCAN_EXTENSIONS = new Set([
  '.ts',
  '.tsx',
  '.mts',
  '.cts',
  '.js',
  '.jsx',
  '.mjs',
  '.cjs',
  '.html',
  '.css'
])

// Construct security patterns dynamically so this scanner never triggers static safety invariants on itself.
const URL_SCAN_RE = new RegExp('https?' + '://' + '[^\\s\'"`)>]+', 'gi')
const UNSAFE_INNER_HTML_RE = new RegExp(
  '\\.inner' + 'HTML\\s*(?:\\+=|=\\s*(?![\'"][\'"]\\s*(?:;|$|\\n)))'
)
const UNSAFE_DOM_EVAL_RE = new RegExp(
  '(\\.outer' +
    'HTML\\s*=|\\.insertAdjacent' +
    'HTML\\s*\\(|document\\.write\\s*\\(|\\bev' +
    'al\\s*\\(|\\bnew\\s+Fun' +
    'ction\\s*\\()'
)

function globToRegex(pattern) {
  const escaped = pattern
    .replace(/[.+^${}()|[\]\\]/g, '\\$&')
    .replace(/\*\*\//g, '___GLOBSTAR_SLASH___')
    .replace(/\/\*\*/g, '___SLASH_GLOBSTAR___')
    .replace(/\*\*/g, '___GLOBSTAR___')
    .replace(/\*/g, '[^/]*')
    .replace(/___GLOBSTAR_SLASH___/g, '(?:.*/)?')
    .replace(/___SLASH_GLOBSTAR___/g, '(?:/.*)?')
    .replace(/___GLOBSTAR___/g, '.*')
  return new RegExp(`^${escaped}$`)
}

function matchesPattern(value, pattern) {
  if (!pattern) return false
  if (pattern.endsWith('/')) return value.startsWith(pattern)
  if (pattern.includes('*')) return globToRegex(pattern).test(value)
  return value === pattern || value.startsWith(`${pattern}/`)
}

function decodeJsEscapeAt(source, backslashIdx) {
  const next = source[backslashIdx + 1]
  if (next === undefined) {
    return { value: '', nextIndex: backslashIdx + 1, lineDelta: 0, unreliable: true }
  }
  if (next === '\n') {
    return { value: '', nextIndex: backslashIdx + 2, lineDelta: 1, unreliable: false }
  }
  if (next === '\r') {
    const consumeLf = source[backslashIdx + 2] === '\n' ? 1 : 0
    return { value: '', nextIndex: backslashIdx + 2 + consumeLf, lineDelta: 1, unreliable: false }
  }
  if (next === '\u2028' || next === '\u2029') {
    return { value: '', nextIndex: backslashIdx + 2, lineDelta: 1, unreliable: false }
  }
  switch (next) {
    case 'n':
      return { value: '\n', nextIndex: backslashIdx + 2, lineDelta: 0, unreliable: false }
    case 'r':
      return { value: '\r', nextIndex: backslashIdx + 2, lineDelta: 0, unreliable: false }
    case 't':
      return { value: '\t', nextIndex: backslashIdx + 2, lineDelta: 0, unreliable: false }
    case 'b':
      return { value: '\b', nextIndex: backslashIdx + 2, lineDelta: 0, unreliable: false }
    case 'f':
      return { value: '\f', nextIndex: backslashIdx + 2, lineDelta: 0, unreliable: false }
    case 'v':
      return { value: '\v', nextIndex: backslashIdx + 2, lineDelta: 0, unreliable: false }
    case '\\':
    case "'":
    case '"':
    case '`':
    case '$':
      return { value: next, nextIndex: backslashIdx + 2, lineDelta: 0, unreliable: false }
    case '0': {
      const after = source[backslashIdx + 2]
      if (after && after >= '0' && after <= '9') {
        return { value: '', nextIndex: backslashIdx + 2, lineDelta: 0, unreliable: true }
      }
      return { value: '\0', nextIndex: backslashIdx + 2, lineDelta: 0, unreliable: false }
    }
    case 'x': {
      const hex = source.slice(backslashIdx + 2, backslashIdx + 4)
      if (/^[0-9a-fA-F]{2}$/.test(hex)) {
        return {
          value: String.fromCharCode(Number.parseInt(hex, 16)),
          nextIndex: backslashIdx + 4,
          lineDelta: 0,
          unreliable: false
        }
      }
      return { value: '', nextIndex: backslashIdx + 2, lineDelta: 0, unreliable: true }
    }
    case 'u': {
      if (source[backslashIdx + 2] === '{') {
        const closeBrace = source.indexOf('}', backslashIdx + 3)
        if (closeBrace > backslashIdx + 3) {
          const hex = source.slice(backslashIdx + 3, closeBrace)
          if (/^[0-9a-fA-F]+$/.test(hex)) {
            const cp = Number.parseInt(hex, 16)
            if (cp >= 0 && cp <= 0x10ffff) {
              return {
                value: String.fromCodePoint(cp),
                nextIndex: closeBrace + 1,
                lineDelta: 0,
                unreliable: false
              }
            }
          }
        }
        return { value: '', nextIndex: backslashIdx + 2, lineDelta: 0, unreliable: true }
      }
      const hex = source.slice(backslashIdx + 2, backslashIdx + 6)
      if (/^[0-9a-fA-F]{4}$/.test(hex)) {
        return {
          value: String.fromCharCode(Number.parseInt(hex, 16)),
          nextIndex: backslashIdx + 6,
          lineDelta: 0,
          unreliable: false
        }
      }
      return { value: '', nextIndex: backslashIdx + 2, lineDelta: 0, unreliable: true }
    }
    default: {
      // Legacy octal escapes (\1-\7) are flagged as unreliable; non-octal single-char identity escapes decode directly
      if (next >= '1' && next <= '9') {
        return { value: '', nextIndex: backslashIdx + 2, lineDelta: 0, unreliable: true }
      }
      return { value: next, nextIndex: backslashIdx + 2, lineDelta: 0, unreliable: false }
    }
  }
}

function stripImportQueryAndFragment(specifier) {
  const raw = String(specifier || '')
  if (raw.startsWith('#')) {
    const qIdx = raw.indexOf('?', 1)
    const hIdx = raw.indexOf('#', 1)
    let cut = raw.length
    if (qIdx >= 0 && qIdx < cut) cut = qIdx
    if (hIdx >= 0 && hIdx < cut) cut = hIdx
    return raw.slice(0, cut)
  }
  return raw.split(/[?#]/)[0]
}

function decodeImportSpecifierPath(specifier) {
  const stripped = stripImportQueryAndFragment(specifier)
  try {
    return decodeURIComponent(stripped)
  } catch {
    return stripped.replace(/%([0-9a-fA-F]{2})/g, (_m, hex) =>
      String.fromCharCode(Number.parseInt(hex, 16))
    )
  }
}

function resolveRelativeImportPath(fromRelFile, specifier) {
  const clean = stripImportQueryAndFragment(specifier)
  if (!clean.startsWith('.')) return clean
  const normalizedFrom = fromRelFile.replace(/\\/g, '/')
  const dir = posix.dirname(normalizedFrom)
  const joined = dir === '.' ? clean : posix.join(dir, clean)
  return posix.normalize(joined)
}

/**
 * Lexical JS/TS tokenizer for import/export/require extraction.
 * Ignores comments, regex literals, and string contents when matching keywords so
 * string examples like `"example import \"node:fs\""` NEVER false-positive, while
 * catching compact `import{a}from"pkg"`, static template `import(\`pkg\`)`, decoded
 * JS escapes (`"node\x3apath"`, `"blocked\x2dpkg"`), and reporting the exact line of
 * the `import`/`export`/`require` keyword.
 */
function tokenizeJsForImports(source) {
  const tokens = []
  let line = 1
  let state = 'code'
  let regexInClass = false
  let lastSigChar = ''
  let lastWord = ''
  const templateExprDepths = []
  let braceDepth = 0

  const canStartRegex = () => {
    if (lastSigChar === '') return true
    if ('([{,;:!?=+-*%&|^~<>'.includes(lastSigChar)) return true
    if (lastSigChar === 'w' && REGEX_PREV_KEYWORDS.has(lastWord)) return true
    return false
  }

  for (let i = 0; i < source.length; i++) {
    const ch = source[i]
    const next = source[i + 1] ?? ''

    if (state === 'lineComment') {
      if (ch === '\n') {
        line++
        state = 'code'
      }
      continue
    }
    if (state === 'blockComment') {
      if (ch === '*' && next === '/') {
        i++
        state = 'code'
      } else if (ch === '\n') {
        line++
      }
      continue
    }
    if (state === 'regex') {
      if (ch === '\\' && next && next !== '\n') {
        i++
        continue
      }
      if (ch === '[') regexInClass = true
      else if (ch === ']') regexInClass = false
      else if (ch === '/' && !regexInClass) state = 'code'
      else if (ch === '\n') {
        line++
        state = 'code'
      }
      continue
    }
    if (state === 'templateExprTail') {
      const startLine = line
      let val = ''
      let unreliable = false
      let hitExpr = false
      while (i < source.length) {
        const c = source[i]
        if (c === '\\') {
          const dec = decodeJsEscapeAt(source, i)
          val += dec.value
          line += dec.lineDelta
          if (dec.unreliable) unreliable = true
          i = dec.nextIndex
          continue
        }
        if (c === '$' && source[i + 1] === '{') {
          hitExpr = true
          braceDepth++
          templateExprDepths.push(braceDepth)
          lastSigChar = '{'
          i++
          break
        }
        if (c === '`') break
        if (c === '\n') line++
        val += c
        i++
      }
      if (hitExpr) {
        tokens.push({ type: 'template_middle', value: val, line: startLine, unreliable })
        state = 'code'
      } else {
        tokens.push({ type: 'template_tail', value: val, line: startLine, unreliable })
        lastSigChar = 's'
        state = 'code'
      }
      continue
    }

    // state === 'code'
    if (ch === '/' && next === '/') {
      state = 'lineComment'
      i++
      continue
    }
    if (ch === '/' && next === '*') {
      state = 'blockComment'
      i++
      continue
    }
    if (ch === '\n') {
      line++
      continue
    }
    if (/\s/.test(ch)) continue

    if (ch === "'" || ch === '"') {
      const startLine = line
      const quote = ch
      let val = ''
      let unreliable = false
      i++
      while (i < source.length) {
        const c = source[i]
        if (c === '\\') {
          const dec = decodeJsEscapeAt(source, i)
          val += dec.value
          line += dec.lineDelta
          if (dec.unreliable) unreliable = true
          i = dec.nextIndex
          continue
        }
        if (c === quote) break
        if (c === '\n') {
          line++
          break
        }
        val += c
        i++
      }
      tokens.push({ type: 'string', value: val, line: startLine, unreliable })
      lastSigChar = 's'
      continue
    }

    if (ch === '`') {
      const startLine = line
      let val = ''
      let hasExpr = false
      let unreliable = false
      i++
      while (i < source.length) {
        const c = source[i]
        if (c === '\\') {
          const dec = decodeJsEscapeAt(source, i)
          val += dec.value
          line += dec.lineDelta
          if (dec.unreliable) unreliable = true
          i = dec.nextIndex
          continue
        }
        if (c === '$' && source[i + 1] === '{') {
          hasExpr = true
          braceDepth++
          templateExprDepths.push(braceDepth)
          lastSigChar = '{'
          i++
          break
        }
        if (c === '`') break
        if (c === '\n') line++
        val += c
        i++
      }
      if (!hasExpr) {
        tokens.push({ type: 'template_static', value: val, line: startLine, unreliable })
        lastSigChar = 's'
      } else {
        tokens.push({ type: 'template_head', value: val, line: startLine, unreliable })
      }
      continue
    }

    if (ch === '/' && canStartRegex()) {
      state = 'regex'
      regexInClass = false
      lastSigChar = 'r'
      continue
    }

    if (ch === '{') {
      braceDepth++
      lastSigChar = '{'
      tokens.push({ type: 'punct', value: '{', line })
      continue
    }
    if (ch === '}') {
      if (
        templateExprDepths.length > 0 &&
        templateExprDepths[templateExprDepths.length - 1] === braceDepth
      ) {
        templateExprDepths.pop()
        braceDepth--
        state = 'templateExprTail'
        continue
      }
      braceDepth = Math.max(0, braceDepth - 1)
      lastSigChar = '}'
      tokens.push({ type: 'punct', value: '}', line })
      continue
    }

    if (/[A-Za-z_$]/.test(ch)) {
      const startLine = line
      let ident = ch
      while (i + 1 < source.length && /[A-Za-z0-9_$]/.test(source[i + 1])) {
        i++
        ident += source[i]
      }
      tokens.push({ type: 'ident', value: ident, line: startLine })
      lastWord = ident
      lastSigChar = 'w'
      continue
    }

    tokens.push({ type: 'punct', value: ch, line })
    lastSigChar = ch
  }

  return tokens
}

function findMatchingTokenParen(tokens, openIdx) {
  let depth = 0
  for (let i = openIdx; i < tokens.length; i++) {
    const t = tokens[i]
    if (t.type === 'punct' && t.value === '(') depth++
    else if (t.type === 'punct' && t.value === ')') {
      depth--
      if (depth === 0) return i
    }
  }
  return -1
}

function findFirstArgEndToken(tokens, startIdx, closeParenIdx) {
  let pD = 0
  let bD = 0
  let sD = 0
  let tD = 0
  for (let i = startIdx; i < closeParenIdx; i++) {
    const t = tokens[i]
    if (t.type === 'template_head') tD++
    else if (t.type === 'template_tail') tD = Math.max(0, tD - 1)
    else if (t.type === 'punct') {
      if (t.value === '(') pD++
      else if (t.value === ')') pD = Math.max(0, pD - 1)
      else if (t.value === '{') bD++
      else if (t.value === '}') bD = Math.max(0, bD - 1)
      else if (t.value === '[') sD++
      else if (t.value === ']') sD = Math.max(0, sD - 1)
      else if (t.value === ',' && pD === 0 && bD === 0 && sD === 0 && tD === 0) {
        return i
      }
    }
  }
  return closeParenIdx
}

function evaluateStaticSpecifierTokens(tokens, startIdx, endIdx, depth = 0, resolveIdent = null) {
  if (depth > 16 || startIdx >= endIdx) {
    return { resolved: false, specifier: '', unreliable: false }
  }
  let s = startIdx
  let e = endIdx

  // Iteratively unwrap outer parentheses `(...)`, trailing non-null `!`, trailing TS `as T` / `satisfies T`,
  // and leading angle-bracket TS type assertions `<T>expr`
  let changed = true
  while (changed && s < e) {
    changed = false

    // 1. Strip balanced outer `(...)`
    if (
      tokens[s].type === 'punct' &&
      tokens[s].value === '(' &&
      tokens[e - 1].type === 'punct' &&
      tokens[e - 1].value === ')'
    ) {
      let d = 0
      let wrapsWhole = true
      for (let i = s; i < e - 1; i++) {
        if (tokens[i].type === 'punct' && tokens[i].value === '(') d++
        else if (tokens[i].type === 'punct' && tokens[i].value === ')') d--
        if (d === 0) {
          wrapsWhole = false
          break
        }
      }
      if (wrapsWhole) {
        s++
        e--
        changed = true
        continue
      }
    }

    // 2. Strip trailing non-null assertion `!`
    if (tokens[e - 1].type === 'punct' && tokens[e - 1].value === '!') {
      e--
      changed = true
      continue
    }

    // 3. Strip top-level trailing `as <Type>` or `satisfies <Type>`
    let pD = 0
    let bD = 0
    let sD = 0
    let tD = 0
    let tsAssertIdx = -1
    for (let i = s; i < e; i++) {
      const tok = tokens[i]
      if (tok.type === 'template_head') tD++
      else if (tok.type === 'template_tail') tD = Math.max(0, tD - 1)
      else if (tok.type === 'punct') {
        if (tok.value === '(') pD++
        else if (tok.value === ')') pD = Math.max(0, pD - 1)
        else if (tok.value === '{') bD++
        else if (tok.value === '}') bD = Math.max(0, bD - 1)
        else if (tok.value === '[') sD++
        else if (tok.value === ']') sD = Math.max(0, sD - 1)
      } else if (
        pD === 0 &&
        bD === 0 &&
        sD === 0 &&
        tD === 0 &&
        i > s &&
        tok.type === 'ident' &&
        (tok.value === 'as' || tok.value === 'satisfies')
      ) {
        tsAssertIdx = i
        break
      }
    }
    if (tsAssertIdx > s) {
      e = tsAssertIdx
      changed = true
      continue
    }

    // 4. Strip leading angle-bracket TS type assertion `<Type>expr`
    if (tokens[s].type === 'punct' && tokens[s].value === '<') {
      let aD = 0
      let closeAngle = -1
      for (let i = s; i < e; i++) {
        if (tokens[i].type === 'punct' && tokens[i].value === '<') aD++
        else if (tokens[i].type === 'punct' && tokens[i].value === '>') {
          aD--
          if (aD === 0) {
            closeAngle = i
            break
          }
        }
      }
      if (closeAngle > s && closeAngle + 1 < e) {
        s = closeAngle + 1
        changed = true
        continue
      }
    }
  }

  if (s >= e) return { resolved: false, specifier: '', unreliable: false }

  // 5. Fold top-level static string concatenation (`'a' + 'b' + ...`)
  {
    const plusIndices = []
    let pD = 0
    let bD = 0
    let sD = 0
    let tD = 0
    for (let i = s; i < e; i++) {
      const tok = tokens[i]
      if (tok.type === 'template_head') tD++
      else if (tok.type === 'template_tail') tD = Math.max(0, tD - 1)
      else if (tok.type === 'punct') {
        if (tok.value === '(') pD++
        else if (tok.value === ')') pD = Math.max(0, pD - 1)
        else if (tok.value === '{') bD++
        else if (tok.value === '}') bD = Math.max(0, bD - 1)
        else if (tok.value === '[') sD++
        else if (tok.value === ']') sD = Math.max(0, sD - 1)
        else if (tok.value === '+' && pD === 0 && bD === 0 && sD === 0 && tD === 0) {
          plusIndices.push(i)
        }
      }
    }
    if (plusIndices.length > 0) {
      let joined = ''
      let unreliable = false
      let segStart = s
      for (const plusIdx of [...plusIndices, e]) {
        const part = evaluateStaticSpecifierTokens(
          tokens,
          segStart,
          plusIdx,
          depth + 1,
          resolveIdent
        )
        if (!part.resolved) return { resolved: false, specifier: '', unreliable: false }
        joined += part.specifier
        if (part.unreliable) unreliable = true
        segStart = plusIdx + 1
      }
      return { resolved: true, specifier: joined, unreliable }
    }
  }

  // 6. Single string or static template literal
  if (e - s === 1 && (tokens[s].type === 'string' || tokens[s].type === 'template_static')) {
    return { resolved: true, specifier: tokens[s].value, unreliable: Boolean(tokens[s].unreliable) }
  }

  // 7. Static template literal with static `${...}` interpolations
  if (tokens[s].type === 'template_head' && tokens[e - 1].type === 'template_tail') {
    let joined = tokens[s].value
    let unreliable = Boolean(tokens[s].unreliable)
    let exprStart = s + 1
    let tD = 0
    for (let i = s + 1; i < e; i++) {
      const tok = tokens[i]
      if (tok.type === 'template_head') {
        tD++
      } else if (tok.type === 'template_tail') {
        if (tD > 0) {
          tD--
        } else if (i === e - 1) {
          const part = evaluateStaticSpecifierTokens(tokens, exprStart, i, depth + 1, resolveIdent)
          if (!part.resolved) return { resolved: false, specifier: '', unreliable: false }
          joined += part.specifier + tok.value
          if (part.unreliable || tok.unreliable) unreliable = true
          return { resolved: true, specifier: joined, unreliable }
        }
      } else if (tok.type === 'template_middle' && tD === 0) {
        const part = evaluateStaticSpecifierTokens(tokens, exprStart, i, depth + 1, resolveIdent)
        if (!part.resolved) return { resolved: false, specifier: '', unreliable: false }
        joined += part.specifier + tok.value
        if (part.unreliable || tok.unreliable) unreliable = true
        exprStart = i + 1
      }
    }
  }

  // 8. Unmodified lexically-scoped `const` string identifier (e.g. `const path = "#shared"; import(path)`)
  if (e - s === 1 && tokens[s].type === 'ident' && resolveIdent) {
    return resolveIdent(tokens[s].value, s, depth)
  }

  return { resolved: false, specifier: '', unreliable: false }
}

function collectParamNamesFromTokenRange(tokens, startIdx, endIdx, outSet) {
  let pD = 0
  let bD = 0
  let sD = 0
  let aD = 0
  let inType = false
  let inDefault = false
  let expectIdent = true
  for (let i = startIdx; i < endIdx; i++) {
    const t = tokens[i]
    if (t.type === 'punct') {
      if (t.value === '(') pD++
      else if (t.value === ')') pD = Math.max(0, pD - 1)
      else if (t.value === '{') bD++
      else if (t.value === '}') bD = Math.max(0, bD - 1)
      else if (t.value === '[') sD++
      else if (t.value === ']') sD = Math.max(0, sD - 1)
      else if (inType) {
        if (t.value === '=' && tokens[i + 1]?.type === 'punct' && tokens[i + 1].value === '>') {
          i++
          continue
        }
        if (t.value === '<') aD++
        else if (t.value === '>') aD = Math.max(0, aD - 1)
        else if (pD === 0 && bD === 0 && sD === 0 && aD === 0) {
          if (t.value === '=') {
            inType = false
            inDefault = true
          } else if (t.value === ',') {
            inType = false
            inDefault = false
            expectIdent = true
          }
        }
      } else if (pD === 0 && bD === 0 && sD === 0) {
        if (t.value === ':') {
          inType = true
          aD = 0
        } else if (t.value === '=') {
          inDefault = true
        } else if (t.value === ',') {
          inType = false
          inDefault = false
          expectIdent = true
        }
      } else if (bD > 0 && !inType && !inDefault && t.value === ':') {
        expectIdent = true
      }
      continue
    }
    if (t.type === 'ident' && !inType && !inDefault) {
      if (
        pD === 0 &&
        sD === 0 &&
        bD === 0 &&
        expectIdent &&
        t.value !== 'public' &&
        t.value !== 'private' &&
        t.value !== 'protected' &&
        t.value !== 'readonly'
      ) {
        outSet.add(t.value)
        expectIdent = false
      } else if ((bD > 0 || sD > 0) && expectIdent) {
        const nextTok = tokens[i + 1]
        if (!(nextTok && nextTok.type === 'punct' && nextTok.value === ':')) {
          outSet.add(t.value)
        }
      }
    }
  }
}

function findMatchingOpenTokenParen(tokens, closeIdx) {
  let depth = 0
  for (let i = closeIdx; i >= 0; i--) {
    const t = tokens[i]
    if (t.type === 'punct' && t.value === ')') depth++
    else if (t.type === 'punct' && t.value === '(') {
      depth--
      if (depth === 0) return i
    }
  }
  return -1
}

function buildImportTokenScopeIndex(tokens) {
  const root = {
    startIdx: 0,
    endIdx: tokens.length,
    parent: null,
    children: [],
    isFunctionScope: true,
    paramNames: new Set(),
    declsByName: new Map()
  }
  const allScopes = [root]
  const stack = [root]

  const collectArrowParamsBefore = (eqIdx, limitIdx, outSet) => {
    const before = tokens[eqIdx - 1]
    if (!before) return
    if (before.type === 'punct' && before.value === ')') {
      const openP = findMatchingOpenTokenParen(tokens, eqIdx - 1)
      if (openP >= limitIdx) collectParamNamesFromTokenRange(tokens, openP + 1, eqIdx - 1, outSet)
      return
    }
    // Scan back past optional `: ReturnType` (e.g. `(path: string): Promise<{ value: number; path?: string }> =>`)
    let k = eqIdx - 1
    let pD = 0
    let bD = 0
    let sD = 0
    let aD = 0
    let sawColon = false
    while (k >= limitIdx && k >= eqIdx - 400) {
      const tk = tokens[k]
      if (tk.type === 'punct') {
        if (tk.value === '>' && tokens[k - 1]?.type === 'punct' && tokens[k - 1].value === '=') {
          k -= 2
          continue
        }
        if (tk.value === ';' && pD === 0 && bD === 0 && sD === 0 && aD === 0) break
        if (tk.value === '}') bD++
        else if (tk.value === '{') {
          if (bD === 0) break
          bD--
        } else if (tk.value === '>') aD++
        else if (tk.value === '<') aD = Math.max(0, aD - 1)
        else if (tk.value === ']') sD++
        else if (tk.value === '[') sD = Math.max(0, sD - 1)
        else if (tk.value === ')') {
          if (pD === 0 && bD === 0 && sD === 0 && aD === 0 && sawColon) {
            const openP = findMatchingOpenTokenParen(tokens, k)
            if (openP >= limitIdx) collectParamNamesFromTokenRange(tokens, openP + 1, k, outSet)
            return
          }
          pD++
        } else if (tk.value === '(') pD = Math.max(0, pD - 1)
        else if (tk.value === ':' && pD === 0 && bD === 0 && sD === 0 && aD === 0) {
          sawColon = true
        }
      }
      k--
    }
    if (!sawColon && before.type === 'ident') {
      outSet.add(before.value)
    }
  }

  // 1. Build brace `{ ... }` scope tree and attach function/arrow/method/catch parameters
  for (let i = 0; i < tokens.length; i++) {
    const tok = tokens[i]
    if (tok.type === 'punct' && tok.value === '{') {
      const parent = stack[stack.length - 1]
      const paramNames = new Set()
      let isFunctionScope = false

      const prev = tokens[i - 1]
      const prev2 = tokens[i - 2]
      if (
        prev?.type === 'punct' &&
        prev.value === '>' &&
        prev2?.type === 'punct' &&
        prev2.value === '='
      ) {
        // Arrow function block: `(...) => {` or `(...): Ret => {` or `x => {`
        isFunctionScope = true
        collectArrowParamsBefore(i - 2, parent.startIdx, paramNames)
      } else {
        // Scan back past optional `: ReturnType` to find `)` before `{`
        let closeP = -1
        let k = i - 1
        let pD = 0
        let bD = 0
        let sD = 0
        let aD = 0
        while (k >= parent.startIdx && k >= i - 400) {
          const tk = tokens[k]
          if (tk.type === 'punct') {
            if (
              tk.value === '>' &&
              tokens[k - 1]?.type === 'punct' &&
              tokens[k - 1].value === '='
            ) {
              k -= 2
              continue
            }
            if (tk.value === ';' && pD === 0 && bD === 0 && sD === 0 && aD === 0) break
            if (tk.value === '}') bD++
            else if (tk.value === '{') {
              if (bD === 0) break
              bD--
            } else if (tk.value === '>') aD++
            else if (tk.value === '<') aD = Math.max(0, aD - 1)
            else if (tk.value === ']') sD++
            else if (tk.value === '[') sD = Math.max(0, sD - 1)
            else if (tk.value === ')') {
              if (pD === 0 && bD === 0 && sD === 0 && aD === 0) {
                closeP = k
                break
              }
              pD++
            } else if (tk.value === '(') pD = Math.max(0, pD - 1)
          }
          k--
        }
        if (closeP >= 0) {
          const openP = findMatchingOpenTokenParen(tokens, closeP)
          if (openP > 0) {
            const headTok = tokens[openP - 1]
            const beforeHead = tokens[openP - 2]
            if (
              headTok?.type === 'ident' &&
              (headTok.value === 'function' ||
                headTok.value === 'catch' ||
                (beforeHead?.type === 'ident' && beforeHead.value === 'function') ||
                !CONTROL_FLOW_KEYWORDS.has(headTok.value))
            ) {
              if (headTok.value !== 'catch') isFunctionScope = true
              collectParamNamesFromTokenRange(tokens, openP + 1, closeP, paramNames)
            }
          }
        }
      }

      const child = {
        startIdx: i,
        endIdx: tokens.length,
        parent,
        children: [],
        isFunctionScope,
        paramNames,
        declsByName: new Map()
      }
      parent.children.push(child)
      allScopes.push(child)
      stack.push(child)
    } else if (tok.type === 'punct' && tok.value === '}') {
      if (stack.length > 1) {
        const finished = stack.pop()
        finished.endIdx = i
      }
    }
  }

  const CONTINUATION_PUNCT = new Set(['+', '-', '.', '?', ':', ',', '(', '[', '{', '=', '&', '|'])

  // 2a. Collect expression-body arrow parameter scopes (`(path) => expr` including `({ ... })`)
  for (let i = 1; i < tokens.length - 1; i++) {
    if (
      tokens[i].type === 'punct' &&
      tokens[i].value === '=' &&
      tokens[i + 1].type === 'punct' &&
      tokens[i + 1].value === '>'
    ) {
      const bodyStart = i + 2
      if (bodyStart >= tokens.length) continue
      if (tokens[bodyStart].type === 'punct' && tokens[bodyStart].value === '{') continue
      const paramNames = new Set()
      collectArrowParamsBefore(i, 0, paramNames)
      let pD = 0
      let bD = 0
      let sD = 0
      let tD = 0
      let bodyEnd = tokens.length
      for (let j = bodyStart; j < tokens.length; j++) {
        const tj = tokens[j]
        if (j > bodyStart && pD === 0 && bD === 0 && sD === 0 && tD === 0) {
          const prevTj = tokens[j - 1]
          if (
            tj.line > prevTj.line &&
            !(prevTj.type === 'punct' && CONTINUATION_PUNCT.has(prevTj.value)) &&
            !(
              tj.type === 'punct' &&
              (tj.value === '+' ||
                tj.value === '.' ||
                tj.value === '?' ||
                tj.value === ':' ||
                tj.value === '&' ||
                tj.value === '|')
            ) &&
            !(tj.type === 'ident' && (tj.value === 'as' || tj.value === 'satisfies'))
          ) {
            bodyEnd = j
            break
          }
        }
        if (tj.type === 'template_head') tD++
        else if (tj.type === 'template_tail') tD = Math.max(0, tD - 1)
        else if (tj.type === 'punct') {
          if (tj.value === '(') pD++
          else if (tj.value === ')') {
            if (pD === 0 && bD === 0 && sD === 0 && tD === 0) {
              bodyEnd = j
              break
            }
            pD = Math.max(0, pD - 1)
          } else if (tj.value === '{') bD++
          else if (tj.value === '}') {
            if (pD === 0 && bD === 0 && sD === 0 && tD === 0) {
              bodyEnd = j
              break
            }
            bD = Math.max(0, bD - 1)
          } else if (tj.value === '[') sD++
          else if (tj.value === ']') {
            if (pD === 0 && bD === 0 && sD === 0 && tD === 0) {
              bodyEnd = j
              break
            }
            sD = Math.max(0, sD - 1)
          } else if (
            (tj.value === ';' || tj.value === ',') &&
            pD === 0 &&
            bD === 0 &&
            sD === 0 &&
            tD === 0
          ) {
            bodyEnd = j
            break
          }
        }
      }
      if (bodyEnd > bodyStart) {
        allScopes.push({
          startIdx: bodyStart,
          endIdx: bodyEnd - 1,
          parent: null,
          children: [],
          isFunctionScope: true,
          paramNames,
          declsByName: new Map()
        })
      }
    }
  }

  const findBraceScopeAt = (idx) => {
    let cur = root
    while (cur.children.length > 0) {
      let lo = 0
      let hi = cur.children.length - 1
      let found = null
      while (lo <= hi) {
        const mid = (lo + hi) >> 1
        const c = cur.children[mid]
        if (idx < c.startIdx) hi = mid - 1
        else if (idx > c.endIdx) lo = mid + 1
        else {
          found = c
          break
        }
      }
      if (!found) break
      cur = found
    }
    return cur
  }

  const findStatementEndTokenIdx = (startIdx, depth = 0) => {
    if (startIdx >= tokens.length) return tokens.length - 1
    if (depth > 32) return tokens.length - 1
    const first = tokens[startIdx]
    // Labeled statement: `label: stmt`
    if (
      first.type === 'ident' &&
      tokens[startIdx + 1]?.type === 'punct' &&
      tokens[startIdx + 1].value === ':'
    ) {
      return findStatementEndTokenIdx(startIdx + 2, depth + 1)
    }
    // Empty statement `;`
    if (first.type === 'punct' && first.value === ';') return startIdx
    // Block statement `{ ... }`
    if (first.type === 'punct' && first.value === '{') {
      let d = 0
      for (let k = startIdx; k < tokens.length; k++) {
        if (tokens[k].type === 'punct' && tokens[k].value === '{') d++
        else if (tokens[k].type === 'punct' && tokens[k].value === '}') {
          d--
          if (d === 0) return k
        }
      }
      return tokens.length - 1
    }
    // `if (...) <consequent> [else <alternate>]`
    if (
      first.type === 'ident' &&
      first.value === 'if' &&
      tokens[startIdx + 1]?.type === 'punct' &&
      tokens[startIdx + 1].value === '('
    ) {
      const closeP = findMatchingTokenParen(tokens, startIdx + 1)
      if (closeP < 0) return tokens.length - 1
      const consEnd = findStatementEndTokenIdx(closeP + 1, depth + 1)
      if (tokens[consEnd + 1]?.type === 'ident' && tokens[consEnd + 1].value === 'else') {
        return findStatementEndTokenIdx(consEnd + 2, depth + 1)
      }
      return consEnd
    }
    // `for [await] (...) <body>`, `while (...) <body>`, `with (...) <body>`
    if (
      first.type === 'ident' &&
      (first.value === 'for' || first.value === 'while' || first.value === 'with')
    ) {
      let openP = startIdx + 1
      if (
        first.value === 'for' &&
        tokens[openP]?.type === 'ident' &&
        tokens[openP].value === 'await'
      ) {
        openP++
      }
      if (tokens[openP]?.type === 'punct' && tokens[openP].value === '(') {
        const closeP = findMatchingTokenParen(tokens, openP)
        if (closeP < 0) return tokens.length - 1
        return findStatementEndTokenIdx(closeP + 1, depth + 1)
      }
    }
    // `do <body> while (...) [;]`
    if (first.type === 'ident' && first.value === 'do') {
      const bodyEnd = findStatementEndTokenIdx(startIdx + 1, depth + 1)
      const wIdx = bodyEnd + 1
      if (
        tokens[wIdx]?.type === 'ident' &&
        tokens[wIdx].value === 'while' &&
        tokens[wIdx + 1]?.type === 'punct' &&
        tokens[wIdx + 1].value === '('
      ) {
        const closeP = findMatchingTokenParen(tokens, wIdx + 1)
        if (closeP < 0) return tokens.length - 1
        if (tokens[closeP + 1]?.type === 'punct' && tokens[closeP + 1].value === ';') {
          return closeP + 1
        }
        return closeP
      }
      return bodyEnd
    }
    // `try { ... } [catch [(...)] { ... }] [finally { ... }]`
    if (first.type === 'ident' && first.value === 'try') {
      let cur = findStatementEndTokenIdx(startIdx + 1, depth + 1)
      if (tokens[cur + 1]?.type === 'ident' && tokens[cur + 1].value === 'catch') {
        let cNext = cur + 2
        if (tokens[cNext]?.type === 'punct' && tokens[cNext].value === '(') {
          const cp = findMatchingTokenParen(tokens, cNext)
          cNext = cp >= 0 ? cp + 1 : tokens.length
        }
        cur = findStatementEndTokenIdx(cNext, depth + 1)
      }
      if (tokens[cur + 1]?.type === 'ident' && tokens[cur + 1].value === 'finally') {
        cur = findStatementEndTokenIdx(cur + 2, depth + 1)
      }
      return cur
    }
    // `switch (...) { ... }`
    if (
      first.type === 'ident' &&
      first.value === 'switch' &&
      tokens[startIdx + 1]?.type === 'punct' &&
      tokens[startIdx + 1].value === '('
    ) {
      const closeP = findMatchingTokenParen(tokens, startIdx + 1)
      if (closeP < 0) return tokens.length - 1
      return findStatementEndTokenIdx(closeP + 1, depth + 1)
    }
    // Simple / expression / declaration statement
    let bp = 0
    let bb = 0
    let bs = 0
    let bt = 0
    for (let k = startIdx; k < tokens.length; k++) {
      const tk = tokens[k]
      if (k > startIdx && bp === 0 && bb === 0 && bs === 0 && bt === 0) {
        const prevTk = tokens[k - 1]
        if (
          tk.line > prevTk.line &&
          !(prevTk.type === 'punct' && CONTINUATION_PUNCT.has(prevTk.value)) &&
          !(
            tk.type === 'punct' &&
            (tk.value === '.' ||
              tk.value === '?' ||
              tk.value === ':' ||
              tk.value === '+' ||
              tk.value === '-' ||
              tk.value === '&' ||
              tk.value === '|')
          ) &&
          !(tk.type === 'ident' && (tk.value === 'as' || tk.value === 'satisfies'))
        ) {
          return k - 1
        }
      }
      if (tk.type === 'template_head') bt++
      else if (tk.type === 'template_tail') bt = Math.max(0, bt - 1)
      else if (tk.type === 'punct') {
        if (tk.value === '(') bp++
        else if (tk.value === ')') bp = Math.max(0, bp - 1)
        else if (tk.value === '{') bb++
        else if (tk.value === '}') {
          if (bp === 0 && bb === 0 && bs === 0 && bt === 0) return k - 1
          bb = Math.max(0, bb - 1)
        } else if (tk.value === '[') bs++
        else if (tk.value === ']') bs = Math.max(0, bs - 1)
        else if (tk.value === ';' && bp === 0 && bb === 0 && bs === 0 && bt === 0) return k
      }
    }
    return tokens.length - 1
  }

  // 2b. Collect `for (const/let/var ...)` loop-header binding scopes:
  // - `const`/`let` shadow outer constants strictly within the loop header + complete statement body (braced or unbraced)
  // - `var` hoists to the enclosing function (or module) scope per JS/TS semantics
  const forHeaderDeclIndices = new Set()
  for (let i = 0; i < tokens.length; i++) {
    const tok = tokens[i]
    if (tok.type !== 'ident' || tok.value !== 'for') continue
    const prev = i > 0 ? tokens[i - 1] : null
    if (prev && prev.type === 'punct' && prev.value === '.') continue
    let openP = i + 1
    if (tokens[openP]?.type === 'ident' && tokens[openP].value === 'await') openP++
    if (!(tokens[openP]?.type === 'punct' && tokens[openP].value === '(')) continue
    const closeP = findMatchingTokenParen(tokens, openP)
    if (closeP <= openP + 1) continue
    const declTok = tokens[openP + 1]
    if (
      declTok.type !== 'ident' ||
      (declTok.value !== 'const' && declTok.value !== 'let' && declTok.value !== 'var')
    ) {
      continue
    }
    forHeaderDeclIndices.add(openP + 1)
    // Collect bound names before `of` / `in` / `;` / `=`
    let patEnd = closeP
    let pD = 0
    let bD = 0
    let sD = 0
    for (let k = openP + 2; k < closeP; k++) {
      const tk = tokens[k]
      if (tk.type === 'punct') {
        if (tk.value === '(') pD++
        else if (tk.value === ')') pD = Math.max(0, pD - 1)
        else if (tk.value === '{') bD++
        else if (tk.value === '}') bD = Math.max(0, bD - 1)
        else if (tk.value === '[') sD++
        else if (tk.value === ']') sD = Math.max(0, sD - 1)
        else if (pD === 0 && bD === 0 && sD === 0 && tk.value === ';') {
          patEnd = k
          break
        }
      } else if (
        pD === 0 &&
        bD === 0 &&
        sD === 0 &&
        tk.type === 'ident' &&
        (tk.value === 'of' || tk.value === 'in')
      ) {
        patEnd = k
        break
      }
    }
    const loopVars = new Set()
    collectParamNamesFromTokenRange(tokens, openP + 2, patEnd, loopVars)
    if (loopVars.size === 0) continue

    if (declTok.value === 'var') {
      let targetScope = findBraceScopeAt(openP + 1)
      while (targetScope.parent && !targetScope.isFunctionScope) {
        targetScope = targetScope.parent
      }
      for (const vName of loopVars) {
        const list = targetScope.declsByName.get(vName) || []
        list.push({ kind: 'var', declIdx: openP + 1, initStart: -1, initEnd: -1 })
        targetScope.declsByName.set(vName, list)
      }
      continue
    }

    // Determine end of `for` body (braced `{ ... }` or complete nested unbraced statement)
    const bodyStart = closeP + 1
    const bodyEnd = bodyStart < tokens.length ? findStatementEndTokenIdx(bodyStart) : closeP
    allScopes.push({
      startIdx: openP,
      endIdx: bodyEnd,
      parent: null,
      children: [],
      isFunctionScope: false,
      paramNames: loopVars,
      declsByName: new Map()
    })
  }

  // 3. Index `const` / `let` / `var` declarations into their lexical scopes
  for (let i = 0; i < tokens.length; i++) {
    const tok = tokens[i]
    if (
      tok.type !== 'ident' ||
      (tok.value !== 'const' && tok.value !== 'let' && tok.value !== 'var')
    ) {
      continue
    }
    if (forHeaderDeclIndices.has(i)) continue
    const prev = i > 0 ? tokens[i - 1] : null
    if (
      prev &&
      ((prev.type === 'punct' && prev.value === '.') ||
        (prev.type === 'ident' && prev.value === 'as'))
    ) {
      continue
    }
    const kind = tok.value
    let targetScope = findBraceScopeAt(i)
    if (kind === 'var') {
      while (targetScope.parent && !targetScope.isFunctionScope) {
        targetScope = targetScope.parent
      }
    }

    let j = i + 1
    while (j < tokens.length) {
      const nameTok = tokens[j]
      if (!nameTok) break
      // Handle destructured declarations as shadow barriers (`const { path } = ...`, `const [path] = ...`)
      if (nameTok.type === 'punct' && (nameTok.value === '{' || nameTok.value === '[')) {
        const openCh = nameTok.value
        const closeCh = openCh === '{' ? '}' : ']'
        let d = 0
        let closeIdx = j
        for (let k = j; k < tokens.length; k++) {
          if (tokens[k].type === 'punct' && tokens[k].value === openCh) d++
          else if (tokens[k].type === 'punct' && tokens[k].value === closeCh) {
            d--
            if (d === 0) {
              closeIdx = k
              break
            }
          }
        }
        const bound = new Set()
        collectParamNamesFromTokenRange(tokens, j, closeIdx + 1, bound)
        for (const bn of bound) {
          const list = targetScope.declsByName.get(bn) || []
          list.push({ kind, declIdx: i, initStart: -1, initEnd: -1 })
          targetScope.declsByName.set(bn, list)
        }
        j = closeIdx + 1
      } else if (nameTok.type === 'ident') {
        const varName = nameTok.value
        let k = j + 1
        // Skip optional `!`
        if (tokens[k]?.type === 'punct' && tokens[k].value === '!') k++
        // Skip optional `: TypeAnnotation` (tracking `()`, `{}`, `[]`, and TS `<...>`)
        if (tokens[k]?.type === 'punct' && tokens[k].value === ':') {
          k++
          let pD = 0
          let bD = 0
          let sD = 0
          let aD = 0
          while (k < tokens.length) {
            const tk = tokens[k]
            if (tk.type === 'punct') {
              if (
                tk.value === '=' &&
                tokens[k + 1]?.type === 'punct' &&
                tokens[k + 1].value === '>'
              ) {
                k += 2
                continue
              }
              if (tk.value === '(') pD++
              else if (tk.value === ')') pD = Math.max(0, pD - 1)
              else if (tk.value === '{') bD++
              else if (tk.value === '}') bD = Math.max(0, bD - 1)
              else if (tk.value === '[') sD++
              else if (tk.value === ']') sD = Math.max(0, sD - 1)
              else if (tk.value === '<') aD++
              else if (tk.value === '>') aD = Math.max(0, aD - 1)
              else if (
                pD === 0 &&
                bD === 0 &&
                sD === 0 &&
                aD === 0 &&
                (tk.value === '=' || tk.value === ',' || tk.value === ';')
              ) {
                break
              }
            }
            k++
          }
        }
        let initStart = -1
        let initEnd = -1
        if (tokens[k]?.type === 'punct' && tokens[k].value === '=') {
          const nextEq = tokens[k + 1]
          if (!(nextEq?.type === 'punct' && (nextEq.value === '=' || nextEq.value === '>'))) {
            initStart = k + 1
            let pD = 0
            let bD = 0
            let sD = 0
            let tD = 0
            let m = initStart
            while (m < tokens.length) {
              const tm = tokens[m]
              if (m > initStart && pD === 0 && bD === 0 && sD === 0 && tD === 0) {
                const prevTm = tokens[m - 1]
                if (
                  tm.line > prevTm.line &&
                  !(prevTm.type === 'punct' && CONTINUATION_PUNCT.has(prevTm.value)) &&
                  !(
                    tm.type === 'punct' &&
                    (tm.value === '+' || tm.value === '.' || tm.value === '?' || tm.value === ':')
                  ) &&
                  !(tm.type === 'ident' && (tm.value === 'as' || tm.value === 'satisfies'))
                ) {
                  break
                }
              }
              if (tm.type === 'template_head') tD++
              else if (tm.type === 'template_tail') tD = Math.max(0, tD - 1)
              else if (tm.type === 'punct') {
                if (tm.value === '(') pD++
                else if (tm.value === ')') {
                  if (pD === 0 && bD === 0 && sD === 0 && tD === 0) break
                  pD = Math.max(0, pD - 1)
                } else if (tm.value === '{') bD++
                else if (tm.value === '}') {
                  if (pD === 0 && bD === 0 && sD === 0 && tD === 0) break
                  bD = Math.max(0, bD - 1)
                } else if (tm.value === '[') sD++
                else if (tm.value === ']') {
                  if (pD === 0 && bD === 0 && sD === 0 && tD === 0) break
                  sD = Math.max(0, sD - 1)
                } else if (
                  (tm.value === ';' || tm.value === ',') &&
                  pD === 0 &&
                  bD === 0 &&
                  sD === 0 &&
                  tD === 0
                ) {
                  break
                }
              }
              m++
            }
            initEnd = m
            k = m
          }
        }
        const list = targetScope.declsByName.get(varName) || []
        list.push({
          kind,
          declIdx: i,
          initStart: kind === 'const' ? initStart : -1,
          initEnd: kind === 'const' ? initEnd : -1
        })
        targetScope.declsByName.set(varName, list)
        j = k
      } else {
        break
      }

      if (tokens[j]?.type === 'punct' && tokens[j].value === ',') {
        j++
        continue
      }
      break
    }
  }

  const visiting = new Set()
  const resolveIdent = (name, useIdx, depth) => {
    if (depth > 16) return { resolved: false, specifier: '', unreliable: false }

    // Resolve identifier strictly by enclosing lexical offset ranges from innermost (narrowest) to outermost
    const enclosing = []
    for (const sc of allScopes) {
      if (sc.startIdx <= useIdx && useIdx <= sc.endIdx) {
        enclosing.push(sc)
      }
    }
    enclosing.sort((a, b) => {
      const spanDiff = a.endIdx - a.startIdx - (b.endIdx - b.startIdx)
      if (spanDiff !== 0) return spanDiff
      return b.startIdx - a.startIdx
    })

    let crossedFunction = false
    let chosen = null
    for (const scope of enclosing) {
      const decls = scope.declsByName.get(name)
      if (decls && decls.length > 0) {
        let bestBefore = null
        for (const d of decls) {
          if (d.declIdx < useIdx) bestBefore = d
        }
        if (bestBefore) {
          chosen = bestBefore
          break
        }
        const hoisted = decls.find((d) => d.kind === 'var' || crossedFunction)
        if (hoisted) {
          chosen = hoisted
          break
        }
      }
      if (scope.paramNames.has(name)) {
        return { resolved: false, specifier: '', unreliable: false }
      }
      if (scope.isFunctionScope) crossedFunction = true
    }

    if (
      !chosen ||
      chosen.kind !== 'const' ||
      chosen.initStart < 0 ||
      chosen.initEnd <= chosen.initStart
    ) {
      return { resolved: false, specifier: '', unreliable: false }
    }
    if (visiting.has(chosen)) {
      return { resolved: false, specifier: '', unreliable: false }
    }
    visiting.add(chosen)
    try {
      return evaluateStaticSpecifierTokens(
        tokens,
        chosen.initStart,
        chosen.initEnd,
        depth + 1,
        resolveIdent
      )
    } finally {
      visiting.delete(chosen)
    }
  }

  return { resolveIdent }
}

export function extractImports(content) {
  const out = []
  const tokens = tokenizeJsForImports(content)
  const { resolveIdent } = buildImportTokenScopeIndex(tokens)

  for (let i = 0; i < tokens.length; i++) {
    const tok = tokens[i]
    const prev = i > 0 ? tokens[i - 1] : null
    if (prev && prev.type === 'punct' && prev.value === '.') continue

    if (tok.type === 'ident' && tok.value === 'import') {
      const next = tokens[i + 1]
      if (!next) continue
      // 1. Side-effect import: `import "pkg"`
      if (next.type === 'string') {
        out.push({ specifier: next.value, line: tok.line, unreliable: Boolean(next.unreliable) })
        i++
        continue
      }
      // 2. Dynamic import: `import("pkg")`, `import("pkg" as const)`, `import('node:' + 'path')`, `const p = "#shared"; import(p)`, etc.
      if (next.type === 'punct' && next.value === '(') {
        const closeParen = findMatchingTokenParen(tokens, i + 1)
        if (closeParen > i + 1) {
          const firstArgEnd = findFirstArgEndToken(tokens, i + 2, closeParen)
          const evaluated = evaluateStaticSpecifierTokens(
            tokens,
            i + 2,
            firstArgEnd,
            0,
            resolveIdent
          )
          if (evaluated.resolved) {
            out.push({
              specifier: evaluated.specifier,
              line: tok.line,
              unreliable: evaluated.unreliable
            })
          } else {
            out.push({
              specifier: '',
              line: tok.line,
              unreliable: false,
              isDynamicUnresolvable: true
            })
          }
        }
        continue
      }
      // Skip `import.meta`
      if (next.type === 'punct' && next.value === '.') continue
      // 3. Static import: `import ... from "pkg"` — handles `import from from "pkg"`, `import type from from "pkg"`, `import * as from from "pkg"`, `import { a as from } from "pkg"`
      let j = i + 1
      let braceD = 0
      while (j < tokens.length) {
        const t = tokens[j]
        if (t.type === 'punct' && t.value === '{') braceD++
        else if (t.type === 'punct' && t.value === '}') braceD = Math.max(0, braceD - 1)
        else if (
          braceD === 0 &&
          ((t.type === 'punct' && t.value === ';') ||
            (t.type === 'ident' && (t.value === 'import' || t.value === 'export')))
        ) {
          break
        } else if (braceD === 0 && t.type === 'ident' && t.value === 'from') {
          const specTok = tokens[j + 1]
          if (specTok && specTok.type === 'string') {
            out.push({
              specifier: specTok.value,
              line: tok.line,
              unreliable: Boolean(specTok.unreliable)
            })
            i = j + 1
            break
          }
          // Binding named `from` (e.g. `import from from "node:path"`): keep scanning!
        }
        j++
      }
      continue
    }

    if (tok.type === 'ident' && tok.value === 'export') {
      let j = i + 1
      if (tokens[j]?.type === 'ident' && tokens[j].value === 'type') j++
      const head = tokens[j]
      if (!head) continue
      if (
        (head.type === 'punct' && head.value === '*') ||
        (head.type === 'punct' && head.value === '{')
      ) {
        let braceD = 0
        while (j < tokens.length) {
          const t = tokens[j]
          if (t.type === 'punct' && t.value === '{') braceD++
          else if (t.type === 'punct' && t.value === '}') braceD = Math.max(0, braceD - 1)
          else if (
            braceD === 0 &&
            ((t.type === 'punct' && t.value === ';') ||
              (t.type === 'ident' && (t.value === 'import' || t.value === 'export')))
          ) {
            break
          } else if (braceD === 0 && t.type === 'ident' && t.value === 'from') {
            const specTok = tokens[j + 1]
            if (specTok && specTok.type === 'string') {
              out.push({
                specifier: specTok.value,
                line: tok.line,
                unreliable: Boolean(specTok.unreliable)
              })
              i = j + 1
              break
            }
          }
          j++
        }
      }
      continue
    }

    if (
      tok.type === 'ident' &&
      tok.value === 'require' &&
      !(prev && prev.type === 'ident' && prev.value === 'function')
    ) {
      const open = tokens[i + 1]
      if (open?.type === 'punct' && open.value === '(') {
        const closeParen = findMatchingTokenParen(tokens, i + 1)
        if (closeParen > i + 1) {
          const firstArgEnd = findFirstArgEndToken(tokens, i + 2, closeParen)
          const evaluated = evaluateStaticSpecifierTokens(
            tokens,
            i + 2,
            firstArgEnd,
            0,
            resolveIdent
          )
          if (evaluated.resolved) {
            out.push({
              specifier: evaluated.specifier,
              line: tok.line,
              unreliable: evaluated.unreliable
            })
            i = closeParen
          } else {
            out.push({
              specifier: '',
              line: tok.line,
              unreliable: false,
              isDynamicUnresolvable: true
            })
            i = closeParen
          }
        }
      }
    }
  }

  return out
}

const PINNED_RULE_FILES = ['.cognivein/gate.json', '.riglock/architecture_boundaries.json']

function extractStringOrStringArrayField(entry, keys, fieldLabel, sourceFile) {
  let foundKey = null
  let rawValue
  for (const key of keys) {
    if (Object.prototype.hasOwnProperty.call(entry, key)) {
      foundKey = key
      rawValue = entry[key]
      break
    }
  }
  if (!foundKey) {
    throw new Error(`Boundary rule in ${sourceFile} missing required ${fieldLabel} field`)
  }
  if (typeof rawValue === 'string') {
    if (!rawValue.trim()) {
      throw new Error(`Boundary rule in ${sourceFile} has empty ${foundKey} string`)
    }
    return [rawValue.trim()]
  }
  if (Array.isArray(rawValue)) {
    if (rawValue.length === 0 || rawValue.some((v) => typeof v !== 'string' || !v.trim())) {
      throw new Error(
        `Boundary rule in ${sourceFile} has invalid ${foundKey} array (must be non-empty strings)`
      )
    }
    return rawValue.map((v) => v.trim())
  }
  throw new Error(
    `Boundary rule in ${sourceFile} has invalid ${foundKey} type (expected string or string[])`
  )
}

function normalizeCustomBoundaryRules(parsed, sourceFile) {
  if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
    throw new Error(`Invalid boundary rule JSON object in ${sourceFile}`)
  }
  const containerKey = ['boundaries', 'rules', 'forbiddenImports'].find((k) =>
    Object.prototype.hasOwnProperty.call(parsed, k)
  )
  if (!containerKey) {
    throw new Error(
      `Boundary config ${sourceFile} must declare a boundaries/rules/forbiddenImports array`
    )
  }
  const rawList = parsed[containerKey]
  if (!Array.isArray(rawList)) {
    throw new Error(`Boundary config ${sourceFile} field "${containerKey}" must be an array`)
  }

  return rawList.map((entry) => {
    if (!entry || typeof entry !== 'object' || Array.isArray(entry)) {
      throw new Error(`Invalid boundary rule entry in ${sourceFile} (must be an object)`)
    }
    const fromPatterns = extractStringOrStringArrayField(
      entry,
      ['from', 'from_glob', 'from_globs', 'sourceGlob'],
      'from/from_glob',
      sourceFile
    )
    const denyPatterns = extractStringOrStringArrayField(
      entry,
      [
        'disallowImports',
        'disallow',
        'forbiddenImports',
        'forbidden',
        'deny',
        'patterns',
        'forbid_import',
        'forbid_imports'
      ],
      'forbid_import/disallowImports',
      sourceFile
    )
    return {
      fromPatterns,
      denyPatterns,
      message: typeof entry.message === 'string' ? entry.message : undefined,
      sourceFile
    }
  })
}

function collectConditionalImportTargets(targetNode, matchedWildcard, outTargets, state) {
  if (targetNode === null || targetNode === undefined) {
    state.hasUnresolvableBranch = true
    return
  }
  if (typeof targetNode === 'string') {
    const substituted =
      matchedWildcard !== null ? targetNode.replace(/\*/g, matchedWildcard) : targetNode
    if (!substituted) {
      state.hasUnresolvableBranch = true
      return
    }
    outTargets.push(substituted)
    return
  }
  if (Array.isArray(targetNode)) {
    if (targetNode.length === 0) {
      state.hasUnresolvableBranch = true
      return
    }
    for (const item of targetNode) {
      collectConditionalImportTargets(item, matchedWildcard, outTargets, state)
    }
    return
  }
  if (typeof targetNode === 'object') {
    const keys = Object.keys(targetNode)
    if (keys.length === 0) {
      state.hasUnresolvableBranch = true
      return
    }
    for (const k of keys) {
      collectConditionalImportTargets(targetNode[k], matchedWildcard, outTargets, state)
    }
    return
  }
  state.hasUnresolvableBranch = true
}

function resolveSubpathFromImportsMap(specifier, importsObj, pkgDir) {
  if (!importsObj || typeof importsObj !== 'object' || Array.isArray(importsObj)) {
    return { matched: false, targets: [], hasUnresolvableBranch: false }
  }
  const cleanSpec = stripImportQueryAndFragment(specifier)
  const rawTargets = []
  const state = { hasUnresolvableBranch: false }

  if (Object.prototype.hasOwnProperty.call(importsObj, cleanSpec)) {
    collectConditionalImportTargets(importsObj[cleanSpec], null, rawTargets, state)
  } else {
    // Match single-`*` wildcard pattern with longest prefix specificity (Node subpath imports rule)
    let bestKey = null
    let bestPrefixLen = -1
    let bestSuffixLen = -1
    let bestMatched = ''
    for (const key of Object.keys(importsObj)) {
      if (!key.startsWith('#')) continue
      const starIdx = key.indexOf('*')
      if (starIdx < 0 || key.indexOf('*', starIdx + 1) >= 0) continue
      const prefix = key.slice(0, starIdx)
      const suffix = key.slice(starIdx + 1)
      if (
        cleanSpec.startsWith(prefix) &&
        cleanSpec.endsWith(suffix) &&
        cleanSpec.length >= prefix.length + suffix.length
      ) {
        if (
          prefix.length > bestPrefixLen ||
          (prefix.length === bestPrefixLen && suffix.length > bestSuffixLen)
        ) {
          bestKey = key
          bestPrefixLen = prefix.length
          bestSuffixLen = suffix.length
          bestMatched = cleanSpec.slice(prefix.length, cleanSpec.length - suffix.length)
        }
      }
    }
    if (!bestKey) {
      return { matched: false, targets: [], hasUnresolvableBranch: false }
    }
    collectConditionalImportTargets(importsObj[bestKey], bestMatched, rawTargets, state)
  }

  const normalizedTargets = []
  for (const rawTarget of rawTargets) {
    const clean = String(rawTarget).split(/[?#]/)[0]
    if (clean.startsWith('./') || clean.startsWith('../') || clean === '.' || clean === '..') {
      const joined = !pkgDir || pkgDir === '.' ? clean : posix.join(pkgDir, clean)
      normalizedTargets.push(posix.normalize(joined).replace(/^\.\//, ''))
    } else {
      normalizedTargets.push(clean)
    }
  }
  return {
    matched: true,
    targets: [...new Set(normalizedTargets)],
    hasUnresolvableBranch: state.hasUnresolvableBranch
  }
}

function resolveSubpathFromExportsMap(subpath, exportsField, pkgDir) {
  if (exportsField === undefined || exportsField === null) {
    return { matched: false, targets: [], hasUnresolvableBranch: true }
  }
  const rawTargets = []
  const state = { hasUnresolvableBranch: false }

  if (typeof exportsField === 'string' || Array.isArray(exportsField)) {
    if (subpath !== '.') {
      return { matched: false, targets: [], hasUnresolvableBranch: true }
    }
    collectConditionalImportTargets(exportsField, null, rawTargets, state)
  } else if (typeof exportsField === 'object') {
    const keys = Object.keys(exportsField)
    if (keys.length === 0) {
      return { matched: false, targets: [], hasUnresolvableBranch: true }
    }
    const dotKeys = keys.filter((k) => k.startsWith('.'))
    const nonDotKeys = keys.filter((k) => !k.startsWith('.'))
    if (dotKeys.length > 0 && nonDotKeys.length > 0) {
      // Invalid mixed subpath/condition exports object -> fail closed
      return { matched: false, targets: [], hasUnresolvableBranch: true }
    }
    if (dotKeys.length === 0) {
      // Condition object: only applies to main entry subpath `.`
      if (subpath !== '.') {
        return { matched: false, targets: [], hasUnresolvableBranch: true }
      }
      collectConditionalImportTargets(exportsField, null, rawTargets, state)
    } else if (Object.prototype.hasOwnProperty.call(exportsField, subpath)) {
      collectConditionalImportTargets(exportsField[subpath], null, rawTargets, state)
    } else {
      // Single-`*` subpath pattern matching with Node longest-prefix then longest-suffix specificity
      let bestKey = null
      let bestPrefixLen = -1
      let bestSuffixLen = -1
      let bestMatched = ''
      for (const key of dotKeys) {
        const starIdx = key.indexOf('*')
        if (starIdx < 0 || key.indexOf('*', starIdx + 1) >= 0) continue
        const prefix = key.slice(0, starIdx)
        const suffix = key.slice(starIdx + 1)
        if (
          subpath.startsWith(prefix) &&
          subpath.endsWith(suffix) &&
          subpath.length >= prefix.length + suffix.length
        ) {
          if (
            prefix.length > bestPrefixLen ||
            (prefix.length === bestPrefixLen && suffix.length > bestSuffixLen)
          ) {
            bestKey = key
            bestPrefixLen = prefix.length
            bestSuffixLen = suffix.length
            bestMatched = subpath.slice(prefix.length, subpath.length - suffix.length)
          }
        }
      }
      if (bestKey) {
        collectConditionalImportTargets(exportsField[bestKey], bestMatched, rawTargets, state)
      } else {
        // Legacy trailing-slash directory export mapping (e.g. `"./sub/": "./src/sub/"`)
        let bestDirKey = null
        for (const key of dotKeys) {
          if (key.endsWith('/') && subpath.startsWith(key)) {
            if (!bestDirKey || key.length > bestDirKey.length) bestDirKey = key
          }
        }
        if (!bestDirKey) {
          return { matched: false, targets: [], hasUnresolvableBranch: true }
        }
        const rest = subpath.slice(bestDirKey.length)
        const dirTargets = []
        collectConditionalImportTargets(exportsField[bestDirKey], null, dirTargets, state)
        for (const dt of dirTargets) {
          rawTargets.push(dt.endsWith('/') ? dt + rest : `${dt}/${rest}`)
        }
      }
    }
  } else {
    return { matched: false, targets: [], hasUnresolvableBranch: true }
  }

  const normalizedTargets = []
  for (const rawTarget of rawTargets) {
    const clean = String(rawTarget).split(/[?#]/)[0]
    if (clean.startsWith('./') || clean.startsWith('../') || clean === '.' || clean === '..') {
      const joined = !pkgDir || pkgDir === '.' ? clean : posix.join(pkgDir, clean)
      normalizedTargets.push(posix.normalize(joined).replace(/^\.\//, ''))
    } else {
      normalizedTargets.push(clean)
      if (!clean.startsWith('#')) {
        state.hasUnresolvableBranch = true
      }
    }
  }
  return {
    matched: true,
    targets: [...new Set(normalizedTargets)],
    hasUnresolvableBranch: state.hasUnresolvableBranch
  }
}

export async function scanArchBoundaries({
  targetPath,
  isGitRepo,
  pinnedBaseSha,
  filesToCheck,
  fileContents,
  gitShow,
  manifestRescanFiles = new Set()
}) {
  const violations = []
  const customRules = []
  const resolvedRoot = resolve(targetPath)
  const candidatePkgJsonCache = new Map()

  // Resolve Node `package.json` `"imports"` strictly against the candidate (working tree) nearest
  // `package.json` scope chain (never merging deleted or stale base `package.json` files into the
  // candidate lookup). Pinned-base custom architecture policies are loaded separately below.
  const loadCandidatePackageJsonForDir = (pkgRelPath) => {
    if (candidatePkgJsonCache.has(pkgRelPath)) return candidatePkgJsonCache.get(pkgRelPath)
    let exists = false
    let pkgObj = null
    let parseFailed = false

    const diskPath = join(resolvedRoot, pkgRelPath)
    if (existsSync(diskPath)) {
      exists = true
      try {
        const parsed = JSON.parse(readFileSync(diskPath, 'utf8'))
        if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) {
          pkgObj = parsed
        } else {
          parseFailed = true
        }
      } catch {
        parseFailed = true
      }
    }

    const result = { exists, pkgObj, parseFailed }
    candidatePkgJsonCache.set(pkgRelPath, result)
    return result
  }

  const matchPackageSelfRef = (cleanSpec, pkgObj) => {
    const pkgName = typeof pkgObj?.name === 'string' ? pkgObj.name.trim() : ''
    if (!pkgName) return null
    if (cleanSpec === pkgName) return '.'
    if (cleanSpec.startsWith(`${pkgName}/`)) {
      return `./${cleanSpec.slice(pkgName.length + 1)}`
    }
    return null
  }

  const findNearestCandidatePkg = (startDir) => {
    let dir = startDir
    while (true) {
      const pkgRelPath = dir === '.' || dir === '' ? 'package.json' : `${dir}/package.json`
      const loaded = loadCandidatePackageJsonForDir(pkgRelPath)
      if (loaded.exists) {
        return { dir, loaded }
      }
      if (dir === '.' || dir === '') break
      const parent = posix.dirname(dir)
      if (parent === dir) break
      dir = parent
    }
    return null
  }

  const findMatchingSelfRefPkg = (startDir, cleanSpec) => {
    let dir = startDir
    while (true) {
      const pkgRelPath = dir === '.' || dir === '' ? 'package.json' : `${dir}/package.json`
      const loaded = loadCandidatePackageJsonForDir(pkgRelPath)
      if (loaded.exists) {
        if (loaded.parseFailed || !loaded.pkgObj) {
          return { dir, loaded, subpath: null, parseFailed: true }
        }
        const subpath = matchPackageSelfRef(cleanSpec, loaded.pkgObj)
        if (subpath !== null) {
          return { dir, loaded, subpath, parseFailed: false }
        }
        // If nearest package.json declares its own different name, stop per Node package scope;
        // if it has no name (e.g. a `{ "type": "module" }` subdir marker), keep checking parent scopes.
        if (typeof loaded.pkgObj.name === 'string' && loaded.pkgObj.name.trim()) {
          return null
        }
      }
      if (dir === '.' || dir === '') break
      const parent = posix.dirname(dir)
      if (parent === dir) break
      dir = parent
    }
    return null
  }

  const resolvePackageSpecifierTargets = (fromRelFile, specifier) => {
    const startDir = posix.dirname(fromRelFile.replace(/\\/g, '/'))
    const visited = new Set()

    const resolveStep = (currentSpec, currentDir, depth) => {
      const cleanSpec = stripImportQueryAndFragment(decodeImportSpecifierPath(currentSpec))
      if (!cleanSpec) {
        return {
          resolved: false,
          isSubpath: false,
          isSelfRef: false,
          targets: [],
          unresolvable: false
        }
      }
      if (depth > 16) {
        return {
          resolved: true,
          isSubpath: cleanSpec.startsWith('#'),
          isSelfRef: !cleanSpec.startsWith('#'),
          targets: [],
          unresolvable: true
        }
      }

      // 1. `#...` package subpath import (strictly nearest candidate package.json)
      if (cleanSpec.startsWith('#')) {
        const visitKey = `subpath:${currentDir}:${cleanSpec}`
        if (visited.has(visitKey)) {
          return {
            resolved: true,
            isSubpath: true,
            isSelfRef: false,
            targets: [],
            unresolvable: true
          }
        }
        visited.add(visitKey)

        const nearest = findNearestCandidatePkg(currentDir)
        if (!nearest || nearest.loaded.parseFailed || !nearest.loaded.pkgObj) {
          return {
            resolved: true,
            isSubpath: true,
            isSelfRef: false,
            targets: [],
            unresolvable: true
          }
        }
        const res = resolveSubpathFromImportsMap(
          cleanSpec,
          nearest.loaded.pkgObj.imports,
          nearest.dir
        )
        if (!res.matched || res.targets.length === 0) {
          return {
            resolved: true,
            isSubpath: true,
            isSelfRef: false,
            targets: [],
            unresolvable: true
          }
        }

        const finalTargets = []
        let anyUnresolvable = res.hasUnresolvableBranch
        for (const t of res.targets) {
          const child = resolveStep(t, nearest.dir, depth + 1)
          if (child.resolved) {
            finalTargets.push(...child.targets)
            if (child.unresolvable) anyUnresolvable = true
          } else {
            finalTargets.push(t)
          }
        }
        visited.delete(visitKey)
        return {
          resolved: true,
          isSubpath: true,
          isSelfRef: false,
          targets: [...new Set(finalTargets)],
          unresolvable: anyUnresolvable || finalTargets.length === 0
        }
      }

      // 2. Package self-reference (`pkg.name` or `${pkg.name}/...`) resolved through candidate `exports`
      if (
        !cleanSpec.startsWith('.') &&
        !cleanSpec.startsWith('/') &&
        !cleanSpec.startsWith('node:')
      ) {
        const selfMatch = findMatchingSelfRefPkg(currentDir, cleanSpec)
        if (selfMatch) {
          const visitKey = `self:${selfMatch.dir}:${cleanSpec}`
          if (visited.has(visitKey)) {
            return {
              resolved: true,
              isSubpath: false,
              isSelfRef: true,
              targets: [],
              unresolvable: true
            }
          }
          if (selfMatch.parseFailed) {
            return depth > 0
              ? {
                  resolved: true,
                  isSubpath: false,
                  isSelfRef: true,
                  targets: [],
                  unresolvable: true
                }
              : {
                  resolved: false,
                  isSubpath: false,
                  isSelfRef: false,
                  targets: [],
                  unresolvable: false
                }
          }
          visited.add(visitKey)
          const expRes = resolveSubpathFromExportsMap(
            selfMatch.subpath,
            selfMatch.loaded.pkgObj.exports,
            selfMatch.dir
          )
          if (!expRes.matched || expRes.targets.length === 0) {
            visited.delete(visitKey)
            return {
              resolved: true,
              isSubpath: false,
              isSelfRef: true,
              targets: [],
              unresolvable: true
            }
          }
          const finalTargets = []
          let anyUnresolvable = expRes.hasUnresolvableBranch
          for (const t of expRes.targets) {
            const child = resolveStep(t, selfMatch.dir, depth + 1)
            if (child.resolved) {
              finalTargets.push(...child.targets)
              if (child.unresolvable) anyUnresolvable = true
            } else {
              finalTargets.push(t)
            }
          }
          visited.delete(visitKey)
          return {
            resolved: true,
            isSubpath: false,
            isSelfRef: true,
            targets: [...new Set(finalTargets)],
            unresolvable: anyUnresolvable || finalTargets.length === 0
          }
        }
      }

      return {
        resolved: false,
        isSubpath: false,
        isSelfRef: false,
        targets: [],
        unresolvable: false
      }
    }

    return resolveStep(specifier, startDir, 0)
  }

  // Anti-tamper pinned-base boundary rule loading (fail-closed if present or unreadable in base/candidate)
  for (const ruleRelPath of PINNED_RULE_FILES) {
    const candidatePath = join(resolvedRoot, ruleRelPath)
    const candidateExists = existsSync(candidatePath)

    if (isGitRepo && pinnedBaseSha && gitShow) {
      const shown = await gitShow(targetPath, pinnedBaseSha, ruleRelPath)
      if (shown.error) {
        violations.push({
          checkId: 'arch_boundaries',
          severity: 'error',
          file: ruleRelPath,
          line: 1,
          rule: 'arch-boundaries/base-rule-unreadable',
          message: `Failed to read pinned-base boundary rule file ${ruleRelPath}: ${shown.error}`,
          fixHint:
            'Ensure pinned base ref and boundary rule file are valid and readable (fail-closed)'
        })
        continue
      }
      if (shown.exists) {
        if (shown.content === undefined) {
          violations.push({
            checkId: 'arch_boundaries',
            severity: 'error',
            file: ruleRelPath,
            line: 1,
            rule: 'arch-boundaries/base-rule-unreadable',
            message: `Pinned-base boundary rule file ${ruleRelPath} could not be read`,
            fixHint: 'Ensure pinned base boundary rule file is readable (fail-closed)'
          })
          continue
        }
        try {
          const parsed = JSON.parse(shown.content)
          customRules.push(...normalizeCustomBoundaryRules(parsed, ruleRelPath))
        } catch (e) {
          violations.push({
            checkId: 'arch_boundaries',
            severity: 'error',
            file: ruleRelPath,
            line: 1,
            rule: 'arch-boundaries/invalid-base-rules',
            message: `Pinned-base boundary rule file ${ruleRelPath} is invalid: ${e instanceof Error ? e.message : String(e)}`,
            fixHint: 'Fix invalid JSON/schema in the base boundary configuration (fail-closed)'
          })
        }
        continue
      }
      // Not present in base: if candidate introduced a new boundary config file, validate & apply it fail-closed
      if (candidateExists) {
        try {
          const parsed = JSON.parse(readFileSync(candidatePath, 'utf8'))
          customRules.push(...normalizeCustomBoundaryRules(parsed, ruleRelPath))
        } catch (e) {
          violations.push({
            checkId: 'arch_boundaries',
            severity: 'error',
            file: ruleRelPath,
            line: 1,
            rule: 'arch-boundaries/invalid-candidate-rules',
            message: `Candidate boundary rule file ${ruleRelPath} is invalid: ${e instanceof Error ? e.message : String(e)}`,
            fixHint: 'Fix invalid JSON/schema in the boundary configuration file (fail-closed)'
          })
        }
      }
    } else if (candidateExists) {
      try {
        const parsed = JSON.parse(readFileSync(candidatePath, 'utf8'))
        customRules.push(...normalizeCustomBoundaryRules(parsed, ruleRelPath))
      } catch (e) {
        violations.push({
          checkId: 'arch_boundaries',
          severity: 'error',
          file: ruleRelPath,
          line: 1,
          rule: 'arch-boundaries/invalid-base-rules',
          message: `Boundary rule file ${ruleRelPath} is invalid: ${e instanceof Error ? e.message : String(e)}`,
          fixHint: 'Fix invalid JSON/schema in the boundary configuration (fail-closed)'
        })
      }
    }
  }

  for (const rel of filesToCheck) {
    const ext = extname(rel).toLowerCase()
    if (!ARCH_SCAN_EXTENSIONS.has(ext)) continue
    if (TEST_FILE_RE.test(rel)) continue
    const content = fileContents.get(rel)
    if (typeof content !== 'string') continue

    const isIsolatedFrame = rel.startsWith('editor/') || rel.startsWith('panel/')
    const isPluginSource = isIsolatedFrame || rel.startsWith('src/')
    const isManifestRescanOnly = manifestRescanFiles.has(rel)
    const imports = isJsTsFile(rel) ? extractImports(content) : []

    if (!isManifestRescanOnly) {
      for (const imp of imports) {
        if (imp.unreliable) {
          violations.push({
            checkId: 'arch_boundaries',
            severity: 'error',
            file: rel,
            line: imp.line,
            rule: 'arch-boundaries/unresolvable-import',
            message: `Static import specifier in ${rel} uses an unrecognized or malformed escape sequence; manual review required`,
            fixHint: 'Use a plain canonical string literal for static import specifiers'
          })
        }
      }
    }

    if (isIsolatedFrame) {
      for (const imp of imports) {
        if (imp.isDynamicUnresolvable) {
          violations.push({
            checkId: 'arch_boundaries',
            severity: 'error',
            file: rel,
            line: imp.line,
            rule: 'arch-boundaries/unresolvable-import',
            message: isManifestRescanOnly
              ? `Isolated frame file ${rel} uses a non-literal dynamic import/require in a modified package.json scope that cannot be statically verified; manual review required`
              : `Isolated frame file ${rel} uses a non-literal dynamic import/require that cannot be statically verified; manual review required`,
            fixHint:
              'Use static literal imports confined to the frame directory (editor/ or panel/) and communicate with worker code via RPC'
          })
          continue
        }
        const spec = imp.specifier
        const decodedSpec = decodeImportSpecifierPath(spec)
        const pkgRes = resolvePackageSpecifierTargets(rel, spec)
        if (isManifestRescanOnly && !pkgRes.resolved) continue

        const candidateTargets = pkgRes.resolved ? pkgRes.targets : [spec, decodedSpec]

        let flaggedNode = false
        let flaggedSrc = false
        for (const cand of candidateTargets) {
          const candDecoded = decodeImportSpecifierPath(cand)
          const normalizedRel = resolveRelativeImportPath(rel, cand)
          const normalizedDecodedRel = resolveRelativeImportPath(rel, candDecoded)
          const isNodeBuiltin =
            cand.startsWith('node:') ||
            candDecoded.startsWith('node:') ||
            isBuiltin(cand) ||
            isBuiltin(candDecoded)
          const normLower = normalizedRel.toLowerCase()
          const normDecodedLower = normalizedDecodedRel.toLowerCase()
          const decodedLower = candDecoded.toLowerCase()
          const importsSrc =
            normLower === 'src' ||
            normLower.startsWith('src/') ||
            normDecodedLower === 'src' ||
            normDecodedLower.startsWith('src/') ||
            /(?:^|\/)\.\.\/src(?:\/|$)/.test(decodedLower) ||
            decodedLower === 'src' ||
            decodedLower.startsWith('src/')
          if (isNodeBuiltin && !flaggedNode) {
            flaggedNode = true
            violations.push({
              checkId: 'arch_boundaries',
              severity: 'error',
              file: rel,
              line: imp.line,
              rule: 'arch-boundaries/frame-node-import',
              message: pkgRes.resolved
                ? `Isolated frame file ${rel} resolves package import "${spec}" to Node built-in "${cand}"`
                : `Isolated frame file ${rel} must not import Node built-in "${spec}"`,
              fixHint: 'Move Node I/O to trusted worker under src/ and communicate via RPC'
            })
          } else if (importsSrc && !flaggedSrc) {
            flaggedSrc = true
            violations.push({
              checkId: 'arch_boundaries',
              severity: 'error',
              file: rel,
              line: imp.line,
              rule: 'arch-boundaries/frame-src-import',
              message: pkgRes.resolved
                ? `Isolated frame file ${rel} resolves package import "${spec}" to worker source "${cand}"`
                : `Isolated frame file ${rel} must not import worker source "${spec}"`,
              fixHint:
                'Use the frame-local mirrored types (editor/types.ts or panel/types.ts) and worker RPCs'
            })
          }
        }
        if (pkgRes.resolved && pkgRes.unresolvable && !flaggedNode && !flaggedSrc) {
          violations.push({
            checkId: 'arch_boundaries',
            severity: 'error',
            file: rel,
            line: imp.line,
            rule: 'arch-boundaries/unresolvable-import',
            message: pkgRes.isSelfRef
              ? `Isolated frame file ${rel} uses package self-reference import "${spec}" that could not be fully resolved from package.json "exports"; manual review required`
              : `Isolated frame file ${rel} uses package subpath import "${spec}" that could not be fully resolved from package.json "imports"/"exports"; manual review required`,
            fixHint:
              'Ensure package.json "imports"/"exports" mappings are explicit and confine isolated frame imports to editor/ or panel/'
          })
        }
      }
    }

    if (isPluginSource && !isManifestRescanOnly) {
      URL_SCAN_RE.lastIndex = 0
      let urlMatch
      while ((urlMatch = URL_SCAN_RE.exec(content)) !== null) {
        const found = urlMatch[0]
        if (!ALLOWED_XML_NAMESPACES.has(found)) {
          violations.push({
            checkId: 'arch_boundaries',
            severity: 'error',
            file: rel,
            line: lineNumberAt(content, urlMatch.index),
            rule: 'arch-boundaries/external-url',
            message: `External network/CDN URL is forbidden in plugin source: ${found}`,
            fixHint: 'Remove external URLs; plugin frames and workers must stay offline-safe'
          })
        }
      }

      const innerMatch = UNSAFE_INNER_HTML_RE.exec(content)
      if (innerMatch) {
        violations.push({
          checkId: 'arch_boundaries',
          severity: 'error',
          file: rel,
          line: lineNumberAt(content, innerMatch.index),
          rule: 'arch-boundaries/unsafe-dom-sink',
          message: 'Unsafe innerHTML assignment is forbidden in plugin source',
          fixHint: 'Render DOM safely using document.createElement / textContent / createElementNS'
        })
      }

      const domEvalMatch = UNSAFE_DOM_EVAL_RE.exec(content)
      if (domEvalMatch) {
        violations.push({
          checkId: 'arch_boundaries',
          severity: 'error',
          file: rel,
          line: lineNumberAt(content, domEvalMatch.index),
          rule: 'arch-boundaries/unsafe-eval-or-dom',
          message:
            'Unsafe DOM sink or dynamic code execution (eval/new Function/outerHTML) is forbidden',
          fixHint: 'Replace unsafe DOM/eval usage with explicit safe DOM APIs or static logic'
        })
      }
    }

    // Apply pinned-base / candidate custom boundary rules (including resolved `#...` and package self-reference targets!)
    for (const rule of customRules) {
      if (!rule.fromPatterns.some((pat) => matchesPattern(rel, pat))) continue
      for (const imp of imports) {
        if (imp.isDynamicUnresolvable) continue
        const decodedSpec = decodeImportSpecifierPath(imp.specifier)
        const pkgRes = resolvePackageSpecifierTargets(rel, imp.specifier)
        if (isManifestRescanOnly && !pkgRes.resolved) continue
        const resolvedRel = imp.specifier.startsWith('.')
          ? resolveRelativeImportPath(rel, imp.specifier)
          : imp.specifier
        const resolvedDecodedRel = decodedSpec.startsWith('.')
          ? resolveRelativeImportPath(rel, decodedSpec)
          : decodedSpec
        const allCandidates = [
          imp.specifier,
          decodedSpec,
          resolvedRel,
          resolvedDecodedRel,
          ...pkgRes.targets
        ]
        const matched = rule.denyPatterns.some((deny) =>
          allCandidates.some((cand) => matchesPattern(cand, deny))
        )
        if (matched) {
          violations.push({
            checkId: 'arch_boundaries',
            severity: 'error',
            file: rel,
            line: imp.line,
            rule: 'arch-boundaries/pinned-base-rule',
            message:
              rule.message ||
              `Import "${imp.specifier}" violates pinned-base boundary rule (${rule.sourceFile})`,
            fixHint: `Remove forbidden import "${imp.specifier}" or respect ${rule.sourceFile}`
          })
        } else if (pkgRes.resolved && pkgRes.unresolvable && !isIsolatedFrame) {
          violations.push({
            checkId: 'arch_boundaries',
            severity: 'error',
            file: rel,
            line: imp.line,
            rule: 'arch-boundaries/unresolvable-import',
            message: `Import "${imp.specifier}" in ${rel} could not be resolved against package.json "imports"/"exports" while custom boundary rules apply (${rule.sourceFile})`,
            fixHint: `Verify package.json "imports"/"exports" mapping for "${imp.specifier}" respects ${rule.sourceFile}`
          })
        }
      }
    }
  }

  return violations
}

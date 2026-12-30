import { existsSync, lstatSync, readFileSync, statSync } from 'node:fs'
import { extname, join, posix, resolve } from 'node:path'
import { shellQuoteArg } from './audit.mjs'
import {
  assertSafePathInput,
  collectRepoFilesWithMeta,
  discoverTool,
  execSafe,
  gitShowFromBase,
  inspectGitContext,
  isJsTsFile,
  JS_TS_EXTENSIONS,
  normalizeRepoRelPath
} from './runtime.mjs'
import {
  detectTestRunnerProfile,
  extractImports,
  extractNodeTestScriptTargets,
  isDiscoverableTestFile,
  isPotentialTestFile,
  parseUnifiedDiff,
  scanAntiGamingAsync,
  scanArchBoundaries,
  scanCommentNoise,
  scanPathHygiene,
  syntheticAddedFile,
  syntheticModifiedFile
} from './scanners.mjs'

export const GATE_MAX_VIOLATIONS = 30
export const ALLOWED_REQUIRE_TOOLS = new Set(['oxlint', 'oxfmt', 'typecheck', 'tsc'])

const MAX_SCAN_FILE_BYTES = 2 * 1024 * 1024
const MAX_CHANGED_FILES_SCAN = 2000
const TS_EXTENSIONS = new Set(['.ts', '.tsx', '.mts', '.cts'])
const KNOWN_TEXT_SOURCE_EXTENSIONS = new Set([
  ...JS_TS_EXTENSIONS,
  '.py',
  '.json',
  '.jsonc',
  '.html',
  '.css',
  '.scss',
  '.md',
  '.yml',
  '.yaml',
  '.toml',
  '.sh',
  '.bash',
  '.zsh',
  '.txt',
  '.xml',
  '.svg'
])
const BINARY_EXTENSIONS = new Set([
  '.png',
  '.jpg',
  '.jpeg',
  '.gif',
  '.webp',
  '.ico',
  '.pdf',
  '.zip',
  '.gz',
  '.tar',
  '.woff',
  '.woff2',
  '.ttf',
  '.otf',
  '.mp3',
  '.mp4',
  '.wasm',
  '.exe',
  '.dll',
  '.so',
  '.dylib'
])

const HIGH_RISK_PATH_RE =
  /(?:^|\/)(?:agent-loft-plugin\.json|types\.ts|protocol\.ts|bot-bridge\.ts|main\.ts)$|^bin\/|(?:^|\/)(?:auth|security|storage)(?:\/|\.|$)/i

const versionCache = new Map()
const STRICT_VERSION_RE =
  /^(?:[A-Za-z0-9_-]+\s+)?(?:Version:?\s+)?v?(\d+\.\d+(?:\.\d+)?(?:-[0-9A-Za-z.-]+)?)$/i
const STRICT_TSC_VERSION_RE = /^(?:Version:?\s+)?(\d+\.\d+(?:\.\d+)?(?:-[0-9A-Za-z.-]+)?)$/i

function isStartupBlockError(res) {
  return Boolean(res.errorCode && res.errorCode !== 'ETIMEDOUT')
}

function isKnownTextSourceExt(relPath) {
  return KNOWN_TEXT_SOURCE_EXTENSIONS.has(extname(relPath).toLowerCase())
}

function isTsSourceFile(relPath) {
  return TS_EXTENSIONS.has(extname(relPath).toLowerCase())
}

function isLikelyBinary(relPath, content) {
  if (BINARY_EXTENSIONS.has(extname(relPath).toLowerCase())) return true
  if (isKnownTextSourceExt(relPath)) return false
  if (typeof content === 'string' && content.includes('\0')) return true
  return false
}

async function probeVersion(binPath, exec, env, home, opts = {}) {
  if (!binPath) return undefined
  const useCache = exec === execSafe && !opts.requireTscFormat
  if (useCache && versionCache.has(binPath)) return versionCache.get(binPath)
  const res = await exec(binPath, ['--version'], { timeout: 5_000, env, home })
  // Strictly accept ONLY exitCode === 0 and valid stdout version string; NEVER cache stderr or failures!
  if (res.exitCode !== 0 || res.timedOut || res.errorCode) {
    return undefined
  }
  const firstLine = (res.stdout || '').trim().split(/\r?\n/)[0]?.trim() || ''
  if (!firstLine || firstLine.length > 64) return undefined
  const re = opts.requireTscFormat ? STRICT_TSC_VERSION_RE : STRICT_VERSION_RE
  const match = re.exec(firstLine)
  if (!match) return undefined
  const version = match[1]
  if (!version || version.length > 32) return undefined
  if (useCache) versionCache.set(binPath, version)
  return version
}

function parseJsoncLoose(raw) {
  if (typeof raw !== 'string') return null
  let out = ''
  let state = 'code'
  for (let i = 0; i < raw.length; i++) {
    const ch = raw[i]
    const next = raw[i + 1] ?? ''
    if (state === 'string') {
      out += ch
      if (ch === '\\' && next) {
        out += next
        i++
      } else if (ch === '"') {
        state = 'code'
      }
      continue
    }
    if (state === 'lineComment') {
      if (ch === '\n') {
        state = 'code'
        out += '\n'
      }
      continue
    }
    if (state === 'blockComment') {
      if (ch === '*' && next === '/') {
        state = 'code'
        i++
      }
      continue
    }
    if (ch === '"') {
      state = 'string'
      out += ch
    } else if (ch === '/' && next === '/') {
      state = 'lineComment'
      i++
    } else if (ch === '/' && next === '*') {
      state = 'blockComment'
      i++
    } else {
      out += ch
    }
  }
  const noTrailingCommas = out.replace(/,\s*([}\]])/g, '$1')
  try {
    const parsed = JSON.parse(noTrailingCommas)
    return parsed && typeof parsed === 'object' ? parsed : null
  } catch {
    return null
  }
}

function lstatSafe(fullPath) {
  try {
    return lstatSync(fullPath)
  } catch {
    return null
  }
}

function splitContentLinesForValidation(content) {
  if (content.length === 0) return []
  if (content === '\n' || content === '\r\n') return ['']
  const normalized = content.endsWith('\n') ? content.replace(/\r?\n$/, '') : content
  return normalized.split(/\r?\n/)
}

function hasHunkLineMismatch(parsedEntry, scannableContent) {
  if (!parsedEntry || typeof scannableContent !== 'string') return false
  const diskLines = splitContentLinesForValidation(scannableContent)
  for (const hunk of parsedEntry.hunks || []) {
    if (hunk.newCount > 0) {
      if (hunk.newStart < 1 || hunk.newStart + hunk.newCount - 1 > diskLines.length) {
        return true
      }
    }
    for (const ctx of hunk.contextLines || []) {
      if (ctx.line < 1 || ctx.line > diskLines.length) return true
      if (diskLines[ctx.line - 1].replace(/\r$/, '') !== ctx.text.replace(/\r$/, '')) {
        return true
      }
    }
  }
  for (const entry of parsedEntry.addedLines || []) {
    if (entry.line < 1 || entry.line > diskLines.length) return true
    if (diskLines[entry.line - 1].replace(/\r$/, '') !== entry.text.replace(/\r$/, '')) {
      return true
    }
  }
  return false
}

function matchesTsconfigPattern(relPath, pattern) {
  if (typeof pattern !== 'string' || !pattern.trim()) return false
  const normFile = relPath.replace(/\\/g, '/').replace(/^\.\//, '')
  const normPat = pattern.trim().replace(/\\/g, '/').replace(/^\.\//, '').replace(/\/+$/, '')
  if (!normPat) return false
  if (!normPat.includes('*') && !normPat.includes('?')) {
    return normFile === normPat || normFile.startsWith(`${normPat}/`)
  }
  const escaped = normPat
    .replace(/[.+^${}()|[\]\\]/g, '\\$&')
    .replace(/\*\*\//g, '___GLOBSTAR_SLASH___')
    .replace(/\/\*\*/g, '___SLASH_GLOBSTAR___')
    .replace(/\*\*/g, '___GLOBSTAR___')
    .replace(/\*/g, '[^/]*')
    .replace(/\?/g, '[^/]')
    .replace(/___GLOBSTAR_SLASH___/g, '(?:.*/)?')
    .replace(/___SLASH_GLOBSTAR___/g, '(?:/.*)?')
    .replace(/___GLOBSTAR___/g, '.*')
  return new RegExp(`^${escaped}$`).test(normFile)
}

function resolveTsconfigRelativeRef(fromConfigRelPath, extendsSpec) {
  if (typeof extendsSpec !== 'string') return null
  const spec = extendsSpec.trim().replace(/\\/g, '/')
  if (!spec) return null
  if (!spec.startsWith('./') && !spec.startsWith('../') && !spec.startsWith('/')) {
    // Non-relative package extends (e.g. `@tsconfig/node20/tsconfig.json`)
    return null
  }
  const dir = posix.dirname(fromConfigRelPath.replace(/\\/g, '/'))
  const joined = spec.startsWith('/') ? spec.slice(1) : dir === '.' ? spec : posix.join(dir, spec)
  const normalized = posix.normalize(joined).replace(/^\.\//, '')
  if (!normalized || normalized.startsWith('..')) return null
  return normalized
}

function qualifyTsconfigPatterns(patterns, configRelPath) {
  if (!Array.isArray(patterns)) return undefined
  const dir = posix.dirname(configRelPath.replace(/\\/g, '/'))
  return patterns
    .filter((p) => typeof p === 'string' && p.trim().length > 0)
    .map((p) => {
      const cleaned = p.trim().replace(/\\/g, '/').replace(/^\.\//, '')
      if (dir === '.' || dir === '') return cleaned
      return posix.normalize(posix.join(dir, cleaned)).replace(/^\.\//, '')
    })
}

async function resolveTsconfigChain({
  targetPath,
  rootRelPath = 'tsconfig.json',
  sourceMode = 'disk',
  pinnedBaseSha,
  gitShowOpts
}) {
  const configFiles = new Set()
  const visited = new Set()
  let unverified = false

  const readConfigRaw = async (relPath) => {
    const candidates = relPath.endsWith('.json') ? [relPath] : [relPath, `${relPath}.json`]
    for (const candidate of candidates) {
      if (sourceMode === 'base') {
        if (!pinnedBaseSha) return { found: false, relPath: candidate, content: undefined }
        const shown = await gitShowFromBase(targetPath, pinnedBaseSha, candidate, {
          ...gitShowOpts,
          trustGitManifestPath: true
        })
        if (shown.error) {
          return { found: false, relPath: candidate, error: shown.error }
        }
        if (shown.exists && typeof shown.content === 'string') {
          return { found: true, relPath: candidate, content: shown.content }
        }
      } else {
        const full = join(targetPath, candidate)
        const lst = lstatSafe(full)
        if (lst && lst.isFile()) {
          try {
            return { found: true, relPath: candidate, content: readFileSync(full, 'utf8') }
          } catch (e) {
            return {
              found: false,
              relPath: candidate,
              error: e instanceof Error ? e.message : 'unreadable'
            }
          }
        }
      }
    }
    return { found: false, relPath: candidates[0], content: undefined }
  }

  const walk = async (relPath, depth) => {
    if (depth > 16) {
      unverified = true
      return null
    }
    const read = await readConfigRaw(relPath)
    if (read.error) {
      unverified = true
      return null
    }
    if (!read.found || typeof read.content !== 'string') {
      return null
    }
    const actualRel = read.relPath
    if (visited.has(actualRel)) return null
    visited.add(actualRel)
    configFiles.add(actualRel)

    const parsed = parseJsoncLoose(read.content)
    if (!parsed) {
      unverified = true
      return null
    }

    let merged = {}
    const extendsList =
      typeof parsed.extends === 'string'
        ? [parsed.extends]
        : Array.isArray(parsed.extends)
          ? parsed.extends.filter((x) => typeof x === 'string')
          : []

    for (const extSpec of extendsList) {
      const parentRel = resolveTsconfigRelativeRef(actualRel, extSpec)
      if (!parentRel) {
        // Non-repo package extends cannot be verified from pinned base alone
        if (sourceMode === 'base') unverified = true
        continue
      }
      const parentCfg = await walk(parentRel, depth + 1)
      if (!parentCfg) {
        unverified = true
        continue
      }
      merged = {
        ...merged,
        ...parentCfg,
        compilerOptions: {
          ...merged.compilerOptions,
          ...parentCfg.compilerOptions
        }
      }
    }

    const own = {}
    if (Array.isArray(parsed.files)) own.files = qualifyTsconfigPatterns(parsed.files, actualRel)
    if (Array.isArray(parsed.include))
      own.include = qualifyTsconfigPatterns(parsed.include, actualRel)
    if (Array.isArray(parsed.exclude))
      own.exclude = qualifyTsconfigPatterns(parsed.exclude, actualRel)
    if (parsed.compilerOptions && typeof parsed.compilerOptions === 'object') {
      own.compilerOptions = {
        ...merged.compilerOptions,
        ...parsed.compilerOptions
      }
    }
    return { ...merged, ...own }
  }

  const effectiveConfig = await walk(rootRelPath, 0)
  return { configFiles, effectiveConfig, unverified }
}

function isExplicitlyExcludedByPinnedBaseTsconfig(relPath, baseCfg) {
  if (!baseCfg || typeof baseCfg !== 'object') return false
  if (Array.isArray(baseCfg.exclude)) {
    if (baseCfg.exclude.some((pat) => matchesTsconfigPattern(relPath, pat))) {
      return true
    }
  }
  if (Array.isArray(baseCfg.files)) {
    const inFiles = baseCfg.files.some((pat) => matchesTsconfigPattern(relPath, pat))
    const inInclude = Array.isArray(baseCfg.include)
      ? baseCfg.include.some((pat) => matchesTsconfigPattern(relPath, pat))
      : false
    if (!inFiles && !inInclude) return true
  } else if (Array.isArray(baseCfg.include)) {
    if (!baseCfg.include.some((pat) => matchesTsconfigPattern(relPath, pat))) {
      return true
    }
  }
  return false
}

function parseOxlintOutput(stdout, targetPath) {
  const trimmed = (stdout || '').trim()
  if (!trimmed) return null
  let parsed
  try {
    parsed = JSON.parse(trimmed)
  } catch {
    const start = trimmed.indexOf('{')
    const end = trimmed.lastIndexOf('}')
    if (start < 0 || end <= start) return null
    try {
      parsed = JSON.parse(trimmed.slice(start, end + 1))
    } catch {
      return null
    }
  }
  if (!parsed || typeof parsed !== 'object' || !Array.isArray(parsed.diagnostics)) return null
  const diagnostics = parsed.diagnostics.map((d) => {
    const span = d?.labels?.[0]?.span
    const line = typeof span?.line === 'number' && span.line > 0 ? span.line : 1
    const column = typeof span?.column === 'number' && span.column > 0 ? span.column : undefined
    const severity = d?.severity === 'error' ? 'error' : 'warning'
    const rule = typeof d?.code === 'string' && d.code.trim() ? d.code.trim() : 'oxlint'
    const message =
      typeof d?.message === 'string' && d.message.trim() ? d.message.trim() : 'Oxlint diagnostic'
    const fixHint = typeof d?.help === 'string' && d.help.trim() ? d.help.trim() : message
    const file =
      normalizeRepoRelPath(typeof d?.filename === 'string' ? d.filename : '', targetPath) ||
      '(unknown)'
    return {
      checkId: 'oxlint',
      severity,
      file,
      line,
      ...(column !== undefined ? { column } : {}),
      rule,
      message,
      fixHint
    }
  })
  const numberOfFiles =
    typeof parsed.number_of_files === 'number' &&
    Number.isInteger(parsed.number_of_files) &&
    parsed.number_of_files >= 0
      ? parsed.number_of_files
      : undefined
  return { diagnostics, numberOfFiles }
}

export function parseOxlintJson(stdout, targetPath) {
  const out = parseOxlintOutput(stdout, targetPath)
  return out ? out.diagnostics : null
}

export function parseTscDiagnostics(output, targetPath) {
  const violations = []
  const re = /^(.+?)\((\d+),(\d+)\):\s+(error|warning)\s+(TS\d+):\s+(.+)$/
  for (const raw of (output || '').split(/\r?\n/)) {
    const m = re.exec(raw.trim())
    if (!m) continue
    violations.push({
      checkId: 'typecheck',
      severity: m[4] === 'error' ? 'error' : 'warning',
      file: normalizeRepoRelPath(m[1], targetPath),
      line: Number.parseInt(m[2], 10) || 1,
      column: Number.parseInt(m[3], 10) || 1,
      rule: m[5],
      message: m[6].trim(),
      fixHint: `Fix TypeScript ${m[5]} diagnostic`
    })
  }
  return violations
}

function normalizeRequireTools(list) {
  const set = new Set()
  for (const item of list || []) {
    if (typeof item !== 'string') continue
    for (const part of item.split(',')) {
      const cleaned = part.trim().toLowerCase()
      if (!cleaned) continue
      if (!ALLOWED_REQUIRE_TOOLS.has(cleaned)) {
        throw Object.assign(
          new Error(
            `Unknown required tool "${cleaned}". Allowed: ${[...ALLOWED_REQUIRE_TOOLS].join(', ')}`
          ),
          { code: 'invalid_params' }
        )
      }
      set.add(cleaned)
    }
  }
  return set
}

function readSafeFileDetailed(targetPath, relPath) {
  try {
    const full = join(targetPath, relPath)
    if (!existsSync(full)) return { status: 'missing', content: undefined }
    const st = statSync(full)
    if (!st.isFile()) return { status: 'not-file', content: undefined }
    if (st.size > MAX_SCAN_FILE_BYTES) {
      return {
        status: 'too-large',
        content: undefined,
        reason: `File exceeds ${Math.round(MAX_SCAN_FILE_BYTES / (1024 * 1024))} MiB gate scan limit (${st.size} bytes)`
      }
    }
    return { status: 'ok', content: readFileSync(full, 'utf8') }
  } catch (e) {
    return {
      status: 'unreadable',
      content: undefined,
      reason: `Unreadable file (${e instanceof Error ? e.message : 'I/O error'})`
    }
  }
}

function sortViolations(violations) {
  return [...violations].sort((a, b) => {
    if (a.severity !== b.severity) return a.severity === 'error' ? -1 : 1
    if (a.checkId !== b.checkId) return a.checkId.localeCompare(b.checkId)
    if (a.file !== b.file) return a.file.localeCompare(b.file)
    return a.line - b.line
  })
}

async function runOxlintCheck({ targetPath, jsFiles, requireTools, oxlintPath, env, home, exec }) {
  const start = Date.now()
  const required = requireTools.has('oxlint')
  const found = discoverTool('oxlint', { targetPath, explicitPath: oxlintPath, env, home })

  if (!found.path) {
    const durationMs = Math.max(0, Date.now() - start)
    const reason = found.missingExplicitPath
      ? 'Configured oxlint path is not executable'
      : 'oxlint binary not found in explicit path, repo node_modules, PATH, or shared qa-deps'
    if (required) {
      return {
        check: {
          id: 'oxlint',
          label: 'Oxlint',
          status: 'fail',
          durationMs,
          summary: reason,
          violationCount: 1,
          skippedReason: reason,
          installHint: 'npm i -D oxlint'
        },
        violations: [
          {
            checkId: 'oxlint',
            severity: 'error',
            file: '.',
            line: 1,
            rule: 'oxlint/missing-tool',
            message: reason,
            fixHint: 'Install oxlint or configure oxlintPath / COGNIVEIN_OXLINT_PATH'
          }
        ],
        blockedByMissingTool: true
      }
    }
    return {
      check: {
        id: 'oxlint',
        label: 'Oxlint',
        status: 'skip',
        durationMs,
        summary: 'Skipped (oxlint binary not found)',
        violationCount: 0,
        skippedReason: reason,
        installHint: 'npm i -D oxlint'
      },
      violations: [],
      blockedByMissingTool: false
    }
  }

  const toolVersion = await probeVersion(found.path, exec, env, home)

  // Never invoke oxlint on an empty file set (it exits 1 on empty targets).
  // Required tool MUST NOT silently pass when 0 target files were executed; optional explicitly skips.
  if (jsFiles.length === 0) {
    const reason = 'No changed JS/TS files to lint (expected >= 1 target file)'
    if (required) {
      return {
        check: {
          id: 'oxlint',
          label: 'Oxlint',
          status: 'fail',
          durationMs: Math.max(0, Date.now() - start),
          ...(toolVersion ? { toolVersion } : {}),
          summary: `Required oxlint did not execute (0/${jsFiles.length} JS/TS targets)`,
          violationCount: 1,
          skippedReason: reason
        },
        violations: [
          {
            checkId: 'oxlint',
            severity: 'error',
            file: '.',
            line: 1,
            rule: 'oxlint/no-targets-executed',
            message: 'Required tool oxlint did not execute because 0 JS/TS target files were found',
            fixHint: 'Ensure JS/TS targets exist or omit oxlint from requireTools for non-JS diffs'
          }
        ],
        blockedByMissingTool: true
      }
    }
    return {
      check: {
        id: 'oxlint',
        label: 'Oxlint',
        status: 'skip',
        durationMs: Math.max(0, Date.now() - start),
        ...(toolVersion ? { toolVersion } : {}),
        summary: 'Skipped (0 JS/TS files to lint)',
        violationCount: 0,
        skippedReason: reason
      },
      violations: [],
      blockedByMissingTool: false
    }
  }

  const execStart = Date.now()
  const res = await exec(found.path, ['--format', 'json', '--', ...jsFiles], {
    cwd: targetPath,
    env,
    home
  })
  const durationMs = Math.max(0, Date.now() - execStart)

  if (res.timedOut || res.errorCode === 'ETIMEDOUT') {
    const msg = `Oxlint execution timed out after ${durationMs}ms`
    return {
      check: {
        id: 'oxlint',
        label: 'Oxlint',
        status: 'fail',
        durationMs,
        ...(toolVersion ? { toolVersion } : {}),
        summary: msg,
        violationCount: 1
      },
      violations: [
        {
          checkId: 'oxlint',
          severity: 'error',
          file: '.',
          line: 1,
          rule: 'oxlint/timeout',
          message: msg,
          fixHint: 'Reduce scope or inspect stalled oxlint process'
        }
      ],
      blockedByMissingTool: true
    }
  }

  if (isStartupBlockError(res)) {
    const msg = `Oxlint execution blocked (${res.errorCode})`
    return {
      check: {
        id: 'oxlint',
        label: 'Oxlint',
        status: 'fail',
        durationMs,
        ...(toolVersion ? { toolVersion } : {}),
        summary: msg,
        violationCount: 1
      },
      violations: [
        {
          checkId: 'oxlint',
          severity: 'error',
          file: '.',
          line: 1,
          rule: 'oxlint/exec-blocked',
          message: msg,
          fixHint: 'Verify execute permissions and binary integrity for oxlint'
        }
      ],
      blockedByMissingTool: true
    }
  }

  const parsed = parseOxlintOutput(res.stdout, targetPath)
  if (parsed !== null) {
    const diagnostics = parsed.diagnostics
    const actualScanned = parsed.numberOfFiles
    const errors = diagnostics.filter((v) => v.severity === 'error').length
    const warnings = diagnostics.filter((v) => v.severity === 'warning').length
    const violations = [...diagnostics]
    let coverageBlocked = false
    let coverageMismatchNote

    if (actualScanned === undefined) {
      coverageBlocked = required
      violations.push({
        checkId: 'oxlint',
        severity: 'error',
        file: '.',
        line: 1,
        rule: 'oxlint/coverage-unverified',
        message: `Oxlint JSON output omitted number_of_files (expected ${jsFiles.length} target file(s))`,
        fixHint: 'Upgrade oxlint or verify --format json reports number_of_files'
      })
    } else if (actualScanned < jsFiles.length) {
      coverageBlocked = true
      violations.push({
        checkId: 'oxlint',
        severity: 'error',
        file: '.',
        line: 1,
        rule: 'oxlint/partial-coverage',
        message: `Oxlint scanned ${actualScanned} of ${jsFiles.length} target file(s); ${jsFiles.length - actualScanned} file(s) were skipped (e.g. via ignorePatterns)`,
        fixHint:
          'Remove changed files from oxlint ignorePatterns so every changed JS/TS file is linted'
      })
    } else if (actualScanned > jsFiles.length) {
      if (required) {
        coverageBlocked = true
        violations.push({
          checkId: 'oxlint',
          severity: 'error',
          file: '.',
          line: 1,
          rule: 'oxlint/coverage-unverified',
          message: `Oxlint scanned ${actualScanned} file(s), which does not match expected target count (${jsFiles.length})`,
          fixHint: 'Verify oxlint arguments and configuration scan only the intended target files'
        })
      } else {
        coverageMismatchNote = `Oxlint reported ${actualScanned} scanned files for ${jsFiles.length} target(s); manual review required`
      }
    }

    // Respect real non-zero exit codes (including strict warning flags or CLI/config errors)
    const failed =
      res.exitCode !== 0 || errors > 0 || violations.some((v) => v.severity === 'error')
    if (failed && violations.length === 0) {
      violations.push({
        checkId: 'oxlint',
        severity: 'error',
        file: '.',
        line: 1,
        rule: 'oxlint/exec-error',
        message: `Oxlint exited with code ${res.exitCode}`,
        fixHint: 'Check oxlint configuration and run oxlint --format json . locally'
      })
    }
    const summary = coverageBlocked
      ? `Oxlint coverage mismatch: scanned ${actualScanned ?? 'unknown'}/${jsFiles.length} file(s)`
      : failed && diagnostics.length === 0
        ? `Oxlint exited with code ${res.exitCode}`
        : `${actualScanned ?? jsFiles.length} file(s): ${errors} error(s), ${warnings} warning(s)`
    return {
      check: {
        id: 'oxlint',
        label: 'Oxlint',
        status: failed ? 'fail' : 'pass',
        durationMs,
        ...(toolVersion ? { toolVersion } : {}),
        summary,
        violationCount: violations.length
      },
      violations,
      blockedByMissingTool: coverageBlocked,
      coverageMismatchNote
    }
  }

  const structuredMsg = `Oxlint failed to produce valid JSON output (exit code ${res.exitCode})`
  return {
    check: {
      id: 'oxlint',
      label: 'Oxlint',
      status: 'fail',
      durationMs,
      ...(toolVersion ? { toolVersion } : {}),
      summary: structuredMsg,
      violationCount: 1
    },
    violations: [
      {
        checkId: 'oxlint',
        severity: 'error',
        file: '.',
        line: 1,
        rule: 'oxlint/exec-error',
        message: structuredMsg,
        fixHint: 'Verify oxlint installation, config syntax, and Node runtime availability'
      }
    ],
    blockedByMissingTool: false
  }
}

function resolveRelativeTsImportCandidates(fromRelFile, specifier) {
  const clean = String(specifier || '').split(/[?#]/)[0]
  if (!clean.startsWith('.')) return []
  const dir = posix.dirname(fromRelFile.replace(/\\/g, '/'))
  const joined = dir === '.' ? clean : posix.join(dir, clean)
  const norm = posix.normalize(joined).replace(/^\.\//, '')
  if (!norm || norm.startsWith('..')) return []
  const out = new Set([norm])
  const ext = extname(norm).toLowerCase()
  if (ext === '.js') {
    const stem = norm.slice(0, -3)
    out.add(`${stem}.ts`)
    out.add(`${stem}.tsx`)
    out.add(`${stem}.d.ts`)
  } else if (ext === '.mjs') {
    const stem = norm.slice(0, -4)
    out.add(`${stem}.mts`)
    out.add(`${stem}.d.mts`)
  } else if (ext === '.cjs') {
    const stem = norm.slice(0, -4)
    out.add(`${stem}.cts`)
    out.add(`${stem}.d.cts`)
  } else if (ext === '.jsx') {
    out.add(`${norm.slice(0, -4)}.tsx`)
  } else if (!ext) {
    out.add(`${norm}.ts`)
    out.add(`${norm}.tsx`)
    out.add(`${norm}.mts`)
    out.add(`${norm}.cts`)
    out.add(`${norm}.d.ts`)
    out.add(`${norm}/index.ts`)
    out.add(`${norm}/index.tsx`)
    out.add(`${norm}/index.mts`)
    out.add(`${norm}/index.cts`)
  }
  return [...out]
}

async function findTransitivelyImportedBaseTsFiles({
  targetPath,
  pinnedBaseSha,
  gitShowOpts,
  seedFiles,
  candidateTargets
}) {
  const droppedFromBase = new Set()
  if (!pinnedBaseSha || candidateTargets.size === 0 || seedFiles.length === 0) {
    return droppedFromBase
  }
  const visited = new Set()
  const queue = [...new Set(seedFiles.filter((f) => isJsTsFile(f)))]
  const maxNodes = 200
  let processed = 0

  while (queue.length > 0 && processed < maxNodes && droppedFromBase.size < candidateTargets.size) {
    const cur = queue.shift()
    if (!cur || visited.has(cur)) continue
    visited.add(cur)
    processed++

    const shown = await gitShowFromBase(targetPath, pinnedBaseSha, cur, {
      ...gitShowOpts,
      trustGitManifestPath: true
    })
    if (shown.error || !shown.exists || typeof shown.content !== 'string') continue

    const imports = extractImports(shown.content)
    for (const imp of imports) {
      if (!imp.specifier || imp.isDynamicUnresolvable) continue
      const candidates = resolveRelativeTsImportCandidates(cur, imp.specifier)
      for (const cand of candidates) {
        if (candidateTargets.has(cand)) {
          droppedFromBase.add(cand)
        }
        if (!visited.has(cand) && isJsTsFile(cand)) {
          queue.push(cand)
        }
      }
    }
  }
  return droppedFromBase
}

async function runTypecheckCheck({
  targetPath,
  tsTargetFiles = [],
  effectiveChangedFiles = [],
  tsconfigChanged = false,
  baseTsconfigChain = null,
  isGitRepo = false,
  pinnedBaseSha,
  gitShowOpts,
  requireTools,
  tscPath,
  env,
  home,
  exec
}) {
  const start = Date.now()
  const required = requireTools.has('typecheck') || requireTools.has('tsc')
  const tsconfigPath = join(targetPath, 'tsconfig.json')

  if (!existsSync(tsconfigPath)) {
    const durationMs = Math.max(0, Date.now() - start)
    const reason = 'No tsconfig.json found in target repository'
    if (required) {
      return {
        check: {
          id: 'typecheck',
          label: 'TypeScript',
          status: 'fail',
          durationMs,
          summary: reason,
          violationCount: 1,
          skippedReason: reason
        },
        violations: [
          {
            checkId: 'typecheck',
            severity: 'error',
            file: 'tsconfig.json',
            line: 1,
            rule: 'typecheck/missing-tsconfig',
            message: reason,
            fixHint: 'Add tsconfig.json or omit typecheck from requireTools'
          }
        ],
        blockedByMissingTool: true
      }
    }
    return {
      check: {
        id: 'typecheck',
        label: 'TypeScript',
        status: 'skip',
        durationMs,
        summary: 'Skipped (no tsconfig.json)',
        violationCount: 0,
        skippedReason: reason
      },
      violations: [],
      blockedByMissingTool: false
    }
  }

  const found = discoverTool('tsc', { targetPath, explicitPath: tscPath, env, home })
  if (!found.path) {
    const durationMs = Math.max(0, Date.now() - start)
    const reason =
      'tsc binary not found in explicit path, repo node_modules, PATH, or shared qa-deps'
    if (required) {
      return {
        check: {
          id: 'typecheck',
          label: 'TypeScript',
          status: 'fail',
          durationMs,
          summary: reason,
          violationCount: 1,
          skippedReason: reason,
          installHint: 'npm i -D typescript'
        },
        violations: [
          {
            checkId: 'typecheck',
            severity: 'error',
            file: '.',
            line: 1,
            rule: 'typecheck/missing-tool',
            message: reason,
            fixHint: 'Install typescript or set COGNIVEIN_TSC_PATH'
          }
        ],
        blockedByMissingTool: true
      }
    }
    return {
      check: {
        id: 'typecheck',
        label: 'TypeScript',
        status: 'skip',
        durationMs,
        summary: 'Skipped (tsc binary not found)',
        violationCount: 0,
        skippedReason: reason,
        installHint: 'npm i -D typescript'
      },
      violations: [],
      blockedByMissingTool: false
    }
  }

  const toolVersion = await probeVersion(found.path, exec, env, home, { requireTscFormat: true })
  const execStart = Date.now()
  const res = await exec(found.path, ['--noEmit', '--pretty', 'false'], {
    cwd: targetPath,
    env,
    home,
    timeout: 60_000
  })
  const durationMs = Math.max(0, Date.now() - execStart)

  if (res.timedOut || res.errorCode === 'ETIMEDOUT') {
    const msg = `tsc --noEmit timed out after ${durationMs}ms`
    return {
      check: {
        id: 'typecheck',
        label: 'TypeScript',
        status: 'fail',
        durationMs,
        ...(toolVersion ? { toolVersion } : {}),
        summary: msg,
        violationCount: 1
      },
      violations: [
        {
          checkId: 'typecheck',
          severity: 'error',
          file: 'tsconfig.json',
          line: 1,
          rule: 'typecheck/timeout',
          message: msg,
          fixHint: 'Run tsc --noEmit locally to inspect compiler hang'
        }
      ],
      blockedByMissingTool: true
    }
  }

  if (isStartupBlockError(res)) {
    const msg = `TypeScript compiler execution blocked (${res.errorCode})`
    return {
      check: {
        id: 'typecheck',
        label: 'TypeScript',
        status: 'fail',
        durationMs,
        ...(toolVersion ? { toolVersion } : {}),
        summary: msg,
        violationCount: 1
      },
      violations: [
        {
          checkId: 'typecheck',
          severity: 'error',
          file: 'tsconfig.json',
          line: 1,
          rule: 'typecheck/exec-blocked',
          message: msg,
          fixHint: 'Verify execute permissions and binary integrity for tsc'
        }
      ],
      blockedByMissingTool: true
    }
  }

  const combined = `${res.stdout || ''}\n${res.stderr || ''}`
  const parsed = parseTscDiagnostics(combined, targetPath)

  if (res.exitCode === 0) {
    // 1. Verify tsc binary reported a genuine TypeScript version (rejects no-op binaries like /usr/bin/true)
    if (!toolVersion) {
      const msg =
        'TypeScript binary did not report a valid version via --version; refusing to trust exit 0'
      return {
        check: {
          id: 'typecheck',
          label: 'TypeScript',
          status: 'fail',
          durationMs,
          summary: msg,
          violationCount: 1
        },
        violations: [
          {
            checkId: 'typecheck',
            severity: 'error',
            file: 'tsconfig.json',
            line: 1,
            rule: 'typecheck/exec-blocked',
            message: msg,
            fixHint: 'Configure a genuine TypeScript compiler binary (tsc)'
          }
        ],
        blockedByMissingTool: true
      }
    }

    // 2. Reject contradictory exit 0 when structured TS error lines are present
    const hasTsErrorLines =
      parsed.some((v) => v.severity === 'error') || /\berror\s+TS\d+:/i.test(combined)
    if (hasTsErrorLines) {
      const violations = [
        ...parsed,
        {
          checkId: 'typecheck',
          severity: 'error',
          file: 'tsconfig.json',
          line: 1,
          rule: 'typecheck/contradictory-output',
          message: 'tsc exited with code 0 despite reporting TypeScript compiler error diagnostics',
          fixHint: 'Verify the tsc executable and resolve all reported TypeScript errors'
        }
      ]
      return {
        check: {
          id: 'typecheck',
          label: 'TypeScript',
          status: 'fail',
          durationMs,
          toolVersion,
          summary: `Contradictory tsc output: exit 0 with ${parsed.length || 1} error diagnostic(s)`,
          violationCount: violations.length
        },
        violations,
        blockedByMissingTool: true
      }
    }

    // 3. Inspect effective config via read-only `tsc --showConfig -p tsconfig.json`
    const showCfgRes = await exec(found.path, ['--showConfig', '-p', 'tsconfig.json'], {
      cwd: targetPath,
      env,
      home,
      timeout: 30_000
    })
    let showCfgObj = null
    if (showCfgRes.exitCode === 0 && showCfgRes.stdout.trim()) {
      try {
        const maybe = JSON.parse(showCfgRes.stdout.trim())
        if (maybe && typeof maybe === 'object' && !Array.isArray(maybe)) {
          showCfgObj = maybe
        }
      } catch {
        showCfgObj = null
      }
    }
    if (!showCfgObj) {
      const msg =
        'Unable to verify effective TypeScript configuration via tsc --showConfig -p tsconfig.json'
      return {
        check: {
          id: 'typecheck',
          label: 'TypeScript',
          status: 'fail',
          durationMs: Math.max(0, Date.now() - execStart),
          toolVersion,
          summary: msg,
          violationCount: 1
        },
        violations: [
          {
            checkId: 'typecheck',
            severity: 'error',
            file: 'tsconfig.json',
            line: 1,
            rule: 'typecheck/config-unverified',
            message: msg,
            fixHint:
              'Ensure tsc is a genuine TypeScript compiler and tsconfig.json is valid and readable'
          }
        ],
        blockedByMissingTool: true
      }
    }

    if (showCfgObj.compilerOptions && showCfgObj.compilerOptions.noCheck === true) {
      const msg = 'TypeScript compilerOptions.noCheck is true, disabling type checking'
      return {
        check: {
          id: 'typecheck',
          label: 'TypeScript',
          status: 'fail',
          durationMs: Math.max(0, Date.now() - execStart),
          toolVersion,
          summary: msg,
          violationCount: 1
        },
        violations: [
          {
            checkId: 'typecheck',
            severity: 'error',
            file: 'tsconfig.json',
            line: 1,
            rule: 'typecheck/nocheck-disabled',
            message: msg,
            fixHint: 'Remove compilerOptions.noCheck: true from tsconfig.json so type checking runs'
          }
        ],
        blockedByMissingTool: true
      }
    }

    // 4. Verify every changed TS file is actually included in compiled files (`--listFilesOnly` & `--showConfig` consistency)
    let coverageMismatchNote
    if (tsTargetFiles.length > 0) {
      const showConfigFileSet = new Set()
      if (Array.isArray(showCfgObj.files)) {
        for (const f of showCfgObj.files) {
          if (typeof f === 'string' && f.trim()) {
            const norm = normalizeRepoRelPath(f.trim(), targetPath)
            if (norm && !norm.startsWith('..')) showConfigFileSet.add(norm)
          }
        }
      }
      const listRes = await exec(
        found.path,
        ['--listFilesOnly', '--noEmit', '-p', 'tsconfig.json'],
        {
          cwd: targetPath,
          env,
          home,
          timeout: 30_000
        }
      )
      const listFilesSet = new Set()
      const listOk =
        listRes.exitCode === 0 &&
        !listRes.timedOut &&
        !listRes.errorCode &&
        Boolean(listRes.stdout.trim())
      if (listOk) {
        for (const rawLine of listRes.stdout.split(/\r?\n/)) {
          const trimmed = rawLine.trim()
          if (!trimmed) continue
          const norm = normalizeRepoRelPath(trimmed, targetPath)
          if (norm && !norm.startsWith('..')) listFilesSet.add(norm)
        }
      }

      if (!listOk || listFilesSet.size === 0) {
        if (required || showConfigFileSet.size === 0) {
          const msg = 'Unable to verify compiled TypeScript file list via tsc --listFilesOnly'
          return {
            check: {
              id: 'typecheck',
              label: 'TypeScript',
              status: 'fail',
              durationMs: Math.max(0, Date.now() - execStart),
              toolVersion,
              summary: msg,
              violationCount: 1
            },
            violations: [
              {
                checkId: 'typecheck',
                severity: 'error',
                file: 'tsconfig.json',
                line: 1,
                rule: 'typecheck/coverage-unverified',
                message: msg,
                fixHint: 'Run tsc --listFilesOnly --noEmit -p tsconfig.json locally'
              }
            ],
            blockedByMissingTool: true
          }
        }
        coverageMismatchNote =
          'tsc --listFilesOnly failed while --showConfig succeeded; manual review required'
      } else if (showConfigFileSet.size > 0) {
        // Verify consistency: every repo file claimed by --showConfig MUST appear in --listFilesOnly
        const omittedFromList = [...showConfigFileSet].filter((f) => !listFilesSet.has(f))
        if (omittedFromList.length > 0) {
          if (required) {
            const sample = omittedFromList.slice(0, 5).join(', ')
            const msg = `Contradictory tsc output: --listFilesOnly omitted ${omittedFromList.length} file(s) listed by --showConfig (${sample})`
            return {
              check: {
                id: 'typecheck',
                label: 'TypeScript',
                status: 'fail',
                durationMs: Math.max(0, Date.now() - execStart),
                toolVersion,
                summary: msg,
                violationCount: omittedFromList.length
              },
              violations: omittedFromList.map((file) => ({
                checkId: 'typecheck',
                severity: 'error',
                file,
                line: 1,
                rule: 'typecheck/contradictory-output',
                message: `File ${file} was listed by tsc --showConfig but omitted by tsc --listFilesOnly`,
                fixHint:
                  'Verify the tsc binary and run tsc --showConfig and tsc --listFilesOnly locally'
              })),
              blockedByMissingTool: true
            }
          }
          coverageMismatchNote = `tsc --listFilesOnly omitted ${omittedFromList.length} file(s) listed by --showConfig; manual review required`
        }
      }

      // Use actual compiled files from --listFilesOnly (never silently union with --showConfig to mask omissions)
      const compiledFileSet = listOk && listFilesSet.size > 0 ? listFilesSet : showConfigFileSet

      let resolvedBaseChain = baseTsconfigChain
      let baseChainLoaded = Boolean(baseTsconfigChain)
      const getBaseTsconfigChain = async () => {
        if (baseChainLoaded) return resolvedBaseChain
        baseChainLoaded = true
        if (!tsconfigChanged && isGitRepo && pinnedBaseSha) {
          resolvedBaseChain = await resolveTsconfigChain({
            targetPath,
            rootRelPath: 'tsconfig.json',
            sourceMode: 'base',
            pinnedBaseSha,
            gitShowOpts
          })
        }
        return resolvedBaseChain
      }

      const uncovered = []
      const baseExcludedCandidates = []
      for (const rel of tsTargetFiles) {
        if (compiledFileSet.has(rel)) continue
        const baseChain = await getBaseTsconfigChain()
        if (
          !tsconfigChanged &&
          baseChain &&
          !baseChain.unverified &&
          baseChain.effectiveConfig &&
          isExplicitlyExcludedByPinnedBaseTsconfig(rel, baseChain.effectiveConfig)
        ) {
          baseExcludedCandidates.push(rel)
          continue
        }
        uncovered.push(rel)
      }

      // Check whether any base-excluded changed TS file WAS transitively included via base imports
      // (e.g. `tsconfig.json` had `files: ["src/ok.ts"]` which imported `./a` in base, and candidate
      // removed the import while also editing `src/a.ts` -> must NOT silently pass as low-risk!).
      const transitiveExcludedViolations = []
      if (baseExcludedCandidates.length > 0 && isGitRepo && pinnedBaseSha) {
        const seedFiles = [
          ...showConfigFileSet,
          ...compiledFileSet,
          ...effectiveChangedFiles.filter(
            (f) => isJsTsFile(f) && !baseExcludedCandidates.includes(f)
          )
        ]
        const droppedFromBase = await findTransitivelyImportedBaseTsFiles({
          targetPath,
          pinnedBaseSha,
          gitShowOpts,
          seedFiles,
          candidateTargets: new Set(baseExcludedCandidates)
        })
        if (droppedFromBase.size > 0) {
          const droppedList = [...droppedFromBase].sort()
          for (const file of droppedList) {
            transitiveExcludedViolations.push({
              checkId: 'typecheck',
              severity: 'warning',
              file,
              line: 1,
              rule: 'typecheck/transitive-exclusion',
              message: `Changed TypeScript file ${file} was transitively compiled via pinned-base imports but is no longer included in tsc --listFilesOnly; manual review required`,
              fixHint:
                'Verify whether dropping imports to this modified TypeScript file is intentional or keep it covered by tsconfig.json'
            })
          }
          const note = `Transitively compiled TS file(s) dropped from tsc --listFilesOnly after candidate edits: ${droppedList.slice(0, 5).join(', ')}`
          coverageMismatchNote = coverageMismatchNote ? `${coverageMismatchNote}; ${note}` : note
        }
      }

      if (uncovered.length > 0) {
        const sample = uncovered.slice(0, 5).join(', ')
        const msg = `TypeScript --noEmit did not cover ${uncovered.length} changed TS file(s): ${sample}`
        return {
          check: {
            id: 'typecheck',
            label: 'TypeScript',
            status: 'fail',
            durationMs: Math.max(0, Date.now() - execStart),
            toolVersion,
            summary: msg,
            violationCount: uncovered.length
          },
          violations: uncovered.map((file) => ({
            checkId: 'typecheck',
            severity: 'error',
            file,
            line: 1,
            rule: 'typecheck/partial-coverage',
            message: `Changed TypeScript file ${file} was excluded from tsc --noEmit compilation`,
            fixHint:
              'Restore tsconfig.json (and any extended base config) include/exclude/files so every changed TypeScript file is typechecked'
          })),
          blockedByMissingTool: true
        }
      }

      if (transitiveExcludedViolations.length > 0) {
        return {
          check: {
            id: 'typecheck',
            label: 'TypeScript',
            status: 'pass',
            durationMs: Math.max(0, Date.now() - execStart),
            toolVersion,
            summary: `tsc --noEmit passed with ${transitiveExcludedViolations.length} transitive coverage warning(s)`,
            violationCount: transitiveExcludedViolations.length
          },
          violations: transitiveExcludedViolations,
          blockedByMissingTool: false,
          coverageMismatchNote
        }
      }
    }

    return {
      check: {
        id: 'typecheck',
        label: 'TypeScript',
        status: 'pass',
        durationMs: Math.max(0, Date.now() - execStart),
        toolVersion,
        summary: 'tsc --noEmit passed (0 errors)',
        violationCount: 0
      },
      violations: [],
      blockedByMissingTool: false,
      coverageMismatchNote
    }
  }

  const violations =
    parsed.length > 0
      ? parsed
      : [
          {
            checkId: 'typecheck',
            severity: 'error',
            file: 'tsconfig.json',
            line: 1,
            rule: 'typecheck/tsc-error',
            message: `TypeScript compiler failed without structured diagnostics (exit code ${res.exitCode})`,
            fixHint:
              'Run tsc --noEmit locally to inspect compiler configuration or environment errors'
          }
        ]
  return {
    check: {
      id: 'typecheck',
      label: 'TypeScript',
      status: 'fail',
      durationMs,
      ...(toolVersion ? { toolVersion } : {}),
      summary: `tsc --noEmit failed (${violations.length} error(s))`,
      violationCount: violations.length
    },
    violations,
    blockedByMissingTool: false
  }
}

function findTargetFilesInOxfmtStderr(stderrText, targetPath, targetFileSet) {
  if (!stderrText || targetFileSet.size === 0) return []
  const found = new Set(parseOxfmtCheckOutput(stderrText, targetPath, targetFileSet).driftingFiles)
  // Also match canonical target paths appearing as standalone path tokens in stderr lines,
  // strictly returning ONLY canonical paths from targetFileSet (NEVER copying raw stderr text).
  const normalizedStderr = stderrText.replace(/\\/g, '/')
  for (const target of targetFileSet) {
    if (found.has(target)) continue
    const escaped = target.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')
    const re = new RegExp(`(?:^|[\\s'"\`(,])${escaped}(?=$|[\\s'"\`):,])`, 'm')
    if (re.test(normalizedStderr)) {
      found.add(target)
    }
  }
  return [...found].sort()
}

function parseOxfmtCheckOutput(stdoutOnly, targetPath, targetFileSet) {
  let checkedFiles
  const driftingFiles = []
  const seenDrift = new Set()
  for (const raw of (stdoutOnly || '').split(/\r?\n/)) {
    const line = raw.trim()
    if (!line) continue
    const finMatch = /\bFinished in [^\n]+ on (\d+) files?\b/i.exec(line)
    if (finMatch) {
      checkedFiles = Number.parseInt(finMatch[1], 10)
      continue
    }
    if (
      line.startsWith('Checking formatting') ||
      line.startsWith('All matched files') ||
      line.startsWith('Format issues found')
    ) {
      continue
    }
    const fileMatch = /^(.+?)\s+\(\d+(?:\.\d+)?(?:ns|µs|us|ms|s)\)$/.exec(line)
    const candidateRaw = fileMatch ? fileMatch[1].trim() : line
    const normalized = normalizeRepoRelPath(candidateRaw, targetPath)
    // Strictly accept ONLY actual paths in targetFileSet; NEVER mistake arbitrary stderr/canary strings for filenames!
    if (normalized && targetFileSet.has(normalized) && !seenDrift.has(normalized)) {
      seenDrift.add(normalized)
      driftingFiles.push(normalized)
    }
  }
  return { checkedFiles, driftingFiles }
}

async function runOxfmtCheck({ targetPath, jsFiles, requireTools, oxfmtPath, env, home, exec }) {
  const start = Date.now()
  const required = requireTools.has('oxfmt')
  const found = discoverTool('oxfmt', { targetPath, explicitPath: oxfmtPath, env, home })

  if (!found.path) {
    const durationMs = Math.max(0, Date.now() - start)
    const reason = 'oxfmt binary not found'
    if (required) {
      return {
        check: {
          id: 'oxfmt',
          label: 'Oxfmt',
          status: 'fail',
          durationMs,
          summary: reason,
          violationCount: 1,
          skippedReason: reason,
          installHint: 'npm i -D oxfmt'
        },
        violations: [
          {
            checkId: 'oxfmt',
            severity: 'error',
            file: '.',
            line: 1,
            rule: 'oxfmt/missing-tool',
            message: reason,
            fixHint: 'Install oxfmt or set COGNIVEIN_OXFMT_PATH'
          }
        ],
        blockedByMissingTool: true
      }
    }
    return {
      check: {
        id: 'oxfmt',
        label: 'Oxfmt',
        status: 'skip',
        durationMs,
        summary: 'Optional formatter skipped (oxfmt binary not found)',
        violationCount: 0,
        skippedReason: reason,
        installHint: 'npm i -D oxfmt'
      },
      violations: [],
      blockedByMissingTool: false
    }
  }

  const toolVersion = await probeVersion(found.path, exec, env, home)

  if (jsFiles.length === 0) {
    const reason = 'No changed JS/TS files to format-check (expected >= 1 target file)'
    if (required) {
      return {
        check: {
          id: 'oxfmt',
          label: 'Oxfmt',
          status: 'fail',
          durationMs: Math.max(0, Date.now() - start),
          ...(toolVersion ? { toolVersion } : {}),
          summary: `Required oxfmt did not execute (0/${jsFiles.length} JS/TS targets)`,
          violationCount: 1,
          skippedReason: reason
        },
        violations: [
          {
            checkId: 'oxfmt',
            severity: 'error',
            file: '.',
            line: 1,
            rule: 'oxfmt/no-targets-executed',
            message: 'Required tool oxfmt did not execute because 0 JS/TS target files were found',
            fixHint: 'Ensure JS/TS targets exist or omit oxfmt from requireTools for non-JS diffs'
          }
        ],
        blockedByMissingTool: true
      }
    }
    return {
      check: {
        id: 'oxfmt',
        label: 'Oxfmt',
        status: 'skip',
        durationMs: Math.max(0, Date.now() - start),
        ...(toolVersion ? { toolVersion } : {}),
        summary: 'Skipped (0 JS/TS files to format-check)',
        violationCount: 0,
        skippedReason: reason
      },
      violations: [],
      blockedByMissingTool: false
    }
  }

  // Strictly read-only: use `oxfmt --check` (never bare `oxfmt`, never combining --check and --list-different)
  // so we verify the exact number of checked files against jsFiles.length and catch ignorePatterns skips.
  const execStart = Date.now()
  const res = await exec(found.path, ['--check', '--', ...jsFiles], {
    cwd: targetPath,
    env,
    home
  })
  const durationMs = Math.max(0, Date.now() - execStart)

  if (res.timedOut || res.errorCode === 'ETIMEDOUT') {
    const msg = `Oxfmt execution timed out after ${durationMs}ms`
    return {
      check: {
        id: 'oxfmt',
        label: 'Oxfmt',
        status: 'fail',
        durationMs,
        ...(toolVersion ? { toolVersion } : {}),
        summary: msg,
        violationCount: 1
      },
      violations: [
        {
          checkId: 'oxfmt',
          severity: 'error',
          file: '.',
          line: 1,
          rule: 'oxfmt/timeout',
          message: msg,
          fixHint: 'Inspect stalled oxfmt execution locally'
        }
      ],
      blockedByMissingTool: true
    }
  }

  if (isStartupBlockError(res)) {
    const msg = `Oxfmt execution blocked (${res.errorCode})`
    return {
      check: {
        id: 'oxfmt',
        label: 'Oxfmt',
        status: 'fail',
        durationMs,
        ...(toolVersion ? { toolVersion } : {}),
        summary: msg,
        violationCount: 1
      },
      violations: [
        {
          checkId: 'oxfmt',
          severity: 'error',
          file: '.',
          line: 1,
          rule: 'oxfmt/exec-blocked',
          message: msg,
          fixHint: 'Verify execute permissions and binary integrity for oxfmt'
        }
      ],
      blockedByMissingTool: true
    }
  }

  const targetFileSet = new Set(jsFiles.map((f) => normalizeRepoRelPath(f, targetPath)))
  const parsed = parseOxfmtCheckOutput(res.stdout || '', targetPath, targetFileSet)

  if (res.exitCode === 0) {
    const stderrContradictoryTargets = findTargetFilesInOxfmtStderr(
      res.stderr || '',
      targetPath,
      targetFileSet
    )
    if (parsed.driftingFiles.length > 0 || stderrContradictoryTargets.length > 0) {
      const violations = [
        ...parsed.driftingFiles.map((file) => ({
          checkId: 'oxfmt',
          severity: 'error',
          file,
          line: 1,
          rule: 'oxfmt/format',
          message: 'File formatting differs from oxfmt rules',
          fixHint: `Run oxfmt --write -- ${shellQuoteArg(file)}`
        })),
        ...(stderrContradictoryTargets.length > 0
          ? stderrContradictoryTargets.map((file) => ({
              checkId: 'oxfmt',
              severity: 'error',
              file,
              line: 1,
              rule: 'oxfmt/contradictory-output',
              message: `Oxfmt exited 0 despite stderr naming target file ${file} with contradictory formatting output`,
              fixHint: `Run oxfmt --check -- ${shellQuoteArg(file)} locally to verify formatting`
            }))
          : []),
        ...(parsed.driftingFiles.length > 0
          ? [
              {
                checkId: 'oxfmt',
                severity: 'error',
                file: '.',
                line: 1,
                rule: 'oxfmt/contradictory-output',
                message: `Oxfmt exited 0 despite reporting formatting drift on ${parsed.driftingFiles.length} target file(s)`,
                fixHint: 'Run oxfmt --check locally and verify oxfmt exit code behavior'
              }
            ]
          : [])
      ]
      const driftCount = new Set([...parsed.driftingFiles, ...stderrContradictoryTargets]).size
      return {
        check: {
          id: 'oxfmt',
          label: 'Oxfmt',
          status: 'fail',
          durationMs,
          ...(toolVersion ? { toolVersion } : {}),
          summary: `Contradictory oxfmt output: exit 0 with ${driftCount} conflicting target file(s)`,
          violationCount: violations.length
        },
        violations,
        blockedByMissingTool: true
      }
    }
    if (parsed.checkedFiles === undefined) {
      const msg = `Oxfmt did not report checked file count (expected ${jsFiles.length} target file(s))`
      return {
        check: {
          id: 'oxfmt',
          label: 'Oxfmt',
          status: 'fail',
          durationMs,
          ...(toolVersion ? { toolVersion } : {}),
          summary: msg,
          violationCount: 1
        },
        violations: [
          {
            checkId: 'oxfmt',
            severity: 'error',
            file: '.',
            line: 1,
            rule: 'oxfmt/coverage-unverified',
            message: msg,
            fixHint: 'Run oxfmt --check locally to verify every target file was checked'
          }
        ],
        blockedByMissingTool: required
      }
    }
    if (parsed.checkedFiles < jsFiles.length) {
      const msg = `Oxfmt checked ${parsed.checkedFiles} of ${jsFiles.length} target file(s); ${jsFiles.length - parsed.checkedFiles} file(s) were skipped (e.g. via ignorePatterns)`
      return {
        check: {
          id: 'oxfmt',
          label: 'Oxfmt',
          status: 'fail',
          durationMs,
          ...(toolVersion ? { toolVersion } : {}),
          summary: `Oxfmt coverage incomplete: checked ${parsed.checkedFiles}/${jsFiles.length} file(s)`,
          violationCount: 1
        },
        violations: [
          {
            checkId: 'oxfmt',
            severity: 'error',
            file: '.',
            line: 1,
            rule: 'oxfmt/partial-coverage',
            message: msg,
            fixHint:
              'Remove changed files from oxfmt ignorePatterns so every changed JS/TS file is format-checked'
          }
        ],
        blockedByMissingTool: true
      }
    }
    if (parsed.checkedFiles > jsFiles.length) {
      if (required) {
        const msg = `Oxfmt checked ${parsed.checkedFiles} file(s), which does not match expected target count (${jsFiles.length})`
        return {
          check: {
            id: 'oxfmt',
            label: 'Oxfmt',
            status: 'fail',
            durationMs,
            ...(toolVersion ? { toolVersion } : {}),
            summary: `Oxfmt coverage mismatch: checked ${parsed.checkedFiles}/${jsFiles.length} file(s)`,
            violationCount: 1
          },
          violations: [
            {
              checkId: 'oxfmt',
              severity: 'error',
              file: '.',
              line: 1,
              rule: 'oxfmt/coverage-unverified',
              message: msg,
              fixHint:
                'Verify oxfmt arguments and configuration check only the intended target files'
            }
          ],
          blockedByMissingTool: true
        }
      }
      return {
        check: {
          id: 'oxfmt',
          label: 'Oxfmt',
          status: 'pass',
          durationMs,
          ...(toolVersion ? { toolVersion } : {}),
          summary: `${parsed.checkedFiles} file(s) properly formatted`,
          violationCount: 0
        },
        violations: [],
        blockedByMissingTool: false,
        coverageMismatchNote: `Oxfmt reported ${parsed.checkedFiles} checked files for ${jsFiles.length} target(s); manual review required`
      }
    }
    return {
      check: {
        id: 'oxfmt',
        label: 'Oxfmt',
        status: 'pass',
        durationMs,
        ...(toolVersion ? { toolVersion } : {}),
        summary: `${parsed.checkedFiles} file(s) properly formatted`,
        violationCount: 0
      },
      violations: [],
      blockedByMissingTool: false
    }
  }

  const stderrTrim = (res.stderr || '').trim()

  // Syntax/parse errors, exit code >= 2, or missing file list MUST fail (never skip)
  if (
    res.exitCode !== 1 ||
    parsed.driftingFiles.length === 0 ||
    /error|parse|syntax|invalid|unexpected/i.test(stderrTrim)
  ) {
    const structuredMsg =
      res.exitCode === 2
        ? 'Oxfmt failed to format-check target files (exit code 2)'
        : `Oxfmt syntax/CLI error (exit code ${res.exitCode})`
    return {
      check: {
        id: 'oxfmt',
        label: 'Oxfmt',
        status: 'fail',
        durationMs,
        ...(toolVersion ? { toolVersion } : {}),
        summary: structuredMsg,
        violationCount: 1
      },
      violations: [
        {
          checkId: 'oxfmt',
          severity: 'error',
          file: '.',
          line: 1,
          rule: 'oxfmt/cli-error',
          message: structuredMsg,
          fixHint: 'Run oxfmt --check locally to resolve syntax or configuration errors'
        }
      ],
      blockedByMissingTool: false
    }
  }

  const violations = parsed.driftingFiles.map((file) => ({
    checkId: 'oxfmt',
    severity: 'error',
    file,
    line: 1,
    rule: 'oxfmt/format',
    message: 'File formatting differs from oxfmt rules',
    fixHint: `Run oxfmt --write -- ${shellQuoteArg(file)}`
  }))
  let coverageBlocked = false
  if (parsed.checkedFiles !== undefined && parsed.checkedFiles < jsFiles.length) {
    coverageBlocked = true
    violations.push({
      checkId: 'oxfmt',
      severity: 'error',
      file: '.',
      line: 1,
      rule: 'oxfmt/partial-coverage',
      message: `Oxfmt checked ${parsed.checkedFiles} of ${jsFiles.length} target file(s); ${jsFiles.length - parsed.checkedFiles} file(s) were skipped`,
      fixHint: 'Remove changed files from oxfmt ignorePatterns so all changed files are checked'
    })
  } else if (
    required &&
    parsed.checkedFiles !== undefined &&
    parsed.checkedFiles > jsFiles.length
  ) {
    coverageBlocked = true
    violations.push({
      checkId: 'oxfmt',
      severity: 'error',
      file: '.',
      line: 1,
      rule: 'oxfmt/coverage-unverified',
      message: `Oxfmt checked ${parsed.checkedFiles} file(s), expected exactly ${jsFiles.length} target file(s)`,
      fixHint: 'Verify oxfmt arguments and configuration check only the intended target files'
    })
  }

  return {
    check: {
      id: 'oxfmt',
      label: 'Oxfmt',
      status: 'fail',
      durationMs,
      ...(toolVersion ? { toolVersion } : {}),
      summary: `${parsed.driftingFiles.length} file(s) have formatting drift`,
      violationCount: violations.length
    },
    violations,
    blockedByMissingTool: coverageBlocked
  }
}

export async function runGateWithContext(options) {
  const totalStart = Date.now()
  const rawTarget = assertSafePathInput(options?.targetPath, 'targetPath')
  const targetPath = resolve(rawTarget)
  if (!existsSync(targetPath) || !statSync(targetPath).isDirectory()) {
    throw Object.assign(
      new Error(`Gate target directory does not exist or is unreadable: ${targetPath}`),
      {
        code: 'GATE_TARGET_MISSING'
      }
    )
  }

  const exec = options.exec ?? execSafe
  const env = options.env ?? process.env
  const home = options.home
  const requireTools = normalizeRequireTools(options.requireTools)

  const git = await inspectGitContext(targetPath, options.baseRef, {
    exec: options.exec,
    env,
    home,
    gitPath: options.gitPath,
    systemGitPaths: options.systemGitPaths
  })
  const parsedDiff = parseUnifiedDiff(git.diffText)
  const untrackedSet = new Set(git.untrackedFiles ?? [])
  const stagedDeleteUntrackedSet = new Set(git.stagedDeleteUntrackedConflicts ?? [])
  const typeChangedSet = new Set(git.typeChangedFiles ?? [])
  const deletedSet = new Set(git.deletedFiles ?? [])
  const renames = git.renames instanceof Map ? git.renames : new Map()

  // Detect Git `T` (file-type change symlink <-> regular file) which emits BOTH a deleted patch
  // and a new-file patch for the same path in `git diff`. Never treat a typechange as deleted!
  const liveDiffFiles = new Set(parsedDiff.filter((d) => !d.isDeleted).map((d) => d.file))
  for (const d of parsedDiff) {
    if (d.isDeleted && liveDiffFiles.has(d.file)) {
      typeChangedSet.add(d.file)
    }
  }
  // Remove superseded `isDeleted` half of typechange pairs so scanners see only the live entry
  for (let i = parsedDiff.length - 1; i >= 0; i--) {
    if (parsedDiff[i].isDeleted && typeChangedSet.has(parsedDiff[i].file)) {
      parsedDiff.splice(i, 1)
    }
  }

  for (const d of parsedDiff) {
    if (d.isDeleted && !untrackedSet.has(d.file) && !typeChangedSet.has(d.file)) {
      deletedSet.add(d.file)
    } else if (d.isDeleted && untrackedSet.has(d.file)) {
      stagedDeleteUntrackedSet.add(d.file)
    }
    if (d.oldFile && d.oldFile !== d.file && !d.isNew && !d.isDeleted) {
      renames.set(d.file, d.oldFile)
    }
  }
  for (const rel of untrackedSet) {
    deletedSet.delete(rel)
  }
  for (const rel of typeChangedSet) {
    deletedSet.delete(rel)
  }
  // ONLY exempt paths whose FINAL on-disk status is confirmed absent (neither regular file nor symlink!)
  for (const rel of Array.from(deletedSet)) {
    if (lstatSafe(join(targetPath, rel)) !== null) {
      deletedSet.delete(rel)
    }
  }

  const replaceOrPushDiffEntry = (entry) => {
    const idx = parsedDiff.findIndex((d) => d.file === entry.file)
    if (idx >= 0) parsedDiff[idx] = entry
    else parsedDiff.push(entry)
  }

  const incompleteViolations = []
  let blockedByIncomplete = false

  if (git.gitErrors && git.gitErrors.length > 0) {
    blockedByIncomplete = true
    for (const errMsg of git.gitErrors) {
      incompleteViolations.push({
        checkId: 'arch_boundaries',
        severity: 'error',
        file: '.',
        line: 1,
        rule: 'gate/git-diff-incomplete',
        message: `Git diff/status collection failed: ${errMsg}`,
        fixHint: 'Ensure git repository is readable and diff/status commands complete cleanly'
      })
    }
  }

  // Non-Git directories: explicitly walk repository files so anti-gaming / path hygiene / comment noise never silently pass
  let effectiveChangedFiles = git.changedFiles
  if (!git.isGitRepo) {
    const walked = collectRepoFilesWithMeta(targetPath, () => true, MAX_CHANGED_FILES_SCAN)
    effectiveChangedFiles = walked.files
    if (walked.truncated || walked.unreadableCount > 0) {
      blockedByIncomplete = true
      incompleteViolations.push({
        checkId: 'arch_boundaries',
        severity: 'error',
        file: '.',
        line: 1,
        rule: 'gate/repo-walk-incomplete',
        message: walked.truncated
          ? `Non-Git directory file count exceeded scan cap (${MAX_CHANGED_FILES_SCAN})`
          : `Encountered ${walked.unreadableCount} unreadable director(ies) during directory scan`,
        fixHint: 'Ensure all directory entries are readable and within scan bounds'
      })
    }
  }

  if (effectiveChangedFiles.length > MAX_CHANGED_FILES_SCAN) {
    blockedByIncomplete = true
    incompleteViolations.push({
      checkId: 'arch_boundaries',
      severity: 'error',
      file: '.',
      line: 1,
      rule: 'gate/changed-files-limit-exceeded',
      message: `Changed file count (${effectiveChangedFiles.length}) exceeds scan limit (${MAX_CHANGED_FILES_SCAN})`,
      fixHint: 'Split large changeset or review manually; auto-pass is blocked on truncated inputs'
    })
  }

  const baseFileContents = new Map()
  const gitShowOpts = {
    exec: options.exec,
    env,
    home,
    gitPath: options.gitPath,
    systemGitPaths: options.systemGitPaths
  }
  const gitManifestShowOpts = {
    ...gitShowOpts,
    trustGitManifestPath: true
  }

  // Determine active repository test runner profile for BOTH pinned base and candidate manifests
  // so shrinking `package.json` `scripts.test` globs or tampering with manifests cannot drop renamed tests.
  const diskHasPluginManifest = existsSync(join(targetPath, 'agent-loft-plugin.json'))
  let hasPluginManifest = diskHasPluginManifest
  let basePackageJsonContent
  if (git.isGitRepo && git.pinnedBaseSha) {
    const basePlugin = await gitShowFromBase(
      targetPath,
      git.pinnedBaseSha,
      'agent-loft-plugin.json',
      gitManifestShowOpts
    )
    if (!basePlugin.error && basePlugin.exists) {
      hasPluginManifest = true
    }
    const basePkg = await gitShowFromBase(
      targetPath,
      git.pinnedBaseSha,
      'package.json',
      gitManifestShowOpts
    )
    if (!basePkg.error && basePkg.exists && typeof basePkg.content === 'string') {
      basePackageJsonContent = basePkg.content
    }
  }
  let candidatePackageJsonContent
  const diskPkgFull = join(targetPath, 'package.json')
  if (existsSync(diskPkgFull)) {
    try {
      candidatePackageJsonContent = readFileSync(diskPkgFull, 'utf8')
    } catch {
      candidatePackageJsonContent = undefined
    }
  }
  const runnerProfile = detectTestRunnerProfile(targetPath, {
    hasPluginManifest,
    ...(basePackageJsonContent !== undefined ? { packageJsonContent: basePackageJsonContent } : {})
  })
  const effectiveBasePkgRaw =
    basePackageJsonContent !== undefined ? basePackageJsonContent : candidatePackageJsonContent
  const nodeTestTargets =
    runnerProfile === 'node' ? extractNodeTestScriptTargets(effectiveBasePkgRaw) : []
  const candidateRunnerProfile = detectTestRunnerProfile(targetPath, {
    hasPluginManifest: diskHasPluginManifest,
    ...(candidatePackageJsonContent !== undefined
      ? { packageJsonContent: candidatePackageJsonContent }
      : {})
  })
  const candidateNodeTestTargets =
    candidateRunnerProfile === 'node'
      ? extractNodeTestScriptTargets(candidatePackageJsonContent)
      : []

  // Load contents of changed/untracked files and fail-closed on ANY missing, symlink, non-file, unreadable, oversized, NUL-source, or missing/truncated/mismatched-patch text file
  const fileContents = new Map()
  const symlinkFiles = new Set()
  const filesToRead = effectiveChangedFiles.slice(0, MAX_CHANGED_FILES_SCAN)
  for (const rel of filesToRead) {
    if (deletedSet.has(rel)) continue
    const lst = lstatSafe(join(targetPath, rel))
    if (lst && lst.isSymbolicLink()) {
      symlinkFiles.add(rel)
      blockedByIncomplete = true
      incompleteViolations.push({
        checkId: 'arch_boundaries',
        severity: 'error',
        file: rel,
        line: 1,
        rule: 'gate/symlink-typechange',
        message: `Changed path ${rel} is a symbolic link; symlinks in changed files are blocked to prevent boundary or coverage bypass`,
        fixHint: `Replace symbolic link ${rel} with a regular file or remove it so all scanners and linters can verify its contents`
      })
      continue
    }
    const readRes = readSafeFileDetailed(targetPath, rel)
    if (readRes.status === 'ok' && readRes.content !== undefined) {
      const hasNul = readRes.content.includes('\0')
      const knownSourceExt = isKnownTextSourceExt(rel)
      if (hasNul && knownSourceExt) {
        blockedByIncomplete = true
        incompleteViolations.push({
          checkId: 'arch_boundaries',
          severity: 'error',
          file: rel,
          line: 1,
          rule: 'gate/binary-source-file',
          message: `Source/test file ${rel} contains NUL byte(s) and cannot be exempted as binary`,
          fixHint:
            'Remove NUL bytes from source and test files so static and compiler checks can verify them'
        })
      }
      // Replace NUL bytes with spaces (preserving exact line numbers) for known text/source files so scanners still inspect every readable line
      const scannableContent =
        hasNul && knownSourceExt ? readRes.content.replace(/\0/g, ' ') : readRes.content
      fileContents.set(rel, scannableContent)

      const parsedEntry = parsedDiff.find((d) => d.file === rel && !d.isDeleted)
      const numstatEntry = git.numstatByFile?.get(rel)
      const isUnchangedRename =
        renames.has(rel) &&
        numstatEntry &&
        !numstatEntry.isBinary &&
        numstatEntry.added === 0 &&
        numstatEntry.deleted === 0 &&
        parsedEntry &&
        !parsedEntry.hasTruncatedHunk &&
        parsedEntry.addedLines.length === 0 &&
        parsedEntry.removedLines.length === 0
      const hasNumstatMismatch = Boolean(
        parsedEntry &&
        numstatEntry &&
        !numstatEntry.isBinary &&
        (parsedEntry.addedLines.length !== numstatEntry.added ||
          parsedEntry.removedLines.length !== numstatEntry.deleted)
      )
      const hasDiskLineMismatch = Boolean(
        parsedEntry &&
        !typeChangedSet.has(rel) &&
        hasHunkLineMismatch(parsedEntry, scannableContent)
      )
      const needsPatchRebuild =
        stagedDeleteUntrackedSet.has(rel) ||
        (!isUnchangedRename &&
          (!parsedEntry ||
            parsedEntry.hunks.length === 0 ||
            Boolean(parsedEntry.hasTruncatedHunk) ||
            hasNumstatMismatch ||
            hasDiskLineMismatch))

      if (needsPatchRebuild) {
        // Rely on real file content/extension rather than git numstat '-' (since `.gitattributes` `-diff`
        // or NUL bytes cause git to report `- -` and "Binary files differ" even for JS/TS source files).
        const binary = isLikelyBinary(rel, readRes.content)
        if (!binary) {
          if (
            !git.isGitRepo ||
            git.isUnbornRepo ||
            typeChangedSet.has(rel) ||
            (untrackedSet.has(rel) && !stagedDeleteUntrackedSet.has(rel))
          ) {
            replaceOrPushDiffEntry(syntheticAddedFile(rel, scannableContent))
          } else if (git.pinnedBaseSha) {
            const baseRel = renames.get(rel) || rel
            const shown = await gitShowFromBase(
              targetPath,
              git.pinnedBaseSha,
              baseRel,
              gitManifestShowOpts
            )
            if (shown.error) {
              blockedByIncomplete = true
              incompleteViolations.push({
                checkId: 'arch_boundaries',
                severity: 'error',
                file: rel,
                line: 1,
                rule: 'gate/missing-file-patch',
                message: `Changed text file ${rel} missing/incomplete in git diff and base read failed: ${shown.error}`,
                fixHint:
                  'Check git diff attributes (-diff) and ensure git diff can produce text patches'
              })
            } else if (!shown.exists) {
              replaceOrPushDiffEntry(syntheticAddedFile(rel, scannableContent))
            } else if (typeof shown.content === 'string') {
              const baseScannable =
                shown.content.includes('\0') && knownSourceExt
                  ? shown.content.replace(/\0/g, ' ')
                  : shown.content
              if (!baseScannable.includes('\0')) {
                replaceOrPushDiffEntry(syntheticModifiedFile(rel, baseScannable, scannableContent))
                if (isPotentialTestFile(rel)) {
                  baseFileContents.set(rel, baseScannable)
                }
              } else {
                blockedByIncomplete = true
                incompleteViolations.push({
                  checkId: 'arch_boundaries',
                  severity: 'error',
                  file: rel,
                  line: 1,
                  rule: 'gate/missing-file-patch',
                  message: `Changed file ${rel} produced no text patch in git diff`,
                  fixHint: 'Ensure gitattributes do not suppress text diff on source/test files'
                })
              }
            }
          } else {
            replaceOrPushDiffEntry(syntheticAddedFile(rel, scannableContent))
          }
        }
      }
    } else {
      // Only confirmed deleted (`D`) files are exempt above; missing, not-file, too-large, and unreadable MUST fail-closed
      blockedByIncomplete = true
      incompleteViolations.push({
        checkId: 'path_hygiene',
        severity: 'error',
        file: rel,
        line: 1,
        rule: 'gate/incomplete-file-scan',
        message:
          readRes.reason ||
          (readRes.status === 'missing'
            ? `Non-deleted changed file is missing on disk: ${rel}`
            : readRes.status === 'not-file'
              ? `Changed path is not a regular readable file: ${rel}`
              : `Could not scan changed file ${rel}`),
        fixHint:
          'Ensure every non-deleted changed file exists, is readable, and is within size limits; auto-pass is blocked on unscanned files'
      })
    }
  }

  // Load base contents for modified, renamed, AND deleted (or renamed-out-of-discovery) test files
  const preservedTestRenameFromSet = new Set()
  const deletedTestFiles = []
  for (const [newPath, oldPath] of renames.entries()) {
    if (isPotentialTestFile(oldPath)) {
      const baseDiscoverable = isDiscoverableTestFile(newPath, runnerProfile, { nodeTestTargets })
      const candidateDiscoverable = isDiscoverableTestFile(newPath, candidateRunnerProfile, {
        nodeTestTargets: candidateNodeTestTargets
      })
      if (baseDiscoverable && candidateDiscoverable) {
        preservedTestRenameFromSet.add(oldPath)
      } else if (!deletedTestFiles.includes(oldPath)) {
        deletedTestFiles.push(oldPath)
      }
    }
  }

  if (git.isGitRepo && git.pinnedBaseSha) {
    for (const fileEntry of parsedDiff) {
      if (!isPotentialTestFile(fileEntry.file)) continue
      if (fileEntry.isDeleted) {
        if (preservedTestRenameFromSet.has(fileEntry.file)) continue
        if (!deletedTestFiles.includes(fileEntry.file)) deletedTestFiles.push(fileEntry.file)
        if (!baseFileContents.has(fileEntry.file)) {
          const shown = await gitShowFromBase(
            targetPath,
            git.pinnedBaseSha,
            fileEntry.file,
            gitManifestShowOpts
          )
          if (shown.error) {
            blockedByIncomplete = true
            incompleteViolations.push({
              checkId: 'anti_gaming',
              severity: 'error',
              file: fileEntry.file,
              line: 1,
              rule: 'anti-gaming/base-test-unreadable',
              message: `Could not read deleted base test file for verification: ${shown.error}`,
              fixHint: 'Ensure base ref is accessible so deleted test files can be audited'
            })
          } else if (shown.exists && typeof shown.content === 'string') {
            baseFileContents.set(fileEntry.file, shown.content)
          }
        }
        continue
      }
      if (fileEntry.isNew && !renames.has(fileEntry.file)) continue
      if (baseFileContents.has(fileEntry.file)) continue
      const baseRel = renames.get(fileEntry.file) || fileEntry.oldFile || fileEntry.file
      const shown = await gitShowFromBase(
        targetPath,
        git.pinnedBaseSha,
        baseRel,
        gitManifestShowOpts
      )
      if (shown.error) {
        blockedByIncomplete = true
        incompleteViolations.push({
          checkId: 'anti_gaming',
          severity: 'error',
          file: fileEntry.file,
          line: 1,
          rule: 'anti-gaming/base-test-unreadable',
          message: `Could not read base test file for comparison: ${shown.error}`,
          fixHint: 'Ensure base ref is accessible so test preservation can be verified'
        })
      } else if (shown.exists && typeof shown.content === 'string') {
        baseFileContents.set(fileEntry.file, shown.content)
      }
    }
    // Load base content for deleted test files & tests renamed out of test discovery
    for (const rel of [...deletedSet, ...deletedTestFiles]) {
      if (!isPotentialTestFile(rel) || preservedTestRenameFromSet.has(rel)) continue
      if (!deletedTestFiles.includes(rel)) deletedTestFiles.push(rel)
      if (baseFileContents.has(rel)) continue
      const shown = await gitShowFromBase(targetPath, git.pinnedBaseSha, rel, gitManifestShowOpts)
      if (shown.error) {
        blockedByIncomplete = true
        incompleteViolations.push({
          checkId: 'anti_gaming',
          severity: 'error',
          file: rel,
          line: 1,
          rule: 'anti-gaming/base-test-unreadable',
          message: `Could not read deleted base test file for verification: ${shown.error}`,
          fixHint: 'Ensure base ref is accessible so deleted test files can be audited'
        })
      } else if (shown.exists && typeof shown.content === 'string') {
        baseFileContents.set(rel, shown.content)
      }
    }
  } else {
    for (const rel of deletedSet) {
      if (
        isPotentialTestFile(rel) &&
        !preservedTestRenameFromSet.has(rel) &&
        !deletedTestFiles.includes(rel)
      ) {
        deletedTestFiles.push(rel)
      }
    }
  }

  // Determine JS/TS files for oxlint & oxfmt (never include deleted files or symlinks)
  let jsFiles
  if (effectiveChangedFiles.length > 0) {
    jsFiles = filesToRead.filter(
      (rel) =>
        !deletedSet.has(rel) &&
        !symlinkFiles.has(rel) &&
        isJsTsFile(rel) &&
        existsSync(join(targetPath, rel))
    )
  } else {
    const collected = collectRepoFilesWithMeta(
      targetPath,
      (rel) => isJsTsFile(rel),
      MAX_CHANGED_FILES_SCAN
    )
    jsFiles = collected.files
    if (collected.truncated || collected.unreadableCount > 0) {
      blockedByIncomplete = true
      incompleteViolations.push({
        checkId: 'arch_boundaries',
        severity: 'error',
        file: '.',
        line: 1,
        rule: 'gate/repo-walk-incomplete',
        message: collected.truncated
          ? `Repository JS/TS file count exceeded scan cap (${MAX_CHANGED_FILES_SCAN})`
          : `Encountered ${collected.unreadableCount} unreadable director(ies) during repository scan`,
        fixHint: 'Ensure all repository directories are readable and within scan bounds'
      })
    }
  }

  // Determine source files for architectural boundary scan.
  // When any `package.json` is added, deleted, modified, or renamed, also re-scan existing JS/TS
  // files under `panel/`, `editor/`, and `src/` within that manifest's scope so `#...` subpath
  // import resolution changes cannot silently expose `src/` to isolated frames.
  const isPackageJsonRel = (rel) => {
    const norm = String(rel || '')
      .replace(/\\/g, '/')
      .replace(/^\.\//, '')
    return norm === 'package.json' || norm.endsWith('/package.json')
  }
  const changedPkgDirs = [
    ...new Set(
      [...effectiveChangedFiles, ...deletedSet, ...renames.values()]
        .filter(isPackageJsonRel)
        .map((p) => {
          const norm = p.replace(/\\/g, '/').replace(/^\.\//, '')
          const idx = norm.lastIndexOf('/package.json')
          return idx >= 0 ? norm.slice(0, idx) : ''
        })
    )
  ]
  const manifestRescanFiles = new Set()
  const archFiles =
    effectiveChangedFiles.length > 0
      ? filesToRead.filter(
          (rel) =>
            !deletedSet.has(rel) && !symlinkFiles.has(rel) && existsSync(join(targetPath, rel))
        )
      : collectRepoFilesWithMeta(
          targetPath,
          (rel) => /^(?:src|editor|panel)\//.test(rel),
          MAX_CHANGED_FILES_SCAN
        ).files
  if (effectiveChangedFiles.length > 0 && changedPkgDirs.length > 0) {
    const archFileSet = new Set(archFiles)
    const rescanCollected = collectRepoFilesWithMeta(
      targetPath,
      (rel) =>
        /^(?:panel|editor|src)\//.test(rel) &&
        isJsTsFile(rel) &&
        !isPotentialTestFile(rel) &&
        changedPkgDirs.some((dir) => dir === '' || rel.startsWith(`${dir}/`)),
      MAX_CHANGED_FILES_SCAN
    )
    if (rescanCollected.truncated || rescanCollected.unreadableCount > 0) {
      blockedByIncomplete = true
      incompleteViolations.push({
        checkId: 'arch_boundaries',
        severity: 'error',
        file: '.',
        line: 1,
        rule: 'gate/repo-walk-incomplete',
        message: rescanCollected.truncated
          ? `Manifest-change boundary re-scan exceeded file cap (${MAX_CHANGED_FILES_SCAN})`
          : `Encountered ${rescanCollected.unreadableCount} unreadable director(ies) during manifest-change boundary re-scan`,
        fixHint: 'Ensure all repository directories are readable and within scan bounds'
      })
    }
    for (const rel of rescanCollected.files) {
      if (archFileSet.has(rel) || deletedSet.has(rel) || symlinkFiles.has(rel)) continue
      archFileSet.add(rel)
      archFiles.push(rel)
      manifestRescanFiles.add(rel)
    }
  }
  for (const rel of archFiles) {
    if (!fileContents.has(rel)) {
      const readRes = readSafeFileDetailed(targetPath, rel)
      if (readRes.status === 'ok' && readRes.content !== undefined) {
        fileContents.set(rel, readRes.content)
      } else {
        blockedByIncomplete = true
        incompleteViolations.push({
          checkId: 'arch_boundaries',
          severity: 'error',
          file: rel,
          line: 1,
          rule: 'gate/incomplete-file-scan',
          message: readRes.reason || `Could not scan source file ${rel}`,
          fixHint: 'Ensure source file is readable and within scan size limits'
        })
      }
    }
  }

  // Run checks — track full tsconfig `extends` chain across both working tree and pinned base!
  const tsTargetFiles = jsFiles.filter((rel) => isTsSourceFile(rel))
  const diskTsconfigChain = existsSync(join(targetPath, 'tsconfig.json'))
    ? await resolveTsconfigChain({
        targetPath,
        rootRelPath: 'tsconfig.json',
        sourceMode: 'disk'
      })
    : { configFiles: new Set(), effectiveConfig: null, unverified: false }
  const baseTsconfigChain =
    git.isGitRepo && git.pinnedBaseSha
      ? await resolveTsconfigChain({
          targetPath,
          rootRelPath: 'tsconfig.json',
          sourceMode: 'base',
          pinnedBaseSha: git.pinnedBaseSha,
          gitShowOpts
        })
      : { configFiles: new Set(), effectiveConfig: null, unverified: false }
  const allTsconfigChainFiles = new Set([
    'tsconfig.json',
    ...diskTsconfigChain.configFiles,
    ...baseTsconfigChain.configFiles
  ])
  const tsconfigChanged = effectiveChangedFiles.some((f) => allTsconfigChainFiles.has(f))

  const oxlintRes = await runOxlintCheck({
    targetPath,
    jsFiles,
    requireTools,
    oxlintPath: options.oxlintPath,
    env,
    home,
    exec
  })
  const typecheckRes = await runTypecheckCheck({
    targetPath,
    tsTargetFiles,
    effectiveChangedFiles,
    tsconfigChanged,
    baseTsconfigChain,
    isGitRepo: git.isGitRepo,
    pinnedBaseSha: git.pinnedBaseSha,
    gitShowOpts,
    requireTools,
    tscPath: options.tscPath,
    env,
    home,
    exec
  })

  const agStart = Date.now()
  const antiGamingViolations = [
    ...(await scanAntiGamingAsync({
      parsedDiff,
      fileContents,
      baseFileContents,
      deletedTestFiles,
      renames,
      runnerProfile,
      nodeTestTargets,
      candidateRunnerProfile,
      candidateNodeTestTargets
    })),
    ...incompleteViolations.filter((v) => v.checkId === 'anti_gaming')
  ]
  const antiGamingCheck = {
    id: 'anti_gaming',
    label: 'Anti-Gaming',
    status: antiGamingViolations.some((v) => v.severity === 'error') ? 'fail' : 'pass',
    durationMs: Math.max(0, Date.now() - agStart),
    summary:
      antiGamingViolations.length === 0
        ? 'No test skips, weakened assertions, or new suppressions detected'
        : `Detected ${antiGamingViolations.length} anti-gaming violation(s)`,
    violationCount: antiGamingViolations.length
  }

  const cnStart = Date.now()
  const commentNoiseViolations = []
  for (const fileEntry of parsedDiff) {
    commentNoiseViolations.push(...scanCommentNoise({ parsedDiff: [fileEntry], fileContents }))
    await new Promise((r) => setImmediate(r))
  }
  const commentNoiseErrors = commentNoiseViolations.filter((v) => v.severity === 'error').length
  const commentNoiseWarnings = commentNoiseViolations.filter((v) => v.severity === 'warning').length
  const commentNoiseCheck = {
    id: 'comment_noise',
    label: 'Comment Noise',
    status: commentNoiseErrors > 0 ? 'fail' : 'pass',
    durationMs: Math.max(0, Date.now() - cnStart),
    summary:
      commentNoiseViolations.length === 0
        ? 'No leftover debug markers or noisy AI narration'
        : `${commentNoiseErrors} error(s), ${commentNoiseWarnings} warning(s)`,
    violationCount: commentNoiseViolations.length
  }

  const phStart = Date.now()
  const pathHygieneViolations = [
    ...scanPathHygiene({
      parsedDiff,
      changedFiles: effectiveChangedFiles,
      deletedFiles: [...deletedSet]
    }),
    ...incompleteViolations.filter((v) => v.checkId === 'path_hygiene')
  ]
  const pathHygieneCheck = {
    id: 'path_hygiene',
    label: 'Path Hygiene',
    status: pathHygieneViolations.length > 0 ? 'fail' : 'pass',
    durationMs: Math.max(0, Date.now() - phStart),
    summary:
      pathHygieneViolations.length === 0
        ? 'Zero hardcoded home paths, secrets, or forbidden artifacts'
        : `Detected ${pathHygieneViolations.length} path/secret hygiene violation(s)`,
    violationCount: pathHygieneViolations.length
  }

  const abStart = Date.now()
  const archViolations = [
    ...(await scanArchBoundaries({
      targetPath,
      isGitRepo: git.isGitRepo,
      pinnedBaseSha: git.pinnedBaseSha,
      filesToCheck: archFiles,
      fileContents,
      gitShow: (dir, ref, rel) => gitShowFromBase(dir, ref, rel, gitShowOpts),
      manifestRescanFiles
    })),
    ...incompleteViolations.filter((v) => v.checkId === 'arch_boundaries')
  ]
  const archCheck = {
    id: 'arch_boundaries',
    label: 'Arch Boundaries',
    status: archViolations.length > 0 ? 'fail' : 'pass',
    durationMs: Math.max(0, Date.now() - abStart),
    summary:
      archViolations.length === 0
        ? 'All isolated frame, offline safety, and pinned-base boundaries intact'
        : `Detected ${archViolations.length} architectural boundary violation(s)`,
    violationCount: archViolations.length
  }

  const oxfmtRes = await runOxfmtCheck({
    targetPath,
    jsFiles,
    requireTools,
    oxfmtPath: options.oxfmtPath,
    env,
    home,
    exec
  })

  const checks = [
    oxlintRes.check,
    typecheckRes.check,
    antiGamingCheck,
    commentNoiseCheck,
    pathHygieneCheck,
    archCheck,
    oxfmtRes.check
  ]

  const allViolations = sortViolations([
    ...oxlintRes.violations,
    ...typecheckRes.violations,
    ...antiGamingViolations,
    ...commentNoiseViolations,
    ...pathHygieneViolations,
    ...archViolations,
    ...oxfmtRes.violations
  ])

  const totalViolations = allViolations.length
  const violations = allViolations.slice(0, GATE_MAX_VIOLATIONS)

  const parsedAddedLines = parsedDiff.reduce((sum, f) => sum + f.addedLines.length, 0)
  const addedOrModifiedLines = Math.max(parsedAddedLines, git.numstatAddedLines ?? 0)
  const changedFilesCount = effectiveChangedFiles.length

  // Risk classification & review track (CONTRACT-v0.3.md §3.3)
  const riskReasons = []
  if (changedFilesCount >= 8 || addedOrModifiedLines >= 300) {
    riskReasons.push(`Large diff (${changedFilesCount} files, ${addedOrModifiedLines} added lines)`)
  }
  const highRiskFiles = effectiveChangedFiles.filter((f) => HIGH_RISK_PATH_RE.test(f))
  if (highRiskFiles.length > 0) {
    riskReasons.push(`Touches high-risk surface: ${highRiskFiles.slice(0, 4).join(', ')}`)
  }
  if ((options.strikeCount ?? 0) >= 1) {
    riskReasons.push(`Branch previously triggered Strike ${options.strikeCount}`)
  }
  const anyFail = checks.some((c) => c.status === 'fail')
  const coreSkipped = checks.some(
    (c) => (c.id === 'oxlint' || c.id === 'typecheck') && c.status === 'skip'
  )
  if (blockedByIncomplete) {
    riskReasons.push('Incomplete diff or unreadable/oversized file prevented full verification')
  }
  if (oxlintRes.coverageMismatchNote) {
    riskReasons.push(oxlintRes.coverageMismatchNote)
  }
  if (typecheckRes.coverageMismatchNote) {
    riskReasons.push(typecheckRes.coverageMismatchNote)
  }
  if (oxfmtRes.coverageMismatchNote) {
    riskReasons.push(oxfmtRes.coverageMismatchNote)
  }
  const antiGamingWarnings = antiGamingViolations.filter((v) => v.severity === 'warning')
  if (antiGamingWarnings.length > 0) {
    riskReasons.push(
      `Anti-gaming emitted ${antiGamingWarnings.length} warning(s) requiring manual review (${antiGamingWarnings[0].rule})`
    )
  }
  if (anyFail || coreSkipped) {
    riskReasons.push(
      anyFail ? 'One or more gate checks failed' : 'Core check (oxlint/typecheck) skipped'
    )
  }

  const riskLevel = riskReasons.length > 0 ? 'high' : 'low'
  const reviewTrack = riskLevel === 'high' ? 'cold_start_blind' : 'oracle_direct'

  const blocked =
    blockedByIncomplete ||
    oxlintRes.blockedByMissingTool ||
    typecheckRes.blockedByMissingTool ||
    oxfmtRes.blockedByMissingTool
  const status = blocked ? 'blocked' : anyFail ? 'fail' : 'pass'

  const report = {
    version: '0.3',
    status,
    oxlintStatus: oxlintRes.check.status,
    riskLevel,
    reviewTrack,
    riskReasons,
    targetPath,
    ...(git.baseRef ? { baseRef: git.baseRef } : {}),
    ...(git.commitSha ? { commitSha: git.commitSha } : {}),
    changedFilesCount,
    durationMs: Math.max(0, Date.now() - totalStart),
    checkedAt: Date.now(),
    checks,
    violations,
    totalViolations
  }

  return {
    report,
    changedFiles: effectiveChangedFiles,
    diffStat: git.diffStat,
    repoRoot: git.repoRoot,
    pinnedBaseSha: git.pinnedBaseSha,
    isGitRepo: git.isGitRepo,
    requireTools: [...requireTools].sort()
  }
}

export async function runGate(options) {
  const { report } = await runGateWithContext(options)
  return report
}

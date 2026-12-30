import { execFile } from 'node:child_process'
import {
  accessSync,
  constants as fsConstants,
  existsSync,
  readdirSync,
  readFileSync,
  realpathSync,
  statSync
} from 'node:fs'
import { copyFile, mkdir, mkdtemp, readFile, rm, stat, utimes, writeFile } from 'node:fs/promises'
import { homedir, tmpdir } from 'node:os'
import { dirname, extname, isAbsolute, join, relative, resolve, delimiter, sep } from 'node:path'

export const JS_TS_EXTENSIONS = new Set([
  '.js',
  '.mjs',
  '.cjs',
  '.jsx',
  '.ts',
  '.mts',
  '.cts',
  '.tsx'
])

const TOOL_ENV_VARS = {
  oxlint: 'COGNIVEIN_OXLINT_PATH',
  oxfmt: 'COGNIVEIN_OXFMT_PATH',
  tsc: 'COGNIVEIN_TSC_PATH',
  git: 'COGNIVEIN_GIT_PATH'
}

export const TRUSTED_SYSTEM_GIT_PATHS =
  process.platform === 'win32'
    ? ['C:\\Program Files\\Git\\cmd\\git.exe', 'C:\\Program Files (x86)\\Git\\cmd\\git.exe']
    : ['/usr/bin/git', '/opt/homebrew/bin/git', '/usr/local/bin/git', '/bin/git']

export function hasControlChars(value) {
  if (typeof value !== 'string') return true
  for (let i = 0; i < value.length; i++) {
    const code = value.charCodeAt(i)
    if (code <= 0x1f || code === 0x7f) return true
  }
  return false
}

export function assertSafeArg(value, label = 'argument') {
  if (typeof value !== 'string' || !value.trim()) {
    throw Object.assign(new Error(`Invalid ${label}: must be a non-empty string`), {
      code: 'invalid_params'
    })
  }
  if (hasControlChars(value) || value.startsWith('-')) {
    throw Object.assign(new Error(`Unsafe ${label}: forbidden leading dash or control character`), {
      code: 'invalid_params'
    })
  }
  return value.trim()
}

export function assertSafePathInput(value, label = 'path') {
  if (typeof value !== 'string' || !value.trim()) {
    throw Object.assign(new Error(`Invalid ${label}: must be a non-empty string`), {
      code: 'invalid_params'
    })
  }
  if (value.includes('\0') || value.includes('\n') || value.includes('\r')) {
    throw Object.assign(new Error(`Unsafe ${label}: contains NUL or newline`), {
      code: 'invalid_params'
    })
  }
  return value.trim()
}

export function assertSafeRef(ref) {
  const cleaned = assertSafeArg(ref, 'git ref')
  if (
    /\s/.test(cleaned) ||
    cleaned.includes('@{') ||
    (cleaned.includes('..') && cleaned.startsWith('..'))
  ) {
    throw Object.assign(new Error(`Unsafe git ref: ${cleaned}`), { code: 'invalid_params' })
  }
  return cleaned
}

export function assertSafeRelPath(relPath) {
  const cleaned = assertSafePathInput(relPath, 'relative path')
  if (cleaned.startsWith('-') || isAbsolute(cleaned)) {
    throw Object.assign(new Error(`Unsafe relative path: ${cleaned}`), { code: 'invalid_params' })
  }
  return cleaned
}

const GIT_COMMIT_SHA_RE = /^[0-9a-f]{40}(?:[0-9a-f]{24})?$/i

export function isValidCommitSha(value) {
  return typeof value === 'string' && GIT_COMMIT_SHA_RE.test(value.trim())
}

function isSafeGitManifestPath(relPath) {
  if (typeof relPath !== 'string' || relPath.length === 0) return false
  if (relPath.includes('\0')) return false
  if (isAbsolute(relPath)) return false
  const parts = relPath.replace(/\\/g, '/').split('/')
  if (parts.some((p) => p === '..')) return false
  return true
}

function isMissingGitRefError(res) {
  if (!res || res.exitCode === 0) return false
  if (res.timedOut || res.errorCode) return false
  const stderr = (res.stderr || '').trim()
  if (!stderr) return false
  return /Needed a single revision|not a valid object name|unknown revision|bad revision/i.test(
    stderr
  )
}

function isNoCommonAncestorResult(res) {
  if (!res || res.exitCode !== 1) return false
  if (res.timedOut || res.errorCode) return false
  const stderr = (res.stderr || '').trim()
  return stderr.length === 0
}

export function isExecutableFile(filePath) {
  try {
    const st = statSync(filePath)
    if (!st.isFile()) return false
    accessSync(filePath, process.platform === 'win32' ? fsConstants.F_OK : fsConstants.X_OK)
    return true
  } catch {
    return false
  }
}

export function discoverTowerNodeBinDirs(home = homedir()) {
  const dirs = []
  const loftDir = join(home, 'agent-loft')
  try {
    if (existsSync(loftDir)) {
      const entries = readdirSync(loftDir, { withFileTypes: true })
        .filter((e) => e.isDirectory() && e.name.startsWith('tower-qa-tools.'))
        .map((e) => e.name)
        .sort()
        .reverse()
      for (const name of entries) {
        const binDir = join(loftDir, name, 'bin')
        if (existsSync(binDir)) dirs.push(binDir)
      }
    }
  } catch {
    // Ignore unreadable home directory entries
  }
  return dirs
}

export function buildToolEnv(baseEnv = process.env, home = homedir()) {
  const env = { ...baseEnv }
  const prepend = []
  if (process.execPath) {
    prepend.push(dirname(process.execPath))
  }
  for (const dir of discoverTowerNodeBinDirs(home)) {
    prepend.push(dir)
  }
  const existing = (env.PATH || env.Path || '').split(delimiter).filter(Boolean)
  const seen = new Set()
  const merged = []
  for (const entry of [...prepend, ...existing]) {
    if (!entry || seen.has(entry)) continue
    seen.add(entry)
    merged.push(entry)
  }
  env.PATH = merged.join(delimiter)
  return env
}

export function execSafe(command, args, opts = {}) {
  const start = Date.now()
  return new Promise((resolveExec) => {
    const timeout = opts.timeout ?? 30_000
    const env = buildToolEnv(opts.env ?? process.env, opts.home ?? homedir())
    execFile(
      command,
      args,
      {
        cwd: opts.cwd,
        env,
        shell: false,
        windowsHide: true,
        encoding: 'utf8',
        timeout,
        maxBuffer: opts.maxBuffer ?? 16 * 1024 * 1024
      },
      (error, stdout = '', stderr = '') => {
        const durationMs = Math.max(0, Date.now() - start)
        if (!error) {
          resolveExec({
            exitCode: 0,
            stdout,
            stderr,
            durationMs,
            errorCode: undefined,
            timedOut: false
          })
          return
        }
        const err =
          /** @type {Error & { code?: string | number; killed?: boolean; signal?: string }} */ (
            error
          )
        const timedOut = Boolean(err.killed || err.signal === 'SIGTERM' || err.code === 'ETIMEDOUT')
        const exitCode = typeof err.code === 'number' ? err.code : timedOut ? 124 : 1
        const errorCode = timedOut
          ? 'ETIMEDOUT'
          : typeof err.code === 'string'
            ? err.code
            : undefined
        resolveExec({ exitCode, stdout, stderr, durationMs, errorCode, timedOut })
      }
    )
  })
}

function findGitParentRepoRoot(targetPath) {
  try {
    const dotGit = join(targetPath, '.git')
    if (existsSync(dotGit) && statSync(dotGit).isFile()) {
      const content = readFileSync(dotGit, 'utf8').trim()
      const match = /^gitdir:\s*(.+)$/m.exec(content)
      if (match) {
        const gitDir = resolve(targetPath, match[1].trim())
        // Worktree gitdir is typically <mainRepo>/.git/worktrees/<name>
        const marker = `${join('.git', 'worktrees')}`
        const idx = gitDir.indexOf(marker)
        if (idx > 0) {
          return resolve(gitDir.slice(0, idx))
        }
      }
    }
  } catch {
    // Fall back gracefully
  }
  return null
}

function hasAncestorDotGit(startDir) {
  let cur = resolve(startDir)
  for (let depth = 0; depth < 32; depth++) {
    if (existsSync(join(cur, '.git'))) return true
    const parent = dirname(cur)
    if (!parent || parent === cur) break
    cur = parent
  }
  return false
}

function candidateBinNames(tool) {
  if (process.platform === 'win32') {
    return [`${tool}.cmd`, `${tool}.exe`, tool]
  }
  return [tool]
}

function findInBinDir(binDir, tool) {
  for (const name of candidateBinNames(tool)) {
    const full = join(binDir, name)
    if (isExecutableFile(full)) return full
  }
  return null
}

export function discoverGit(opts = {}) {
  const env = opts.env ?? process.env
  const home = opts.home ?? homedir()

  // 1. Explicit override or COGNIVEIN_GIT_PATH
  const explicit = opts.explicitPath?.trim() || env.COGNIVEIN_GIT_PATH?.trim() || ''
  if (explicit) {
    assertSafePathInput(explicit, 'git path')
    const resolved =
      explicit === '~' || explicit.startsWith('~/')
        ? join(home, explicit.slice(2))
        : resolve(explicit)
    if (isExecutableFile(resolved)) {
      return { path: resolved, source: 'explicit' }
    }
    return { path: null, source: 'explicit-missing', missingExplicitPath: resolved }
  }

  // 2. Caller PATH
  const rawPath = env.PATH || env.Path || ''
  for (const dir of rawPath.split(delimiter).filter(Boolean)) {
    const hit = findInBinDir(dir, 'git')
    if (hit) return { path: hit, source: 'path' }
  }

  // 3. Trusted standard system Git locations (zero machine-local user home paths)
  const systemCandidates = opts.systemGitPaths ?? TRUSTED_SYSTEM_GIT_PATHS
  for (const candidate of systemCandidates) {
    if (isExecutableFile(candidate)) {
      return { path: candidate, source: 'system-git' }
    }
  }

  return { path: null, source: 'not-found' }
}

export function discoverTool(tool, opts = {}) {
  const safeTool = assertSafeArg(tool, 'tool name')
  const env = opts.env ?? process.env
  const home = opts.home ?? homedir()
  const envVar = opts.envVar ?? TOOL_ENV_VARS[safeTool]

  // 1. Explicit config or environment variable override
  const explicit = opts.explicitPath?.trim() || (envVar ? env[envVar]?.trim() : '')
  if (explicit) {
    assertSafePathInput(explicit, `${safeTool} path`)
    const resolved =
      explicit === '~' || explicit.startsWith('~/')
        ? join(home, explicit.slice(2))
        : resolve(explicit)
    if (isExecutableFile(resolved)) {
      return { path: resolved, source: 'explicit' }
    }
    return { path: null, source: 'explicit-missing', missingExplicitPath: resolved }
  }

  // 2. Target repo node_modules/.bin and parent git repo root node_modules/.bin
  if (opts.targetPath) {
    const targetRoot = resolve(opts.targetPath)
    const localHit = findInBinDir(join(targetRoot, 'node_modules', '.bin'), safeTool)
    if (localHit) return { path: localHit, source: 'repo-local' }

    const parentRepo = findGitParentRepoRoot(targetRoot)
    if (parentRepo && parentRepo !== targetRoot) {
      const parentHit = findInBinDir(join(parentRepo, 'node_modules', '.bin'), safeTool)
      if (parentHit) return { path: parentHit, source: 'parent-repo' }
    }
  }

  // 3. System PATH
  const toolEnv = buildToolEnv(env, home)
  for (const dir of (toolEnv.PATH || '').split(delimiter).filter(Boolean)) {
    const hit = findInBinDir(dir, safeTool)
    if (hit) return { path: hit, source: 'path' }
  }

  // 4. Shared QA deps under os.homedir()
  const qaRoot = join(home, 'agent-loft', 'qa-deps')
  const directQa = findInBinDir(join(qaRoot, 'node_modules', '.bin'), safeTool)
  if (directQa) return { path: directQa, source: 'qa-deps' }

  try {
    if (existsSync(qaRoot)) {
      const subdirs = readdirSync(qaRoot, { withFileTypes: true })
        .filter((e) => e.isDirectory())
        .map((e) => e.name)
        .sort()
        .reverse()
      for (const sub of subdirs) {
        const nestedHit = findInBinDir(join(qaRoot, sub, 'data', 'node_modules', '.bin'), safeTool)
        if (nestedHit) return { path: nestedHit, source: 'qa-deps-nested' }
      }
    }
  } catch {
    // Ignore unreadable qa-deps subdirs
  }

  return { path: null, source: 'not-found' }
}

export function normalizeRepoRelPath(filePath, targetPath) {
  if (!filePath) return ''
  const resolvedTarget = resolve(targetPath)
  let rel = isAbsolute(filePath) ? relative(resolvedTarget, filePath) : filePath
  if (
    isAbsolute(filePath) &&
    (rel === '..' || rel.startsWith(`..${sep}`) || rel.startsWith('../'))
  ) {
    try {
      const realTarget = realpathSync(resolvedTarget)
      const realRel = relative(realTarget, filePath)
      if (
        realRel &&
        realRel !== '..' &&
        !realRel.startsWith(`..${sep}`) &&
        !realRel.startsWith('../')
      ) {
        rel = realRel
      } else {
        const realFile = realpathSync(filePath)
        const realBoth = relative(realTarget, realFile)
        if (
          realBoth &&
          realBoth !== '..' &&
          !realBoth.startsWith(`..${sep}`) &&
          !realBoth.startsWith('../')
        ) {
          rel = realBoth
        }
      }
    } catch {
      // Keep original relative path if target or file does not exist
    }
  }
  return rel.replace(/\\/g, '/').replace(/^\.\//, '')
}

export function isJsTsFile(filePath) {
  return JS_TS_EXTENSIONS.has(extname(filePath).toLowerCase())
}

const IGNORED_WALK_DIRS = new Set([
  '.git',
  'node_modules',
  '.agent-loft',
  'dist',
  'build',
  'out',
  'coverage',
  '.next',
  '.cache'
])

export function collectRepoFilesWithMeta(targetPath, predicate = () => true, maxFiles = 2000) {
  const root = resolve(targetPath)
  const out = []
  let truncated = false
  let unreadableCount = 0

  function walk(dir) {
    let entries
    try {
      entries = readdirSync(dir, { withFileTypes: true })
    } catch {
      unreadableCount++
      return
    }
    for (const entry of entries) {
      if (entry.isDirectory()) {
        if (IGNORED_WALK_DIRS.has(entry.name)) continue
        walk(join(dir, entry.name))
      } else if (entry.isFile()) {
        const rel = normalizeRepoRelPath(join(dir, entry.name), root)
        if (predicate(rel)) {
          if (out.length >= maxFiles) {
            truncated = true
            return
          }
          out.push(rel)
        }
      }
      if (truncated) return
    }
  }
  walk(root)
  return { files: out.sort(), truncated, unreadableCount }
}

export function collectRepoFiles(targetPath, predicate = () => true, maxFiles = 2000) {
  return collectRepoFilesWithMeta(targetPath, predicate, maxFiles).files
}

export const EMPTY_TREE_SHA = '4b825dc642cb6eb9a060e54bf8d69288fbee4904'

function parseNulPaths(stdout) {
  if (!stdout) return []
  return stdout.split('\0').filter((s) => s.length > 0)
}

function parseNumstatZ(stdout) {
  let addedLines = 0
  const perFile = new Map()
  if (!stdout) return { addedLines, perFile }
  const tokens = stdout.split('\0')
  for (let i = 0; i < tokens.length; i++) {
    const entry = tokens[i]
    if (!entry) continue
    const parts = entry.split('\t')
    if (parts.length < 3) continue
    const addStr = parts[0]
    const delStr = parts[1]
    let relPath = parts.slice(2).join('\t')
    // Rename entry in `git diff --numstat -z`: "<add>\t<del>\t\0<old>\0<new>\0"
    if (relPath === '' && i + 2 < tokens.length) {
      i += 2
      relPath = tokens[i]
    }
    const isBinary = addStr === '-' || delStr === '-'
    const added = isBinary ? 0 : Number.parseInt(addStr, 10) || 0
    const deleted = isBinary ? 0 : Number.parseInt(delStr, 10) || 0
    addedLines += added
    if (relPath) {
      perFile.set(relPath, { added, deleted, isBinary })
    }
  }
  return { addedLines, perFile }
}

function parseNameStatusRenamesZ(stdout) {
  const renames = new Map() // newPath -> oldPath
  const renamedFrom = new Set()
  const typeChangedFiles = new Set()
  if (!stdout) return { renames, renamedFrom, typeChangedFiles }
  const tokens = stdout.split('\0')
  for (let i = 0; i < tokens.length; i++) {
    const status = tokens[i]
    if (!status) continue
    if (status[0] === 'R' || status[0] === 'C') {
      const oldPath = tokens[i + 1]
      const newPath = tokens[i + 2]
      i += 2
      if (status[0] === 'R' && oldPath && newPath) {
        renames.set(newPath, oldPath)
        renamedFrom.add(oldPath)
      }
    } else {
      const filePath = tokens[i + 1]
      i += 1
      if (status[0] === 'T' && filePath) {
        typeChangedFiles.add(filePath)
      }
    }
  }
  return { renames, renamedFrom, typeChangedFiles }
}

function parsePorcelainZ(stdout) {
  const changed = []
  const untracked = []
  const deleted = []
  if (!stdout) return { changed, untracked, deleted }
  const tokens = stdout.split('\0')
  for (let i = 0; i < tokens.length; i++) {
    const entry = tokens[i]
    if (!entry || entry.length < 4) continue
    const xy = entry.slice(0, 2)
    const relPath = entry.slice(3)
    if (!relPath) continue
    if (xy === '??') {
      untracked.push(relPath)
      changed.push(relPath)
      continue
    }
    if (xy === '!!') continue
    changed.push(relPath)
    if (xy[0] === 'D' || xy[1] === 'D') {
      deleted.push(relPath)
    }
    // Rename / copy entries emit a second NUL-terminated original path
    if (xy[0] === 'R' || xy[0] === 'C' || xy[1] === 'R' || xy[1] === 'C') {
      i++
    }
  }
  return { changed, untracked, deleted }
}

function resolveGitBinaryForExec(opts = {}) {
  if (opts.exec) {
    return { path: opts.gitPath || 'git', source: 'custom-exec' }
  }
  return discoverGit({
    env: opts.env,
    home: opts.home,
    explicitPath: opts.gitPath,
    systemGitPaths: opts.systemGitPaths
  })
}

function parseGitIndexSplitLinkWithHashLen(buf, hashLen) {
  if (buf.length < 12 + hashLen) {
    throw new Error('git index truncated')
  }
  if (buf.toString('ascii', 0, 4) !== 'DIRC') {
    throw new Error('invalid git index signature')
  }
  const version = buf.readUInt32BE(4)
  if (version !== 2 && version !== 3 && version !== 4) {
    throw new Error(`unsupported git index version ${version}`)
  }
  const numEntries = buf.readUInt32BE(8)
  const endLimit = buf.length - hashLen
  let pos = 12

  for (let i = 0; i < numEntries; i++) {
    const entryStart = pos
    const fixedLen = 40 + hashLen + 2
    if (pos + fixedLen > endLimit) {
      throw new Error('truncated git index entry')
    }
    const flags = buf.readUInt16BE(pos + 40 + hashLen)
    pos += fixedLen
    if (version >= 3 && (flags & 0x4000) !== 0) {
      pos += 2
      if (pos > endLimit) {
        throw new Error('truncated extended flags in git index entry')
      }
    }
    if (version === 4) {
      while (pos < endLimit && (buf[pos] & 0x80) !== 0) {
        pos += 1
      }
      if (pos >= endLimit) {
        throw new Error('truncated v4 prefix varint in git index entry')
      }
      pos += 1
      const nul = buf.indexOf(0, pos)
      if (nul === -1 || nul >= endLimit) {
        throw new Error('unterminated v4 path in git index entry')
      }
      pos = nul + 1
    } else {
      const nul = buf.indexOf(0, pos)
      if (nul === -1 || nul >= endLimit) {
        throw new Error('unterminated path in git index entry')
      }
      const rawLen = nul - entryStart
      pos = entryStart + ((rawLen + 8) & ~7)
    }
    if (pos > endLimit) {
      throw new Error('git index entry overflow')
    }
  }

  while (pos < endLimit) {
    if (pos + 8 > endLimit) {
      throw new Error('truncated git index extension header')
    }
    const sig = buf.toString('ascii', pos, pos + 4)
    const extSize = buf.readUInt32BE(pos + 4)
    pos += 8
    if (pos + extSize > endLimit) {
      throw new Error(`truncated git index extension ${sig}`)
    }
    if (sig === 'link') {
      if (extSize < hashLen) {
        throw new Error('truncated split-index link extension')
      }
      const hex = buf.subarray(pos, pos + hashLen).toString('hex')
      return {
        isSplit: true,
        sharedHash: /^0+$/.test(hex) ? null : hex
      }
    }
    pos += extSize
  }

  if (pos !== endLimit) {
    throw new Error('unexpected trailing bytes in git index')
  }
  return { isSplit: false, sharedHash: null }
}

/**
 * Runs a read-only Git callback against a private temporary copy of the repository's index
 * (`GIT_INDEX_FILE`), so `git diff` and `git status` NEVER write `.git/index.lock` or mutate
 * the real `.git/index` (or split-index `sharedindex.*`) even when tracked files have stale
 * mtimes (Apple Git 2.39+) or racily-clean same-second edits.
 * Supports main repos, linked worktrees, submodules, unborn repos, and split-index repos
 * (both SHA-1 20-byte and SHA-256 32-byte object formats).
 * Fails closed when an existing index is unreadable or cannot be isolated safely.
 */
export async function withIsolatedGitIndex(repoDir, fn, opts = {}) {
  const cwd = resolve(repoDir)
  const exec = opts.exec ?? execSafe
  const gitBin = opts.gitPath || resolveGitBinaryForExec(opts).path
  const baseEnv = { ...(opts.env ?? process.env), GIT_OPTIONAL_LOCKS: '0' }
  if (!gitBin) {
    return fn({ gitEnv: baseEnv, tmpIndex: undefined })
  }

  const tmpDir = await mkdtemp(join(tmpdir(), 'cognivein-git-index-'))
  const tmpIndex = join(tmpDir, 'index')
  try {
    let objectFormat = 'sha1'
    let rawIndexRel = ''
    const idxFmtRes = await exec(
      gitBin,
      [
        '--no-optional-locks',
        '-c',
        'core.quotepath=false',
        'rev-parse',
        '--show-object-format',
        '--git-path',
        'index'
      ],
      { cwd, env: baseEnv, home: opts.home }
    )
    const stripSingleTrailingLineEnding = (raw) => {
      let out = raw.endsWith('\n') ? raw.slice(0, -1) : raw
      if (process.platform === 'win32' && out.endsWith('\r')) {
        out = out.slice(0, -1)
      }
      return out
    }
    if (idxFmtRes.exitCode === 0 && !idxFmtRes.errorCode && !idxFmtRes.timedOut) {
      const rawOut = idxFmtRes.stdout
      const nlIdx = rawOut.indexOf('\n')
      if (nlIdx !== -1) {
        const fmtLine = rawOut.slice(0, nlIdx).replace(/\r$/, '').trim().toLowerCase()
        if (fmtLine === 'sha1' || fmtLine === 'sha256') {
          objectFormat = fmtLine
          rawIndexRel = stripSingleTrailingLineEnding(rawOut.slice(nlIdx + 1))
        } else {
          throw Object.assign(new Error(`Unsupported git object format: ${fmtLine}`), {
            code: 'GIT_INDEX_UNREADABLE'
          })
        }
      } else if (opts.exec && opts.exec !== execSafe && !rawOut.trim()) {
        return await fn({ gitEnv: baseEnv, tmpIndex: undefined })
      } else {
        throw Object.assign(new Error('Failed to locate git index (unexpected rev-parse output)'), {
          code: 'GIT_INDEX_UNREADABLE'
        })
      }
    } else {
      const combinedErr = `${idxFmtRes.stderr || ''}\n${idxFmtRes.stdout || ''}`
      const unsupportedFlag =
        !idxFmtRes.errorCode &&
        !idxFmtRes.timedOut &&
        /unknown option|usage:\s*git rev-parse|ambiguous argument '--show-object-format'/i.test(
          combinedErr
        )
      if (!unsupportedFlag) {
        throw Object.assign(
          new Error(
            `Failed to locate git index (exit ${idxFmtRes.exitCode}${idxFmtRes.errorCode ? `, ${idxFmtRes.errorCode}` : ''})`
          ),
          { code: 'GIT_INDEX_UNREADABLE' }
        )
      }
      const idxPathRes = await exec(
        gitBin,
        ['--no-optional-locks', '-c', 'core.quotepath=false', 'rev-parse', '--git-path', 'index'],
        { cwd, env: baseEnv, home: opts.home }
      )
      if (idxPathRes.exitCode !== 0 || idxPathRes.errorCode || idxPathRes.timedOut) {
        throw Object.assign(
          new Error(
            `Failed to locate git index (exit ${idxPathRes.exitCode}${idxPathRes.errorCode ? `, ${idxPathRes.errorCode}` : ''})`
          ),
          { code: 'GIT_INDEX_UNREADABLE' }
        )
      }
      rawIndexRel = stripSingleTrailingLineEnding(idxPathRes.stdout)
      objectFormat = 'sha1'
    }
    if (!rawIndexRel) {
      if (opts.exec && opts.exec !== execSafe) {
        return await fn({ gitEnv: baseEnv, tmpIndex: undefined })
      }
      throw Object.assign(new Error('Failed to locate git index (empty output)'), {
        code: 'GIT_INDEX_UNREADABLE'
      })
    }

    const realIndexPath = resolve(cwd, rawIndexRel)
    let srcStat = null
    try {
      srcStat = await stat(realIndexPath)
    } catch (err) {
      if (!err || err.code !== 'ENOENT') {
        throw Object.assign(
          new Error(`Git index is unreadable (${err?.code || 'stat_failed'}): ${realIndexPath}`),
          { code: 'GIT_INDEX_UNREADABLE' }
        )
      }
      // Legitimate unborn / empty-index repository: point GIT_INDEX_FILE at non-existent tmpIndex.
    }

    const isolatedEnv = { ...baseEnv, GIT_INDEX_FILE: tmpIndex }
    if (srcStat !== null) {
      if (!srcStat.isFile()) {
        throw Object.assign(new Error(`Git index is not a regular file: ${realIndexPath}`), {
          code: 'GIT_INDEX_UNREADABLE'
        })
      }
      try {
        await copyFile(realIndexPath, tmpIndex)
      } catch (err) {
        throw Object.assign(
          new Error(`Failed to copy git index (${err?.code || 'copy_failed'}): ${realIndexPath}`),
          { code: 'GIT_INDEX_UNREADABLE' }
        )
      }

      // Floor timestamp to the whole second of the real index so Git's racily-clean check
      // (ce_mtime >= index_mtime) NEVER treats same-second same-length edits as clean.
      const safeAtimeSec = Math.floor(srcStat.atimeMs / 1000)
      const safeMtimeSec = Math.floor(srcStat.mtimeMs / 1000)
      await utimes(tmpIndex, safeAtimeSec, safeMtimeSec)

      // Isolate split-index repos so Git NEVER calls freshen_shared_index() (utime) on the real
      // `<gitDir>/sharedindex.*` file — including when `GIT_INDEX_FILE` points to an alternate
      // directory or when `.git` is `0311` (traversable but unlistable). We detect the binary
      // `link` extension directly from our private `tmpIndex` copy (0 `readdir` calls, 0 Git
      // index reads against the real repo!) and fail closed if the index cannot be safely parsed
      // or unsplit inside our private `tmpGitDir`.
      const indexDir = dirname(realIndexPath)
      const hashByteLength = objectFormat === 'sha256' ? 32 : 20
      let splitInfo
      try {
        splitInfo = parseGitIndexSplitLinkWithHashLen(await readFile(tmpIndex), hashByteLength)
      } catch (err) {
        throw Object.assign(
          new Error(
            `Failed to inspect isolated git index for split-index isolation (${err instanceof Error ? err.message : String(err)})`
          ),
          { code: 'GIT_INDEX_UNREADABLE' }
        )
      }
      if (splitInfo.isSplit) {
        const dirsRes = await exec(
          gitBin,
          [
            '--no-optional-locks',
            '-c',
            'core.quotepath=false',
            'rev-parse',
            '--git-dir',
            '--git-common-dir'
          ],
          { cwd, env: baseEnv, home: opts.home }
        )
        const dirLines = dirsRes.stdout
          .trim()
          .split(/\r?\n/)
          .map((line) => line.trim())
          .filter(Boolean)
        if (
          dirsRes.exitCode !== 0 ||
          dirsRes.errorCode ||
          dirsRes.timedOut ||
          dirLines.length < 2
        ) {
          throw Object.assign(
            new Error(
              `Failed to locate git dir/common dir for split-index isolation (exit ${dirsRes.exitCode})`
            ),
            { code: 'GIT_INDEX_UNREADABLE' }
          )
        }
        const realGitDir = resolve(cwd, dirLines[0])
        const realCommonDir = resolve(cwd, dirLines[1])
        const tmpGitDir = join(tmpDir, 'gitdir')
        await mkdir(tmpGitDir, { recursive: true })
        await writeFile(join(tmpGitDir, 'commondir'), `${realCommonDir}\n`, 'utf8')
        const realHeadPath = join(realGitDir, 'HEAD')
        try {
          await copyFile(realHeadPath, join(tmpGitDir, 'HEAD'))
        } catch {
          await writeFile(join(tmpGitDir, 'HEAD'), 'ref: refs/heads/main\n', 'utf8')
        }
        if (splitInfo.sharedHash) {
          const sharedName = `sharedindex.${splitInfo.sharedHash}`
          const searchDirs = Array.from(new Set([realGitDir, realCommonDir, indexDir]))
          let copiedShared = false
          for (const candidateDir of searchDirs) {
            const srcShared = join(candidateDir, sharedName)
            let st = null
            try {
              st = await stat(srcShared)
            } catch (err) {
              if (err && err.code === 'ENOENT') continue
              throw Object.assign(
                new Error(
                  `Shared git index is unreadable (${err?.code || 'stat_failed'}): ${srcShared}`
                ),
                { code: 'GIT_INDEX_UNREADABLE' }
              )
            }
            if (!st.isFile()) {
              throw Object.assign(
                new Error(`Shared git index is not a regular file: ${srcShared}`),
                { code: 'GIT_INDEX_UNREADABLE' }
              )
            }
            try {
              await copyFile(srcShared, join(tmpGitDir, sharedName))
              copiedShared = true
              break
            } catch (err) {
              throw Object.assign(
                new Error(
                  `Failed to copy shared git index (${err?.code || 'copy_failed'}): ${srcShared}`
                ),
                { code: 'GIT_INDEX_UNREADABLE' }
              )
            }
          }
          if (!copiedShared) {
            throw Object.assign(
              new Error(`Shared git index not found for split-index isolation: ${sharedName}`),
              { code: 'GIT_INDEX_UNREADABLE' }
            )
          }
        }
        const unsplitRes = await exec(
          gitBin,
          [
            '--no-optional-locks',
            '-c',
            'core.quotepath=false',
            '-c',
            'core.splitIndex=false',
            'update-index',
            '--no-split-index'
          ],
          {
            cwd,
            env: { ...baseEnv, GIT_DIR: tmpGitDir, GIT_WORK_TREE: cwd, GIT_INDEX_FILE: tmpIndex },
            home: opts.home
          }
        )
        if (unsplitRes.exitCode !== 0 || unsplitRes.errorCode || unsplitRes.timedOut) {
          throw Object.assign(
            new Error(
              `Failed to unsplit isolated git index (exit ${unsplitRes.exitCode}${unsplitRes.errorCode ? `, ${unsplitRes.errorCode}` : ''})`
            ),
            { code: 'GIT_INDEX_UNREADABLE' }
          )
        }
        let postUnsplit
        try {
          postUnsplit = parseGitIndexSplitLinkWithHashLen(await readFile(tmpIndex), hashByteLength)
        } catch (err) {
          throw Object.assign(
            new Error(
              `Failed to verify flattened git index after unsplitting (${err instanceof Error ? err.message : String(err)})`
            ),
            { code: 'GIT_INDEX_UNREADABLE' }
          )
        }
        if (postUnsplit.isSplit) {
          throw Object.assign(
            new Error('Isolated git index remained split after update-index --no-split-index'),
            { code: 'GIT_INDEX_UNREADABLE' }
          )
        }
        await utimes(tmpIndex, safeAtimeSec, safeMtimeSec)
      }

      // Refresh stat cache once on the isolated flat copy with `core.splitIndex=false` so
      // parallel `git diff` commands see accurate clean files for stale-mtime entries without
      // ever touching real `.git/index` or `sharedindex.*`.
      const refreshRes = await exec(
        gitBin,
        [
          '--no-optional-locks',
          '-c',
          'core.quotepath=false',
          '-c',
          'core.splitIndex=false',
          'update-index',
          '-q',
          '--refresh'
        ],
        { cwd, env: isolatedEnv, home: opts.home }
      )
      if (
        (refreshRes.exitCode !== 0 && refreshRes.exitCode !== 1) ||
        refreshRes.errorCode ||
        refreshRes.timedOut
      ) {
        throw Object.assign(
          new Error(
            `git update-index --refresh failed (exit ${refreshRes.exitCode}${refreshRes.errorCode ? `, ${refreshRes.errorCode}` : ''})`
          ),
          { code: 'GIT_INDEX_UNREADABLE' }
        )
      }
      // Re-apply source index timestamp AFTER update-index --refresh (which rewrites tmpIndex
      // with mtime=NOW when stale-mtime files are refreshed) so racily-clean modified entries
      // retain `ce_mtime >= tmpIndex_mtime` for every subsequent diff/status call!
      await utimes(tmpIndex, safeAtimeSec, safeMtimeSec)
    }

    return await fn({ gitEnv: isolatedEnv, tmpIndex })
  } finally {
    await rm(tmpDir, { recursive: true, force: true }).catch(() => {})
  }
}

export async function inspectGitContext(targetPath, requestedBaseRef, opts = {}) {
  const cwd = resolve(targetPath)
  const exec = opts.exec ?? execSafe
  const env = opts.env ?? process.env
  const home = opts.home
  const hasDotGit = hasAncestorDotGit(cwd)

  const gitFound = resolveGitBinaryForExec(opts)
  if (!gitFound.path) {
    if (requestedBaseRef || hasDotGit) {
      const detail = gitFound.missingExplicitPath
        ? `Configured git path is not executable: ${gitFound.missingExplicitPath}`
        : 'git executable not found in PATH or trusted system locations'
      throw Object.assign(new Error(`Git is unavailable (${detail})`), { code: 'GIT_UNAVAILABLE' })
    }
    return {
      isGitRepo: false,
      isUnbornRepo: false,
      repoRoot: cwd,
      commitSha: undefined,
      baseRef: undefined,
      pinnedBaseSha: undefined,
      diffText: '',
      diffStat: '',
      numstatAddedLines: 0,
      numstatByFile: new Map(),
      renames: new Map(),
      changedFiles: [],
      untrackedFiles: [],
      deletedFiles: [],
      typeChangedFiles: [],
      gitErrors: []
    }
  }

  const gitBin = gitFound.path
  const gitEnv = { ...(env ?? process.env), GIT_OPTIONAL_LOCKS: '0' }
  const runGit = (args, extraOpts = {}) =>
    exec(
      gitBin,
      [
        '--no-optional-locks',
        '-c',
        'core.quotepath=false',
        '-c',
        'diff.noprefix=false',
        '-c',
        'diff.mnemonicPrefix=false',
        '-c',
        'diff.suppressBlankEmpty=false',
        ...args
      ],
      {
        cwd,
        env: gitEnv,
        home,
        ...extraOpts
      }
    )

  const inGit = await runGit(['rev-parse', '--is-inside-work-tree'])
  if (inGit.errorCode === 'ENOENT' || inGit.errorCode === 'ETIMEDOUT' || inGit.timedOut) {
    if (requestedBaseRef || hasDotGit) {
      throw Object.assign(new Error(`Git execution failed (${inGit.errorCode || 'unavailable'})`), {
        code: 'GIT_UNAVAILABLE'
      })
    }
    return {
      isGitRepo: false,
      isUnbornRepo: false,
      repoRoot: cwd,
      commitSha: undefined,
      baseRef: undefined,
      pinnedBaseSha: undefined,
      diffText: '',
      diffStat: '',
      numstatAddedLines: 0,
      numstatByFile: new Map(),
      renames: new Map(),
      changedFiles: [],
      untrackedFiles: [],
      deletedFiles: [],
      typeChangedFiles: [],
      gitErrors: []
    }
  }

  if (inGit.exitCode !== 0 || inGit.stdout.trim() !== 'true') {
    if (requestedBaseRef) {
      throw Object.assign(
        new Error(
          `Target directory is not a git repository (required for --base ${requestedBaseRef})`
        ),
        { code: 'GIT_UNAVAILABLE' }
      )
    }
    if (hasDotGit) {
      throw Object.assign(new Error('Target directory contains .git but git rev-parse failed'), {
        code: 'GIT_UNAVAILABLE'
      })
    }
    return {
      isGitRepo: false,
      isUnbornRepo: false,
      repoRoot: cwd,
      commitSha: undefined,
      baseRef: undefined,
      pinnedBaseSha: undefined,
      diffText: '',
      diffStat: '',
      numstatAddedLines: 0,
      numstatByFile: new Map(),
      renames: new Map(),
      changedFiles: [],
      untrackedFiles: [],
      deletedFiles: [],
      typeChangedFiles: [],
      gitErrors: []
    }
  }

  const gitErrors = []
  const topRes = await runGit(['rev-parse', '--show-toplevel'])
  let repoRoot = cwd
  if (topRes.exitCode === 0) {
    const rawTop = topRes.stdout.trim()
    if (rawTop) repoRoot = resolve(rawTop)
  } else {
    gitErrors.push(
      `git rev-parse --show-toplevel failed (exit ${topRes.exitCode}${topRes.errorCode ? `, ${topRes.errorCode}` : ''})`
    )
  }

  const headRes = await runGit(['rev-parse', 'HEAD'])
  let commitSha
  let isUnbornRepo = false
  if (headRes.exitCode === 0) {
    const rawHead = headRes.stdout.trim()
    if (isValidCommitSha(rawHead)) {
      commitSha = rawHead
    } else {
      gitErrors.push(
        `git rev-parse HEAD returned invalid commit SHA${rawHead ? ` (${rawHead.slice(0, 48)})` : ' (empty)'}`
      )
    }
  } else {
    const looksUnbornStderr =
      /unknown revision|Needed a single revision|does not have any commits/i.test(
        headRes.stderr || ''
      )
    const symRes = looksUnbornStderr
      ? await runGit(['symbolic-ref', '--quiet', 'HEAD'])
      : { exitCode: 1, stdout: '' }
    if (looksUnbornStderr && symRes.exitCode === 0 && symRes.stdout.trim()) {
      isUnbornRepo = true
    } else {
      gitErrors.push(
        `git rev-parse HEAD failed (exit ${headRes.exitCode}${headRes.errorCode ? `, ${headRes.errorCode}` : ''})`
      )
    }
  }

  let baseRef
  let pinnedBaseSha
  if (requestedBaseRef) {
    const safeRef = assertSafeRef(requestedBaseRef)
    const verify = await runGit(['rev-parse', '--verify', `${safeRef}^{commit}`])
    if (verify.exitCode !== 0) {
      throw Object.assign(new Error(`Unknown git base ref: ${safeRef}`), { code: 'invalid_params' })
    }
    baseRef = safeRef
    const verifiedBaseSha = verify.stdout.trim()
    if (!isValidCommitSha(verifiedBaseSha)) {
      gitErrors.push(
        `git rev-parse --verify returned invalid commit SHA for ${safeRef}${verifiedBaseSha ? ` (${verifiedBaseSha.slice(0, 48)})` : ' (empty)'}`
      )
    } else if (commitSha) {
      const mb = await runGit(['merge-base', verifiedBaseSha, commitSha])
      if (mb.exitCode === 0) {
        const mbSha = mb.stdout.trim()
        if (isValidCommitSha(mbSha)) {
          pinnedBaseSha = mbSha
        } else {
          gitErrors.push('git merge-base returned invalid commit SHA')
        }
      } else if (isNoCommonAncestorResult(mb)) {
        pinnedBaseSha = verifiedBaseSha
      } else {
        gitErrors.push(
          `git merge-base failed (exit ${mb.exitCode}${mb.errorCode ? `, ${mb.errorCode}` : ''})`
        )
      }
    } else {
      pinnedBaseSha = verifiedBaseSha
    }
  } else if (commitSha) {
    let baseResolveFailed = false
    for (const candidate of ['main', 'master']) {
      const verify = await runGit(['rev-parse', '--verify', `${candidate}^{commit}`])
      if (verify.exitCode === 0) {
        const candidateSha = verify.stdout.trim()
        if (!isValidCommitSha(candidateSha)) {
          gitErrors.push(`git rev-parse --verify ${candidate} returned invalid commit SHA`)
          baseResolveFailed = true
          break
        }
        baseRef = candidate
        const mb = await runGit(['merge-base', candidateSha, commitSha])
        if (mb.exitCode === 0) {
          const mbSha = mb.stdout.trim()
          if (isValidCommitSha(mbSha)) {
            pinnedBaseSha = mbSha
          } else {
            gitErrors.push('git merge-base returned invalid commit SHA')
          }
        } else if (isNoCommonAncestorResult(mb)) {
          pinnedBaseSha = candidateSha
        } else {
          gitErrors.push(
            `git merge-base failed (exit ${mb.exitCode}${mb.errorCode ? `, ${mb.errorCode}` : ''})`
          )
        }
        break
      }
      if (!isMissingGitRefError(verify)) {
        gitErrors.push(
          `git rev-parse --verify ${candidate} failed (exit ${verify.exitCode}${verify.errorCode ? `, ${verify.errorCode}` : ''})`
        )
        baseResolveFailed = true
        break
      }
    }
    if (!baseRef && !baseResolveFailed) {
      const prev = await runGit(['rev-parse', '--verify', 'HEAD~1^{commit}'])
      if (prev.exitCode === 0) {
        const prevSha = prev.stdout.trim()
        if (isValidCommitSha(prevSha)) {
          baseRef = 'HEAD~1'
          pinnedBaseSha = prevSha
        } else {
          gitErrors.push('git rev-parse --verify HEAD~1 returned invalid commit SHA')
        }
      } else if (isMissingGitRefError(prev)) {
        baseRef = 'HEAD'
        pinnedBaseSha = commitSha
      } else {
        gitErrors.push(
          `git rev-parse --verify HEAD~1 failed (exit ${prev.exitCode}${prev.errorCode ? `, ${prev.errorCode}` : ''})`
        )
      }
    }
  }

  let diffText = ''
  let diffStat = ''
  let numstatAddedLines = 0
  let numstatByFile = new Map()
  let renames = new Map()
  let typeChangedFiles = new Set()
  const changedSet = new Set()
  const deletedSet = new Set()

  // For unborn repos (zero commits yet), diff working tree & index against Git's canonical empty tree
  const diffBase = pinnedBaseSha || (isUnbornRepo ? EMPTY_TREE_SHA : undefined)

  const diffArgs = diffBase
    ? ['diff', '--unified=3', '--no-color', diffBase, '--']
    : ['diff', '--unified=3', '--no-color', '--']
  const statArgs = diffBase
    ? ['diff', '--stat', '--no-color', diffBase, '--']
    : ['diff', '--stat', '--no-color', '--']
  const numstatArgs = diffBase
    ? ['diff', '--numstat', '-z', diffBase, '--']
    : ['diff', '--numstat', '-z', '--']
  const namesArgs = diffBase
    ? ['diff', '--name-only', '-z', diffBase, '--']
    : ['diff', '--name-only', '-z', '--']
  const deletedArgs = diffBase
    ? ['diff', '--name-only', '--diff-filter=D', '-z', diffBase, '--']
    : ['diff', '--name-only', '--diff-filter=D', '-z', '--']
  const renameArgs = diffBase
    ? ['diff', '--name-status', '-M', '-z', diffBase, '--']
    : ['diff', '--name-status', '-M', '-z', '--']

  let isolatedResults
  try {
    isolatedResults = await withIsolatedGitIndex(
      repoRoot,
      async ({ gitEnv: isolatedGitEnv }) => {
        const runIsolatedGit = (args) => runGit(args, { env: isolatedGitEnv })
        return Promise.all([
          runIsolatedGit(diffArgs),
          runIsolatedGit(statArgs),
          runIsolatedGit(numstatArgs),
          runIsolatedGit(namesArgs),
          runIsolatedGit(deletedArgs),
          runIsolatedGit(renameArgs),
          runIsolatedGit(['status', '--porcelain=v1', '-z', '--untracked-files=all'])
        ])
      },
      { exec, gitPath: gitBin, env: gitEnv, home }
    )
  } catch (err) {
    gitErrors.push(
      `git index isolation failed: ${err instanceof Error ? err.message : String(err)}`
    )
    return {
      isGitRepo: true,
      isUnbornRepo,
      repoRoot,
      commitSha,
      baseRef,
      pinnedBaseSha,
      diffText,
      diffStat,
      numstatAddedLines,
      numstatByFile,
      renames,
      changedFiles: [],
      untrackedFiles: [],
      deletedFiles: [],
      typeChangedFiles: [],
      stagedDeleteUntrackedConflicts: [],
      gitErrors
    }
  }
  const [diffRes, statRes, numstatRes, namesRes, deletedRes, renameRes, statusRes] = isolatedResults

  if (diffRes.exitCode === 0) {
    diffText = diffRes.stdout
  } else {
    gitErrors.push(
      `git diff failed (exit ${diffRes.exitCode}${diffRes.errorCode ? `, ${diffRes.errorCode}` : ''})`
    )
  }

  if (statRes.exitCode === 0) {
    diffStat = statRes.stdout.trim()
  } else {
    gitErrors.push(
      `git diff --stat failed (exit ${statRes.exitCode}${statRes.errorCode ? `, ${statRes.errorCode}` : ''})`
    )
  }

  if (numstatRes.exitCode === 0) {
    const parsedNumstat = parseNumstatZ(numstatRes.stdout)
    numstatAddedLines = parsedNumstat.addedLines
    numstatByFile = parsedNumstat.perFile
  } else {
    gitErrors.push(
      `git diff --numstat -z failed (exit ${numstatRes.exitCode}${numstatRes.errorCode ? `, ${numstatRes.errorCode}` : ''})`
    )
  }

  if (namesRes.exitCode === 0) {
    for (const rel of parseNulPaths(namesRes.stdout)) {
      changedSet.add(rel)
    }
  } else {
    gitErrors.push(
      `git diff --name-only -z failed (exit ${namesRes.exitCode}${namesRes.errorCode ? `, ${namesRes.errorCode}` : ''})`
    )
  }

  if (deletedRes.exitCode === 0) {
    for (const rel of parseNulPaths(deletedRes.stdout)) {
      deletedSet.add(rel)
    }
  } else {
    gitErrors.push(
      `git diff --diff-filter=D failed (exit ${deletedRes.exitCode}${deletedRes.errorCode ? `, ${deletedRes.errorCode}` : ''})`
    )
  }

  if (renameRes.exitCode === 0) {
    const parsedRenames = parseNameStatusRenamesZ(renameRes.stdout)
    renames = parsedRenames.renames
    typeChangedFiles = parsedRenames.typeChangedFiles
    for (const rel of typeChangedFiles) {
      deletedSet.delete(rel)
      changedSet.add(rel)
    }
  } else {
    gitErrors.push(
      `git diff --name-status -M failed (exit ${renameRes.exitCode}${renameRes.errorCode ? `, ${renameRes.errorCode}` : ''})`
    )
  }

  const untrackedFiles = []
  const stagedDeleteUntrackedConflicts = []
  if (statusRes.exitCode === 0) {
    const parsed = parsePorcelainZ(statusRes.stdout)
    const untrackedSet = new Set(parsed.untracked)
    for (const rel of parsed.changed) changedSet.add(rel)
    for (const rel of parsed.untracked) untrackedFiles.push(rel)
    for (const rel of parsed.deleted) {
      if (untrackedSet.has(rel)) {
        stagedDeleteUntrackedConflicts.push(rel)
      } else {
        deletedSet.add(rel)
      }
    }
    // If a file is staged-deleted (`D `) AND also present as untracked (`??`) on disk,
    // it MUST NOT be suppressed as deleted by `diff --diff-filter=D` either.
    for (const rel of untrackedSet) {
      if (deletedSet.has(rel)) {
        deletedSet.delete(rel)
        if (!stagedDeleteUntrackedConflicts.includes(rel)) {
          stagedDeleteUntrackedConflicts.push(rel)
        }
      }
    }
    for (const rel of typeChangedFiles) {
      deletedSet.delete(rel)
    }
  } else {
    gitErrors.push(
      `git status --porcelain=v1 -z failed (exit ${statusRes.exitCode}${statusRes.errorCode ? `, ${statusRes.errorCode}` : ''})`
    )
  }

  return {
    isGitRepo: true,
    isUnbornRepo,
    repoRoot,
    commitSha,
    baseRef,
    pinnedBaseSha,
    diffText,
    diffStat,
    numstatAddedLines,
    numstatByFile,
    renames,
    changedFiles: [...changedSet].sort(),
    untrackedFiles: [...new Set(untrackedFiles)].sort(),
    deletedFiles: [...deletedSet].sort(),
    typeChangedFiles: [...typeChangedFiles].sort(),
    stagedDeleteUntrackedConflicts: [...new Set(stagedDeleteUntrackedConflicts)].sort(),
    gitErrors
  }
}

export async function verifyLiveGitHead(targetPath, opts = {}) {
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
  const exec = opts.exec ?? execSafe
  const gitFound = resolveGitBinaryForExec(opts)
  if (!gitFound.path) {
    return { ok: false, error: 'git executable unavailable' }
  }
  const verifyEnv = { ...(opts.env ?? process.env), GIT_OPTIONAL_LOCKS: '0' }
  const runGit = (args) =>
    exec(gitFound.path, ['--no-optional-locks', '-c', 'core.quotepath=false', ...args], {
      cwd,
      env: verifyEnv,
      home: opts.home
    })
  const topRes = await runGit(['rev-parse', '--show-toplevel'])
  if (topRes.exitCode !== 0 || !topRes.stdout.trim()) {
    return { ok: false, error: 'Target directory is not inside a readable git repository' }
  }
  const repoRoot = resolve(topRes.stdout.trim())
  const headRes = await exec(
    gitFound.path,
    ['--no-optional-locks', '-c', 'core.quotepath=false', 'rev-parse', '--verify', 'HEAD'],
    { cwd: repoRoot, env: verifyEnv, home: opts.home }
  )
  if (headRes.exitCode !== 0 || !headRes.stdout.trim()) {
    return { ok: false, error: `Unable to resolve live git HEAD (exit ${headRes.exitCode})` }
  }
  return { ok: true, repoRoot, commitSha: headRes.stdout.trim() }
}

export async function gitShowFromBase(targetPath, pinnedBaseRef, relPath, opts = {}) {
  const safeRef = assertSafeRef(pinnedBaseRef)
  let safeRel
  if (opts.trustGitManifestPath) {
    if (!isSafeGitManifestPath(relPath)) {
      return {
        exists: true,
        content: undefined,
        error: 'Unsafe or unreadable git manifest path'
      }
    }
    safeRel = relPath
  } else {
    safeRel = assertSafeRelPath(relPath)
  }
  const exec = opts.exec ?? execSafe
  const gitFound = resolveGitBinaryForExec(opts)
  if (!gitFound.path) {
    return { exists: true, content: undefined, error: 'git executable unavailable' }
  }
  const showEnv = { ...(opts.env ?? process.env), GIT_OPTIONAL_LOCKS: '0' }
  const res = await exec(
    gitFound.path,
    ['--no-optional-locks', '-c', 'core.quotepath=false', 'show', `${safeRef}:${safeRel}`],
    { cwd: resolve(targetPath), env: showEnv, home: opts.home }
  )
  if (res.exitCode === 0) {
    return { exists: true, content: res.stdout, error: undefined }
  }
  if (res.errorCode === 'ENOENT' || res.errorCode === 'ETIMEDOUT' || res.timedOut) {
    return {
      exists: true,
      content: undefined,
      error: `git show failed (${res.errorCode || 'execution error'})`
    }
  }
  const errText = (res.stderr || '').trim()
  // Strictly distinguish "path absent in a valid base commit" from "invalid/unreadable base object"
  if (/invalid object name|not a valid object name|bad revision|unknown revision/i.test(errText)) {
    return {
      exists: true,
      content: undefined,
      error: `Pinned base ref "${safeRef}" is invalid or unreadable`
    }
  }
  if (
    res.exitCode === 128 &&
    /exists on disk, but not in|path '[\s\S]*' does not exist in|does not exist in '/i.test(errText)
  ) {
    return { exists: false, content: undefined, error: undefined }
  }
  return {
    exists: true,
    content: undefined,
    error: `git show failed with exit code ${res.exitCode}`
  }
}

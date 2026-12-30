import {
  assert,
  describe,
  mockEditorHost,
  mockHost,
  mountWorker,
  test,
  type WorkerModule
} from 'agent-loft/testing'

/**
 * CogniVein (智脉) — Phase 1 Contract/Docs/Safety Self-Checks & Phase 2 Full E2E Lifecycle Tests (v0.3.0)
 *
 * - Phase 1 ALWAYS executes: cross-checks README.md and docs/USER_GUIDE.md against docs/CONTRACT.md
 *   and docs/CONTRACT-v0.3.md, validates manifest invariants (needsReconsent: false), and enforces
 *   static safety across src/, editor/, panel/, and bin/.
 * - Phase 2 ALWAYS executes with 0 skipped tests: exercises v0.1/v0.2 3-Bot branching lifecycle,
 *   3-way merge, sidebar panel v0.3 Gate/Strike/Blind-Audit UI closed-loop, and automatically
 *   activates live bin/cognivein-gate.mjs CLI & live src/gate Worker RPC assertions once Lane 1 merges.
 * - Zero real network requests, zero hardcoded local user paths, and zero real ~/agent-loft side effects.
 */

type NodeChildProcess = {
  execFileSync(
    file: string,
    args: readonly string[],
    opts?: {
      cwd?: string
      env?: Record<string, string | undefined>
      encoding?: 'utf8'
      stdio?: ['ignore', 'pipe', 'pipe']
    }
  ): string
}

type NodeFs = {
  existsSync(p: string): boolean
  readFileSync(p: string, enc: 'utf8'): string
  readFileSync(p: string): Uint8Array
  writeFileSync(p: string, data: string, opts?: { mode?: number }): void
  mkdirSync(p: string, opts?: { recursive?: boolean }): void
  mkdtempSync(prefix: string): string
  readdirSync(
    p: string,
    opts: { withFileTypes: true }
  ): Array<{
    name: string
    isDirectory(): boolean
    isFile(): boolean
  }>
  statSync(p: string): { size: number }
  rmSync(p: string, opts?: { recursive?: boolean; force?: boolean }): void
  chmodSync(p: string, mode: number): void
}

type NodePath = {
  join(...parts: string[]): string
  resolve(...parts: string[]): string
  dirname(p: string): string
  extname(p: string): string
  relative(from: string, to: string): string
}

type NodeOs = {
  tmpdir(): string
}

type NodeUrl = {
  fileURLToPath(u: string): string
  pathToFileURL(p: string): { href: string }
}

type NodeProcess = {
  env: Record<string, string | undefined>
  execPath: string
}

const nodeProcess = (globalThis as Record<string, unknown>)['process'] as NodeProcess

async function loadNodeModule<T>(specifier: string): Promise<T> {
  return (await import(specifier)) as T
}

const fs = await loadNodeModule<NodeFs>('node:fs')
const path = await loadNodeModule<NodePath>('node:path')
const os = await loadNodeModule<NodeOs>('node:os')
const url = await loadNodeModule<NodeUrl>('node:url')
const childProcess = await loadNodeModule<NodeChildProcess>('node:child_process')

const THIS_DIR = path.dirname(url.fileURLToPath(import.meta.url))
const REPO_ROOT = path.resolve(THIS_DIR, '..')

const EXPECTED_CAPABILITIES = [
  'storage:own',
  'settings:own',
  'workspace:read',
  'workspace:write',
  'agent:read',
  'notifications:show'
] as const

const EXPECTED_COMMANDS = [
  'cognivein.openCanvas',
  'cognivein.newSandbox',
  'cognivein.archiveActive'
] as const

const EXPECTED_V03_COMMANDS = ['cognivein.runGate', 'cognivein.generateAuditBrief'] as const

const EXPECTED_SETTINGS = [
  'defaultMainBot',
  'archiveDir',
  'autoWriteArchiveFile',
  'defaultDispatchMode'
] as const

const EXPECTED_V03_SETTINGS = ['oxlintPath', 'gateStrictTools'] as const

const EXPECTED_V03_RPCS = [
  'cognivein.branch.runGate',
  'cognivein.branch.dispatchRepair',
  'cognivein.branch.resetStrike',
  'cognivein.branch.generateAuditBrief',
  'cognivein.branch.dispatchBlindVerify',
  'cognivein.branch.recordVerifyVerdict'
] as const

const CANARY_AUTHOR_NOISE = 'CANARY_AUTHOR_CHAT_NOISE_v030_7b9d2a'

const CONTRACTED_CORE_FILES = [
  'src/types.ts',
  'src/protocol.ts',
  'src/graph.ts',
  'src/bot-bridge.ts',
  'src/main.ts'
] as const

const CONTRACTED_EDITOR_FILES = [
  'editor/types.ts',
  'editor/sync.ts',
  'editor/layout.ts',
  'editor/styles.ts',
  'editor/canvas.ts',
  'editor/main.ts'
] as const

const CONTRACTED_PANEL_FILES = [
  'panel/types.ts',
  'panel/state.ts',
  'panel/styles.ts',
  'panel/mini-graph.ts',
  'panel/views.ts',
  'panel/main.ts'
] as const

const CONTRACTED_ASSET_FILES = [
  'assets/icon.png',
  'assets/cover.png',
  'templates/starter.cognivein.json'
] as const

function repoPath(...segments: string[]): string {
  return path.join(REPO_ROOT, ...segments)
}

function readUtf8(relPath: string): string {
  const full = repoPath(relPath)
  assert.ok(fs.existsSync(full), `Expected file to exist: ${relPath}`)
  const text = fs.readFileSync(full, 'utf8')
  assert.ok(text.trim().length > 0, `Expected non-empty UTF-8 file: ${relPath}`)
  assert.ok(!text.includes('\uFFFD'), `Expected valid UTF-8 without replacement chars: ${relPath}`)
  return text
}

function extractContractRpcNames(contractText: string): string[] {
  const names = new Set<string>()
  const rowPattern = /^\|\s*`'(cognivein\.[a-zA-Z0-9_.]+)'`\s*\|/gm
  let match: RegExpExecArray | null
  while ((match = rowPattern.exec(contractText)) !== null) {
    names.add(match[1])
  }
  return [...names]
}

function extractContractManifest(contractText: string): {
  capabilities: Array<{ kind: string }>
  contributes: {
    commands: Array<{ id: string }>
    keybindings: Array<{ command: string; key: string }>
    customEditors: Array<{ id: string; extensions: string[] }>
    settings: Array<{ key: string; default?: unknown }>
  }
} {
  const sectionIdx = contractText.indexOf('## 6. Final Production `agent-loft-plugin.json`')
  assert.ok(sectionIdx >= 0, 'CONTRACT.md must include Section 6 production manifest')
  const slice = contractText.slice(sectionIdx)
  const jsonMatch = /```json\s*([\s\S]*?)```/.exec(slice)
  assert.ok(jsonMatch, 'CONTRACT.md Section 6 must include a fenced JSON block')
  return JSON.parse(jsonMatch[1])
}

function collectFilesRecursive(dir: string, exts: readonly string[]): string[] {
  if (!fs.existsSync(dir)) return []
  const out: string[] = []
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    const full = path.join(dir, entry.name)
    if (entry.isDirectory()) {
      out.push(...collectFilesRecursive(full, exts))
    } else if (entry.isFile() && exts.includes(path.extname(entry.name))) {
      out.push(full)
    }
  }
  return out
}

function readPngDimensions(bytes: Uint8Array): { width: number; height: number } {
  const sig = [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]
  assert.ok(bytes.length >= 24, 'PNG file is shorter than 24 bytes')
  for (let i = 0; i < sig.length; i++) {
    assert.equal(bytes[i], sig[i], `Invalid PNG magic byte at offset ${i}`)
  }
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength)
  return {
    width: view.getUint32(16, false),
    height: view.getUint32(20, false)
  }
}

// =============================================================================
// Phase 1: Contract & Documentation Self-Checks (ALWAYS executed)
// =============================================================================

describe('Phase 1 — Contract, Documentation & Static Safety Self-Checks', () => {
  test('README.md and docs/USER_GUIDE.md are valid bilingual UTF-8 docs aligned with docs/CONTRACT.md', () => {
    const contract = readUtf8('docs/CONTRACT.md')
    const readme = readUtf8('README.md')
    const guide = readUtf8('docs/USER_GUIDE.md')
    const manifest = extractContractManifest(contract)
    const contractRpcNames = extractContractRpcNames(contract)

    // Bilingual verification: both Chinese and English substantial content in both docs
    for (const [label, content] of [
      ['README.md', readme],
      ['docs/USER_GUIDE.md', guide]
    ] as const) {
      const zhChars = content.match(/[\u4e00-\u9fff]/g) ?? []
      const enWords = content.match(/\b[A-Za-z]{4,}\b/g) ?? []
      assert.ok(zhChars.length >= 200, `${label} must contain substantial Chinese documentation`)
      assert.ok(enWords.length >= 150, `${label} must contain substantial English documentation`)
    }

    // Cross-check all 6 least-privilege capabilities against CONTRACT.md
    const contractCaps = manifest.capabilities.map((c) => c.kind)
    assert.deepEqual([...contractCaps], [...EXPECTED_CAPABILITIES])
    for (const cap of contractCaps) {
      assert.ok(readme.includes(cap), `README.md must document capability ${cap}`)
      assert.ok(guide.includes(cap), `docs/USER_GUIDE.md must document capability ${cap}`)
    }

    // Cross-check all 3 command IDs against CONTRACT.md
    const contractCommands = manifest.contributes.commands.map((c) => c.id)
    assert.deepEqual([...contractCommands], [...EXPECTED_COMMANDS])
    for (const cmdId of contractCommands) {
      assert.ok(readme.includes(cmdId), `README.md must document command ${cmdId}`)
      assert.ok(guide.includes(cmdId), `docs/USER_GUIDE.md must document command ${cmdId}`)
    }

    // Cross-check all 19 RPC methods + push event against CONTRACT.md
    assert.equal(contractRpcNames.length, 19, 'CONTRACT.md should declare exactly 19 RPC methods')
    for (const rpcName of contractRpcNames) {
      assert.ok(readme.includes(rpcName), `README.md must document RPC method ${rpcName}`)
    }
    assert.ok(
      readme.includes('cognivein.updated'),
      'README.md must document cognivein.updated push event'
    )

    // User guide must reference key workflow RPCs & CLI dispatch commands
    const keyGuideRpcs = [
      'cognivein.sandbox.create',
      'cognivein.main.addNode',
      'cognivein.branch.previewBrief',
      'cognivein.branch.fork',
      'cognivein.branch.dispatch',
      'cognivein.branch.syncReply',
      'cognivein.branch.addManualReply',
      'cognivein.branch.lock',
      'cognivein.branch.reopen',
      'cognivein.branch.merge',
      'cognivein.sandbox.archive',
      'cognivein.sandbox.forkFromArchive',
      'cognivein.sandbox.exportMarkdown',
      'cognivein.sandbox.openInEditor',
      'cognivein.sandbox.syncDoc'
    ]
    for (const rpcName of keyGuideRpcs) {
      assert.ok(guide.includes(rpcName), `docs/USER_GUIDE.md must document workflow RPC ${rpcName}`)
    }

    // Cross-check shortcut, custom editor extension, archive path, storage key, settings & sidebar tabs
    const shortcutKey = manifest.contributes.keybindings[0]?.key
    assert.equal(shortcutKey, 'Mod+Shift+V')
    const editorExt = manifest.contributes.customEditors[0]?.extensions[0]
    assert.equal(editorExt, '.cognivein.json')
    const archiveSetting = manifest.contributes.settings.find((s) => s.key === 'archiveDir')
    assert.equal(archiveSetting?.default, '~/agent-loft/archives/cognivein')

    const sharedRequiredTokens = [
      '⌘⇧V',
      'Mod+Shift+V',
      '.cognivein.json',
      '~/agent-loft/archives/cognivein',
      'cognivein.store.v1',
      'templates/starter.cognivein.json',
      'files.saveAs',
      'agent-loft orchestration send --to bot:<name> --chat new',
      '前情提要',
      'Merge Digest',
      'sealHash',
      'mergeDocuments',
      'editor/sync.ts',
      '脉络',
      '分叉',
      '归档库',
      ...EXPECTED_SETTINGS
    ]
    for (const token of sharedRequiredTokens) {
      assert.ok(readme.includes(token), `README.md missing contracted token: ${token}`)
      assert.ok(guide.includes(token), `docs/USER_GUIDE.md missing contracted token: ${token}`)
    }

    // README must document required Agent Loft plugin CLI commands
    for (const cliCmd of [
      'plugin types',
      'plugin validate',
      'plugin test',
      'plugin check',
      'plugin install',
      'plugin dev load'
    ]) {
      assert.ok(readme.includes(cliCmd), `README.md missing CLI workflow command: ${cliCmd}`)
    }

    // Cross-check v0.3.0 contract, bilingual docs & manifest compatibility (needsReconsent: false)
    const contractV03 = readUtf8('docs/CONTRACT-v0.3.md')
    assert.ok(contractV03.includes('SELF_APPROVAL_BLOCKED'))
    assert.ok(contractV03.includes('STRIKE_3_HALTED'))

    const v03SharedTokens = [
      '0.3.0',
      '⌘⇧G',
      'Mod+Shift+G',
      'cognivein-gate',
      'Oracle-Direct',
      'Strike',
      'SELF_APPROVAL_BLOCKED',
      'STRIKE_3_HALTED',
      'AUDIT_INDEX.md',
      'needsReconsent: false',
      ...EXPECTED_V03_COMMANDS,
      ...EXPECTED_V03_SETTINGS,
      ...EXPECTED_V03_RPCS
    ]
    for (const token of v03SharedTokens) {
      assert.ok(readme.includes(token), `README.md missing v0.3.0 token: ${token}`)
      assert.ok(guide.includes(token), `docs/USER_GUIDE.md missing v0.3.0 token: ${token}`)
    }
    assert.equal(
      readme.includes('verified by host installer'),
      false,
      'README.md must not overstate needsReconsent as verified by host installer'
    )
    assert.ok(
      readme.includes('determined during host installation'),
      'README.md must align wording to determined during host installation'
    )

    // Validate live agent-loft-plugin.json (both pre-Phase-3 and post-Phase-3 assembly)
    const liveManifest = JSON.parse(readUtf8('agent-loft-plugin.json')) as {
      version: string
      capabilities: Array<{ kind: string }>
      contributes: {
        commands: Array<{ id: string }>
        keybindings: Array<{ command: string; key: string }>
        settings: Array<{ key: string }>
      }
    }
    assert.deepEqual(
      liveManifest.capabilities.map((c) => c.kind),
      [...EXPECTED_CAPABILITIES],
      'Capabilities MUST stay unchanged in v0.3.0/v0.4.0 so host upgrade has needsReconsent: false'
    )
    if (liveManifest.version === '0.3.0' || liveManifest.version === '0.4.0') {
      const cmdIds = liveManifest.contributes.commands.map((c) => c.id)
      for (const cmdId of [...EXPECTED_COMMANDS, ...EXPECTED_V03_COMMANDS]) {
        assert.ok(cmdIds.includes(cmdId), `v0.4.0 manifest missing command: ${cmdId}`)
      }
      assert.ok(
        liveManifest.contributes.keybindings.some(
          (k) => k.command === 'cognivein.runGate' && k.key === 'Mod+Shift+G'
        ),
        'v0.4.0 manifest missing Mod+Shift+G keybinding for cognivein.runGate'
      )
      const settingKeys = liveManifest.contributes.settings.map((s) => s.key)
      for (const key of [...EXPECTED_SETTINGS, ...EXPECTED_V03_SETTINGS]) {
        assert.ok(settingKeys.includes(key), `v0.4.0 manifest missing setting: ${key}`)
      }
    }
  })

  test('static safety invariants: zero external CDN/network URLs, zero unsafe innerHTML/eval, and zero local home paths', () => {
    const sourceDirs = ['src', 'editor', 'panel', 'bin'].map((d) => repoPath(d))
    const files = sourceDirs
      .flatMap((d) => collectFilesRecursive(d, ['.ts', '.tsx', '.js', '.mjs', '.html', '.css']))
      .filter((f) => !f.endsWith('.test.ts') && !f.endsWith('.test.tsx'))

    const allowedNamespaces = new Set([
      'http://www.w3.org/2000/svg',
      'http://www.w3.org/1999/xlink',
      'http://www.w3.org/1999/xhtml'
    ])
    const urlPattern = /https?:\/\/[^\s'"`)>]+/gi
    const unsafeInnerHtmlPattern = /\.innerHTML\s*(?:\+=|=\s*(?!['"]['"]\s*(?:;|$|\n)))/
    const unsafeDomSinkPattern =
      /(\.outerHTML\s*=|\.insertAdjacentHTML\s*\(|document\.write\s*\(|\beval\s*\(|\bnew\s+Function\s*\()/
    const slash = String.fromCharCode(47)
    const localHomePathPattern = new RegExp(
      `(?:^|[\\s'"\`(=])(?:${slash}Users${slash}|${slash}home${slash}|C:\\\\\\\\Users\\\\\\\\)[A-Za-z0-9._-]+`,
      'i'
    )

    for (const file of files) {
      const rel = path.relative(REPO_ROOT, file)
      const content = fs.readFileSync(file, 'utf8')

      let match: RegExpExecArray | null
      urlPattern.lastIndex = 0
      while ((match = urlPattern.exec(content)) !== null) {
        const found = match[0]
        assert.ok(
          allowedNamespaces.has(found),
          `External network/CDN URL forbidden in ${rel}: ${found}`
        )
      }

      assert.ok(
        !unsafeInnerHtmlPattern.test(content),
        `Unsafe innerHTML assignment forbidden in ${rel}`
      )
      assert.ok(
        !unsafeDomSinkPattern.test(content),
        `Unsafe DOM sink or dynamic eval forbidden in ${rel}`
      )
      assert.ok(
        !localHomePathPattern.test(content),
        `Hardcoded machine-local user home path forbidden in ${rel}`
      )
    }
  })

  test('assets and starter template satisfy manifest constraints when present', () => {
    const starterPath = repoPath('templates/starter.cognivein.json')
    if (fs.existsSync(starterPath)) {
      const stat = fs.statSync(starterPath)
      assert.ok(stat.size <= 256 * 1024, 'templates/starter.cognivein.json must be <= 256 KB')
      const doc = JSON.parse(readUtf8('templates/starter.cognivein.json')) as Record<
        string,
        unknown
      >
      assert.equal(doc['schemaVersion'], 1)
      assert.equal(typeof doc['id'], 'string')
      assert.equal(typeof doc['title'], 'string')
      assert.equal(typeof doc['goal'], 'string')
      assert.ok(Array.isArray(doc['mainNodes']) && doc['mainNodes'].length >= 1)
      assert.ok(Array.isArray(doc['branches']) && doc['branches'].length >= 3)
      for (const b of doc['branches'] as Array<Record<string, unknown>>) {
        assert.ok(
          Array.isArray(b['workLog']) && b['workLog'].length >= 3,
          `starter branch ${String(b['id'])} must include >= 3 concrete workLog items`
        )
        assert.ok(
          Array.isArray(b['artifacts']) && b['artifacts'].length >= 2,
          `starter branch ${String(b['id'])} must include >= 2 concrete artifacts`
        )
        assert.ok(
          Array.isArray(b['replies']) && b['replies'].length >= 3,
          `starter branch ${String(b['id'])} must include >= 3 multi-turn replies`
        )
      }
    }

    const iconPath = repoPath('assets/icon.png')
    if (fs.existsSync(iconPath)) {
      const bytes = fs.readFileSync(iconPath)
      assert.ok(bytes.length <= 256 * 1024, 'assets/icon.png must be <= 256 KB')
      const { width, height } = readPngDimensions(bytes)
      assert.equal(width, height, `assets/icon.png must be square (got ${width}x${height})`)
      assert.ok(width >= 128, `assets/icon.png must be >= 128x128 (got ${width}x${height})`)
    }

    const coverPath = repoPath('assets/cover.png')
    if (fs.existsSync(coverPath)) {
      const bytes = fs.readFileSync(coverPath)
      assert.ok(bytes.length <= 1024 * 1024, 'assets/cover.png must be <= 1024 KB')
      const { width, height } = readPngDimensions(bytes)
      assert.ok(
        width >= 800 && height >= 500,
        `assets/cover.png must be >= 800x500 (got ${width}x${height})`
      )
      assert.equal(
        width * 10,
        height * 16,
        `assets/cover.png must be 16:10 aspect ratio (got ${width}x${height})`
      )
    }
  })
})

// =============================================================================
// Phase 2: Full E2E Lifecycle Suite (auto-activated post-merge on main)
// =============================================================================

const HAS_CORE_MAIN = fs.existsSync(repoPath('src/main.ts'))
const HAS_CORE_GRAPH = fs.existsSync(repoPath('src/graph.ts'))
const HAS_CORE_BRIDGE = fs.existsSync(repoPath('src/bot-bridge.ts'))
const CORE_PRESENT = HAS_CORE_MAIN && HAS_CORE_GRAPH && HAS_CORE_BRIDGE
const HAS_V03_CLI = fs.existsSync(repoPath('bin/cognivein-gate.mjs'))
const HAS_V03_GATE_ENGINE = fs.existsSync(repoPath('src/gate'))

interface FakeCliFixture {
  rootDir: string
  binDir: string
  workspaceDir: string
  archiveDir: string
  cliPath: string
  statePath: string
  setOffline(offline: boolean): void
  readInvocations(): Array<{ args: string[] }>
  cleanup(): void
}

function createFakeAgentLoftCli(): FakeCliFixture {
  const rootDir = fs.mkdtempSync(path.join(os.tmpdir(), 'cognivein-e2e-'))
  const binDir = path.join(rootDir, 'bin')
  const workspaceDir = path.join(rootDir, 'workspace')
  const archiveDir = path.join(rootDir, 'archives')
  const statePath = path.join(rootDir, 'cli-state.json')
  const cliPath = path.join(binDir, 'agent-loft')
  const scriptPath = path.join(binDir, 'agent-loft-fake.mjs')

  fs.mkdirSync(binDir, { recursive: true })
  fs.mkdirSync(workspaceDir, { recursive: true })
  fs.mkdirSync(archiveDir, { recursive: true })

  const initialState = {
    offline: false,
    seq: 0,
    invocations: [] as Array<{ args: string[] }>,
    chatsByBot: {
      'Sol6.2': [],
      Helium: [],
      Carbon: [],
      neon4: [
        {
          id: 'chat_main_neon4',
          chatId: 'chat_main_neon4',
          title: 'Mainline Coordinator',
          activeAgo: '1m ago',
          lastActivityAt: 1798400000000,
          lastAsked: 'Track architecture plan',
          lastAsk: 'Track architecture plan',
          lastSaid: 'Mainline ready to receive merged digests.',
          lastReply: 'Mainline ready to receive merged digests.',
          home: true,
          isHome: true,
          self: false,
          closed: false
        }
      ]
    }
  }
  fs.writeFileSync(statePath, JSON.stringify(initialState, null, 2))

  const script = `import fs from 'node:fs'

const stateFile = ${JSON.stringify(statePath)}
const lockDir = \`\${stateFile}.lock\`
const args = process.argv.slice(2)
function withStateLock(fn) {
  let locked = false
  const deadline = Date.now() + 2000
  while (!locked) {
    try {
      fs.mkdirSync(lockDir)
      locked = true
    } catch (err) {
      if (err && err.code !== 'EEXIST') throw err
      if (Date.now() >= deadline) break
      const spinUntil = Date.now() + 2
      while (Date.now() < spinUntil) {}
    }
  }
  try {
    return fn()
  } finally {
    if (locked) {
      try {
        fs.rmdirSync(lockDir)
      } catch {}
    }
  }
}
function readState() {
  for (let attempt = 0; attempt < 5; attempt += 1) {
    try {
      return JSON.parse(fs.readFileSync(stateFile, 'utf8'))
    } catch (err) {
      if (attempt === 4) throw err
    }
  }
}
const state = readState()
state.invocations.push({ args })

function writeStateAtomic(nextState) {
  const tmpFile = \`\${stateFile}.\${process.pid}.\${Math.random().toString(36).slice(2)}.tmp\`
  fs.writeFileSync(tmpFile, JSON.stringify(nextState, null, 2))
  fs.renameSync(tmpFile, stateFile)
}

function saveInvocationOnly() {
  withStateLock(() => {
    const latest = readState()
    latest.invocations.push({ args })
    writeStateAtomic(latest)
  })
}

function save() {
  withStateLock(() => {
    writeStateAtomic(state)
  })
}

function flagValue(name) {
  const idx = args.indexOf(name)
  return idx >= 0 && idx + 1 < args.length ? args[idx + 1] : undefined
}

const wantsJson = args.includes('--json')
if (state.offline) {
  saveInvocationOnly()
  const errPayload = { ok: false, error: { code: 'unavailable', message: 'Simulated offline Agent Loft CLI' } }
  if (wantsJson) {
    process.stdout.write(JSON.stringify(errPayload) + '\\n')
  } else {
    process.stderr.write('Simulated offline Agent Loft CLI\\n')
  }
  process.exit(1)
}

const bots = [
  { id: 'bot_sol', name: 'Sol6.2', agent: 'codex', paused: false, linked: [], specialty: 'Core architecture and worker backend', purpose: 'Core architecture and worker backend', chats: { count: 2, home: true }, chatsCount: 2 },
  { id: 'bot_helium', name: 'Helium', agent: 'antigravity', paused: false, linked: [], specialty: 'Visual editor and canvas layout', purpose: 'Visual editor and canvas layout', chats: { count: 2, home: true }, chatsCount: 2 },
  { id: 'bot_carbon', name: 'Carbon', agent: 'antigravity', paused: false, linked: [], specialty: 'Sidebar panel and archive search', purpose: 'Sidebar panel and archive search', chats: { count: 2, home: true }, chatsCount: 2 },
  { id: 'bot_neon4', name: 'neon4', agent: 'antigravity', paused: false, linked: [], specialty: 'Mainline commander', purpose: 'Mainline commander', chats: { count: 3, home: true }, chatsCount: 3 }
]

if (args[0] === 'bot' && args[1] === 'list') {
  saveInvocationOnly()
  if (wantsJson) {
    process.stdout.write(JSON.stringify({ ok: true, result: { bots, unreachable: [] } }) + '\\n')
  } else {
    for (const b of bots) {
      process.stdout.write(\`\${b.name}\\t\${b.agent}\\t\${b.specialty}\\n\`)
    }
  }
  process.exit(0)
}

if (args[0] === 'bot' && args[1] === 'chats') {
  const botName = flagValue('--bot') || args[2] || 'Sol6.2'
  const chats = state.chatsByBot[botName] || []
  saveInvocationOnly()
  if (wantsJson) {
    process.stdout.write(JSON.stringify({ ok: true, result: { bot: botName, chats } }) + '\\n')
  } else {
    for (const c of chats) {
      process.stdout.write(\`\${c.id}\\t\${c.title}\\t\${c.lastSaid || ''}\\n\`)
    }
  }
  process.exit(0)
}

if (args[0] === 'bot' && args[1] === 'item' && args[2] === 'list') {
  process.stdout.write(JSON.stringify({ ok: true, result: { items: [] } }) + '\\n')
  process.exit(0)
}

if (args[0] === 'bot' && args[1] === 'item' && args[2] === 'show') {
  process.stdout.write(JSON.stringify({ ok: true, result: { item: null } }) + '\\n')
  process.exit(0)
}

if (args[0] === 'worktree' && args[1] === 'ps') {
  process.stdout.write(JSON.stringify({ ok: true, result: { worktrees: [] } }) + '\\n')
  process.exit(0)
}

if (args[0] === 'orchestration' && args[1] === 'send') {
  const to = flagValue('--to') || 'bot:Sol6.2'
  const botName = to.startsWith('bot:') ? to.slice(4) : to
  const bodyFile = flagValue('--body-file')
  const body = bodyFile === '-'
    ? fs.readFileSync(0, 'utf8')
    : (bodyFile && fs.existsSync(bodyFile) ? fs.readFileSync(bodyFile, 'utf8') : (flagValue('--body') || ''))
  const chatArg = flagValue('--chat') || 'new'
  const { messageId, chatId, subject } = withStateLock(() => {
    const latest = readState()
    latest.invocations.push({ args })
    latest.seq += 1
    const subj = flagValue('--subject') || \`Branch Task \${latest.seq}\`
    const msgId = \`msg_e2e_\${latest.seq}_\${process.pid}\`
    const cId = chatArg === 'new' ? \`chat_e2e_\${botName.replace(/[^a-zA-Z0-9]/g, '')}_\${latest.seq}\` : chatArg

    if (!latest.chatsByBot[botName]) latest.chatsByBot[botName] = []
    const existing = latest.chatsByBot[botName].find((c) => c.id === cId)
    const replyText = subj.includes('冷启动盲审')
      ? \`VERDICT: PASSED\\n[\${botName} 独立盲审结论] 已独立复核《\${subj}》，确认无回归。\`
      : \`[\${botName} 结论建议] 已审阅《\${subj}》，建议采用确定性契约与最小权限设计，避免阻塞主线。\${body.length > 0 ? ' (已读取前情提要)' : ''}\`
    if (existing) {
      existing.lastAsked = subj
      existing.lastAsk = subj
      existing.lastSaid = replyText
      existing.lastReply = replyText
      existing.activeAgo = 'just now'
      existing.lastActivityAt = 1798400000000 + latest.seq * 1000
    } else {
      latest.chatsByBot[botName].unshift({
        id: cId,
        chatId: cId,
        title: subj,
        activeAgo: 'just now',
        lastActivityAt: 1798400000000 + latest.seq * 1000,
        lastAsked: subj,
        lastAsk: subj,
        lastSaid: replyText,
        lastReply: replyText,
        home: false,
        isHome: false,
        self: false,
        closed: false
      })
    }
    writeStateAtomic(latest)
    return { messageId: msgId, chatId: cId, subject: subj }
  })

  if (wantsJson) {
    process.stdout.write(JSON.stringify({
      ok: true,
      result: {
        id: messageId,
        messageId,
        chatId,
        chatTitle: subject,
        delivered: true
      }
    }) + '\\n')
  } else {
    process.stdout.write(\`Sent \${messageId} to \${to} (chat: \${chatId})\\n\`)
  }
  process.exit(0)
}

save()
process.stdout.write(JSON.stringify({ ok: true, result: {} }) + '\\n')
`
  fs.writeFileSync(scriptPath, script)
  const wrapper = `#!/bin/sh
export ELECTRON_RUN_AS_NODE=1
exec ${JSON.stringify(nodeProcess.execPath)} ${JSON.stringify(scriptPath)} "$@"
`
  fs.writeFileSync(cliPath, wrapper, { mode: 0o755 })
  fs.chmodSync(cliPath, 0o755)

  return {
    rootDir,
    binDir,
    workspaceDir,
    archiveDir,
    cliPath,
    statePath,
    setOffline(offline: boolean) {
      const current = JSON.parse(fs.readFileSync(statePath, 'utf8')) as { offline: boolean }
      current.offline = offline
      fs.writeFileSync(statePath, JSON.stringify(current, null, 2))
    },
    readInvocations() {
      const current = JSON.parse(fs.readFileSync(statePath, 'utf8')) as {
        invocations: Array<{ args: string[] }>
      }
      return current.invocations
    },
    cleanup() {
      fs.rmSync(rootDir, { recursive: true, force: true })
    }
  }
}

class E2eFakeEl {
  readonly tagName: string
  readonly ownerDocument: E2eFakeDoc
  childNodes: E2eFakeEl[] = []
  attributes = new Map<string, string>()
  listeners = new Map<string, Array<(evt: unknown) => void>>()
  style: Record<string, string> = {}
  value = ''
  checked = false
  disabled = false
  selected = false
  type = ''
  placeholder = ''
  title = ''
  private _text = ''

  constructor(doc: E2eFakeDoc, tag: string) {
    this.ownerDocument = doc
    this.tagName = tag.toLowerCase()
  }
  get innerHTML(): string {
    return ''
  }
  set innerHTML(_v: string) {
    this.ownerDocument.innerHtmlWrites += 1
    throw new Error('XSS violation: innerHTML forbidden in sidebar panel')
  }
  get id(): string {
    return this.attributes.get('id') ?? ''
  }
  set id(v: string) {
    this.attributes.set('id', v)
  }
  get className(): string {
    return this.attributes.get('class') ?? ''
  }
  set className(v: string) {
    this.attributes.set('class', v)
  }
  get firstChild(): E2eFakeEl | null {
    return this.childNodes[0] ?? null
  }
  get textContent(): string {
    return this.childNodes.length === 0
      ? this._text
      : this._text + this.childNodes.map((c) => c.textContent).join('')
  }
  set textContent(v: string) {
    this._text = String(v ?? '')
    this.childNodes = []
  }
  setAttribute(k: string, v: string): void {
    this.attributes.set(k, String(v))
  }
  getAttribute(k: string): string | null {
    return this.attributes.get(k) ?? null
  }
  appendChild(c: E2eFakeEl): E2eFakeEl {
    this.childNodes.push(c)
    if (this.tagName === 'select' && c.tagName === 'option' && c.selected) {
      this.value = c.value
    }
    return c
  }
  removeChild(c: E2eFakeEl): E2eFakeEl {
    const idx = this.childNodes.indexOf(c)
    if (idx >= 0) this.childNodes.splice(idx, 1)
    return c
  }
  addEventListener(evt: string, fn: (e: unknown) => void): void {
    const arr = this.listeners.get(evt) ?? []
    arr.push(fn)
    this.listeners.set(evt, arr)
  }
  click(): void {
    if (this.disabled) return
    for (const fn of this.listeners.get('click') ?? []) {
      fn({ preventDefault() {}, stopPropagation() {}, target: this })
    }
  }
  findAll(pred: (el: E2eFakeEl) => boolean): E2eFakeEl[] {
    const res: E2eFakeEl[] = []
    const walk = (n: E2eFakeEl) => {
      if (pred(n)) res.push(n)
      for (const ch of n.childNodes) walk(ch)
    }
    walk(this)
    return res
  }
  findByTestId(id: string): E2eFakeEl | null {
    return this.findAll((n) => n.getAttribute('data-testid') === id)[0] ?? null
  }
}

class E2eFakeDoc {
  innerHtmlWrites = 0
  activeElement: E2eFakeEl | null = null
  readonly documentElement: E2eFakeEl
  readonly head: E2eFakeEl
  readonly body: E2eFakeEl
  constructor() {
    this.documentElement = new E2eFakeEl(this, 'html')
    this.head = new E2eFakeEl(this, 'head')
    this.body = new E2eFakeEl(this, 'body')
    this.documentElement.appendChild(this.head)
    this.documentElement.appendChild(this.body)
  }
  createElement(tag: string): E2eFakeEl {
    return new E2eFakeEl(this, tag)
  }
  createElementNS(_ns: string, tag: string): E2eFakeEl {
    return new E2eFakeEl(this, tag)
  }
  getElementById(id: string): E2eFakeEl | null {
    return this.documentElement.findAll((n) => n.id === id)[0] ?? null
  }
}

function createV03PanelE2eBridge() {
  const now = 1_798_500_000_000
  const sandbox = {
    schemaVersion: 1 as const,
    id: 'sb_v03_panel_e2e',
    title: 'v0.3.0 侧边栏闭环验证',
    goal: '验证门禁、三击熔断与冷启动盲审',
    status: 'active' as const,
    tags: ['v030'],
    mainNodes: [
      {
        id: 'n_goal',
        kind: 'goal' as const,
        title: '主线目标',
        summary: 'v0.3.0 质量门禁闭环',
        createdAt: now,
        updatedAt: now
      }
    ],
    branches: [
      {
        id: 'b_oracle',
        parentMainNodeId: 'n_goal',
        title: '低风险直通分叉',
        question: '小改动通过门禁后直接合入',
        assigneeBot: 'Sol6.2',
        laneColor: 'teal' as const,
        status: 'discussing' as const,
        contextBrief: '# Brief',
        replies: [
          {
            id: 'r_canary',
            author: 'Sol6.2',
            content: `Author retry discussion ${CANARY_AUTHOR_NOISE}`,
            capturedAt: now + 1000,
            source: 'manual' as const
          }
        ],
        createdAt: now,
        updatedAt: now + 1000
      }
    ],
    createdAt: now,
    updatedAt: now + 1000
  }

  const bots = [
    { name: 'Sol6.2', agent: 'codex', purpose: 'Author Bot', chatsCount: 2 },
    { name: 'Carbon', agent: 'antigravity', purpose: 'Blind Reviewer', chatsCount: 2 },
    { name: 'neon4', agent: 'antigravity', purpose: 'Commander', chatsCount: 3 }
  ]

  let gateScenario: 'pass_low' | 'fail' | 'pass_high' = 'pass_low'
  const bridge = {
    on() {
      return { dispose() {} }
    },
    plugin: {
      on() {
        return { dispose() {} }
      },
      async request(name: string, input: Record<string, unknown>) {
        const br = sandbox.branches[0] as Record<string, unknown>
        if (name === 'cognivein.state.get') {
          return {
            state: {
              activeSandboxId: sandbox.id,
              sandboxes: [structuredClone(sandbox)],
              updatedAt: now
            },
            bots: structuredClone(bots),
            workspace: { displayName: 'cognivein', branch: 'feat/v030-panel-e2e-docs' }
          }
        }
        if (name === 'cognivein.branch.runGate') {
          const prev = (br['strikeState'] as
            | { count: number; phase: string; history: unknown[] }
            | undefined) ?? {
            count: 0,
            phase: 'ok',
            history: []
          }
          const nextCount =
            prev.phase === 'strike_3_halted'
              ? 3
              : gateScenario === 'fail'
                ? Math.min(3, prev.count + 1)
                : 0
          const nextPhase =
            nextCount === 3
              ? 'strike_3_halted'
              : nextCount === 2
                ? 'strike_2_escalate'
                : nextCount === 1
                  ? 'strike_1_repair'
                  : 'ok'
          const strikeState = {
            count: nextCount,
            phase: nextPhase,
            haltedReason: nextCount === 3 ? '连续 3 次门禁失败' : undefined,
            lastUpdatedAt: now + 2000,
            history: prev.history
          }
          const isHigh = gateScenario === 'pass_high' || gateScenario === 'fail' || nextCount > 0
          const report = {
            version: '0.3',
            status: nextCount === 3 ? 'blocked' : gateScenario === 'fail' ? 'fail' : 'pass',
            oxlintStatus: gateScenario === 'fail' ? 'fail' : 'pass',
            riskLevel: isHigh ? 'high' : 'low',
            reviewTrack: isHigh ? 'cold_start_blind' : 'oracle_direct',
            riskReasons: isHigh ? ['High-risk core change'] : [],
            targetPath: '.',
            commitSha: '1234abcd5678ef90',
            changedFilesCount: isHigh ? 9 : 1,
            durationMs: 25,
            checkedAt: now + 2000,
            checks: [
              {
                id: 'oxlint',
                label: 'Oxlint',
                status: gateScenario === 'fail' ? 'fail' : 'pass',
                durationMs: 10,
                summary: gateScenario === 'fail' ? '1 error' : '0 errors',
                violationCount: gateScenario === 'fail' ? 1 : 0
              }
            ],
            violations:
              gateScenario === 'fail'
                ? [
                    {
                      checkId: 'oxlint',
                      severity: 'error',
                      file: 'panel/example.ts',
                      line: 12,
                      rule: 'unicorn(no-new-array)',
                      message: 'Avoid new Array(n)',
                      fixHint: 'Use Array.from'
                    }
                  ]
                : [],
            totalViolations: gateScenario === 'fail' ? 1 : 0
          }
          br['gateReport'] = report
          br['strikeState'] = strikeState
          return {
            sandbox: structuredClone(sandbox),
            branch: structuredClone(br),
            report,
            strikeState
          }
        }
        if (name === 'cognivein.branch.resetStrike') {
          br['strikeState'] = { count: 0, phase: 'ok', lastUpdatedAt: now + 3000, history: [] }
          if ((br['gateReport'] as { status?: string } | undefined)?.status === 'blocked') {
            ;(br['gateReport'] as { status: string }).status = 'idle'
          }
          return { sandbox: structuredClone(sandbox), branch: structuredClone(br) }
        }
        if (name === 'cognivein.branch.generateAuditBrief') {
          const auditBrief = {
            generatedAt: now + 4000,
            commitSha: '1234abcd5678ef90',
            baseRef: 'main',
            riskLevel: 'high',
            reviewTrack: 'cold_start_blind',
            authorBot: String(br['assigneeBot']),
            verifierStatus: 'pending',
            briefMarkdown: [
              `# AUDIT_INDEX · ${String(br['title'])}`,
              `- Commit: 1234abcd5678ef90`,
              `## Changed Files`,
              `- panel/views.ts`,
              `## 0-Token Gate Summary`,
              `| oxlint | pass |`
            ].join('\n'),
            mandatoryCommands: ['agent-loft plugin test . --json']
          }
          br['auditBrief'] = auditBrief
          return { sandbox: structuredClone(sandbox), branch: structuredClone(br), auditBrief }
        }
        if (name === 'cognivein.branch.dispatchBlindVerify') {
          const verifierBot = String(input['verifierBot'] ?? '').trim()
          if (verifierBot.toLowerCase() === String(br['assigneeBot']).trim().toLowerCase()) {
            const err = new Error('Self-approval blocked') as Error & { code: string }
            err.code = 'SELF_APPROVAL_BLOCKED'
            throw err
          }
          const auditBrief = {
            ...(br['auditBrief'] as Record<string, unknown>),
            verifierBot,
            verifierDispatchId: 'msg_verify_e2e_1',
            verifierStatus: 'dispatched'
          }
          br['auditBrief'] = auditBrief
          return {
            sandbox: structuredClone(sandbox),
            branch: structuredClone(br),
            dispatched: true,
            auditBrief,
            note: `Dispatched to @${verifierBot}`
          }
        }
        if (name === 'cognivein.branch.lock') {
          br['status'] = 'locked'
          br['decision'] = {
            conclusion: String(input['conclusion']),
            constraints: [],
            rejectedOptions: [],
            lockedBy: 'owner',
            lockedAt: now + 5000,
            sealHash: 'a1b2c3d4'
          }
          return { sandbox: structuredClone(sandbox), branch: structuredClone(br) }
        }
        if (name === 'cognivein.branch.merge') {
          const mergeNode = {
            id: 'n_merge_e2e',
            kind: 'merge' as const,
            title: `合入：${String(br['title'])}`,
            summary: 'Merged',
            mergedFromBranchId: 'b_oracle',
            createdAt: now + 6000,
            updatedAt: now + 6000
          }
          sandbox.mainNodes.push(mergeNode as never)
          br['status'] = 'merged'
          return {
            sandbox: structuredClone(sandbox),
            branch: structuredClone(br),
            mergeNode,
            digest: '## Digest',
            delivered: false
          }
        }
        throw new Error(`Unexpected panel E2E RPC: ${name}`)
      }
    }
  }

  return {
    bridge,
    setGateScenario(next: 'pass_low' | 'fail' | 'pass_high') {
      gateScenario = next
    }
  }
}

describe('Phase 2 — Full E2E CogniVein Lifecycle (Worker + Editor Sync + Panel + v0.3.0 Gate/Strike/Audit)', () => {
  test('asserts all contracted core/editor/panel/asset modules exist', () => {
    assert.equal(CORE_PRESENT, true, 'Expected core worker modules to exist')
    const allContracted = [
      ...CONTRACTED_CORE_FILES,
      ...CONTRACTED_EDITOR_FILES,
      ...CONTRACTED_PANEL_FILES,
      ...CONTRACTED_ASSET_FILES
    ]
    const missing = allContracted.filter((rel) => !fs.existsSync(repoPath(rel)))
    assert.deepEqual(
      missing,
      [],
      `Post-merge invariant violated — missing contracted files: ${missing.join(', ')}`
    )
  })

  test('runs full 3-Bot branching, dispatch, sync, lock, merge digest, archive, export & forkFromArchive lifecycle', async () => {
    const fakeCli = createFakeAgentLoftCli()
    const prevCliEnv = nodeProcess.env['AGENT_LOFT_CLI_COMMAND']
    const prevPathEnv = nodeProcess.env['PATH']
    nodeProcess.env['AGENT_LOFT_CLI_COMMAND'] = fakeCli.cliPath
    nodeProcess.env['PATH'] = prevPathEnv ? `${fakeCli.binDir}:${prevPathEnv}` : fakeCli.binDir

    let worker: Awaited<ReturnType<typeof mountWorker>> | undefined
    try {
      const workerMod = (await import(
        url.pathToFileURL(repoPath('src/main.ts')).href
      )) as WorkerModule
      assert.equal(
        typeof workerMod.default,
        'function',
        'src/main.ts must default-export activate(loft)'
      )

      const openedEditorFiles: unknown[] = []
      const host = mockHost({
        capabilities: [...EXPECTED_CAPABILITIES],
        settings: {
          defaultMainBot: 'neon4',
          archiveDir: fakeCli.archiveDir,
          autoWriteArchiveFile: true,
          defaultDispatchMode: 'handoff'
        },
        results: {
          'workspace.readContext': {
            workspaceId: 'ws_e2e_1',
            displayName: 'agent-loft-cognivein',
            branch: 'main',
            terminals: []
          },
          'workspace.list': {
            workspaces: [
              {
                id: 'ws_e2e_1',
                kind: 'worktree',
                name: 'agent-loft-cognivein',
                branch: 'main',
                hostId: 'local',
                path: fakeCli.workspaceDir
              }
            ],
            truncated: false
          },
          'editor.open': (params: unknown) => {
            openedEditorFiles.push(params)
            return { opened: true }
          },
          'statusBar.update': { ok: true },
          'notifications.show': { delivered: true },
          'agents.list': { agents: [] },
          'commands.run': { ran: true }
        }
      })

      worker = await mountWorker(workerMod, {
        host,
        events: ['agent.status.changed', 'workspace.changed'],
        commands: [...EXPECTED_COMMANDS, ...EXPECTED_V03_COMMANDS]
      })

      // 1. Initial state + live Bot discovery
      const initial = (await worker.request('cognivein.state.get', {})) as {
        state: { activeSandboxId: string | null; sandboxes: unknown[] }
        bots: Array<{ name: string }>
      }
      assert.ok(Array.isArray(initial.state.sandboxes) && initial.state.sandboxes.length >= 1)

      const botsRes = (await worker.request('cognivein.bots.list', { refresh: true })) as {
        bots: Array<{ name: string }>
        source: string
      }
      assert.equal(botsRes.source, 'live-cli')
      const botNames = botsRes.bots.map((b) => b.name)
      for (const expectedBot of ['Sol6.2', 'Helium', 'Carbon', 'neon4']) {
        assert.ok(botNames.includes(expectedBot), `Expected bot ${expectedBot} from mocked CLI`)
      }

      // 2. Create mainline sandbox and append mainline nodes
      const created = (await worker.request('cognivein.sandbox.create', {
        title: '智脉 E2E 架构重构',
        goal: '验证主线保持干净、3 个专长 Bot 横向深聊并拍板合入后完整归档。',
        mainBot: 'neon4',
        tags: ['e2e', 'architecture', 'v1']
      })) as {
        sandbox: { id: string; mainNodes: Array<{ id: string; kind: string; title: string }> }
      }
      const sandboxId = created.sandbox.id
      assert.ok(sandboxId.length > 0)
      assert.ok(created.sandbox.mainNodes.length >= 1)

      const milestoneRes = (await worker.request('cognivein.main.addNode', {
        sandboxId,
        kind: 'milestone',
        title: '冻结插件契约与最小权限清单',
        summary: '确定 6 项最小权限能力、19 个 RPC 接口及 .cognivein.json 文档 Schema。',
        refs: ['docs/CONTRACT.md']
      })) as { node: { id: string; kind: string } }
      assert.equal(milestoneRes.node.kind, 'milestone')
      const forkPointId = milestoneRes.node.id

      await worker.request('cognivein.main.addNode', {
        sandboxId,
        kind: 'note',
        title: '零外部 CDN 约束',
        summary: '全部样式、脚本与图标本地自包含，适配亮暗主题。'
      })

      // 3. Preview compiled Context Briefing & split 3 parallel branches
      const preview1 = (await worker.request('cognivein.branch.previewBrief', {
        sandboxId,
        parentMainNodeId: forkPointId,
        title: 'Worker 存储与锁死哈希设计',
        question: '如何确保锁死印章 sealHash 确定性且兼容并发同步？',
        assigneeBot: 'Sol6.2'
      })) as { brief: string }
      for (const heading of [
        '# 【智脉分叉任务】Worker 存储与锁死哈希设计',
        '## 主线目标（Main Goal）',
        '## 前情提要（Mainline Timeline up to Fork Point）',
        '## 已拍板锁定的前置结论（Locked Decisions）',
        '## 本分叉需深聊的具体问题（Branch Question）',
        '## 协作约定'
      ]) {
        assert.ok(preview1.brief.includes(heading), `Context briefing missing heading: ${heading}`)
      }
      assert.ok(preview1.brief.includes('冻结插件契约与最小权限清单'))

      const branchSpecs = [
        {
          title: 'Worker 存储与锁死哈希设计',
          question: '如何确保锁死印章 sealHash 确定性且兼容并发同步？',
          assigneeBot: 'Sol6.2',
          laneColor: 'teal' as const,
          conclusion:
            '采用 8 位十六进制确定性哈希（branchId + conclusion + constraints）并持久化至 cognivein.store.v1。',
          constraints: ['零外部加密依赖', '相同输入生成完全一致的 sealHash'],
          rejectedOptions: ['随机 UUID 印章（不可复现）']
        },
        {
          title: '宽屏画布泳道布局与三方合并',
          question: '多人或 Agent 并发改写 .cognivein.json 时如何避免覆写草稿？',
          assigneeBot: 'Helium',
          laneColor: 'indigo' as const,
          conclusion:
            '通过 loft.document.session() + mergeDocuments 按 ID 执行三方合并并保留锁死决策。',
          constraints: ['绝不按数组下标合并', '禁止向 innerHTML 拼接不可信文本'],
          rejectedOptions: ['整文件最后写入覆盖（会丢草稿）']
        },
        {
          title: '右侧边栏归档检索与筛选体验',
          question: '如何让用户按关键词、标签与参与 Bot 毫秒级检索历史归档？',
          assigneeBot: 'Carbon',
          laneColor: 'emerald' as const,
          conclusion: '在 panel/state.ts 提供纯函数过滤管道，覆盖脉络/分叉/归档库三标签页。',
          constraints: ['纯函数可单元测试', '兼容 Studio Loft 亮暗双主题'],
          rejectedOptions: ['依赖远程全文检索服务']
        }
      ]

      const forkedBranchIds: string[] = []
      for (const spec of branchSpecs) {
        const forked = (await worker.request('cognivein.branch.fork', {
          sandboxId,
          parentMainNodeId: forkPointId,
          title: spec.title,
          question: spec.question,
          assigneeBot: spec.assigneeBot,
          laneColor: spec.laneColor,
          dispatchNow: false
        })) as {
          branch: { id: string; status: string; contextBrief: string; assigneeBot: string }
        }
        assert.equal(forked.branch.assigneeBot, spec.assigneeBot)
        assert.ok(forked.branch.contextBrief.includes(spec.question))
        forkedBranchIds.push(forked.branch.id)
      }
      assert.equal(forkedBranchIds.length, 3)

      // 4. Dispatch all 3 branches, verify bot chats & sync replies
      for (let i = 0; i < branchSpecs.length; i++) {
        const branchId = forkedBranchIds[i]
        const spec = branchSpecs[i]

        const dispatched = (await worker.request('cognivein.branch.dispatch', {
          sandboxId,
          branchId,
          mode: 'handoff'
        })) as {
          branch: { id: string; status: string; dispatch?: { chatId?: string; messageId?: string } }
          dispatched: boolean
        }
        assert.equal(dispatched.dispatched, true, `Dispatch failed for ${spec.assigneeBot}`)
        assert.equal(dispatched.branch.status, 'discussing')
        assert.ok(dispatched.branch.dispatch?.chatId, 'Dispatched branch must record chatId')

        const chatsRes = (await worker.request('cognivein.bots.chats', {
          botName: spec.assigneeBot
        })) as { chats: Array<{ chatId: string }> }
        assert.ok(chatsRes.chats.length >= 1, `Expected chats for ${spec.assigneeBot}`)

        const synced = (await worker.request('cognivein.branch.syncReply', {
          sandboxId,
          branchId
        })) as {
          branch: { replies: Array<{ source: string; content: string }> }
          newReplyAdded: boolean
        }
        assert.equal(
          synced.newReplyAdded,
          true,
          `Expected new reply synced for ${spec.assigneeBot}`
        )
        assert.ok(
          synced.branch.replies.some(
            (r) => r.source === 'bot-cli' && r.content.includes(spec.assigneeBot)
          ),
          `Expected bot-cli reply attributed to ${spec.assigneeBot}`
        )

        // Exercise v0.2 workLog, artifact & branch follow-up RPCs on the first branch
        if (i === 0) {
          const wAdded = (await worker.request('cognivein.branch.addWorkItem', {
            sandboxId,
            branchId,
            kind: 'test',
            status: 'in_progress',
            title: '验证锁死印章哈希确定性',
            detail: '覆盖相同约束重算一致',
            evidence: 'src/graph.test.ts · passed',
            actor: spec.assigneeBot
          })) as { workItem: { id: string; status: string } }
          assert.equal(wAdded.workItem.status, 'in_progress')

          const wToggled = (await worker.request('cognivein.branch.toggleWorkItem', {
            sandboxId,
            branchId,
            workItemId: wAdded.workItem.id,
            status: 'done'
          })) as { workItem: { status: string } }
          assert.equal(wToggled.workItem.status, 'done')

          const artAdded = (await worker.request('cognivein.branch.addArtifact', {
            sandboxId,
            branchId,
            label: '核心图算法模块',
            kind: 'file',
            ref: 'src/graph.ts',
            note: '含 sealHash 与 3-Way 合并'
          })) as { artifact: { id: string; ref: string } }
          assert.equal(artAdded.artifact.ref, 'src/graph.ts')

          const followRes = (await worker.request('cognivein.branch.sendFollowup', {
            sandboxId,
            branchId,
            content: '请补充 256 KiB 存储上限保护说明',
            sendToBot: true
          })) as { sent: boolean; reply: { role?: string } }
          assert.equal(followRes.sent, true)
          assert.equal(followRes.reply.role, 'owner')
        }
      }

      // 4b. Verify offline CLI fallback + manual reply recovery
      fakeCli.setOffline(true)
      const offlineBots = (await worker.request('cognivein.bots.list', { refresh: true })) as {
        bots: unknown[]
        source: string
        error?: string
      }
      assert.equal(offlineBots.source, 'fallback')

      const offlineFork = (await worker.request('cognivein.branch.fork', {
        sandboxId,
        parentMainNodeId: forkPointId,
        title: '离线兜底验证分叉',
        question: '离线时是否能优雅降级并录入手动回复？',
        assigneeBot: 'Sol6.2',
        laneColor: 'amber',
        dispatchNow: true
      })) as {
        branch: { id: string }
        dispatched: boolean
        dispatchError?: string
      }
      assert.equal(offlineFork.dispatched, false)
      assert.ok(offlineFork.dispatchError && offlineFork.dispatchError.length > 0)

      const manualRes = (await worker.request('cognivein.branch.addManualReply', {
        sandboxId,
        branchId: offlineFork.branch.id,
        author: 'owner',
        content: '已手动沟通并记录备忘结论。'
      })) as { branch: { replies: Array<{ source: string; author: string }> } }
      assert.ok(manualRes.branch.replies.some((r) => r.source === 'manual' && r.author === 'owner'))
      fakeCli.setOffline(false)

      // 5. Lock all 3 primary branches (verify deterministic sealHash & reopen)
      const sealHashes: string[] = []
      for (let i = 0; i < branchSpecs.length; i++) {
        const branchId = forkedBranchIds[i]
        const spec = branchSpecs[i]

        const locked = (await worker.request('cognivein.branch.lock', {
          sandboxId,
          branchId,
          conclusion: spec.conclusion,
          constraints: spec.constraints,
          rejectedOptions: spec.rejectedOptions,
          lockedBy: 'owner'
        })) as {
          branch: { status: string; decision?: { sealHash: string; conclusion: string } }
        }
        assert.equal(locked.branch.status, 'locked')
        assert.ok(locked.branch.decision, 'Locked branch must carry DecisionLock')
        assert.match(locked.branch.decision.sealHash, /^[0-9a-f]{8}$/i)

        // Verify reopen -> re-lock produces the exact same deterministic sealHash
        if (i === 0) {
          const reopened = (await worker.request('cognivein.branch.reopen', {
            sandboxId,
            branchId
          })) as { branch: { status: string } }
          assert.equal(reopened.branch.status, 'discussing')

          const relocked = (await worker.request('cognivein.branch.lock', {
            sandboxId,
            branchId,
            conclusion: spec.conclusion,
            constraints: spec.constraints,
            rejectedOptions: spec.rejectedOptions,
            lockedBy: 'owner'
          })) as { branch: { decision?: { sealHash: string } } }
          assert.equal(relocked.branch.decision?.sealHash, locked.branch.decision.sealHash)

          // Subsequent Context Briefings must now incorporate Branch 1's locked decision
          const previewAfterLock = (await worker.request('cognivein.branch.previewBrief', {
            sandboxId,
            parentMainNodeId: forkPointId,
            title: '后续分叉校验',
            question: '是否继承了前序锁定决议？',
            assigneeBot: 'Helium'
          })) as { brief: string }
          assert.ok(
            previewAfterLock.brief.includes(spec.conclusion) ||
              previewAfterLock.brief.includes(spec.title),
            'Context briefing after lock must reference prior locked decisions'
          )
        }

        sealHashes.push(locked.branch.decision.sealHash)
      }

      // 6. Merge all 3 locked branches back into mainline with denoised Merge Digest
      for (let i = 0; i < branchSpecs.length; i++) {
        const branchId = forkedBranchIds[i]
        const spec = branchSpecs[i]
        const merged = (await worker.request('cognivein.branch.merge', {
          sandboxId,
          branchId,
          deliverToMain: true,
          mainBot: 'neon4',
          mainChatId: 'chat_main_neon4'
        })) as {
          mergeNode: { id: string; kind: string; mergedFromBranchId?: string }
          branch: { status: string; mergedMainNodeId?: string }
          digest: string
          delivered: boolean
        }

        assert.equal(merged.mergeNode.kind, 'merge')
        assert.equal(merged.mergeNode.mergedFromBranchId, branchId)
        assert.equal(merged.branch.status, 'merged')
        assert.equal(merged.branch.mergedMainNodeId, merged.mergeNode.id)
        assert.equal(merged.delivered, true)
        assert.ok(merged.digest.includes(`## ⤢ 智脉结论合入：${spec.title}`))
        assert.ok(merged.digest.includes(sealHashes[i]))
        assert.ok(merged.digest.includes('### 拍板结论'))
        assert.ok(merged.digest.includes('### 关键约束'))
        assert.ok(merged.digest.includes('### 已排除方案'))
        assert.ok(merged.digest.includes(spec.conclusion))
      }

      // Mainline continues cleanly after merging all 3 branches
      const postMergeNode = (await worker.request('cognivein.main.addNode', {
        sandboxId,
        kind: 'milestone',
        title: '三分支合入完成，进入发布验收',
        summary: '全部核心决策已沉淀至主线，准备归档。'
      })) as { node: { id: string } }
      assert.ok(postMergeNode.node.id.length > 0)

      // 7. Export Markdown (verifying files.saveAs-ready payload), Freeze & Archive, Open in Editor, Fork from Archive
      const exported = (await worker.request('cognivein.sandbox.exportMarkdown', {
        sandboxId
      })) as { filename: string; markdown: string }
      assert.ok(exported.filename.endsWith('.md'))
      assert.ok(exported.markdown.includes('智脉 E2E 架构重构'))
      assert.ok(exported.markdown.includes('执行工作清单 & 产出物'))
      assert.ok(exported.markdown.includes('验证锁死印章哈希确定性'))
      assert.ok(exported.markdown.includes('src/graph.ts'))
      assert.ok(
        exported.markdown.length > 50,
        'Exported Markdown for files.saveAs must be non-empty'
      )

      const archived = (await worker.request('cognivein.sandbox.archive', {
        sandboxId,
        archiveSummary: 'E2E 闭环验证全部通过，三条专长分支均已锁死合入。',
        tags: ['e2e', 'verified'],
        writeFile: true
      })) as {
        sandbox: {
          status: string
          archive?: {
            archiveSummary: string
            markdownPath?: string
            stats: {
              mainNodeCount: number
              branchCount: number
              mergedBranchCount: number
              lockedDecisionCount: number
              distilledRepliesCount: number
            }
          }
        }
        markdown: string
        filePath?: string
      }

      assert.equal(archived.sandbox.status, 'archived')
      assert.ok(archived.sandbox.archive, 'Archived sandbox must include archive metadata')
      assert.ok(archived.sandbox.archive.stats.mainNodeCount >= 7)
      assert.ok(archived.sandbox.archive.stats.branchCount >= 4)
      assert.equal(archived.sandbox.archive.stats.mergedBranchCount, 3)
      assert.ok(archived.sandbox.archive.stats.lockedDecisionCount >= 3)
      assert.ok(archived.sandbox.archive.stats.distilledRepliesCount >= 4)

      if (archived.filePath) {
        assert.ok(
          archived.filePath.startsWith(fakeCli.archiveDir),
          `Archive file must be written inside temp archiveDir, not real home dir: ${archived.filePath}`
        )
        assert.ok(
          fs.existsSync(archived.filePath),
          `Archive file should exist: ${archived.filePath}`
        )
      }

      const derived = (await worker.request('cognivein.sandbox.forkFromArchive', {
        archiveSandboxId: sandboxId,
        newTitle: '智脉 v2 迭代脉络',
        newGoal: '基于 v1 归档结论推进下一阶段能力。'
      })) as {
        sandbox: { id: string; status: string; title: string; mainNodes: unknown[] }
      }
      assert.notEqual(derived.sandbox.id, sandboxId)
      assert.equal(derived.sandbox.status, 'active')
      assert.equal(derived.sandbox.title, '智脉 v2 迭代脉络')
      assert.ok(derived.sandbox.mainNodes.length >= 1)

      const opened = (await worker.request('cognivein.sandbox.openInEditor', {
        sandboxId: derived.sandbox.id
      })) as { opened: boolean; filePath?: string; error?: string }
      assert.equal(opened.opened, true, `openInEditor failed: ${opened.error ?? 'unknown error'}`)
      assert.ok(openedEditorFiles.length >= 1, 'Expected editor.open to be invoked')

      // Verify persisted storage, push events, and zero host refusals
      const persisted = host.data().storage['cognivein.store.v1'] as
        | { sandboxes?: unknown[] }
        | undefined
      assert.ok(
        persisted && Array.isArray(persisted.sandboxes),
        'cognivein.store.v1 must be persisted'
      )
      assert.ok(
        worker.posts.some((p) => p.event === 'cognivein.updated'),
        'Expected worker to emit cognivein.updated push events'
      )
      assert.deepEqual(worker.refusals, [], 'Worker must incur zero host refusals')
      assert.ok(fakeCli.readInvocations().length >= 6, 'Expected mocked CLI calls for bot workflow')
    } finally {
      await worker?.deactivate()
      if (prevCliEnv === undefined) {
        delete nodeProcess.env['AGENT_LOFT_CLI_COMMAND']
      } else {
        nodeProcess.env['AGENT_LOFT_CLI_COMMAND'] = prevCliEnv
      }
      if (prevPathEnv === undefined) {
        delete nodeProcess.env['PATH']
      } else {
        nodeProcess.env['PATH'] = prevPathEnv
      }
      fakeCli.cleanup()
    }
  })

  test('verifies ID-level 3-way merge via editor/sync.ts and mockEditorHost', async () => {
    const syncMod = (await import(url.pathToFileURL(repoPath('editor/sync.ts')).href)) as Record<
      string,
      unknown
    >
    const graphMod = (await import(url.pathToFileURL(repoPath('src/graph.ts')).href)) as Record<
      string,
      unknown
    >

    const mergeFn = (syncMod['mergeDocuments'] ?? graphMod['mergeDocuments']) as
      | ((base: unknown, outside: unknown, mine: unknown) => Record<string, unknown>)
      | undefined
    assert.equal(typeof mergeFn, 'function', 'mergeDocuments(base, outside, mine) must be exported')

    const baseDoc = {
      schemaVersion: 1,
      id: 'sb_merge_1',
      title: 'Sync Conflict Test',
      goal: 'Verify ID-level 3-way merge',
      status: 'active',
      tags: ['sync'],
      mainNodes: [
        {
          id: 'n_goal',
          kind: 'goal',
          title: 'Initial Goal',
          summary: 'Root',
          createdAt: 1000,
          updatedAt: 1000
        }
      ],
      branches: [
        {
          id: 'b_shared',
          parentMainNodeId: 'n_goal',
          title: 'Shared Branch',
          question: 'How to merge?',
          assigneeBot: 'Sol6.2',
          laneColor: 'teal',
          status: 'discussing',
          contextBrief: 'brief',
          replies: [
            {
              id: 'r_1',
              author: 'Sol6.2',
              content: 'Initial reply',
              capturedAt: 1100,
              source: 'bot-cli'
            }
          ],
          createdAt: 1000,
          updatedAt: 1100
        }
      ],
      createdAt: 1000,
      updatedAt: 1100
    }

    const outsideDoc = structuredClone(baseDoc)
    outsideDoc.mainNodes.push({
      id: 'n_outside',
      kind: 'milestone',
      title: 'Added by Agent on Disk',
      summary: 'Concurrent write',
      createdAt: 1200,
      updatedAt: 1200
    })
    outsideDoc.branches[0].replies.push({
      id: 'r_outside',
      author: 'Sol6.2',
      content: 'Reply from CLI sync',
      capturedAt: 1250,
      source: 'bot-cli'
    })
    outsideDoc.branches[0].updatedAt = 1250
    outsideDoc.updatedAt = 1250

    const mineDoc = structuredClone(baseDoc) as Record<string, unknown> & typeof baseDoc
    mineDoc.mainNodes.push({
      id: 'n_mine',
      kind: 'note',
      title: 'Added in Canvas UI',
      summary: 'Local edit',
      createdAt: 1300,
      updatedAt: 1300
    })
    ;(mineDoc.branches[0] as Record<string, unknown>)['status'] = 'locked'
    ;(mineDoc.branches[0] as Record<string, unknown>)['decision'] = {
      conclusion: 'Merge by ID',
      constraints: ['Never by index'],
      rejectedOptions: ['Last write wins'],
      lockedBy: 'owner',
      lockedAt: 1300,
      sealHash: 'a1b2c3d4'
    }
    mineDoc.branches[0].replies.push({
      id: 'r_mine',
      author: 'owner',
      content: 'Manual note in editor',
      capturedAt: 1300,
      source: 'manual'
    })
    mineDoc.branches[0].updatedAt = 1300
    mineDoc.updatedAt = 1300

    // Direct 3-way merge verification
    assert.ok(typeof mergeFn === 'function')
    const runMerge = mergeFn
    type MergedDocShape = {
      mainNodes: Array<{ id: string }>
      branches: Array<{
        id: string
        replies: Array<{ id: string }>
        decision?: { sealHash: string }
      }>
    }
    const mergedDirect = runMerge(baseDoc, outsideDoc, mineDoc) as unknown as MergedDocShape
    const directMainIds = mergedDirect.mainNodes.map((n) => n.id)
    assert.ok(directMainIds.includes('n_goal'))
    assert.ok(directMainIds.includes('n_outside'), 'Must preserve outside-added mainNode by ID')
    assert.ok(directMainIds.includes('n_mine'), 'Must preserve locally-added mainNode by ID')
    const sharedBranch = mergedDirect.branches.find((b) => b.id === 'b_shared')
    assert.ok(sharedBranch)
    const replyIds = sharedBranch.replies.map((r) => r.id)
    assert.ok(
      replyIds.includes('r_1') && replyIds.includes('r_outside') && replyIds.includes('r_mine')
    )
    assert.equal(sharedBranch.decision?.sealHash, 'a1b2c3d4')

    // End-to-end session conflict test via mockEditorHost
    const editorHost = mockEditorHost({ text: JSON.stringify(baseDoc) })
    let session: { change(v: unknown): void; flush(): Promise<void>; dispose(): void } | undefined
    try {
      const startFactory = (syncMod['start'] ??
        syncMod['startSession'] ??
        syncMod['startSync'] ??
        syncMod['createEditorSession'] ??
        syncMod['createSyncSession']) as (() => Promise<typeof session>) | undefined

      if (typeof startFactory === 'function') {
        session = await startFactory()
      } else {
        session = await editorHost.loft.document!.session({
          decode: (content) =>
            content.kind === 'text' ? JSON.parse(content.text) : structuredClone(baseDoc),
          encode: (value) => ({ kind: 'text', text: JSON.stringify(value) }),
          merge: (base, outside, mine) => runMerge(base, outside, mine)
        })
      }

      assert.ok(session, 'Editor sync session must initialize')
      session.change(mineDoc)
      editorHost.replace(JSON.stringify(outsideDoc))
      await editorHost.flush()

      const finalDoc = JSON.parse(editorHost.text ?? '{}') as MergedDocShape
      const finalMainIds = finalDoc.mainNodes.map((n) => n.id)
      assert.ok(
        finalMainIds.includes('n_outside'),
        'mockEditorHost must retain outside node after conflict merge'
      )
      assert.ok(
        finalMainIds.includes('n_mine'),
        'mockEditorHost must retain local node after conflict merge'
      )
      const finalShared = finalDoc.branches.find((b) => b.id === 'b_shared')
      assert.ok(finalShared?.replies.some((r) => r.id === 'r_outside'))
      assert.ok(finalShared?.replies.some((r) => r.id === 'r_mine'))
      assert.equal(finalShared?.decision?.sealHash, 'a1b2c3d4')
    } finally {
      session?.dispose()
      editorHost.dispose()
    }
  })

  test('verifies sidebar state & archive search/filtering via panel/state.ts', async () => {
    const stateMod = (await import(url.pathToFileURL(repoPath('panel/state.ts')).href)) as Record<
      string,
      unknown
    >
    const exportedKeys = Object.keys(stateMod)
    assert.ok(
      exportedKeys.length > 0,
      'panel/state.ts must export state management/filter utilities'
    )

    const archivedFixture = [
      {
        schemaVersion: 1,
        id: 'sb_arch_1',
        title: '支付网关重构归档',
        goal: '降低延迟并消除幂等漏洞',
        status: 'archived',
        tags: ['payments', 'backend'],
        mainNodes: [],
        branches: [
          {
            id: 'b_1',
            parentMainNodeId: 'n_1',
            title: '幂等键设计',
            question: 'Redis 还是 Postgres 唯一约束？',
            assigneeBot: 'Sol6.2',
            laneColor: 'teal',
            status: 'merged',
            contextBrief: '',
            replies: [],
            createdAt: 1000,
            updatedAt: 2000
          }
        ],
        archive: {
          archivedAt: 3000,
          archiveSummary: '已采用 Postgres 唯一索引幂等方案',
          tags: ['payments', 'backend'],
          stats: {
            mainNodeCount: 4,
            branchCount: 1,
            mergedBranchCount: 1,
            lockedDecisionCount: 1,
            distilledRepliesCount: 2
          }
        },
        createdAt: 1000,
        updatedAt: 3000
      },
      {
        schemaVersion: 1,
        id: 'sb_arch_2',
        title: '画布暗黑主题视觉升级',
        goal: '对齐 Studio Loft 视觉规范',
        status: 'archived',
        tags: ['design', 'ui'],
        mainNodes: [],
        branches: [
          {
            id: 'b_2',
            parentMainNodeId: 'n_2',
            title: '对比度与圆角规范',
            question: '暗色背景下的泳道色板如何配置？',
            assigneeBot: 'Helium',
            laneColor: 'indigo',
            status: 'merged',
            contextBrief: '',
            replies: [],
            createdAt: 1000,
            updatedAt: 2000
          }
        ],
        archive: {
          archivedAt: 4000,
          archiveSummary: '全面切换至 --loft-* 主题变量',
          tags: ['design', 'ui'],
          stats: {
            mainNodeCount: 3,
            branchCount: 1,
            mergedBranchCount: 1,
            lockedDecisionCount: 1,
            distilledRepliesCount: 1
          }
        },
        createdAt: 1000,
        updatedAt: 4000
      }
    ]

    // Exercise exported archive filter/search helper if matching standard signature
    const archiveFilterFn = (stateMod['searchArchivedSandboxes'] ??
      stateMod['filterArchivedSandboxes'] ??
      stateMod['filterArchives'] ??
      stateMod['searchArchives']) as ((...args: unknown[]) => unknown) | undefined

    assert.equal(typeof archiveFilterFn, 'function')
    const byObj = archiveFilterFn!(archivedFixture, {
      keyword: '支付',
      bot: '',
      tag: ''
    }) as Array<{ id: string }>
    assert.equal(Array.isArray(byObj), true)
    assert.equal(byObj.length, 1)
    assert.equal(byObj[0]?.id, 'sb_arch_1')
  })

  test('verifies 320px sidebar v0.3.0 Gate/Strike/Blind-Audit UI closed-loop & canary stripping via mountSidebarPanel', async () => {
    const panelMainMod = (await import(url.pathToFileURL(repoPath('panel/main.ts')).href)) as {
      mountSidebarPanel: (
        container: unknown,
        bridge: unknown,
        options?: { doc?: unknown; initialTheme?: 'light' | 'dark' }
      ) => {
        getState(): {
          toasts: Array<{ tone: string; text: string }>
          store: { sandboxes: Array<{ id: string; branches: Array<Record<string, unknown>> }> }
        }
        actions: Record<string, (...args: unknown[]) => void>
        destroy(): void
      }
    }

    const { bridge, setGateScenario } = createV03PanelE2eBridge()

    const flush = async () => {
      for (let i = 0; i < 6; i += 1) await Promise.resolve()
    }

    const doc = new E2eFakeDoc()
    const root = doc.createElement('div')
    doc.body.appendChild(root)
    const ctrl = panelMainMod.mountSidebarPanel(root, bridge, { doc, initialTheme: 'dark' })
    await flush()

    // 1. PASS -> Oracle-Direct
    setGateScenario('pass_low')
    ctrl.actions['onSelectTab']('forks')
    ctrl.actions['onRunBranchGate']('b_oracle')
    await flush()
    assert.ok(
      root.findByTestId('fork-gate-badge-b_oracle')?.textContent.includes('Oxlint / Gate PASS')
    )
    assert.ok(root.findByTestId('fork-track-badge-b_oracle')?.textContent.includes('Oracle-Direct'))

    // 2. Three consecutive FAILs -> Strike 1 -> Strike 2 -> Strike 3 (BLOCKED), Lock disabled -> resetStrike restores
    setGateScenario('fail')
    ctrl.actions['onRunBranchGate']('b_oracle')
    await flush()
    ctrl.actions['onRunBranchGate']('b_oracle')
    await flush()
    ctrl.actions['onRunBranchGate']('b_oracle')
    await flush()
    assert.equal(root.findByTestId('btn-lock-b_oracle')?.disabled, true)
    assert.ok(root.findByTestId('btn-reset-strike-b_oracle'))

    ctrl.actions['onResetBranchStrike']('b_oracle')
    await flush()
    assert.equal(root.findByTestId('btn-lock-b_oracle')?.disabled, false)

    // 3. Cold-Start AUDIT_INDEX.md Canary Stripping & Anti-Self-Approval
    setGateScenario('pass_high')
    ctrl.actions['onRunBranchGate']('b_oracle')
    await flush()
    ctrl.actions['onOpenBranchDetail']('b_oracle')
    ctrl.actions['onGenerateAuditBrief']('b_oracle')
    await flush()

    const briefPreview = root.findByTestId('audit-brief-preview')?.textContent ?? ''
    assert.ok(briefPreview.includes('# AUDIT_INDEX'))
    assert.equal(
      briefPreview.includes(CANARY_AUTHOR_NOISE),
      false,
      'AUDIT_INDEX.md MUST strictly strip author chat noise canary'
    )

    const selectEl = root.findByTestId('select-verifier-bot')
    assert.ok(selectEl)
    const options = selectEl.childNodes.map((o) => o.value)
    assert.equal(options.includes('Sol6.2'), false)
    assert.ok(options.includes('Carbon'))

    ctrl.actions['onUpdateBlindVerifyDraft'](
      { branchId: 'b_oracle', verifierBot: '  sol6.2  ' },
      false
    )
    ctrl.actions['onSubmitBlindVerify']('b_oracle')
    assert.match(
      ctrl.getState().toasts[ctrl.getState().toasts.length - 1].text,
      /SELF_APPROVAL_BLOCKED/
    )

    ctrl.actions['onUpdateBlindVerifyDraft']({ branchId: 'b_oracle', verifierBot: 'Carbon' }, false)
    ctrl.actions['onSubmitBlindVerify']('b_oracle')
    await flush()

    // 4. Lock & Merge completes cleanly with zero innerHTML writes
    ctrl.actions['onOpenLockForm']('b_oracle')
    ctrl.actions['onUpdateLockDraft']({ conclusion: '验证通过并锁死' })
    ctrl.actions['onSubmitLock']()
    await flush()
    ctrl.actions['onOpenMergeForm']('b_oracle')
    ctrl.actions['onSubmitMerge']()
    await flush()
    assert.equal(doc.innerHtmlWrites, 0)

    ctrl.destroy()
  })

  test('verifies standalone bin/cognivein-gate.mjs CLI (check --json & brief --json) and v0.3 protocol contract', async () => {
    const protocolMod = (await import(url.pathToFileURL(repoPath('src/protocol.ts')).href)) as {
      COGNIVEIN_PROTOCOL_VERSION: string
      GATE_MAX_VIOLATIONS: number
      COGNIVEIN_ERROR_CODES: Record<string, string>
      COGNIVEIN_V03_RPC_METHODS: readonly string[]
    }

    assert.equal(protocolMod.COGNIVEIN_PROTOCOL_VERSION, '0.3')
    assert.equal(protocolMod.GATE_MAX_VIOLATIONS, 30)
    assert.equal(
      protocolMod.COGNIVEIN_ERROR_CODES['SELF_APPROVAL_BLOCKED'],
      'SELF_APPROVAL_BLOCKED'
    )
    assert.equal(protocolMod.COGNIVEIN_ERROR_CODES['STRIKE_3_HALTED'], 'STRIKE_3_HALTED')
    assert.deepEqual([...protocolMod.COGNIVEIN_V03_RPC_METHODS], [...EXPECTED_V03_RPCS])

    assert.equal(
      HAS_V03_CLI,
      true,
      'Expected standalone CLI bin/cognivein-gate.mjs to exist post-merge'
    )

    // Post-Phase-3 live CLI execution against an isolated temp git repository
    const tmpRepo = fs.mkdtempSync(path.join(os.tmpdir(), 'cognivein-cli-e2e-'))
    const cliEnv = { ...nodeProcess.env, ELECTRON_RUN_AS_NODE: '1' }
    try {
      childProcess.execFileSync('git', ['init', '-b', 'main'], {
        cwd: tmpRepo,
        stdio: ['ignore', 'pipe', 'pipe']
      })
      childProcess.execFileSync('git', ['config', 'user.email', 'e2e@cognivein.local'], {
        cwd: tmpRepo,
        stdio: ['ignore', 'pipe', 'pipe']
      })
      childProcess.execFileSync('git', ['config', 'user.name', 'CogniVein E2E'], {
        cwd: tmpRepo,
        stdio: ['ignore', 'pipe', 'pipe']
      })
      fs.writeFileSync(path.join(tmpRepo, 'README.md'), '# Temp Repo\n')
      childProcess.execFileSync('git', ['add', '.'], {
        cwd: tmpRepo,
        stdio: ['ignore', 'pipe', 'pipe']
      })
      childProcess.execFileSync('git', ['commit', '-m', 'init'], {
        cwd: tmpRepo,
        stdio: ['ignore', 'pipe', 'pipe']
      })

      fs.mkdirSync(path.join(tmpRepo, 'src'), { recursive: true })
      fs.writeFileSync(
        path.join(tmpRepo, 'src', 'clean.ts'),
        'export const add = (a: number, b: number) => a + b;\n'
      )
      childProcess.execFileSync('git', ['add', '.'], {
        cwd: tmpRepo,
        stdio: ['ignore', 'pipe', 'pipe']
      })
      childProcess.execFileSync('git', ['commit', '-m', 'add clean module'], {
        cwd: tmpRepo,
        stdio: ['ignore', 'pipe', 'pipe']
      })

      const checkOut = childProcess.execFileSync(
        nodeProcess.execPath,
        [
          repoPath('bin/cognivein-gate.mjs'),
          'check',
          '--repo',
          tmpRepo,
          '--base',
          'HEAD~1',
          '--json'
        ],
        { cwd: REPO_ROOT, env: cliEnv, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] }
      )
      const report = JSON.parse(checkOut) as {
        version: string
        status: string
        checks: Array<{ id: string; status: string }>
      }
      assert.equal(report.version, '0.3')
      assert.equal(report.status, 'pass')
      assert.ok(Array.isArray(report.checks) && report.checks.length >= 6)

      const briefOut = childProcess.execFileSync(
        nodeProcess.execPath,
        [
          repoPath('bin/cognivein-gate.mjs'),
          'brief',
          '--repo',
          tmpRepo,
          '--base',
          'HEAD~1',
          '--author',
          'Sol6.2',
          '--title',
          'CLI E2E Brief',
          '--json'
        ],
        { cwd: REPO_ROOT, env: cliEnv, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] }
      )
      const briefPayload = JSON.parse(briefOut) as {
        ok: boolean
        auditBrief: { briefMarkdown: string; authorBot: string }
      }
      assert.equal(briefPayload.ok, true)
      assert.equal(briefPayload.auditBrief.authorBot, 'Sol6.2')
      assert.ok(briefPayload.auditBrief.briefMarkdown.includes('# AUDIT_INDEX'))
      assert.ok(briefPayload.auditBrief.briefMarkdown.includes('src/clean.ts'))
    } finally {
      fs.rmSync(tmpRepo, { recursive: true, force: true })
    }
  })

  test('verifies live v0.3.0 Worker RPC Gate / 3-Strike / Anti-Self-Approval / AUDIT_INDEX canary closed-loop', async () => {
    const fakeCli = createFakeAgentLoftCli()
    const prevCliEnv = nodeProcess.env['AGENT_LOFT_CLI_COMMAND']
    const prevPathEnv = nodeProcess.env['PATH']
    nodeProcess.env['AGENT_LOFT_CLI_COMMAND'] = fakeCli.cliPath
    nodeProcess.env['PATH'] = prevPathEnv ? `${fakeCli.binDir}:${prevPathEnv}` : fakeCli.binDir

    let worker: Awaited<ReturnType<typeof mountWorker>> | undefined
    try {
      // Initialize isolated git repository inside fakeCli.workspaceDir
      childProcess.execFileSync('git', ['init', '-b', 'main'], {
        cwd: fakeCli.workspaceDir,
        stdio: ['ignore', 'pipe', 'pipe']
      })
      childProcess.execFileSync('git', ['config', 'user.email', 'e2e@cognivein.local'], {
        cwd: fakeCli.workspaceDir,
        stdio: ['ignore', 'pipe', 'pipe']
      })
      childProcess.execFileSync('git', ['config', 'user.name', 'CogniVein E2E'], {
        cwd: fakeCli.workspaceDir,
        stdio: ['ignore', 'pipe', 'pipe']
      })
      fs.writeFileSync(path.join(fakeCli.workspaceDir, 'README.md'), '# E2E Gate Workspace\n')
      childProcess.execFileSync('git', ['add', '.'], {
        cwd: fakeCli.workspaceDir,
        stdio: ['ignore', 'pipe', 'pipe']
      })
      childProcess.execFileSync('git', ['commit', '-m', 'init'], {
        cwd: fakeCli.workspaceDir,
        stdio: ['ignore', 'pipe', 'pipe']
      })

      const workerMod = (await import(
        url.pathToFileURL(repoPath('src/main.ts')).href
      )) as WorkerModule
      const host = mockHost({
        capabilities: [...EXPECTED_CAPABILITIES],
        settings: {
          defaultMainBot: 'neon4',
          archiveDir: fakeCli.archiveDir,
          autoWriteArchiveFile: true,
          defaultDispatchMode: 'handoff',
          oxlintPath: '',
          gateStrictTools: ''
        },
        results: {
          'workspace.readContext': {
            workspaceId: 'ws_v03_1',
            displayName: 'v03-gate-workspace',
            branch: 'main',
            terminals: []
          },
          'workspace.list': {
            workspaces: [
              {
                id: 'ws_v03_1',
                kind: 'worktree',
                name: 'v03-gate-workspace',
                branch: 'main',
                hostId: 'local',
                path: fakeCli.workspaceDir
              }
            ],
            truncated: false
          },
          'editor.open': { opened: true },
          'statusBar.update': { ok: true },
          'notifications.show': { delivered: true },
          'agents.list': { agents: [] },
          'commands.run': { ran: true }
        }
      })

      worker = await mountWorker(workerMod, {
        host,
        events: ['agent.status.changed', 'workspace.changed'],
        commands: [...EXPECTED_COMMANDS, ...EXPECTED_V03_COMMANDS]
      })

      const created = (await worker.request('cognivein.sandbox.create', {
        title: 'v0.3.0 Worker Gate E2E',
        goal: '验证 Gate PASS / 3-Strike 熔断 / 反自审 / 盲审去噪',
        mainBot: 'neon4',
        tags: ['v030']
      })) as { sandbox: { id: string; mainNodes: Array<{ id: string }> } }
      const sandboxId = created.sandbox.id
      const mainId = created.sandbox.mainNodes[0].id

      const forked = (await worker.request('cognivein.branch.fork', {
        sandboxId,
        parentMainNodeId: mainId,
        title: 'Gate 闭环分支',
        question: '验证 v0.3.0 质检与盲审',
        assigneeBot: 'Sol6.2',
        laneColor: 'teal',
        dispatchNow: true
      })) as { branch: { id: string } }
      const branchId = forked.branch.id

      assert.equal(
        HAS_V03_GATE_ENGINE,
        true,
        'Expected src/gate 0-Token Gate engine to exist post-merge'
      )

      // Live Lane 1 + Lane 3 post-merge Worker E2E closed-loop!
      // Flow 1: Gate PASS -> Oracle-Direct (small clean change)
      fs.mkdirSync(path.join(fakeCli.workspaceDir, 'lib'), { recursive: true })
      fs.writeFileSync(
        path.join(fakeCli.workspaceDir, 'lib', 'math.ts'),
        'export function sum(a: number, b: number): number {\n  return a + b;\n}\n'
      )
      childProcess.execFileSync('git', ['add', '.'], {
        cwd: fakeCli.workspaceDir,
        stdio: ['ignore', 'pipe', 'pipe']
      })
      childProcess.execFileSync('git', ['commit', '-m', 'clean low-risk change'], {
        cwd: fakeCli.workspaceDir,
        stdio: ['ignore', 'pipe', 'pipe']
      })

      const passRes = (await worker.request('cognivein.branch.runGate', {
        sandboxId,
        branchId,
        targetPath: fakeCli.workspaceDir,
        baseRef: 'HEAD~1'
      })) as {
        report: { status: string; reviewTrack: string; riskLevel: string }
        strikeState: { count: number; phase: string }
      }
      assert.equal(passRes.report.status, 'pass')
      assert.equal(passRes.strikeState.count, 0)
      assert.equal(passRes.strikeState.phase, 'ok')

      // Flow 2: 3 Distinct Failed Attempts -> Strike 1 (+ idempotent re-run) -> Strike 2 -> Strike 3 Circuit Breaker -> resetStrike -> PASS
      fs.mkdirSync(path.join(fakeCli.workspaceDir, 'src'), { recursive: true })
      const badFile = path.join(fakeCli.workspaceDir, 'src', 'unsafe.ts')
      const badCode = ['export const run = (s: string) => ev', 'al(s)\n'].join('')
      fs.writeFileSync(badFile, badCode)

      const s1 = (await worker.request('cognivein.branch.runGate', {
        sandboxId,
        branchId,
        targetPath: fakeCli.workspaceDir,
        baseRef: 'HEAD'
      })) as { report: { status: string }; strikeState: { count: number; phase: string } }
      assert.equal(s1.report.status, 'fail')
      assert.equal(s1.strikeState.count, 1)
      assert.equal(s1.strikeState.phase, 'strike_1_repair')

      // Re-running on identical unchanged failure is idempotent (must not double-count)
      const s1Repeat = (await worker.request('cognivein.branch.runGate', {
        sandboxId,
        branchId,
        targetPath: fakeCli.workspaceDir,
        baseRef: 'HEAD'
      })) as { report: { status: string }; strikeState: { count: number; phase: string } }
      assert.equal(s1Repeat.report.status, 'fail')
      assert.equal(s1Repeat.strikeState.count, 1)
      assert.equal(s1Repeat.strikeState.phase, 'strike_1_repair')

      // Distinct failed repair attempt #2 -> Strike 2
      fs.writeFileSync(badFile, `\n${badCode}`)
      const s2 = (await worker.request('cognivein.branch.runGate', {
        sandboxId,
        branchId,
        targetPath: fakeCli.workspaceDir,
        baseRef: 'HEAD'
      })) as { report: { status: string }; strikeState: { count: number; phase: string } }
      assert.equal(s2.report.status, 'fail')
      assert.equal(s2.strikeState.count, 2)
      assert.equal(s2.strikeState.phase, 'strike_2_escalate')

      // Distinct failed repair attempt #3 -> Strike 3 Circuit Breaker
      fs.writeFileSync(badFile, `\n\n${badCode}`)
      const s3 = (await worker.request('cognivein.branch.runGate', {
        sandboxId,
        branchId,
        targetPath: fakeCli.workspaceDir,
        baseRef: 'HEAD'
      })) as { report: { status: string }; strikeState: { count: number; phase: string } }
      assert.equal(s3.report.status, 'blocked')
      assert.equal(s3.strikeState.count, 3)
      assert.equal(s3.strikeState.phase, 'strike_3_halted')

      let haltedErrorCaught = false
      try {
        await worker.request('cognivein.branch.dispatchRepair', {
          sandboxId,
          branchId,
          mode: 'strike1_local'
        })
      } catch (err) {
        const msg = err instanceof Error ? err.message : String(err)
        const code = (err as { code?: string })?.code ?? ''
        haltedErrorCaught = msg.includes('STRIKE_3_HALTED') || code === 'STRIKE_3_HALTED'
      }
      assert.equal(
        haltedErrorCaught,
        true,
        'Strike 3 MUST reject dispatchRepair with STRIKE_3_HALTED'
      )

      const resetRes = (await worker.request('cognivein.branch.resetStrike', {
        sandboxId,
        branchId,
        reason: 'E2E manual recovery'
      })) as { branch?: { strikeState?: { count: number; phase: string } } }
      assert.equal(resetRes.branch?.strikeState?.count, 0)
      assert.equal(resetRes.branch?.strikeState?.phase, 'ok')

      fs.rmSync(badFile, { force: true })
      const recovered = (await worker.request('cognivein.branch.runGate', {
        sandboxId,
        branchId,
        targetPath: fakeCli.workspaceDir,
        baseRef: 'HEAD~1'
      })) as { report: { status: string } }
      assert.equal(recovered.report.status, 'pass')

      // Flow 3: Cold-Start AUDIT_INDEX.md Noise Stripping (Canary Test)
      await worker.request('cognivein.branch.addManualReply', {
        sandboxId,
        branchId,
        author: 'Sol6.2',
        content: `Trial-and-error chatter that MUST be stripped: ${CANARY_AUTHOR_NOISE}`
      })
      const briefRes = (await worker.request('cognivein.branch.generateAuditBrief', {
        sandboxId,
        branchId,
        targetPath: fakeCli.workspaceDir,
        baseRef: 'HEAD~1'
      })) as { auditBrief: { briefMarkdown: string; authorBot: string } }
      assert.ok(briefRes.auditBrief.briefMarkdown.includes('# AUDIT_INDEX'))
      assert.equal(
        briefRes.auditBrief.briefMarkdown.includes(CANARY_AUTHOR_NOISE),
        false,
        'Generated AUDIT_INDEX.md MUST NOT leak author chat noise canary'
      )

      // Flow 4: Anti-Self-Approval (SELF_APPROVAL_BLOCKED) across case & whitespace variants
      for (const sameBotVariant of ['Sol6.2', '  sol6.2  ', 'SOL6.2']) {
        let blocked = false
        try {
          await worker.request('cognivein.branch.dispatchBlindVerify', {
            sandboxId,
            branchId,
            verifierBot: sameBotVariant
          })
        } catch (err) {
          const msg = err instanceof Error ? err.message : String(err)
          const code = (err as { code?: string })?.code ?? ''
          blocked = msg.includes('SELF_APPROVAL_BLOCKED') || code === 'SELF_APPROVAL_BLOCKED'
        }
        assert.equal(
          blocked,
          true,
          `dispatchBlindVerify MUST reject self-approval variant "${sameBotVariant}" with SELF_APPROVAL_BLOCKED`
        )
      }

      const blindDispatched = (await worker.request('cognivein.branch.dispatchBlindVerify', {
        sandboxId,
        branchId,
        verifierBot: 'Carbon'
      })) as {
        dispatched: boolean
        auditBrief: { verifierBot?: string; verifierDispatchId?: string; verifierStatus: string }
      }
      assert.equal(blindDispatched.dispatched, true)
      assert.equal(blindDispatched.auditBrief.verifierBot, 'Carbon')
      assert.equal(blindDispatched.auditBrief.verifierStatus, 'dispatched')
      assert.ok(blindDispatched.auditBrief.verifierDispatchId)

      let verdictSelfBlocked = false
      try {
        await worker.request('cognivein.branch.recordVerifyVerdict', {
          sandboxId,
          branchId,
          verifierBot: '  sol6.2  ',
          verdict: 'passed',
          summary: 'Attempted self-approval',
          verifierDispatchId: blindDispatched.auditBrief.verifierDispatchId
        })
      } catch (err) {
        const msg = err instanceof Error ? err.message : String(err)
        const code = (err as { code?: string })?.code ?? ''
        verdictSelfBlocked =
          msg.includes('SELF_APPROVAL_BLOCKED') || code === 'SELF_APPROVAL_BLOCKED'
      }
      assert.equal(verdictSelfBlocked, true, 'recordVerifyVerdict MUST reject self-approval')

      // Omitting verifierDispatchId MUST be rejected with VERIFICATION_UNTRUSTED
      let omittedRejected = false
      try {
        await worker.request('cognivein.branch.recordVerifyVerdict', {
          sandboxId,
          branchId,
          verifierBot: 'Carbon',
          verdict: 'passed',
          summary: 'Missing pinned dispatch ID'
        })
      } catch (err) {
        omittedRejected = (err as { code?: string })?.code === 'VERIFICATION_UNTRUSTED'
      }
      assert.equal(
        omittedRejected,
        true,
        'recordVerifyVerdict MUST reject omitted verifierDispatchId'
      )

      const verdictOk = (await worker.request('cognivein.branch.recordVerifyVerdict', {
        sandboxId,
        branchId,
        verifierBot: 'Carbon',
        verdict: 'passed',
        summary: 'Independent blind audit passed',
        verifierDispatchId: blindDispatched.auditBrief.verifierDispatchId
      })) as { branch?: { auditBrief?: { verifierStatus: string } } }
      assert.equal(verdictOk.branch?.auditBrief?.verifierStatus, 'passed')

      // Flow 5 (Round-5): Same-repo openInEditor -> dispatch -> runGate -> generateAuditBrief -> dispatchBlindVerify -> recordVerifyVerdict closed-loop!
      const openedSameRepo = (await worker.request('cognivein.sandbox.openInEditor', {
        sandboxId
      })) as { opened: boolean; filePath?: string }
      assert.equal(openedSameRepo.opened, true)
      assert.ok(openedSameRepo.filePath)
      const sameRepoBranch = (await worker.request('cognivein.branch.fork', {
        sandboxId,
        parentMainNodeId: mainId,
        title: 'Same-repo bound snapshot branch',
        question: 'Verify bound snapshot isolation',
        assigneeBot: 'Sol6.2',
        dispatchNow: true,
        dispatchMode: 'handoff'
      })) as { branch: { id: string } }
      const sameGate = (await worker.request('cognivein.branch.runGate', {
        sandboxId,
        branchId: sameRepoBranch.branch.id,
        targetPath: fakeCli.workspaceDir,
        baseRef: 'HEAD~1'
      })) as { report: { status: string } }
      assert.equal(sameGate.report.status, 'pass')
      await worker.request('cognivein.branch.generateAuditBrief', {
        sandboxId,
        branchId: sameRepoBranch.branch.id
      })
      const sameVerifyDisp = (await worker.request('cognivein.branch.dispatchBlindVerify', {
        sandboxId,
        branchId: sameRepoBranch.branch.id,
        verifierBot: 'Carbon'
      })) as { auditBrief: { verifierDispatchId?: string } }
      const sameVerdict = (await worker.request('cognivein.branch.recordVerifyVerdict', {
        sandboxId,
        branchId: sameRepoBranch.branch.id,
        verifierBot: 'Carbon',
        verdict: 'passed',
        summary: 'Same-repo snapshot E2E passed',
        verifierDispatchId: sameVerifyDisp.auditBrief.verifierDispatchId
      })) as { branch?: { auditBrief?: { verifierStatus: string } } }
      assert.equal(sameVerdict.branch?.auditBrief?.verifierStatus, 'passed')
      assert.deepEqual(worker.refusals, [])

      // Cross-module P1-#8 parity: Worker & Editor legacy starter migrations produce identical v0.3 metadata with no forged passed verdict
      const graphMod = (await import(url.pathToFileURL(repoPath('src/graph.ts')).href)) as {
        migrateLegacyStarterSandbox: (doc: Record<string, unknown>) => {
          branches: Array<Record<string, unknown>>
        }
        welcome: (bot: string) => { sandboxes: Array<Record<string, unknown>> }
      }
      const editorSyncMod = (await import(url.pathToFileURL(repoPath('editor/sync.ts')).href)) as {
        migrateLegacyStarterSandbox: (doc: Record<string, unknown>) => {
          branches: Array<Record<string, unknown>>
        }
      }
      const legacyStarter = structuredClone(graphMod.welcome('neon4').sandboxes[0]) as {
        id: string
        branches: Array<Record<string, unknown>>
      }
      legacyStarter.id = 'sb_cognivein_starter_01'
      for (const br of legacyStarter.branches) {
        delete br['gateReport']
        delete br['strikeState']
        delete br['auditBrief']
      }
      const workerMigrated = graphMod.migrateLegacyStarterSandbox(legacyStarter)
      const editorMigrated = editorSyncMod.migrateLegacyStarterSandbox(legacyStarter)
      for (const id of ['b_sync_01', 'b_canvas_02', 'b_archive_03']) {
        const wb = workerMigrated.branches.find((b) => b['id'] === id)!
        const eb = editorMigrated.branches.find((b) => b['id'] === id)!
        assert.deepEqual(
          eb['gateReport'],
          wb['gateReport'],
          `${id} gateReport must match between Worker and Editor`
        )
        assert.deepEqual(
          eb['strikeState'],
          wb['strikeState'],
          `${id} strikeState must match between Worker and Editor`
        )
        assert.deepEqual(
          eb['auditBrief'],
          wb['auditBrief'],
          `${id} auditBrief must match between Worker and Editor`
        )
      }
      const canvasBrief = workerMigrated.branches.find((b) => b['id'] === 'b_canvas_02')?.[
        'auditBrief'
      ] as { verifierStatus?: string; verifierBot?: string } | undefined
      assert.equal(canvasBrief?.verifierStatus, 'pending')
      assert.equal(canvasBrief?.verifierBot, undefined)
    } finally {
      await worker?.deactivate()
      if (prevCliEnv === undefined) {
        delete nodeProcess.env['AGENT_LOFT_CLI_COMMAND']
      } else {
        nodeProcess.env['AGENT_LOFT_CLI_COMMAND'] = prevCliEnv
      }
      if (prevPathEnv === undefined) {
        delete nodeProcess.env['PATH']
      } else {
        nodeProcess.env['PATH'] = prevPathEnv
      }
      fakeCli.cleanup()
    }
  })

  test('v0.4.0 Round-2 E2E: real Editor + Sidebar wired to live worker verify active polling, removed-mission snapshot, timeout recovery, and read-only enforcement', async () => {
    const editorMainMod = (await import(url.pathToFileURL(repoPath('editor/main.ts')).href)) as {
      CogniVeinEditorApp: new (
        el: HTMLElement,
        opts?: {
          livePollIntervalMs?: number
          livePollTimeoutMs?: number
          liveRefreshTimeoutMs?: number
        }
      ) => {
        mount(): Promise<void>
        dispose(): void
        getDoc(): {
          id: string
          title: string
          liveMission?: { itemStatus: string; itemNumber: number; readonly: true; syncedAt: number }
        }
        getConnectionMode(): string
        pollLiveMissionState(opts?: { fromPush?: boolean }): Promise<void>
      }
    }
    const panelMainMod = (await import(url.pathToFileURL(repoPath('panel/main.ts')).href)) as {
      mountSidebarPanel: (
        container: HTMLElement,
        bridge: unknown,
        opts?: { doc?: Document; initialTheme?: 'light' | 'dark' }
      ) => {
        getState(): {
          store: { activeSandboxId: string | null; sandboxes: Array<{ id: string }> }
          toasts: Array<{ tone: string; text: string }>
        }
        selectTab(tab: 'vein' | 'forks' | 'archive'): void
        actions: {
          onSelectSandbox(id: string): void
          onOpenBranchDetail(id: string): void
          onRunBranchGate(id: string): void
        }
        destroy(): void
      }
    }

    class E2eFakeNode {
      tagName: string
      className = ''
      textContent = ''
      title = ''
      id = ''
      type = ''
      value = ''
      href = ''
      target = ''
      rel = ''
      label = ''
      placeholder = ''
      open = false
      disabled = false
      readOnly = false
      checked = false
      selected = false
      style: Record<string, string> = {}
      attributes = new Map<string, string>()
      children: E2eFakeNode[] = []
      listeners = new Map<string, Array<(evt: unknown) => void>>()
      classList = {
        set: new Set<string>(),
        add: (...cls: string[]) => cls.forEach((c) => this.classList.set.add(c)),
        remove: (...cls: string[]) => cls.forEach((c) => this.classList.set.delete(c)),
        contains: (c: string) => this.classList.set.has(c)
      }
      constructor(tag: string) {
        this.tagName = tag.toUpperCase()
      }
      get firstChild(): E2eFakeNode | null {
        return this.children[0] ?? null
      }
      get childNodes(): E2eFakeNode[] {
        return this.children
      }
      appendChild(child: E2eFakeNode) {
        this.children.push(child)
        return child
      }
      append(...nodes: E2eFakeNode[]) {
        for (const n of nodes) this.children.push(n)
      }
      removeChild(child: E2eFakeNode) {
        const idx = this.children.indexOf(child)
        if (idx >= 0) this.children.splice(idx, 1)
        return child
      }
      setAttribute(k: string, v: string) {
        this.attributes.set(k, v)
      }
      getAttribute(k: string) {
        return this.attributes.get(k) ?? null
      }
      addEventListener(type: string, fn: (evt: unknown) => void) {
        const arr = this.listeners.get(type) ?? []
        arr.push(fn)
        this.listeners.set(type, arr)
      }
      removeEventListener() {}
      dispatch(type: string, evt: unknown = {}) {
        for (const fn of this.listeners.get(type) ?? []) fn(evt)
      }
      click() {
        if (!this.disabled) this.dispatch('click')
      }
      getBoundingClientRect() {
        return { width: 1200, height: 800, left: 0, top: 0, right: 1200, bottom: 800 }
      }
      findByAttr(attr: string, val: string): E2eFakeNode | null {
        if (this.attributes.get(attr) === val) return this
        for (const c of this.children) {
          const hit = c.findByAttr(attr, val)
          if (hit) return hit
        }
        return null
      }
      collectText(): string {
        return [this.textContent, ...this.children.map((c) => c.collectText())].join(' ')
      }
    }

    const liveDoc = {
      schemaVersion: 1 as const,
      id: 'live_item_77',
      title: '#77 · E2E 实时任务同步',
      goal: '验证端到端自动轮询与只读边界',
      status: 'active' as const,
      tags: ['实时任务'],
      mainNodes: [
        {
          id: 'n_item_77_goal',
          kind: 'goal' as const,
          title: '#77 · E2E 实时任务同步',
          summary: '[进行中]',
          createdAt: 1000,
          updatedAt: 2000
        }
      ],
      branches: [
        {
          id: 'b_item_77_root',
          parentMainNodeId: 'n_item_77_goal',
          title: '实时任务根分支',
          question: '自动轮询更新',
          assigneeBot: 'neon4',
          laneColor: 'teal' as const,
          status: 'discussing' as const,
          contextBrief: '# brief',
          replies: [],
          workLog: [],
          createdAt: 1000,
          updatedAt: 2000
        }
      ],
      liveMission: {
        readonly: true as const,
        itemNumber: 77,
        ownerBot: 'neon4',
        itemStatus: 'in_progress' as 'in_progress' | 'waiting' | 'needs_you',
        activeWorkersCount: 1,
        totalWorkersCount: 1,
        syncedAt: 2000,
        source: 'agent-loft-live' as const
      },
      createdAt: 1000,
      updatedAt: 2000
    }
    const localDoc = {
      schemaVersion: 1 as const,
      id: 'sb_local_e2e',
      title: '本地主线沙盘',
      goal: '本地可编辑目标',
      status: 'active' as const,
      tags: [],
      mainNodes: [
        {
          id: 'n_local_e2e_goal',
          kind: 'goal' as const,
          title: '本地主线目标',
          summary: '可编辑',
          createdAt: 1000,
          updatedAt: 1500
        }
      ],
      branches: [],
      createdAt: 1000,
      updatedAt: 1500
    }

    const g = globalThis as Record<string, unknown>
    const prevDocument = g['document']
    const prevWindow = g['window']
    const prevLoft = g['loft']

    const head = new E2eFakeNode('head')
    const fakeDoc = {
      head,
      documentElement: new E2eFakeNode('html'),
      getElementById: (id: string) => head.children.find((c) => c.id === id) ?? null,
      createElement: (tag: string) => new E2eFakeNode(tag),
      createElementNS: (_ns: string, tag: string) => new E2eFakeNode(tag),
      createTextNode: (text: string) => {
        const n = new E2eFakeNode('#text')
        n.textContent = text
        return n
      }
    }
    g['document'] = fakeDoc
    g['window'] = {
      innerWidth: 1280,
      innerHeight: 800,
      addEventListener: () => {},
      removeEventListener: () => {},
      setTimeout: (fn: () => void, ms: number) => globalThis.setTimeout(fn, ms),
      clearTimeout: (id: number) => globalThis.clearTimeout(id),
      setInterval: (fn: () => void, ms: number) => globalThis.setInterval(fn, ms),
      clearInterval: (id: number) => globalThis.clearInterval(id)
    }

    const waitMs = (ms: number) => new Promise((r) => setTimeout(r, ms))
    const flushTicks = async (n = 10) => {
      for (let i = 0; i < n; i++) await Promise.resolve()
    }

    const editorHost = mockEditorHost({ text: JSON.stringify(liveDoc, null, 2) })
    let hostLiveList: Array<typeof liveDoc> = [structuredClone(liveDoc)]
    let hangNextRefresh = false
    const observedRpcs: Array<{ name: string; input: unknown }> = []

    const sharedRequest = async (name: string, input: unknown) => {
      observedRpcs.push({ name, input })
      if (name === 'cognivein.refreshLiveMissions' && hangNextRefresh) {
        return await new Promise(() => {
          // Hang to trigger timeout recovery path
        })
      }
      if (name === 'cognivein.state.get' || name === 'cognivein.refreshLiveMissions') {
        const sandboxes = [...hostLiveList, localDoc]
        return {
          state: {
            activeSandboxId: sandboxes[0]?.id ?? null,
            sandboxes,
            updatedAt: Date.now()
          },
          bots: [{ name: 'neon4', agent: 'gemini', purpose: '主线', chatsCount: 1 }],
          workspace: { displayName: 'e2e-ws', branch: 'main' },
          liveMeta: {
            activeMissionsCount: hostLiveList.length,
            runningWorkersCount: hostLiveList.reduce(
              (n, s) => n + s.liveMission.activeWorkersCount,
              0
            ),
            needsYouCount: hostLiveList.filter((s) => s.liveMission.itemStatus === 'needs_you')
              .length,
            lastSyncedAt: Date.now(),
            syncing: false
          }
        }
      }
      if (name === 'cognivein.sandbox.select') {
        const sandboxId = (input as { sandboxId: string }).sandboxId
        return {
          state: {
            activeSandboxId: sandboxId,
            sandboxes: [...hostLiveList, localDoc],
            updatedAt: Date.now()
          }
        }
      }
      throw new Error(`unexpected rpc in e2e: ${name}`)
    }

    try {
      const baseLoft = g['loft'] as Record<string, unknown>
      g['loft'] = {
        ...baseLoft,
        plugin: {
          on: () => ({ dispose: () => {} }),
          request: sharedRequest
        }
      }

      const editorMount = new E2eFakeNode('div')
      const editorApp = new editorMainMod.CogniVeinEditorApp(
        editorMount as unknown as HTMLElement,
        {
          livePollIntervalMs: 30,
          livePollTimeoutMs: 40,
          liveRefreshTimeoutMs: 40
        }
      )
      const panelMount = new E2eFakeNode('div')
      const panelCtrl = panelMainMod.mountSidebarPanel(
        panelMount as unknown as HTMLElement,
        {
          on: () => ({ dispose: () => {} }),
          plugin: {
            on: () => ({ dispose: () => {} }),
            request: sharedRequest
          }
        },
        { doc: fakeDoc as unknown as Document, initialTheme: 'dark' }
      )

      await editorApp.mount()
      await flushTicks()

      // 1. Sidebar disables gate button on live mirror and sends 0 runGate RPCs
      panelCtrl.selectTab('forks')
      panelCtrl.actions.onOpenBranchDetail('b_item_77_root')
      assert.equal(panelMount.findByAttr('data-testid', 'btn-detail-run-gate')?.disabled, true)
      panelCtrl.actions.onRunBranchGate('b_item_77_root')
      await flushTicks()
      assert.equal(
        observedRpcs.some((c) => c.name === 'cognivein.branch.runGate'),
        false
      )

      // 2. Host status flips in_progress -> needs_you with ZERO push events -> Editor periodic poll updates automatically
      hostLiveList[0].liveMission.itemStatus = 'needs_you' as typeof liveDoc.liveMission.itemStatus
      hostLiveList[0].liveMission.syncedAt = 5000
      hostLiveList[0].updatedAt = 5000
      await waitMs(90)
      await flushTicks()
      assert.equal(editorApp.getDoc().liveMission?.itemStatus, 'needs_you')
      assert.ok(
        observedRpcs.some(
          (c) =>
            c.name === 'cognivein.refreshLiveMissions' &&
            (c.input as { force?: boolean })?.force === false
        )
      )

      // 3. Transient timeout keeps Editor recoverable and next poll restores connected synced state
      hangNextRefresh = true
      await editorApp.pollLiveMissionState()
      await flushTicks()
      assert.notEqual(editorApp.getConnectionMode(), 'offline-demo')
      assert.ok(
        editorMount
          .findByAttr('data-testid', 'live-mission-banner')
          ?.collectText()
          .includes('连接超时，保留上次快照 · 可重试')
      )

      // 4. Mission disappears -> Editor shows explicit removed snapshot banner & keeps switcher to localDoc
      hangNextRefresh = false
      hostLiveList = []
      await editorApp.pollLiveMissionState()
      await flushTicks()
      const removedBannerText =
        editorMount.findByAttr('data-testid', 'live-mission-banner')?.collectText() ?? ''
      assert.ok(removedBannerText.includes('任务已结束或移出活跃列表（上次快照）'))
      assert.ok(editorMount.findByAttr('data-testid', 'editor-live-switcher'))
      assert.equal(editorMount.findByAttr('data-action', 'promote-live-mission')?.disabled, true)
      assert.equal(editorHost.edits.length, 0)

      editorApp.dispose()
      panelCtrl.destroy()
    } finally {
      editorHost.dispose()
      g['document'] = prevDocument
      g['window'] = prevWindow
      g['loft'] = prevLoft
    }
  })
})

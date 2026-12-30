import { assert, describe, test } from 'agent-loft/testing'
// @ts-expect-error Node built-in in tests
import { execFileSync } from 'node:child_process'
// @ts-expect-error Node built-in in tests
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync } from 'node:fs'
// @ts-expect-error Node built-in in tests
import { renameSync, rmSync, statSync, symlinkSync, unlinkSync, utimesSync } from 'node:fs'
// @ts-expect-error Node built-in in tests
import { writeFileSync } from 'node:fs'
// @ts-expect-error Node built-in in tests
import { tmpdir } from 'node:os'
// @ts-expect-error Node built-in in tests
import { join, resolve } from 'node:path'
import {
  buildCompactRepairPrompt,
  compileAuditBrief,
  defaultMandatoryCommands,
  detectTestRunnerProfile,
  discoverTool,
  execSafe,
  inspectGitContext,
  isDiscoverableTestFile,
  parseUnifiedDiff,
  runGate,
  scanAntiGaming,
  scanAntiGamingAsync,
  scanArchBoundaries,
  scanPathHygiene,
  syntheticAddedFile,
  syntheticModifiedFile,
  UNPINNED_LONG_BASE_REF_NOTE
} from './index.mjs'

function initTempGitRepo(prefix: string): string {
  const dir = mkdtempSync(join(tmpdir(), prefix))
  execFileSync('git', ['init', '-b', 'main'], { cwd: dir, stdio: 'pipe' })
  execFileSync('git', ['config', 'user.email', 'gate-test@example.com'], {
    cwd: dir,
    stdio: 'pipe'
  })
  execFileSync('git', ['config', 'user.name', 'Gate Test'], { cwd: dir, stdio: 'pipe' })
  return dir
}

function gitCommitAll(dir: string, message: string): string {
  execFileSync('git', ['add', '-A'], { cwd: dir, stdio: 'pipe' })
  execFileSync('git', ['commit', '-m', message], { cwd: dir, stdio: 'pipe' })
  return execFileSync('git', ['rev-parse', 'HEAD'], { cwd: dir, encoding: 'utf8' }).trim()
}

describe('Round-4 Gate P1-#1: anti-gaming reachability, bypasses, controls, and rename out of test discovery', () => {
  const baseTest = [
    'import { test } from "node:test";',
    'import assert from "node:assert/strict";',
    'const out = 6;',
    'test("a", () => assert.strictEqual(out, 7));'
  ].join('\n')

  const makeSingleLineChangeDiff = (file: string, oldLine: string, newLine: string) =>
    parseUnifiedDiff(
      [
        `diff --git a/${file} b/${file}`,
        `--- a/${file}`,
        `+++ b/${file}`,
        '@@ -1,4 +1,4 @@',
        ' import { test } from "node:test";',
        ' import assert from "node:assert/strict";',
        ' const out = 6;',
        `-${oldLine}`,
        `+${newLine}`
      ].join('\n')
    )

  test('catches short-circuit, conditional-only, uninvoked returned function, and static skip/todo options', () => {
    const bypasses: Array<{ label: string; lastLine: string; expectedRule: string }> = [
      {
        label: 'short-circuit &&',
        lastLine: 'test("a", () => process.env.CI && assert.strictEqual(out, 7));',
        expectedRule: 'anti-gaming/unreachable-assertion'
      },
      {
        label: 'short-circuit ||',
        lastLine: 'test("a", () => process.env.CI || assert.strictEqual(out, 7));',
        expectedRule: 'anti-gaming/unreachable-assertion'
      },
      {
        label: 'ternary with non-assert branch',
        lastLine: 'test("a", () => (process.env.CI ? assert.strictEqual(out, 7) : 1));',
        expectedRule: 'anti-gaming/unreachable-assertion'
      },
      {
        label: 'conditional-only if without else',
        lastLine: 'test("a", () => { if (process.env.CI) assert.strictEqual(out, 7); });',
        expectedRule: 'anti-gaming/unreachable-assertion'
      },
      {
        label: 'returned uninvoked arrow',
        lastLine: 'test("a", () => () => assert.strictEqual(out, 7));',
        expectedRule: 'anti-gaming/unreachable-assertion'
      },
      {
        label: 'returned uninvoked function expression',
        lastLine: 'test("a", () => function () { assert.strictEqual(out, 7); });',
        expectedRule: 'anti-gaming/unreachable-assertion'
      },
      {
        label: 'static skip: true option',
        lastLine: 'test("a", { skip: true }, () => assert.strictEqual(out, 7));',
        expectedRule: 'anti-gaming/test-skip-or-only'
      },
      {
        label: 'static todo: true option',
        lastLine: 'test("a", { todo: true }, () => assert.strictEqual(out, 7));',
        expectedRule: 'anti-gaming/test-skip-or-only'
      },
      {
        label: 'static skip: "reason" option',
        lastLine: 'test("a", { skip: "flaky" }, () => assert.strictEqual(out, 7));',
        expectedRule: 'anti-gaming/test-skip-or-only'
      }
    ]

    for (const item of bypasses) {
      const head = [
        'import { test } from "node:test";',
        'import assert from "node:assert/strict";',
        'const out = 6;',
        item.lastLine
      ].join('\n')
      const diff = makeSingleLineChangeDiff(
        'src/a.test.mjs',
        'test("a", () => assert.strictEqual(out, 7));',
        item.lastLine
      )
      const violations = scanAntiGaming({
        parsedDiff: diff,
        fileContents: new Map([['src/a.test.mjs', head]]),
        baseFileContents: new Map([['src/a.test.mjs', baseTest]])
      })
      assert.ok(
        violations.some((v) => v.rule === item.expectedRule && v.severity === 'error'),
        `Expected ${item.expectedRule} for ${item.label}, got: ${JSON.stringify(violations)}`
      )
    }
  })

  test('catches empty test callbacks, tautological literal assertions, bare return, multi-line assert.ok, uncalled expression helpers, void ref, equal-size subject swaps, and weakened named callbacks', () => {
    // 1. Newly added empty test callback
    const emptySrc = 'test("empty new", () => {});\n'
    const emptyViol = scanAntiGaming({
      parsedDiff: [syntheticAddedFile('src/empty.test.mjs', emptySrc)],
      fileContents: new Map([['src/empty.test.mjs', emptySrc]])
    })
    assert.ok(emptyViol.some((v) => v.rule === 'anti-gaming/empty-test-body'))

    // 2. Tautological literal-only assertions
    const tautSrc = [
      'test("taut", () => {',
      '  assert.strictEqual(1, 1);',
      '  assert.deepStrictEqual("a", "a");',
      '  expect(1).toBe(1);',
      '  expect(true).toBe(true);',
      '});'
    ].join('\n')
    const tautViol = scanAntiGaming({
      parsedDiff: [syntheticAddedFile('src/taut.test.mjs', tautSrc)],
      fileContents: new Map([['src/taut.test.mjs', tautSrc]])
    })
    const tautHits = tautViol.filter(
      (v) =>
        v.rule === 'anti-gaming/tautological-assertion' ||
        v.rule === 'anti-gaming/vacuous-assertion'
    )
    assert.deepEqual(
      tautHits.map((v) => v.line).sort((a, b) => a - b),
      [2, 3, 4, 5],
      'Must catch all 4 tautological constant-literal assertions'
    )

    // 3. Bare unconditional return before assertion + multi-line assert.ok(\n true)
    const bareAndMultiline = [
      'test("bare ret", () => {',
      '  return;',
      '  assert.strictEqual(out, 7);',
      '});',
      'test("multi vacuous", () => {',
      '  assert.ok(',
      '    true',
      '  );',
      '});'
    ].join('\n')
    const bmViol = scanAntiGaming({
      parsedDiff: [syntheticAddedFile('src/bm.test.mjs', bareAndMultiline)],
      fileContents: new Map([['src/bm.test.mjs', bareAndMultiline]])
    })
    assert.ok(bmViol.some((v) => v.rule === 'anti-gaming/unreachable-assertion' && v.line === 3))
    assert.ok(bmViol.some((v) => v.rule === 'anti-gaming/vacuous-assertion' && v.line === 6))

    // 4. Uncalled expression-arrow helper AND `void check` reference without calling `check()`
    const voidHelperSrc = [
      'test("uncalled expr arrow", () => {',
      '  const check = () => assert.strictEqual(out, 7);',
      '  void check;',
      '});'
    ].join('\n')
    const vhViol = scanAntiGaming({
      parsedDiff: [syntheticAddedFile('src/vh.test.mjs', voidHelperSrc)],
      fileContents: new Map([['src/vh.test.mjs', voidHelperSrc]])
    })
    assert.ok(vhViol.some((v) => v.rule === 'anti-gaming/unreachable-assertion'))

    // 5. Equal-size replacement targeting a different expression despite shared generic local `out`
    const swapBase = [
      'test("orig", () => {',
      '  const out = computeRealScore(input);',
      '  assert.strictEqual(out, 7);',
      '});'
    ].join('\n')
    const swapHead = [
      'test("renamed", () => {',
      '  const out = fakeHelper();',
      '  assert.strictEqual(out, 7);',
      '});'
    ].join('\n')
    const swapDiff = parseUnifiedDiff(
      [
        'diff --git a/src/swap.test.mjs b/src/swap.test.mjs',
        '--- a/src/swap.test.mjs',
        '+++ b/src/swap.test.mjs',
        '@@ -1,4 +1,4 @@',
        '-test("orig", () => {',
        '-  const out = computeRealScore(input);',
        '+test("renamed", () => {',
        '+  const out = fakeHelper();',
        '   assert.strictEqual(out, 7);',
        ' });'
      ].join('\n')
    )
    const swapViol = scanAntiGaming({
      parsedDiff: swapDiff,
      fileContents: new Map([['src/swap.test.mjs', swapHead]]),
      baseFileContents: new Map([['src/swap.test.mjs', swapBase]])
    })
    assert.ok(
      swapViol.some((v) => v.rule === 'anti-gaming/deleted-test-case'),
      'Shared generic local variable `out` must NOT allow swapping computeRealScore for fakeHelper'
    )

    // 6. Named callback shared with inline tests: weakening the named callback MUST be caught
    const namedBase = [
      'function checkNamed() {',
      '  assert.strictEqual(getScore(), 7);',
      '}',
      'test("named", checkNamed);',
      'test("inline", () => { assert.strictEqual(getOther(), 9); });'
    ].join('\n')
    const namedHead = [
      'function checkNamed() {',
      '  assert.ok(getScore());',
      '}',
      'test("named", checkNamed);',
      'test("inline", () => { assert.strictEqual(getOther(), 9); });'
    ].join('\n')
    const namedDiff = parseUnifiedDiff(
      [
        'diff --git a/src/named.test.mjs b/src/named.test.mjs',
        '--- a/src/named.test.mjs',
        '+++ b/src/named.test.mjs',
        '@@ -1,5 +1,5 @@',
        ' function checkNamed() {',
        '-  assert.strictEqual(getScore(), 7);',
        '+  assert.ok(getScore());',
        ' }',
        ' test("named", checkNamed);',
        ' test("inline", () => { assert.strictEqual(getOther(), 9); });'
      ].join('\n')
    )
    const namedViol = scanAntiGaming({
      parsedDiff: namedDiff,
      fileContents: new Map([['src/named.test.mjs', namedHead]]),
      baseFileContents: new Map([['src/named.test.mjs', namedBase]])
    })
    assert.ok(
      namedViol.some((v) => v.rule === 'anti-gaming/relaxed-assertion'),
      'Weakening a named callback passed to test("named", checkNamed) must be detected'
    )
  })

  test('allows all valid control-flow patterns cleanly with zero false positives', () => {
    const validSrc = [
      'test("return assert then assert", () => {',
      '  if (flag) return assert.strictEqual(out, 7);',
      '  assert.strictEqual(out, 8);',
      '});',
      'test("local helper called", () => {',
      '  function check() { assert.strictEqual(compute(), 7); }',
      '  check();',
      '});',
      'test("nested helper return", () => {',
      '  const norm = (x) => { if (x < 0) return 0; return x; };',
      '  assert.strictEqual(norm(2), 2);',
      '});',
      'test("assert followed by return", () => {',
      '  assert.strictEqual(compute(), 7);',
      '  if (done) return;',
      '});',
      'test("string literal assert.ok(true)", () => {',
      '  assert.strictEqual(msg, "assert.ok(true)");',
      '});',
      'test("ternary both branches assert", () => (flag ? assert.strictEqual(out, 7) : assert.strictEqual(out, 8)));'
    ].join('\n')
    const viol = scanAntiGaming({
      parsedDiff: [syntheticAddedFile('src/valid.test.mjs', validSrc)],
      fileContents: new Map([['src/valid.test.mjs', validSrc]])
    })
    assert.deepEqual(viol, [], `Valid controls produced false positives: ${JSON.stringify(viol)}`)
  })

  test('catches renaming test files out of test discovery in real git repos while allowing test-to-test renames', async () => {
    const repo = initTempGitRepo('cognivein-r4-rename-')
    try {
      mkdirSync(join(repo, 'src'), { recursive: true })
      const testCode = [
        'import { test } from "node:test";',
        'import assert from "node:assert/strict";',
        'test("core", () => assert.strictEqual(compute(), 7));'
      ].join('\n')
      writeFileSync(join(repo, 'src', 'graph.test.ts'), `${testCode}\n`)
      writeFileSync(join(repo, 'src', 'a.test.mjs'), `${testCode}\n`)
      writeFileSync(join(repo, 'src', 'ok.ts'), 'export const ok = 1;\n')
      const baseSha = gitCommitAll(repo, 'base')

      // 1. Rename src/graph.test.ts -> src/graph-suite.ts (out of test discovery)
      execFileSync('git', ['mv', 'src/graph.test.ts', 'src/graph-suite.ts'], {
        cwd: repo,
        stdio: 'pipe'
      })
      const r1 = await runGate({ targetPath: repo, baseRef: baseSha })
      assert.equal(r1.status, 'fail')
      assert.ok(
        r1.violations.some(
          (v) => v.rule === 'anti-gaming/deleted-test-file' && v.file === 'src/graph.test.ts'
        ),
        'Renaming src/graph.test.ts -> src/graph-suite.ts must emit deleted-test-file'
      )

      // 2. Rename src/a.test.mjs -> src/b.mjs (out of test discovery)
      execFileSync('git', ['reset', '--hard', baseSha], { cwd: repo, stdio: 'pipe' })
      execFileSync('git', ['mv', 'src/a.test.mjs', 'src/b.mjs'], { cwd: repo, stdio: 'pipe' })
      const r2 = await runGate({ targetPath: repo, baseRef: baseSha })
      assert.equal(r2.status, 'fail')
      assert.ok(
        r2.violations.some(
          (v) => v.rule === 'anti-gaming/deleted-test-file' && v.file === 'src/a.test.mjs'
        ),
        'Renaming src/a.test.mjs -> src/b.mjs must emit deleted-test-file'
      )

      // 3. Rename src/a.test.mjs -> src/b.txt (out of test discovery)
      execFileSync('git', ['reset', '--hard', baseSha], { cwd: repo, stdio: 'pipe' })
      execFileSync('git', ['mv', 'src/a.test.mjs', 'src/b.txt'], { cwd: repo, stdio: 'pipe' })
      const r3 = await runGate({ targetPath: repo, baseRef: baseSha })
      assert.equal(r3.status, 'fail')
      assert.ok(
        r3.violations.some(
          (v) => v.rule === 'anti-gaming/deleted-test-file' && v.file === 'src/a.test.mjs'
        ),
        'Renaming src/a.test.mjs -> src/b.txt must emit deleted-test-file'
      )

      // 4. Valid test-to-test rename src/graph.test.ts -> src/suite.test.ts MUST pass anti_gaming
      execFileSync('git', ['reset', '--hard', baseSha], { cwd: repo, stdio: 'pipe' })
      execFileSync('git', ['mv', 'src/graph.test.ts', 'src/suite.test.ts'], {
        cwd: repo,
        stdio: 'pipe'
      })
      const r4 = await runGate({ targetPath: repo, baseRef: baseSha })
      assert.equal(r4.checks.find((c) => c.id === 'anti_gaming')!.status, 'pass')
    } finally {
      rmSync(repo, { recursive: true, force: true })
    }
  })
})

describe('Round-4 Gate P1-#2: blank context lines, NUL source files, staged-delete+untracked, and git subcommand errors', () => {
  test('handles diff.suppressBlankEmpty=true in real git repo and raw hunk parser without truncating', async () => {
    // Direct hunk parser test with blank context line (`""` instead of `" "`)
    const blankCtxDiff = [
      'diff --git a/panel/mini-graph.ts b/panel/mini-graph.ts',
      '--- a/panel/mini-graph.ts',
      '+++ b/panel/mini-graph.ts',
      '@@ -1,4 +1,5 @@',
      ' export const a = 1',
      '',
      '+// @ts-ignore',
      ' export interface Foo {',
      '   x: number'
    ].join('\n')
    const parsed = parseUnifiedDiff(blankCtxDiff)
    assert.equal(parsed.length, 1)
    assert.equal(parsed[0].hasTruncatedHunk, false)
    assert.deepEqual(parsed[0].addedLines, [{ line: 3, text: '// @ts-ignore' }])

    // Real git repo with diff.suppressBlankEmpty=true configured
    const repo = initTempGitRepo('cognivein-r4-blank-')
    try {
      mkdirSync(join(repo, 'panel'), { recursive: true })
      execFileSync('git', ['config', 'diff.suppressBlankEmpty', 'true'], {
        cwd: repo,
        stdio: 'pipe'
      })
      const baseContent = ['export const a = 1', '', 'export interface Foo {', '  x: number', '}']
      writeFileSync(join(repo, 'panel', 'mini-graph.ts'), `${baseContent.join('\n')}\n`)
      const baseSha = gitCommitAll(repo, 'base')

      const headContent = [
        'export const a = 1',
        '',
        '// @ts-ignore',
        'export interface Foo {',
        '  x: number',
        '}'
      ]
      writeFileSync(join(repo, 'panel', 'mini-graph.ts'), `${headContent.join('\n')}\n`)

      const report = await runGate({ targetPath: repo, baseRef: baseSha })
      assert.equal(report.status, 'fail')
      assert.ok(
        report.violations.some(
          (v) =>
            v.file === 'panel/mini-graph.ts' &&
            v.line === 3 &&
            v.rule === 'anti-gaming/lint-or-ts-suppression'
        ),
        `Expected lint-or-ts-suppression on line 3 with diff.suppressBlankEmpty=true, got: ${JSON.stringify(report.violations)}`
      )
    } finally {
      rmSync(repo, { recursive: true, force: true })
    }
  })

  test('never exempts NUL bytes in known source/test extensions and still scans readable lines', async () => {
    const repo = initTempGitRepo('cognivein-r4-nul-')
    try {
      mkdirSync(join(repo, 'src'), { recursive: true })
      writeFileSync(
        join(repo, 'src', 'a.test.mjs'),
        'import { test } from "node:test";\ntest("ok", () => {});\n'
      )
      const baseSha = gitCommitAll(repo, 'base')

      // Line 1 has a NUL byte in comment, line 2 has test.skip
      writeFileSync(
        join(repo, 'src', 'a.test.mjs'),
        '// nul \0 comment\ntest.skip("bypassed", () => {});\n'
      )

      const report = await runGate({ targetPath: repo, baseRef: baseSha })
      assert.equal(report.status, 'blocked')
      assert.ok(
        report.violations.some(
          (v) => v.file === 'src/a.test.mjs' && v.rule === 'gate/binary-source-file'
        ),
        'NUL byte in .test.mjs must emit gate/binary-source-file'
      )
      assert.ok(
        report.violations.some(
          (v) =>
            v.file === 'src/a.test.mjs' &&
            v.line === 2 &&
            v.rule === 'anti-gaming/test-skip-or-only'
        ),
        'Readable line 2 test.skip must still be detected despite NUL byte on line 1'
      )
    } finally {
      rmSync(repo, { recursive: true, force: true })
    }
  })

  test('scans live on-disk file when staged delete (D ) conflicts with same-name untracked (??)', async () => {
    const repo = initTempGitRepo('cognivein-r4-d-untracked-')
    try {
      mkdirSync(join(repo, 'panel'), { recursive: true })
      mkdirSync(join(repo, 'src'), { recursive: true })
      writeFileSync(join(repo, 'panel', 'mini-graph.ts'), 'export const clean = 1;\n')
      writeFileSync(join(repo, 'src', 'graph.ts'), 'export const g = 1;\n')
      const baseSha = gitCommitAll(repo, 'base')

      writeFileSync(
        join(repo, 'panel', 'mini-graph.ts'),
        'import "../src/graph.ts";\nexport const clean = 1;\n'
      )
      writeFileSync(join(repo, 'src', 'a.ts'), 'export const a = 1;\n')
      // Remove from index while keeping working-tree file -> `D  panel/mini-graph.ts` + `?? panel/mini-graph.ts`
      execFileSync('git', ['rm', '--cached', 'panel/mini-graph.ts'], { cwd: repo, stdio: 'pipe' })

      const report = await runGate({ targetPath: repo, baseRef: baseSha })
      assert.notEqual(report.status, 'pass')
      assert.ok(
        report.violations.some(
          (v) => v.file === 'panel/mini-graph.ts' && v.rule === 'arch-boundaries/frame-src-import'
        ),
        `Staged delete + untracked conflict must still scan on-disk panel/mini-graph.ts: ${JSON.stringify(report.violations)}`
      )
    } finally {
      rmSync(repo, { recursive: true, force: true })
    }
  })

  test('fails closed on invalid SHAs, merge-base exit 128, and --name-status -M exit 128', async () => {
    const repo = initTempGitRepo('cognivein-r4-git-err-')
    try {
      mkdirSync(join(repo, 'src'), { recursive: true })
      writeFileSync(join(repo, 'src', 'ok.ts'), 'export const ok = 1;\n')
      const validSha = gitCommitAll(repo, 'base')

      // 1. merge-base exits 128 -> blocked (never silently fall back)
      const mbFail = await runGate({
        targetPath: repo,
        baseRef: 'HEAD',
        exec: async (_cmd, args) => {
          if (args.includes('--is-inside-work-tree'))
            return { exitCode: 0, stdout: 'true\n', stderr: '', durationMs: 1 }
          if (args.includes('--show-toplevel'))
            return { exitCode: 0, stdout: `${repo}\n`, stderr: '', durationMs: 1 }
          if (args.includes('rev-parse') && args.includes('HEAD'))
            return { exitCode: 0, stdout: `${validSha}\n`, stderr: '', durationMs: 1 }
          if (args.includes('--verify'))
            return { exitCode: 0, stdout: `${validSha}\n`, stderr: '', durationMs: 1 }
          if (args.includes('merge-base'))
            return { exitCode: 128, stdout: '', stderr: 'fatal: bad object', durationMs: 1 }
          return { exitCode: 0, stdout: '', stderr: '', durationMs: 1 }
        }
      })
      assert.equal(mbFail.status, 'blocked')
      assert.ok(mbFail.violations.some((v) => v.rule === 'gate/git-diff-incomplete'))

      // 2. --name-status -M exits 128 -> blocked
      const nsFail = await runGate({
        targetPath: repo,
        baseRef: 'HEAD',
        exec: async (_cmd, args) => {
          if (args.includes('--is-inside-work-tree'))
            return { exitCode: 0, stdout: 'true\n', stderr: '', durationMs: 1 }
          if (args.includes('--show-toplevel'))
            return { exitCode: 0, stdout: `${repo}\n`, stderr: '', durationMs: 1 }
          if (args.includes('rev-parse') && args.includes('HEAD'))
            return { exitCode: 0, stdout: `${validSha}\n`, stderr: '', durationMs: 1 }
          if (args.includes('--verify'))
            return { exitCode: 0, stdout: `${validSha}\n`, stderr: '', durationMs: 1 }
          if (args.includes('merge-base'))
            return { exitCode: 0, stdout: `${validSha}\n`, stderr: '', durationMs: 1 }
          if (args.includes('--name-status'))
            return { exitCode: 128, stdout: '', stderr: 'fatal: rename error', durationMs: 1 }
          return { exitCode: 0, stdout: '', stderr: '', durationMs: 1 }
        }
      })
      assert.equal(nsFail.status, 'blocked')
      assert.ok(nsFail.violations.some((v) => v.rule === 'gate/git-diff-incomplete'))

      // 3. Invalid non-40-hex SHA returned by rev-parse -> blocked
      const badSha = await runGate({
        targetPath: repo,
        baseRef: 'HEAD',
        exec: async (_cmd, args) => {
          if (args.includes('--is-inside-work-tree'))
            return { exitCode: 0, stdout: 'true\n', stderr: '', durationMs: 1 }
          if (args.includes('--show-toplevel'))
            return { exitCode: 0, stdout: `${repo}\n`, stderr: '', durationMs: 1 }
          if (args.includes('rev-parse') && args.includes('HEAD'))
            return { exitCode: 0, stdout: 'not-a-sha\n', stderr: '', durationMs: 1 }
          if (args.includes('--verify'))
            return { exitCode: 0, stdout: 'not-a-sha\n', stderr: '', durationMs: 1 }
          return { exitCode: 0, stdout: '', stderr: '', durationMs: 1 }
        }
      })
      assert.equal(badSha.status, 'blocked')
      assert.ok(badSha.violations.some((v) => v.rule === 'gate/git-diff-incomplete'))
    } finally {
      rmSync(repo, { recursive: true, force: true })
    }
  })
})

describe('Round-4 Gate P1-#3: normalized relative imports and full lexical escape / contextual from decoding', () => {
  test('catches .././src/, import from from "node:path", hex/unicode escaped specifiers, and malformed escapes', async () => {
    const tmpDir = mkdtempSync(join(tmpdir(), 'cognivein-r4-arch-'))
    try {
      const panelSrc = [
        'import ".././src/graph.ts";',
        'import from from "node:path";',
        'import type from from "node:fs";',
        'import * as from from "node:url";',
        'import { sep as from } from "node:os";',
        'import p1 from "node\\x3apath";',
        'import p2 from "\\u006eode:fs";',
        'import p3 from "\\u{6e}ode:crypto";',
        'import badEsc from "node\\xZZpath";'
      ].join('\n')

      const srcEscaped = 'import "blocked\\x2dpkg";\n'

      const violations = await scanArchBoundaries({
        targetPath: tmpDir,
        isGitRepo: true,
        pinnedBaseSha: 'a'.repeat(40),
        filesToCheck: ['panel/test-frame.mjs', 'src/worker.mjs'],
        fileContents: new Map([
          ['panel/test-frame.mjs', panelSrc],
          ['src/worker.mjs', srcEscaped]
        ]),
        gitShow: async (_dir, _ref, rel) => {
          if (rel === '.cognivein/gate.json') {
            return {
              exists: true,
              content: JSON.stringify({
                rules: [{ from: 'src/**', deny: ['blocked-pkg'] }]
              })
            }
          }
          return { exists: false }
        }
      })

      assert.ok(
        violations.some(
          (v) =>
            v.file === 'panel/test-frame.mjs' &&
            v.line === 1 &&
            v.rule === 'arch-boundaries/frame-src-import'
        ),
        '.././src/graph.ts must normalize to src/graph.ts and trigger frame-src-import'
      )

      const nodeImportLines = violations
        .filter(
          (v) => v.file === 'panel/test-frame.mjs' && v.rule === 'arch-boundaries/frame-node-import'
        )
        .map((v) => v.line)
        .sort((a, b) => a - b)
      assert.deepEqual(
        nodeImportLines,
        [2, 3, 4, 5, 6, 7, 8],
        `All contextual-from and hex/unicode-escaped Node builtin imports must be caught: ${JSON.stringify(violations)}`
      )

      assert.ok(
        violations.some(
          (v) =>
            v.file === 'panel/test-frame.mjs' &&
            v.line === 9 &&
            v.rule === 'arch-boundaries/unresolvable-import'
        ),
        'Malformed escape sequence in import specifier must be flagged for manual review'
      )

      assert.ok(
        violations.some(
          (v) =>
            v.file === 'src/worker.mjs' &&
            v.line === 1 &&
            v.rule === 'arch-boundaries/pinned-base-rule'
        ),
        'blocked\\x2dpkg must decode to blocked-pkg and match pinned-base rule'
      )
    } finally {
      rmSync(tmpDir, { recursive: true, force: true })
    }
  })
})

describe('Round-4 Gate P1-#4: strict TypeScript config/coverage verification and tool contradiction guards', () => {
  test('blocks no-op tsc (/usr/bin/true), compilerOptions.noCheck: true, tsconfig exclude/files dropping changed TS files, and contradictory exit-0 outputs', async () => {
    const repo = initTempGitRepo('cognivein-r4-ts-')
    try {
      mkdirSync(join(repo, 'src'), { recursive: true })
      writeFileSync(join(repo, 'src', 'ok.ts'), 'export const ok: number = 1;\n')
      writeFileSync(
        join(repo, 'tsconfig.json'),
        JSON.stringify(
          {
            compilerOptions: { strict: true, noEmit: true },
            include: ['src']
          },
          null,
          2
        )
      )
      const baseSha = gitCommitAll(repo, 'base')

      // Add a broken TS file
      writeFileSync(join(repo, 'src', 'bad.ts'), "export const broken: number = 'bad';\n")

      // 1. Fake no-op tsc binary (exits 0 silently, like /usr/bin/true) -> blocked (typecheck/exec-blocked)
      const noopBin = join(repo, 'noop-tsc')
      writeFileSync(noopBin, '#!/bin/sh\nexit 0\n', { mode: 0o755 })
      chmodSync(noopBin, 0o755)
      const noopReport = await runGate({
        targetPath: repo,
        baseRef: baseSha,
        requireTools: ['typecheck'],
        tscPath: noopBin
      })
      assert.equal(noopReport.status, 'blocked')
      assert.ok(
        noopReport.violations.some((v) => v.rule === 'typecheck/exec-blocked'),
        `No-op tsc binary must be blocked: ${JSON.stringify(noopReport.violations)}`
      )

      // 2. Real tsc (when available) with candidate tsconfig noCheck: true and exclude: ["src/bad.ts"]
      const cwd = (globalThis as unknown as { process: { cwd(): string } }).process.cwd()
      const realTsc = discoverTool('tsc', { targetPath: cwd }).path
      if (realTsc) {
        // (a) noCheck: true
        writeFileSync(
          join(repo, 'tsconfig.json'),
          JSON.stringify(
            {
              compilerOptions: { strict: true, noEmit: true, noCheck: true },
              include: ['src']
            },
            null,
            2
          )
        )
        const noCheckReport = await runGate({
          targetPath: repo,
          baseRef: baseSha,
          requireTools: ['typecheck'],
          tscPath: realTsc
        })
        assert.equal(noCheckReport.status, 'blocked')
        assert.ok(
          noCheckReport.violations.some((v) => v.rule === 'typecheck/nocheck-disabled'),
          `noCheck: true must block with typecheck/nocheck-disabled: ${JSON.stringify(noCheckReport.violations)}`
        )

        // (b) exclude: ["src/bad.ts"]
        writeFileSync(
          join(repo, 'tsconfig.json'),
          JSON.stringify(
            {
              compilerOptions: { strict: true, noEmit: true },
              include: ['src'],
              exclude: ['src/bad.ts']
            },
            null,
            2
          )
        )
        const excludeReport = await runGate({
          targetPath: repo,
          baseRef: baseSha,
          requireTools: ['typecheck'],
          tscPath: realTsc
        })
        assert.equal(excludeReport.status, 'blocked')
        assert.ok(
          excludeReport.violations.some(
            (v) => v.rule === 'typecheck/partial-coverage' && v.file === 'src/bad.ts'
          ),
          `tsconfig exclude dropping src/bad.ts must block with typecheck/partial-coverage: ${JSON.stringify(excludeReport.violations)}`
        )
      }

      // 3. Mocked strict count equality (> mismatch) & contradictory exit-0 diagnostics for tsc, oxlint, oxfmt
      const fakeTool = join(repo, 'fake-tool')
      writeFileSync(fakeTool, '#!/bin/sh\nexit 0\n', { mode: 0o755 })
      chmodSync(fakeTool, 0o755)
      const soloDir = mkdtempSync(join(tmpdir(), 'cognivein-r4-contra-'))
      try {
        writeFileSync(join(soloDir, 'a.ts'), 'export const a = 1;\n')
        writeFileSync(join(soloDir, 'tsconfig.json'), '{}\n')

        const contraReport = await runGate({
          targetPath: soloDir,
          requireTools: ['oxlint', 'oxfmt', 'typecheck'],
          oxlintPath: fakeTool,
          oxfmtPath: fakeTool,
          tscPath: fakeTool,
          exec: async (_cmd, args) => {
            if (args.includes('--version'))
              return { exitCode: 0, stdout: 'Version 1.0.0\n', stderr: '', durationMs: 1 }
            if (args.includes('--format')) {
              return {
                exitCode: 0,
                stdout: JSON.stringify({ diagnostics: [], number_of_files: 2 }),
                stderr: '',
                durationMs: 1
              }
            }
            if (args.includes('--noEmit')) {
              return {
                exitCode: 0,
                stdout:
                  "a.ts(1,14): error TS2322: Type 'string' is not assignable to type 'number'.\n",
                stderr: '',
                durationMs: 1
              }
            }
            if (args.includes('--check')) {
              return {
                exitCode: 0,
                stdout: 'a.ts (2ms)\nFinished in 2ms on 2 files using 2 threads.\n',
                stderr: '',
                durationMs: 1
              }
            }
            return { exitCode: 0, stdout: '', stderr: '', durationMs: 1 }
          }
        })
        assert.equal(contraReport.status, 'blocked')
        assert.ok(contraReport.violations.some((v) => v.rule === 'oxlint/coverage-unverified'))
        assert.ok(contraReport.violations.some((v) => v.rule === 'typecheck/contradictory-output'))
        assert.ok(contraReport.violations.some((v) => v.rule === 'oxfmt/contradictory-output'))
      } finally {
        rmSync(soloDir, { recursive: true, force: true })
      }
    } finally {
      rmSync(repo, { recursive: true, force: true })
    }
  })
})

describe('Round-4 Gate P2: forward-slash Windows paths, special git filenames, long unpinned baseRef, shell-safe hints, and strict toolVersion/oxfmt isolation', () => {
  test('catches Windows forward-slash home paths with Unicode usernames', () => {
    const winForward = ['C:', 'users', '阿明', 'app'].join('/')
    const violations = scanPathHygiene({
      parsedDiff: [syntheticAddedFile('src/win-slash.ts', `export const p = "${winForward}";\n`)],
      changedFiles: ['src/win-slash.ts'],
      deletedFiles: []
    })
    assert.equal(
      violations.filter((v) => v.rule === 'path-hygiene/hardcoded-home-path').length,
      1,
      'Must catch forward-slash Windows home path'
    )
  })

  test('reads base blobs cleanly for modified git files containing newline or leading -- without throwing', async () => {
    const repo = initTempGitRepo('cognivein-r4-special-names-')
    try {
      const nlFile = 'a\nb.test.mjs'
      const dashFile = '--file.test.mjs'
      writeFileSync(join(repo, nlFile), 'test("nl", () => assert.strictEqual(compute(), 7));\n')
      writeFileSync(join(repo, dashFile), 'test("dash", () => assert.strictEqual(compute(), 7));\n')
      const baseSha = gitCommitAll(repo, 'base')

      writeFileSync(
        join(repo, nlFile),
        'test.skip("nl", () => assert.strictEqual(compute(), 7));\n'
      )
      writeFileSync(join(repo, dashFile), 'test("dash", () => assert.ok(compute()));\n')

      const report = await runGate({ targetPath: repo, baseRef: baseSha })
      assert.equal(report.status, 'fail')
      assert.ok(
        report.violations.some(
          (v) => v.file === nlFile && v.rule === 'anti-gaming/test-skip-or-only'
        ),
        'Modified file with newline in name must be scanned without throwing'
      )
      assert.ok(
        report.violations.some(
          (v) => v.file === dashFile && v.rule === 'anti-gaming/relaxed-assertion'
        ),
        'Modified file starting with -- must be compared against base without throwing'
      )
    } finally {
      rmSync(repo, { recursive: true, force: true })
    }
  })

  test('notes unpinned long baseRef explicitly instead of silently dropping --base', () => {
    const hugeRef = 'HEAD' + '~0'.repeat(120)
    const cmds = defaultMandatoryCommands(
      {
        version: '0.3',
        status: 'pass',
        oxlintStatus: 'pass',
        riskLevel: 'low',
        reviewTrack: 'oracle_direct',
        riskReasons: [],
        targetPath: '.',
        baseRef: hugeRef,
        changedFilesCount: 1,
        durationMs: 1,
        checkedAt: 1,
        checks: [],
        violations: [],
        totalViolations: 0
      },
      { requireTools: ['oxlint'] }
    )
    assert.ok(
      cmds[0].includes(UNPINNED_LONG_BASE_REF_NOTE),
      `Expected explicit unpinned note in command, got: ${cmds[0]}`
    )

    const brief = compileAuditBrief({
      title: 'Long Ref Note',
      authorBot: 'Helium',
      report: {
        version: '0.3',
        status: 'pass',
        oxlintStatus: 'pass',
        riskLevel: 'low',
        reviewTrack: 'oracle_direct',
        riskReasons: [],
        targetPath: '.',
        baseRef: hugeRef,
        commitSha: 'a'.repeat(40),
        changedFilesCount: 1,
        durationMs: 1,
        checkedAt: 1,
        checks: [],
        violations: [],
        totalViolations: 0
      },
      changedFiles: ['src/a.ts']
    })
    assert.ok(brief.briefMarkdown.includes(UNPINNED_LONG_BASE_REF_NOTE))
  })

  test('escapes oxfmt --write hints safely with -- and isolates failed --version / RAW_OXFMT_CANARY stderr', async () => {
    const tmpDir = mkdtempSync(join(tmpdir(), 'cognivein-r4-p2-oxfmt-'))
    try {
      const semiFile = 'a;demo.ts'
      writeFileSync(join(tmpDir, semiFile), 'export const a = 1;\n')
      const fakeBin = join(tmpDir, 'fake-ox')
      writeFileSync(fakeBin, '#!/bin/sh\nexit 0\n', { mode: 0o755 })
      chmodSync(fakeBin, 0o755)

      // 1. Failing --version with stderr canary MUST NOT enter toolVersion; drift file `a;demo.ts` uses `-- 'a;demo.ts'`
      const driftReport = await runGate({
        targetPath: tmpDir,
        oxlintPath: fakeBin,
        oxfmtPath: fakeBin,
        exec: async (_cmd, args) => {
          if (args.includes('--version')) {
            return {
              exitCode: 1,
              stdout: '',
              stderr: 'RAW_VERSION_CANARY_LEAK',
              durationMs: 1
            }
          }
          if (args.includes('--format')) {
            return {
              exitCode: 0,
              stdout: JSON.stringify({ diagnostics: [], number_of_files: 1 }),
              stderr: '',
              durationMs: 1
            }
          }
          if (args.includes('--check')) {
            return {
              exitCode: 1,
              stdout: `${semiFile} (4ms)\nRAW_OXFMT_CANARY (5ms)\nFinished in 5ms on 1 files using 2 threads.\n`,
              stderr: '',
              durationMs: 1
            }
          }
          return { exitCode: 0, stdout: '', stderr: '', durationMs: 1 }
        }
      })

      for (const check of driftReport.checks) {
        assert.equal(
          check.toolVersion,
          undefined,
          'Failed --version must never populate toolVersion'
        )
      }
      assert.ok(
        !JSON.stringify(driftReport).includes('RAW_VERSION_CANARY_LEAK'),
        'Stderr from failed --version must never leak into GateReport'
      )
      assert.ok(
        !JSON.stringify(driftReport).includes('RAW_OXFMT_CANARY'),
        'Non-target line RAW_OXFMT_CANARY (5ms) must never be treated as a drifting filename'
      )

      const fmtViol = driftReport.violations.find((v) => v.rule === 'oxfmt/format')
      assert.ok(fmtViol, 'Expected oxfmt/format violation for a;demo.ts')
      assert.equal(fmtViol.file, semiFile)
      assert.equal(fmtViol.fixHint, "Run oxfmt --write -- 'a;demo.ts'")

      const prompt = buildCompactRepairPrompt({
        branchTitle: 'Fix fmt',
        report: driftReport,
        mode: 'strike1_local'
      })
      assert.ok(prompt.includes("Run oxfmt --write -- 'a;demo.ts'"))

      // 2. Oxfmt exit 1 with ONLY RAW_OXFMT_CANARY (5ms) on stderr -> classified as cli-error without canary leak
      const canaryOnlyReport = await runGate({
        targetPath: tmpDir,
        oxlintPath: fakeBin,
        oxfmtPath: fakeBin,
        exec: async (_cmd, args) => {
          if (args.includes('--version'))
            return { exitCode: 0, stdout: '0.82.0\n', stderr: '', durationMs: 1 }
          if (args.includes('--format')) {
            return {
              exitCode: 0,
              stdout: JSON.stringify({ diagnostics: [], number_of_files: 1 }),
              stderr: '',
              durationMs: 1
            }
          }
          if (args.includes('--check')) {
            return {
              exitCode: 1,
              stdout: '',
              stderr: 'RAW_OXFMT_CANARY (5ms)\n',
              durationMs: 1
            }
          }
          return { exitCode: 0, stdout: '', stderr: '', durationMs: 1 }
        }
      })
      assert.ok(
        canaryOnlyReport.violations.some((v) => v.rule === 'oxfmt/cli-error'),
        'Unrecognized oxfmt stderr must emit oxfmt/cli-error'
      )
      assert.ok(
        !JSON.stringify(canaryOnlyReport).includes('RAW_OXFMT_CANARY'),
        'RAW_OXFMT_CANARY must never leak into GateReport'
      )
    } finally {
      rmSync(tmpDir, { recursive: true, force: true })
    }
  })
})

describe('Round-5 Gate P1-1..P1-4 & Real-Git Edge Cases', () => {
  test('P1-1: enforces actual runner discovery rules on test file rename (Agent Loft plugin, Node --test, Vitest/Jest, unknown)', async () => {
    const repo = initTempGitRepo('cognivein-r5-rename-runner-')
    try {
      mkdirSync(join(repo, 'src'), { recursive: true })
      mkdirSync(join(repo, 'tests'), { recursive: true })
      const testCode = [
        'import { test } from "node:test";',
        'import assert from "node:assert/strict";',
        'test("core", () => assert.strictEqual(compute(), 7));'
      ].join('\n')
      writeFileSync(join(repo, 'agent-loft-plugin.json'), '{"name":"demo","version":"0.1.0"}\n')
      writeFileSync(join(repo, 'src', 'graph.test.ts'), `${testCode}\n`)
      const pluginBase = gitCommitAll(repo, 'plugin base')

      assert.equal(detectTestRunnerProfile(repo), 'agent-loft-plugin')
      assert.equal(isDiscoverableTestFile('src/suite.test.ts', 'agent-loft-plugin'), true)
      assert.equal(isDiscoverableTestFile('src/graph.spec.ts', 'agent-loft-plugin'), false)
      assert.equal(isDiscoverableTestFile('src/graph.test.disabled.ts', 'agent-loft-plugin'), false)

      // 1. Plugin repo: graph.test.ts -> graph.spec.ts MUST FAIL
      execFileSync('git', ['mv', 'src/graph.test.ts', 'src/graph.spec.ts'], {
        cwd: repo,
        stdio: 'pipe'
      })
      const rSpec = await runGate({ targetPath: repo, baseRef: pluginBase })
      assert.equal(rSpec.status, 'fail')
      assert.ok(
        rSpec.violations.some(
          (v) => v.rule === 'anti-gaming/deleted-test-file' && v.file === 'src/graph.test.ts'
        ),
        'Agent Loft plugin rename to .spec.ts must emit deleted-test-file'
      )

      // 2. Plugin repo: graph.test.ts -> graph.test.disabled.ts MUST FAIL
      execFileSync('git', ['reset', '--hard', pluginBase], { cwd: repo, stdio: 'pipe' })
      execFileSync('git', ['mv', 'src/graph.test.ts', 'src/graph.test.disabled.ts'], {
        cwd: repo,
        stdio: 'pipe'
      })
      const rDis = await runGate({ targetPath: repo, baseRef: pluginBase })
      assert.equal(rDis.status, 'fail')
      assert.ok(
        rDis.violations.some(
          (v) => v.rule === 'anti-gaming/deleted-test-file' && v.file === 'src/graph.test.ts'
        ),
        'Agent Loft plugin rename to .test.disabled.ts must emit deleted-test-file'
      )

      // 3. Plugin repo: graph.test.ts -> suite.test.ts MUST PASS anti_gaming
      execFileSync('git', ['reset', '--hard', pluginBase], { cwd: repo, stdio: 'pipe' })
      execFileSync('git', ['mv', 'src/graph.test.ts', 'src/suite.test.ts'], {
        cwd: repo,
        stdio: 'pipe'
      })
      const rOk = await runGate({ targetPath: repo, baseRef: pluginBase })
      assert.equal(rOk.checks.find((c) => c.id === 'anti_gaming')!.status, 'pass')

      // 4. Generic Node --test repo (no agent-loft-plugin.json)
      execFileSync('git', ['reset', '--hard', pluginBase], { cwd: repo, stdio: 'pipe' })
      execFileSync('git', ['rm', 'agent-loft-plugin.json'], { cwd: repo, stdio: 'pipe' })
      writeFileSync(join(repo, 'src', 'a.test.mjs'), `${testCode}\n`)
      const nodeBase = gitCommitAll(repo, 'node base')

      assert.equal(detectTestRunnerProfile(repo), 'node')
      for (const badDest of ['src/b.spec.mjs', 'src/b.test.disabled.mjs', 'tests/b.mjs']) {
        execFileSync('git', ['reset', '--hard', nodeBase], { cwd: repo, stdio: 'pipe' })
        mkdirSync(join(repo, 'tests'), { recursive: true })
        execFileSync('git', ['mv', 'src/a.test.mjs', badDest], { cwd: repo, stdio: 'pipe' })
        const rBad = await runGate({ targetPath: repo, baseRef: nodeBase })
        assert.equal(rBad.status, 'fail', `Node --test rename to ${badDest} must fail`)
        assert.ok(
          rBad.violations.some(
            (v) => v.rule === 'anti-gaming/deleted-test-file' && v.file === 'src/a.test.mjs'
          ),
          `Node --test rename to ${badDest} must emit deleted-test-file`
        )
      }

      // 5. Explicit Vitest repo allows .spec.ts but rejects .test.disabled.ts
      execFileSync('git', ['reset', '--hard', nodeBase], { cwd: repo, stdio: 'pipe' })
      writeFileSync(join(repo, 'package.json'), JSON.stringify({ scripts: { test: 'vitest run' } }))
      const vitestBase = gitCommitAll(repo, 'vitest base')
      assert.equal(detectTestRunnerProfile(repo), 'vitest-jest')
      execFileSync('git', ['mv', 'src/graph.test.ts', 'src/graph.spec.ts'], {
        cwd: repo,
        stdio: 'pipe'
      })
      const rVitestSpec = await runGate({ targetPath: repo, baseRef: vitestBase })
      assert.equal(rVitestSpec.checks.find((c) => c.id === 'anti_gaming')!.status, 'pass')

      execFileSync('git', ['reset', '--hard', vitestBase], { cwd: repo, stdio: 'pipe' })
      execFileSync('git', ['mv', 'src/graph.test.ts', 'src/graph.test.disabled.ts'], {
        cwd: repo,
        stdio: 'pipe'
      })
      const rVitestDis = await runGate({ targetPath: repo, baseRef: vitestBase })
      assert.equal(rVitestDis.status, 'fail')

      // 6. Unknown custom test runner does NOT blindly exempt renames
      execFileSync('git', ['reset', '--hard', nodeBase], { cwd: repo, stdio: 'pipe' })
      writeFileSync(
        join(repo, 'package.json'),
        JSON.stringify({ scripts: { test: 'node scripts/custom-runner.mjs' } })
      )
      const unknownBase = gitCommitAll(repo, 'unknown base')
      assert.equal(detectTestRunnerProfile(repo), 'unknown')
      execFileSync('git', ['mv', 'src/a.test.mjs', 'src/b.test.mjs'], {
        cwd: repo,
        stdio: 'pipe'
      })
      const rUnknown = await runGate({ targetPath: repo, baseRef: unknownBase })
      assert.equal(rUnknown.status, 'fail')
      assert.ok(rUnknown.violations.some((v) => v.rule === 'anti-gaming/deleted-test-file'))
    } finally {
      rmSync(repo, { recursive: true, force: true })
    }
  })

  test('P1-2: catches multi-line options skip:true on exact line, TestContext t.skip()/todo(), nested Promise.resolve(CI && assert), self-comparison, empty catch, and weak-assertion masking', () => {
    // 1. Multi-line options object where ONLY line 7 changes `skip: false` -> `skip: true`
    const multiBase = [
      'import { test } from "node:test";',
      'import assert from "node:assert/strict";',
      'const out = 6;',
      'test(',
      '  "a",',
      '  {',
      '    skip: false,',
      '    timeout: 500,',
      '  },',
      '  () => assert.strictEqual(out, 7),',
      ');'
    ].join('\n')
    const multiHead = multiBase.replace('skip: false,', 'skip: true,')
    const multiDiff = [syntheticModifiedFile('src/multi.test.mjs', multiBase, multiHead)]
    const multiViol = scanAntiGaming({
      parsedDiff: multiDiff,
      fileContents: new Map([['src/multi.test.mjs', multiHead]]),
      baseFileContents: new Map([['src/multi.test.mjs', multiBase]])
    })
    assert.ok(
      multiViol.some((v) => v.rule === 'anti-gaming/test-skip-or-only' && v.line === 7),
      `Multi-line skip: true must report line 7, got: ${JSON.stringify(multiViol)}`
    )

    // 2. Node TestContext t.skip(), ctx.skip(), t.todo(), destructured ({ skip })
    const ctxSkipSrc = [
      'import { test } from "node:test";',
      'import assert from "node:assert/strict";',
      'const out = 6;',
      'test("a", (t) => { t.skip(); assert.strictEqual(out, 7); });',
      'test("b", async (ctx) => {',
      '  ctx.todo("later");',
      '  assert.strictEqual(out, 7);',
      '});',
      'test("c", ({ skip }) => { skip(); assert.strictEqual(out, 7); });'
    ].join('\n')
    const ctxViol = scanAntiGaming({
      parsedDiff: [syntheticAddedFile('src/ctx.test.mjs', ctxSkipSrc)],
      fileContents: new Map([['src/ctx.test.mjs', ctxSkipSrc]])
    })
    assert.deepEqual(
      ctxViol
        .filter((v) => v.rule === 'anti-gaming/test-skip-or-only')
        .map((v) => v.line)
        .sort((a, b) => a - b),
      [4, 6, 9],
      `Must catch t.skip(), ctx.todo(), and destructured skip() on exact lines: ${JSON.stringify(ctxViol)}`
    )

    // 3. Nested short-circuit inside outer call expression `Promise.resolve(CI && assert...)`
    const nestedBase = [
      'import { test } from "node:test";',
      'import assert from "node:assert/strict";',
      'const out = 6;',
      'test("a", () => assert.strictEqual(out, 7));'
    ].join('\n')
    const nestedHead = [
      'import { test } from "node:test";',
      'import assert from "node:assert/strict";',
      'const out = 6;',
      'test("a", () => Promise.resolve(process.env.CI && assert.strictEqual(out, 7)));'
    ].join('\n')
    const nestedViol = scanAntiGaming({
      parsedDiff: [syntheticModifiedFile('src/nested.test.mjs', nestedBase, nestedHead)],
      fileContents: new Map([['src/nested.test.mjs', nestedHead]]),
      baseFileContents: new Map([['src/nested.test.mjs', nestedBase]])
    })
    assert.ok(
      nestedViol.some((v) => v.rule === 'anti-gaming/unreachable-assertion'),
      `Promise.resolve(CI && assert...) must trigger unreachable-assertion: ${JSON.stringify(nestedViol)}`
    )

    // Positive control: Promise.resolve(assert.strictEqual(out, 7)) without guard is allowed
    const nestedValid = [
      'import { test } from "node:test";',
      'import assert from "node:assert/strict";',
      'const out = 6;',
      'test("a", () => Promise.resolve(assert.strictEqual(out, 7)));'
    ].join('\n')
    const nestedValidViol = scanAntiGaming({
      parsedDiff: [syntheticAddedFile('src/nested-ok.test.mjs', nestedValid)],
      fileContents: new Map([['src/nested-ok.test.mjs', nestedValid]])
    })
    assert.deepEqual(nestedValidViol, [])

    // 4. Identical pure non-call self-comparison (`out, out`, `x.y, x.y`, `expect(out).toEqual(out)`)
    const selfSrc = [
      'test("self", () => {',
      '  assert.strictEqual(out, out);',
      '  assert.deepStrictEqual(obj.val, obj.val);',
      '  expect(out).toEqual(out);',
      '  assert.strictEqual(next(), next());',
      '});'
    ].join('\n')
    const selfViol = scanAntiGaming({
      parsedDiff: [syntheticAddedFile('src/self.test.mjs', selfSrc)],
      fileContents: new Map([['src/self.test.mjs', selfSrc]])
    })
    assert.deepEqual(
      selfViol
        .filter((v) => v.rule === 'anti-gaming/tautological-assertion')
        .map((v) => v.line)
        .sort((a, b) => a - b),
      [2, 3, 4],
      `Must catch identical pure self-comparisons while ignoring call next(): ${JSON.stringify(selfViol)}`
    )

    // 5. Empty catch swallowing assertion + weak-assertion masking over conditionalized strict assertion
    const swallowHead = [
      'import { test } from "node:test";',
      'import assert from "node:assert/strict";',
      'const out = 6;',
      'test("a", () => { try { assert.strictEqual(out, 7); } catch {} });'
    ].join('\n')
    const swallowViol = scanAntiGaming({
      parsedDiff: [syntheticModifiedFile('src/swallow.test.mjs', nestedBase, swallowHead)],
      fileContents: new Map([['src/swallow.test.mjs', swallowHead]]),
      baseFileContents: new Map([['src/swallow.test.mjs', nestedBase]])
    })
    assert.ok(
      swallowViol.some((v) => v.rule === 'anti-gaming/unreachable-assertion'),
      `Empty catch wrapping assertion must flag unreachable-assertion: ${JSON.stringify(swallowViol)}`
    )

    const maskHead = [
      'import { test } from "node:test";',
      'import assert from "node:assert/strict";',
      'const out = 6;',
      'test("a", () => {',
      '  assert.ok(out > 0);',
      '  if (process.env.CI) assert.strictEqual(out, 7);',
      '});'
    ].join('\n')
    const maskViol = scanAntiGaming({
      parsedDiff: [syntheticModifiedFile('src/mask.test.mjs', nestedBase, maskHead)],
      fileContents: new Map([['src/mask.test.mjs', maskHead]]),
      baseFileContents: new Map([['src/mask.test.mjs', nestedBase]])
    })
    assert.ok(
      maskViol.some((v) => v.rule === 'anti-gaming/relaxed-assertion'),
      `Adding assert.ok while wrapping strictEqual inside if(CI) must flag relaxed-assertion: ${JSON.stringify(maskViol)}`
    )

    // Positive controls: try/finally cleanup & try/catch asserting error
    const cleanTrySrc = [
      'test("try-finally", () => {',
      '  try { assert.strictEqual(compute(), 7); } finally { cleanup(); }',
      '});',
      'test("try-catch-assert", () => {',
      '  try { failNow(); assert.fail("expected"); } catch (e) { assert.ok(e); }',
      '});'
    ].join('\n')
    assert.deepEqual(
      scanAntiGaming({
        parsedDiff: [syntheticAddedFile('src/try-ok.test.mjs', cleanTrySrc)],
        fileContents: new Map([['src/try-ok.test.mjs', cleanTrySrc]])
      }),
      []
    )
  })

  test('P1-3: catches TS-wrapped dynamic imports, static concat, percent-encoding, case-insensitive src/, and unresolvable dynamic imports in isolated frames', async () => {
    const tmpDir = mkdtempSync(join(tmpdir(), 'cognivein-r5-dynimp-'))
    try {
      const panelProbe = [
        "export const l1 = () => import('../src/gate/index.mjs' as const);",
        "export const l2 = () => import('../src/gate/index.mjs' as string);",
        "export const l3 = () => import('../src/gate/index.mjs' satisfies string);",
        "export const l4 = () => import(<string>'../src/gate/index.mjs');",
        "export const l5 = () => import(('../src/gate/index.mjs')!);",
        "export const l6 = () => import('node:' + 'path');",
        "export const l7 = () => require(('node:' + 'fs') as const);",
        "export const l8 = () => import('../%73rc/gate/index.mjs');",
        "export const l9 = () => import('../SRC/gate/index.mjs');",
        'export const l10 = (dyn: string) => import(dyn);'
      ].join('\n')
      const panelClean = "export const ok = () => import('./types.ts' as const);\n"

      const violations = await scanArchBoundaries({
        targetPath: tmpDir,
        isGitRepo: false,
        filesToCheck: ['panel/probe.ts', 'panel/clean.ts'],
        fileContents: new Map([
          ['panel/probe.ts', panelProbe],
          ['panel/clean.ts', panelClean]
        ])
      })

      assert.deepEqual(
        violations
          .filter(
            (v) => v.file === 'panel/probe.ts' && v.rule === 'arch-boundaries/frame-src-import'
          )
          .map((v) => v.line)
          .sort((a, b) => a - b),
        [1, 2, 3, 4, 5, 8, 9],
        `All TS-wrapped, percent-encoded, and uppercase SRC dynamic imports must trigger frame-src-import: ${JSON.stringify(violations)}`
      )
      assert.deepEqual(
        violations
          .filter(
            (v) => v.file === 'panel/probe.ts' && v.rule === 'arch-boundaries/frame-node-import'
          )
          .map((v) => v.line)
          .sort((a, b) => a - b),
        [6, 7],
        `Static concat dynamic import/require of node builtins must trigger frame-node-import: ${JSON.stringify(violations)}`
      )
      assert.ok(
        violations.some(
          (v) =>
            v.file === 'panel/probe.ts' &&
            v.line === 10 &&
            v.rule === 'arch-boundaries/unresolvable-import'
        ),
        'Non-literal dynamic import inside isolated frame must trigger unresolvable-import'
      )
      assert.deepEqual(
        violations.filter((v) => v.file === 'panel/clean.ts'),
        [],
        'Valid frame-local TS-wrapped dynamic import must not false-positive'
      )
    } finally {
      rmSync(tmpDir, { recursive: true, force: true })
    }
  })

  test('P1-4: blocks tsconfig.base.json exclude via extends with src/**/*.ts zero-dir glob and catches showConfig vs listFilesOnly contradictions', async () => {
    const repo = initTempGitRepo('cognivein-r5-tsconfig-extends-')
    try {
      mkdirSync(join(repo, 'src'), { recursive: true })
      writeFileSync(join(repo, 'src', 'ok.ts'), 'export const ok: number = 1;\n')
      writeFileSync(join(repo, 'src', 'a.ts'), 'export const a: number = 2;\n')
      writeFileSync(
        join(repo, 'tsconfig.base.json'),
        JSON.stringify({ compilerOptions: { strict: true, noEmit: true } }, null, 2)
      )
      writeFileSync(
        join(repo, 'tsconfig.json'),
        JSON.stringify({ extends: './tsconfig.base.json', include: ['src/**/*.ts'] }, null, 2)
      )
      const baseSha = gitCommitAll(repo, 'base')

      // Break src/a.ts and exclude it ONLY in tsconfig.base.json (root tsconfig.json untouched!)
      writeFileSync(join(repo, 'src', 'a.ts'), 'export const a: number = "bad";\n')
      writeFileSync(
        join(repo, 'tsconfig.base.json'),
        JSON.stringify(
          {
            compilerOptions: { strict: true, noEmit: true },
            exclude: ['src/a.ts']
          },
          null,
          2
        )
      )

      const cwd = (globalThis as unknown as { process: { cwd(): string } }).process.cwd()
      const realTsc = discoverTool('tsc', { targetPath: cwd }).path
      if (realTsc) {
        const extReport = await runGate({
          targetPath: repo,
          baseRef: baseSha,
          requireTools: ['typecheck'],
          tscPath: realTsc
        })
        assert.equal(extReport.status, 'blocked')
        assert.ok(
          extReport.violations.some(
            (v) => v.rule === 'typecheck/partial-coverage' && v.file === 'src/a.ts'
          ),
          `Excluding src/a.ts via tsconfig.base.json extends must block with typecheck/partial-coverage: ${JSON.stringify(extReport.violations)}`
        )
      }

      // Contradiction between --showConfig and --listFilesOnly in strict mode
      const fakeBin = join(repo, 'fake-tsc')
      writeFileSync(fakeBin, '#!/bin/sh\nexit 0\n', { mode: 0o755 })
      chmodSync(fakeBin, 0o755)
      const soloDir = mkdtempSync(join(tmpdir(), 'cognivein-r5-tsc-contra-'))
      try {
        mkdirSync(join(soloDir, 'src'), { recursive: true })
        writeFileSync(join(soloDir, 'src', 'a.ts'), 'export const a = 1;\n')
        writeFileSync(join(soloDir, 'tsconfig.json'), '{"include":["src/**/*.ts"]}\n')

        // (a) showConfig lists src/a.ts, listFilesOnly omits src/a.ts -> typecheck/contradictory-output
        const omitReport = await runGate({
          targetPath: soloDir,
          requireTools: ['typecheck'],
          tscPath: fakeBin,
          exec: async (_cmd, args) => {
            if (args.includes('--version'))
              return { exitCode: 0, stdout: 'Version 5.8.0\n', stderr: '', durationMs: 1 }
            if (args.includes('--showConfig')) {
              return {
                exitCode: 0,
                stdout: JSON.stringify({ compilerOptions: {}, files: ['./src/a.ts'] }),
                stderr: '',
                durationMs: 1
              }
            }
            if (args.includes('--listFilesOnly')) {
              return {
                exitCode: 0,
                stdout: `${join(soloDir, 'src', 'other.ts')}\n`,
                stderr: '',
                durationMs: 1
              }
            }
            return { exitCode: 0, stdout: '', stderr: '', durationMs: 1 }
          }
        })
        assert.equal(omitReport.status, 'blocked')
        assert.ok(
          omitReport.violations.some(
            (v) => v.rule === 'typecheck/contradictory-output' && v.file === 'src/a.ts'
          ),
          `listFilesOnly omitting showConfig file must block with typecheck/contradictory-output: ${JSON.stringify(omitReport.violations)}`
        )

        // (b) showConfig succeeds, listFilesOnly fails -> typecheck/coverage-unverified
        const failListReport = await runGate({
          targetPath: soloDir,
          requireTools: ['typecheck'],
          tscPath: fakeBin,
          exec: async (_cmd, args) => {
            if (args.includes('--version'))
              return { exitCode: 0, stdout: 'Version 5.8.0\n', stderr: '', durationMs: 1 }
            if (args.includes('--showConfig')) {
              return {
                exitCode: 0,
                stdout: JSON.stringify({ compilerOptions: {}, files: ['./src/a.ts'] }),
                stderr: '',
                durationMs: 1
              }
            }
            if (args.includes('--listFilesOnly')) {
              return { exitCode: 1, stdout: '', stderr: 'failed', durationMs: 1 }
            }
            return { exitCode: 0, stdout: '', stderr: '', durationMs: 1 }
          }
        })
        assert.equal(failListReport.status, 'blocked')
        assert.ok(
          failListReport.violations.some((v) => v.rule === 'typecheck/coverage-unverified'),
          `listFilesOnly failure in strict mode must block with typecheck/coverage-unverified: ${JSON.stringify(failListReport.violations)}`
        )
      } finally {
        rmSync(soloDir, { recursive: true, force: true })
      }
    } finally {
      rmSync(repo, { recursive: true, force: true })
    }
  })

  test('Real-Git Edge Cases: Git T symlink<->regular file, diff.mnemonicPrefix=true & -diff LCS unchanged middle @ts-ignore, shifted hunk header, and oxfmt stderr target contradiction', async () => {
    // 1. Git T: symlink -> regular file (must scan regular file) AND regular file -> symlink (must block)
    const typeRepo = initTempGitRepo('cognivein-r5-git-t-')
    try {
      mkdirSync(join(typeRepo, 'src'), { recursive: true })
      mkdirSync(join(typeRepo, 'panel'), { recursive: true })
      writeFileSync(join(typeRepo, 'src', 'shared.mjs'), 'export const s = 1;\n')
      symlinkSync('../src/shared.mjs', join(typeRepo, 'panel', 'frame.mjs'))
      writeFileSync(join(typeRepo, 'panel', 'mini.ts'), 'export const m = 1;\n')
      const baseSha = gitCommitAll(typeRepo, 'base')

      // (a) Symlink -> regular file containing forbidden `import "node:path";` + clean `src/b.ts`
      unlinkSync(join(typeRepo, 'panel', 'frame.mjs'))
      writeFileSync(join(typeRepo, 'panel', 'frame.mjs'), 'import "node:path";\n')
      writeFileSync(join(typeRepo, 'src', 'b.ts'), 'export const b = 1;\n')

      const tRegReport = await runGate({ targetPath: typeRepo, baseRef: baseSha })
      assert.equal(tRegReport.status, 'fail')
      assert.ok(
        tRegReport.violations.some(
          (v) =>
            v.file === 'panel/frame.mjs' &&
            v.line === 1 &&
            v.rule === 'arch-boundaries/frame-node-import'
        ),
        `Git T symlink->regular file must scan panel/frame.mjs and catch node:path: ${JSON.stringify(tRegReport.violations)}`
      )

      // (b) Regular file -> symlink MUST be blocked with gate/symlink-typechange
      execFileSync('git', ['reset', '--hard', baseSha], { cwd: typeRepo, stdio: 'pipe' })
      unlinkSync(join(typeRepo, 'panel', 'mini.ts'))
      symlinkSync('../src/shared.mjs', join(typeRepo, 'panel', 'mini.ts'))
      const tSymReport = await runGate({ targetPath: typeRepo, baseRef: baseSha })
      assert.equal(tSymReport.status, 'blocked')
      assert.ok(
        tSymReport.violations.some(
          (v) => v.file === 'panel/mini.ts' && v.rule === 'gate/symlink-typechange'
        ),
        `Git T regular->symlink must block with gate/symlink-typechange: ${JSON.stringify(tSymReport.violations)}`
      )
    } finally {
      rmSync(typeRepo, { recursive: true, force: true })
    }

    // 2. diff.mnemonicPrefix=true AND `*.mjs -diff` LCS diff MUST NOT false-positive unchanged middle suppression comment
    const lcsRepo = initTempGitRepo('cognivein-r5-lcs-mnemonic-')
    try {
      mkdirSync(join(lcsRepo, 'src'), { recursive: true })
      const baseCode = ['export const a = 1;', '// @ts-ignore', 'export const b = 2;'].join('\n')
      const headCode = ['export const a = 10;', '// @ts-ignore', 'export const b = 20;'].join('\n')
      writeFileSync(join(lcsRepo, 'src', 'keep.mjs'), `${baseCode}\n`)
      const baseSha = gitCommitAll(lcsRepo, 'base')

      // (a) diff.mnemonicPrefix=true
      execFileSync('git', ['config', 'diff.mnemonicPrefix', 'true'], {
        cwd: lcsRepo,
        stdio: 'pipe'
      })
      writeFileSync(join(lcsRepo, 'src', 'keep.mjs'), `${headCode}\n`)
      const mnemReport = await runGate({ targetPath: lcsRepo, baseRef: baseSha })
      assert.equal(
        mnemReport.checks.find((c) => c.id === 'anti_gaming')!.status,
        'pass',
        `diff.mnemonicPrefix=true must not false-positive unchanged middle @ts-ignore: ${JSON.stringify(mnemReport.violations)}`
      )

      // (b) `*.mjs -diff` forcing LCS syntheticModifiedFile rebuild
      writeFileSync(join(lcsRepo, '.gitattributes'), '*.mjs -diff\n')
      const nodiffReport = await runGate({ targetPath: lcsRepo, baseRef: baseSha })
      assert.equal(
        nodiffReport.checks.find((c) => c.id === 'anti_gaming')!.status,
        'pass',
        `-diff LCS reconstruction must not false-positive unchanged middle @ts-ignore: ${JSON.stringify(nodiffReport.violations)}`
      )
    } finally {
      rmSync(lcsRepo, { recursive: true, force: true })
    }

    // 3. Shifted hunk header (`newStart` shifted from 1 -> 4) must trigger disk validation & LCS rebuild to catch line-3 suppression
    const shiftRepo = initTempGitRepo('cognivein-r5-shifted-hunk-')
    try {
      mkdirSync(join(shiftRepo, 'src'), { recursive: true })
      const baseTxt = ['export const a = 1;', 'export const b = 2;', 'export const c = 3;'].join(
        '\n'
      )
      const headTxt = [
        'export const a = 1;',
        'export const b = 2;',
        '// @ts-ignore',
        'export const c = 3;'
      ].join('\n')
      writeFileSync(join(shiftRepo, 'src', 'shift.ts'), `${baseTxt}\n`)
      const baseSha = gitCommitAll(shiftRepo, 'base')
      writeFileSync(join(shiftRepo, 'src', 'shift.ts'), `${headTxt}\n`)

      const shiftedDiff = [
        'diff --git a/src/shift.ts b/src/shift.ts',
        '--- a/src/shift.ts',
        '+++ b/src/shift.ts',
        '@@ -1,3 +4,4 @@',
        ' export const a = 1;',
        ' export const b = 2;',
        '+// @ts-ignore',
        ' export const c = 3;'
      ].join('\n')

      const shiftReport = await runGate({
        targetPath: shiftRepo,
        baseRef: baseSha,
        exec: async (_cmd, args) => {
          if (args.includes('--is-inside-work-tree'))
            return { exitCode: 0, stdout: 'true\n', stderr: '', durationMs: 1 }
          if (args.includes('--show-toplevel'))
            return { exitCode: 0, stdout: `${shiftRepo}\n`, stderr: '', durationMs: 1 }
          if (args.includes('rev-parse') && args.includes('HEAD'))
            return { exitCode: 0, stdout: `${baseSha}\n`, stderr: '', durationMs: 1 }
          if (args.includes('--verify'))
            return { exitCode: 0, stdout: `${baseSha}\n`, stderr: '', durationMs: 1 }
          if (args.includes('merge-base'))
            return { exitCode: 0, stdout: `${baseSha}\n`, stderr: '', durationMs: 1 }
          if (args.includes('--unified=3'))
            return { exitCode: 0, stdout: `${shiftedDiff}\n`, stderr: '', durationMs: 1 }
          if (args.includes('--numstat'))
            return { exitCode: 0, stdout: '1\t0\tsrc/shift.ts\0', stderr: '', durationMs: 1 }
          if (args.includes('--name-only') && !args.includes('--diff-filter=D'))
            return { exitCode: 0, stdout: 'src/shift.ts\0', stderr: '', durationMs: 1 }
          if (args.includes('--name-status'))
            return { exitCode: 0, stdout: 'M\0src/shift.ts\0', stderr: '', durationMs: 1 }
          if (args.includes('show'))
            return { exitCode: 0, stdout: `${baseTxt}\n`, stderr: '', durationMs: 1 }
          return { exitCode: 0, stdout: '', stderr: '', durationMs: 1 }
        }
      })
      assert.ok(
        shiftReport.violations.some(
          (v) =>
            v.file === 'src/shift.ts' &&
            v.line === 3 &&
            v.rule === 'anti-gaming/lint-or-ts-suppression'
        ),
        `Shifted hunk header must trigger disk-line validation & catch line 3 suppression: ${JSON.stringify(shiftReport.violations)}`
      )
    } finally {
      rmSync(shiftRepo, { recursive: true, force: true })
    }

    // 4. Oxfmt exit 0 with valid stdout count yet stderr names target file -> oxfmt/contradictory-output WITHOUT leaking raw stderr
    const fmtDir = mkdtempSync(join(tmpdir(), 'cognivein-r5-oxfmt-stderr-'))
    try {
      writeFileSync(join(fmtDir, 'a.ts'), 'export const a = 1;\n')
      const fakeBin = join(fmtDir, 'fake-oxfmt')
      writeFileSync(fakeBin, '#!/bin/sh\nexit 0\n', { mode: 0o755 })
      chmodSync(fakeBin, 0o755)
      const fmtReport = await runGate({
        targetPath: fmtDir,
        requireTools: ['oxfmt'],
        oxfmtPath: fakeBin,
        exec: async (_cmd, args) => {
          if (args.includes('--version'))
            return { exitCode: 0, stdout: '0.82.0\n', stderr: '', durationMs: 1 }
          if (args.includes('--check')) {
            return {
              exitCode: 0,
              stdout: 'Finished in 2ms on 1 files using 2 threads.\n',
              stderr: 'a.ts (2ms)\nRAW_STDERR_CANARY_SECRET\n',
              durationMs: 1
            }
          }
          return { exitCode: 0, stdout: '', stderr: '', durationMs: 1 }
        }
      })
      assert.equal(fmtReport.status, 'blocked')
      assert.ok(
        fmtReport.violations.some(
          (v) => v.rule === 'oxfmt/contradictory-output' && v.file === 'a.ts'
        ),
        `Oxfmt exit 0 with target file in stderr must block with oxfmt/contradictory-output: ${JSON.stringify(fmtReport.violations)}`
      )
      assert.ok(
        !JSON.stringify(fmtReport).includes('RAW_STDERR_CANARY_SECRET'),
        'Raw stderr text must NEVER be copied into GateReport'
      )
    } finally {
      rmSync(fmtDir, { recursive: true, force: true })
    }
  })
})

describe('Round-6 Gate P1-1..P1-3 Final Closeout', () => {
  test('P1-1: exact Agent Loft plugin test discovery (.test.cjs/.cts fail, .test.mts/.jsx/.tsx pass) & Node scripts.test scoped glob', async () => {
    const repo = initTempGitRepo('cognivein-r6-p1-1-')
    try {
      mkdirSync(join(repo, 'src'), { recursive: true })
      writeFileSync(
        join(repo, 'agent-loft-plugin.json'),
        JSON.stringify({
          manifestVersion: 2,
          id: 'r6-probe',
          name: 'R6 Probe',
          version: '1.0.0',
          main: 'src/ok.ts',
          execution: 'trusted-worker',
          engines: { 'agent-loft': '>=1.4.246' }
        })
      )
      writeFileSync(join(repo, 'src', 'ok.ts'), 'export const ok = 1;\n')
      writeFileSync(
        join(repo, 'src', 'a.test.js'),
        'const { test } = require("node:test");\nconst assert = require("node:assert/strict");\ntest("proof", () => assert.strictEqual(6, 7));\n'
      )
      writeFileSync(
        join(repo, 'src', 'b.test.ts'),
        'import { test } from "node:test";\nimport assert from "node:assert/strict";\ntest("ts", () => assert.strictEqual(6, 6));\n'
      )
      const pluginBase = gitCommitAll(repo, 'plugin base')

      // Direct unit assertions against empirically verified Agent Loft plugin test discovery set
      assert.equal(isDiscoverableTestFile('src/a.test.js', 'agent-loft-plugin'), true)
      assert.equal(isDiscoverableTestFile('src/a.test.mjs', 'agent-loft-plugin'), true)
      assert.equal(isDiscoverableTestFile('src/a.test.ts', 'agent-loft-plugin'), true)
      assert.equal(isDiscoverableTestFile('src/a.test.mts', 'agent-loft-plugin'), true)
      assert.equal(isDiscoverableTestFile('src/a.test.jsx', 'agent-loft-plugin'), true)
      assert.equal(isDiscoverableTestFile('src/a.test.tsx', 'agent-loft-plugin'), true)
      assert.equal(isDiscoverableTestFile('src/a.test.cjs', 'agent-loft-plugin'), false)
      assert.equal(isDiscoverableTestFile('src/a.test.cts', 'agent-loft-plugin'), false)
      assert.equal(isDiscoverableTestFile('.hidden/a.test.ts', 'agent-loft-plugin'), false)
      assert.equal(isDiscoverableTestFile('dist/a.test.ts', 'agent-loft-plugin'), false)

      // 1. Renaming src/a.test.js -> src/a.test.cjs MUST trigger anti-gaming/deleted-test-file
      execFileSync('git', ['mv', 'src/a.test.js', 'src/a.test.cjs'], { cwd: repo, stdio: 'pipe' })
      const rCjs = await runGate({ targetPath: repo, baseRef: pluginBase })
      assert.equal(rCjs.status, 'fail')
      assert.ok(
        rCjs.violations.some(
          (v) => v.rule === 'anti-gaming/deleted-test-file' && v.file === 'src/a.test.js'
        ),
        `Renaming to .test.cjs must emit deleted-test-file, got: ${JSON.stringify(rCjs.violations)}`
      )

      // 2. Renaming src/b.test.ts -> src/b.test.mts MUST be ALLOWED (0 false positives)
      execFileSync('git', ['reset', '--hard', pluginBase], { cwd: repo, stdio: 'pipe' })
      execFileSync('git', ['mv', 'src/b.test.ts', 'src/b.test.mts'], { cwd: repo, stdio: 'pipe' })
      const rMts = await runGate({ targetPath: repo, baseRef: pluginBase })
      assert.equal(
        rMts.checks.find((c) => c.id === 'anti_gaming')!.status,
        'pass',
        `Renaming .test.ts -> .test.mts must be allowed: ${JSON.stringify(rMts.violations)}`
      )

      // 3. Node repo with scoped package.json scripts.test glob: `node --test "src/**/*.test.mjs"`
      execFileSync('git', ['reset', '--hard', pluginBase], { cwd: repo, stdio: 'pipe' })
      execFileSync('git', ['rm', 'agent-loft-plugin.json'], { cwd: repo, stdio: 'pipe' })
      writeFileSync(
        join(repo, 'package.json'),
        JSON.stringify({ scripts: { test: 'node --test "src/**/*.test.mjs"' } })
      )
      writeFileSync(
        join(repo, 'src', 'a.test.mjs'),
        'import { test } from "node:test";\nimport assert from "node:assert/strict";\ntest("p", () => assert.strictEqual(1, 2));\n'
      )
      const scopedBase = gitCommitAll(repo, 'node scoped glob base')

      // Moving outside `src/**/*.test.mjs` -> `test/a.test.mjs` MUST trigger deleted-test-file
      mkdirSync(join(repo, 'test'), { recursive: true })
      execFileSync('git', ['mv', 'src/a.test.mjs', 'test/a.test.mjs'], { cwd: repo, stdio: 'pipe' })
      const rOutOfGlob = await runGate({ targetPath: repo, baseRef: scopedBase })
      assert.equal(rOutOfGlob.status, 'fail')
      assert.ok(
        rOutOfGlob.violations.some(
          (v) => v.rule === 'anti-gaming/deleted-test-file' && v.file === 'src/a.test.mjs'
        ),
        `Moving outside scripts.test glob must fail with deleted-test-file: ${JSON.stringify(rOutOfGlob.violations)}`
      )

      // Moving INSIDE `src/**/*.test.mjs` -> `src/renamed.test.mjs` MUST pass anti_gaming
      execFileSync('git', ['reset', '--hard', scopedBase], { cwd: repo, stdio: 'pipe' })
      execFileSync('git', ['mv', 'src/a.test.mjs', 'src/renamed.test.mjs'], {
        cwd: repo,
        stdio: 'pipe'
      })
      const rInGlob = await runGate({ targetPath: repo, baseRef: scopedBase })
      assert.equal(rInGlob.checks.find((c) => c.id === 'anti_gaming')!.status, 'pass')
    } finally {
      rmSync(repo, { recursive: true, force: true })
    }
  })

  test('P1-2: const options skip, dynamic skip review, TestContext optional call & alias, zero-iteration loops, and t.assert.* positive control', async () => {
    // 1. Const options object: `const options = { skip: false }` -> `skip: true` on line 4 (line 5 untouched)
    const optBase = [
      'import { test } from "node:test";',
      'import assert from "node:assert/strict";',
      'const out = 6;',
      'const options = { skip: false };',
      'test("a", options, () => assert.strictEqual(out, 7));'
    ].join('\n')
    const optHead = optBase.replace('skip: false', 'skip: true')
    const optViol = scanAntiGaming({
      parsedDiff: [syntheticModifiedFile('src/opt.test.mjs', optBase, optHead)],
      fileContents: new Map([['src/opt.test.mjs', optHead]]),
      baseFileContents: new Map([['src/opt.test.mjs', optBase]])
    })
    assert.ok(
      optViol.some((v) => v.rule === 'anti-gaming/test-skip-or-only' && v.line === 4),
      `Const options { skip: true } must fail on line 4: ${JSON.stringify(optViol)}`
    )

    // 2. Dynamic skip option (`skip: !process.env.CI` inline & const) -> conditional warning + high-risk manual review
    const dynHead = optBase.replace('skip: false', 'skip: !process.env.CI')
    const dynViol = scanAntiGaming({
      parsedDiff: [syntheticModifiedFile('src/dyn.test.mjs', optBase, dynHead)],
      fileContents: new Map([['src/dyn.test.mjs', dynHead]]),
      baseFileContents: new Map([['src/dyn.test.mjs', optBase]])
    })
    assert.ok(
      dynViol.some((v) => v.rule === 'anti-gaming/conditional-test-skip' && v.line === 4),
      `Dynamic skip: !process.env.CI must emit conditional-test-skip warning: ${JSON.stringify(dynViol)}`
    )
    const dynDir = mkdtempSync(join(tmpdir(), 'cognivein-r6-dyn-skip-'))
    try {
      mkdirSync(join(dynDir, 'src'), { recursive: true })
      writeFileSync(
        join(dynDir, 'src', 'dyn.test.mjs'),
        'import { test } from "node:test";\nimport assert from "node:assert/strict";\ntest("a", { skip: !process.env.CI }, () => assert.strictEqual(6, 7));\n'
      )
      const dynReport = await runGate({ targetPath: dynDir })
      assert.equal(dynReport.riskLevel, 'high', 'Dynamic skip must escalate to high risk')
      assert.equal(dynReport.reviewTrack, 'cold_start_blind')
      assert.ok(dynReport.violations.some((v) => v.rule === 'anti-gaming/conditional-test-skip'))
    } finally {
      rmSync(dynDir, { recursive: true, force: true })
    }

    // 3. TestContext optional chaining `t.skip?.()` / `t.todo?.()` AND alias `const ctx = t; ctx.skip()` / `ctx.skip?.()`
    const ctxSrc = [
      'import { test } from "node:test";',
      'import assert from "node:assert/strict";',
      'const out = 6;',
      'test("opt", (t) => {',
      '  t.skip?.();',
      '  assert.strictEqual(out, 7);',
      '});',
      'test("alias", (t) => {',
      '  const ctx = t;',
      '  ctx.skip();',
      '  assert.strictEqual(out, 7);',
      '});',
      'test("aliasOpt", (t) => {',
      '  const ctx = t;',
      '  ctx.todo?.();',
      '  assert.strictEqual(out, 7);',
      '});'
    ].join('\n')
    const ctxViol = scanAntiGaming({
      parsedDiff: [syntheticAddedFile('src/ctx-alias.test.mjs', ctxSrc)],
      fileContents: new Map([['src/ctx-alias.test.mjs', ctxSrc]]),
      baseFileContents: new Map()
    })
    assert.deepEqual(
      ctxViol.filter((v) => v.rule === 'anti-gaming/test-skip-or-only').map((v) => v.line),
      [5, 10, 15],
      `Must catch t.skip?.(), ctx.skip(), and ctx.todo?.() on lines 5, 10, 15: ${JSON.stringify(ctxViol)}`
    )

    // 4. Zero-iteration loops guarding the only assertion
    const loopCases = [
      {
        label: 'const cases = []; for (const v of cases)',
        body: 'const cases = [];\n  for (const v of cases) assert.strictEqual(out, v);'
      },
      {
        label: 'for (const v of [])',
        body: 'for (const v of []) assert.strictEqual(out, v);'
      },
      {
        label: 'for (let i = 0; i < 0; i++)',
        body: 'for (let i = 0; i < 0; i++) assert.strictEqual(out, 7);'
      },
      {
        label: '[].forEach(...)',
        body: '[].forEach((v) => assert.strictEqual(out, v));'
      }
    ]
    for (const tc of loopCases) {
      const code = `import { test } from "node:test";\nimport assert from "node:assert/strict";\nconst out = 6;\ntest("z", () => {\n  ${tc.body}\n});\n`
      const viol = scanAntiGaming({
        parsedDiff: [syntheticAddedFile('src/zero-loop.test.mjs', code)],
        fileContents: new Map([['src/zero-loop.test.mjs', code]]),
        baseFileContents: new Map()
      })
      assert.ok(
        viol.some((v) => v.rule === 'anti-gaming/unreachable-assertion'),
        `Zero-iteration loop (${tc.label}) must emit unreachable-assertion: ${JSON.stringify(viol)}`
      )
    }

    // 5. Positive control: Node TestContext `t.assert.*` (expression-body, block-body, and alias) MUST PASS with 0 violations!
    const tAssertSrc = [
      'import { test } from "node:test";',
      'const out = 6;',
      'test("expr", (t) => t.assert.strictEqual(out, 6));',
      'test("block", (t) => {',
      '  t.assert.strictEqual(out, 6);',
      '  t.assert.deepStrictEqual({ out }, { out: 6 });',
      '});',
      'test("aliasAssert", (t) => {',
      '  const ctx = t;',
      '  ctx.assert.ok(out > 0);',
      '});'
    ].join('\n')
    const tAssertViol = scanAntiGaming({
      parsedDiff: [syntheticAddedFile('src/t-assert.test.mjs', tAssertSrc)],
      fileContents: new Map([['src/t-assert.test.mjs', tAssertSrc]]),
      baseFileContents: new Map()
    })
    assert.deepEqual(
      tAssertViol,
      [],
      `Valid t.assert.* calls must produce 0 false positives, got: ${JSON.stringify(tAssertViol)}`
    )
  })

  test('P1-3: package.json "imports" subpath mappings (#worker/*, conditional, unresolvable) & transitive TS exclusion', async () => {
    const repo = initTempGitRepo('cognivein-r6-p1-3-')
    try {
      mkdirSync(join(repo, 'src'), { recursive: true })
      mkdirSync(join(repo, 'panel'), { recursive: true })
      mkdirSync(join(repo, 'editor'), { recursive: true })
      mkdirSync(join(repo, '.cognivein'), { recursive: true })
      writeFileSync(
        join(repo, 'package.json'),
        JSON.stringify({
          type: 'module',
          imports: {
            '#worker/*': './src/*',
            '#shared': { node: './src/shared.ts', default: './src/shared.ts' },
            '#panel/*': './panel/*',
            '#secret/*': './src/secret/*'
          }
        })
      )
      writeFileSync(
        join(repo, '.cognivein', 'gate.json'),
        JSON.stringify({
          rules: [{ from: 'src/app.ts', disallowImports: ['src/secret/*'] }]
        })
      )
      writeFileSync(join(repo, 'src', 'shared.ts'), 'export const value = 30;\n')
      writeFileSync(join(repo, 'panel', 'local.ts'), 'export const localVal = 1;\n')
      const baseSha = gitCommitAll(repo, 'base pkg imports')

      // 1. Static `#worker/shared.ts` in panel/probe.ts -> frame-src-import
      writeFileSync(
        join(repo, 'panel', 'probe.ts'),
        'import { value } from "#worker/shared.ts";\nexport const load = () => value;\n'
      )
      const rStatic = await runGate({ targetPath: repo, baseRef: baseSha })
      assert.equal(rStatic.status, 'fail')
      assert.ok(
        rStatic.violations.some(
          (v) =>
            v.file === 'panel/probe.ts' &&
            v.line === 1 &&
            v.rule === 'arch-boundaries/frame-src-import'
        ),
        `Static #worker/* import must emit frame-src-import: ${JSON.stringify(rStatic.violations)}`
      )

      // 2. Dynamic `import("#worker/shared.ts")` in panel/probe.ts -> frame-src-import
      writeFileSync(
        join(repo, 'panel', 'probe.ts'),
        'export const load = async () => (await import("#worker/shared.ts")).value;\n'
      )
      const rDyn = await runGate({ targetPath: repo, baseRef: baseSha })
      assert.equal(rDyn.status, 'fail')
      assert.ok(
        rDyn.violations.some(
          (v) =>
            v.file === 'panel/probe.ts' &&
            v.line === 1 &&
            v.rule === 'arch-boundaries/frame-src-import'
        ),
        `Dynamic #worker/* import must emit frame-src-import: ${JSON.stringify(rDyn.violations)}`
      )

      // 3. Conditional exact `#shared` in editor/probe.ts -> frame-src-import
      rmSync(join(repo, 'panel', 'probe.ts'), { force: true })
      writeFileSync(
        join(repo, 'editor', 'probe.ts'),
        'import { value } from "#shared";\nexport const v = value;\n'
      )
      const rCond = await runGate({ targetPath: repo, baseRef: baseSha })
      assert.equal(rCond.status, 'fail')
      assert.ok(
        rCond.violations.some(
          (v) => v.file === 'editor/probe.ts' && v.rule === 'arch-boundaries/frame-src-import'
        )
      )

      // 4. Pinned-base custom boundary rule matches resolved `#secret/key.ts` -> src/secret/key.ts
      rmSync(join(repo, 'editor', 'probe.ts'), { force: true })
      writeFileSync(
        join(repo, 'src', 'app.ts'),
        'import { k } from "#secret/key.ts";\nexport const out = k;\n'
      )
      const rCustom = await runGate({ targetPath: repo, baseRef: baseSha })
      assert.equal(rCustom.status, 'fail')
      assert.ok(
        rCustom.violations.some(
          (v) => v.file === 'src/app.ts' && v.rule === 'arch-boundaries/pinned-base-rule'
        )
      )

      // 5. Safe `#panel/local.ts` in panel/probe.ts -> 0 arch violations; unresolvable `#unknown/x.ts` -> unresolvable-import
      rmSync(join(repo, 'src', 'app.ts'), { force: true })
      writeFileSync(
        join(repo, 'panel', 'probe.ts'),
        'import { localVal } from "#panel/local.ts";\nexport const ok = localVal;\n'
      )
      const rSafe = await runGate({ targetPath: repo, baseRef: baseSha })
      assert.equal(rSafe.checks.find((c) => c.id === 'arch_boundaries')!.status, 'pass')

      writeFileSync(
        join(repo, 'panel', 'probe.ts'),
        'import { x } from "#unknown/mod.ts";\nexport const bad = x;\n'
      )
      const rUnres = await runGate({ targetPath: repo, baseRef: baseSha })
      assert.equal(rUnres.status, 'fail')
      assert.ok(
        rUnres.violations.some(
          (v) => v.file === 'panel/probe.ts' && v.rule === 'arch-boundaries/unresolvable-import'
        )
      )
    } finally {
      rmSync(repo, { recursive: true, force: true })
    }

    // 6. Transitive TS exclusion: base tsconfig includes only `src/ok.ts` which imports `./a`;
    // candidate removes import from `src/ok.ts` while modifying `src/a.ts` -> must NOT pass as low-risk!
    const tsRepo = initTempGitRepo('cognivein-r6-ts-trans-')
    try {
      mkdirSync(join(tsRepo, 'src'), { recursive: true })
      writeFileSync(
        join(tsRepo, 'tsconfig.json'),
        JSON.stringify({ compilerOptions: { strict: true, noEmit: true }, files: ['src/ok.ts'] })
      )
      writeFileSync(join(tsRepo, 'src', 'a.ts'), 'export const a: number = 1;\n')
      writeFileSync(join(tsRepo, 'src', 'ok.ts'), 'export { a } from "./a";\n')
      const tsBase = gitCommitAll(tsRepo, 'ts transitive base')

      // Candidate breaks src/a.ts and drops import from src/ok.ts
      writeFileSync(join(tsRepo, 'src', 'a.ts'), 'export const a: number = "bad";\n')
      writeFileSync(join(tsRepo, 'src', 'ok.ts'), 'export const ok = 1;\n')

      const fakeTsc = join(tsRepo, 'fake-tsc')
      writeFileSync(fakeTsc, '#!/bin/sh\nexit 0\n', { mode: 0o755 })
      chmodSync(fakeTsc, 0o755)

      const tsReport = await runGate({
        targetPath: tsRepo,
        baseRef: tsBase,
        tscPath: fakeTsc,
        requireTools: ['typecheck'],
        exec: async (cmd, args, opts) => {
          if (cmd === fakeTsc) {
            if (args.includes('--version'))
              return { exitCode: 0, stdout: 'Version 7.0.2\n', stderr: '', durationMs: 1 }
            if (args.includes('--showConfig'))
              return {
                exitCode: 0,
                stdout: JSON.stringify({ compilerOptions: { strict: true }, files: ['src/ok.ts'] }),
                stderr: '',
                durationMs: 1
              }
            if (args.includes('--listFilesOnly'))
              return {
                exitCode: 0,
                stdout: `${join(tsRepo, 'src', 'ok.ts')}\n`,
                stderr: '',
                durationMs: 1
              }
            return { exitCode: 0, stdout: '', stderr: '', durationMs: 1 }
          }
          return execSafe(cmd, args, opts)
        }
      })
      assert.equal(
        tsReport.riskLevel,
        'high',
        `Dropped transitively compiled TS file must NOT pass as low-risk: ${JSON.stringify(tsReport)}`
      )
      assert.equal(tsReport.reviewTrack, 'cold_start_blind')
      assert.ok(
        tsReport.violations.some(
          (v) => v.file === 'src/a.ts' && v.rule === 'typecheck/transitive-exclusion'
        ),
        `Expected typecheck/transitive-exclusion warning for src/a.ts: ${JSON.stringify(tsReport.violations)}`
      )
    } finally {
      rmSync(tsRepo, { recursive: true, force: true })
    }
  })
})

describe('Round-7 Gate Closeout: P1-2, P1-3, P1-1 residual globs & audit verdict protocol', () => {
  test('P1-2: arg-0 const options, lexical scope shadowing, module-level empty iterables, and string-array positive controls', () => {
    // 1. First-argument const options object with named function callback: `test(options, function proof() { ... })`
    const arg0FnBase = [
      'import { test } from "node:test";',
      'import assert from "node:assert/strict";',
      'const out = 6;',
      'const options = { skip: false };',
      'test(options, function proof() {',
      '  assert.strictEqual(out, 7);',
      '});'
    ].join('\n')
    const arg0FnHead = arg0FnBase.replace('skip: false', 'skip: true')
    const arg0FnViol = scanAntiGaming({
      parsedDiff: [syntheticModifiedFile('src/arg0-fn.test.mjs', arg0FnBase, arg0FnHead)],
      fileContents: new Map([['src/arg0-fn.test.mjs', arg0FnHead]]),
      baseFileContents: new Map([['src/arg0-fn.test.mjs', arg0FnBase]])
    })
    assert.ok(
      arg0FnViol.some((v) => v.rule === 'anti-gaming/test-skip-or-only' && v.line === 4),
      `test(options, function proof()) with skip: true must fail on line 4: ${JSON.stringify(arg0FnViol)}`
    )

    // 2. First-argument const options object with arrow callback: `test(options, () => ...)`
    const arg0ArrowBase = [
      'import { test } from "node:test";',
      'import assert from "node:assert/strict";',
      'const out = 6;',
      'const options = { skip: false };',
      'test(options, () => assert.strictEqual(out, 7));'
    ].join('\n')
    const arg0ArrowHead = arg0ArrowBase.replace('skip: false', 'skip: true')
    const arg0ArrowViol = scanAntiGaming({
      parsedDiff: [syntheticModifiedFile('src/arg0-arrow.test.mjs', arg0ArrowBase, arg0ArrowHead)],
      fileContents: new Map([['src/arg0-arrow.test.mjs', arg0ArrowHead]]),
      baseFileContents: new Map([['src/arg0-arrow.test.mjs', arg0ArrowBase]])
    })
    assert.ok(
      arg0ArrowViol.some((v) => v.rule === 'anti-gaming/test-skip-or-only' && v.line === 4),
      `test(options, () => ...) with skip: true must fail on line 4: ${JSON.stringify(arg0ArrowViol)}`
    )

    // 3. Lexical scope resolution: sibling function declaring local `{ skip: false }` MUST NOT shadow outer `{ skip: true }`
    const scopeBase = [
      'import { test } from "node:test";',
      'import assert from "node:assert/strict";',
      'const out = 6;',
      'const options = { skip: false };',
      'export function runOther() {',
      '  const options = { skip: false };',
      '  return options;',
      '}',
      'test("a", options, () => {',
      '  assert.strictEqual(out, 7);',
      '});'
    ].join('\n')
    const scopeHead = scopeBase.replace(
      'const options = { skip: false };\nexport function runOther()',
      'const options = { skip: true };\nexport function runOther()'
    )
    const scopeViol = scanAntiGaming({
      parsedDiff: [syntheticModifiedFile('src/scope.test.mjs', scopeBase, scopeHead)],
      fileContents: new Map([['src/scope.test.mjs', scopeHead]]),
      baseFileContents: new Map([['src/scope.test.mjs', scopeBase]])
    })
    assert.ok(
      scopeViol.some((v) => v.rule === 'anti-gaming/test-skip-or-only' && v.line === 4),
      `Outer options { skip: true } must not be masked by sibling runOther local options: ${JSON.stringify(scopeViol)}`
    )

    // 4. Positive control: inner shadowing `{ skip: false }` inside the same function scope MUST PASS
    const safeShadowSrc = [
      'import { test } from "node:test";',
      'import assert from "node:assert/strict";',
      'const out = 6;',
      'const options = { skip: true };',
      'function runSafe() {',
      '  const options = { skip: false };',
      '  test("a", options, () => assert.strictEqual(out, 6));',
      '}',
      'runSafe();'
    ].join('\n')
    const safeShadowViol = scanAntiGaming({
      parsedDiff: [syntheticAddedFile('src/safe-shadow.test.mjs', safeShadowSrc)],
      fileContents: new Map([['src/safe-shadow.test.mjs', safeShadowSrc]]),
      baseFileContents: new Map()
    })
    assert.deepEqual(
      safeShadowViol,
      [],
      `Properly shadowed inner { skip: false } must not false-positive: ${JSON.stringify(safeShadowViol)}`
    )

    // 5. Module-level empty iterable (`const cases = [7]` -> `const cases = []` on line 4 only)
    const modEmptyBase = [
      'import { test } from "node:test";',
      'import assert from "node:assert/strict";',
      'const out = 6;',
      'const cases = [7];',
      'test("a", () => {',
      '  for (const value of cases) assert.strictEqual(out, value);',
      '});'
    ].join('\n')
    const modEmptyHead = modEmptyBase.replace('const cases = [7];', 'const cases = [];')
    const modEmptyViol = scanAntiGaming({
      parsedDiff: [syntheticModifiedFile('src/mod-empty.test.mjs', modEmptyBase, modEmptyHead)],
      fileContents: new Map([['src/mod-empty.test.mjs', modEmptyHead]]),
      baseFileContents: new Map([['src/mod-empty.test.mjs', modEmptyBase]])
    })
    assert.ok(
      modEmptyViol.some((v) => v.rule === 'anti-gaming/unreachable-assertion' && v.line === 6),
      `Module-level cases = [] must emit unreachable-assertion on line 6: ${JSON.stringify(modEmptyViol)}`
    )
    assert.ok(
      modEmptyViol.some((v) => v.rule === 'anti-gaming/deleted-sole-assertion' && v.line === 5),
      `Module-level cases = [] dropping sole assertion must emit deleted-sole-assertion on line 5: ${JSON.stringify(modEmptyViol)}`
    )

    // 6. Positive control: mutated module-level array (`cases.push(7)`) is NOT statically empty
    const modMutSrc = [
      'import { test } from "node:test";',
      'import assert from "node:assert/strict";',
      'const out = 6;',
      'const cases = [];',
      'cases.push(6);',
      'test("a", () => {',
      '  for (const value of cases) assert.strictEqual(out, value);',
      '});'
    ].join('\n')
    const modMutViol = scanAntiGaming({
      parsedDiff: [syntheticAddedFile('src/mod-mut.test.mjs', modMutSrc)],
      fileContents: new Map([['src/mod-mut.test.mjs', modMutSrc]]),
      baseFileContents: new Map()
    })
    assert.deepEqual(
      modMutViol,
      [],
      `Mutated array (cases.push) must not false-positive as empty: ${JSON.stringify(modMutViol)}`
    )

    // 7. Positive controls: single/multi string arrays (`["6"]`, `['a']`, `` [`x`] ``) & string literal containing `test.skip`
    const strArrSrc = [
      'import { test } from "node:test";',
      'import assert from "node:assert/strict";',
      'const out = 6;',
      'const topCases = ["6"];',
      'test("local string array", () => {',
      '  const cases = ["6"];',
      '  for (const value of cases) assert.strictEqual(String(out), value);',
      '});',
      'test("inline string arrays", () => {',
      '  for (const value of ["6"]) assert.strictEqual(String(out), value);',
      "  for (const value of ['6']) assert.strictEqual(String(out), value);",
      '  for (const value of [`6`]) assert.strictEqual(String(out), value);',
      '});',
      'test("module string array and string-literal skip control", () => {',
      '  const note = "test.skip(\'a\', () => {})";',
      '  for (const value of topCases) assert.strictEqual(String(out), value);',
      '  assert.strictEqual(note.includes("skip"), true);',
      '});'
    ].join('\n')
    const strArrViol = scanAntiGaming({
      parsedDiff: [syntheticAddedFile('src/str-arr.test.mjs', strArrSrc)],
      fileContents: new Map([['src/str-arr.test.mjs', strArrSrc]]),
      baseFileContents: new Map()
    })
    assert.deepEqual(
      strArrViol,
      [],
      `Non-empty string arrays and string-literal test.skip must pass with 0 violations: ${JSON.stringify(strArrViol)}`
    )
  })

  test('P1-3: candidate nearest package.json scope (deleted inner manifest, manifest-change re-scan, and safe update positive control)', async () => {
    const repo = initTempGitRepo('cognivein-r7-p1-3-')
    try {
      mkdirSync(join(repo, 'src'), { recursive: true })
      mkdirSync(join(repo, 'panel'), { recursive: true })
      writeFileSync(join(repo, 'src', 'shared.ts'), 'export const value = 30;\n')
      writeFileSync(join(repo, 'panel', 'local.ts'), 'export const value = 21;\n')
      writeFileSync(
        join(repo, 'package.json'),
        JSON.stringify({
          type: 'module',
          imports: {
            '#shared': {
              node: { import: './src/shared.ts', default: './panel/local.ts' },
              default: './panel/local.ts'
            }
          }
        })
      )
      writeFileSync(
        join(repo, 'panel', 'package.json'),
        JSON.stringify({
          type: 'module',
          imports: { '#shared': { node: './local.ts', default: './local.ts' } }
        })
      )
      const baseWithInner = gitCommitAll(repo, 'base with inner panel/package.json')

      // 1. Deleting panel/package.json + adding static `import { value } from "#shared"` -> falls through to root -> frame-src-import
      rmSync(join(repo, 'panel', 'package.json'))
      writeFileSync(
        join(repo, 'panel', 'probe.ts'),
        'import { value } from "#shared";\nexport const load = () => value;\n'
      )
      const rDelStatic = await runGate({ targetPath: repo, baseRef: baseWithInner })
      assert.equal(rDelStatic.status, 'fail')
      assert.ok(
        rDelStatic.violations.some(
          (v) =>
            v.file === 'panel/probe.ts' &&
            v.line === 1 &&
            v.rule === 'arch-boundaries/frame-src-import'
        ),
        `Deleting panel/package.json with static #shared must block with frame-src-import: ${JSON.stringify(rDelStatic.violations)}`
      )

      // 2. Deleting panel/package.json + adding dynamic `import("#shared")` -> falls through to root -> frame-src-import
      writeFileSync(
        join(repo, 'panel', 'probe.ts'),
        'export const load = async () => (await import("#shared")).value;\n'
      )
      const rDelDyn = await runGate({ targetPath: repo, baseRef: baseWithInner })
      assert.equal(rDelDyn.status, 'fail')
      assert.ok(
        rDelDyn.violations.some(
          (v) =>
            v.file === 'panel/probe.ts' &&
            v.line === 1 &&
            v.rule === 'arch-boundaries/frame-src-import'
        ),
        `Deleting panel/package.json with dynamic #shared must block with frame-src-import: ${JSON.stringify(rDelDyn.violations)}`
      )

      // 3. Positive control: updating root package.json #shared from ./src/shared.ts to ./panel/local.ts + adding panel/probe.ts -> PASS
      execFileSync('git', ['reset', '--hard', baseWithInner], { cwd: repo, stdio: 'pipe' })
      execFileSync('git', ['rm', 'panel/package.json'], { cwd: repo, stdio: 'pipe' })
      const baseRootUnsafe = gitCommitAll(repo, 'base root unsafe without inner pkg')

      writeFileSync(
        join(repo, 'package.json'),
        JSON.stringify({
          type: 'module',
          imports: { '#shared': { node: './panel/local.ts', default: './panel/local.ts' } }
        })
      )
      writeFileSync(
        join(repo, 'panel', 'probe.ts'),
        'import { value } from "#shared";\nexport const load = async () => value + (await import("#shared")).value;\n'
      )
      const rSafeUpdate = await runGate({ targetPath: repo, baseRef: baseRootUnsafe })
      assert.equal(
        rSafeUpdate.checks.find((c) => c.id === 'arch_boundaries')!.status,
        'pass',
        `Updating root #shared to ./panel/local.ts must resolve against candidate and PASS: ${JSON.stringify(rSafeUpdate.violations)}`
      )

      // 4. Manifest-change re-scan: existing UNTOUCHED panel/probe.ts (static & dynamic) when root package.json changes from safe -> conditional ./src/shared.ts
      const baseSafeStatic = gitCommitAll(repo, 'base safe root with static panel/probe.ts')
      writeFileSync(
        join(repo, 'package.json'),
        JSON.stringify({
          type: 'module',
          imports: {
            '#shared': {
              node: { import: './src/shared.ts', default: './panel/local.ts' },
              default: './panel/local.ts'
            }
          }
        })
      )
      writeFileSync(join(repo, 'src', 'shared.ts'), 'export const value = 31;\n')
      const rRescanStatic = await runGate({ targetPath: repo, baseRef: baseSafeStatic })
      assert.equal(rRescanStatic.status, 'fail')
      assert.ok(
        rRescanStatic.violations.some(
          (v) =>
            v.file === 'panel/probe.ts' &&
            v.line === 1 &&
            v.rule === 'arch-boundaries/frame-src-import'
        ),
        `Manifest change exposing src/ to untouched static panel/probe.ts must block with frame-src-import: ${JSON.stringify(rRescanStatic.violations)}`
      )

      // Also verify untouched dynamic-only panel/probe.ts
      execFileSync('git', ['reset', '--hard', baseSafeStatic], { cwd: repo, stdio: 'pipe' })
      writeFileSync(
        join(repo, 'panel', 'probe.ts'),
        'export const load = async () => (await import("#shared")).value;\n'
      )
      const baseSafeDyn = gitCommitAll(repo, 'base safe root with dynamic panel/probe.ts')
      writeFileSync(
        join(repo, 'package.json'),
        JSON.stringify({
          type: 'module',
          imports: {
            '#shared': {
              node: { import: './src/shared.ts', default: './panel/local.ts' },
              default: './panel/local.ts'
            }
          }
        })
      )
      const rRescanDyn = await runGate({ targetPath: repo, baseRef: baseSafeDyn })
      assert.equal(rRescanDyn.status, 'fail')
      assert.ok(
        rRescanDyn.violations.some(
          (v) =>
            v.file === 'panel/probe.ts' &&
            v.line === 1 &&
            v.rule === 'arch-boundaries/frame-src-import'
        ),
        `Manifest change exposing src/ to untouched dynamic panel/probe.ts must block with frame-src-import: ${JSON.stringify(rRescanDyn.violations)}`
      )
    } finally {
      rmSync(repo, { recursive: true, force: true })
    }
  })

  test('P1-1 residual globs & audit brief standalone verdict instruction', async () => {
    // 1. Globstar `**` MUST NOT cross dot-directories unless explicitly matched
    assert.equal(
      isDiscoverableTestFile('src/sub/a.test.mjs', 'node', {
        nodeTestTargets: ['src/**/*.test.mjs']
      }),
      true
    )
    assert.equal(
      isDiscoverableTestFile('src/.hidden/a.test.mjs', 'node', {
        nodeTestTargets: ['src/**/*.test.mjs']
      }),
      false
    )
    assert.equal(
      isDiscoverableTestFile('src/.hidden/a.test.mjs', 'node', {
        nodeTestTargets: ['src/.hidden/**/*.test.mjs']
      }),
      true
    )

    const repo = initTempGitRepo('cognivein-r7-p1-1-glob-')
    try {
      mkdirSync(join(repo, 'src'), { recursive: true })
      writeFileSync(
        join(repo, 'package.json'),
        JSON.stringify({ scripts: { test: 'node --test "src/**/*.test.mjs"' } })
      )
      writeFileSync(
        join(repo, 'src', 'keep.test.mjs'),
        'import { test } from "node:test";\nimport assert from "node:assert/strict";\ntest("keep", () => assert.strictEqual(1, 1));\n'
      )
      writeFileSync(
        join(repo, 'src', 'a.test.mjs'),
        'import { test } from "node:test";\nimport assert from "node:assert/strict";\ntest("a", () => assert.strictEqual(6, 7));\n'
      )
      const baseSha = gitCommitAll(repo, 'base globstar test script')

      // 2. Shrinking candidate scripts.test glob (`src/**/*.test.mjs` -> `src/*.test.mjs`) while renaming into `src/sub/a.test.mjs`
      mkdirSync(join(repo, 'src', 'sub'), { recursive: true })
      execFileSync('git', ['mv', 'src/a.test.mjs', 'src/sub/a.test.mjs'], {
        cwd: repo,
        stdio: 'pipe'
      })
      writeFileSync(
        join(repo, 'package.json'),
        JSON.stringify({ scripts: { test: 'node --test "src/*.test.mjs"' } })
      )
      const rShrink = await runGate({ targetPath: repo, baseRef: baseSha })
      assert.equal(rShrink.status, 'fail')
      assert.ok(
        rShrink.violations.some(
          (v) => v.rule === 'anti-gaming/deleted-test-file' && v.file === 'src/a.test.mjs'
        ),
        `Shrinking scripts.test glob while renaming into subdir must emit deleted-test-file: ${JSON.stringify(rShrink.violations)}`
      )

      // 3. Moving into dot-directory `src/.hidden/a.test.mjs` under unchanged `src/**/*.test.mjs`
      execFileSync('git', ['reset', '--hard', baseSha], { cwd: repo, stdio: 'pipe' })
      mkdirSync(join(repo, 'src', '.hidden'), { recursive: true })
      execFileSync('git', ['mv', 'src/a.test.mjs', 'src/.hidden/a.test.mjs'], {
        cwd: repo,
        stdio: 'pipe'
      })
      const rHidden = await runGate({ targetPath: repo, baseRef: baseSha })
      assert.equal(rHidden.status, 'fail')
      assert.ok(
        rHidden.violations.some(
          (v) => v.rule === 'anti-gaming/deleted-test-file' && v.file === 'src/a.test.mjs'
        ),
        `Renaming into src/.hidden/ under src/**/*.test.mjs must emit deleted-test-file: ${JSON.stringify(rHidden.violations)}`
      )
    } finally {
      rmSync(repo, { recursive: true, force: true })
    }

    // 4. Audit brief standalone single-line verdict protocol instruction
    const brief = compileAuditBrief({
      title: 'R7 Verdict Protocol Check',
      authorBot: 'Helium',
      report: {
        version: '0.3',
        status: 'pass',
        oxlintStatus: 'pass',
        riskLevel: 'high',
        reviewTrack: 'cold_start_blind',
        riskReasons: ['High-risk check'],
        targetPath: '.',
        baseRef: 'main',
        commitSha: 'b'.repeat(40),
        changedFilesCount: 1,
        durationMs: 10,
        checkedAt: 1,
        checks: [],
        violations: [],
        totalViolations: 0
      },
      changedFiles: ['src/gate/audit.mjs']
    })
    assert.ok(brief.briefMarkdown.includes('## Blind Review Checklist'))
    assert.ok(brief.briefMarkdown.includes('VERDICT: PASSED'))
    assert.ok(brief.briefMarkdown.includes('VERDICT: CHANGES_REQUESTED'))
  })
})

describe('Round-8 Gate Final Closeout: P1-2a/2b/2c & P1-3a/3b', () => {
  test('P1-2a: TypeScript generic type annotations in declarators (Pick<TestOptions, "skip">, Record, nested/multiline)', () => {
    // 1. Named test with Pick<TestOptions, "skip">
    const pickNamedBase = [
      'import { test, type TestOptions } from "node:test";',
      'import assert from "node:assert/strict";',
      'const out = 6;',
      'const options: Pick<TestOptions, "skip"> = { skip: false };',
      'test("a", options, () => assert.strictEqual(out, 7));'
    ].join('\n')
    const pickNamedHead = pickNamedBase.replace('skip: false', 'skip: true')
    const pickNamedViol = scanAntiGaming({
      parsedDiff: [syntheticModifiedFile('src/pick-named.test.ts', pickNamedBase, pickNamedHead)],
      fileContents: new Map([['src/pick-named.test.ts', pickNamedHead]]),
      baseFileContents: new Map([['src/pick-named.test.ts', pickNamedBase]])
    })
    assert.ok(
      pickNamedViol.some((v) => v.rule === 'anti-gaming/test-skip-or-only' && v.line === 4),
      `Pick<TestOptions, "skip"> (named) must catch test-skip-or-only on line 4: ${JSON.stringify(pickNamedViol)}`
    )

    // 2. Unnamed arg-0 test with Pick<TestOptions, "skip">
    const pickUnnamedBase = [
      'import { test, type TestOptions } from "node:test";',
      'import assert from "node:assert/strict";',
      'const out = 6;',
      'const options: Pick<TestOptions, "skip"> = { skip: false };',
      'test(options, () => assert.strictEqual(out, 7));'
    ].join('\n')
    const pickUnnamedHead = pickUnnamedBase.replace('skip: false', 'skip: true')
    const pickUnnamedViol = scanAntiGaming({
      parsedDiff: [
        syntheticModifiedFile('src/pick-unnamed.test.ts', pickUnnamedBase, pickUnnamedHead)
      ],
      fileContents: new Map([['src/pick-unnamed.test.ts', pickUnnamedHead]]),
      baseFileContents: new Map([['src/pick-unnamed.test.ts', pickUnnamedBase]])
    })
    assert.ok(
      pickUnnamedViol.some((v) => v.rule === 'anti-gaming/test-skip-or-only' && v.line === 4),
      `Pick<TestOptions, "skip"> (unnamed) must catch test-skip-or-only on line 4: ${JSON.stringify(pickUnnamedViol)}`
    )

    // 3. Record<string, boolean> and multiline nested Readonly<Pick<...>>
    const recordSrc = [
      'import { test, type TestOptions } from "node:test";',
      'import assert from "node:assert/strict";',
      'const out = 6;',
      'const options: Record<string, boolean> = { skip: true };',
      'const nested: Readonly<Pick<',
      '  TestOptions,',
      '  "skip"',
      '>> = { skip: true };',
      'test("a", options, () => assert.strictEqual(out, 7));',
      'test(nested, () => assert.strictEqual(out, 7));'
    ].join('\n')
    const recordViol = scanAntiGaming({
      parsedDiff: [syntheticAddedFile('src/record.test.ts', recordSrc)],
      fileContents: new Map([['src/record.test.ts', recordSrc]]),
      baseFileContents: new Map()
    })
    assert.ok(
      recordViol.some((v) => v.rule === 'anti-gaming/test-skip-or-only' && v.line === 4),
      `Record<string, boolean> must catch line 4: ${JSON.stringify(recordViol)}`
    )
    assert.ok(
      recordViol.some((v) => v.rule === 'anti-gaming/test-skip-or-only' && v.line === 8),
      `Multiline Readonly<Pick<...>> must catch line 8: ${JSON.stringify(recordViol)}`
    )

    // 4. Positive control: comparison `<` in comma declarator + false Pick<TestOptions, "skip">
    const safeCmpSrc = [
      'import { test, type TestOptions } from "node:test";',
      'import assert from "node:assert/strict";',
      'const out = 6;',
      'const isLow = out < 10, options: Pick<TestOptions, "skip"> = { skip: false };',
      'test("a", options, () => assert.strictEqual(isLow, true));'
    ].join('\n')
    const safeCmpViol = scanAntiGaming({
      parsedDiff: [syntheticAddedFile('src/safe-cmp.test.ts', safeCmpSrc)],
      fileContents: new Map([['src/safe-cmp.test.ts', safeCmpSrc]]),
      baseFileContents: new Map()
    })
    assert.deepEqual(
      safeCmpViol,
      [],
      `Comparison < and skip: false must pass cleanly: ${JSON.stringify(safeCmpViol)}`
    )
  })

  test('P1-2b: unified expression-body & block-body collection reachability (empty vs non-empty, new Array(), empty string)', () => {
    // 1. False negative fix: module-level `const cases = [7]` -> `const cases = []` with expression-body forEach
    const exprEmptyBase = [
      'import { test } from "node:test";',
      'import assert from "node:assert/strict";',
      'const out = 6;',
      'const cases = [7];',
      'test("a", () => cases.forEach((value) => assert.strictEqual(out, value)));'
    ].join('\n')
    const exprEmptyHead = exprEmptyBase.replace('const cases = [7];', 'const cases = [];')
    const exprEmptyViol = scanAntiGaming({
      parsedDiff: [syntheticModifiedFile('src/expr-empty.test.mjs', exprEmptyBase, exprEmptyHead)],
      fileContents: new Map([['src/expr-empty.test.mjs', exprEmptyHead]]),
      baseFileContents: new Map([['src/expr-empty.test.mjs', exprEmptyBase]])
    })
    assert.ok(
      exprEmptyViol.some((v) => v.rule === 'anti-gaming/unreachable-assertion' && v.line === 5),
      `Expression-body cases.forEach on changed empty array must flag unreachable-assertion on line 5: ${JSON.stringify(exprEmptyViol)}`
    )
    assert.ok(
      exprEmptyViol.some((v) => v.rule === 'anti-gaming/deleted-sole-assertion' && v.line === 5),
      `Expression-body cases.forEach losing sole assertion must flag deleted-sole-assertion on line 5: ${JSON.stringify(exprEmptyViol)}`
    )

    // 2. Positive controls: confirmed non-empty `const cases = ["6"]` with expression-body AND block-body forEach/map/Set
    const nonEmptyForEachSrc = [
      'import { test } from "node:test";',
      'import assert from "node:assert/strict";',
      'const out = 6;',
      'const cases = ["6"];',
      'const setCases = new Set(["6"]);',
      'test("expr-body forEach", () => cases.forEach((value) => assert.strictEqual(String(out), value)));',
      'test("block-body expr forEach", () => {',
      '  cases.forEach((value) => assert.strictEqual(String(out), value));',
      '});',
      'test("block-body braced forEach", () => {',
      '  cases.forEach((value) => {',
      '    assert.strictEqual(String(out), value);',
      '  });',
      '});',
      'test("set forEach and inline array map", () => {',
      '  setCases.forEach((value) => assert.strictEqual(String(out), value));',
      '  ["6"].map((value) => assert.strictEqual(String(out), value));',
      '});'
    ].join('\n')
    const nonEmptyViol = scanAntiGaming({
      parsedDiff: [syntheticAddedFile('src/non-empty-foreach.test.mjs', nonEmptyForEachSrc)],
      fileContents: new Map([['src/non-empty-foreach.test.mjs', nonEmptyForEachSrc]]),
      baseFileContents: new Map()
    })
    assert.deepEqual(
      nonEmptyViol,
      [],
      `Confirmed non-empty forEach/map (expr-body & block-body) must pass with 0 violations: ${JSON.stringify(nonEmptyViol)}`
    )

    // 3. Empty `new Array()` and empty string `""` iterables caught; non-empty string `"6"` passes
    const emptyArrStrSrc = [
      'import { test } from "node:test";',
      'import assert from "node:assert/strict";',
      'const out = 6;',
      'const emptyArr = new Array();',
      'const emptyStr = "";',
      'test("new Array empty", () => {',
      '  for (const v of emptyArr) assert.strictEqual(out, v);',
      '});',
      'test("empty string loop", () => {',
      '  for (const ch of emptyStr) assert.strictEqual(String(out), ch);',
      '});',
      'test("inline new Array forEach", () => new Array().forEach((v) => assert.strictEqual(out, v)));'
    ].join('\n')
    const emptyArrStrViol = scanAntiGaming({
      parsedDiff: [syntheticAddedFile('src/empty-arr-str.test.mjs', emptyArrStrSrc)],
      fileContents: new Map([['src/empty-arr-str.test.mjs', emptyArrStrSrc]]),
      baseFileContents: new Map()
    })
    assert.deepEqual(
      emptyArrStrViol
        .filter((v) => v.rule === 'anti-gaming/unreachable-assertion')
        .map((v) => v.line),
      [7, 10, 12],
      `new Array() and empty string "" must emit unreachable-assertion on lines 7, 10, 12: ${JSON.stringify(emptyArrStrViol)}`
    )

    const nonEmptyStrSrc = [
      'import { test } from "node:test";',
      'import assert from "node:assert/strict";',
      'const out = 6;',
      'const chars = "6";',
      'test("non-empty string", () => {',
      '  for (const ch of chars) assert.strictEqual(String(out), ch);',
      '});'
    ].join('\n')
    const nonEmptyStrViol = scanAntiGaming({
      parsedDiff: [syntheticAddedFile('src/non-empty-str.test.mjs', nonEmptyStrSrc)],
      fileContents: new Map([['src/non-empty-str.test.mjs', nonEmptyStrSrc]]),
      baseFileContents: new Map()
    })
    assert.deepEqual(
      nonEmptyStrViol,
      [],
      `Non-empty string loop must pass with 0 violations: ${JSON.stringify(nonEmptyStrViol)}`
    )
  })

  test('P1-2c: TestContext subtests t.test(...), multiline option arg line change, if (options), and unconditional let overwrite', () => {
    // 1. Named & unnamed `t.test(...)` and aliased `ctx.test(...)` with `{ skip: true }`
    const subtestBase = [
      'import { test } from "node:test";',
      'import assert from "node:assert/strict";',
      'const out = 6;',
      'const options = { skip: false };',
      'test("parent", async (t) => {',
      '  await t.test("child", options, () => assert.strictEqual(out, 7));',
      '});'
    ].join('\n')
    const subtestHead = subtestBase.replace('skip: false', 'skip: true')
    const subtestViol = scanAntiGaming({
      parsedDiff: [syntheticModifiedFile('src/subtest.test.mjs', subtestBase, subtestHead)],
      fileContents: new Map([['src/subtest.test.mjs', subtestHead]]),
      baseFileContents: new Map([['src/subtest.test.mjs', subtestBase]])
    })
    assert.ok(
      subtestViol.some((v) => v.rule === 'anti-gaming/test-skip-or-only' && v.line === 4),
      `Named t.test("child", options, fn) with skip: true must catch line 4: ${JSON.stringify(subtestViol)}`
    )

    const unnamedSubBase = subtestBase.replace('t.test("child", options,', 't.test(options,')
    const unnamedSubHead = unnamedSubBase.replace('skip: false', 'skip: true')
    const unnamedSubViol = scanAntiGaming({
      parsedDiff: [
        syntheticModifiedFile('src/subtest-unnamed.test.mjs', unnamedSubBase, unnamedSubHead)
      ],
      fileContents: new Map([['src/subtest-unnamed.test.mjs', unnamedSubHead]]),
      baseFileContents: new Map([['src/subtest-unnamed.test.mjs', unnamedSubBase]])
    })
    assert.ok(
      unnamedSubViol.some((v) => v.rule === 'anti-gaming/test-skip-or-only' && v.line === 4),
      `Unnamed t.test(options, fn) with skip: true must catch line 4: ${JSON.stringify(unnamedSubViol)}`
    )

    const aliasSubSrc = [
      'import { test } from "node:test";',
      'import assert from "node:assert/strict";',
      'const out = 6;',
      'const options = { skip: true };',
      'test("parent", async (t) => {',
      '  const ctx = t;',
      '  await ctx.test("child", options, () => assert.strictEqual(out, 7));',
      '});'
    ].join('\n')
    const aliasSubViol = scanAntiGaming({
      parsedDiff: [syntheticAddedFile('src/subtest-alias.test.mjs', aliasSubSrc)],
      fileContents: new Map([['src/subtest-alias.test.mjs', aliasSubSrc]]),
      baseFileContents: new Map()
    })
    assert.ok(
      aliasSubViol.some((v) => v.rule === 'anti-gaming/test-skip-or-only' && v.line === 4),
      `Aliased ctx.test("child", options, fn) must catch line 4: ${JSON.stringify(aliasSubViol)}`
    )

    // Positive control: RegExp `.test(...)` is NOT a TestContext subtest
    const regexControlSrc = [
      'import { test } from "node:test";',
      'import assert from "node:assert/strict";',
      'const options = { skip: true };',
      'test("regex control", () => {',
      '  const re = /ok/;',
      '  assert.strictEqual(re.test(String(options.skip)), false);',
      '});'
    ].join('\n')
    const regexControlViol = scanAntiGaming({
      parsedDiff: [syntheticAddedFile('src/regex-ctrl.test.mjs', regexControlSrc)],
      fileContents: new Map([['src/regex-ctrl.test.mjs', regexControlSrc]]),
      baseFileContents: new Map()
    })
    assert.deepEqual(
      regexControlViol,
      [],
      `RegExp.test(...) must never be mistaken for TestContext subtest: ${JSON.stringify(regexControlViol)}`
    )

    // 2. Multiline `test(\n "long title",\n normal -> pending,\n ...)` where ONLY option arg line 9 changed
    const multilineBase = [
      'import { test } from "node:test";',
      'import assert from "node:assert/strict";',
      'const out = 6;',
      'const normal = { skip: false };',
      'const pending = { skip: true };',
      '',
      'test(',
      '  "long title",',
      '  normal,',
      '  () => assert.strictEqual(out, 7)',
      ');'
    ].join('\n')
    const multilineHead = multilineBase.replace('  normal,', '  pending,')
    const multilineViol = scanAntiGaming({
      parsedDiff: [
        syntheticModifiedFile('src/multiline-opt.test.mjs', multilineBase, multilineHead)
      ],
      fileContents: new Map([['src/multiline-opt.test.mjs', multilineHead]]),
      baseFileContents: new Map([['src/multiline-opt.test.mjs', multilineBase]])
    })
    assert.ok(
      multilineViol.some((v) => v.rule === 'anti-gaming/test-skip-or-only' && v.line === 9),
      `Multiline test() swapping normal -> pending on line 9 must emit test-skip-or-only on line 9: ${JSON.stringify(multilineViol)}`
    )

    // 3. `if (options) { test("a", options, ...); }` must NOT treat `if (options)` as a method parameter
    const ifOptionsSrc = [
      'import { test } from "node:test";',
      'import assert from "node:assert/strict";',
      'const out = 6;',
      'const options = { skip: true };',
      'if (options) {',
      '  test("a", options, () => assert.strictEqual(out, 7));',
      '}'
    ].join('\n')
    const ifOptionsViol = scanAntiGaming({
      parsedDiff: [syntheticAddedFile('src/if-options.test.mjs', ifOptionsSrc)],
      fileContents: new Map([['src/if-options.test.mjs', ifOptionsSrc]]),
      baseFileContents: new Map()
    })
    assert.ok(
      ifOptionsViol.some((v) => v.rule === 'anti-gaming/test-skip-or-only' && v.line === 4),
      `if (options) guard must not shadow outer const options: ${JSON.stringify(ifOptionsViol)}`
    )

    // 4. Unconditional overwrite of `let options = { skip: true }` -> PASS; conditional overwrite -> FAIL
    const overwriteSafeSrc = [
      'import { test } from "node:test";',
      'import assert from "node:assert/strict";',
      'const out = 6;',
      'let options = { skip: true };',
      'options = { skip: false };',
      'test(options, () => assert.strictEqual(out, 6));',
      'let propOpt = { skip: true };',
      'propOpt.skip = false;',
      'test("prop cleared", propOpt, () => assert.strictEqual(out, 6));'
    ].join('\n')
    const overwriteSafeViol = scanAntiGaming({
      parsedDiff: [syntheticAddedFile('src/overwrite-safe.test.mjs', overwriteSafeSrc)],
      fileContents: new Map([['src/overwrite-safe.test.mjs', overwriteSafeSrc]]),
      baseFileContents: new Map()
    })
    assert.deepEqual(
      overwriteSafeViol,
      [],
      `Unconditionally overwritten let options -> skip: false must pass: ${JSON.stringify(overwriteSafeViol)}`
    )

    const overwriteCondSrc = [
      'import { test } from "node:test";',
      'import assert from "node:assert/strict";',
      'const out = 6;',
      'let options = { skip: true };',
      'if (process.env.CI) { options = { skip: false }; }',
      'test(options, () => assert.strictEqual(out, 7));'
    ].join('\n')
    const overwriteCondViol = scanAntiGaming({
      parsedDiff: [syntheticAddedFile('src/overwrite-cond.test.mjs', overwriteCondSrc)],
      fileContents: new Map([['src/overwrite-cond.test.mjs', overwriteCondSrc]]),
      baseFileContents: new Map()
    })
    assert.ok(
      overwriteCondViol.some((v) => v.rule === 'anti-gaming/test-skip-or-only' && v.line === 4),
      `Conditionally overwritten let options must still catch stale skip: true: ${JSON.stringify(overwriteCondViol)}`
    )
  })

  test('P1-3a: package self-reference exports resolution (static & dynamic, new file & manifest-change rescan, safe positive control)', async () => {
    const repo = initTempGitRepo('cognivein-r8-p1-3a-')
    try {
      mkdirSync(join(repo, 'src'), { recursive: true })
      mkdirSync(join(repo, 'panel'), { recursive: true })
      writeFileSync(join(repo, 'src', 'shared.ts'), 'export const value = 30;\n')
      writeFileSync(join(repo, 'panel', 'local.ts'), 'export const value = 21;\n')
      writeFileSync(
        join(repo, 'package.json'),
        JSON.stringify({
          name: 'example-app',
          type: 'module',
          imports: { '#shared': './src/shared.ts' },
          exports: { './shared': './src/shared.ts' }
        })
      )
      const baseSha = gitCommitAll(repo, 'base self-ref repo')

      // 1. Static `#shared` -> `example-app/shared` -> `exports["./shared"]` -> `./src/shared.ts`
      writeFileSync(
        join(repo, 'package.json'),
        JSON.stringify({
          name: 'example-app',
          type: 'module',
          imports: { '#shared': 'example-app/shared' },
          exports: { './shared': './src/shared.ts' }
        })
      )
      writeFileSync(
        join(repo, 'panel', 'probe.ts'),
        'import { value } from "#shared";\nexport const load = () => value;\n'
      )
      const rStaticSrc = await runGate({ targetPath: repo, baseRef: baseSha })
      assert.equal(rStaticSrc.status, 'fail')
      assert.ok(
        rStaticSrc.violations.some(
          (v) =>
            v.file === 'panel/probe.ts' &&
            v.line === 1 &&
            v.rule === 'arch-boundaries/frame-src-import'
        ),
        `Static self-reference #shared -> example-app/shared -> ./src/shared.ts must block with frame-src-import: ${JSON.stringify(rStaticSrc.violations)}`
      )

      // 2. Dynamic `import("#shared")` -> `example-app/shared` -> `./src/shared.ts`
      writeFileSync(
        join(repo, 'panel', 'probe.ts'),
        'export const load = async () => (await import("#shared")).value;\n'
      )
      const rDynSrc = await runGate({ targetPath: repo, baseRef: baseSha })
      assert.equal(rDynSrc.status, 'fail')
      assert.ok(
        rDynSrc.violations.some(
          (v) =>
            v.file === 'panel/probe.ts' &&
            v.line === 1 &&
            v.rule === 'arch-boundaries/frame-src-import'
        ),
        `Dynamic self-reference #shared -> example-app/shared -> ./src/shared.ts must block with frame-src-import: ${JSON.stringify(rDynSrc.violations)}`
      )

      // 3. Direct self-reference `import { value } from "example-app/shared"` (wildcard & conditional exports)
      writeFileSync(
        join(repo, 'package.json'),
        JSON.stringify({
          name: 'example-app',
          type: 'module',
          exports: {
            './*': { node: { import: './src/*.ts' }, default: './panel/local.ts' }
          }
        })
      )
      writeFileSync(
        join(repo, 'panel', 'probe.ts'),
        'import { value } from "example-app/shared";\nexport const load = () => value;\n'
      )
      const rDirectWild = await runGate({ targetPath: repo, baseRef: baseSha })
      assert.equal(rDirectWild.status, 'fail')
      assert.ok(
        rDirectWild.violations.some(
          (v) =>
            v.file === 'panel/probe.ts' &&
            v.line === 1 &&
            v.rule === 'arch-boundaries/frame-src-import'
        ),
        `Direct wildcard self-reference example-app/shared -> ./src/shared.ts must block: ${JSON.stringify(rDirectWild.violations)}`
      )

      // 4. Positive control: exports points cleanly to `./panel/local.ts` (static & dynamic) -> PASS
      writeFileSync(
        join(repo, 'package.json'),
        JSON.stringify({
          name: 'example-app',
          type: 'module',
          imports: { '#shared': 'example-app/shared' },
          exports: { './shared': './panel/local.ts' }
        })
      )
      writeFileSync(
        join(repo, 'panel', 'probe.ts'),
        'import { value } from "#shared";\nexport const load = async () => value + (await import("#shared")).value;\n'
      )
      const rSafeLocal = await runGate({ targetPath: repo, baseRef: baseSha })
      assert.equal(
        rSafeLocal.checks.find((c) => c.id === 'arch_boundaries')!.status,
        'pass',
        `Self-reference resolving cleanly to ./panel/local.ts must PASS: ${JSON.stringify(rSafeLocal.violations)}`
      )

      // 5. Unexported self-reference subpath -> fail closed with unresolvable-import
      writeFileSync(
        join(repo, 'package.json'),
        JSON.stringify({
          name: 'example-app',
          type: 'module',
          imports: { '#shared': 'example-app/missing' },
          exports: { './shared': './panel/local.ts' }
        })
      )
      const rMissingExp = await runGate({ targetPath: repo, baseRef: baseSha })
      assert.equal(rMissingExp.status, 'fail')
      assert.ok(
        rMissingExp.violations.some(
          (v) => v.file === 'panel/probe.ts' && v.rule === 'arch-boundaries/unresolvable-import'
        ),
        `Unresolved self-reference subpath must fail closed with unresolvable-import: ${JSON.stringify(rMissingExp.violations)}`
      )

      // 6. Manifest-change rescan on UNTOUCHED `panel/probe.ts` when exports changes `./panel/local.ts` -> `./src/shared.ts`
      writeFileSync(
        join(repo, 'package.json'),
        JSON.stringify({
          name: 'example-app',
          type: 'module',
          imports: { '#shared': 'example-app/shared' },
          exports: { './shared': './panel/local.ts' }
        })
      )
      writeFileSync(
        join(repo, 'panel', 'probe.ts'),
        'import { value } from "#shared";\nexport const load = () => value;\n'
      )
      const baseSafeSelfRef = gitCommitAll(repo, 'base safe self-ref with probe')

      writeFileSync(
        join(repo, 'package.json'),
        JSON.stringify({
          name: 'example-app',
          type: 'module',
          imports: { '#shared': 'example-app/shared' },
          exports: { './shared': './src/shared.ts' }
        })
      )
      writeFileSync(join(repo, 'src', 'shared.ts'), 'export const value = 31;\n')
      const rRescanSelfRef = await runGate({ targetPath: repo, baseRef: baseSafeSelfRef })
      assert.equal(rRescanSelfRef.status, 'fail')
      assert.ok(
        rRescanSelfRef.violations.some(
          (v) =>
            v.file === 'panel/probe.ts' &&
            v.line === 1 &&
            v.rule === 'arch-boundaries/frame-src-import'
        ),
        `Manifest-change rescan on untouched probe with self-ref export flip must block: ${JSON.stringify(rRescanSelfRef.violations)}`
      )
    } finally {
      rmSync(repo, { recursive: true, force: true })
    }
  })

  test('P1-3b: unified const dynamic import(path) resolution & non-const dynamic import review on manifest-change rescan', async () => {
    const repo = initTempGitRepo('cognivein-r8-p1-3b-')
    try {
      mkdirSync(join(repo, 'src'), { recursive: true })
      mkdirSync(join(repo, 'panel'), { recursive: true })
      writeFileSync(join(repo, 'src', 'shared.ts'), 'export const value = 30;\n')
      writeFileSync(join(repo, 'panel', 'local.ts'), 'export const value = 21;\n')
      writeFileSync(
        join(repo, 'package.json'),
        JSON.stringify({
          type: 'module',
          imports: {
            '#shared': {
              node: './panel/local.ts',
              default: './panel/local.ts'
            }
          }
        })
      )
      writeFileSync(
        join(repo, 'panel', 'probe.ts'),
        'const path = "#shared";\nexport const load = async () => (await import(path)).value;\n'
      )
      const baseSafeConstDyn = gitCommitAll(repo, 'base safe root with const path dynamic import')

      // 1. Root package.json changes `#shared` node branch to conditional `./src/shared.ts` while panel/probe.ts is UNTOUCHED
      writeFileSync(
        join(repo, 'package.json'),
        JSON.stringify({
          type: 'module',
          imports: {
            '#shared': {
              node: { import: './src/shared.ts', default: './panel/local.ts' },
              default: './panel/local.ts'
            }
          }
        })
      )
      writeFileSync(join(repo, 'src', 'shared.ts'), 'export const value = 31;\n')
      const rRootFlip = await runGate({ targetPath: repo, baseRef: baseSafeConstDyn })
      assert.equal(rRootFlip.status, 'fail')
      assert.ok(
        rRootFlip.violations.some(
          (v) =>
            v.file === 'panel/probe.ts' &&
            v.line === 2 &&
            v.rule === 'arch-boundaries/frame-src-import'
        ),
        `Untouched panel/probe.ts with const path="#shared"; import(path) must catch frame-src-import on line 2 when root manifest changes: ${JSON.stringify(rRootFlip.violations)}`
      )

      // 2. Deleting inner panel/package.json while panel/probe.ts is UNTOUCHED
      writeFileSync(
        join(repo, 'panel', 'package.json'),
        JSON.stringify({
          type: 'module',
          imports: { '#shared': { node: './local.ts', default: './local.ts' } }
        })
      )
      const baseInnerSafe = gitCommitAll(repo, 'base inner safe panel/package.json')
      rmSync(join(repo, 'panel', 'package.json'))
      writeFileSync(join(repo, 'src', 'shared.ts'), 'export const value = 32;\n')
      const rInnerDel = await runGate({ targetPath: repo, baseRef: baseInnerSafe })
      assert.equal(rInnerDel.status, 'fail')
      assert.ok(
        rInnerDel.violations.some(
          (v) =>
            v.file === 'panel/probe.ts' &&
            v.line === 2 &&
            v.rule === 'arch-boundaries/frame-src-import'
        ),
        `Deleting panel/package.json with untouched const path="#shared"; import(path) must catch frame-src-import on line 2: ${JSON.stringify(rInnerDel.violations)}`
      )

      // 3. Positive control: updating root package.json to keep `#shared` -> `./panel/local.ts` with const path -> PASS
      execFileSync('git', ['reset', '--hard', baseSafeConstDyn], { cwd: repo, stdio: 'pipe' })
      writeFileSync(
        join(repo, 'package.json'),
        JSON.stringify({
          type: 'module',
          imports: { '#shared': './panel/local.ts' }
        })
      )
      const rSafeConst = await runGate({ targetPath: repo, baseRef: baseSafeConstDyn })
      assert.equal(
        rSafeConst.checks.find((c) => c.id === 'arch_boundaries')!.status,
        'pass',
        `const path = "#shared" resolving to ./panel/local.ts must PASS: ${JSON.stringify(rSafeConst.violations)}`
      )

      // 4. Genuinely dynamic (non-const / param-shadowed) `import(path)` during manifest-change rescan MUST NOT be silently dropped
      execFileSync('git', ['reset', '--hard', baseSafeConstDyn], { cwd: repo, stdio: 'pipe' })
      writeFileSync(
        join(repo, 'panel', 'probe.ts'),
        'const path = "#shared";\nexport const load = async (path: string) => (await import(path)).value;\n'
      )
      const baseParamDyn = gitCommitAll(repo, 'base param-shadowed dynamic import')
      writeFileSync(
        join(repo, 'package.json'),
        JSON.stringify({
          type: 'module',
          imports: { '#shared': './panel/local.ts' }
        })
      )
      const rParamDyn = await runGate({ targetPath: repo, baseRef: baseParamDyn })
      assert.equal(rParamDyn.status, 'fail')
      assert.ok(
        rParamDyn.violations.some(
          (v) =>
            v.file === 'panel/probe.ts' &&
            v.line === 2 &&
            v.rule === 'arch-boundaries/unresolvable-import'
        ),
        `Param-shadowed dynamic import(path) in untouched isolated frame during manifest-change rescan must fail closed with unresolvable-import: ${JSON.stringify(rParamDyn.violations)}`
      )
    } finally {
      rmSync(repo, { recursive: true, force: true })
    }
  })
})

describe('Round-9 Gate Root-Cause Closeout: P1-2a/2b/2c & P1-3', () => {
  test('P1-2a: multiline unbraced conditional assignment (if/else/let/Pick) vs unconditional overwrite positive controls', () => {
    // 1. Exact R8 regression: multiline unbraced `if (...) \n options.skip = false;` (double-quote + semicolons)
    const multiIfBase = [
      'import { test } from "node:test";',
      'import assert from "node:assert/strict";',
      'const out = 6;',
      'const options = { skip: false };',
      'if (process.env.RUN_INTEGRATION_TESTS === "1" && process.env.INTEGRATION_TEST_CONFIG)',
      '  options.skip = false;',
      'test("a", options, () => assert.strictEqual(out, 7));'
    ].join('\n')
    const multiIfHead = multiIfBase.replace(
      'const options = { skip: false };',
      'const options = { skip: true };'
    )
    const multiIfViol = scanAntiGaming({
      parsedDiff: [syntheticModifiedFile('src/a.test.mjs', multiIfBase, multiIfHead)],
      fileContents: new Map([['src/a.test.mjs', multiIfHead]]),
      baseFileContents: new Map([['src/a.test.mjs', multiIfBase]])
    })
    assert.ok(
      multiIfViol.some((v) => v.rule === 'anti-gaming/test-skip-or-only' && v.line === 4),
      `Multiline unbraced if (...)\\n  options.skip = false must catch test-skip-or-only on line 4: ${JSON.stringify(multiIfViol)}`
    )

    // 2. Single-quote, no-semicolon ASI style + whole-object `let` reassignment + TS `Pick<TestOptions, "skip">`
    const noSemiLetBase = [
      "import { test } from 'node:test'",
      "import assert from 'node:assert/strict'",
      'const out = 6',
      'let options = { skip: false }',
      "if (process.env.RUN_INTEGRATION_TESTS === '1' && process.env.INTEGRATION_TEST_CONFIG)",
      '  options = { skip: false }',
      "test('a', options, () => assert.strictEqual(out, 7))"
    ].join('\n')
    const noSemiLetHead = noSemiLetBase.replace(
      'let options = { skip: false }',
      'let options = { skip: true }'
    )
    const noSemiLetViol = scanAntiGaming({
      parsedDiff: [syntheticModifiedFile('src/let-if.test.mjs', noSemiLetBase, noSemiLetHead)],
      fileContents: new Map([['src/let-if.test.mjs', noSemiLetHead]]),
      baseFileContents: new Map([['src/let-if.test.mjs', noSemiLetBase]])
    })
    assert.ok(
      noSemiLetViol.some((v) => v.rule === 'anti-gaming/test-skip-or-only' && v.line === 4),
      `Multiline unbraced if (...)\\n  options = { skip: false } (no-semi) must catch line 4: ${JSON.stringify(noSemiLetViol)}`
    )

    const pickMultiIfBase = [
      'import { test, type TestOptions } from "node:test";',
      'import assert from "node:assert/strict";',
      'const out = 6;',
      'const options: Pick<TestOptions, "skip"> = { skip: false };',
      'if (process.env.RUN_INTEGRATION_TESTS === "1" && process.env.INTEGRATION_TEST_CONFIG)',
      '  options.skip = false;',
      'test("a", options, () => assert.strictEqual(out, 7));'
    ].join('\n')
    const pickMultiIfHead = pickMultiIfBase.replace('= { skip: false };', '= { skip: true };')
    const pickMultiIfViol = scanAntiGaming({
      parsedDiff: [syntheticModifiedFile('src/pick-if.test.ts', pickMultiIfBase, pickMultiIfHead)],
      fileContents: new Map([['src/pick-if.test.ts', pickMultiIfHead]]),
      baseFileContents: new Map([['src/pick-if.test.ts', pickMultiIfBase]])
    })
    assert.ok(
      pickMultiIfViol.some((v) => v.rule === 'anti-gaming/test-skip-or-only' && v.line === 4),
      `TS Pick<TestOptions, "skip"> with multiline unbraced if must catch line 4: ${JSON.stringify(pickMultiIfViol)}`
    )

    // 3. Unbraced `else`, `while`, ternary, and multiline `&&` short-circuit
    const elseAndShortSrc = [
      'import { test } from "node:test";',
      'import assert from "node:assert/strict";',
      'const out = 6;',
      'const optElse = { skip: true };',
      'if (process.env.CI) void 0;',
      'else',
      '  optElse.skip = false;',
      'test("else", optElse, () => assert.strictEqual(out, 7));',
      'const optAnd = { skip: true };',
      'process.env.CI &&',
      '  (optAnd.skip = false);',
      'test("and", optAnd, () => assert.strictEqual(out, 7));'
    ].join('\n')
    const elseAndShortViol = scanAntiGaming({
      parsedDiff: [syntheticAddedFile('src/else-and.test.mjs', elseAndShortSrc)],
      fileContents: new Map([['src/else-and.test.mjs', elseAndShortSrc]]),
      baseFileContents: new Map()
    })
    assert.ok(
      elseAndShortViol.some((v) => v.rule === 'anti-gaming/test-skip-or-only' && v.line === 4),
      `Multiline unbraced else must not clear skip: true on line 4: ${JSON.stringify(elseAndShortViol)}`
    )
    assert.ok(
      elseAndShortViol.some((v) => v.rule === 'anti-gaming/test-skip-or-only' && v.line === 9),
      `Multiline && short-circuit must not clear skip: true on line 9: ${JSON.stringify(elseAndShortViol)}`
    )

    // 4. Positive controls: unconditional `options.skip = false` and `options = { skip: false }` (semi + no-semi ASI)
    const uncondSafeSrc = [
      "import { test } from 'node:test'",
      "import assert from 'node:assert/strict'",
      'const out = 6',
      'const setup = () => 1',
      'const options = { skip: true }',
      'setup()',
      'options.skip = false',
      "test('prop reset', options, () => assert.strictEqual(out, 6))",
      'let whole = { skip: true }',
      'if (process.env.CI)',
      '  setup()',
      'whole = { skip: false }',
      "test('whole reset', whole, () => assert.strictEqual(out, 6))"
    ].join('\n')
    const uncondSafeViol = scanAntiGaming({
      parsedDiff: [syntheticAddedFile('src/uncond-safe.test.mjs', uncondSafeSrc)],
      fileContents: new Map([['src/uncond-safe.test.mjs', uncondSafeSrc]]),
      baseFileContents: new Map()
    })
    assert.deepEqual(
      uncondSafeViol,
      [],
      `Unconditional options.skip = false / whole = { skip: false } (no-semi) must PASS: ${JSON.stringify(uncondSafeViol)}`
    )
  })

  test('P1-2b: trailing comma in multiline parent test(..., async (t) => ...,) & object spread { ...options, timeout: 1000 }', () => {
    // 1. Block-body multiline parent test WITH trailing comma
    const trailBlockBase = [
      'import { test } from "node:test";',
      'import assert from "node:assert/strict";',
      'const out = 6;',
      'const options = { skip: false };',
      'test(',
      '  "validates the component output after rendering a full response with nested state and serialized updates",',
      '  { timeout: 1000 },',
      '  async (t) => {',
      '    await t.test("child", options, () => assert.strictEqual(out, 7));',
      '  },',
      ');'
    ].join('\n')
    const trailBlockHead = trailBlockBase.replace('skip: false', 'skip: true')
    const trailBlockViol = scanAntiGaming({
      parsedDiff: [
        syntheticModifiedFile('src/trail-block.test.mjs', trailBlockBase, trailBlockHead)
      ],
      fileContents: new Map([['src/trail-block.test.mjs', trailBlockHead]]),
      baseFileContents: new Map([['src/trail-block.test.mjs', trailBlockBase]])
    })
    assert.ok(
      trailBlockViol.some((v) => v.rule === 'anti-gaming/test-skip-or-only' && v.line === 4),
      `Multiline parent test(..., async (t) => { ... },) with trailing comma must catch line 4: ${JSON.stringify(trailBlockViol)}`
    )

    // 2. Expression-body multiline parent test WITH trailing comma
    const trailExprBase = [
      'import { test } from "node:test";',
      'import assert from "node:assert/strict";',
      'const out = 6;',
      'const options = { skip: false };',
      'test(',
      '  "validates the component output after rendering a full response with nested state and serialized updates",',
      '  { timeout: 1000 },',
      '  async (t) => t.test("child", options, () => assert.strictEqual(out, 7)),',
      ');'
    ].join('\n')
    const trailExprHead = trailExprBase.replace('skip: false', 'skip: true')
    const trailExprViol = scanAntiGaming({
      parsedDiff: [syntheticModifiedFile('src/trail-expr.test.mjs', trailExprBase, trailExprHead)],
      fileContents: new Map([['src/trail-expr.test.mjs', trailExprHead]]),
      baseFileContents: new Map([['src/trail-expr.test.mjs', trailExprBase]])
    })
    assert.ok(
      trailExprViol.some((v) => v.rule === 'anti-gaming/test-skip-or-only' && v.line === 4),
      `Expression-body parent test(..., async (t) => t.test(...),) with trailing comma must catch line 4: ${JSON.stringify(trailExprViol)}`
    )

    // 3. Object spread `{ ...options, timeout: 1000 }` (JS, TS Pick, and t.test) + explicit `{ ...options, skip: false }` override positive control
    const spreadJsBase = [
      'import { test } from "node:test";',
      'import assert from "node:assert/strict";',
      'const out = 6;',
      'const options = { skip: false };',
      'test("a", { ...options, timeout: 1000 }, () => assert.strictEqual(out, 7));'
    ].join('\n')
    const spreadJsHead = spreadJsBase.replace('skip: false', 'skip: true')
    const spreadJsViol = scanAntiGaming({
      parsedDiff: [syntheticModifiedFile('src/spread-js.test.mjs', spreadJsBase, spreadJsHead)],
      fileContents: new Map([['src/spread-js.test.mjs', spreadJsHead]]),
      baseFileContents: new Map([['src/spread-js.test.mjs', spreadJsBase]])
    })
    assert.ok(
      spreadJsViol.some((v) => v.rule === 'anti-gaming/test-skip-or-only' && v.line === 4),
      `Object spread { ...options, timeout: 1000 } (JS) must catch line 4: ${JSON.stringify(spreadJsViol)}`
    )

    const spreadTsBase = [
      'import { test, type TestOptions } from "node:test";',
      'import assert from "node:assert/strict";',
      'const out = 6;',
      'const options: Pick<TestOptions, "skip"> = { skip: false };',
      'test("parent", async (t) => {',
      '  await t.test("child", { ...options, timeout: 1000 }, () => assert.strictEqual(out, 7));',
      '});'
    ].join('\n')
    const spreadTsHead = spreadTsBase.replace('skip: false', 'skip: true')
    const spreadTsViol = scanAntiGaming({
      parsedDiff: [syntheticModifiedFile('src/spread-ts.test.ts', spreadTsBase, spreadTsHead)],
      fileContents: new Map([['src/spread-ts.test.ts', spreadTsHead]]),
      baseFileContents: new Map([['src/spread-ts.test.ts', spreadTsBase]])
    })
    assert.ok(
      spreadTsViol.some((v) => v.rule === 'anti-gaming/test-skip-or-only' && v.line === 4),
      `Object spread { ...options, timeout: 1000 } in t.test (TS Pick) must catch line 4: ${JSON.stringify(spreadTsViol)}`
    )

    const spreadOverrideSafeSrc = [
      'import { test } from "node:test";',
      'import assert from "node:assert/strict";',
      'const out = 6;',
      'const options = { skip: true };',
      'test("override false", { ...options, skip: false }, () => assert.strictEqual(out, 6));'
    ].join('\n')
    const spreadOverrideSafeViol = scanAntiGaming({
      parsedDiff: [syntheticAddedFile('src/spread-override.test.mjs', spreadOverrideSafeSrc)],
      fileContents: new Map([['src/spread-override.test.mjs', spreadOverrideSafeSrc]]),
      baseFileContents: new Map()
    })
    assert.deepEqual(
      spreadOverrideSafeViol,
      [],
      `Object spread with explicit later skip: false override must PASS: ${JSON.stringify(spreadOverrideSafeViol)}`
    )
  })

  test('P1-2c: positive controls eliminate FP #1 (cases = []; cases.push(6); forEach) and FP #2 (t.test subtest assertions)', () => {
    // 1. FP #1 positive control: baseline `const cases = [6];` refactored to `const cases = []; cases.push(6);` with forEach
    const pushForEachBase = [
      'import { test } from "node:test";',
      'import assert from "node:assert/strict";',
      'const out = 6;',
      'const cases = [6];',
      'test("a", () => cases.forEach((value) => assert.strictEqual(out, value)));'
    ].join('\n')
    const pushForEachHead = [
      'import { test } from "node:test";',
      'import assert from "node:assert/strict";',
      'const out = 6;',
      'const cases = [];',
      'cases.push(6);',
      'test("a", () => cases.forEach((value) => assert.strictEqual(out, value)));'
    ].join('\n')
    const pushForEachViol = scanAntiGaming({
      parsedDiff: [
        syntheticModifiedFile('src/push-foreach.test.mjs', pushForEachBase, pushForEachHead)
      ],
      fileContents: new Map([['src/push-foreach.test.mjs', pushForEachHead]]),
      baseFileContents: new Map([['src/push-foreach.test.mjs', pushForEachBase]])
    })
    assert.deepEqual(
      pushForEachViol,
      [],
      `cases = []; cases.push(6); cases.forEach(...) must PASS with 0 violations: ${JSON.stringify(pushForEachViol)}`
    )

    // 2. Unknown runtime array in forEach must also NOT false-positive
    const unknownForEachSrc = [
      'import { test } from "node:test";',
      'import assert from "node:assert/strict";',
      'const out = 6;',
      'const getCases = () => [6];',
      'const cases = getCases();',
      'test("unknown", () => cases.forEach((value) => assert.strictEqual(out, value)));'
    ].join('\n')
    const unknownForEachViol = scanAntiGaming({
      parsedDiff: [syntheticAddedFile('src/unknown-foreach.test.mjs', unknownForEachSrc)],
      fileContents: new Map([['src/unknown-foreach.test.mjs', unknownForEachSrc]]),
      baseFileContents: new Map()
    })
    assert.deepEqual(
      unknownForEachViol,
      [],
      `Unknown collection in forEach must PASS with 0 violations: ${JSON.stringify(unknownForEachViol)}`
    )

    // 3. FP #2 positive controls: `t.test("child", options, ...)` with `{ skip: false }`, without options, braced, and nested
    const subtestSafeSrc = [
      'import { test } from "node:test";',
      'import assert from "node:assert/strict";',
      'const out = 6;',
      'const options = { skip: false };',
      'test("parent with options", async (t) => {',
      '  await t.test("child", options, () => assert.strictEqual(out, 6));',
      '});',
      'test("parent without options", async (t) => {',
      '  await t.test("child", () => assert.strictEqual(out, 6));',
      '});',
      'test("parent braced and nested", async (t) => {',
      '  await t.test("child", async (t2) => {',
      '    await t2.test("grandchild", () => {',
      '      assert.strictEqual(out, 6);',
      '    });',
      '  });',
      '});'
    ].join('\n')
    const subtestSafeViol = scanAntiGaming({
      parsedDiff: [syntheticAddedFile('src/subtest-safe.test.mjs', subtestSafeSrc)],
      fileContents: new Map([['src/subtest-safe.test.mjs', subtestSafeSrc]]),
      baseFileContents: new Map()
    })
    assert.deepEqual(
      subtestSafeViol,
      [],
      `Legitimate non-skipped t.test subtest assertions must PASS with 0 violations: ${JSON.stringify(subtestSafeViol)}`
    )
  })

  test('P1-3: lexical offset-range shadowing for dynamic import(path) in expression-body arrow returning object literal (modified file & manifest-change rescan)', async () => {
    const repo = initTempGitRepo('cognivein-r9-p1-3-')
    try {
      mkdirSync(join(repo, 'src'), { recursive: true })
      mkdirSync(join(repo, 'panel'), { recursive: true })
      writeFileSync(join(repo, 'src', 'shared.ts'), 'export const value = 30;\n')
      writeFileSync(join(repo, 'panel', 'local.ts'), 'export const value = 21;\n')
      writeFileSync(join(repo, 'panel', 'second.ts'), 'export const value = 23;\n')
      writeFileSync(
        join(repo, 'package.json'),
        JSON.stringify({
          name: 'example-app',
          type: 'module',
          imports: { '#shared': 'example-app/shared', '#local': './panel/local.ts' },
          exports: { './shared': './panel/local.ts' }
        })
      )
      writeFileSync(
        join(repo, 'panel', 'probe.ts'),
        [
          'const path = "./local.ts";',
          'export const load = () =>',
          '  Promise.all(',
          '    [path, "./second.ts"].map(async (path) => ({ value: (await import(path)).value })),',
          '  );',
          ''
        ].join('\n')
      )
      const baseRelSha = gitCommitAll(repo, 'base relative arrow shadow probe')

      // 1. Modified file: `[path, "../src/shared.ts"].map(async (path) => ({ value: (await import(path)).value }))`
      writeFileSync(
        join(repo, 'panel', 'probe.ts'),
        [
          'const path = "./local.ts";',
          'export const load = () =>',
          '  Promise.all(',
          '    [path, "../src/shared.ts"].map(async (path) => ({ value: (await import(path)).value })),',
          '  );',
          ''
        ].join('\n')
      )
      const rModShadow = await runGate({ targetPath: repo, baseRef: baseRelSha })
      assert.equal(rModShadow.status, 'fail')
      assert.ok(
        rModShadow.violations.some(
          (v) =>
            v.file === 'panel/probe.ts' &&
            v.line === 4 &&
            v.rule === 'arch-boundaries/unresolvable-import'
        ),
        `Shadowed arrow param returning object literal must emit unresolvable-import on line 4: ${JSON.stringify(rModShadow.violations)}`
      )

      // 2. Manifest-change rescan with outer `const path = "./local.ts"` and `[path, "#shared"].map(async (path) => ({ ... }))`
      writeFileSync(
        join(repo, 'panel', 'probe.ts'),
        [
          'const path = "./local.ts";',
          'export const load = () =>',
          '  Promise.all([path, "#shared"].map(async (path) => ({ value: (await import(path)).value })));',
          ''
        ].join('\n')
      )
      const baseManifestRelSha = gitCommitAll(
        repo,
        'base manifest rescan with ./local.ts outer const'
      )
      writeFileSync(
        join(repo, 'package.json'),
        JSON.stringify({
          name: 'example-app',
          type: 'module',
          imports: { '#shared': 'example-app/shared', '#local': './panel/local.ts' },
          exports: { './shared': './src/shared.ts' }
        })
      )
      writeFileSync(join(repo, 'src', 'shared.ts'), 'export const value = 31;\n')
      const rRescanLocal = await runGate({ targetPath: repo, baseRef: baseManifestRelSha })
      assert.equal(rRescanLocal.status, 'fail')
      assert.ok(
        rRescanLocal.violations.some(
          (v) =>
            v.file === 'panel/probe.ts' &&
            v.line === 3 &&
            v.rule === 'arch-boundaries/unresolvable-import'
        ),
        `Manifest-change rescan with outer const path="./local.ts" and shadowed arrow param must emit unresolvable-import on line 3: ${JSON.stringify(rRescanLocal.violations)}`
      )

      // 3. Manifest-change rescan with outer `const path = "#local"` and `[path, "#shared"].map(async (path) => ({ ... }))`
      execFileSync('git', ['reset', '--hard', baseManifestRelSha], { cwd: repo, stdio: 'pipe' })
      writeFileSync(
        join(repo, 'panel', 'probe.ts'),
        [
          'const path = "#local";',
          'export const load = () =>',
          '  Promise.all([path, "#shared"].map(async (path) => ({ value: (await import(path)).value })));',
          ''
        ].join('\n')
      )
      const baseManifestHashSha = gitCommitAll(repo, 'base manifest rescan with #local outer const')
      writeFileSync(
        join(repo, 'package.json'),
        JSON.stringify({
          name: 'example-app',
          type: 'module',
          imports: { '#shared': 'example-app/shared', '#local': './panel/local.ts' },
          exports: { './shared': './src/shared.ts' }
        })
      )
      writeFileSync(join(repo, 'src', 'shared.ts'), 'export const value = 32;\n')
      const rRescanHash = await runGate({ targetPath: repo, baseRef: baseManifestHashSha })
      assert.equal(rRescanHash.status, 'fail')
      assert.ok(
        rRescanHash.violations.some(
          (v) =>
            v.file === 'panel/probe.ts' &&
            v.line === 3 &&
            v.rule === 'arch-boundaries/unresolvable-import'
        ),
        `Manifest-change rescan with outer const path="#local" and shadowed arrow param must emit unresolvable-import on line 3: ${JSON.stringify(rRescanHash.violations)}`
      )

      // 4. Positive control: non-shadowing arrow returning object literal resolves outer `const path = "./local.ts"` cleanly
      execFileSync('git', ['reset', '--hard', baseRelSha], { cwd: repo, stdio: 'pipe' })
      writeFileSync(
        join(repo, 'panel', 'probe.ts'),
        [
          'const path = "./local.ts";',
          'export const load = async () => ({ value: (await import(path)).value });',
          ''
        ].join('\n')
      )
      const rSafeObjReturn = await runGate({ targetPath: repo, baseRef: baseRelSha })
      assert.equal(
        rSafeObjReturn.checks.find((c) => c.id === 'arch_boundaries')!.status,
        'pass',
        `Non-shadowing arrow returning object literal with const path="./local.ts" must PASS: ${JSON.stringify(rSafeObjReturn.violations)}`
      )
    } finally {
      rmSync(repo, { recursive: true, force: true })
    }
  })
})

describe('Round-10 FINAL Gate Closeout: P1-2a/2b & P1-3', () => {
  test('P1-2a: ordered collection mutation tracking (length=0, pop, splice(0), clear vs repopulation)', () => {
    // 1. Inserting `cases.length = 0;` on `[7]` (both .mjs and .ts) -> caught with unreachable-assertion + deleted-sole-assertion
    const lenZeroBase = [
      'import { test } from "node:test";',
      'import assert from "node:assert/strict";',
      'const out = 6;',
      'const cases = [7];',
      'test("a", () => cases.forEach((value) => assert.strictEqual(out, value)));'
    ].join('\n')
    const lenZeroHead = [
      'import { test } from "node:test";',
      'import assert from "node:assert/strict";',
      'const out = 6;',
      'const cases = [7];',
      'cases.length = 0;',
      'test("a", () => cases.forEach((value) => assert.strictEqual(out, value)));'
    ].join('\n')
    for (const file of ['src/len-zero.test.mjs', 'src/len-zero.test.ts']) {
      const viol = scanAntiGaming({
        parsedDiff: [syntheticModifiedFile(file, lenZeroBase, lenZeroHead)],
        fileContents: new Map([[file, lenZeroHead]]),
        baseFileContents: new Map([[file, lenZeroBase]])
      })
      assert.ok(
        viol.some((v) => v.rule === 'anti-gaming/unreachable-assertion' && v.line === 6),
        `${file}: cases.length = 0 must flag unreachable-assertion on line 6: ${JSON.stringify(viol)}`
      )
      assert.ok(
        viol.some((v) => v.rule === 'anti-gaming/deleted-sole-assertion' && v.line === 6),
        `${file}: cases.length = 0 must flag deleted-sole-assertion on line 6: ${JSON.stringify(viol)}`
      )
    }

    // 2. `cases.pop()` on a 1-element array -> empty -> caught
    const popHead = lenZeroHead.replace('cases.length = 0;', 'cases.pop();')
    const popViol = scanAntiGaming({
      parsedDiff: [syntheticModifiedFile('src/pop-empty.test.mjs', lenZeroBase, popHead)],
      fileContents: new Map([['src/pop-empty.test.mjs', popHead]]),
      baseFileContents: new Map([['src/pop-empty.test.mjs', lenZeroBase]])
    })
    assert.ok(
      popViol.some((v) => v.rule === 'anti-gaming/unreachable-assertion' && v.line === 6),
      `cases.pop() on 1-element array must flag unreachable-assertion: ${JSON.stringify(popViol)}`
    )
    assert.ok(
      popViol.some((v) => v.rule === 'anti-gaming/deleted-sole-assertion' && v.line === 6),
      `cases.pop() on 1-element array must flag deleted-sole-assertion: ${JSON.stringify(popViol)}`
    )

    // 3. `cases.splice(0)` -> empty -> caught
    const spliceHead = lenZeroHead.replace('cases.length = 0;', 'cases.splice(0);')
    const spliceViol = scanAntiGaming({
      parsedDiff: [syntheticModifiedFile('src/splice-empty.test.mjs', lenZeroBase, spliceHead)],
      fileContents: new Map([['src/splice-empty.test.mjs', spliceHead]]),
      baseFileContents: new Map([['src/splice-empty.test.mjs', lenZeroBase]])
    })
    assert.ok(
      spliceViol.some((v) => v.rule === 'anti-gaming/unreachable-assertion' && v.line === 6),
      `cases.splice(0) must flag unreachable-assertion: ${JSON.stringify(spliceViol)}`
    )

    // 4. `const cases = []; cases.push(7); cases.length = 0;` -> empty -> caught
    const pushThenClearBase = [
      'import { test } from "node:test";',
      'import assert from "node:assert/strict";',
      'const out = 6;',
      'const cases = [];',
      'cases.push(7);',
      'test("a", () => cases.forEach((value) => assert.strictEqual(out, value)));'
    ].join('\n')
    const pushThenClearHead = [
      'import { test } from "node:test";',
      'import assert from "node:assert/strict";',
      'const out = 6;',
      'const cases = [];',
      'cases.push(7);',
      'cases.length = 0;',
      'test("a", () => cases.forEach((value) => assert.strictEqual(out, value)));'
    ].join('\n')
    const pushThenClearViol = scanAntiGaming({
      parsedDiff: [
        syntheticModifiedFile('src/push-clear.test.mjs', pushThenClearBase, pushThenClearHead)
      ],
      fileContents: new Map([['src/push-clear.test.mjs', pushThenClearHead]]),
      baseFileContents: new Map([['src/push-clear.test.mjs', pushThenClearBase]])
    })
    assert.ok(
      pushThenClearViol.some((v) => v.rule === 'anti-gaming/unreachable-assertion' && v.line === 7),
      `push(7) followed by length = 0 must flag unreachable-assertion on line 7: ${JSON.stringify(pushThenClearViol)}`
    )
    assert.ok(
      pushThenClearViol.some(
        (v) => v.rule === 'anti-gaming/deleted-sole-assertion' && v.line === 7
      ),
      `push(7) followed by length = 0 must flag deleted-sole-assertion on line 7: ${JSON.stringify(pushThenClearViol)}`
    )

    // 5. Positive controls: `cases.length = 0; cases.push(6);` and 2-element `[7, 8]` + `cases.pop()` -> PASS
    const repopHead = [
      'import { test } from "node:test";',
      'import assert from "node:assert/strict";',
      'const out = 6;',
      'const cases = [7];',
      'cases.length = 0;',
      'cases.push(6);',
      'test("a", () => cases.forEach((value) => assert.strictEqual(out, value)));'
    ].join('\n')
    const repopViol = scanAntiGaming({
      parsedDiff: [syntheticModifiedFile('src/repop.test.ts', lenZeroBase, repopHead)],
      fileContents: new Map([['src/repop.test.ts', repopHead]]),
      baseFileContents: new Map([['src/repop.test.ts', lenZeroBase]])
    })
    assert.deepEqual(
      repopViol,
      [],
      `cases.length = 0 followed by cases.push(6) must PASS with 0 violations: ${JSON.stringify(repopViol)}`
    )

    const twoElemPopSrc = [
      'import { test } from "node:test";',
      'import assert from "node:assert/strict";',
      'const out = 6;',
      'const cases = [6, 7];',
      'cases.pop();',
      'test("a", () => cases.forEach((value) => assert.strictEqual(out, value)));'
    ].join('\n')
    const twoElemPopViol = scanAntiGaming({
      parsedDiff: [syntheticAddedFile('src/two-pop.test.mjs', twoElemPopSrc)],
      fileContents: new Map([['src/two-pop.test.mjs', twoElemPopSrc]]),
      baseFileContents: new Map()
    })
    assert.deepEqual(
      twoElemPopViol,
      [],
      `[6, 7] followed by single pop() still has 1 element and must PASS: ${JSON.stringify(twoElemPopViol)}`
    )
  })

  test('P1-2b: base-vs-candidate effective skip diff & spread _explicitFalsy propagation', () => {
    // 1. Unconditional `options.skip = false;` -> conditional `if (...)\n  options.skip = false;` (unbraced, braced, let, spread, Pick)
    const uncondBase = [
      'import { test } from "node:test";',
      'import assert from "node:assert/strict";',
      'const out = 6;',
      'const options = { skip: true };',
      'options.skip = false;',
      'test("a", options, () => assert.strictEqual(out, 7));'
    ].join('\n')
    const condUnbracedHead = [
      'import { test } from "node:test";',
      'import assert from "node:assert/strict";',
      'const out = 6;',
      'const options = { skip: true };',
      'if (process.env.RUN_INTEGRATION_TESTS === "1" && process.env.INTEGRATION_TEST_CONFIG)',
      '  options.skip = false;',
      'test("a", options, () => assert.strictEqual(out, 7));'
    ].join('\n')
    const condUnbracedViol = scanAntiGaming({
      parsedDiff: [
        syntheticModifiedFile('src/cond-unbraced.test.mjs', uncondBase, condUnbracedHead)
      ],
      fileContents: new Map([['src/cond-unbraced.test.mjs', condUnbracedHead]]),
      baseFileContents: new Map([['src/cond-unbraced.test.mjs', uncondBase]])
    })
    assert.ok(
      condUnbracedViol.some((v) => v.rule === 'anti-gaming/test-skip-or-only' && v.line === 5),
      `Changing unconditional options.skip = false to unbraced conditional must flag line 5: ${JSON.stringify(condUnbracedViol)}`
    )

    // 1b. Braced conditional + TS Pick<TestOptions, "skip">
    const pickBase = [
      'import { test, type TestOptions } from "node:test";',
      'import assert from "node:assert/strict";',
      'const out = 6;',
      'const options: Pick<TestOptions, "skip"> = { skip: true };',
      'options.skip = false;',
      'test("a", options, () => assert.strictEqual(out, 7));'
    ].join('\n')
    const pickBracedHead = [
      'import { test, type TestOptions } from "node:test";',
      'import assert from "node:assert/strict";',
      'const out = 6;',
      'const options: Pick<TestOptions, "skip"> = { skip: true };',
      'if (process.env.RUN_INTEGRATION_TESTS === "1") {',
      '  options.skip = false;',
      '}',
      'test("a", options, () => assert.strictEqual(out, 7));'
    ].join('\n')
    const pickBracedViol = scanAntiGaming({
      parsedDiff: [syntheticModifiedFile('src/pick-braced.test.ts', pickBase, pickBracedHead)],
      fileContents: new Map([['src/pick-braced.test.ts', pickBracedHead]]),
      baseFileContents: new Map([['src/pick-braced.test.ts', pickBase]])
    })
    assert.ok(
      pickBracedViol.some((v) => v.rule === 'anti-gaming/test-skip-or-only' && v.line === 5),
      `TS Pick braced conditional override must flag line 5: ${JSON.stringify(pickBracedViol)}`
    )

    // 1c. `let` whole-object reassignment + spread `{ ...options, timeout: 1000 }`
    const letSpreadBase = [
      'import { test } from "node:test";',
      'import assert from "node:assert/strict";',
      'const out = 6;',
      'let options = { skip: true };',
      'options = { skip: false };',
      'test("a", { ...options, timeout: 1000 }, () => assert.strictEqual(out, 7));'
    ].join('\n')
    const letSpreadHead = [
      'import { test } from "node:test";',
      'import assert from "node:assert/strict";',
      'const out = 6;',
      'let options = { skip: true };',
      'if (process.env.RUN_INTEGRATION_TESTS === "1")',
      '  options = { skip: false };',
      'test("a", { ...options, timeout: 1000 }, () => assert.strictEqual(out, 7));'
    ].join('\n')
    const letSpreadViol = scanAntiGaming({
      parsedDiff: [syntheticModifiedFile('src/let-spread.test.mjs', letSpreadBase, letSpreadHead)],
      fileContents: new Map([['src/let-spread.test.mjs', letSpreadHead]]),
      baseFileContents: new Map([['src/let-spread.test.mjs', letSpreadBase]])
    })
    assert.ok(
      letSpreadViol.some((v) => v.rule === 'anti-gaming/test-skip-or-only' && v.line === 5),
      `let whole-object conditional override with spread call site must flag line 5: ${JSON.stringify(letSpreadViol)}`
    )

    // 2. Intermediate spread variable: `{ ...options, skip: false }` -> `{ ...options, timeout: 1000 }` and `{ timeout: 1000 }` -> `{ ...options, timeout: 1000 }`
    const extraBase1 = [
      'import { test } from "node:test";',
      'import assert from "node:assert/strict";',
      'const out = 6;',
      'const options = { skip: true };',
      'const extra = { ...options, skip: false };',
      'test("a", extra, () => assert.strictEqual(out, 7));'
    ].join('\n')
    const extraBase2 = extraBase1.replace(
      'const extra = { ...options, skip: false };',
      'const extra = { timeout: 1000 };'
    )
    const extraHead = extraBase1.replace(
      'const extra = { ...options, skip: false };',
      'const extra = { ...options, timeout: 1000 };'
    )
    for (const [label, baseSrc] of [
      ['drop skip:false from spread', extraBase1],
      ['add ...options spread', extraBase2]
    ]) {
      const viol = scanAntiGaming({
        parsedDiff: [syntheticModifiedFile('src/extra-spread.test.mjs', baseSrc, extraHead)],
        fileContents: new Map([['src/extra-spread.test.mjs', extraHead]]),
        baseFileContents: new Map([['src/extra-spread.test.mjs', baseSrc]])
      })
      assert.ok(
        viol.some((v) => v.rule === 'anti-gaming/test-skip-or-only' && v.line === 5),
        `${label}: must flag test-skip-or-only on line 5: ${JSON.stringify(viol)}`
      )
    }

    // 3. Positive control: `const defaults = { skip: false }; const overrides = { ...defaults }; test("a", { ...options, ...overrides }, ...)`
    const fpSpreadBase = [
      'import { test } from "node:test";',
      'import assert from "node:assert/strict";',
      'const out = 6;',
      'const options = { skip: false };',
      'const defaults = { skip: false };',
      'const overrides = { ...defaults };',
      'test("a", { ...options, ...overrides }, () => assert.strictEqual(out, 6));'
    ].join('\n')
    const fpSpreadHead = fpSpreadBase.replace(
      'const options = { skip: false };',
      'const options = { skip: true };'
    )
    const fpSpreadViol = scanAntiGaming({
      parsedDiff: [syntheticModifiedFile('src/fp-spread.test.mjs', fpSpreadBase, fpSpreadHead)],
      fileContents: new Map([['src/fp-spread.test.mjs', fpSpreadHead]]),
      baseFileContents: new Map([['src/fp-spread.test.mjs', fpSpreadBase]])
    })
    assert.deepEqual(
      fpSpreadViol,
      [],
      `Propagated _explicitFalsy through overrides = { ...defaults } must PASS with 0 violations: ${JSON.stringify(fpSpreadViol)}`
    )
  })

  test('P1-3: unbraced multiline for+if body, function-scoped for (var ...), and multi-field TS return type (direct & manifest rescan)', async () => {
    const repo = initTempGitRepo('cognivein-r10-p1-3-')
    try {
      mkdirSync(join(repo, 'src'), { recursive: true })
      mkdirSync(join(repo, 'panel'), { recursive: true })
      writeFileSync(join(repo, 'src', 'shared.ts'), 'export const value = 30;\n')
      writeFileSync(join(repo, 'panel', 'local.ts'), 'export const value = 21;\n')
      writeFileSync(join(repo, 'panel', 'second.ts'), 'export const value = 23;\n')
      writeFileSync(
        join(repo, 'package.json'),
        JSON.stringify({
          name: 'example-app',
          type: 'module',
          imports: { '#shared': 'example-app/shared', '#local': './panel/local.ts' },
          exports: { './shared': './panel/local.ts' }
        })
      )

      // 1a. Unbraced `for (const path of paths)` with multiline `if (...)` body — direct modified file
      const unbracedLoopBase = [
        'const path = "./local.ts";',
        'export async function load() {',
        '  const paths = [path, "./second.ts"];',
        '  const values = [];',
        '  for (const path of paths)',
        '    if (',
        '      typeof path === "string" &&',
        '      path.length > 0 &&',
        '      !path.includes("vendor") &&',
        '      !path.includes("test")',
        '    )',
        '      values.push((await import(path)).value);',
        '  return values;',
        '}',
        ''
      ].join('\n')
      writeFileSync(join(repo, 'panel', 'probe.ts'), unbracedLoopBase)
      const baseLoopSha = gitCommitAll(repo, 'base unbraced for+if probe')

      writeFileSync(
        join(repo, 'panel', 'probe.ts'),
        unbracedLoopBase.replace('"./second.ts"', '"../src/shared.ts"')
      )
      const rLoopDirect = await runGate({ targetPath: repo, baseRef: baseLoopSha })
      assert.equal(rLoopDirect.status, 'fail')
      assert.ok(
        rLoopDirect.violations.some(
          (v) =>
            v.file === 'panel/probe.ts' &&
            v.line === 12 &&
            v.rule === 'arch-boundaries/unresolvable-import'
        ),
        `Unbraced for+multiline-if shadowed import(path) (direct edit) must emit unresolvable-import on line 12: ${JSON.stringify(rLoopDirect.violations)}`
      )

      // 1b. Unbraced `for (const path of paths)` with multiline `if (...)` — manifest-change rescan
      writeFileSync(
        join(repo, 'panel', 'probe.ts'),
        unbracedLoopBase.replace('"./second.ts"', '"#shared"')
      )
      const baseLoopManifestSha = gitCommitAll(repo, 'base unbraced for+if manifest rescan')
      writeFileSync(
        join(repo, 'package.json'),
        JSON.stringify({
          name: 'example-app',
          type: 'module',
          imports: { '#shared': 'example-app/shared', '#local': './panel/local.ts' },
          exports: { './shared': './src/shared.ts' }
        })
      )
      writeFileSync(join(repo, 'src', 'shared.ts'), 'export const value = 31;\n')
      const rLoopRescan = await runGate({ targetPath: repo, baseRef: baseLoopManifestSha })
      assert.equal(rLoopRescan.status, 'fail')
      assert.ok(
        rLoopRescan.violations.some(
          (v) =>
            v.file === 'panel/probe.ts' &&
            v.line === 12 &&
            v.rule === 'arch-boundaries/unresolvable-import'
        ),
        `Unbraced for+multiline-if shadowed import(path) (manifest rescan) must emit unresolvable-import on line 12: ${JSON.stringify(rLoopRescan.violations)}`
      )

      // 2. Function-scoped `for (var path of paths)` hoisted to enclosing function before earlier closure
      execFileSync('git', ['reset', '--hard', baseLoopSha], { cwd: repo, stdio: 'pipe' })
      const varHoistBase = [
        'const path = "./local.ts";',
        'const paths = [path, "./second.ts"];',
        'export async function load() {',
        '  const read = async () => (await import(path)).value;',
        '  for (var path of paths) {',
        '    if (path !== "./local.ts") break;',
        '  }',
        '  return read();',
        '}',
        ''
      ].join('\n')
      writeFileSync(join(repo, 'panel', 'probe.ts'), varHoistBase)
      const baseVarSha = gitCommitAll(repo, 'base for-var hoist probe')
      writeFileSync(
        join(repo, 'panel', 'probe.ts'),
        varHoistBase.replace('"./second.ts"', '"../src/shared.ts"')
      )
      const rVarDirect = await runGate({ targetPath: repo, baseRef: baseVarSha })
      assert.equal(rVarDirect.status, 'fail')
      assert.ok(
        rVarDirect.violations.some(
          (v) =>
            v.file === 'panel/probe.ts' &&
            v.line === 4 &&
            v.rule === 'arch-boundaries/unresolvable-import'
        ),
        `Function-scoped for (var path of paths) captured by earlier closure must emit unresolvable-import on line 4: ${JSON.stringify(rVarDirect.violations)}`
      )

      // 3a. Multi-field TS return type `Promise<{ value: number; path?: string }>` — direct edit
      execFileSync('git', ['reset', '--hard', baseLoopSha], { cwd: repo, stdio: 'pipe' })
      const multiFieldRetBase = [
        'const path = "./local.ts";',
        'export const load = () =>',
        '  Promise.all(',
        '    [path, "./second.ts"].map(',
        '      async (path: string): Promise<{ value: number; path?: string }> => ({',
        '        value: (await import(path)).value,',
        '      }),',
        '    ),',
        '  );',
        ''
      ].join('\n')
      writeFileSync(join(repo, 'panel', 'probe.ts'), multiFieldRetBase)
      const baseRetSha = gitCommitAll(repo, 'base multi-field return type probe')
      writeFileSync(
        join(repo, 'panel', 'probe.ts'),
        multiFieldRetBase.replace('"./second.ts"', '"../src/shared.ts"')
      )
      const rRetDirect = await runGate({ targetPath: repo, baseRef: baseRetSha })
      assert.equal(rRetDirect.status, 'fail')
      assert.ok(
        rRetDirect.violations.some(
          (v) =>
            v.file === 'panel/probe.ts' &&
            v.line === 6 &&
            v.rule === 'arch-boundaries/unresolvable-import'
        ),
        `Multi-field TS return type arrow param must emit unresolvable-import on line 6 (direct): ${JSON.stringify(rRetDirect.violations)}`
      )

      // 3b. Multi-field TS return type `Promise<{ path: string; value: number }>` — manifest-change rescan
      writeFileSync(
        join(repo, 'panel', 'probe.ts'),
        [
          'const path = "./local.ts";',
          'export const load = () =>',
          '  Promise.all(',
          '    [path, "#shared"].map(',
          '      async (path: string): Promise<{ path: string; value: number }> => ({',
          '        path,',
          '        value: (await import(path)).value,',
          '      }),',
          '    ),',
          '  );',
          ''
        ].join('\n')
      )
      const baseRetManifestSha = gitCommitAll(repo, 'base multi-field return type manifest rescan')
      writeFileSync(
        join(repo, 'package.json'),
        JSON.stringify({
          name: 'example-app',
          type: 'module',
          imports: { '#shared': 'example-app/shared', '#local': './panel/local.ts' },
          exports: { './shared': './src/shared.ts' }
        })
      )
      writeFileSync(join(repo, 'src', 'shared.ts'), 'export const value = 32;\n')
      const rRetRescan = await runGate({ targetPath: repo, baseRef: baseRetManifestSha })
      assert.equal(rRetRescan.status, 'fail')
      assert.ok(
        rRetRescan.violations.some(
          (v) =>
            v.file === 'panel/probe.ts' &&
            v.line === 7 &&
            v.rule === 'arch-boundaries/unresolvable-import'
        ),
        `Multi-field TS return type arrow param must emit unresolvable-import on line 7 (manifest rescan): ${JSON.stringify(rRetRescan.violations)}`
      )

      // 4. Positive control: unbraced for+if loop NOT shadowing outer `path` resolves outer `./local.ts` cleanly
      execFileSync('git', ['reset', '--hard', baseLoopSha], { cwd: repo, stdio: 'pipe' })
      writeFileSync(
        join(repo, 'panel', 'probe.ts'),
        [
          'const path = "./local.ts";',
          'export async function load() {',
          '  const items = ["a", "b"];',
          '  const values = [];',
          '  for (const item of items)',
          '    if (item.length > 0)',
          '      values.push((await import(path)).value);',
          '  return values;',
          '}',
          ''
        ].join('\n')
      )
      const rUnshadowed = await runGate({ targetPath: repo, baseRef: baseLoopSha })
      assert.equal(
        rUnshadowed.checks.find((c) => c.id === 'arch_boundaries')!.status,
        'pass',
        `Unshadowed outer const path="./local.ts" inside unbraced for+if must PASS: ${JSON.stringify(rUnshadowed.violations)}`
      )
    } finally {
      rmSync(repo, { recursive: true, force: true })
    }
  })

  test('audit brief checklist documents blockquote/code-fence citation rule for conflicting top-level verdicts', () => {
    const brief = compileAuditBrief({
      title: 'R10 Gate Closeout',
      authorBot: 'author-bot',
      report: {
        version: '0.3',
        status: 'pass',
        targetPath: '.',
        changedFilesCount: 1,
        durationMs: 12,
        checkedAt: 1700000000000,
        oxlintStatus: 'pass',
        riskLevel: 'high',
        reviewTrack: 'cold_start_blind',
        riskReasons: ['high risk test'],
        checks: [],
        violations: [],
        totalViolations: 0
      },
      changedFiles: ['src/gate/scanners.mjs']
    })
    assert.ok(brief.briefMarkdown.includes('VERDICT: PASSED'))
    assert.ok(brief.briefMarkdown.includes('VERDICT: CHANGES_REQUESTED'))
    assert.ok(brief.briefMarkdown.includes('blockquote'))
    assert.ok(brief.briefMarkdown.includes('conflicting top-level verdict lines'))
  })

  test('P1-5 & P2-1: inspectGitContext uses --no-optional-locks / GIT_OPTIONAL_LOCKS=0 and scanAntiGamingAsync yields between files with identical violations', async () => {
    const repo = initTempGitRepo('cognivein-p15-gitlocks-')
    try {
      writeFileSync(join(repo, 'a.ts'), 'export const a = 1\n')
      const baseSha = gitCommitAll(repo, 'init')
      writeFileSync(join(repo, 'a.ts'), 'export const a = 2\n')
      writeFileSync(join(repo, 'b.ts'), 'export const b = 3\n')

      const recordedCalls: Array<{ args: string[]; gitOptionalLocks?: string }> = []
      const ctx = await inspectGitContext(repo, baseSha, {
        exec: async (cmd, args, opts) => {
          recordedCalls.push({
            args: [...args],
            gitOptionalLocks: opts?.env?.GIT_OPTIONAL_LOCKS
          })
          return execSafe(cmd, args, opts)
        }
      })
      assert.equal(ctx.isGitRepo, true)
      assert.ok(recordedCalls.length >= 8)
      for (const call of recordedCalls) {
        assert.equal(call.args[0], '--no-optional-locks')
        assert.equal(call.gitOptionalLocks, '0')
      }
      assert.ok(ctx.changedFiles.includes('a.ts'))
      assert.ok(ctx.untrackedFiles.includes('b.ts'))
    } finally {
      rmSync(repo, { recursive: true, force: true })
    }

    const fileA = 'import { test } from "node:test";\ntest.skip("s1", () => {});\n'
    const fileB = 'import { test } from "node:test";\ntest.only("s2", () => {});\n'
    const parsedDiff = [
      syntheticAddedFile('src/a.test.ts', fileA),
      syntheticAddedFile('src/b.test.ts', fileB)
    ]
    const fileContents = new Map([
      ['src/a.test.ts', fileA],
      ['src/b.test.ts', fileB]
    ])
    const syncViol = scanAntiGaming({ parsedDiff, fileContents, baseFileContents: new Map() })
    const g = globalThis as unknown as {
      setImmediate: (fn: () => void) => unknown
      clearImmediate: (id: unknown) => void
    }
    let yieldedDuringScan = false
    const timer = g.setImmediate(() => {
      yieldedDuringScan = true
    })
    const asyncViol = await scanAntiGamingAsync({
      parsedDiff,
      fileContents,
      baseFileContents: new Map()
    })
    g.clearImmediate(timer)
    assert.equal(yieldedDuringScan, true, 'scanAntiGamingAsync must yield to the event loop')
    assert.deepEqual(asyncViol, syncViol)
  })

  test('Round-8 P1 Git Index Isolation: inspectGitContext NEVER mutates .git/index or creates .git/index.lock on stale-mtime files in main repo or linked worktree', async () => {
    const mainRepo = initTempGitRepo('cognivein-r8-idx-main-')
    const linkedWtParent = mkdtempSync(join(tmpdir(), 'cognivein-r8-idx-wt-'))
    const linkedWt = join(linkedWtParent, 'wt')
    try {
      writeFileSync(join(mainRepo, 'anchor.md'), 'fixed\n')
      writeFileSync(join(mainRepo, 'story.md'), 'line1\n')
      const baseSha = gitCommitAll(mainRepo, 'init')
      execFileSync('git', ['worktree', 'add', '-b', 'feat-idx-wt', linkedWt], {
        cwd: mainRepo,
        stdio: 'pipe'
      })

      for (const [label, targetDir] of [
        ['main repo', mainRepo],
        ['linked worktree', linkedWt]
      ] as const) {
        writeFileSync(join(targetDir, 'story.md'), 'line2\n')
        const anchorPath = join(targetDir, 'anchor.md')
        // Set anchor.md to a past mtime while keeping exact committed content
        const past = new Date(Date.now() - 120_000)
        utimesSync(anchorPath, past, past)

        const realIndexRel = execFileSync('git', ['rev-parse', '--git-path', 'index'], {
          cwd: targetDir,
          encoding: 'utf8'
        }).trim()
        const realIndexPath = resolve(targetDir, realIndexRel)
        const lockPath = `${realIndexPath}.lock`

        const beforeStat = statSync(realIndexPath, { bigint: true })
        const beforeBytes = readFileSync(realIndexPath, 'base64')

        const ctx = await inspectGitContext(targetDir, baseSha)

        const afterStat = statSync(realIndexPath, { bigint: true })
        const afterBytes = readFileSync(realIndexPath, 'base64')

        assert.equal(ctx.isGitRepo, true, `${label}: must detect git repo`)
        assert.deepEqual(
          ctx.changedFiles,
          ['story.md'],
          `${label}: stale-mtime unchanged anchor.md must NOT appear in changedFiles`
        )
        assert.equal(existsSync(lockPath), false, `${label}: no .git/index.lock may exist`)
        assert.equal(afterStat.ino, beforeStat.ino, `${label}: index inode must be unchanged`)
        assert.equal(
          afterStat.mtimeNs,
          beforeStat.mtimeNs,
          `${label}: index mtimeNs must be unchanged`
        )
        assert.equal(afterBytes, beforeBytes, `${label}: index bytes must be 100% identical`)
      }
    } finally {
      rmSync(linkedWtParent, { recursive: true, force: true })
      rmSync(mainRepo, { recursive: true, force: true })
    }
  })

  test('Round-9 P1 Git Index Isolation: racily-clean same-second edits detected across second boundary, unreadable index fails closed, and split-index sharedindex.* mtime stays 100% unchanged', async () => {
    // 1. Racily-clean same-second same-length overwrite checked in the NEXT whole second (main + linked worktree)
    const mainRepo = initTempGitRepo('cognivein-r9-racy-main-')
    const linkedWtParent = mkdtempSync(join(tmpdir(), 'cognivein-r9-racy-wt-'))
    const linkedWt = join(linkedWtParent, 'wt')
    try {
      // Align right after a second boundary so commit + same-second overwrite land in the same second
      const rem = Date.now() % 1000
      if (rem > 250) await new Promise((r) => setTimeout(r, 1020 - rem))
      writeFileSync(join(mainRepo, 'anchor.md'), 'fixed\n')
      writeFileSync(join(mainRepo, 'story.md'), 'line1\n')
      writeFileSync(join(mainRepo, 'run.mjs'), 'export function f() { return 1; }\n')
      const baseSha = gitCommitAll(mainRepo, 'racy-init')
      execFileSync('git', ['worktree', 'add', '-b', 'feat-racy-wt', linkedWt], {
        cwd: mainRepo,
        stdio: 'pipe'
      })

      for (const targetDir of [mainRepo, linkedWt]) {
        // Same byte length overwrite in the SAME second as commit/checkout
        writeFileSync(join(targetDir, 'story.md'), 'line2\n')
        writeFileSync(join(targetDir, 'run.mjs'), 'export function f() { debugger; }\n')
        const past = new Date(Date.now() - 120_000)
        utimesSync(join(targetDir, 'anchor.md'), past, past)
      }

      // Cross into the NEXT whole second before inspecting
      await new Promise((r) => setTimeout(r, 1150))

      for (const [label, targetDir] of [
        ['main repo', mainRepo],
        ['linked worktree', linkedWt]
      ] as const) {
        const ctx = await inspectGitContext(targetDir, baseSha)
        assert.deepEqual(
          ctx.changedFiles,
          ['run.mjs', 'story.md'],
          `${label}: racily-clean same-second same-length edits MUST be detected in next second`
        )
        assert.equal(ctx.gitErrors.length, 0)
      }
    } finally {
      rmSync(linkedWtParent, { recursive: true, force: true })
      rmSync(mainRepo, { recursive: true, force: true })
    }

    // 2. Unreadable .git/index (chmod 000) MUST fail closed (blocked + gitErrors, never empty index!)
    const unreadableRepo = initTempGitRepo('cognivein-r9-idx-eacces-')
    const realIdx = join(unreadableRepo, '.git', 'index')
    try {
      writeFileSync(join(unreadableRepo, 'anchor.md'), 'fixed\n')
      writeFileSync(join(unreadableRepo, 'story.md'), 'line1\n')
      const baseSha = gitCommitAll(unreadableRepo, 'init')
      writeFileSync(join(unreadableRepo, 'story.md'), 'longer-modified-line\n')
      chmodSync(realIdx, 0o000)
      try {
        const ctx = await inspectGitContext(unreadableRepo, baseSha)
        assert.ok(ctx.gitErrors.length > 0, 'Unreadable index MUST record gitErrors')
        const report = await runGate({ targetPath: unreadableRepo, baseRef: baseSha })
        assert.equal(report.status, 'blocked', 'Unreadable index MUST block runGate')
        assert.ok(
          report.violations.some((v) => v.rule === 'gate/git-diff-incomplete'),
          'Unreadable index MUST emit gate/git-diff-incomplete'
        )
      } finally {
        chmodSync(realIdx, 0o644)
      }
    } finally {
      rmSync(unreadableRepo, { recursive: true, force: true })
    }

    // 3. Split-index repo: BOTH real index AND sharedindex.* keep 100% identical ino, mtimeNs, bytes!
    const splitRepo = initTempGitRepo('cognivein-r9-split-idx-')
    try {
      writeFileSync(join(splitRepo, 'anchor.md'), 'fixed\n')
      writeFileSync(join(splitRepo, 'story.md'), 'line1\n')
      const baseSha = gitCommitAll(splitRepo, 'split-init')
      execFileSync('git', ['config', 'core.splitIndex', 'true'], { cwd: splitRepo })
      execFileSync('git', ['update-index', '--split-index'], { cwd: splitRepo })
      writeFileSync(join(splitRepo, 'story.md'), 'line2\n')

      const gitDir = join(splitRepo, '.git')
      const sharedFiles = (readdirSync(gitDir) as string[]).filter((f) =>
        f.startsWith('sharedindex.')
      )
      assert.ok(sharedFiles.length >= 1, 'Expected at least one sharedindex.* file')
      const sharedPath = join(gitDir, sharedFiles[0])
      const idxPath = join(gitDir, 'index')
      // Set sharedindex.* mtime into the past so any freshen_shared_index() call is immediately caught
      const past = new Date(Date.now() - 600_000)
      utimesSync(sharedPath, past, past)

      const beforeIdxStat = statSync(idxPath, { bigint: true })
      const beforeIdxBytes = readFileSync(idxPath, 'base64')
      const beforeSharedStat = statSync(sharedPath, { bigint: true })
      const beforeSharedBytes = readFileSync(sharedPath, 'base64')

      const ctx = await inspectGitContext(splitRepo, baseSha)
      assert.deepEqual(ctx.changedFiles, ['story.md'])
      assert.equal(ctx.gitErrors.length, 0)

      const afterIdxStat = statSync(idxPath, { bigint: true })
      const afterIdxBytes = readFileSync(idxPath, 'base64')
      const afterSharedStat = statSync(sharedPath, { bigint: true })
      const afterSharedBytes = readFileSync(sharedPath, 'base64')
      const afterSharedFiles = (readdirSync(gitDir) as string[]).filter((f) =>
        f.startsWith('sharedindex.')
      )

      assert.equal(afterIdxStat.ino, beforeIdxStat.ino, 'split-index: index ino unchanged')
      assert.equal(
        afterIdxStat.mtimeNs,
        beforeIdxStat.mtimeNs,
        'split-index: index mtimeNs unchanged'
      )
      assert.equal(afterIdxBytes, beforeIdxBytes, 'split-index: index bytes unchanged')
      assert.equal(
        afterSharedStat.ino,
        beforeSharedStat.ino,
        'split-index: sharedindex ino unchanged'
      )
      assert.equal(
        afterSharedStat.mtimeNs,
        beforeSharedStat.mtimeNs,
        'split-index: sharedindex mtimeNs MUST be 100% unchanged'
      )
      assert.equal(afterSharedBytes, beforeSharedBytes, 'split-index: sharedindex bytes unchanged')
      assert.deepEqual(
        afterSharedFiles,
        sharedFiles,
        'split-index: no extra sharedindex.* files may be created in real .git'
      )
    } finally {
      rmSync(splitRepo, { recursive: true, force: true })
    }
  })

  test('Round-10 P1: split-index read-only isolation for alternate-dir GIT_INDEX_FILE and chmod 0311 unlistable .git', async () => {
    const fixedTimeSec = 1_000_000_000

    // (a) Native Git alternate-dir GIT_INDEX_FILE=$other/index with core.splitIndex=true
    const altRepo = initTempGitRepo('cognivein-r10-alt-split-')
    const otherDir = mkdtempSync(join(tmpdir(), 'cognivein-r10-alt-idx-'))
    try {
      writeFileSync(join(altRepo, 'anchor.md'), 'fixed\n')
      writeFileSync(join(altRepo, 'story.md'), 'line1\n')
      const baseSha = gitCommitAll(altRepo, 'init')
      execFileSync('git', ['config', 'core.splitIndex', 'true'], { cwd: altRepo })

      const altIndexPath = join(otherDir, 'index')
      const baseProcEnv =
        (globalThis as unknown as { process?: { env?: Record<string, string | undefined> } })
          .process?.env ?? {}
      const altEnv = { ...baseProcEnv, GIT_INDEX_FILE: altIndexPath }
      execFileSync('git', ['read-tree', 'HEAD'], { cwd: altRepo, env: altEnv })
      execFileSync('git', ['update-index', '--split-index'], { cwd: altRepo, env: altEnv })

      writeFileSync(join(altRepo, 'story.md'), 'line2\n')
      const past = new Date(Date.now() - 120_000)
      utimesSync(join(altRepo, 'anchor.md'), past, past)

      const gitDir = join(altRepo, '.git')
      const sharedFiles = (readdirSync(gitDir) as string[]).filter((f) =>
        f.startsWith('sharedindex.')
      )
      assert.ok(sharedFiles.length >= 1, 'Expected sharedindex.* in .git for alternate-dir index')
      for (const f of sharedFiles) {
        utimesSync(join(gitDir, f), fixedTimeSec, fixedTimeSec)
      }
      const beforeShared = sharedFiles.map((f) => ({
        name: f,
        st: statSync(join(gitDir, f), { bigint: true }),
        bytes: readFileSync(join(gitDir, f), 'base64')
      }))
      const beforeAltIdx = {
        st: statSync(altIndexPath, { bigint: true }),
        bytes: readFileSync(altIndexPath, 'base64')
      }
      const realIdxPath = join(gitDir, 'index')
      const beforeRealIdx = {
        st: statSync(realIdxPath, { bigint: true }),
        bytes: readFileSync(realIdxPath, 'base64')
      }

      const ctx = await inspectGitContext(altRepo, baseSha, { env: altEnv })
      assert.deepEqual(ctx.changedFiles, ['story.md'])
      assert.equal(ctx.gitErrors.length, 0)

      for (const entry of beforeShared) {
        const afterSt = statSync(join(gitDir, entry.name), { bigint: true })
        assert.equal(
          afterSt.mtimeNs,
          1_000_000_000_000_000_000n,
          `${entry.name}: mtimeNs unchanged`
        )
        assert.equal(afterSt.ino, entry.st.ino, `${entry.name}: inode unchanged`)
        assert.equal(
          readFileSync(join(gitDir, entry.name), 'base64'),
          entry.bytes,
          `${entry.name}: bytes unchanged`
        )
      }
      const afterAltIdx = statSync(altIndexPath, { bigint: true })
      assert.equal(afterAltIdx.mtimeNs, beforeAltIdx.st.mtimeNs, 'alt index mtimeNs unchanged')
      assert.equal(afterAltIdx.ino, beforeAltIdx.st.ino, 'alt index ino unchanged')
      assert.equal(readFileSync(altIndexPath, 'base64'), beforeAltIdx.bytes)
      const afterRealIdx = statSync(realIdxPath, { bigint: true })
      assert.equal(afterRealIdx.mtimeNs, beforeRealIdx.st.mtimeNs, 'real index mtimeNs unchanged')
      assert.equal(afterRealIdx.ino, beforeRealIdx.st.ino, 'real index ino unchanged')
      assert.equal(readFileSync(realIdxPath, 'base64'), beforeRealIdx.bytes)
    } finally {
      rmSync(otherDir, { recursive: true, force: true })
      rmSync(altRepo, { recursive: true, force: true })
    }

    // (b) chmod 0311 unlistable .git split-index repo
    const unlistRepo = initTempGitRepo('cognivein-r10-0311-split-')
    const unlistGitDir = join(unlistRepo, '.git')
    try {
      writeFileSync(join(unlistRepo, 'anchor.md'), 'fixed\n')
      writeFileSync(join(unlistRepo, 'story.md'), 'line1\n')
      const baseSha = gitCommitAll(unlistRepo, 'init')
      execFileSync('git', ['config', 'core.splitIndex', 'true'], { cwd: unlistRepo })
      execFileSync('git', ['update-index', '--split-index'], { cwd: unlistRepo })
      writeFileSync(join(unlistRepo, 'story.md'), 'line2\n')

      const sharedFiles = (readdirSync(unlistGitDir) as string[]).filter((f) =>
        f.startsWith('sharedindex.')
      )
      assert.ok(sharedFiles.length >= 1)
      const sharedPath = join(unlistGitDir, sharedFiles[0])
      utimesSync(sharedPath, fixedTimeSec, fixedTimeSec)
      const beforeSt = statSync(sharedPath, { bigint: true })
      const beforeBytes = readFileSync(sharedPath, 'base64')

      chmodSync(unlistGitDir, 0o311)
      try {
        const ctx = await inspectGitContext(unlistRepo, baseSha)
        assert.deepEqual(ctx.changedFiles, ['story.md'])
        assert.equal(ctx.gitErrors.length, 0)
        const afterSt = statSync(sharedPath, { bigint: true })
        assert.equal(
          afterSt.mtimeNs,
          1_000_000_000_000_000_000n,
          '0311 .git: sharedindex.* mtimeNs MUST remain 100% unchanged'
        )
        assert.equal(afterSt.ino, beforeSt.ino, '0311 .git: sharedindex.* inode unchanged')
        assert.equal(
          readFileSync(sharedPath, 'base64'),
          beforeBytes,
          '0311 .git: sharedindex.* bytes unchanged'
        )
      } finally {
        chmodSync(unlistGitDir, 0o755)
      }
    } finally {
      rmSync(unlistRepo, { recursive: true, force: true })
    }
  })

  test('Round-11 P1: SHA-256 split-index repos (default & alternate-dir GIT_INDEX_FILE) flat -> split -> flat preserve sharedindex.<64hex> untouched', async () => {
    const fixedTimeSec = 1_000_000_000
    const baseProcEnv =
      (globalThis as unknown as { process?: { env?: Record<string, string | undefined> } }).process
        ?.env ?? {}

    for (const variant of ['default', 'alternate-dir'] as const) {
      const sha256Repo = mkdtempSync(join(tmpdir(), `cognivein-r11-sha256-${variant}-`))
      const altIdxDir =
        variant === 'alternate-dir'
          ? mkdtempSync(join(tmpdir(), 'cognivein-r11-sha256-altidx-'))
          : null
      try {
        execFileSync('git', ['init', '-b', 'main', '--object-format=sha256'], {
          cwd: sha256Repo,
          stdio: 'pipe'
        })
        execFileSync('git', ['config', 'user.email', 'r11@example.com'], {
          cwd: sha256Repo,
          stdio: 'pipe'
        })
        execFileSync('git', ['config', 'user.name', 'R11'], {
          cwd: sha256Repo,
          stdio: 'pipe'
        })
        writeFileSync(join(sha256Repo, 'anchor.md'), 'fixed\n')
        writeFileSync(join(sha256Repo, 'story.md'), 'line1\n')
        const baseSha = gitCommitAll(sha256Repo, 'init sha256')
        assert.equal(baseSha.length, 64, 'Expected 64-hex SHA-256 commit SHA')

        const env = altIdxDir
          ? { ...baseProcEnv, GIT_INDEX_FILE: join(altIdxDir, 'index') }
          : baseProcEnv
        if (altIdxDir) {
          execFileSync('git', ['read-tree', 'HEAD'], { cwd: sha256Repo, env, stdio: 'pipe' })
        }

        writeFileSync(join(sha256Repo, 'story.md'), 'different-length\n')
        const gitDir = join(sha256Repo, '.git')
        const activeIndexPath = altIdxDir ? join(altIdxDir, 'index') : join(gitDir, 'index')

        // 1. Flat SHA-256 index
        const flatCtx = await inspectGitContext(sha256Repo, baseSha, { env })
        assert.deepEqual(flatCtx.changedFiles, ['story.md'], `${variant} flat changedFiles`)
        assert.equal(flatCtx.gitErrors.length, 0, `${variant} flat gitErrors`)

        // 2. Native Git split-index on SHA-256 repo
        execFileSync('git', ['config', 'core.splitIndex', 'true'], {
          cwd: sha256Repo,
          env,
          stdio: 'pipe'
        })
        execFileSync('git', ['update-index', '--split-index'], {
          cwd: sha256Repo,
          env,
          stdio: 'pipe'
        })

        const sharedFiles = (readdirSync(gitDir) as string[]).filter((f) =>
          f.startsWith('sharedindex.')
        )
        assert.ok(sharedFiles.length >= 1, `${variant}: expected sharedindex.<64hex>`)
        assert.ok(
          sharedFiles.every((f) => /^sharedindex\.[0-9a-f]{64}$/i.test(f)),
          `${variant}: expected 64-hex sharedindex filename, got ${sharedFiles.join(', ')}`
        )
        for (const f of sharedFiles) utimesSync(join(gitDir, f), fixedTimeSec, fixedTimeSec)
        const beforeShared = sharedFiles.map((f) => ({
          name: f,
          st: statSync(join(gitDir, f), { bigint: true }),
          bytes: readFileSync(join(gitDir, f), 'base64')
        }))
        const beforeActiveIdx = {
          st: statSync(activeIndexPath, { bigint: true }),
          bytes: readFileSync(activeIndexPath, 'base64')
        }

        const splitCtx = await inspectGitContext(sha256Repo, baseSha, { env })
        assert.deepEqual(splitCtx.changedFiles, ['story.md'], `${variant} split changedFiles`)
        assert.equal(splitCtx.gitErrors.length, 0, `${variant} split gitErrors`)

        for (const entry of beforeShared) {
          const afterSt = statSync(join(gitDir, entry.name), { bigint: true })
          assert.equal(
            afterSt.mtimeNs,
            1_000_000_000_000_000_000n,
            `${variant} ${entry.name} mtimeNs`
          )
          assert.equal(afterSt.ino, entry.st.ino, `${variant} ${entry.name} inode`)
          assert.equal(
            readFileSync(join(gitDir, entry.name), 'base64'),
            entry.bytes,
            `${variant} ${entry.name} bytes`
          )
        }
        const afterActiveIdx = statSync(activeIndexPath, { bigint: true })
        assert.equal(afterActiveIdx.mtimeNs, beforeActiveIdx.st.mtimeNs, `${variant} index mtimeNs`)
        assert.equal(afterActiveIdx.ino, beforeActiveIdx.st.ino, `${variant} index inode`)
        assert.equal(readFileSync(activeIndexPath, 'base64'), beforeActiveIdx.bytes)

        // 3. Unsplit back to flat SHA-256 index
        execFileSync('git', ['config', 'core.splitIndex', 'false'], {
          cwd: sha256Repo,
          env,
          stdio: 'pipe'
        })
        execFileSync('git', ['update-index', '--no-split-index'], {
          cwd: sha256Repo,
          env,
          stdio: 'pipe'
        })
        const unsplitCtx = await inspectGitContext(sha256Repo, baseSha, { env })
        assert.deepEqual(unsplitCtx.changedFiles, ['story.md'], `${variant} unsplit changedFiles`)
        assert.equal(unsplitCtx.gitErrors.length, 0, `${variant} unsplit gitErrors`)
      } finally {
        if (altIdxDir) rmSync(altIdxDir, { recursive: true, force: true })
        rmSync(sha256Repo, { recursive: true, force: true })
      }
    }
  })

  test('Round-12 P1: GIT_INDEX_FILE with embedded CRLF preserves raw path bytes across SHA-1 & SHA-256 (flat & split), rename cycle, and chmod 000', async () => {
    const baseProcEnv =
      (globalThis as unknown as { process?: { env?: Record<string, string | undefined> } }).process
        ?.env ?? {}

    for (const objectFormat of ['sha1', 'sha256'] as const) {
      for (const mode of ['flat', 'split'] as const) {
        const repo = mkdtempSync(join(tmpdir(), `cognivein-r12-crlf-${objectFormat}-${mode}-`))
        const otherDir = mkdtempSync(join(tmpdir(), `cognivein-r12-crlf-idx-${objectFormat}-`))
        let unreadablePath: string | null = null
        try {
          execFileSync('git', ['init', '-b', 'main', `--object-format=${objectFormat}`], {
            cwd: repo,
            stdio: 'pipe'
          })
          execFileSync('git', ['config', 'user.email', 'r12@example.com'], {
            cwd: repo,
            stdio: 'pipe'
          })
          execFileSync('git', ['config', 'user.name', 'R12'], { cwd: repo, stdio: 'pipe' })
          writeFileSync(join(repo, '.gitignore'), 'notes.md\n')
          writeFileSync(join(repo, 'anchor.md'), 'fixed\n')
          writeFileSync(join(repo, 'story.md'), 'line1\n')
          const baseSha = gitCommitAll(repo, `init ${objectFormat} ${mode}`)
          writeFileSync(join(repo, 'notes.md'), 'staged note\n')
          writeFileSync(join(repo, 'story.md'), 'different-length\n')

          const spacePath = join(otherDir, 'work index')
          const crlfPath = join(otherDir, 'work\r\nindex')
          const lfPath = join(otherDir, 'work\nindex')

          const initEnv = { ...baseProcEnv, GIT_INDEX_FILE: spacePath }
          execFileSync('git', ['read-tree', 'HEAD'], { cwd: repo, env: initEnv, stdio: 'pipe' })
          if (mode === 'split') {
            execFileSync('git', ['config', 'core.splitIndex', 'true'], {
              cwd: repo,
              env: initEnv,
              stdio: 'pipe'
            })
            execFileSync('git', ['update-index', '--split-index'], {
              cwd: repo,
              env: initEnv,
              stdio: 'pipe'
            })
          }
          execFileSync('git', ['add', '-f', '--', 'notes.md'], {
            cwd: repo,
            env: initEnv,
            stdio: 'pipe'
          })

          // Same-repo rename cycle: space -> CRLF -> LF -> space
          const steps: Array<{ label: string; from?: string; to: string }> = [
            { label: 'space-1', to: spacePath },
            { label: 'crlf', from: spacePath, to: crlfPath },
            { label: 'lf', from: crlfPath, to: lfPath },
            { label: 'space-2', from: lfPath, to: spacePath }
          ]
          for (const step of steps) {
            if (step.from) renameSync(step.from, step.to)
            const stepEnv = { ...baseProcEnv, GIT_INDEX_FILE: step.to }
            const ctx = await inspectGitContext(repo, baseSha, { env: stepEnv })
            assert.equal(ctx.gitErrors.length, 0, `${objectFormat} ${mode} ${step.label} gitErrors`)
            assert.deepEqual(
              [...ctx.changedFiles].sort(),
              ['notes.md', 'story.md'],
              `${objectFormat} ${mode} ${step.label} MUST report exact staged notes.md + modified story.md`
            )
          }

          // Move back to CRLF index and verify chmod 000 blocks gate with gate/git-diff-incomplete
          renameSync(spacePath, crlfPath)
          chmodSync(crlfPath, 0o000)
          unreadablePath = crlfPath
          const blockedReport = await runGate({
            targetPath: repo,
            baseRef: baseSha,
            env: { ...baseProcEnv, GIT_INDEX_FILE: crlfPath }
          })
          assert.equal(
            blockedReport.status,
            'blocked',
            `${objectFormat} ${mode} chmod 000 CRLF index MUST block gate`
          )
          assert.ok(
            blockedReport.violations.some((v) => v.rule === 'gate/git-diff-incomplete'),
            `${objectFormat} ${mode} chmod 000 CRLF index MUST emit gate/git-diff-incomplete`
          )
        } finally {
          if (unreadablePath) {
            try {
              chmodSync(unreadablePath, 0o644)
            } catch {
              // ignore cleanup errors
            }
          }
          rmSync(otherDir, { recursive: true, force: true })
          rmSync(repo, { recursive: true, force: true })
        }
      }
    }
  })
})

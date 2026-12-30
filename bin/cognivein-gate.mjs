#!/usr/bin/env node
import { mkdirSync, writeFileSync } from 'node:fs'
import { dirname, resolve } from 'node:path'
import {
  ALLOWED_REQUIRE_TOOLS,
  assertSafePathInput,
  assertSafeRef,
  compileAuditBrief,
  runGateWithContext
} from '../src/gate/index.mjs'

function usage() {
  return [
    'Usage:',
    '  node bin/cognivein-gate.mjs check [--repo <dir>] [--base <ref>] [--require-tool <name>]... [--oxlint-path <path>] [--oxfmt-path <path>] [--tsc-path <path>] [--json]',
    '  node bin/cognivein-gate.mjs brief [--repo <dir>] [--base <ref>] [--author <bot>] [--title <str>] [--out <file>] [--require-tool <name>]... [--oxlint-path <path>] [--json]'
  ].join('\n')
}

function parseArgs(argv) {
  const [subcommand, ...rest] = argv
  if (!subcommand || subcommand === '-h' || subcommand === '--help') {
    return { help: true }
  }
  if (subcommand !== 'check' && subcommand !== 'brief') {
    throw new Error(`Unknown subcommand "${subcommand}"`)
  }

  const opts = {
    subcommand,
    repo: process.cwd(),
    base: undefined,
    requireTools: [],
    oxlintPath: undefined,
    oxfmtPath: undefined,
    tscPath: undefined,
    author: 'unknown',
    title: 'Branch Cold-Start Audit',
    out: undefined,
    json: false
  }

  const takeValue = (idx, flag) => {
    const val = rest[idx + 1]
    if (val === undefined || val.startsWith('--')) {
      throw new Error(`Missing value for ${flag}`)
    }
    return val
  }

  for (let i = 0; i < rest.length; i++) {
    const arg = rest[i]
    if (arg === '--json') {
      opts.json = true
    } else if (arg === '-h' || arg === '--help') {
      return { help: true }
    } else if (arg === '--repo') {
      opts.repo = assertSafePathInput(takeValue(i++, arg), '--repo')
    } else if (arg === '--base') {
      opts.base = assertSafeRef(takeValue(i++, arg))
    } else if (arg === '--require-tool') {
      const val = takeValue(i++, arg)
      const items = val
        .split(',')
        .map((s) => s.trim().toLowerCase())
        .filter(Boolean)
      if (items.length === 0) {
        throw new Error('Empty value for --require-tool')
      }
      for (const cleaned of items) {
        if (!ALLOWED_REQUIRE_TOOLS.has(cleaned)) {
          throw new Error(
            `Unknown --require-tool value "${cleaned}". Allowed: ${[...ALLOWED_REQUIRE_TOOLS].join(', ')}`
          )
        }
        opts.requireTools.push(cleaned)
      }
    } else if (arg === '--oxlint-path') {
      opts.oxlintPath = assertSafePathInput(takeValue(i++, arg), '--oxlint-path')
    } else if (arg === '--oxfmt-path') {
      opts.oxfmtPath = assertSafePathInput(takeValue(i++, arg), '--oxfmt-path')
    } else if (arg === '--tsc-path') {
      opts.tscPath = assertSafePathInput(takeValue(i++, arg), '--tsc-path')
    } else if (arg === '--author' && subcommand === 'brief') {
      opts.author = takeValue(i++, arg).trim() || 'unknown'
    } else if (arg === '--title' && subcommand === 'brief') {
      opts.title = takeValue(i++, arg).trim() || 'Branch Cold-Start Audit'
    } else if (arg === '--out' && subcommand === 'brief') {
      opts.out = assertSafePathInput(takeValue(i++, arg), '--out')
    } else {
      throw new Error(`Unknown or unsupported argument: ${arg}`)
    }
  }

  return opts
}

function formatHumanReport(report) {
  const lines = [
    `CogniVein 0-Token Gate v${report.version} — ${report.status.toUpperCase()}`,
    `Target: ${report.targetPath} | Base: ${report.baseRef || 'auto'} | Commit: ${report.commitSha || 'working-tree'}`,
    `Risk: ${report.riskLevel} (${report.reviewTrack}) | Changed files: ${report.changedFilesCount} | Total violations: ${report.totalViolations} | Duration: ${report.durationMs}ms`,
    '',
    'Checks:'
  ]
  for (const c of report.checks) {
    lines.push(
      `  [${c.status.toUpperCase().padEnd(4)}] ${c.id.padEnd(16)} (${c.durationMs}ms) — ${c.summary}`
    )
  }
  if (report.violations.length > 0) {
    lines.push('', `Top Violations (${report.violations.length}/${report.totalViolations}):`)
    for (const v of report.violations) {
      lines.push(`  - [${v.severity}] ${v.file}:${v.line} (${v.rule}) ${v.message}`)
    }
  }
  return lines.join('\n')
}

async function main() {
  let opts
  try {
    opts = parseArgs(process.argv.slice(2))
  } catch (e) {
    process.stderr.write(`Error: ${e instanceof Error ? e.message : String(e)}\n\n${usage()}\n`)
    process.exitCode = 2
    return
  }

  if (opts.help) {
    process.stdout.write(`${usage()}\n`)
    process.exitCode = 0
    return
  }

  try {
    const { report, changedFiles, diffStat, pinnedBaseSha, requireTools } =
      await runGateWithContext({
        targetPath: opts.repo,
        baseRef: opts.base,
        requireTools: opts.requireTools,
        oxlintPath: opts.oxlintPath,
        oxfmtPath: opts.oxfmtPath,
        tscPath: opts.tscPath
      })

    if (opts.subcommand === 'check') {
      if (opts.json) {
        process.stdout.write(`${JSON.stringify(report, null, 2)}\n`)
      } else {
        process.stdout.write(`${formatHumanReport(report)}\n`)
      }
      process.exitCode = report.status === 'pass' ? 0 : 1
      return
    }

    const auditBrief = compileAuditBrief({
      title: opts.title,
      authorBot: opts.author,
      report,
      changedFiles,
      diffStat,
      pinnedBaseSha,
      requireTools
    })

    let outPath
    if (opts.out) {
      outPath = resolve(opts.out)
      mkdirSync(dirname(outPath), { recursive: true })
      writeFileSync(outPath, auditBrief.briefMarkdown, 'utf8')
    }

    if (opts.json) {
      process.stdout.write(
        `${JSON.stringify(
          {
            ok: true,
            report,
            auditBrief,
            ...(outPath ? { outPath } : {})
          },
          null,
          2
        )}\n`
      )
    } else {
      process.stdout.write(auditBrief.briefMarkdown)
    }
    process.exitCode = 0
  } catch (e) {
    process.stderr.write(`Error: ${e instanceof Error ? e.message : String(e)}\n`)
    process.exitCode = 2
  }
}

await main()

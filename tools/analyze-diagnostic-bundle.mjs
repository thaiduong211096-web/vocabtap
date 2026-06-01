#!/usr/bin/env node

import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'

export function analyzeDiagnosticBundle(bundle) {
  const computed = bundle?.computed ?? {}
  const integrityLog = bundle?.integrityLog ?? null
  const summary = integrityLog?.summary ?? {}
  const warningCount = Number(computed.integrityWarningCount ?? summary.integrityWarnings?.length ?? 0)
  const ghostReviewCount = Number(computed.ghostReviewCount ?? summary.ghostReviews?.length ?? 0)
  const schedulerDivergenceCount = Number(computed.schedulerDivergenceCount ?? computed.v1V2DivergenceCount ?? summary.schedulerDivergence?.length ?? summary.v1V2Divergence?.length ?? 0)
  const wrongHiddenAsCorrectCount = Number(computed.wrongHiddenAsCorrectCount ?? summary.wrongHiddenAsCorrect?.length ?? 0)
  const schedulerPatchNotAppliedCount = Number(computed.schedulerPatchNotAppliedCount ?? computed.dryRunPatchNotAppliedCount ?? summary.schedulerPatchNotApplied?.length ?? summary.dryRunPatchNotApplied?.length ?? 0)
  const attemptInvariantFailures = Array.isArray(computed.attemptInvariantFailures) ? computed.attemptInvariantFailures : []
  const suspiciousWords = Array.isArray(computed.suspiciousRepeatedWords) ? computed.suspiciousRepeatedWords : []
  const poolCounts = computed.poolCounts && typeof computed.poolCounts === 'object' ? computed.poolCounts : {}
  const moiBadgeCount = computed.moiBadgeCount ?? computed.dailyNewlyTaggedCount
  const dailySummaryCount = computed.dailyNewlyTaggedCount
  const newCountMismatch = moiBadgeCount != null && dailySummaryCount != null && moiBadgeCount !== dailySummaryCount
  const failCount = warningCount
    + ghostReviewCount
    + schedulerDivergenceCount
    + wrongHiddenAsCorrectCount
    + schedulerPatchNotAppliedCount
    + attemptInvariantFailures.length
    + (newCountMismatch ? 1 : 0)

  return {
    schemaVersion: bundle?.schemaVersion,
    exportedAt: bundle?.exportedAtIso ?? bundle?.exportedAt,
    warningCount,
    ghostReviewCount,
    schedulerDivergenceCount,
    wrongHiddenAsCorrectCount,
    schedulerPatchNotAppliedCount,
    poolCounts,
    moiBadgeCount,
    dailySummaryCount,
    suspiciousWords,
    attemptInvariantFailures,
    pass: failCount === 0,
  }
}

export function formatDiagnosticAnalysis(result) {
  const lines = []
  lines.push(`schemaVersion: ${result.schemaVersion ?? 'unknown'}`)
  lines.push(`exportedAt: ${result.exportedAt ?? 'unknown'}`)
  lines.push(`total integrity warnings: ${result.warningCount}`)
  lines.push(`ghost reviews: ${result.ghostReviewCount}`)
  lines.push(`scheduler divergence: ${result.schedulerDivergenceCount}`)
  lines.push(`wrongHiddenAsCorrect: ${result.wrongHiddenAsCorrectCount}`)
  lines.push(`schedulerPatchNotApplied: ${result.schedulerPatchNotAppliedCount}`)
  lines.push('pool counts:')
  const poolEntries = Object.entries(result.poolCounts)
  if (poolEntries.length === 0) lines.push('  none')
  else for (const [pool, count] of poolEntries) lines.push(`  ${pool}: ${count}`)
  lines.push(`MỚI badge count: ${result.moiBadgeCount ?? 'n/a'}`)
  lines.push(`daily Từ mới gặp count: ${result.dailySummaryCount ?? 'n/a'}`)
  lines.push('suspicious words:')
  if (result.suspiciousWords.length === 0) lines.push('  none')
  else for (const item of result.suspiciousWords) lines.push(`  ${item.displayedWord} (${item.wordId}): ${item.count}`)
  lines.push(`attempt invariant failures: ${result.attemptInvariantFailures.length}`)
  lines.push(`summary: ${result.pass ? 'PASS' : 'FAIL'}`)
  return lines.join('\n')
}

function main() {
  const filePath = process.argv[2]
  if (!filePath) {
    console.error('Usage: node tools/analyze-diagnostic-bundle.mjs path/to/bundle.json')
    process.exit(1)
  }
  const absolutePath = path.resolve(process.cwd(), filePath)
  const bundle = JSON.parse(fs.readFileSync(absolutePath, 'utf8'))
  const result = analyzeDiagnosticBundle(bundle)
  console.log(formatDiagnosticAnalysis(result))
  if (!result.pass) process.exitCode = 1
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  main()
}

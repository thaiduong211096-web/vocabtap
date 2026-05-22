// Phase 3c parity tests for three display/telemetry bugs:
//
//   BUG-T1 — integrity.summarizeV1Stats mapped `attempts` from
//            `stats.repetitions` (an SRS streak that resets to 0 on wrong),
//            producing false "correct + wrong > attempts" warnings.
//   BUG-T2 — applyAutoQuizAnswer wrong branch used Math.max(0, repetitions)
//            (a no-op clamp) instead of resetting to 0 like the manual path,
//            making `wordsReviewed` / `isDue` drift between paths.
//   BUG-T3 — DailyStatsPanel summary "Từ mới gặp" counted entries flagged
//            `newlyStudied` at write time, but the row badge MỚI uses live
//            `isNewUnlearnedWord(currentWord)`. After Phase 3b deliberately
//            re-shows in-flight new words on follow-up days, the summary
//            stayed at 0 while the table was full of MỚI rows.
//
// Behavioural test: BUG-T1 (executes summarizeV1Stats with assertions).
// Source assertions: BUG-T1, BUG-T2, BUG-T3 (lock the fixed shape so a
// future refactor can't silently regress the fix).

import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { createRequire } from 'node:module'
import ts from 'typescript'

const require = createRequire(import.meta.url)
const root = process.cwd()

// ──────────────────────────────────────────────────────────────────────────
// BUG-T1 behavioural: summarizeV1Stats must derive attempts from
// correctCount + wrongCount, not from the SRS streak field.
// ──────────────────────────────────────────────────────────────────────────

const tempRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'vocabtap-phase3c-parity-'))
const tempOut = path.join(tempRoot, 'integrity.js')

{
  const sourcePath = path.join(root, 'src', 'core', 'quiz', 'diagnostics', 'integrity.ts')
  const source = fs.readFileSync(sourcePath, 'utf8')
  const transpiled = ts.transpileModule(source, {
    compilerOptions: {
      module: ts.ModuleKind.CommonJS,
      target: ts.ScriptTarget.ES2020,
      esModuleInterop: true,
      importsNotUsedAsValues: ts.ImportsNotUsedAsValues.Remove,
    },
    fileName: sourcePath,
  }).outputText
  fs.writeFileSync(tempOut, transpiled)
}

const { summarizeV1Stats, detectIntegrityWarnings } = require(tempOut)

// Case A: a word that has been answered wrong and reset its streak.
// Pre-fix: attempts=0, correct+wrong=3, false warning fires.
// Post-fix: attempts=3, correct+wrong=3, clean.
{
  const snap = summarizeV1Stats({
    repetitions: 0,
    correctCount: 2,
    wrongCount: 1,
    rawAnswerHistory: [{}, {}, {}],
    lastReviewedAt: 1234,
  })
  assert.equal(snap.attempts, 3, 'BUG-T1: attempts must equal correct+wrong even when repetitions is 0')
  assert.equal(snap.correctCount, 2)
  assert.equal(snap.wrongCount, 1)
  assert.equal(snap.rawAnswerHistoryLength, 3)
  assert.equal(snap.lastReviewedAt, 1234)
}

// Case B: a word with a long correct streak. Pre-fix: attempts=10
// (streak), correct=9 wrong=1 → correct+wrong=10, accidentally balanced.
// Post-fix: attempts=10 (sum), still balanced. Behaviour unchanged for
// the "happy path" so we are not silently inflating the metric.
{
  const snap = summarizeV1Stats({
    repetitions: 10,
    correctCount: 9,
    wrongCount: 1,
  })
  assert.equal(snap.attempts, 10, 'BUG-T1: clean-history words keep their attempt count')
}

// Case C: integrity warning suite must no longer fire on the previously-
// false-positive shape (correct+wrong > old attempts=repetitions).
{
  const before = summarizeV1Stats({ repetitions: 8, correctCount: 8, wrongCount: 0 })
  const after = summarizeV1Stats({ repetitions: 0, correctCount: 8, wrongCount: 1 })
  const warnings = detectIntegrityWarnings({
    wordId: 'parity-T1',
    batchId: 'b',
    sessionId: 's',
    attemptId: 'a',
    displayedWord: 'x',
    submittedAnswer: 'x',
    rawCorrect: false,
    finalOutcome: 'wrong',
    overrideStatus: 'none',
    beforeV1Stats: before,
    generatedV2Events: [],
    generatedCompatibilityPatch: after,
    patchApplied: true,
    afterV1Stats: after,
    recordedAt: 5_000,
  })
  // We deliberately do NOT assert "no warnings at all" because the test
  // synthesises an isolated event and several deltas are zero (e.g. raw
  // wrong / override audit). What we DO assert is that the two warnings
  // caused by the BUG-T1 mismapping no longer fire.
  assert.ok(
    !warnings.some((w) => w === 'correct + wrong must match total attempts'),
    'BUG-T1: "correct + wrong must match total attempts" must not fire after the fix',
  )
  assert.ok(
    !warnings.some((w) => w === 'compatibility patch has correct + wrong greater than attempts'),
    'BUG-T1: "compatibility patch has correct + wrong greater than attempts" must not fire after the fix',
  )
}

fs.rmSync(tempRoot, { recursive: true, force: true })

// ──────────────────────────────────────────────────────────────────────────
// Source assertions — lock the fixed shape so a future refactor cannot
// silently revert the patch.
// ──────────────────────────────────────────────────────────────────────────

function read(rel) {
  return fs.readFileSync(path.join(root, rel), 'utf8')
}

// BUG-T1: integrity.ts must derive attempts from correctCount + wrongCount.
{
  const src = read('src/core/quiz/diagnostics/integrity.ts')
  assert.ok(
    src.includes('attempts: Math.max(0, (stats.correctCount ?? 0) + (stats.wrongCount ?? 0))'),
    'BUG-T1: summarizeV1Stats must compute attempts from correctCount + wrongCount',
  )
  assert.ok(
    !/attempts:\s*Math\.max\(0,\s*stats\.repetitions/.test(src),
    'BUG-T1: summarizeV1Stats must NOT source attempts from stats.repetitions',
  )
}

// BUG-T2: applyAutoQuizAnswer wrong branch must reset repetitions to 0.
{
  const src = read('src/shared/rotatingScheduler.ts')
  // The wrong branch is the first block after `if (!correct) {` in the
  // body of `applyAutoQuizAnswer`. Find it explicitly.
  const fnIdx = src.indexOf('function applyAutoQuizAnswer')
  assert.ok(fnIdx > 0, 'BUG-T2: applyAutoQuizAnswer must exist')
  const fnSlice = src.slice(fnIdx, fnIdx + 4000)
  const wrongBranchIdx = fnSlice.indexOf('if (!correct)')
  assert.ok(wrongBranchIdx > 0, 'BUG-T2: applyAutoQuizAnswer must have an `if (!correct)` branch')
  const wrongBranch = fnSlice.slice(wrongBranchIdx, wrongBranchIdx + 1200)
  assert.ok(
    /stats\.repetitions\s*=\s*0/.test(wrongBranch),
    'BUG-T2: auto-wrong branch must contain `stats.repetitions = 0`',
  )
  assert.ok(
    !/stats\.repetitions\s*=\s*Math\.max\(\s*0\s*,\s*stats\.repetitions\s*\)/.test(wrongBranch),
    'BUG-T2: auto-wrong branch must NOT contain the old `Math.max(0, stats.repetitions)` clamp',
  )
}

// BUG-T3: DailyStatsPanel summary must reuse the badge predicate.
{
  const src = read('src/options/DailyStatsPanel.tsx')
  assert.ok(
    src.includes('const newlyTaggedCount = useMemo('),
    'BUG-T3: summary memo must be named `newlyTaggedCount` (signals parity with badge)',
  )
  // The memo body must consult live word state through wordsById and the
  // badge predicate; otherwise it can drift from the table again.
  const memoIdx = src.indexOf('const newlyTaggedCount = useMemo(')
  const memoSlice = src.slice(memoIdx, memoIdx + 600)
  assert.ok(
    memoSlice.includes('wordsById.get(entry.wordId)'),
    'BUG-T3: summary memo must look up the live word via wordsById',
  )
  assert.ok(
    memoSlice.includes('isNewUnlearnedWord(currentWord, settings)'),
    'BUG-T3: summary memo must use the same `isNewUnlearnedWord` predicate as the row badge',
  )
  // The CompactMetric for "Từ mới gặp" must consume the new memo.
  assert.ok(
    /label=\{t\.dailyNewLearned\}\s+value=\{newlyTaggedCount\.toLocaleString\(\)\}/.test(src),
    'BUG-T3: t.dailyNewLearned CompactMetric must use `newlyTaggedCount`, not the old `newlyStudiedCount`',
  )
  assert.ok(
    !src.includes('newlyStudiedCount'),
    'BUG-T3: stale `newlyStudiedCount` symbol must be fully removed',
  )
}

console.log('phase-3c display & telemetry parity tests passed')

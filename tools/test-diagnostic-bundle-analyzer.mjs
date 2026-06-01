import assert from 'node:assert/strict'
import { analyzeDiagnosticBundle, formatDiagnosticAnalysis } from './analyze-diagnostic-bundle.mjs'

const cleanBundle = {
  schemaVersion: 1,
  exportedAtIso: '2026-05-23T00:00:00.000Z',
  integrityLog: {
    summary: {
      integrityWarnings: [],
      ghostReviews: [],
      schedulerDivergence: [],
      wrongHiddenAsCorrect: [],
      schedulerPatchNotApplied: [],
    },
    entries: [],
  },
  computed: {
    integrityWarningCount: 0,
    ghostReviewCount: 0,
    schedulerDivergenceCount: 0,
    wrongHiddenAsCorrectCount: 0,
    schedulerPatchNotAppliedCount: 0,
    poolCounts: {
      newQueue: 2,
      learningPool: 3,
      masteredPool: 5,
    },
    moiBadgeCount: 4,
    dailyNewlyTaggedCount: 4,
    suspiciousRepeatedWords: [],
    attemptInvariantFailures: [],
  },
}

const cleanResult = analyzeDiagnosticBundle(cleanBundle)
assert.equal(cleanResult.pass, true)
assert.equal(cleanResult.warningCount, 0)
assert.equal(cleanResult.moiBadgeCount, 4)
assert.equal(cleanResult.dailySummaryCount, 4)
assert.deepEqual(cleanResult.poolCounts.masteredPool, 5)
assert.match(formatDiagnosticAnalysis(cleanResult), /summary: PASS/)

const failingResult = analyzeDiagnosticBundle({
  ...cleanBundle,
  computed: {
    ...cleanBundle.computed,
    moiBadgeCount: 3,
    dailyNewlyTaggedCount: 4,
    attemptInvariantFailures: [
      {
        attemptId: 'a1',
        wordId: 'w1',
        displayedWord: 'x',
        snapshot: 'afterV1Stats',
        attempts: 0,
        correctPlusWrong: 1,
      },
    ],
  },
})
assert.equal(failingResult.pass, false)
assert.equal(failingResult.attemptInvariantFailures.length, 1)
assert.match(formatDiagnosticAnalysis(failingResult), /summary: FAIL/)

console.log('diagnostic bundle analyzer fixture test passed')

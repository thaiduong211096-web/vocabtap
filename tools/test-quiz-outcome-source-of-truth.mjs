import assert from 'node:assert/strict'
import fs from 'node:fs'
import path from 'node:path'

const root = process.cwd()
const quizCardPath = path.join(root, 'src', 'quiz', 'QuizCard.tsx')
const source = fs.readFileSync(quizCardPath, 'utf8')

const applyReviewOutcomeMatch = source.match(/function applyReviewOutcome\([\s\S]*?\n\}/)
assert.ok(applyReviewOutcomeMatch, 'applyReviewOutcome should exist')
const applyReviewOutcomeSource = applyReviewOutcomeMatch[0]

assert.match(
  applyReviewOutcomeSource,
  /correct:\s*boolean/,
  'applyReviewOutcome must receive the explicit user verdict as correct: boolean',
)
assert.doesNotMatch(
  applyReviewOutcomeSource,
  /const\s+correct\s*=\s*quality\s*>=\s*3/,
  'applyReviewOutcome must not derive correctness from quality >= 3',
)

// Phase 3c: tolerate `async` (added in Phase 1 so advance can `await
// flushWordsWriteNow()`) and tolerate reordering of the useCallback deps
// array (Phase 1+ added `appendIntegrityLog` etc. ahead of
// `applySingleWordUpdate`). The end boundary is now defined as the first
// line that closes useCallback with any deps array.
const advanceMatch = source.match(/const advance = useCallback\((?:async )?\(\) => \{[\s\S]*?^\s*\}, \[[^\]]*\]\)/m)
assert.ok(advanceMatch, 'advance callback should exist')
const advanceSource = advanceMatch[0]
assert.ok(
  /\bapplySingleWordUpdate\b/.test(advanceSource),
  'advance must still depend on applySingleWordUpdate (storage write hook)',
)

// `correct` must come from pendingUpdateRef.current, either by direct
// destructure or via an intermediate `pending = pendingUpdateRef.current`
// alias (the Phase 1+ shape).
const directlyDestructured = /const \{[^}]*\bcorrect\b[^}]*\} = pendingUpdateRef\.current/s.test(advanceSource)
const viaIntermediate =
  /\bconst\s+pending\s*=\s*pendingUpdateRef\.current\b/.test(advanceSource) &&
  /const \{[^}]*\bcorrect\b[^}]*\} = pending\b/s.test(advanceSource)
assert.ok(
  directlyDestructured || viaIntermediate,
  'advance must read pending.correct from the committed review outcome',
)
assert.doesNotMatch(
  advanceSource,
  /autoQuizResult \?\? \(quality >= 3 \? 'correct' : 'wrong'\)/,
  'auto quiz fallback must use pending.correct, not quality >= 3',
)
assert.doesNotMatch(
  advanceSource,
  /correct:\s*quality\s*>=\s*3/,
  'daily stats must record pending.correct, not quality >= 3',
)

console.log('quiz outcome source-of-truth test passed')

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

const advanceMatch = source.match(/const advance = useCallback\(\(\) => \{[\s\S]*?\n  \}, \[applySingleWordUpdate/)
assert.ok(advanceMatch, 'advance callback should exist')
const advanceSource = advanceMatch[0]

assert.match(
  advanceSource,
  /const \{[^}]*correct[^}]*\} = pendingUpdateRef\.current/s,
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

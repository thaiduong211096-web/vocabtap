// Phase 4 regression test for BUG-3 + BUG-7.
//
// applyReviewOutcome lives as a private function inside QuizCard.tsx and
// pulls in too much React state for a unit test. This source-level smoke
// test verifies that the autoLearn / MỚI badge parity block exists and
// has the exact contract the auto-quiz side already enforces:
//
//   wrong  → autoLearnType = 'relearn', progress = 0
//   correct + 'new'     → progress++ (clears at 5)
//   correct + 'relearn' → progress++ (clears at 3)
//
// Pair this with the live auto-quiz test (tools/test-auto-quiz.mjs) which
// already exercises the auto-quiz side of the same rules through
// applyAutoQuizAnswer. If anyone refactors applyReviewOutcome and breaks
// parity, the asserts below catch it; the auto-quiz test catches the
// reverse drift.

import assert from 'node:assert/strict'
import fs from 'node:fs'
import path from 'node:path'

const root = process.cwd()
const quizCardPath = path.join(root, 'src', 'quiz', 'QuizCard.tsx')
const source = fs.readFileSync(quizCardPath, 'utf8')

// Locate applyReviewOutcome and slice its body for targeted assertions.
const fnMatch = source.match(/function applyReviewOutcome\([\s\S]*?\r?\n\}\r?\n/)
assert.ok(fnMatch, 'applyReviewOutcome function not found in QuizCard.tsx')
const body = fnMatch[0]

// ---- wrong branch ----
assert.ok(
  /if \(!correct\) \{[\s\S]*?stats\.autoLearnType = ['"]relearn['"][\s\S]*?stats\.autoLearnProgress = 0[\s\S]*?stats\.autoLearnTarget = 3/.test(body),
  'wrong branch must set autoLearnType=relearn, progress=0, target=3',
)

// ---- correct + autoLearnType === 'new' branch ----
assert.ok(
  /else if \(stats\.autoLearnType === ['"]new['"]\) \{[\s\S]*?nextProgress >= 5/.test(body),
  "correct + 'new' branch must clear at nextProgress >= 5",
)
assert.ok(
  /stats\.autoLearnType === ['"]new['"]\) \{[\s\S]*?nextProgress >= 5[\s\S]*?stats\.autoLearnType = undefined[\s\S]*?stats\.autoLearnProgress = 0/.test(body),
  "correct + 'new' graduation must set autoLearnType=undefined and progress=0",
)

// ---- correct + autoLearnType === 'relearn' branch ----
assert.ok(
  /else if \(stats\.autoLearnType === ['"]relearn['"]\) \{[\s\S]*?nextProgress >= 3/.test(body),
  "correct + 'relearn' branch must clear at nextProgress >= 3",
)
assert.ok(
  /stats\.autoLearnType === ['"]relearn['"]\) \{[\s\S]*?nextProgress >= 3[\s\S]*?stats\.autoLearnType = undefined[\s\S]*?stats\.autoLearnProgress = 0/.test(body),
  "correct + 'relearn' graduation must set autoLearnType=undefined and progress=0",
)

// ---- guard: the parity block sits AFTER the SRS Object.assign and BEFORE
// the forceRelearnOnWrong override, so the SRS path is the source of truth
// for schedulerPool and the forceRelearnOnWrong override still wins.
const srsIdx = body.indexOf('getNextSchedulerPoolAfterAnswer(')
const wrongParityIdx = body.indexOf("stats.autoLearnType = 'relearn'")
// Anchor on the if-block, not the parameter declaration (which uses
// `forceRelearnOnWrong = false`).
const forceRelearnIdx = body.indexOf('if (!correct && forceRelearnOnWrong)')
assert.ok(srsIdx >= 0 && wrongParityIdx > srsIdx, 'autoLearn parity must run AFTER getNextSchedulerPoolAfterAnswer')
assert.ok(forceRelearnIdx > wrongParityIdx, 'forceRelearnOnWrong override must run AFTER autoLearn parity (it overrides for review-once mode)')

// ---- the parity block does NOT mutate schedulerPool / nextReviewAt
// (those are the SRS path's responsibility; mixing would regress).
const paritySlice = body.slice(wrongParityIdx, forceRelearnIdx)
assert.ok(
  !/stats\.schedulerPool\s*=/.test(paritySlice),
  'autoLearn parity must NOT mutate schedulerPool — that belongs to the SRS path',
)
assert.ok(
  !/stats\.nextReviewAt\s*=/.test(paritySlice),
  'autoLearn parity must NOT mutate nextReviewAt — that belongs to the SRS path',
)

console.log('phase-4 autoLearn parity smoke test passed')

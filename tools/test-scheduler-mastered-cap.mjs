// Phase 2 regression tests for BUG-2 + BUG-4.
//
// BUG-2: mastered words used to flood every 10-question round (8-9/10 slots).
// Three changes lock the fix:
//   1. isEligibleForPersistentActive no longer returns true unconditionally
//      for masteredPool — it requires due-or-stale.
//   2. buildPriorityCandidates no longer dumps the entire masteredPool into
//      the candidate list.
//   3. buildRoundScheduleFromPersistentPool enforces a hard cap of
//      max(1, floor(roundSize * 0.15)) mastered cards per round.
//
// BUG-4: isDueByTime used to treat nextReviewAt <= 0 as "due now". Phase 2
// flipped that to nextReviewAt > 0 && nextReviewAt <= now, with an
// idempotent healer in migrateWordForScheduler that seeds nextReviewAt = now
// for recentReview/mastered words whose schedule was lost.

import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { createRequire } from 'node:module'
import ts from 'typescript'

const require = createRequire(import.meta.url)
const root = process.cwd()
const tempRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'vocabtap-phase2-mastered-cap-'))
const tempShared = path.join(tempRoot, 'src', 'shared')
fs.mkdirSync(tempShared, { recursive: true })

function compileSharedModule(fileName) {
  const sourcePath = path.join(root, 'src', 'shared', fileName)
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
  fs.writeFileSync(path.join(tempShared, fileName.replace(/\.ts$/, '.js')), transpiled)
}

compileSharedModule('types.ts')
compileSharedModule('rotatingScheduler.ts')

const {
  DEFAULT_SETTINGS,
  defaultStats,
} = require(path.join(tempShared, 'types.js'))
const {
  buildRoundScheduleFromPersistentPool,
  migrateWordForScheduler,
  isWordReviewableByScheduler,
} = require(path.join(tempShared, 'rotatingScheduler.js'))

const NOW = Date.now()
const DAY_MS = 24 * 60 * 60 * 1000

function settings(extra = {}) {
  return {
    ...DEFAULT_SETTINGS,
    questionsPerSession: 10,
    activeDeckId: 'default',
    minNewPerRound: 1,
    ...extra,
  }
}

function masteredWord(id, opts = {}) {
  return {
    id,
    word: id,
    reading: '',
    definition: id,
    notes: '',
    context: '',
    sourceUrl: '',
    tags: {},
    deckId: 'default',
    createdAt: NOW - 30 * DAY_MS,
    updatedAt: NOW - 30 * DAY_MS,
    stats: {
      ...defaultStats(),
      schedulerVersion: 1,
      schedulerPool: 'masteredPool',
      memoryStage: 'mastered',
      memoryScore: 90,
      correctCount: 20,
      wrongCount: 1,
      correctStreak: 10,
      lastReviewedAt: opts.lastReviewedAt ?? NOW - 1 * DAY_MS,
      nextReviewAt: opts.nextReviewAt ?? NOW + 14 * DAY_MS,
    },
  }
}

function learningWord(id) {
  return {
    id,
    word: id,
    reading: '',
    definition: id,
    notes: '',
    context: '',
    sourceUrl: '',
    tags: {},
    deckId: 'default',
    createdAt: NOW - 5 * DAY_MS,
    updatedAt: NOW - 5 * DAY_MS,
    stats: {
      ...defaultStats(),
      schedulerVersion: 1,
      schedulerPool: 'learningPool',
      consecutiveCorrect: 1,
      correctCount: 2,
      lastReviewedAt: NOW - 1 * DAY_MS,
      nextReviewAt: NOW,
    },
  }
}

function newWord(id) {
  return {
    id,
    word: id,
    reading: '',
    definition: id,
    notes: '',
    context: '',
    sourceUrl: '',
    tags: {},
    deckId: 'default',
    createdAt: NOW - 1 * DAY_MS,
    updatedAt: NOW - 1 * DAY_MS,
    stats: {
      ...defaultStats(),
      schedulerVersion: 1,
      schedulerPool: 'newQueue',
      nextReviewAt: 0,
    },
  }
}

// ---- A. mastered cap: 50 not-due mastered + plenty of non-mastered ----
// Pre-Phase-2 the round would have been almost entirely mastered. Phase 2
// removes the all-mastered dump and caps mastered at max(1, floor(size*0.15)).
{
  const mastered = Array.from({ length: 50 }, (_, i) => masteredWord(`m${i}`))
  const learners = Array.from({ length: 10 }, (_, i) => learningWord(`learn-${i}`))
  const news = Array.from({ length: 5 }, (_, i) => newWord(`new-${i}`))
  const words = [...mastered, ...learners, ...news]

  const { roundWords } = buildRoundScheduleFromPersistentPool(words, 10, 'study', null, settings(), NOW)
  assert.equal(roundWords.length, 10, 'round should fill 10 slots when ≥10 non-mastered candidates exist')
  const masteredInRound = roundWords.filter((w) => w.stats.schedulerPool === 'masteredPool').length
  assert.ok(
    masteredInRound <= 1,
    `mastered cap violated: round has ${masteredInRound} mastered cards (cap is 1 for size 10)`,
  )
}

// ---- B. mastered cap is max(1, floor(size * 0.15)) — 2 for size 15 ----
{
  const mastered = Array.from({ length: 50 }, (_, i) => masteredWord(`mB${i}`))
  const learners = Array.from({ length: 15 }, (_, i) => learningWord(`learnB${i}`))
  const news = Array.from({ length: 5 }, (_, i) => newWord(`newB${i}`))
  const words = [...mastered, ...learners, ...news]

  const { roundWords } = buildRoundScheduleFromPersistentPool(words, 15, 'study', null, settings({ questionsPerSession: 15 }), NOW)
  const masteredInRound = roundWords.filter((w) => w.stats.schedulerPool === 'masteredPool').length
  assert.ok(
    masteredInRound <= 2,
    `mastered cap violated for size 15: round has ${masteredInRound} mastered cards (cap is 2)`,
  )
}

// ---- C. due mastered cards still enter the round (within the cap) ----
{
  const dueMastered = masteredWord('due-m', { nextReviewAt: NOW - 1 * DAY_MS })
  const notDue = Array.from({ length: 5 }, (_, i) => masteredWord(`notdue-${i}`))
  const learners = Array.from({ length: 5 }, (_, i) => learningWord(`learnC${i}`))
  const words = [dueMastered, ...notDue, ...learners]

  const { roundWords } = buildRoundScheduleFromPersistentPool(words, 10, 'study', null, settings(), NOW)
  const masteredInRound = roundWords.filter((w) => w.stats.schedulerPool === 'masteredPool')
  assert.ok(masteredInRound.length <= 1, 'cap still respected')
  if (masteredInRound.length === 1) {
    assert.equal(masteredInRound[0].id, 'due-m', 'when one mastered enters, it should be the due one (priority order)')
  }
}

// ---- D. fallback: only mastered words, none due → round may be empty ----
//
// This is the spaced-repetition contract: do not surface mastered cards
// that are not due just to fill a round.
{
  const mastered = Array.from({ length: 20 }, (_, i) => masteredWord(`mD${i}`, {
    nextReviewAt: NOW + 14 * DAY_MS,
    lastReviewedAt: NOW - 1 * DAY_MS, // recent, not stale
  }))
  const { roundWords } = buildRoundScheduleFromPersistentPool(mastered, 10, 'study', null, settings(), NOW)
  const masteredInRound = roundWords.filter((w) => w.stats.schedulerPool === 'masteredPool').length
  // Cap is 1, and only the masteredRandom path could surface a card — but
  // here lastReviewedAt is recent so masteredRandom is also empty.
  assert.ok(
    masteredInRound <= 1,
    `mastered cap violated even in 100%-mastered deck: ${masteredInRound}`,
  )
}

// ---- E. BUG-4: isWordReviewableByScheduler no longer treats nextReviewAt=0 as due ----
{
  const orphan = masteredWord('orphan', { nextReviewAt: 0, lastReviewedAt: NOW - 1 * DAY_MS })
  // lastReviewedAt is recent so isStaleMastered is also false.
  assert.equal(
    isWordReviewableByScheduler(orphan, NOW),
    false,
    'mastered word with nextReviewAt=0 and recent review must NOT be considered reviewable',
  )

  const dueOrphan = masteredWord('due-orphan', { nextReviewAt: NOW - 1 * DAY_MS })
  assert.equal(
    isWordReviewableByScheduler(dueOrphan, NOW),
    true,
    'mastered word with positive due nextReviewAt remains reviewable',
  )
}

// ---- F. migration healer: orphan recentReview/mastered words get nextReviewAt=now ----
{
  const orphan = masteredWord('orphan-heal', { nextReviewAt: 0, lastReviewedAt: NOW - 1 * DAY_MS })
  const { word: healed, changed } = migrateWordForScheduler(orphan, settings(), NOW)
  assert.equal(changed, true, 'migration must report change for orphan')
  assert.equal(healed.stats.nextReviewAt, NOW, 'orphan nextReviewAt healed to now')
  // After healing, the word is due (or about to be) and re-enters the round.
  assert.equal(isWordReviewableByScheduler(healed, NOW), true, 'healed word becomes reviewable')

  // Idempotent: second migration on the already-healed word should be a no-op.
  const { changed: changedAgain } = migrateWordForScheduler(healed, settings(), NOW + 1)
  assert.equal(changedAgain, false, 'second migration must be a no-op')
}

// ---- G. migration does NOT touch learningPool / newQueue nextReviewAt ----
{
  const fresh = newWord('fresh-new')
  const { word: migrated } = migrateWordForScheduler(fresh, settings(), NOW)
  assert.equal(migrated.stats.nextReviewAt, 0, 'newQueue nextReviewAt left as 0')

  const learn = learningWord('fresh-learn')
  learn.stats.nextReviewAt = 0
  const { word: migratedLearn } = migrateWordForScheduler(learn, settings(), NOW)
  assert.equal(migratedLearn.stats.nextReviewAt, 0, 'learningPool nextReviewAt left as 0 (it routes through normal flow on next answer)')
}

fs.rmSync(tempRoot, { recursive: true, force: true })
console.log('phase-2 mastered-cap + nextReviewAt healer tests passed')

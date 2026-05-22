// Phase 3 regression tests for BUG-5 + BUG-6.
//
// BUG-5: non-weak stable/review/mastered cards that appeared in the
//   previous round must be cooled down for one round. Weak/near-review
//   cards bypass the cooldown.
// BUG-6: when the weak backlog (relearn + learning-under-streak) is
//   thin, the scheduler must raise the new-word admission quota from
//   `minNewPerRound` up to `maxNewPerRound`.
// Follow-up boost: a recently admitted new word (learningPool +
//   autoLearnType==='new' + consecutiveCorrect < 3) must be guaranteed at
//   least one slot per round while still under the follow-up window.

import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { createRequire } from 'node:module'
import ts from 'typescript'

const require = createRequire(import.meta.url)
const root = process.cwd()
const tempRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'vocabtap-phase3-cooldown-followup-'))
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
} = require(path.join(tempShared, 'rotatingScheduler.js'))

const NOW = Date.now()
const DAY_MS = 24 * 60 * 60 * 1000

function settings(extra = {}) {
  return {
    ...DEFAULT_SETTINGS,
    questionsPerSession: 10,
    activeDeckId: 'default',
    minNewPerRound: 1,
    maxNewPerRound: 3,
    ...extra,
  }
}

function recentReviewWord(id, opts = {}) {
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
    createdAt: NOW - 10 * DAY_MS,
    updatedAt: NOW - 10 * DAY_MS,
    stats: {
      ...defaultStats(),
      schedulerVersion: 1,
      schedulerPool: 'recentReviewPool',
      memoryStage: 'stable',
      memoryScore: 60,
      correctCount: 5,
      wrongCount: 1,
      correctStreak: 3,
      consecutiveCorrect: 3,
      recentReviewStreak: 1,
      lastReviewedAt: opts.lastReviewedAt ?? NOW - 2 * DAY_MS,
      nextReviewAt: opts.nextReviewAt ?? NOW - 1 * DAY_MS, // due
    },
  }
}

function learningWord(id, opts = {}) {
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
      consecutiveCorrect: opts.consecutiveCorrect ?? 1,
      correctCount: opts.correctCount ?? 1,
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

function followUpWord(id, opts = {}) {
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
    createdAt: NOW - 2 * DAY_MS,
    updatedAt: NOW - 2 * DAY_MS,
    stats: {
      ...defaultStats(),
      schedulerVersion: 1,
      schedulerPool: 'learningPool',
      autoLearnType: 'new',
      autoLearnProgress: opts.progress ?? 1,
      autoLearnTarget: 5,
      autoLearnStartedAt: opts.startedAt ?? NOW - 1 * DAY_MS,
      consecutiveCorrect: opts.consecutiveCorrect ?? 1,
      correctCount: opts.consecutiveCorrect ?? 1,
      lastReviewedAt: NOW - 1 * DAY_MS,
      nextReviewAt: NOW,
    },
  }
}

// ---- A. cooldown: a recentReview card from round N should not appear in round N+1 ----
{
  // Build a deck where the only candidates aside from one due review are
  // weak learning cards. We expect round 1 to admit the review card.
  // After the round, we feed `lastRoundWordIds` containing that review
  // id; round 2 should skip it.
  const review = recentReviewWord('rev-1')
  const learners = Array.from({ length: 12 }, (_, i) => learningWord(`learn-A-${i}`))
  const words = [review, ...learners]

  const round1 = buildRoundScheduleFromPersistentPool(words, 10, 'study', null, settings(), NOW)
  const reviewInRound1 = round1.roundWords.some((w) => w.id === 'rev-1')
  // Review card may or may not be picked depending on shuffle. Force it:
  // pass previousState.lastRoundWordIds = ['rev-1'] and verify exclusion.
  const fakePrevious = {
    activeWordIds: round1.nextState.activeWordIds,
    repeatSoonWordIds: round1.nextState.repeatSoonWordIds,
    lastRoundWordIds: ['rev-1'],
    updatedAt: NOW,
    roundSize: 10,
    mode: 'study',
  }
  const round2 = buildRoundScheduleFromPersistentPool(words, 10, 'study', fakePrevious, settings(), NOW + 5 * 60_000)
  const reviewInRound2 = round2.roundWords.some((w) => w.id === 'rev-1')
  assert.equal(
    reviewInRound2,
    false,
    'cooldown failed: non-weak recentReview card appeared in next round despite being in lastRoundWordIds',
  )
  // Sanity: the round still fills up from weak cards.
  assert.equal(round2.roundWords.length, 10, 'round still fills 10 slots from weak pool')
  // Silence unused var warning.
  void reviewInRound1
}

// ---- B. weak/relearn cards bypass cooldown ----
{
  const weakCards = Array.from({ length: 5 }, (_, i) => learningWord(`weak-B-${i}`))
  const words = weakCards
  const fakePrevious = {
    activeWordIds: weakCards.map((w) => w.id),
    repeatSoonWordIds: weakCards.map((w) => w.id),
    lastRoundWordIds: weakCards.map((w) => w.id), // all in lastRound
    updatedAt: NOW,
    roundSize: 10,
    mode: 'study',
  }
  const round = buildRoundScheduleFromPersistentPool(words, 10, 'study', fakePrevious, settings(), NOW + 5 * 60_000)
  // Should still admit weak cards even though they were all in last round.
  assert.ok(round.roundWords.length >= 1, 'weak cards must bypass cooldown')
  for (const w of round.roundWords) {
    assert.equal(w.stats.schedulerPool, 'learningPool', 'weak/learning words still selected')
  }
}

// ---- C. adaptive new admission when weak backlog is thin ----
{
  // No weak/relearn at all (backlog = 0). Plenty of newQueue plus a few
  // recentReview cards so the round has alternatives. The adaptive rule
  // should raise required-new from 1 up to maxNewPerRound (3).
  const news = Array.from({ length: 10 }, (_, i) => newWord(`new-C-${i}`))
  const review = Array.from({ length: 5 }, (_, i) => recentReviewWord(`revC-${i}`))
  const words = [...news, ...review]
  const round = buildRoundScheduleFromPersistentPool(words, 10, 'study', null, settings(), NOW)
  const newInRound = round.roundWords.filter((w) => w.stats.schedulerPool === 'newQueue').length
  assert.ok(
    newInRound >= 3,
    `adaptive new admission failed: expected >= 3 new words when weak backlog is empty, got ${newInRound}`,
  )
}

// ---- D. weak backlog healthy: adaptive does NOT raise minimum ----
//
// Phase 3 adaptive sets `minNewPerRound = maxNewPerRound` only when
// weakBacklog < 3. When the backlog is healthy (6 here), the floor stays
// at the user's `minNewPerRound`. The ceiling on new admission is set by
// natural admission from nonWeakPool, which is unchanged by Phase 3.
{
  const weak = Array.from({ length: 6 }, (_, i) => learningWord(`weak-D-${i}`)) // backlog = 6 >= 3
  const news = Array.from({ length: 10 }, (_, i) => newWord(`new-D-${i}`))
  const words = [...weak, ...news]
  const round = buildRoundScheduleFromPersistentPool(words, 10, 'study', null, settings(), NOW)
  const newInRound = round.roundWords.filter((w) => w.stats.schedulerPool === 'newQueue').length
  const weakInRound = round.roundWords.filter((w) => w.stats.schedulerPool === 'learningPool').length
  // Floor: at least minNewPerRound (1) new word admitted.
  assert.ok(
    newInRound >= 1,
    `floor failed: expected >= 1 new admission when backlog healthy, got ${newInRound}`,
  )
  // Weak quota should still dominate when the backlog is healthy.
  assert.ok(
    weakInRound >= 4,
    `weak quota failed when backlog healthy: got ${weakInRound} learning words`,
  )
}

// ---- E. follow-up boost: recently admitted new word appears in round ----
//
// Realistic mid-session deck: a handful of weak cards (the user is still
// working on a small batch), a recently admitted follow-up word, and a
// few review cards. Phase 3's follow-up boost guarantees the follow-up
// word enters when there is room — i.e. when weak quota is not already
// saturating every slot. This matches the BUG-5 evidence in the report
// where 採択 should have followed up but did not because mastered cards
// (now capped in Phase 2) were eating the slots.
{
  const followUp = followUpWord('followup-E', { consecutiveCorrect: 1, progress: 1 })
  const weak = Array.from({ length: 4 }, (_, i) => learningWord(`weakE-${i}`, { consecutiveCorrect: 1 }))
  const review = Array.from({ length: 3 }, (_, i) => recentReviewWord(`revE-${i}`))
  const words = [followUp, ...weak, ...review]
  const round = buildRoundScheduleFromPersistentPool(words, 10, 'study', null, settings(), NOW)
  const followUpInRound = round.roundWords.some((w) => w.id === 'followup-E')
  assert.ok(followUpInRound, 'follow-up boost failed: recently admitted new word must appear in round')
}

// ---- F. protected follow-up recurrence across multiple rounds ----
// Simulate 3 rounds with several in-flight new words. Protected follow-up
// quota should reserve up to 2 slots per 10-question round instead of letting
// review/mastered/non-weak candidates consume those early-recall slots.
{
  const followUps = Array.from({ length: 4 }, (_, i) => followUpWord(`followup-F-${i}`, { consecutiveCorrect: 1, progress: 1 }))
  const weak = Array.from({ length: 4 }, (_, i) => learningWord(`weakF-${i}`, { consecutiveCorrect: 1 }))
  const review = Array.from({ length: 5 }, (_, i) => recentReviewWord(`revF-${i}`))
  const words = [...followUps, ...weak, ...review]

  let previousState = null
  const appearances = new Map(followUps.map((word) => [word.id, 0]))
  for (let r = 0; r < 3; r++) {
    const round = buildRoundScheduleFromPersistentPool(
      words,
      10,
      'study',
      previousState,
      settings(),
      NOW + r * 60_000,
    )
    const roundFollowUps = round.roundWords.filter((w) => w.stats.autoLearnType === 'new')
    assert.ok(
      roundFollowUps.length >= 2,
      `protected follow-up quota failed: expected >=2 follow-ups in round ${r + 1}, got ${roundFollowUps.length}`,
    )
    for (const word of roundFollowUps) {
      appearances.set(word.id, (appearances.get(word.id) ?? 0) + 1)
    }
    previousState = round.nextState
  }
  assert.ok(
    [...appearances.values()].some((count) => count >= 2),
    `follow-up recurrence failed: no follow-up word appeared at least twice (${JSON.stringify(Object.fromEntries(appearances))})`,
  )
}

// ---- G. no all-new runaway when non-new candidates exist ----
//
// The Phase 3 maxNewPerRound bound is a force-admission ceiling, not a
// natural-admission cap. In a deck that contains ONLY newQueue words the
// round is correctly all-new (degenerate case). The realistic invariant
// we care about is: when non-new candidates exist, the round respects
// weak quota and does not let new admission run away past those.
{
  const news = Array.from({ length: 100 }, (_, i) => newWord(`new-G-${i}`))
  const weak = Array.from({ length: 6 }, (_, i) => learningWord(`weakG-${i}`))
  const review = Array.from({ length: 2 }, (_, i) => recentReviewWord(`revG-${i}`))
  const words = [...news, ...weak, ...review]
  const round = buildRoundScheduleFromPersistentPool(words, 10, 'study', null, settings({ maxNewPerRound: 5 }), NOW)
  assert.equal(round.roundWords.length, 10, 'round fills 10 slots from mixed deck')
  const newInRound = round.roundWords.filter((w) => w.stats.schedulerPool === 'newQueue').length
  const weakInRound = round.roundWords.filter((w) => w.stats.schedulerPool === 'learningPool').length
  // With healthy weak backlog (6 >= 3), adaptive does not trigger, so
  // minNewPerRound is the floor (1). Weak quota dominates the round.
  assert.ok(
    weakInRound >= 3,
    `weak quota dropped below 3 in mixed deck: got ${weakInRound}`,
  )
  // Sanity bound: new admission cannot exceed totalNew, and given the
  // weak floor, it stays well below the round size.
  assert.ok(
    newInRound <= 6,
    `runaway new admission in mixed deck: got ${newInRound} (round has weak floor + max bound)`,
  )
}

fs.rmSync(tempRoot, { recursive: true, force: true })
console.log('phase-3 cooldown + follow-up + adaptive new tests passed')

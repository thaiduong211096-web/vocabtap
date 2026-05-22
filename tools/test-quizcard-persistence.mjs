// Phase 1 regression test for BUG-1.
//
// Before Phase 1, QuizCard would call applySingleWordUpdate (which schedules
// chrome.storage writes for 350 ms / 45 s later) and then fire-and-forget
// recordDailyAttempt. Closing the popup inside the 350 ms window threw the
// lifetime delta away, producing "0/0/0/X.Xs" phantom rows in the Daily UI.
//
// Phase 1 fixed this by awaiting flushWordsWriteNow() (which calls
// saveWordProgressPatches synchronously) BEFORE awaiting recordDailyAttempt
// inside the advance() commit block in src/quiz/QuizCard.tsx.
//
// This harness does not load the React component. It exercises the
// underlying storage contract that the QuizCard fix relies on:
//
//   1. saveWordProgressPatches([word]) must put the word into
//      chrome.storage.local['wordProgressPatches'] before its returned
//      promise resolves. If the popup is "closed" (= no further IO) right
//      after the promise resolves, the lifetime delta must survive.
//   2. recordDailyAttempt must write into chrome.storage.local['dailyStats']
//      after the patch write returns. Reading back via getWords() must
//      merge the patch and return the updated lifetime stats.
//
// If a future refactor turns saveWordProgressPatches back into a debounced
// fire-and-forget writer, assertion (A) below fails and this test catches
// the regression before it ships.

import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { createRequire } from 'node:module'
import ts from 'typescript'

const require = createRequire(import.meta.url)
const root = process.cwd()
const tempRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'vocabtap-phase1-persistence-'))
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

// dailyStatsSync wraps chrome.storage.sync and a timer; stub it out so the
// test does not need to compile its Firestore/scheduler dependencies.
function writeDailyStatsSyncStub() {
  const stub = `exports.scheduleAggregateSync = function scheduleAggregateSync() {};\n`
  fs.writeFileSync(path.join(tempShared, 'dailyStatsSync.js'), stub)
}

compileSharedModule('types.ts')
compileSharedModule('quizPool.ts')
compileSharedModule('rotatingScheduler.ts')
compileSharedModule('syncMilestone.ts')
compileSharedModule('storage.ts')
compileSharedModule('dailyStats.ts')
writeDailyStatsSyncStub()

// ---- chrome.storage.local shim ----
//
// Mimics the subset of chrome.storage.local API that storage.ts and
// dailyStats.ts touch. Each call awaits a microtask so callers cannot
// accidentally rely on synchronous resolution.

const store = new Map()
const writeLog = []

const chromeShim = {
  storage: {
    local: {
      async get(keys) {
        await Promise.resolve()
        const result = {}
        if (keys == null) {
          for (const [k, v] of store) result[k] = v
          return result
        }
        const list = Array.isArray(keys) ? keys : typeof keys === 'string' ? [keys] : Object.keys(keys)
        for (const k of list) {
          if (store.has(k)) result[k] = store.get(k)
        }
        return result
      },
      async set(items) {
        await Promise.resolve()
        for (const [k, v] of Object.entries(items)) {
          store.set(k, v)
          writeLog.push({ key: k, at: writeLog.length })
        }
      },
      async remove(keys) {
        await Promise.resolve()
        const list = Array.isArray(keys) ? keys : [keys]
        for (const k of list) store.delete(k)
      },
    },
  },
}
globalThis.chrome = chromeShim

const {
  DEFAULT_SETTINGS,
  defaultStats,
} = require(path.join(tempShared, 'types.js'))
const {
  getWords,
  saveWordProgressPatches,
  flushWordProgressPatchesToWords,
  setWords,
  setSettings,
} = require(path.join(tempShared, 'storage.js'))
const {
  recordDailyAttempt,
  getDailyStats,
} = require(path.join(tempShared, 'dailyStats.js'))

function makeWord(id, statsPatch = {}) {
  return {
    id,
    word: id,
    reading: '',
    definition: `${id} definition`,
    notes: '',
    context: '',
    sourceUrl: '',
    tags: {},
    deckId: 'default',
    createdAt: 1000,
    updatedAt: 1000,
    stats: {
      ...defaultStats(),
      ...statsPatch,
    },
  }
}

async function reset() {
  store.clear()
  writeLog.length = 0
  await setSettings({ ...DEFAULT_SETTINGS, activeDeckId: 'default' })
}

// Use a recent timestamp so dailyStats.pruneOldDays (DAILY_RETENTION_DAYS = 90)
// does not strip the test entries before we read them back.
const NOW_MS = Date.now()

// ---- A. saveWordProgressPatches is synchronous w.r.t. its returned promise ----
{
  await reset()
  const baseline = makeWord('phase1-a', { correctCount: 0, wrongCount: 0 })
  await setWords([baseline])

  const answered = {
    ...baseline,
    stats: { ...baseline.stats, correctCount: 1, lastReviewedAt: NOW_MS },
  }

  // This is the call ordering the post-Phase-1 advance() now performs.
  await saveWordProgressPatches([answered])

  // Assertion A: by the time saveWordProgressPatches resolves, the patch
  // MUST already be in chrome.storage.local['wordProgressPatches']. If a
  // future refactor reintroduces the 350 ms debounce, the next line fails.
  const raw = store.get('wordProgressPatches')
  assert.ok(raw && typeof raw === 'object', 'wordProgressPatches key must exist after await')
  assert.ok(raw['phase1-a'], 'patch entry for phase1-a must exist after await')
  assert.equal(raw['phase1-a'].stats.correctCount, 1, 'patch must carry the incremented correctCount')

  // Assertion B: getWords() must merge the patch and return the updated
  // lifetime stats. This is what the Daily UI relies on — if Phase 1
  // succeeded at the storage layer, the Daily table will show non-zero.
  const merged = await getWords()
  const mergedWord = merged.find((w) => w.id === 'phase1-a')
  assert.ok(mergedWord, 'word must still exist after merge')
  assert.equal(mergedWord.stats.correctCount, 1, 'getWords must merge the patch')
}

// ---- B. recordDailyAttempt sees the merged lifetime when called AFTER the patch ----
{
  await reset()
  const baseline = makeWord('phase1-b', { correctCount: 4, wrongCount: 1 })
  await setWords([baseline])

  const answered = {
    ...baseline,
    stats: {
      ...baseline.stats,
      correctCount: 5,
      lastReviewedAt: NOW_MS + 1_000,
    },
  }

  // Post-Phase-1 ordering: lifetime patch first, then daily attempt.
  await saveWordProgressPatches([answered])
  await recordDailyAttempt({
    wordId: answered.id,
    word: answered.word,
    reading: answered.reading,
    definition: answered.definition,
    deckId: answered.deckId,
    correct: true,
    responseTimeMs: 1234,
    wasNewWord: false,
    becameLearned: false,
    occurredAt: NOW_MS + 1_000,
  })

  const dailyStats = await getDailyStats()
  const dayKey = Object.keys(dailyStats)[0]
  assert.ok(dayKey, 'dailyStats must have at least one day')
  const record = dailyStats[dayKey]
  const dayEntry = record.words['phase1-b']
  assert.ok(dayEntry, 'daily entry for phase1-b must exist')
  assert.equal(dayEntry.correctCount, 1, 'daily entry must record 1 correct')
  assert.equal(dayEntry.totalResponseTimeMs, 1234, 'daily entry must record the response time')

  // Cross-check: lifetime via getWords must show the cumulative count.
  const merged = await getWords()
  const mergedWord = merged.find((w) => w.id === 'phase1-b')
  assert.equal(mergedWord.stats.correctCount, 5, 'lifetime must reflect the patched value')
}

// ---- C. BUG-1 fingerprint: daily entry without a matching lifetime is impossible ----
//
// Pre-Phase-1, the answer flow could write the daily entry while leaving
// the lifetime patch unwritten (popup closed before the 350 ms debounce
// fired). The Daily UI would then show a "0/0/0/X.Xs" row for that word.
//
// Post-Phase-1, the await on saveWordProgressPatches happens BEFORE
// recordDailyAttempt, so if a daily entry exists for an answered word,
// there must also be a corresponding patch (or a merged stats bump in
// `words`). The assertion below codifies that invariant for the test deck.
{
  await reset()
  const baseline = makeWord('phase1-c', { correctCount: 0, wrongCount: 0 })
  await setWords([baseline])

  // Simulate the post-Phase-1 ordering: persist patch, then daily.
  const answered = { ...baseline, stats: { ...baseline.stats, correctCount: 1 } }
  await saveWordProgressPatches([answered])
  await recordDailyAttempt({
    wordId: answered.id,
    word: answered.word,
    reading: answered.reading,
    definition: answered.definition,
    deckId: answered.deckId,
    correct: true,
    responseTimeMs: 999,
    wasNewWord: true,
    becameLearned: false,
    occurredAt: NOW_MS + 2_000,
  })

  // Now "close the popup": no further IO. Re-read both keys.
  const dailyStats = await getDailyStats()
  const dayKey = Object.keys(dailyStats)[0]
  const dayEntry = dailyStats[dayKey].words['phase1-c']
  const merged = await getWords()
  const mergedWord = merged.find((w) => w.id === 'phase1-c')

  assert.ok(dayEntry, 'daily entry survived popup close')
  assert.equal(dayEntry.correctCount, 1, 'daily count is 1')
  // The Phase 1 invariant: a daily entry implies non-zero lifetime.
  const lifetimeTotal = mergedWord.stats.correctCount + mergedWord.stats.wrongCount
  assert.ok(
    lifetimeTotal >= 1,
    `BUG-1 regression: daily counted an answer but lifetime is still ${lifetimeTotal}`,
  )
}

// ---- D. flushWordProgressPatchesToWords is also idempotent ----
//
// Phase 1 keeps the 45 s safety-net merge timer. After the per-answer
// flush, flushWordProgressPatchesToWords must safely no-op when no
// patches are pending.
{
  await reset()
  await flushWordProgressPatchesToWords() // no patches yet, must not throw
  assert.equal(store.get('wordProgressPatches'), undefined, 'no patch key created')

  const baseline = makeWord('phase1-d')
  await setWords([baseline])
  await saveWordProgressPatches([{ ...baseline, stats: { ...baseline.stats, correctCount: 2 } }])
  await flushWordProgressPatchesToWords()
  assert.equal(store.get('wordProgressPatches'), undefined, 'merge must clear the patch buffer')
  const after = store.get('words').find((w) => w.id === 'phase1-d')
  assert.equal(after.stats.correctCount, 2, 'merge must apply the patch into words')

  // Idempotent second call.
  await flushWordProgressPatchesToWords()
  assert.equal(store.get('wordProgressPatches'), undefined, 'no-op merge keeps state clean')
}

fs.rmSync(tempRoot, { recursive: true, force: true })
console.log('phase-1 persistence tests passed')

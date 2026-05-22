import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { createRequire } from 'node:module'
import ts from 'typescript'

const require = createRequire(import.meta.url)
const root = process.cwd()
const tempRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'vocabtap-scheduler-distribution-'))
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
  getNextSchedulerPoolAfterAnswer,
  migrateWordsForScheduler,
} = require(path.join(tempShared, 'rotatingScheduler.js'))

const DAY_MS = 24 * 60 * 60 * 1000
const HOUR_MS = 60 * 60 * 1000
const ROUND_SIZE = 10
const MASTERED_AVERAGE_LIMIT = 2
const FOLLOWUP_WINDOW_QUESTIONS = 30
const FOLLOWUP_SUCCESS_RATE = 0.8
const OLD_MASTERED_SUSPICIOUS_THRESHOLD = 8
const LEARNING_GRADUATION_STREAK = 3

function makeRng(seed) {
  let state = seed >>> 0
  return () => {
    state = (state * 1664525 + 1013904223) >>> 0
    return state / 0x100000000
  }
}

function withSeededRandom(seed, fn) {
  const originalRandom = Math.random
  Math.random = makeRng(seed)
  try {
    return fn()
  } finally {
    Math.random = originalRandom
  }
}

function settings(extra = {}) {
  return {
    ...DEFAULT_SETTINGS,
    activeDeckId: 'default',
    questionsPerSession: ROUND_SIZE,
    minNewPerRound: 1,
    maxNewPerRound: 3,
    masteryStreakRequired: 3,
    masteryRateRequired: 80,
    masteryRecentCount: 10,
    ...extra,
  }
}

function word(id, statsPatch = {}, extra = {}) {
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
    createdAt: extra.createdAt ?? 1_000,
    updatedAt: extra.updatedAt ?? 1_000,
    stats: {
      ...defaultStats(),
      ...statsPatch,
    },
    ...extra,
  }
}

function newWord(index, now) {
  return word(`new-${String(index).padStart(3, '0')}`, {
    schedulerVersion: 1,
    schedulerPool: 'newQueue',
    memoryStage: 'learning',
    createdAt: now - index * 1_000,
    nextReviewAt: 0,
    lastReviewedAt: 0,
  }, {
    createdAt: now - index * 1_000,
  })
}

function followUpWord(index, now) {
  return word(`followup-${String(index).padStart(3, '0')}`, {
    schedulerVersion: 1,
    schedulerPool: 'learningPool',
    autoLearnType: 'new',
    autoLearnProgress: 1,
    autoLearnTarget: 5,
    autoLearnStartedAt: now - HOUR_MS,
    consecutiveCorrect: 1,
    correctCount: 1,
    repetitions: 1,
    recentHistory: [true],
    memoryStage: 'learning',
    memoryScore: 20,
    lastReviewedAt: now - HOUR_MS,
    nextReviewAt: now,
  })
}

function relearnWord(index, now) {
  return word(`weak-${String(index).padStart(3, '0')}`, {
    schedulerVersion: 1,
    schedulerPool: 'relearnPool',
    autoLearnType: 'relearn',
    autoLearnProgress: 0,
    autoLearnTarget: 3,
    autoLearnStartedAt: now - 2 * DAY_MS,
    consecutiveCorrect: 0,
    correctCount: 2,
    wrongCount: 4,
    repetitions: 0,
    recentHistory: [false, true, false],
    memoryStage: 'weak',
    memoryScore: 18,
    lastReviewedAt: now - 2 * HOUR_MS,
    nextReviewAt: now,
  })
}

function learningWeakWord(index, now) {
  return word(`learning-weak-${String(index).padStart(3, '0')}`, {
    schedulerVersion: 1,
    schedulerPool: 'learningPool',
    autoLearnType: 'new',
    autoLearnProgress: 2,
    autoLearnTarget: 5,
    autoLearnStartedAt: now - 2 * HOUR_MS,
    consecutiveCorrect: 1,
    correctCount: 2,
    wrongCount: 1,
    repetitions: 1,
    recentHistory: [true, false, true],
    memoryStage: 'learning',
    memoryScore: 35,
    lastReviewedAt: now - HOUR_MS,
    nextReviewAt: now,
  })
}

function recentReviewWord(index, now, due = true) {
  return word(`recent-${String(index).padStart(3, '0')}`, {
    schedulerVersion: 1,
    schedulerPool: 'recentReviewPool',
    consecutiveCorrect: 3,
    correctCount: 8,
    wrongCount: 1,
    repetitions: 3,
    recentHistory: [true, true, true, true, false, true, true, true],
    memoryStage: 'stable',
    memoryScore: 68,
    needsNearReview: due && index <= 4,
    nearReviewChecksRemaining: due && index <= 4 ? 1 : 0,
    lastReviewedAt: now - (due ? 3 * DAY_MS : 3 * HOUR_MS),
    nextReviewAt: due ? now : now + DAY_MS,
  })
}

function masteredWord(index, now, due = false) {
  return word(`mastered-${String(index).padStart(3, '0')}`, {
    schedulerVersion: 1,
    schedulerPool: 'masteredPool',
    consecutiveCorrect: 8,
    correctCount: 24,
    wrongCount: 1,
    repetitions: 8,
    interval: 14,
    recentHistory: [true, true, true, true, true, true, true, true, true, false],
    recentReviewRtHistory: [2200, 2400, 2600, 2300],
    memoryStage: 'mastered',
    memoryScore: 92,
    lastReviewedAt: now - (due ? 16 * DAY_MS : 2 * DAY_MS),
    nextReviewAt: due ? now : now + 12 * DAY_MS,
  })
}

function buildDeck(now) {
  return [
    ...Array.from({ length: 120 }, (_, index) => newWord(index + 1, now)),
    ...Array.from({ length: 6 }, (_, index) => followUpWord(index + 1, now)),
    ...Array.from({ length: 2 }, (_, index) => relearnWord(index + 1, now)),
    ...Array.from({ length: 1 }, (_, index) => learningWeakWord(index + 1, now)),
    ...Array.from({ length: 16 }, (_, index) => recentReviewWord(index + 1, now, index < 6)),
    ...Array.from({ length: 40 }, (_, index) => masteredWord(index + 1, now, index < 8)),
  ]
}

function isOldMasteredPool(pool) {
  return pool === 'recentReviewPool' || pool === 'masteredPool'
}

function isStableOrMasteredWord(word) {
  const pool = word.stats.schedulerPool ?? 'newQueue'
  if (pool === 'masteredPool') return true
  if (pool !== 'recentReviewPool') return false
  if (word.stats.needsNearReview || (word.stats.nearReviewChecksRemaining ?? 0) > 0) return false
  return word.stats.memoryStage === 'stable' || word.stats.memoryStage === 'mastered'
}

function isWeakPool(word) {
  const pool = word.stats.schedulerPool ?? 'newQueue'
  return pool === 'relearnPool' || (pool === 'learningPool' && (word.stats.consecutiveCorrect ?? 0) < LEARNING_GRADUATION_STREAK)
}

function isFollowUpWord(word) {
  return word.stats.schedulerPool === 'learningPool'
    && word.stats.autoLearnType === 'new'
    && (word.stats.consecutiveCorrect ?? 0) < LEARNING_GRADUATION_STREAK
}

function hasAlternatives(words, selectedIds) {
  const selected = new Set(selectedIds)
  return words.some((candidate) => {
    if (selected.has(candidate.id)) return false
    const pool = candidate.stats.schedulerPool ?? 'newQueue'
    if (isOldMasteredPool(pool)) return false
    return pool === 'newQueue' || pool === 'learningPool' || pool === 'relearnPool' || pool === 'flaggedPool'
  })
}

function pickOutcome(word, rng) {
  const pool = word.stats.schedulerPool ?? 'newQueue'
  const roll = rng()
  if (pool === 'newQueue') return roll < 0.88
  if (pool === 'relearnPool') return roll < 0.68
  if (pool === 'learningPool') return roll < 0.76
  if (pool === 'recentReviewPool') return roll < 0.9
  if (pool === 'masteredPool') return roll < 0.96
  return roll < 0.82
}

function responseTimeFor(word, correct, rng) {
  const pool = word.stats.schedulerPool ?? 'newQueue'
  const jitter = Math.floor(rng() * 900)
  if (!correct) return 7_000 + jitter
  if (pool === 'masteredPool') return 1_800 + jitter
  if (pool === 'recentReviewPool') return 2_500 + jitter
  if (pool === 'newQueue') return 4_500 + jitter
  return 3_800 + jitter
}

function applyManualAnswer(wordToUpdate, correct, baseSettings, now, responseTimeMs) {
  const stats = {
    ...defaultStats(),
    ...wordToUpdate.stats,
  }
  const wasNewAdmission = (stats.schedulerPool ?? 'newQueue') === 'newQueue'

  stats.lastReviewedAt = now
  stats.lastResponseTimeMs = responseTimeMs
  stats.avgResponseTimeMs = stats.avgResponseTimeMs
    ? Math.round((stats.avgResponseTimeMs * 0.7) + (responseTimeMs * 0.3))
    : responseTimeMs
  stats.recentHistory = [...(stats.recentHistory ?? []), correct].slice(-10)

  if (correct) {
    stats.correctCount = (stats.correctCount ?? 0) + 1
    stats.correctStreak = (stats.correctStreak ?? 0) + 1
    stats.repetitions = (stats.repetitions ?? 0) + 1
  } else {
    stats.wrongCount = (stats.wrongCount ?? 0) + 1
    stats.rawWrongCount = (stats.rawWrongCount ?? 0) + 1
    stats.correctStreak = 0
    stats.repetitions = 0
  }

  const transitioned = getNextSchedulerPoolAfterAnswer(
    { ...wordToUpdate, stats },
    correct,
    baseSettings,
    now,
    responseTimeMs,
    'jp-vn',
  )
  Object.assign(stats, transitioned)

  if (!correct) {
    stats.autoLearnType = 'relearn'
    stats.autoLearnProgress = 0
    stats.autoLearnTarget = 3
    stats.autoLearnStartedAt = stats.autoLearnStartedAt || now
  } else if (wasNewAdmission) {
    stats.autoLearnType = 'new'
    stats.autoLearnProgress = 1
    stats.autoLearnTarget = 5
    stats.autoLearnStartedAt = now
  } else if (stats.autoLearnType === 'new') {
    const nextProgress = (stats.autoLearnProgress ?? 0) + 1
    if (nextProgress >= 5) {
      stats.autoLearnType = undefined
      stats.autoLearnProgress = 0
      stats.autoLearnTarget = undefined
    } else {
      stats.autoLearnProgress = nextProgress
      stats.autoLearnTarget = 5
    }
  } else if (stats.autoLearnType === 'relearn') {
    const nextProgress = (stats.autoLearnProgress ?? 0) + 1
    if (nextProgress >= 3) {
      stats.autoLearnType = undefined
      stats.autoLearnProgress = 0
      stats.autoLearnTarget = undefined
    } else {
      stats.autoLearnProgress = nextProgress
      stats.autoLearnTarget = 3
    }
  }

  return {
    ...wordToUpdate,
    updatedAt: now,
    stats,
  }
}

function countBy(items, getKey) {
  const counts = {}
  for (const item of items) {
    const key = getKey(item)
    counts[key] = (counts[key] ?? 0) + 1
  }
  return counts
}

function topEntries(counts, limit = 8) {
  return Object.entries(counts)
    .sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0]))
    .slice(0, limit)
}

function compactSession(session) {
  return {
    session: session.session,
    pools: session.pools,
    oldMasteredCount: session.oldMasteredCount,
    masteredCount: session.masteredCount,
    newIntroductions: session.newIntroductions,
    followUps: session.followUps,
    stableConsecutiveRepeats: session.stableConsecutiveRepeats,
    selected: session.selected.map((item) => `${item.id}:${item.pool}`).join(', '),
  }
}

function runScenario({ label, sessions, seed }) {
  const baseSettings = settings()
  const rng = makeRng(seed + 1000)
  const startedAt = 1_700_000_000_000
  let now = startedAt
  let words = migrateWordsForScheduler(buildDeck(now), baseSettings, now).words
  let state = null
  const sessionsReport = []
  const selectedCounts = {}
  const introduced = new Map()
  const failedInvariants = []

  for (let sessionIndex = 0; sessionIndex < sessions; sessionIndex += 1) {
    now = startedAt + sessionIndex * 10 * 60 * 1000
    const { roundWords, nextState } = buildRoundScheduleFromPersistentPool(
      words,
      ROUND_SIZE,
      'study',
      state,
      baseSettings,
      now,
    )

    state = nextState
    const selectedIds = roundWords.map((item) => item.id)
    const selectedSnapshots = roundWords.map((item) => ({
      id: item.id,
      pool: item.stats.schedulerPool ?? 'newQueue',
      followUp: isFollowUpWord(item),
      weak: isWeakPool(item),
      stableOrMastered: isStableOrMasteredWord(item),
    }))

    for (const selected of selectedSnapshots) {
      selectedCounts[selected.id] = (selectedCounts[selected.id] ?? 0) + 1
    }

    const pools = countBy(selectedSnapshots, (item) => item.pool)
    const masteredCount = pools.masteredPool ?? 0
    const followUpCount = selectedSnapshots.filter((item) => item.followUp).length
    const oldMasteredCount = selectedSnapshots.filter((item) => isOldMasteredPool(item.pool)).length
    const alternativesExist = hasAlternatives(words, selectedIds)
    const previousStableIds = new Set(
      sessionsReport.at(-1)?.selected
        .filter((item) => item.stableOrMastered)
        .map((item) => item.id) ?? [],
    )
    const stableConsecutiveRepeats = selectedSnapshots
      .filter((item) => item.stableOrMastered && previousStableIds.has(item.id))
      .map((item) => item.id)
    const newIntroductions = selectedSnapshots.filter((item) => item.pool === 'newQueue').map((item) => item.id)
    const followUps = selectedSnapshots.filter((item) => item.followUp).map((item) => item.id)
    const questionBase = sessionIndex * ROUND_SIZE

    for (let questionOffset = 0; questionOffset < selectedSnapshots.length; questionOffset += 1) {
      const selected = selectedSnapshots[questionOffset]
      const questionIndex = questionBase + questionOffset
      if (selected.pool === 'newQueue' && !introduced.has(selected.id)) {
        introduced.set(selected.id, { id: selected.id, introducedAt: questionIndex, followUps: [] })
      } else if (introduced.has(selected.id)) {
        const intro = introduced.get(selected.id)
        if (questionIndex > intro.introducedAt && questionIndex <= intro.introducedAt + FOLLOWUP_WINDOW_QUESTIONS) {
          intro.followUps.push(questionIndex)
        }
      }
    }

    const sessionReport = {
      session: sessionIndex + 1,
      selected: selectedSnapshots,
      pools,
      newIntroductions,
      followUps,
      masteredCount,
      followUpCount,
      oldMasteredCount,
      alternativesExist,
      stableConsecutiveRepeats,
    }
    sessionsReport.push(sessionReport)

    if (oldMasteredCount >= OLD_MASTERED_SUSPICIOUS_THRESHOLD && alternativesExist) {
      failedInvariants.push({
        invariant: 'old-mastered-session-cap',
        session: sessionReport,
      })
    }
    if (stableConsecutiveRepeats.length > 0 && alternativesExist) {
      failedInvariants.push({
        invariant: 'stable-consecutive-repeat',
        session: sessionReport,
      })
    }

    const byId = new Map(words.map((item) => [item.id, item]))
    for (let questionOffset = 0; questionOffset < roundWords.length; questionOffset += 1) {
      const selected = roundWords[questionOffset]
      const current = byId.get(selected.id) ?? selected
      const correct = pickOutcome(current, rng)
      const responseTimeMs = responseTimeFor(current, correct, rng)
      byId.set(selected.id, applyManualAnswer(current, correct, baseSettings, now + questionOffset * 1_000, responseTimeMs))
    }
    words = Array.from(byId.values())
  }

  const masteredAverage = sessionsReport.reduce((sum, session) => sum + session.masteredCount, 0) / sessionsReport.length
  if (masteredAverage > MASTERED_AVERAGE_LIMIT) {
    failedInvariants.push({
      invariant: 'mastered-average',
      masteredAverage,
      limit: MASTERED_AVERAGE_LIMIT,
    })
  }

  const totalQuestions = sessions * ROUND_SIZE
  const matureIntroductions = [...introduced.values()].filter((item) => item.introducedAt + FOLLOWUP_WINDOW_QUESTIONS < totalQuestions)
  const introducedWithTwoFollowUps = matureIntroductions.filter((item) => item.followUps.length >= 2)
  const followUpRate = matureIntroductions.length === 0
    ? 1
    : introducedWithTwoFollowUps.length / matureIntroductions.length
  if (followUpRate < FOLLOWUP_SUCCESS_RATE) {
    failedInvariants.push({
      invariant: 'new-followup-rate',
      followUpRate,
      matureIntroductions: matureIntroductions.length,
      introducedWithTwoFollowUps: introducedWithTwoFollowUps.length,
      sample: matureIntroductions
        .filter((item) => item.followUps.length < 2)
        .slice(0, 8)
        .map((item) => ({
          id: item.id,
          introducedAt: item.introducedAt,
          introducedSession: Math.floor(item.introducedAt / ROUND_SIZE) + 1,
          appearances: [item.introducedAt, ...item.followUps],
          appearanceSessions: [item.introducedAt, ...item.followUps].map((questionIndex) => Math.floor(questionIndex / ROUND_SIZE) + 1),
          followUps: item.followUps,
          followUpSessions: item.followUps.map((questionIndex) => Math.floor(questionIndex / ROUND_SIZE) + 1),
          followUpCount: item.followUps.length,
        })),
    })
  }

  const suspiciousSessions = sessionsReport.filter((session) => session.oldMasteredCount >= OLD_MASTERED_SUSPICIOUS_THRESHOLD && session.alternativesExist)
  const stableRepeatSessions = sessionsReport.filter((session) => session.stableConsecutiveRepeats.length > 0 && session.alternativesExist)
  const poolTotals = sessionsReport.reduce((totals, session) => {
    for (const [pool, count] of Object.entries(session.pools)) {
      totals[pool] = (totals[pool] ?? 0) + count
    }
    return totals
  }, {})

  return {
    label,
    sessions,
    seed,
    sessionsReport,
    poolTotals,
    masteredAverage,
    introducedCount: introduced.size,
    matureIntroductions: matureIntroductions.length,
    introducedWithTwoFollowUps: introducedWithTwoFollowUps.length,
    followUpRate,
    suspiciousSessions,
    stableRepeatSessions,
    topRepeatedWords: topEntries(selectedCounts),
    failedInvariants,
  }
}

function printScenario(result) {
  console.log(`\n=== ${result.label}: ${result.sessions} sessions x ${ROUND_SIZE} questions ===`)
  console.log('Pool totals:', result.poolTotals)
  console.log('Introduced new words:', result.introducedCount)
  console.log(
    `Introduced new words with >=2 follow-ups within ${FOLLOWUP_WINDOW_QUESTIONS} questions: `
      + `${result.introducedWithTwoFollowUps}/${result.matureIntroductions} (${(result.followUpRate * 100).toFixed(1)}%)`,
  )
  const maxMastered = Math.max(...result.sessionsReport.map((session) => session.masteredCount))
  const maxFollowUps = Math.max(...result.sessionsReport.map((session) => session.followUpCount))
  console.log(`Average mastered cards per session: ${result.masteredAverage.toFixed(2)}`)
  console.log(`Max mastered cards in a session: ${maxMastered}`)
  console.log(`Max new follow-up cards in a session: ${maxFollowUps}`)
  console.log('Top repeated words:', result.topRepeatedWords.map(([id, count]) => `${id}:${count}`).join(', '))
  console.log(`Suspicious sessions with >=${OLD_MASTERED_SUSPICIOUS_THRESHOLD} old/mastered cards: ${result.suspiciousSessions.length}`)
  for (const session of result.suspiciousSessions.slice(0, 3)) {
    console.log('  suspicious sample:', compactSession(session))
  }
  console.log(`Stable/mastered consecutive-repeat sessions: ${result.stableRepeatSessions.length}`)
  for (const session of result.stableRepeatSessions.slice(0, 3)) {
    console.log('  repeat sample:', compactSession(session))
  }
  if (result.failedInvariants.length > 0) {
    console.log('Failed invariants:')
    for (const failure of result.failedInvariants.slice(0, 8)) {
      if (failure.session) {
        console.log(`  - ${failure.invariant}:`, compactSession(failure.session))
      } else {
        console.log(`  - ${failure.invariant}:`, failure)
      }
    }
  } else {
    console.log('All invariants passed.')
  }
}

const results = withSeededRandom(42, () => [
  runScenario({ label: 'short stress', sessions: 20, seed: 20_042 }),
  runScenario({ label: 'long stress', sessions: 100, seed: 100_042 }),
])

for (const result of results) {
  printScenario(result)
}

const failures = results.flatMap((result) => result.failedInvariants.map((failure) => ({ result, failure })))

fs.rmSync(tempRoot, { recursive: true, force: true })

if (failures.length > 0) {
  console.error('\nScheduler distribution simulator failed.')
  console.error('Smallest proposed fix: inspect the first failing invariant above before changing production logic; likely target scheduler quota/cooldown/follow-up logic only if this synthetic fixture reflects the intended behavior.')
  process.exitCode = 1
} else {
  assert.equal(failures.length, 0)
  console.log('\nscheduler distribution simulator passed')
}

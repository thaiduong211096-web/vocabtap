import type { QuizCoreEvent, QuizWord } from '../models/quizTypes'
import type { LegacyQuizFilter, QuizRequest as LegacyQuizRequest } from '../../../shared/quizPool'
import type { Settings, Word } from '../../../shared/types'
import { DEFAULT_SETTINGS, defaultStats } from '../../../shared/types'
import {
  adaptLegacyQuizRequestToBatchRequest,
  adaptLegacySettingsToPolicies,
  adaptLegacyStatsToWordProgress,
  adaptLegacyWordToQuizWord,
  adaptQuizEventsToCompatibilityCommands,
  adaptWordProgressToLegacyStatsPatch,
  createRollbackPlan,
  migrateIdempotently,
  V2_TO_V1_POOL_MAPPING_NOTES,
} from '../adapters/legacyAdapters'

const NOW = 1_700_000_000_000

function assert(condition: unknown, message: string): asserts condition {
  if (!condition) throw new Error(message)
}

function test(name: string, fn: () => void): void {
  try {
    fn()
    console.log(`✓ ${name}`)
  } catch (error) {
    console.error(`✗ ${name}`)
    throw error
  }
}

function makeSettings(overrides: Partial<Settings> = {}): Settings {
  return {
    ...DEFAULT_SETTINGS,
    activeDeckId: 'deck-a',
    questionsPerSession: 6,
    freeWritingQuestionsPerSession: 2,
    minNewPerRound: 2,
    masteryRateRequired: 80,
    ...overrides,
  }
}

function makeLegacyWord(overrides: Partial<Word> = {}): Word {
  return {
    id: 'word-1',
    word: '猫',
    reading: 'ねこ',
    definition: 'cat',
    notes: 'note',
    context: 'context',
    sourceUrl: 'https://example.test',
    tags: { group: 'lesson-1', jlpt: 'N5', partOfSpeech: 'noun' },
    deckId: 'deck-a',
    sourceLang: 'ja',
    targetLang: 'en',
    createdAt: NOW - 10_000,
    updatedAt: NOW - 5_000,
    stats: {
      ...defaultStats(),
      easeFactor: 2.7,
      interval: 3,
      repetitions: 5,
      nextReviewAt: NOW + 60_000,
      lastReviewedAt: NOW - 60_000,
      correctCount: 4,
      wrongCount: 1,
      recentHistory: [true, true, false, true],
      lastResponseTimeMs: 1400,
      avgResponseTimeMs: 1800,
      correctStreak: 2,
      memoryScore: 66,
      memoryStage: 'stable',
      schedulerPool: 'recentReviewPool',
      schedulerVersion: 1,
      consecutiveCorrect: 2,
      learnedCycles: 1,
      recentReviewStreak: 2,
      needsNearReview: false,
      lastPoolTransitionAt: NOW - 120_000,
      isFlagged: false,
    },
    ...overrides,
  }
}

test('V1 word with stats converts to V2 and back without losing critical fields', () => {
  const word = makeLegacyWord()
  const quizWord = adaptLegacyWordToQuizWord(word, 'fallback')
  const progress = adaptLegacyStatsToWordProgress(word, NOW)
  const patch = adaptWordProgressToLegacyStatsPatch(progress)

  assert(quizWord.id === word.id, 'word id should survive V1 -> V2')
  assert(quizWord.surface === word.word, 'surface should map from legacy word')
  assert(quizWord.deckId === word.deckId, 'deck id should survive V1 -> V2')
  assert(progress.wordId === word.id, 'progress word id should match')
  assert(progress.correctCount === word.stats.correctCount, 'correctCount should survive')
  assert(progress.wrongCount === word.stats.wrongCount, 'wrongCount should survive')
  assert(progress.memoryStage === 'stable', 'stable memory stage should survive')
  assert(patch.stats.correctCount === word.stats.correctCount, 'correctCount should survive V2 -> V1 patch')
  assert(patch.stats.wrongCount === word.stats.wrongCount, 'wrongCount should survive V2 -> V1 patch')
  assert(patch.stats.memoryScore === word.stats.memoryScore, 'memoryScore should survive V2 -> V1 patch')
  assert(patch.stats.nextReviewAt === word.stats.nextReviewAt, 'nextReviewAt should survive V2 -> V1 patch')
})

test('old quiz request converts to V2 request correctly', () => {
  const settings = makeSettings({ defaultQuizMode: 'free-writing' })
  const request: LegacyQuizRequest = {
    source: 'auto',
    count: 7,
    sessionMode: 'review-once',
    selection: { wordGroups: ['lesson-1'], kanjiGroups: ['猫'] },
  }
  const filter: LegacyQuizFilter = { ids: ['word-1', 'word-2'], group: 'lesson-2' }
  const v2 = adaptLegacyQuizRequestToBatchRequest({ request, filter, settings, now: NOW })

  assert(v2.source === 'auto', 'source should map')
  assert(v2.deckId === 'deck-a', 'active deck should map')
  assert(v2.batchSize === 7, 'legacy count should become batchSize')
  assert(v2.mode === 'freeWriting', 'free writing mode should map')
  assert(v2.strategy === 'reviewOnce', 'review-once should map')
  assert(v2.selection?.wordGroups.includes('lesson-1'), 'selection word group should map')
  assert(v2.selection?.wordGroups.includes('lesson-2'), 'legacy filter group should map')
  assert(v2.selection?.kanjiGroups.includes('猫'), 'kanji selection should map')
  assert(v2.selection?.explicitWordIds?.includes('word-2'), 'explicit ids should map')
})

test('mastered/stable V1 words become stable/mastered V2 progress', () => {
  const stable = adaptLegacyStatsToWordProgress(makeLegacyWord({ stats: { ...defaultStats(), repetitions: 8, memoryScore: 65, memoryStage: 'stable', schedulerPool: 'recentReviewPool' } }), NOW)
  const mastered = adaptLegacyStatsToWordProgress(makeLegacyWord({ stats: { ...defaultStats(), repetitions: 12, memoryScore: 90, memoryStage: 'mastered', schedulerPool: 'masteredPool' } }), NOW)

  assert(stable.memoryStage === 'stable', 'stable legacy stage should become stable V2 stage')
  assert(stable.pool === 'stable', 'stable legacy word should become stable V2 pool')
  assert(mastered.memoryStage === 'mastered', 'mastered legacy stage should become mastered V2 stage')
  assert(mastered.pool === 'mastered', 'mastered legacy word should become mastered V2 pool')
})

test('relearn/near-review V1 words become weak/relearning V2 progress', () => {
  const relearn = adaptLegacyStatsToWordProgress(makeLegacyWord({ stats: { ...defaultStats(), repetitions: 3, memoryScore: 15, memoryStage: 'weak', schedulerPool: 'relearnPool', needsNearReview: true } }), NOW)
  const nearReview = adaptLegacyStatsToWordProgress(makeLegacyWord({ stats: { ...defaultStats(), repetitions: 3, memoryScore: 20, needsNearReview: true } }), NOW)

  assert(relearn.memoryStage === 'weak', 'weak legacy stage should become weak V2 stage')
  assert(relearn.pool === 'relearning', 'relearnPool should become relearning V2 pool')
  assert(relearn.flags.needsNearReview, 'near review flag should survive')
  assert(nearReview.pool === 'relearning', 'needsNearReview should force relearning V2 pool')
})

test('V2 progress patch can be applied through current storage-compatible format', () => {
  const word = makeLegacyWord()
  const progress = adaptLegacyStatsToWordProgress(word, NOW)
  const patch = adaptWordProgressToLegacyStatsPatch({
    ...progress,
    attempts: progress.attempts + 1,
    correctCount: progress.correctCount + 1,
    nextEligibleAt: NOW + 86_400_000,
    memoryStage: 'mastered',
    pool: 'mastered',
  })
  const merged: Word = { ...word, stats: { ...word.stats, ...patch.stats } }

  assert(patch.stats.schedulerVersion === 2, 'storage patch should carry schedulerVersion 2')
  assert(merged.stats.correctCount === word.stats.correctCount + 1, 'storage-compatible patch should update correctCount')
  assert(merged.stats.schedulerPool === 'masteredPool', 'V2 mastered pool should map to legacy masteredPool')
  assert(merged.stats.memoryStage === 'mastered', 'V2 mastered stage should map to legacy mastered stage')
  assert(merged.stats.nextReviewAt === NOW + 86_400_000, 'V2 eligibility should map to legacy nextReviewAt')
})

test('V2 quiz events become storage/sync/dailyStats-compatible commands', () => {
  const word = adaptLegacyWordToQuizWord(makeLegacyWord(), 'deck-a')
  const progress = adaptLegacyStatsToWordProgress(makeLegacyWord(), NOW)
  const wordsById = new Map<string, QuizWord>([[word.id, word]])
  const events: QuizCoreEvent[] = [
    { type: 'WORD_PROGRESS_CHANGED', wordId: word.id, before: progress, after: progress, changedAt: NOW },
    { type: 'SYNC_PROGRESS_REQUESTED', wordId: word.id, progress, priority: 'counter', requestedAt: NOW },
    { type: 'DAILY_STATS_INCREMENTED', wordId: word.id, outcome: 'correct', at: NOW, responseTimeMs: 1234, wasNewWord: true, becameLearned: true, answerMode: 'recognition', batchSize: 4, itemRole: 'dueReview', previousPool: 'learning', nextPool: 'stable', previousMemoryStage: 'learning', nextMemoryStage: 'stable' },
    { type: 'QUIZ_SESSION_COMPLETED', sessionId: 'session-1', at: NOW, batchSize: 4, answerMode: 'recognition' },
  ]
  const commands = adaptQuizEventsToCompatibilityCommands(events, wordsById)

  assert(commands.some((command) => command.type === 'saveProgressPatch'), 'progress event should create storage patch command')
  assert(commands.some((command) => command.type === 'queueProgressSync'), 'sync event should create sync command')
  const dailyCommand = commands.find((command) => command.type === 'recordDailyAttempt')
  assert(dailyCommand?.type === 'recordDailyAttempt', 'daily event should create daily attempt command')
  assert(dailyCommand.input.responseTimeMs === 1234, 'daily command should preserve responseTimeMs')
  assert(dailyCommand.input.wasNewWord === true, 'daily command should preserve wasNewWord')
  assert(dailyCommand.input.becameLearned === true, 'daily command should preserve becameLearned')
  assert(commands.some((command) => command.type === 'recordDailyQuizSession'), 'session completion should create daily session command')
})

test('round-trip preserves legacy-only and unknown stats fields', () => {
  const word = makeLegacyWord({
    stats: {
      ...defaultStats(),
      easeFactor: 3.1,
      interval: 14,
      learnedCycles: 7,
      progressResetAt: NOW - 9_000,
      nearReviewChecksRemaining: 2,
      recentReviewRtHistory: [1000, 1200, 1300],
      autoLearnType: 'relearn',
      autoLearnProgress: 2,
      autoLearnTarget: 5,
      autoDeepQuotaCounted: true,
      customLegacyField: 'survive-me',
    } as Word['stats'] & Record<string, unknown>,
  })
  const progress = adaptLegacyStatsToWordProgress(word, NOW)
  const patch = adaptWordProgressToLegacyStatsPatch(progress)

  assert(patch.stats.easeFactor === 3.1, 'easeFactor should survive round-trip')
  assert(patch.stats.interval === 14, 'interval should survive round-trip')
  assert(patch.stats.learnedCycles === 7, 'learnedCycles should survive round-trip')
  assert(patch.stats.progressResetAt === NOW - 9_000, 'progressResetAt should survive round-trip')
  assert(patch.stats.nearReviewChecksRemaining === 2, 'nearReviewChecksRemaining should survive round-trip')
  assert(Array.isArray(patch.stats.recentReviewRtHistory), 'recentReviewRtHistory should survive round-trip')
  assert(patch.stats.autoLearnType === 'relearn', 'autoLearnType should survive round-trip')
  assert(patch.stats.autoLearnProgress === 2, 'autoLearnProgress should survive round-trip')
  assert(patch.stats.autoLearnTarget === 5, 'autoLearnTarget should survive round-trip')
  assert(patch.stats.autoDeepQuotaCounted === true, 'autoDeepQuotaCounted should survive round-trip')
  assert(patch.stats.customLegacyField === 'survive-me', 'unknown stats fields should survive round-trip')
})

test('skip outcome does not corrupt V1 recentHistory', () => {
  const word = makeLegacyWord({ stats: { ...defaultStats(), recentHistory: [true, false, true] } })
  const progress = adaptLegacyStatsToWordProgress(word, NOW)
  const patch = adaptWordProgressToLegacyStatsPatch({ ...progress, recentOutcomes: [...progress.recentOutcomes, 'skip'] })

  assert(JSON.stringify(patch.stats.recentHistory) === JSON.stringify([true, false, true]), 'skip should be omitted from V1 boolean recentHistory')
})

test('stable/mastered fallback mapping is documented and tested', () => {
  const stable = adaptWordProgressToLegacyStatsPatch({ ...adaptLegacyStatsToWordProgress(makeLegacyWord(), NOW), memoryStage: 'stable', pool: 'stable' })
  const mastered = adaptWordProgressToLegacyStatsPatch({ ...adaptLegacyStatsToWordProgress(makeLegacyWord(), NOW), memoryStage: 'mastered', pool: 'mastered' })

  assert(stable.stats.schedulerPool === 'recentReviewPool', 'V2 stable should fallback to V1 recentReviewPool')
  assert(stable.stats.memoryStage === 'stable', 'V2 stable should preserve V1 memoryStage stable')
  assert(mastered.stats.schedulerPool === 'masteredPool', 'V2 mastered should map to V1 masteredPool')
  assert(mastered.stats.memoryStage === 'mastered', 'V2 mastered should preserve V1 memoryStage mastered')
  assert(V2_TO_V1_POOL_MAPPING_NOTES.stable.includes('recentReviewPool'), 'stable fallback mapping should be documented')
  assert(V2_TO_V1_POOL_MAPPING_NOTES.mastered.includes('masteredPool'), 'mastered mapping should be documented')
})


test('migration can run twice safely', () => {
  const legacyState = { words: [makeLegacyWord()], settings: makeSettings() }
  const migrate = (state: typeof legacyState) => ({ words: state.words.map((word) => adaptLegacyWordToQuizWord(word, state.settings.activeDeckId)) })
  const first = migrateIdempotently(legacyState, migrate, NOW)
  const second = migrateIdempotently(first, migrate, NOW + 1)
  const rollback = createRollbackPlan(second)

  assert(first === second, 'second migration should return existing envelope unchanged')
  assert(second.dataVersion === 2, 'migration envelope should carry dataVersion 2')
  assert(second.backup.dataVersion === 1, 'backup should preserve legacy dataVersion 1 shape')
  assert(second.backup.state.words[0]?.id === legacyState.words[0]?.id, 'backup should preserve legacy state')
  assert(rollback?.canRollback, 'rollback plan should be available')
  assert(rollback.restoreState.words[0]?.id === legacyState.words[0]?.id, 'rollback plan should restore backup state')
})

test('V1 settings convert to V2 policies', () => {
  const settings = makeSettings({ questionsPerSession: 9, minNewPerRound: 3, intervalMinutes: 10, masteryRateRequired: 82 })
  const policies = adaptLegacySettingsToPolicies(settings)

  assert(policies.batch.maxBatchSize === 9, 'questionsPerSession should map to maxBatchSize')
  assert(policies.batch.newWordMaxPerBatch === 3, 'minNewPerRound should map to newWordMaxPerBatch')
  assert(policies.queue.correctBaseIntervalMs === 600_000, 'intervalMinutes should map to correctBaseIntervalMs')
  assert(policies.memory.masteredThreshold === 82, 'masteryRateRequired should map to masteredThreshold')
})

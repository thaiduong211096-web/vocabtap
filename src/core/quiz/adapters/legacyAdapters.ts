import type { DailyAttemptInput } from '../../../shared/dailyStats'
import type { LegacyQuizFilter, QuizRequest as LegacyQuizRequest } from '../../../shared/quizPool'
import type { Settings, Word } from '../../../shared/types'
import type { QuizCoreEvent, QuizBatchRequest, QuizSelection, QuizWord, ReviewOutcome, WordProgress, QueuePool, MemoryStage } from '../models/quizTypes'
import { DEFAULT_BATCH_POLICY, DEFAULT_MEMORY_POLICY, DEFAULT_QUEUE_POLICY, DEFAULT_REVIEW_POLICY, type BatchPolicy, type MemoryPolicy, type QueuePolicy, type ReviewPolicy } from '../policies/defaultPolicies'

export const V2_QUIZ_MIGRATION_DATA_VERSION = 2

export interface LegacyAdapterPolicies {
  batch: BatchPolicy
  queue: QueuePolicy
  review: ReviewPolicy
  memory: MemoryPolicy
}

export interface MigrationBackup<TLegacyState> {
  dataVersion: 1
  createdAt: number
  reason: 'v2-quiz-core-migration'
  state: TLegacyState
}

export interface MigrationEnvelope<TV2State, TLegacyState> {
  dataVersion: 2
  migratedAt: number
  sourceVersion: 1 | 2
  backup: MigrationBackup<TLegacyState>
  state: TV2State
}

export interface MigrationRollbackPlan<TLegacyState> {
  canRollback: boolean
  reason: string
  restoreState: TLegacyState
}

export interface LegacyStatsPatch {
  stats: Partial<Word['stats']> & Record<string, unknown>
}

export const V2_TO_V1_POOL_MAPPING_NOTES = {
  stable: 'V1 has no dedicated stable scheduler pool, so V2 stable maps to recentReviewPool while preserving memoryStage=stable.',
  mastered: 'V2 mastered maps to V1 masteredPool and memoryStage=mastered.',
} as const

const LEGACY_ONLY_STATS_FIELDS = [
  'easeFactor',
  'interval',
  'learnedCycles',
  'progressResetAt',
  'nearReviewChecksRemaining',
  'recentReviewRtHistory',
  'autoLearnType',
  'autoLearnProgress',
  'autoLearnTarget',
  'autoDeepQuotaCounted',
] as const

export type CompatibilityCommand =
  | { type: 'saveProgressPatch'; wordId: string; patch: LegacyStatsPatch; requestedAt: number }
  | { type: 'queueProgressSync'; wordId: string; patch: LegacyStatsPatch; priority: 'counter' | 'milestone'; requestedAt: number }
  | { type: 'recordDailyAttempt'; input: DailyAttemptInput }
  | { type: 'recordDailyQuizSession'; occurredAt: number }

function clamp(value: number, min: number, max: number): number {
  return Math.max(min, Math.min(max, value))
}

function toAnswerMode(settings: Settings): QuizBatchRequest['mode'] {
  if (settings.defaultQuizMode === 'vn-jp') return 'recall'
  if (settings.defaultQuizMode === 'mixed') return 'mixed'
  if (settings.defaultQuizMode === 'free-writing') return 'freeWriting'
  return 'recognition'
}

function toStrategy(request?: LegacyQuizRequest): QuizBatchRequest['strategy'] {
  if (request?.sessionMode === 'review-once') return 'reviewOnce'
  if (request?.source === 'auto') return 'scheduled'
  return 'scheduled'
}

function mapLegacyMemoryStage(stats: Word['stats']): MemoryStage {
  if (stats.schedulerPool === 'newQueue' && (stats.repetitions ?? 0) === 0) return 'new'
  if (stats.memoryStage) return stats.memoryStage
  const score = stats.memoryScore ?? 0
  if (score >= DEFAULT_MEMORY_POLICY.masteredThreshold) return 'mastered'
  if (score >= DEFAULT_MEMORY_POLICY.stableThreshold) return 'stable'
  if (score <= DEFAULT_MEMORY_POLICY.weakThreshold) return 'weak'
  return 'learning'
}

function mapLegacyPool(stats: Word['stats'], stage: MemoryStage): QueuePool {
  if (stats.isFlagged || stats.schedulerPool === 'flaggedPool') return 'flagged'
  if (stats.needsNearReview || stage === 'weak') return 'relearning'
  if (stats.schedulerPool === 'newQueue') return 'new'
  if (stats.schedulerPool === 'relearnPool') return 'relearning'
  if (stats.schedulerPool === 'recentReviewPool') return stage === 'stable' ? 'stable' : 'review'
  if (stats.schedulerPool === 'masteredPool') return stage === 'stable' ? 'stable' : 'mastered'
  if (stage === 'stable') return 'stable'
  if (stage === 'mastered') return 'mastered'
  return 'learning'
}

function toLegacyMemoryStage(stage: MemoryStage): Word['stats']['memoryStage'] {
  if (stage === 'new') return 'learning'
  return stage
}

function toLegacySchedulerPool(pool: QueuePool): Word['stats']['schedulerPool'] {
  if (pool === 'new') return 'newQueue'
  if (pool === 'learning') return 'learningPool'
  if (pool === 'relearning') return 'relearnPool'
  if (pool === 'review' || pool === 'stable') return 'recentReviewPool'
  if (pool === 'mastered') return 'masteredPool'
  return 'flaggedPool'
}

function toRecentHistory(outcomes: readonly ReviewOutcome[]): boolean[] {
  return outcomes.filter((outcome) => outcome !== 'skip').map((outcome) => outcome === 'correct')
}

export function adaptLegacyWordToQuizWord(word: Word, fallbackDeckId: string): QuizWord {
  return {
    id: word.id,
    surface: word.word,
    reading: word.reading || undefined,
    definition: word.definition,
    deckId: word.deckId ?? fallbackDeckId,
    tags: {
      group: word.tags?.group,
      jlpt: word.tags?.jlpt,
      partOfSpeech: word.tags?.partOfSpeech,
    },
    createdAt: word.createdAt,
    updatedAt: word.updatedAt ?? word.createdAt,
  }
}

export function adaptLegacyStatsToWordProgress(word: Word, now = Date.now()): WordProgress {
  const stats = word.stats as Word['stats'] & Record<string, unknown>
  const memoryStage = mapLegacyMemoryStage(stats)
  const pool = mapLegacyPool(stats, memoryStage)
  const attempts = Math.max(stats.repetitions ?? 0, (stats.correctCount ?? 0) + (stats.wrongCount ?? 0))

  return {
    wordId: word.id,
    schedulerVersion: 2,
    attempts,
    correctCount: stats.correctCount ?? 0,
    wrongCount: stats.wrongCount ?? 0,
    correctStreak: stats.correctStreak ?? stats.consecutiveCorrect ?? 0,
    lastReviewedAt: stats.lastReviewedAt ?? 0,
    nextEligibleAt: stats.nextReviewAt ?? 0,
    memoryScore: clamp(stats.memoryScore ?? 0, 0, 100),
    memoryStage,
    pool,
    averageResponseTimeMs: stats.avgResponseTimeMs ?? 0,
    lastResponseTimeMs: stats.lastResponseTimeMs ?? 0,
    recentOutcomes: (stats.recentHistory ?? []).map((correct) => correct ? 'correct' : 'wrong').slice(-10),
    consecutiveCorrectInPool: stats.consecutiveCorrect ?? stats.recentReviewStreak ?? 0,
    consecutiveWrong: 0,
    introducedAt: stats.autoLearnStartedAt || word.createdAt,
    graduatedAt: stats.memoryStage === 'stable' || stats.memoryStage === 'mastered' ? stats.lastPoolTransitionAt || stats.lastReviewedAt || now : undefined,
    lastPoolTransitionAt: stats.lastPoolTransitionAt ?? 0,
    flags: {
      isFlagged: !!stats.isFlagged,
      needsNearReview: !!stats.needsNearReview,
    },
    legacyStatsSnapshot: { ...stats },
  }
}

export function adaptLegacySettingsToPolicies(settings: Settings): LegacyAdapterPolicies {
  const batchSize = settings.defaultQuizMode === 'free-writing'
    ? settings.freeWritingQuestionsPerSession
    : settings.questionsPerSession

  return {
    batch: {
      ...DEFAULT_BATCH_POLICY,
      maxBatchSize: Math.max(1, batchSize),
      newWordMaxPerBatch: Math.max(0, settings.minNewPerRound),
    },
    queue: {
      ...DEFAULT_QUEUE_POLICY,
      correctBaseIntervalMs: Math.max(1, settings.intervalMinutes) * 60_000,
    },
    review: { ...DEFAULT_REVIEW_POLICY },
    memory: {
      ...DEFAULT_MEMORY_POLICY,
      masteredThreshold: settings.masteryRateRequired,
    },
  }
}

export function adaptLegacyQuizRequestToBatchRequest(input: {
  request?: LegacyQuizRequest | null
  filter?: LegacyQuizFilter | null
  settings: Settings
  now: number
}): QuizBatchRequest {
  const request = input.request ?? { source: 'manual' as const }
  const selection = adaptLegacySelection(request.selection, input.filter)
  const batchSize = request.count ?? (input.settings.defaultQuizMode === 'free-writing'
    ? input.settings.freeWritingQuestionsPerSession
    : input.settings.questionsPerSession)

  return {
    source: request.source,
    deckId: input.settings.activeDeckId,
    batchSize: Math.max(1, batchSize),
    mode: toAnswerMode(input.settings),
    selection,
    strategy: toStrategy(request),
    now: input.now,
  }
}

export function adaptLegacySelection(selection?: Partial<QuizSelection> | null, filter?: LegacyQuizFilter | null): QuizSelection | undefined {
  const wordGroups = new Set(selection?.wordGroups ?? [])
  const kanjiGroups = new Set(selection?.kanjiGroups ?? [])
  const explicitWordIds = new Set<string>()

  if (filter?.group) wordGroups.add(filter.group)
  if (filter?.kanji) kanjiGroups.add(filter.kanji)
  for (const id of filter?.ids ?? []) explicitWordIds.add(id)

  const next: QuizSelection = {
    wordGroups: [...wordGroups],
    kanjiGroups: [...kanjiGroups],
  }
  if (explicitWordIds.size > 0) next.explicitWordIds = [...explicitWordIds]
  return next.wordGroups.length > 0 || next.kanjiGroups.length > 0 || !!next.explicitWordIds?.length ? next : undefined
}

export function adaptWordProgressToLegacyStatsPatch(progress: WordProgress): LegacyStatsPatch {
  const preserved = { ...(progress.legacyStatsSnapshot ?? {}) }
  for (const field of LEGACY_ONLY_STATS_FIELDS) {
    if (progress.legacyStatsSnapshot && field in progress.legacyStatsSnapshot) preserved[field] = progress.legacyStatsSnapshot[field]
  }

  return {
    stats: {
      ...preserved,
      schedulerVersion: 2,
      repetitions: progress.attempts,
      nextReviewAt: progress.nextEligibleAt,
      lastReviewedAt: progress.lastReviewedAt,
      correctCount: progress.correctCount,
      wrongCount: progress.wrongCount,
      recentHistory: toRecentHistory(progress.recentOutcomes),
      lastResponseTimeMs: progress.lastResponseTimeMs,
      avgResponseTimeMs: progress.averageResponseTimeMs,
      correctStreak: progress.correctStreak,
      memoryScore: progress.memoryScore,
      memoryStage: toLegacyMemoryStage(progress.memoryStage),
      schedulerPool: toLegacySchedulerPool(progress.pool),
      consecutiveCorrect: progress.consecutiveCorrectInPool,
      recentReviewStreak: progress.consecutiveCorrectInPool,
      needsNearReview: progress.flags.needsNearReview,
      lastPoolTransitionAt: progress.lastPoolTransitionAt,
      isFlagged: progress.flags.isFlagged,
      autoLearnStartedAt: progress.introducedAt,
    },
  }
}

export function adaptQuizEventsToCompatibilityCommands(events: readonly QuizCoreEvent[], wordsById: ReadonlyMap<string, QuizWord>): CompatibilityCommand[] {
  const commands: CompatibilityCommand[] = []

  for (const event of events) {
    if (event.type === 'WORD_PROGRESS_CHANGED') {
      commands.push({
        type: 'saveProgressPatch',
        wordId: event.wordId,
        patch: adaptWordProgressToLegacyStatsPatch(event.after),
        requestedAt: event.changedAt,
      })
    }

    if (event.type === 'SYNC_PROGRESS_REQUESTED') {
      commands.push({
        type: 'queueProgressSync',
        wordId: event.wordId,
        patch: adaptWordProgressToLegacyStatsPatch(event.progress),
        priority: event.priority,
        requestedAt: event.requestedAt,
      })
    }

    if (event.type === 'DAILY_STATS_INCREMENTED') {
      const word = wordsById.get(event.wordId)
      if (word) {
        commands.push({
          type: 'recordDailyAttempt',
          input: {
            wordId: word.id,
            word: word.surface,
            reading: word.reading ?? '',
            definition: word.definition,
            deckId: word.deckId,
            group: word.tags.group,
            jlpt: word.tags.jlpt,
            correct: event.outcome === 'correct',
            responseTimeMs: event.responseTimeMs,
            wasNewWord: event.wasNewWord,
            becameLearned: event.becameLearned,
            occurredAt: event.at,
          },
        })
      }
    }

    if (event.type === 'QUIZ_SESSION_COMPLETED') {
      commands.push({ type: 'recordDailyQuizSession', occurredAt: event.at })
    }
  }

  return commands
}

export function createMigrationEnvelope<TV2State, TLegacyState>(legacyState: TLegacyState, state: TV2State, migratedAt: number): MigrationEnvelope<TV2State, TLegacyState> {
  return {
    dataVersion: V2_QUIZ_MIGRATION_DATA_VERSION,
    migratedAt,
    sourceVersion: 1,
    backup: {
      dataVersion: 1,
      createdAt: migratedAt,
      reason: 'v2-quiz-core-migration',
      state: legacyState,
    },
    state,
  }
}

export function migrateIdempotently<TLegacyState, TV2State>(input: TLegacyState | MigrationEnvelope<TV2State, TLegacyState>, migrate: (legacyState: TLegacyState) => TV2State, now: number): MigrationEnvelope<TV2State, TLegacyState> {
  if (isMigrationEnvelope<TV2State, TLegacyState>(input)) return input
  return createMigrationEnvelope(input, migrate(input), now)
}

export function isMigrationEnvelope<TV2State, TLegacyState>(value: unknown): value is MigrationEnvelope<TV2State, TLegacyState> {
  return !!value && typeof value === 'object' && (value as { dataVersion?: unknown }).dataVersion === V2_QUIZ_MIGRATION_DATA_VERSION && 'backup' in value && 'state' in value
}

export function createRollbackPlan<TV2State, TLegacyState>(envelope: MigrationEnvelope<TV2State, TLegacyState> | null): MigrationRollbackPlan<TLegacyState> | null {
  if (!envelope) return null
  return {
    canRollback: true,
    reason: 'Restore backup.state from migration envelope if V2 adapter validation or write fails.',
    restoreState: envelope.backup.state,
  }
}

export function adaptLegacyWordSkeleton(input: QuizWord): QuizWord {
  return input
}

export function adaptLegacyProgressSkeleton(input: WordProgress): WordProgress {
  return input
}

export function adaptLegacyQuizRequestSkeleton(input: QuizBatchRequest, selection?: QuizSelection): QuizBatchRequest {
  return { ...input, selection: selection ?? input.selection }
}

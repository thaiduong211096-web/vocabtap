export type WordId = string

export interface QuizWord {
  id: WordId
  surface: string
  reading?: string
  definition: string
  deckId: string
  tags: { group?: string; jlpt?: string; partOfSpeech?: string }
  createdAt: number
  updatedAt: number
}

export type MemoryStage = 'new' | 'learning' | 'weak' | 'stable' | 'mastered'
export type QueuePool = 'new' | 'learning' | 'relearning' | 'review' | 'stable' | 'mastered' | 'flagged'
export type ReviewOutcome = 'correct' | 'wrong' | 'skip'
export type AnswerMode = 'recognition' | 'recall' | 'mixed' | 'freeWriting'
export type BatchStrategy = 'scheduled' | 'reviewOnce' | 'learnNew' | 'deepReview'

export interface QuizSelection {
  wordGroups: string[]
  kanjiGroups: string[]
  explicitWordIds?: WordId[]
}

export type LegacyStatsSnapshot = Record<string, unknown>

export interface WordProgress {
  wordId: WordId
  schedulerVersion: 2
  attempts: number
  correctCount: number
  wrongCount: number
  correctStreak: number
  lastReviewedAt: number
  nextEligibleAt: number
  memoryScore: number
  memoryStage: MemoryStage
  pool: QueuePool
  averageResponseTimeMs: number
  lastResponseTimeMs: number
  recentOutcomes: ReviewOutcome[]
  consecutiveCorrectInPool: number
  consecutiveWrong: number
  introducedAt?: number
  graduatedAt?: number
  lastPoolTransitionAt: number
  flags: { isFlagged: boolean; needsNearReview: boolean }
  legacyStatsSnapshot?: LegacyStatsSnapshot
}

export interface QuizBatchRequest {
  source: 'manual' | 'auto'
  deckId: string
  batchSize: number
  mode: AnswerMode
  selection?: QuizSelection
  strategy: BatchStrategy
  now: number
}

export type BatchItemRole = 'newIntroduction' | 'learningReview' | 'relearningReview' | 'dueReview' | 'stableRotation' | 'masteredRotation' | 'flaggedReview'

export interface AnswerChoice { id: string; label: string; isCorrect: boolean }

export interface QuizBatchItem {
  id: string
  wordId: WordId
  word: QuizWord
  progressBefore: WordProgress
  mode: AnswerMode
  choices?: AnswerChoice[]
  role: BatchItemRole
}

export interface QuizBatch {
  id: string
  createdAt: number
  request: QuizBatchRequest
  items: QuizBatchItem[]
  lockedWordIds: WordId[]
  policySnapshot: unknown
}

export interface QueueState {
  batchNumber: number
  lastBatchWordIds: WordId[]
  lockedWordIds: WordId[]
  updatedAt: number
}

export interface QuizSessionState {
  sessionId: string
  batch: QuizBatch
  currentIndex: number
  phase: 'loading' | 'question' | 'revealed' | 'completed' | 'empty'
  answers: QuizAnswerRecord[]
  completedWordIds: WordId[]
}

export interface QuizAnswerRecord {
  wordId: WordId
  itemId: string
  outcome: ReviewOutcome
  answerText?: string
  expectedText: string
  responseTimeMs: number
  answeredAt: number
  progressBefore: WordProgress
  progressAfter: WordProgress
  events: QuizCoreEvent[]
}

export type SubmittedAnswer =
  | { type: 'choice'; choiceId: string }
  | { type: 'text'; text: string }
  | { type: 'skip' }
  | { type: 'override'; outcome: 'correct' | 'wrong' }

export interface QuizAnswerEventContext {
  responseTimeMs: number
  wasNewWord: boolean
  becameLearned: boolean
  answerMode: AnswerMode
  batchSize: number
  itemRole: BatchItemRole
  previousPool: QueuePool
  nextPool: QueuePool
  previousMemoryStage: MemoryStage
  nextMemoryStage: MemoryStage
}

export type QuizCoreEvent =
  | { type: 'QUIZ_SESSION_STARTED'; sessionId: string; at: number; batchSize: number; answerMode: AnswerMode }
  | { type: 'QUIZ_BATCH_BUILT'; batchId: string; wordIds: WordId[]; at: number; batchSize: number }
  | ({ type: 'QUIZ_ITEM_ANSWERED'; wordId: WordId; outcome: ReviewOutcome; at: number } & QuizAnswerEventContext)
  | { type: 'WORD_PROGRESS_CHANGED'; wordId: WordId; before: WordProgress; after: WordProgress; changedAt: number }
  | { type: 'WORD_POOL_CHANGED'; wordId: WordId; from: QueuePool; to: QueuePool; at: number }
  | ({ type: 'DAILY_STATS_INCREMENTED'; wordId: WordId; outcome: ReviewOutcome; at: number } & QuizAnswerEventContext)
  | { type: 'SYNC_PROGRESS_REQUESTED'; wordId: WordId; progress: WordProgress; priority: 'counter' | 'milestone'; requestedAt: number }
  | { type: 'QUIZ_SESSION_COMPLETED'; sessionId: string; at: number; batchSize: number; answerMode: AnswerMode }

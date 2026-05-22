import type { QuizAnswerRecord, QuizBatchRequest, QuizCoreEvent, QuizSessionState, QuizWord, QueueState, WordId, WordProgress } from '../models/quizTypes'
import type { BatchPolicy, MemoryPolicy, QueuePolicy, ReviewPolicy } from '../policies/defaultPolicies'

export interface RandomPort {
  next(): number
}

export interface ClockPort {
  now(): number
}

export interface QuizStorageSnapshot {
  words: QuizWord[]
  progressByWordId: Record<WordId, WordProgress>
  queueState: QueueState
  policies: {
    batch: BatchPolicy
    queue: QueuePolicy
    review: ReviewPolicy
    memory: MemoryPolicy
  }
}

export interface QuizStoragePort {
  loadQuizInput(request: QuizBatchRequest): Promise<QuizStorageSnapshot>
  saveQueueState(state: QueueState): Promise<void>
  saveSessionState(state: QuizSessionState): Promise<void>
  clearSessionState(sessionId: string): Promise<void>
}

export interface ProgressStoragePort {
  saveProgressPatch(wordId: WordId, progress: WordProgress): Promise<void>
  flushProgressPatches(): Promise<void>
}

export interface SyncPort {
  queueProgressSync(event: Extract<QuizCoreEvent, { type: 'SYNC_PROGRESS_REQUESTED' }>): Promise<void>
  flushProgressSync(): Promise<void>
}

export interface StatsPort {
  recordQuizAttempt(record: QuizAnswerRecord): Promise<void>
  recordQuizSessionCompleted(session: QuizSessionState): Promise<void>
}

import type { QuizBatchRequest, QuizWord, QueuePool, QueueState, WordId, WordProgress } from '../models/quizTypes'

export const NOW = 1_700_000_000_000

export function makeWord(id: WordId, createdAt = NOW): QuizWord {
  return { id, surface: `word-${id}`, definition: `definition-${id}`, deckId: 'default', tags: {}, createdAt, updatedAt: createdAt }
}

export function makeProgress(wordId: WordId, pool: QueuePool, overrides: Partial<WordProgress> = {}): WordProgress {
  return {
    wordId,
    schedulerVersion: 2,
    attempts: 0,
    correctCount: 0,
    wrongCount: 0,
    correctStreak: 0,
    lastReviewedAt: 0,
    nextEligibleAt: 0,
    memoryScore: pool === 'mastered' ? 85 : pool === 'stable' ? 65 : pool === 'new' ? 0 : 30,
    memoryStage: pool === 'mastered' ? 'mastered' : pool === 'stable' ? 'stable' : pool === 'new' ? 'new' : 'learning',
    pool,
    averageResponseTimeMs: 0,
    lastResponseTimeMs: 0,
    recentOutcomes: [],
    consecutiveCorrectInPool: 0,
    consecutiveWrong: 0,
    lastPoolTransitionAt: 0,
    flags: { isFlagged: false, needsNearReview: false },
    ...overrides,
  }
}

export function makeRequest(overrides: Partial<QuizBatchRequest> = {}): QuizBatchRequest {
  return { source: 'manual', deckId: 'default', batchSize: 10, mode: 'recognition', strategy: 'scheduled', now: NOW, ...overrides }
}

export function makeQueueState(overrides: Partial<QueueState> = {}): QueueState {
  return { batchNumber: 0, lastBatchWordIds: [], lockedWordIds: [], updatedAt: NOW, ...overrides }
}

export function progressMap(progress: WordProgress[]): Record<WordId, WordProgress> {
  return Object.fromEntries(progress.map((item) => [item.wordId, item]))
}

export const deterministicRandom = { next: () => 0.5 }

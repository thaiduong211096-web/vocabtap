import type { BatchItemRole, QuizBatchRequest, QuizWord, QueuePool, QueueState, WordId, WordProgress } from '../models/quizTypes'
import type { QueuePolicy } from '../policies/defaultPolicies'

export type QueueEligibilityReason = 'due' | 'newInjection' | 'relearningSoon' | 'stableRotation' | 'masteredRotation' | 'notDue' | 'excludedBySelection' | 'lockedInCurrentBatch'

export interface RankQueueCandidatesInput {
  words: QuizWord[]
  progressByWordId: Record<WordId, WordProgress>
  request: QuizBatchRequest
  queueState: QueueState
  policy: QueuePolicy
  now: number
}

export interface RankedQueueCandidate {
  wordId: WordId
  word: QuizWord
  progress: WordProgress
  pool: QueuePool
  role: BatchItemRole
  priority: number
  eligible: boolean
  reason: QueueEligibilityReason
}

function roleForPool(pool: QueuePool): BatchItemRole {
  if (pool === 'new') return 'newIntroduction'
  if (pool === 'learning') return 'learningReview'
  if (pool === 'relearning') return 'relearningReview'
  if (pool === 'stable') return 'stableRotation'
  if (pool === 'mastered') return 'masteredRotation'
  if (pool === 'flagged') return 'flaggedReview'
  return 'dueReview'
}

function poolPriority(pool: QueuePool): number {
  return { flagged: 100, relearning: 90, learning: 80, review: 70, new: 50, stable: 20, mastered: 10 }[pool]
}

export function rankQueueCandidates(input: RankQueueCandidatesInput): RankedQueueCandidate[] {
  const locked = new Set(input.queueState.lockedWordIds)
  const explicitScope = new Set(input.request.selection?.explicitWordIds ?? [])
  return input.words
    .filter((word) => word.deckId === input.request.deckId)
    .map((word): RankedQueueCandidate => {
      const progress = input.progressByWordId[word.id]
      const pool = progress.pool
      const lockedNow = locked.has(word.id)
      const outsideExplicitScope = explicitScope.size > 0 && !explicitScope.has(word.id)
      const due = progress.nextEligibleAt <= input.now
      const rotationDue = (pool === 'stable' && input.now - progress.lastReviewedAt >= input.policy.stableRotationMinAgeMs)
        || (pool === 'mastered' && input.now - progress.lastReviewedAt >= input.policy.masteredRotationMinAgeMs)
      const eligible = !lockedNow && !outsideExplicitScope && (due || pool === 'new' || rotationDue)
      const reason: QueueEligibilityReason = lockedNow ? 'lockedInCurrentBatch' : outsideExplicitScope ? 'excludedBySelection' : !eligible ? 'notDue' : pool === 'new' ? 'newInjection' : pool === 'relearning' ? 'relearningSoon' : pool === 'stable' ? 'stableRotation' : pool === 'mastered' ? 'masteredRotation' : 'due'
      return { wordId: word.id, word, progress, pool, role: roleForPool(pool), priority: poolPriority(pool) - Math.max(0, progress.nextEligibleAt - input.now) / 1_000_000, eligible, reason }
    })
    .sort((a, b) => Number(b.eligible) - Number(a.eligible) || b.priority - a.priority || a.word.createdAt - b.word.createdAt)
}

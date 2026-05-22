import type { QueuePool, ReviewOutcome, WordProgress } from '../models/quizTypes'
import type { QueuePolicy } from '../policies/defaultPolicies'
import type { UpdateMemoryResult } from './memoryEngine'

export type PoolTransitionReason = 'newIntroduced' | 'learningContinues' | 'learningGraduated' | 'wrongNeedsRelearning' | 'reviewStabilized' | 'stableMaintained' | 'masteredMaintained' | 'flaggedOverride'

export interface ResolveNextPoolInput {
  progressBefore: WordProgress
  outcome: ReviewOutcome
  memoryAfter: UpdateMemoryResult
  now: number
  policy: QueuePolicy
}

export interface ResolveNextPoolResult {
  pool: QueuePool
  nextEligibleAt: number
  flags: WordProgress['flags']
  transitionReason: PoolTransitionReason
}

export function resolveNextPool(input: ResolveNextPoolInput): ResolveNextPoolResult {
  const { progressBefore, outcome, memoryAfter, now, policy } = input
  if (progressBefore.flags.isFlagged) {
    return { pool: 'flagged', nextEligibleAt: now + policy.minimumFutureBatchDelayMs, flags: progressBefore.flags, transitionReason: 'flaggedOverride' }
  }
  if (outcome !== 'correct') {
    return { pool: 'relearning', nextEligibleAt: now + policy.wrongReturnMinMs, flags: { ...progressBefore.flags, needsNearReview: true }, transitionReason: 'wrongNeedsRelearning' }
  }
  if (memoryAfter.memoryStage === 'mastered') {
    return { pool: 'mastered', nextEligibleAt: now + policy.masteredBaseIntervalMs, flags: { ...progressBefore.flags, needsNearReview: false }, transitionReason: 'masteredMaintained' }
  }
  if (memoryAfter.memoryStage === 'stable') {
    return { pool: 'stable', nextEligibleAt: now + policy.stableBaseIntervalMs, flags: { ...progressBefore.flags, needsNearReview: false }, transitionReason: progressBefore.pool === 'review' ? 'reviewStabilized' : 'stableMaintained' }
  }
  if (progressBefore.pool === 'new') {
    return { pool: 'learning', nextEligibleAt: now + policy.correctBaseIntervalMs, flags: progressBefore.flags, transitionReason: 'newIntroduced' }
  }
  return { pool: memoryAfter.memoryStage === 'weak' ? 'review' : 'learning', nextEligibleAt: now + policy.correctBaseIntervalMs, flags: progressBefore.flags, transitionReason: memoryAfter.memoryStage === 'weak' ? 'learningGraduated' : 'learningContinues' }
}

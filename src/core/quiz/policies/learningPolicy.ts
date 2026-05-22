import type { QueuePool } from '../models/quizTypes'

export interface BatchSizeBandPolicy {
  minSize: number
  maxSize: number
  maxNewWords: number
  maxStableWords: number
  maxMasteredWords: number
  weakBacklogNewCap: number
}

export interface V2LearningPolicy {
  batchSizeBands: BatchSizeBandPolicy[]
  weakBacklogThreshold: number
  weakPriorityPools: QueuePool[]
  stableMasteredNeverCrowdWeak: true
  wrongReturnMinMs: number
  wrongReturnMaxMs: number
  correctBaseIntervalMs: number
  stableBaseIntervalMs: number
  masteredBaseIntervalMs: number
  minimumFutureBatchDelayMs: number
  stableRotationMinAgeMs: number
  masteredRotationMinAgeMs: number
  antiRepeatLockedToBatch: true
}

export const V2_LEARNING_POLICY: V2LearningPolicy = {
  batchSizeBands: [
    { minSize: 1, maxSize: 4, maxNewWords: 1, maxStableWords: 0, maxMasteredWords: 0, weakBacklogNewCap: 0 },
    { minSize: 5, maxSize: 9, maxNewWords: 2, maxStableWords: 1, maxMasteredWords: 0, weakBacklogNewCap: 1 },
    { minSize: 10, maxSize: 14, maxNewWords: 2, maxStableWords: 1, maxMasteredWords: 0, weakBacklogNewCap: 1 },
    { minSize: 15, maxSize: Number.MAX_SAFE_INTEGER, maxNewWords: 3, maxStableWords: 2, maxMasteredWords: 1, weakBacklogNewCap: 1 },
  ],
  weakBacklogThreshold: 3,
  weakPriorityPools: ['flagged', 'relearning', 'learning', 'review'],
  stableMasteredNeverCrowdWeak: true,
  wrongReturnMinMs: 5 * 60_000,
  wrongReturnMaxMs: 30 * 60_000,
  correctBaseIntervalMs: 24 * 60 * 60_000,
  stableBaseIntervalMs: 7 * 24 * 60 * 60_000,
  masteredBaseIntervalMs: 30 * 24 * 60 * 60_000,
  minimumFutureBatchDelayMs: 1,
  stableRotationMinAgeMs: 7 * 24 * 60 * 60_000,
  masteredRotationMinAgeMs: 30 * 24 * 60 * 60_000,
  antiRepeatLockedToBatch: true,
}

export function resolveBatchSizeBand(batchSize: number, policy: V2LearningPolicy = V2_LEARNING_POLICY): BatchSizeBandPolicy {
  const normalized = Math.max(1, Math.floor(batchSize))
  return policy.batchSizeBands.find((band) => normalized >= band.minSize && normalized <= band.maxSize) ?? policy.batchSizeBands[policy.batchSizeBands.length - 1]
}

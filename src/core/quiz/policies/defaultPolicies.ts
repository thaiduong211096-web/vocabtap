import { V2_LEARNING_POLICY } from './learningPolicy'

export interface BatchPolicy {
  maxBatchSize: number
  newWordMaxPerBatch: number
  newWordRatio: number
  learningRatio: number
  relearningRatio: number
  reviewRatio: number
  stableRotationRatio: number
  masteredRotationRatio: number
  preventDuplicates: true
}

export interface QueuePolicy {
  wrongReturnMinMs: number
  wrongReturnMaxMs: number
  correctBaseIntervalMs: number
  stableBaseIntervalMs: number
  masteredBaseIntervalMs: number
  minimumFutureBatchDelayMs: number
  stableRotationMinAgeMs: number
  masteredRotationMinAgeMs: number
}

export interface MemoryPolicy {
  correctScoreGain: number
  wrongScorePenalty: number
  skipScorePenalty: number
  fastAnswerBonus: number
  slowAnswerPenalty: number
  stableThreshold: number
  masteredThreshold: number
  weakThreshold: number
}

export interface ReviewPolicy {
  freeWritingTypoTolerance: boolean
  maxTypoRatio: number
  trimWhitespace: boolean
  normalizeKana: boolean
  normalizeLatinCase: boolean
  acceptDefinitionAlternatives: boolean
}

export const DEFAULT_BATCH_POLICY: BatchPolicy = {
  maxBatchSize: 10,
  newWordMaxPerBatch: 2,
  newWordRatio: 0.2,
  learningRatio: 0.3,
  relearningRatio: 0.25,
  reviewRatio: 0.35,
  stableRotationRatio: 0.08,
  masteredRotationRatio: 0.02,
  preventDuplicates: true,
}

export const DEFAULT_QUEUE_POLICY: QueuePolicy = {
  wrongReturnMinMs: V2_LEARNING_POLICY.wrongReturnMinMs,
  wrongReturnMaxMs: V2_LEARNING_POLICY.wrongReturnMaxMs,
  correctBaseIntervalMs: V2_LEARNING_POLICY.correctBaseIntervalMs,
  stableBaseIntervalMs: V2_LEARNING_POLICY.stableBaseIntervalMs,
  masteredBaseIntervalMs: V2_LEARNING_POLICY.masteredBaseIntervalMs,
  minimumFutureBatchDelayMs: V2_LEARNING_POLICY.minimumFutureBatchDelayMs,
  stableRotationMinAgeMs: V2_LEARNING_POLICY.stableRotationMinAgeMs,
  masteredRotationMinAgeMs: V2_LEARNING_POLICY.masteredRotationMinAgeMs,
}

export const DEFAULT_MEMORY_POLICY: MemoryPolicy = {
  correctScoreGain: 12,
  wrongScorePenalty: 25,
  skipScorePenalty: 15,
  fastAnswerBonus: 4,
  slowAnswerPenalty: 5,
  stableThreshold: 55,
  masteredThreshold: 80,
  weakThreshold: 25,
}

export const DEFAULT_REVIEW_POLICY: ReviewPolicy = {
  freeWritingTypoTolerance: true,
  maxTypoRatio: 0.18,
  trimWhitespace: true,
  normalizeKana: true,
  normalizeLatinCase: true,
  acceptDefinitionAlternatives: true,
}

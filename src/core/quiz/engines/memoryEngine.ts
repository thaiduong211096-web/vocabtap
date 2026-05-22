import type { AnswerMode, MemoryStage, ReviewOutcome, WordProgress } from '../models/quizTypes'
import type { MemoryPolicy } from '../policies/defaultPolicies'

export interface UpdateMemoryInput {
  progressBefore: WordProgress
  outcome: ReviewOutcome
  responseTimeMs: number
  mode: AnswerMode
  now: number
  policy: MemoryPolicy
}

export interface UpdateMemoryResult {
  memoryScore: number
  memoryStage: MemoryStage
  intervalMs: number
  confidence: number
}

function clampScore(score: number): number {
  return Math.max(0, Math.min(100, Math.round(score)))
}

function resolveStage(score: number, policy: MemoryPolicy): MemoryStage {
  if (score >= policy.masteredThreshold) return 'mastered'
  if (score >= policy.stableThreshold) return 'stable'
  if (score >= policy.weakThreshold) return 'weak'
  return 'learning'
}

export function updateMemory(input: UpdateMemoryInput): UpdateMemoryResult {
  const timingModifier = input.responseTimeMs <= 2_500
    ? input.policy.fastAnswerBonus
    : input.responseTimeMs >= 8_000
      ? -input.policy.slowAnswerPenalty
      : 0
  const delta = input.outcome === 'correct'
    ? input.policy.correctScoreGain + timingModifier
    : input.outcome === 'wrong'
      ? -input.policy.wrongScorePenalty
      : -input.policy.skipScorePenalty
  const memoryScore = clampScore(input.progressBefore.memoryScore + delta)
  const memoryStage = resolveStage(memoryScore, input.policy)
  const intervalMs = Math.max(0, memoryScore * 60_000)
  return { memoryScore, memoryStage, intervalMs, confidence: memoryScore / 100 }
}

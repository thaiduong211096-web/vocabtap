import type { QuizBatch, QuizBatchRequest, QuizWord, QueueState, WordId, WordProgress } from '../models/quizTypes'
import type { BatchPolicy, QueuePolicy } from '../policies/defaultPolicies'
import type { RandomPort } from '../ports/corePorts'
import { assertBatchInvariants } from './assertions'
import { resolveBatchSizeBand, V2_LEARNING_POLICY } from '../policies/learningPolicy'
import { rankQueueCandidates } from './queueEngine'

export interface BuildQuizBatchInput {
  request: QuizBatchRequest
  words: QuizWord[]
  progressByWordId: Record<WordId, WordProgress>
  previousQueueState?: QueueState
  policy: BatchPolicy
  queuePolicy: QueuePolicy
  random: RandomPort
}

export interface BatchBuildDiagnostics {
  candidateCount: number
  eligibleCount: number
  selectedCount: number
  skippedDuplicateCount: number
}

export interface BuildQuizBatchResult {
  batch: QuizBatch | null
  nextQueueState: QueueState
  diagnostics: BatchBuildDiagnostics
}

export function buildQuizBatch(input: BuildQuizBatchInput): BuildQuizBatchResult {
  const queueState = input.previousQueueState ?? { batchNumber: 0, lastBatchWordIds: [], lockedWordIds: [], updatedAt: input.request.now }
  const ranked = rankQueueCandidates({ words: input.words, progressByWordId: input.progressByWordId, request: input.request, queueState, policy: input.queuePolicy, now: input.request.now })
  const eligible = ranked.filter((candidate) => candidate.eligible)
  const selected = new Set<WordId>()
  let newCount = 0
  let stableCount = 0
  let masteredCount = 0
  let skippedDuplicateCount = 0
  const maxSize = Math.min(input.request.batchSize, input.policy.maxBatchSize)
  const band = resolveBatchSizeBand(maxSize)
  const weakBacklogCount = eligible.filter((candidate) => V2_LEARNING_POLICY.weakPriorityPools.includes(candidate.pool)).length
  const maxNew = weakBacklogCount >= V2_LEARNING_POLICY.weakBacklogThreshold
    ? Math.min(band.weakBacklogNewCap, input.policy.newWordMaxPerBatch)
    : Math.min(band.maxNewWords, input.policy.newWordMaxPerBatch)
  const items = []
  for (const candidate of eligible) {
    if (items.length >= maxSize) break
    if (selected.has(candidate.wordId)) {
      skippedDuplicateCount += 1
      continue
    }
    if (candidate.pool === 'new' && newCount >= maxNew) continue
    if (candidate.pool === 'stable' && stableCount >= band.maxStableWords) continue
    if (candidate.pool === 'mastered' && masteredCount >= band.maxMasteredWords) continue
    selected.add(candidate.wordId)
    if (candidate.pool === 'new') newCount += 1
    if (candidate.pool === 'stable') stableCount += 1
    if (candidate.pool === 'mastered') masteredCount += 1
    items.push({ id: `${input.request.now}-${candidate.wordId}`, wordId: candidate.wordId, word: candidate.word, progressBefore: candidate.progress, mode: input.request.mode, role: candidate.role })
  }
  const nextQueueState: QueueState = { batchNumber: queueState.batchNumber + 1, lastBatchWordIds: items.map((item) => item.wordId), lockedWordIds: items.map((item) => item.wordId), updatedAt: input.request.now }
  if (items.length === 0) return { batch: null, nextQueueState, diagnostics: { candidateCount: ranked.length, eligibleCount: eligible.length, selectedCount: 0, skippedDuplicateCount } }
  const batch: QuizBatch = { id: `batch-${input.request.now}-${nextQueueState.batchNumber}`, createdAt: input.request.now, request: input.request, items, lockedWordIds: nextQueueState.lockedWordIds, policySnapshot: input.policy }
  assertBatchInvariants(batch)
  return { batch, nextQueueState, diagnostics: { candidateCount: ranked.length, eligibleCount: eligible.length, selectedCount: items.length, skippedDuplicateCount } }
}

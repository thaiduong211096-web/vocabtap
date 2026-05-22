import { buildQuizBatch, type BuildQuizBatchInput, type BuildQuizBatchResult } from '../engines/batchBuilder'
import { createQuizSession, type CreateQuizSessionResult } from '../engines/quizEngine'

export interface CreateQuizSessionUsecaseResult {
  batchResult: BuildQuizBatchResult
  sessionResult: CreateQuizSessionResult | null
}

export function createQuizSessionUsecase(input: BuildQuizBatchInput): CreateQuizSessionUsecaseResult {
  const batchResult = buildQuizBatch(input)
  if (!batchResult.batch) return { batchResult, sessionResult: null }
  return { batchResult, sessionResult: createQuizSession({ batch: batchResult.batch, now: input.request.now }) }
}

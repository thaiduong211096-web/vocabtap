import type { AnswerMode, QuizAnswerRecord, QuizBatchItem, QuizCoreEvent, SubmittedAnswer, WordProgress } from '../models/quizTypes'
import type { MemoryPolicy, QueuePolicy, ReviewPolicy } from '../policies/defaultPolicies'
import { updateMemory } from './memoryEngine'
import { resolveNextPool } from './poolManager'

export interface ReviewAnswerInput {
  item: QuizBatchItem
  answer: SubmittedAnswer
  mode: AnswerMode
  answeredAt: number
  responseTimeMs: number
  batchSize: number
  policy: ReviewPolicy
  memoryPolicy: MemoryPolicy
  queuePolicy: QueuePolicy
}

export interface ReviewAnswerResult {
  record: QuizAnswerRecord
  progressAfter: WordProgress
  events: QuizCoreEvent[]
}

function normalizeText(value: string, policy: ReviewPolicy): string {
  const trimmed = policy.trimWhitespace ? value.trim() : value
  return policy.normalizeLatinCase ? trimmed.toLowerCase() : trimmed
}

function resolveOutcome(input: ReviewAnswerInput): 'correct' | 'wrong' | 'skip' {
  if (input.answer.type === 'skip') return 'skip'
  if (input.answer.type === 'override') return input.answer.outcome
  const answer = input.answer
  if (answer.type === 'choice') return input.item.choices?.find((choice) => choice.id === answer.choiceId)?.isCorrect ? 'correct' : 'wrong'
  return normalizeText(answer.text, input.policy) === normalizeText(input.item.word.definition, input.policy) ? 'correct' : 'wrong'
}

export function reviewAnswer(input: ReviewAnswerInput): ReviewAnswerResult {
  const outcome = resolveOutcome(input)
  const before = input.item.progressBefore
  const memoryAfter = updateMemory({ progressBefore: before, outcome, responseTimeMs: input.responseTimeMs, mode: input.mode, now: input.answeredAt, policy: input.memoryPolicy })
  const poolAfter = resolveNextPool({ progressBefore: before, outcome, memoryAfter, now: input.answeredAt, policy: input.queuePolicy })
  const correct = outcome === 'correct'
  const wasNewWord = before.pool === 'new' || before.memoryStage === 'new' || before.attempts === 0
  const progressAfter: WordProgress = {
    ...before,
    attempts: before.attempts + 1,
    correctCount: before.correctCount + (correct ? 1 : 0),
    wrongCount: before.wrongCount + (outcome === 'wrong' ? 1 : 0),
    correctStreak: correct ? before.correctStreak + 1 : 0,
    lastReviewedAt: input.answeredAt,
    nextEligibleAt: poolAfter.nextEligibleAt,
    memoryScore: memoryAfter.memoryScore,
    memoryStage: memoryAfter.memoryStage,
    pool: poolAfter.pool,
    averageResponseTimeMs: before.averageResponseTimeMs > 0 ? Math.round(before.averageResponseTimeMs * 0.7 + input.responseTimeMs * 0.3) : input.responseTimeMs,
    lastResponseTimeMs: input.responseTimeMs,
    recentOutcomes: [...before.recentOutcomes, outcome].slice(-10),
    consecutiveCorrectInPool: correct ? before.consecutiveCorrectInPool + 1 : 0,
    consecutiveWrong: outcome === 'wrong' ? before.consecutiveWrong + 1 : 0,
    introducedAt: before.introducedAt ?? input.answeredAt,
    lastPoolTransitionAt: before.pool === poolAfter.pool ? before.lastPoolTransitionAt : input.answeredAt,
    flags: poolAfter.flags,
  }
  const answerContext = {
    responseTimeMs: input.responseTimeMs,
    wasNewWord,
    becameLearned: before.memoryStage !== 'stable' && before.memoryStage !== 'mastered' && (progressAfter.memoryStage === 'stable' || progressAfter.memoryStage === 'mastered'),
    answerMode: input.mode,
    batchSize: input.batchSize,
    itemRole: input.item.role,
    previousPool: before.pool,
    nextPool: progressAfter.pool,
    previousMemoryStage: before.memoryStage,
    nextMemoryStage: progressAfter.memoryStage,
  }
  const events: QuizCoreEvent[] = [
    { type: 'QUIZ_ITEM_ANSWERED', wordId: input.item.wordId, outcome, at: input.answeredAt, ...answerContext },
    { type: 'WORD_PROGRESS_CHANGED', wordId: input.item.wordId, before, after: progressAfter, changedAt: input.answeredAt },
    { type: 'DAILY_STATS_INCREMENTED', wordId: input.item.wordId, outcome, at: input.answeredAt, ...answerContext },
    { type: 'SYNC_PROGRESS_REQUESTED', wordId: input.item.wordId, progress: progressAfter, priority: before.pool === progressAfter.pool ? 'counter' : 'milestone', requestedAt: input.answeredAt },
  ]
  if (before.pool !== progressAfter.pool) events.push({ type: 'WORD_POOL_CHANGED', wordId: input.item.wordId, from: before.pool, to: progressAfter.pool, at: input.answeredAt })
  const answerText = input.answer.type === 'text' ? input.answer.text : undefined
  const record: QuizAnswerRecord = { wordId: input.item.wordId, itemId: input.item.id, outcome, answerText, expectedText: input.item.word.definition, responseTimeMs: input.responseTimeMs, answeredAt: input.answeredAt, progressBefore: before, progressAfter, events }
  return { record, progressAfter, events }
}

import type { QuizBatch, QuizCoreEvent, QuizSessionState, SubmittedAnswer } from '../models/quizTypes'
import type { MemoryPolicy, QueuePolicy, ReviewPolicy } from '../policies/defaultPolicies'
import { reviewAnswer } from './reviewEngine'

export interface CreateQuizSessionInput { batch: QuizBatch; now: number }
export interface CreateQuizSessionResult { state: QuizSessionState; events: QuizCoreEvent[] }

export type QuizAction =
  | { type: 'ANSWER'; answer: SubmittedAnswer; responseTimeMs: number; at: number }
  | { type: 'SKIP'; responseTimeMs: number; at: number }
  | { type: 'REVEAL' }
  | { type: 'NEXT'; at: number }
  | { type: 'COMPLETE'; at: number }

export interface QuizEngineContext { reviewPolicy: ReviewPolicy; memoryPolicy: MemoryPolicy; queuePolicy: QueuePolicy }
export interface QuizEngineResult { state: QuizSessionState; events: QuizCoreEvent[] }

export function createQuizSession(input: CreateQuizSessionInput): CreateQuizSessionResult {
  const state: QuizSessionState = { sessionId: `session-${input.now}`, batch: input.batch, currentIndex: 0, phase: input.batch.items.length > 0 ? 'question' : 'empty', answers: [], completedWordIds: [] }
  return { state, events: [{ type: 'QUIZ_SESSION_STARTED', sessionId: state.sessionId, at: input.now, batchSize: input.batch.items.length, answerMode: input.batch.request.mode }] }
}

export function dispatchQuizAction(state: QuizSessionState, action: QuizAction, context: QuizEngineContext): QuizEngineResult {
  if (action.type === 'ANSWER' || action.type === 'SKIP') {
    const item = state.batch.items[state.currentIndex]
    if (!item || state.completedWordIds.includes(item.wordId)) return { state, events: [] }
    const answer = action.type === 'SKIP' ? { type: 'skip' as const } : action.answer
    const result = reviewAnswer({ item, answer, mode: item.mode, answeredAt: action.at, responseTimeMs: action.responseTimeMs, batchSize: state.batch.items.length, policy: context.reviewPolicy, memoryPolicy: context.memoryPolicy, queuePolicy: context.queuePolicy })
    const nextState: QuizSessionState = { ...state, phase: 'revealed', answers: [...state.answers, result.record], completedWordIds: [...state.completedWordIds, item.wordId] }
    return { state: nextState, events: result.events }
  }
  if (action.type === 'REVEAL') return { state: { ...state, phase: 'revealed' }, events: [] }
  if (action.type === 'NEXT') {
    const nextIndex = state.currentIndex + 1
    if (nextIndex >= state.batch.items.length) {
      const nextState: QuizSessionState = { ...state, phase: 'completed' }
      return { state: nextState, events: [{ type: 'QUIZ_SESSION_COMPLETED', sessionId: state.sessionId, at: action.at, batchSize: state.batch.items.length, answerMode: state.batch.request.mode }] }
    }
    return { state: { ...state, currentIndex: nextIndex, phase: 'question' }, events: [] }
  }
  if (action.type === 'COMPLETE') return { state: { ...state, phase: 'completed' }, events: [{ type: 'QUIZ_SESSION_COMPLETED', sessionId: state.sessionId, at: action.at, batchSize: state.batch.items.length, answerMode: state.batch.request.mode }] }
  return { state, events: [] }
}

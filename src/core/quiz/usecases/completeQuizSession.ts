import { dispatchQuizAction, type QuizEngineContext, type QuizEngineResult } from '../engines/quizEngine'
import type { QuizSessionState } from '../models/quizTypes'

export function completeQuizSessionUsecase(state: QuizSessionState, at: number, context: QuizEngineContext): QuizEngineResult {
  return dispatchQuizAction(state, { type: 'COMPLETE', at }, context)
}

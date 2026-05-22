import { dispatchQuizAction, type QuizAction, type QuizEngineContext, type QuizEngineResult } from '../engines/quizEngine'
import type { QuizSessionState } from '../models/quizTypes'

export function answerQuizItemUsecase(state: QuizSessionState, action: Extract<QuizAction, { type: 'ANSWER' | 'SKIP' }>, context: QuizEngineContext): QuizEngineResult {
  return dispatchQuizAction(state, action, context)
}

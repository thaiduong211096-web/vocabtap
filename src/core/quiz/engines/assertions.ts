import type { QuizBatch, QuizBatchItem, WordId } from '../models/quizTypes'

export function assertUniqueWordIds(items: readonly Pick<QuizBatchItem, 'wordId'>[]): void {
  const seen = new Set<WordId>()
  for (const item of items) {
    if (seen.has(item.wordId)) throw new Error(`Duplicate wordId in quiz batch: ${item.wordId}`)
    seen.add(item.wordId)
  }
}

export function assertBatchInvariants(batch: QuizBatch): void {
  assertUniqueWordIds(batch.items)
  if (batch.items.length > batch.request.batchSize) throw new Error('Batch exceeds requested batchSize')
}

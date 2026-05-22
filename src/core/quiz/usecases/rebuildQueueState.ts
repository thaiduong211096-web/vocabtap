import type { QueueState } from '../models/quizTypes'

export function rebuildQueueStateSkeleton(previous: QueueState | null, now: number): QueueState {
  return previous ?? { batchNumber: 0, lastBatchWordIds: [], lockedWordIds: [], updatedAt: now }
}

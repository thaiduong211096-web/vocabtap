import { buildQuizBatch } from '../engines/batchBuilder'
import { reviewAnswer } from '../engines/reviewEngine'
import type { QueuePool } from '../models/quizTypes'
import { DEFAULT_BATCH_POLICY, DEFAULT_MEMORY_POLICY, DEFAULT_QUEUE_POLICY, DEFAULT_REVIEW_POLICY } from '../policies/defaultPolicies'
import { resolveBatchSizeBand, V2_LEARNING_POLICY } from '../policies/learningPolicy'
import { deterministicRandom, makeProgress, makeQueueState, makeRequest, makeWord, NOW, progressMap } from './fixtures'

function assert(condition: unknown, message: string): asserts condition {
  if (!condition) throw new Error(message)
}

function test(name: string, fn: () => void): void {
  try {
    fn()
    console.log(`✓ ${name}`)
  } catch (error) {
    console.error(`✗ ${name}`)
    throw error
  }
}

function buildPolicyBatch(poolCounts: Partial<Record<QueuePool, number>>, batchSize: number) {
  const pools = Object.entries(poolCounts).flatMap(([pool, count]) => Array.from({ length: count ?? 0 }, () => pool as QueuePool))
  const words = pools.map((pool, index) => makeWord(`${pool}-${index}`, NOW - index))
  const progress = words.map((word, index) => {
    const pool = pools[index]
    const lastReviewedAt = pool === 'stable'
      ? NOW - DEFAULT_QUEUE_POLICY.stableRotationMinAgeMs
      : pool === 'mastered'
        ? NOW - DEFAULT_QUEUE_POLICY.masteredRotationMinAgeMs
        : 0
    return makeProgress(word.id, pool, {
      memoryStage: pool === 'relearning' ? 'weak' : pool === 'new' ? 'new' : pool === 'stable' ? 'stable' : pool === 'mastered' ? 'mastered' : 'learning',
      lastReviewedAt,
      flags: { isFlagged: pool === 'flagged', needsNearReview: pool === 'relearning' },
    })
  })
  const result = buildQuizBatch({
    request: makeRequest({ batchSize }),
    words,
    progressByWordId: progressMap(progress),
    previousQueueState: makeQueueState(),
    policy: { ...DEFAULT_BATCH_POLICY, maxBatchSize: batchSize, newWordMaxPerBatch: resolveBatchSizeBand(batchSize).maxNewWords },
    queuePolicy: DEFAULT_QUEUE_POLICY,
    random: deterministicRandom,
  })
  assert(result.batch, 'Expected V2 policy batch')
  return result.batch
}

function countPool(batch: ReturnType<typeof buildPolicyBatch>, pool: QueuePool): number {
  return batch.items.filter((item) => item.progressBefore.pool === pool).length
}

test('V2 policy defines expected batch-size bands', () => {
  assert(resolveBatchSizeBand(4).maxNewWords === 1, 'batch 1-4 should allow 1 new word in healthy queues')
  assert(resolveBatchSizeBand(8).maxNewWords === 2, 'batch 5-9 should allow 2 new words in healthy queues')
  assert(resolveBatchSizeBand(12).maxNewWords === 2, 'batch 10-14 should allow 2 new words in healthy queues')
  assert(resolveBatchSizeBand(18).maxNewWords === 3, 'batch 15+ should allow 3 new words in healthy queues')
  assert(resolveBatchSizeBand(18).maxMasteredWords === 1, 'mastered words should be rare even in large batches')
})

test('weak backlog reduces new word injection', () => {
  const batch = buildPolicyBatch({ relearning: 8, learning: 4, new: 12 }, 12)
  assert(countPool(batch, 'new') <= V2_LEARNING_POLICY.batchSizeBands[2].weakBacklogNewCap, 'weak backlog should reduce new word admission')
  assert(countPool(batch, 'relearning') > 0, 'weak backlog should select relearning words')
})

test('healthy queue allows new word injection', () => {
  const batch = buildPolicyBatch({ new: 8, stable: 8 }, 12)
  assert(countPool(batch, 'new') === resolveBatchSizeBand(12).maxNewWords, 'healthy queue should allow normal new word cap')
})

test('stable words should not crowd out weak words', () => {
  const batch = buildPolicyBatch({ relearning: 6, stable: 20, mastered: 10 }, 10)
  assert(countPool(batch, 'relearning') >= 6, 'weak words should remain selected before stable rotation')
  assert(countPool(batch, 'stable') <= resolveBatchSizeBand(10).maxStableWords, 'stable rotation should stay under policy cap')
})

test('mastered words should appear very rarely', () => {
  const smallBatch = buildPolicyBatch({ mastered: 100, review: 3 }, 8)
  const largeBatch = buildPolicyBatch({ mastered: 100, review: 3 }, 18)
  assert(countPool(smallBatch, 'mastered') === 0, 'mastered words should not appear in small/medium batches')
  assert(countPool(largeBatch, 'mastered') <= resolveBatchSizeBand(18).maxMasteredWords, 'mastered words should be capped in large batches')
})

test('batch must never duplicate wordId under V2 policy', () => {
  const word = makeWord('duplicate')
  const batch = buildQuizBatch({
    request: makeRequest({ batchSize: 4 }),
    words: [word, word, makeWord('unique')],
    progressByWordId: progressMap([makeProgress('duplicate', 'review'), makeProgress('unique', 'review')]),
    previousQueueState: makeQueueState(),
    policy: DEFAULT_BATCH_POLICY,
    queuePolicy: DEFAULT_QUEUE_POLICY,
    random: deterministicRandom,
  })
  assert(batch.batch, 'Expected a batch')
  const ids = batch.batch.items.map((item) => item.wordId)
  assert(new Set(ids).size === ids.length, 'V2 policy batch contains duplicate wordId')
})

test('wrong and correct timing follow V2 policy', () => {
  const word = makeWord('timing')
  const before = makeProgress('timing', 'review', { memoryScore: 50 })
  const item = { id: 'item-timing', wordId: word.id, word, progressBefore: before, mode: 'recognition' as const, role: 'dueReview' as const }
  const wrong = reviewAnswer({ item, answer: { type: 'override', outcome: 'wrong' }, mode: 'recognition', answeredAt: NOW, responseTimeMs: 4000, batchSize: 1, policy: DEFAULT_REVIEW_POLICY, memoryPolicy: DEFAULT_MEMORY_POLICY, queuePolicy: DEFAULT_QUEUE_POLICY })
  const correct = reviewAnswer({ item, answer: { type: 'override', outcome: 'correct' }, mode: 'recognition', answeredAt: NOW, responseTimeMs: 2000, batchSize: 1, policy: DEFAULT_REVIEW_POLICY, memoryPolicy: DEFAULT_MEMORY_POLICY, queuePolicy: DEFAULT_QUEUE_POLICY })
  assert(wrong.progressAfter.nextEligibleAt >= NOW + V2_LEARNING_POLICY.wrongReturnMinMs, 'wrong answer should return after minimum wrong cooldown')
  assert(correct.progressAfter.nextEligibleAt > NOW + V2_LEARNING_POLICY.wrongReturnMaxMs, 'correct answer should be pushed beyond wrong-return window')
})

import { buildQuizBatch } from '../engines/batchBuilder'
import { reviewAnswer } from '../engines/reviewEngine'
import { rankQueueCandidates } from '../engines/queueEngine'
import { DEFAULT_BATCH_POLICY, DEFAULT_MEMORY_POLICY, DEFAULT_QUEUE_POLICY, DEFAULT_REVIEW_POLICY } from '../policies/defaultPolicies'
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

function buildDefaultBatch() {
  const words = [makeWord('a'), makeWord('a'), makeWord('b'), makeWord('c')]
  const progressByWordId = progressMap([makeProgress('a', 'review'), makeProgress('b', 'review'), makeProgress('c', 'review')])
  return buildQuizBatch({ request: makeRequest({ batchSize: 10 }), words, progressByWordId, previousQueueState: makeQueueState(), policy: DEFAULT_BATCH_POLICY, queuePolicy: DEFAULT_QUEUE_POLICY, random: deterministicRandom })
}

test('batch never contains duplicate wordId', () => {
  const result = buildDefaultBatch()
  assert(result.batch !== null, 'Expected a batch')
  const ids = result.batch.items.map((item) => item.wordId)
  assert(new Set(ids).size === ids.length, 'Batch contains duplicate wordId')
})

test('wrong answer does not reappear in the same batch', () => {
  const result = buildDefaultBatch()
  assert(result.batch !== null, 'Expected a batch')
  const first = result.batch.items[0]
  const review = reviewAnswer({ item: first, answer: { type: 'override', outcome: 'wrong' }, mode: first.mode, answeredAt: NOW, responseTimeMs: 4000, batchSize: result.batch.items.length, policy: DEFAULT_REVIEW_POLICY, memoryPolicy: DEFAULT_MEMORY_POLICY, queuePolicy: DEFAULT_QUEUE_POLICY })
  assert(review.progressAfter.nextEligibleAt > NOW, 'Wrong answer should be future eligible')
  assert(result.batch.items.filter((item) => item.wordId === first.wordId).length === 1, 'Wrong answer repeated in same batch')
})

test('wrong answer becomes eligible sooner for a future batch', () => {
  const word = makeWord('wrong')
  const before = makeProgress('wrong', 'review', { memoryScore: 50 })
  const item = { id: 'item-wrong', wordId: word.id, word, progressBefore: before, mode: 'recognition' as const, role: 'dueReview' as const }
  const wrong = reviewAnswer({ item, answer: { type: 'override', outcome: 'wrong' }, mode: 'recognition', answeredAt: NOW, responseTimeMs: 4000, batchSize: 1, policy: DEFAULT_REVIEW_POLICY, memoryPolicy: DEFAULT_MEMORY_POLICY, queuePolicy: DEFAULT_QUEUE_POLICY })
  const future = rankQueueCandidates({ words: [word], progressByWordId: progressMap([wrong.progressAfter]), request: makeRequest({ now: wrong.progressAfter.nextEligibleAt }), queueState: makeQueueState({ lockedWordIds: [] }), policy: DEFAULT_QUEUE_POLICY, now: wrong.progressAfter.nextEligibleAt })
  assert(future[0].eligible, 'Wrong answer should be eligible in a future batch')
})

test('correct answer is pushed farther', () => {
  const word = makeWord('correct')
  const before = makeProgress('correct', 'review', { memoryScore: 50 })
  const item = { id: 'item-correct', wordId: word.id, word, progressBefore: before, mode: 'recognition' as const, role: 'dueReview' as const }
  const correct = reviewAnswer({ item, answer: { type: 'override', outcome: 'correct' }, mode: 'recognition', answeredAt: NOW, responseTimeMs: 2000, batchSize: 1, policy: DEFAULT_REVIEW_POLICY, memoryPolicy: DEFAULT_MEMORY_POLICY, queuePolicy: DEFAULT_QUEUE_POLICY })
  assert(correct.progressAfter.nextEligibleAt > NOW + DEFAULT_QUEUE_POLICY.wrongReturnMaxMs, 'Correct answer was not pushed farther than wrong return window')
})

test('new words are capped per batch', () => {
  const words = Array.from({ length: 8 }, (_, index) => makeWord(`new-${index}`, NOW + index))
  const progressByWordId = progressMap(words.map((word) => makeProgress(word.id, 'new')))
  const result = buildQuizBatch({ request: makeRequest({ batchSize: 10 }), words, progressByWordId, previousQueueState: makeQueueState(), policy: DEFAULT_BATCH_POLICY, queuePolicy: DEFAULT_QUEUE_POLICY, random: deterministicRandom })
  assert(result.batch !== null, 'Expected a batch')
  const newCount = result.batch.items.filter((item) => item.role === 'newIntroduction').length
  assert(newCount <= DEFAULT_BATCH_POLICY.newWordMaxPerBatch, 'New words exceeded cap per batch')
})

test('stable/mastered words are sampled at low frequency', () => {
  const words = [makeWord('stable-1'), makeWord('stable-2'), makeWord('mastered-1'), makeWord('review-1'), makeWord('review-2')]
  const progressByWordId = progressMap([
    makeProgress('stable-1', 'stable', { lastReviewedAt: NOW - DEFAULT_QUEUE_POLICY.stableRotationMinAgeMs }),
    makeProgress('stable-2', 'stable', { lastReviewedAt: NOW - DEFAULT_QUEUE_POLICY.stableRotationMinAgeMs }),
    makeProgress('mastered-1', 'mastered', { lastReviewedAt: NOW - DEFAULT_QUEUE_POLICY.masteredRotationMinAgeMs }),
    makeProgress('review-1', 'review'),
    makeProgress('review-2', 'review'),
  ])
  const result = buildQuizBatch({ request: makeRequest({ batchSize: 10 }), words, progressByWordId, previousQueueState: makeQueueState(), policy: DEFAULT_BATCH_POLICY, queuePolicy: DEFAULT_QUEUE_POLICY, random: deterministicRandom })
  assert(result.batch !== null, 'Expected a batch')
  const stableMasteredCount = result.batch.items.filter((item) => item.role === 'stableRotation' || item.role === 'masteredRotation').length
  assert(stableMasteredCount <= 1, 'Stable/mastered sampling exceeded low-frequency cap')
})

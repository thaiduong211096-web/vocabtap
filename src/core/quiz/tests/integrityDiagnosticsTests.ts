import { buildIntegrityLogSummary, detectIntegrityWarnings, type IntegrityAnswerLogEntry } from '../diagnostics/integrity'
import { makeProgress } from './fixtures'

function assert(condition: unknown, message = 'assertion failed'): asserts condition {
  if (!condition) throw new Error(message)
}

assert.equal = (actual: unknown, expected: unknown, message = 'values are not equal') => {
  if (actual !== expected) throw new Error(`${message}: ${String(actual)} !== ${String(expected)}`)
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

function makeEntry(overrides: Partial<IntegrityAnswerLogEntry> = {}): IntegrityAnswerLogEntry {
  return {
    wordId: 'w1',
    batchId: 'batch-1',
    sessionId: 'session-1',
    attemptId: 'attempt-1',
    displayedWord: '嵐',
    submittedAnswer: 'storm',
    rawCorrect: true,
    finalOutcome: 'correct',
    overrideStatus: 'none',
    beforeV1Stats: { attempts: 0, correctCount: 0, wrongCount: 0, rawWrongCount: 0, overriddenWrongToCorrectCount: 0, rawAnswerHistoryLength: 0, lastReviewedAt: 0 },
    beforeV2Progress: makeProgress('w1', 'relearning', { attempts: 0, correctCount: 0, wrongCount: 0 }),
    generatedV2Events: [],
    generatedCompatibilityPatch: { attempts: 1, correctCount: 1, wrongCount: 0, rawWrongCount: 0, overriddenWrongToCorrectCount: 0, rawAnswerHistoryLength: 1, lastReviewedAt: 1 },
    patchApplied: true,
    afterV1Stats: { attempts: 1, correctCount: 1, wrongCount: 0, rawWrongCount: 0, overriddenWrongToCorrectCount: 0, rawAnswerHistoryLength: 1, lastReviewedAt: 1 },
    afterV2Progress: makeProgress('w1', 'stable', { attempts: 1, correctCount: 1, wrongCount: 0 }),
    warnings: [],
    recordedAt: 1,
    ...overrides,
  }
}

test('normal correct remains unchanged under raw audit fields', () => {
  const draft = makeEntry()
  const warnings = detectIntegrityWarnings(draft)
  assert.equal(warnings.some((warning) => warning.includes('wrong hidden as correct')), false)
  assert.equal(warnings.some((warning) => warning.includes('override missing')), false)
})

test('normal wrong increments final wrong signal without hidden-correct warning', () => {
  const draft = makeEntry({
    rawCorrect: false,
    finalOutcome: 'wrong',
    beforeV1Stats: { attempts: 2, correctCount: 2, wrongCount: 0, rawWrongCount: 1, rawAnswerHistoryLength: 2 },
    generatedCompatibilityPatch: { attempts: 3, correctCount: 2, wrongCount: 1, rawWrongCount: 2, rawAnswerHistoryLength: 3 },
    afterV1Stats: { attempts: 3, correctCount: 2, wrongCount: 1, rawWrongCount: 2, rawAnswerHistoryLength: 3 },
  })
  assert.equal(detectIntegrityWarnings(draft).some((warning) => warning.includes('wrong hidden as correct')), false)
})

test('wrong then override correct preserves raw wrong signal separately', () => {
  const draft = makeEntry({
    rawCorrect: false,
    finalOutcome: 'correct',
    overrideStatus: 'wrong-to-correct',
    beforeV1Stats: { attempts: 0, correctCount: 0, wrongCount: 0, rawWrongCount: 0, overriddenWrongToCorrectCount: 0, rawAnswerHistoryLength: 0 },
    generatedCompatibilityPatch: { attempts: 1, correctCount: 1, wrongCount: 0, rawWrongCount: 1, overriddenWrongToCorrectCount: 1, rawAnswerHistoryLength: 1 },
    afterV1Stats: { attempts: 1, correctCount: 1, wrongCount: 0, rawWrongCount: 1, overriddenWrongToCorrectCount: 1, rawAnswerHistoryLength: 1 },
  })
  const warnings = detectIntegrityWarnings(draft)
  assert.equal(warnings.some((warning) => warning.includes('wrong hidden as correct')), false)
  assert.equal(warnings.some((warning) => warning.includes('override missing')), false)
})

test('wrong then override correct without raw audit still warns', () => {
  const draft = makeEntry({
    rawCorrect: false,
    finalOutcome: 'correct',
    overrideStatus: 'wrong-to-correct',
    beforeV1Stats: { attempts: 0, correctCount: 0, wrongCount: 0, rawWrongCount: 0, overriddenWrongToCorrectCount: 0, rawAnswerHistoryLength: 0 },
    generatedCompatibilityPatch: { attempts: 1, correctCount: 1, wrongCount: 0, rawWrongCount: 0, overriddenWrongToCorrectCount: 0, rawAnswerHistoryLength: 0 },
    afterV1Stats: { attempts: 1, correctCount: 1, wrongCount: 0, rawWrongCount: 0, overriddenWrongToCorrectCount: 0, rawAnswerHistoryLength: 0 },
  })
  const warnings = detectIntegrityWarnings(draft)
  assert(warnings.some((warning) => warning.includes('wrong hidden as correct')))
  assert(warnings.some((warning) => warning.includes('override missing')))
})

test('correct then override wrong is final-wrong consistent', () => {
  const draft = makeEntry({
    rawCorrect: true,
    finalOutcome: 'wrong',
    overrideStatus: 'correct-to-wrong',
    beforeV1Stats: { attempts: 1, correctCount: 1, wrongCount: 0, rawWrongCount: 0, overriddenWrongToCorrectCount: 0, rawAnswerHistoryLength: 1 },
    generatedCompatibilityPatch: { attempts: 2, correctCount: 1, wrongCount: 1, rawWrongCount: 0, overriddenWrongToCorrectCount: 0, rawAnswerHistoryLength: 2 },
    afterV1Stats: { attempts: 2, correctCount: 1, wrongCount: 1, rawWrongCount: 0, overriddenWrongToCorrectCount: 0, rawAnswerHistoryLength: 2 },
  })
  assert.equal(detectIntegrityWarnings(draft).some((warning) => warning.includes('wrong hidden as correct')), false)
})

test('correct delta cannot apply without attempt delta', () => {
  const draft = makeEntry({
    beforeV1Stats: { attempts: 5, correctCount: 4, wrongCount: 1 },
    generatedCompatibilityPatch: { attempts: 5, correctCount: 5, wrongCount: 0 },
    afterV1Stats: { attempts: 5, correctCount: 5, wrongCount: 0 },
  })
  assert(detectIntegrityWarnings(draft).some((warning) => warning.includes('servedCount')))
})

test('repeated served word must generate expected progress event', () => {
  const draft = makeEntry({
    beforeV1Stats: { attempts: 4, correctCount: 3, wrongCount: 1 },
    generatedCompatibilityPatch: { attempts: 4, correctCount: 3, wrongCount: 1 },
    afterV1Stats: { attempts: 4, correctCount: 3, wrongCount: 1 },
  })
  assert(detectIntegrityWarnings(draft).some((warning) => warning.includes('ghost review')))
})

test('scheduler diagnostics clearly mark patch as not applied', () => {
  const draft = makeEntry({
    generatedCompatibilityPatch: { attempts: 1, correctCount: 1, wrongCount: 0 },
    patchApplied: false,
    afterV1Stats: { attempts: 0, correctCount: 0, wrongCount: 0 },
  })
  assert(detectIntegrityWarnings(draft).some((warning) => warning.includes('patch generated but not applied')))
})

test('scheduler diagnostics must not confuse simulated progress with persisted stats', () => {
  const entry = makeEntry({
    beforeV2Progress: makeProgress('w1', 'relearning', { attempts: 0, correctCount: 0, wrongCount: 0 }),
    afterV2Progress: makeProgress('w1', 'stable', { attempts: 1, correctCount: 1, wrongCount: 0 }),
    afterV1Stats: { attempts: 0, correctCount: 0, wrongCount: 0 },
    generatedCompatibilityPatch: { attempts: 1, correctCount: 1, wrongCount: 0 },
    patchApplied: false,
  })
  const warnings = detectIntegrityWarnings(entry)
  const summary = buildIntegrityLogSummary([{ ...entry, warnings }])
  assert(summary.schedulerPatchNotApplied.length > 0)
  assert(summary.schedulerDivergence.length > 0)
})

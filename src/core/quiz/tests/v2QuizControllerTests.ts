import { createV2QuizController, dispatchV2QuizControllerAction, type V2QuizCommandExecutors, type V2QuizDiagnosticsEntry } from '../controllers/v2QuizController'
import { deterministicRandom, NOW } from './fixtures'
import { DEFAULT_SETTINGS, defaultStats, type Settings, type Word } from '../../../shared/types'

function test(name: string, fn: () => void | Promise<void>): void {
  Promise.resolve()
    .then(fn)
    .then(() => console.log(`✓ ${name}`))
    .catch((error) => {
      console.error(`✗ ${name}`)
      throw error
    })
}

function assert(condition: unknown, message: string): asserts condition {
  if (!condition) throw new Error(message)
}

function makeSettings(overrides: Partial<Settings> = {}): Settings {
  return { ...DEFAULT_SETTINGS, questionsPerSession: 4, minNewPerRound: 4, activeDeckId: 'default', ...overrides }
}

function makeLegacyWord(id: string, overrides: Partial<Word> = {}): Word {
  return {
    id,
    word: `word-${id}`,
    reading: `reading-${id}`,
    definition: `definition-${id}`,
    notes: '',
    context: '',
    sourceUrl: '',
    tags: { group: 'core', jlpt: 'N5' },
    deckId: 'default',
    createdAt: NOW,
    updatedAt: NOW,
    stats: defaultStats(),
    ...overrides,
  }
}

function makeWords(count: number): Word[] {
  return Array.from({ length: count }, (_, index) => makeLegacyWord(`w${index + 1}`, {
    stats: {
      ...defaultStats(),
      schedulerPool: 'learningPool',
      memoryStage: 'learning',
      repetitions: 1,
      nextReviewAt: 0,
    },
  }))
}

test('V2 controller can create a batch from V1 fixture data', () => {
  const diagnostics: V2QuizDiagnosticsEntry[] = []
  const controller = createV2QuizController({
    words: makeWords(6),
    settings: makeSettings(),
    now: NOW,
    runtime: {
      flags: { enableV2QuizCore: true },
      dryRun: { enabled: true, allowProductionWrites: false },
      random: deterministicRandom,
      diagnostics: { log: (entry) => diagnostics.push(entry) },
    },
  })

  assert(controller.status === 'v2-ready', 'controller should enter V2 ready status')
  assert(controller.batch !== null, 'controller should build a V2 batch')
  assert(controller.session !== null, 'controller should create a V2 session')
  assert(controller.batch.items.length > 0, 'controller batch should contain items')
  assert(controller.batch.items.length <= 4, 'controller should respect V1 request/settings batch size')
  assert(controller.events.some((event) => event.type === 'QUIZ_SESSION_STARTED'), 'controller should emit session start event')
  assert(diagnostics.some((entry) => entry.code === 'v2.quiz.batchBuilt'), 'controller should log batch diagnostics')
})

test('V2 controller can answer a full batch', async () => {
  let controller = createV2QuizController({
    words: makeWords(4),
    settings: makeSettings(),
    now: NOW,
    runtime: { flags: { enableV2QuizCore: true }, random: deterministicRandom },
  })
  assert(controller.session, 'controller should create session')

  while (controller.session?.phase !== 'completed') {
    assert(controller.session, 'controller should keep session while answering')
    const answer = await dispatchV2QuizControllerAction(controller, { type: 'ANSWER', answer: { type: 'override', outcome: 'correct' }, responseTimeMs: 900, at: NOW + controller.session.currentIndex + 1 }, { flags: { enableV2QuizCore: true }, random: deterministicRandom })
    controller = answer.controller
    assert(controller.session, 'controller should keep session before advancing')
    const next = await dispatchV2QuizControllerAction(controller, { type: 'NEXT', at: NOW + 10_000 + controller.session.currentIndex }, { flags: { enableV2QuizCore: true }, random: deterministicRandom })
    controller = next.controller
  }

  assert(controller.session, 'controller should keep completed session')
  assert(controller.session.answers.length === controller.batch?.items.length, 'full batch should be answered')
  assert(controller.events.some((event) => event.type === 'QUIZ_SESSION_COMPLETED'), 'full batch should emit completion event')
  assert(controller.commands.some((command) => command.type === 'recordDailyAttempt'), 'answers should produce daily attempt commands')
  assert(controller.commands.some((command) => command.type === 'recordDailyQuizSession'), 'completion should produce daily session command')
})

test('dry-run does not call real write executors', async () => {
  let writeCalls = 0
  const executors: V2QuizCommandExecutors = {
    saveProgressPatch: () => { writeCalls += 1 },
    queueProgressSync: () => { writeCalls += 1 },
    recordDailyAttempt: () => { writeCalls += 1 },
    recordDailyQuizSession: () => { writeCalls += 1 },
  }
  let controller = createV2QuizController({
    words: makeWords(2),
    settings: makeSettings(),
    now: NOW,
    runtime: { flags: { enableV2QuizCore: true }, dryRun: { enabled: true, allowProductionWrites: false }, random: deterministicRandom, executors },
  })
  assert(controller.session, 'controller should create session')

  const result = await dispatchV2QuizControllerAction(controller, { type: 'ANSWER', answer: { type: 'override', outcome: 'wrong' }, responseTimeMs: 1800, at: NOW + 1 }, { flags: { enableV2QuizCore: true }, dryRun: { enabled: true, allowProductionWrites: false }, random: deterministicRandom, executors })
  controller = result.controller

  assert(controller.commands.length > 0, 'dry-run should still produce compatibility commands')
  assert(result.executedCommandCount === 0, 'dry-run should execute zero compatibility commands')
  assert(writeCalls === 0, 'dry-run should not call real write executors')
})

test('feature flag off preserves V1 behavior path', () => {
  const controller = createV2QuizController({
    words: makeWords(4),
    settings: makeSettings(),
    now: NOW,
    runtime: { flags: { enableV2QuizCore: false }, random: deterministicRandom },
  })

  assert(controller.status === 'v1-fallback', 'feature flag off should preserve V1 fallback path')
  assert(controller.batch === null, 'feature flag off should not build V2 batch')
  assert(controller.session === null, 'feature flag off should not create V2 session')
  assert(controller.events.length === 0, 'feature flag off should not produce V2 events')
  assert(controller.commands.length === 0, 'feature flag off should not produce compatibility commands')
})

test('V2 controller batch never contains duplicate wordId', () => {
  const controller = createV2QuizController({
    words: [makeLegacyWord('dupe'), makeLegacyWord('dupe'), ...makeWords(4)],
    settings: makeSettings({ questionsPerSession: 10, minNewPerRound: 10 }),
    now: NOW,
    runtime: { flags: { enableV2QuizCore: true }, random: deterministicRandom },
  })

  assert(controller.batch, 'controller should build a batch')
  const ids = controller.batch.items.map((item) => item.wordId)
  assert(new Set(ids).size === ids.length, 'controller batch should not contain duplicate wordId')
})

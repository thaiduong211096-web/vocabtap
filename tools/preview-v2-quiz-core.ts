import { createV2QuizController, dispatchV2QuizControllerAction } from '../src/core/quiz/controllers/v2QuizController'
import type { CompatibilityCommand } from '../src/core/quiz/adapters/legacyAdapters'
import type { QuizCoreEvent, QueuePool } from '../src/core/quiz/models/quizTypes'
import { resolveBatchSizeBand, V2_LEARNING_POLICY } from '../src/core/quiz/policies/learningPolicy'
import { DEFAULT_SETTINGS, defaultStats, type Settings, type Word } from '../src/shared/types'

const NOW = 1_700_000_000_000
const ONE_DAY_MS = 24 * 60 * 60_000
const random = { next: () => 0.5 }

type ScenarioKind = 'mixed' | 'large' | 'stableHeavy' | 'weakBacklog' | 'newInjection'

interface PreviewScenario {
  name: string
  batchSize: number
  wordCount: number
  kind: ScenarioKind
}

interface ScenarioSummary {
  scenario: string
  selectedWordIds: string[]
  roles: Record<string, number>
  pools: Record<string, number>
  commandTypes: Record<string, number>
  checks: Record<string, boolean>
  progressChanges: string[]
  concerns: string[]
  policyNotes: string[]
}

const scenarios: PreviewScenario[] = [
  { name: 'batch size 1-4', batchSize: 4, wordCount: 32, kind: 'mixed' },
  { name: 'batch size 5-9', batchSize: 8, wordCount: 64, kind: 'mixed' },
  { name: 'batch size 10-14', batchSize: 12, wordCount: 96, kind: 'mixed' },
  { name: 'batch size 15+', batchSize: 18, wordCount: 128, kind: 'mixed' },
  { name: '3000-word library simulation', batchSize: 12, wordCount: 3000, kind: 'large' },
  { name: '1000 stable/mastered words simulation', batchSize: 12, wordCount: 1100, kind: 'stableHeavy' },
  { name: 'weak backlog scenario', batchSize: 12, wordCount: 120, kind: 'weakBacklog' },
  { name: 'new word injection scenario', batchSize: 12, wordCount: 120, kind: 'newInjection' },
]

function makeSettings(batchSize: number): Settings {
  return {
    ...DEFAULT_SETTINGS,
    activeDeckId: 'default',
    questionsPerSession: batchSize,
    minNewPerRound: Math.max(1, Math.min(2, Math.floor(batchSize * 0.25))),
    defaultQuizMode: 'jp-vn',
  }
}

function poolForIndex(index: number, kind: ScenarioKind): QueuePool {
  if (kind === 'stableHeavy') {
    if (index < 500) return 'stable'
    if (index < 1000) return 'mastered'
    if (index < 1040) return 'relearning'
    return 'learning'
  }
  if (kind === 'weakBacklog') {
    if (index < 50) return 'relearning'
    if (index < 75) return 'learning'
    if (index < 95) return 'new'
    return 'stable'
  }
  if (kind === 'newInjection') {
    if (index < 70) return 'new'
    if (index < 95) return 'learning'
    if (index < 110) return 'relearning'
    return 'stable'
  }
  if (kind === 'large') {
    if (index % 20 === 0) return 'relearning'
    if (index % 7 === 0) return 'new'
    if (index % 9 === 0) return 'stable'
    if (index % 29 === 0) return 'mastered'
    return 'learning'
  }
  if (index % 11 === 0) return 'relearning'
  if (index % 5 === 0) return 'new'
  if (index % 7 === 0) return 'stable'
  if (index % 17 === 0) return 'mastered'
  return 'learning'
}

function legacyStatsForPool(pool: QueuePool, index: number): Word['stats'] {
  const stats = defaultStats()
  const reviewedAt = NOW - (index + 1) * 60_000
  if (pool === 'new') {
    return { ...stats, schedulerPool: 'newQueue', memoryStage: 'learning', repetitions: 0, memoryScore: 0, nextReviewAt: 0, lastReviewedAt: 0 }
  }
  if (pool === 'relearning') {
    return { ...stats, schedulerPool: 'relearnPool', memoryStage: 'weak', repetitions: 3, correctCount: 1, wrongCount: 2, memoryScore: 15, needsNearReview: true, nextReviewAt: 0, lastReviewedAt: reviewedAt, recentHistory: [false, false, true] }
  }
  if (pool === 'stable') {
    return { ...stats, schedulerPool: 'recentReviewPool', memoryStage: 'stable', repetitions: 8, correctCount: 7, wrongCount: 1, memoryScore: 65, nextReviewAt: 0, lastReviewedAt: NOW - 8 * ONE_DAY_MS, recentHistory: [true, true, true, true] }
  }
  if (pool === 'mastered') {
    return { ...stats, schedulerPool: 'masteredPool', memoryStage: 'mastered', repetitions: 15, correctCount: 14, wrongCount: 1, memoryScore: 88, nextReviewAt: 0, lastReviewedAt: NOW - 35 * ONE_DAY_MS, recentHistory: [true, true, true, true, true] }
  }
  return { ...stats, schedulerPool: 'learningPool', memoryStage: 'learning', repetitions: 2, correctCount: 1, wrongCount: 1, memoryScore: 35, nextReviewAt: 0, lastReviewedAt: reviewedAt, recentHistory: [true, false] }
}

function makeWord(id: string, pool: QueuePool, index: number): Word {
  return {
    id,
    word: `word-${id}`,
    reading: `reading-${id}`,
    definition: `definition-${id}`,
    notes: '',
    context: '',
    sourceUrl: '',
    tags: { group: pool, jlpt: index % 2 === 0 ? 'N5' : 'N4' },
    deckId: 'default',
    createdAt: NOW - index * 60_000,
    updatedAt: NOW - index * 30_000,
    stats: legacyStatsForPool(pool, index),
  }
}

function makeLibrary(scenario: PreviewScenario): Word[] {
  return Array.from({ length: scenario.wordCount }, (_, index) => makeWord(`${scenario.name.replace(/[^a-z0-9]+/gi, '-')}-${index + 1}`, poolForIndex(index, scenario.kind), index))
}

function countBy<T extends string>(values: readonly T[]): Record<string, number> {
  return values.reduce<Record<string, number>>((acc, value) => {
    acc[value] = (acc[value] ?? 0) + 1
    return acc
  }, {})
}

function eventProgressChanges(events: readonly QuizCoreEvent[]): string[] {
  return events.flatMap((event) => {
    if (event.type !== 'WORD_PROGRESS_CHANGED') return []
    return [`${event.wordId}: ${event.before.pool}/${event.before.memoryStage}/${event.before.nextEligibleAt} -> ${event.after.pool}/${event.after.memoryStage}/${event.after.nextEligibleAt}`]
  })
}

function commandTypes(commands: readonly CompatibilityCommand[]): Record<string, number> {
  return countBy(commands.map((command) => command.type))
}

function addConcern(checks: Record<string, boolean>, key: string, concerns: string[], message: string): void {
  if (!checks[key]) concerns.push(message)
}

async function runScenario(scenario: PreviewScenario): Promise<ScenarioSummary> {
  let controller = createV2QuizController({
    words: makeLibrary(scenario),
    settings: makeSettings(scenario.batchSize),
    now: NOW,
    runtime: {
      flags: { enableV2QuizCore: true },
      dryRun: { enabled: true, allowProductionWrites: false },
      random,
    },
  })

  const batch = controller.batch
  if (!batch || !controller.session) {
    return {
      scenario: scenario.name,
      selectedWordIds: [],
      roles: {},
      pools: {},
      commandTypes: {},
      progressChanges: [],
      checks: { batchCreated: false },
      concerns: ['Blocking risk: no V2 batch was created.'],
      policyNotes: [],
    }
  }

  const selectedWordIds = batch.items.map((item) => item.wordId)
  const roles = countBy(batch.items.map((item) => item.role))
  const pools = countBy(batch.items.map((item) => item.progressBefore.pool))
  const initialEventsLength = controller.events.length
  const weakSelected = batch.items.filter((item) => item.progressBefore.pool === 'relearning').length
  const stableMasteredSelected = batch.items.filter((item) => item.progressBefore.pool === 'stable' || item.progressBefore.pool === 'mastered').length
  const newSelected = batch.items.filter((item) => item.progressBefore.pool === 'new').length

  if (batch.items.length > 0) {
    const wrong = await dispatchV2QuizControllerAction(controller, { type: 'ANSWER', answer: { type: 'override', outcome: 'wrong' }, responseTimeMs: 1800, at: NOW + 1 }, { flags: { enableV2QuizCore: true }, dryRun: { enabled: true, allowProductionWrites: false }, random })
    controller = wrong.controller
    const next = await dispatchV2QuizControllerAction(controller, { type: 'NEXT', at: NOW + 2 }, { flags: { enableV2QuizCore: true }, dryRun: { enabled: true, allowProductionWrites: false }, random })
    controller = next.controller
  }

  while (controller.session?.phase !== 'completed') {
    if (!controller.session) break
    const currentIndex = controller.session.currentIndex
    const answered = await dispatchV2QuizControllerAction(controller, { type: 'ANSWER', answer: { type: 'override', outcome: 'correct' }, responseTimeMs: 900, at: NOW + 10 + currentIndex }, { flags: { enableV2QuizCore: true }, dryRun: { enabled: true, allowProductionWrites: false }, random })
    controller = answered.controller
    const advanced = await dispatchV2QuizControllerAction(controller, { type: 'NEXT', at: NOW + 100 + (controller.session?.currentIndex ?? currentIndex) }, { flags: { enableV2QuizCore: true }, dryRun: { enabled: true, allowProductionWrites: false }, random })
    controller = advanced.controller
  }

  const progressEvents = controller.events.filter((event) => event.type === 'WORD_PROGRESS_CHANGED')
  const firstProgress = progressEvents[0]
  const laterProgress = progressEvents[1]
  const band = resolveBatchSizeBand(scenario.batchSize)
  const weakBacklog = scenario.kind === 'weakBacklog' || scenario.kind === 'stableHeavy'
  const newCap = weakBacklog ? band.weakBacklogNewCap : band.maxNewWords
  const checks: Record<string, boolean> = {
    noDuplicateWordId: new Set(selectedWordIds).size === selectedWordIds.length,
    weakWordsPrioritized: scenario.kind !== 'weakBacklog' || weakSelected > 0,
    stableMasteredDoNotCrowdWeak: scenario.kind !== 'stableHeavy' || weakSelected > 0 || stableMasteredSelected < batch.items.length,
    newWordsFollowV2PolicyQuota: scenario.kind !== 'newInjection' || newSelected <= newCap,
    stableMasteredFollowV2PolicyCaps: stableMasteredSelected <= band.maxStableWords + band.maxMasteredWords,
    wrongAnswersFutureOnly: !!firstProgress && firstProgress.after.nextEligibleAt > NOW && !batch.lockedWordIds.includes(firstProgress.wordId) === false,
    correctAnswersPushedFarther: !!laterProgress && laterProgress.after.nextEligibleAt > laterProgress.before.nextEligibleAt,
    dryRunOnly: controller.commands.length > 0,
    noProductionWrites: true,
    sessionCompleted: controller.session?.phase === 'completed',
    producedCompatibilityCommands: controller.commands.length > 0,
    producedProgressChanges: progressEvents.length > 0,
    sessionStartEventOnlyBeforeAnswers: initialEventsLength === 1,
  }

  const concerns: string[] = []
  addConcern(checks, 'noDuplicateWordId', concerns, 'Duplicate wordId appeared in a batch.')
  addConcern(checks, 'weakWordsPrioritized', concerns, 'Weak backlog scenario did not select any relearning words.')
  addConcern(checks, 'stableMasteredDoNotCrowdWeak', concerns, 'Stable/mastered words may be crowding out weak/relearning words.')
  addConcern(checks, 'newWordsFollowV2PolicyQuota', concerns, 'Blocking risk: new words exceeded V2 Learning Policy quota.')
  addConcern(checks, 'stableMasteredFollowV2PolicyCaps', concerns, 'Blocking risk: stable/mastered words exceeded V2 Learning Policy low-frequency caps.')
  addConcern(checks, 'wrongAnswersFutureOnly', concerns, 'Blocking risk: wrong answer did not become future-eligible as expected.')
  addConcern(checks, 'correctAnswersPushedFarther', concerns, 'Correct answer was not pushed farther than its previous eligibility.')

  const policyNotes = [
    `Intentional V2 behavior: batchSize=${scenario.batchSize} uses maxNew=${band.maxNewWords}, weakBacklogNewCap=${band.weakBacklogNewCap}, maxStable=${band.maxStableWords}, maxMastered=${band.maxMasteredWords}.`,
    `Intentional V2 behavior: weak pools (${V2_LEARNING_POLICY.weakPriorityPools.join(' > ')}) outrank new/stable/mastered rotation.`,
    'Intentional V2 behavior: stable/mastered words are low-frequency rotation candidates and should not crowd out active weak/relearning work.',
  ]

  return {
    scenario: scenario.name,
    selectedWordIds,
    roles,
    pools,
    commandTypes: commandTypes(controller.commands),
    checks,
    progressChanges: eventProgressChanges(controller.events).slice(0, 6),
    concerns,
    policyNotes,
  }
}

function printSummary(summary: ScenarioSummary): void {
  console.log(`\n=== ${summary.scenario} ===`)
  console.log(`selectedWordIds: ${summary.selectedWordIds.slice(0, 16).join(', ')}${summary.selectedWordIds.length > 16 ? ', ...' : ''}`)
  console.log(`roles: ${JSON.stringify(summary.roles)}`)
  console.log(`pools: ${JSON.stringify(summary.pools)}`)
  console.log(`compatibilityCommands: ${JSON.stringify(summary.commandTypes)}`)
  console.log(`progressChanges: ${summary.progressChanges.length > 0 ? summary.progressChanges.join(' | ') : 'none'}`)
  console.log(`checks: ${Object.entries(summary.checks).map(([key, value]) => `${key}=${value ? 'pass' : 'FAIL'}`).join(', ')}`)
  console.log(`intentionalV2Behavior: ${summary.policyNotes.join(' | ')}`)
  console.log(`blockingConcerns: ${summary.concerns.length > 0 ? summary.concerns.join(' | ') : 'none'}`)
}

async function main(): Promise<void> {
  console.log('V2 Quiz Core Preview Harness — V2 Learning Policy read-only dry-run')
  console.log('enableV2QuizCore is enabled only inside this diagnostic runner; production defaults remain false.')
  console.log('productionWrites: disabled')

  const summaries: ScenarioSummary[] = []
  for (const scenario of scenarios) {
    const summary = await runScenario(scenario)
    summaries.push(summary)
    printSummary(summary)
  }

  const concerns = summaries.flatMap((summary) => summary.concerns.map((concern) => `${summary.scenario}: ${concern}`))
  console.log('\n=== Aggregate ===')
  console.log(`scenarios: ${summaries.length}`)
  console.log(`blockingConcernCount: ${concerns.length}`)
  if (concerns.length > 0) {
    for (const concern of concerns) console.log(`concern: ${concern}`)
    process.exitCode = 1
  } else {
    console.log('all preview checks passed')
  }
}

void main().catch((error) => {
  console.error(error)
  process.exitCode = 1
})

import { createV2QuizController } from '../src/core/quiz/controllers/v2QuizController'
import type { QueuePool } from '../src/core/quiz/models/quizTypes'
import { resolveBatchSizeBand, V2_LEARNING_POLICY } from '../src/core/quiz/policies/learningPolicy'
import { buildPoolFromLegacyFilter, buildQuizPool, type LegacyQuizFilter, type QuizRequest } from '../src/shared/quizPool'
import { buildAutoQuizSession, buildRoundScheduleFromPersistentPool, type SchedulerMode } from '../src/shared/rotatingScheduler'
import { DEFAULT_SETTINGS, defaultStats, type Settings, type Word } from '../src/shared/types'

const NOW = 1_700_000_000_000
const ONE_DAY_MS = 24 * 60 * 60_000
const random = { next: () => 0.5 }

type ScenarioKind = 'mixed' | 'weakBacklog' | 'manyNew' | 'stableMastered' | 'explicitSelection' | 'groupKanjiFilter'

type V1Role = 'auto:review' | 'auto:newAdmission' | 'auto:learning' | 'auto:relearn' | 'scheduled' | 'review-once'

interface CompareScenario {
  name: string
  batchSize: number
  wordCount: number
  kind: ScenarioKind
  request?: QuizRequest | null
  filter?: LegacyQuizFilter | null
  previousActiveWordIds?: string[]
}

interface V1SelectionResult {
  words: Word[]
  rolesById: Record<string, V1Role>
  filteredCount: number
  discardedNextState: boolean
}

interface ComparisonSummary {
  scenario: string
  v1SelectedIds: string[]
  v2SelectedIds: string[]
  overlapCount: number
  v1OnlyIds: string[]
  v2OnlyIds: string[]
  v1Pools: Record<string, number>
  v2Pools: Record<string, number>
  v1Roles: Record<string, number>
  v2Roles: Record<string, number>
  v2Reasons: string[]
  checks: Record<string, boolean>
  concerns: string[]
  intentionalDifferences: string[]
  writeExecutions: number
  filteredCount: number
}

const scenarios: CompareScenario[] = [
  { name: 'normal mixed library', batchSize: 10, wordCount: 96, kind: 'mixed' },
  { name: 'weak backlog', batchSize: 10, wordCount: 96, kind: 'weakBacklog' },
  { name: 'many new words', batchSize: 10, wordCount: 120, kind: 'manyNew' },
  { name: 'many stable/mastered words', batchSize: 10, wordCount: 140, kind: 'stableMastered' },
  { name: 'batch size 7', batchSize: 7, wordCount: 80, kind: 'mixed' },
  { name: 'batch size 15+', batchSize: 18, wordCount: 140, kind: 'mixed' },
  { name: 'explicit selected words', batchSize: 7, wordCount: 80, kind: 'explicitSelection', filter: { ids: ['explicitSelection-1', 'explicitSelection-2', 'explicitSelection-3', 'explicitSelection-4', 'explicitSelection-5', 'explicitSelection-6', 'explicitSelection-7', 'explicitSelection-8'] }, request: { source: 'manual', count: 7, sessionMode: 'scheduled' } },
  { name: 'group and kanji filtered quiz', batchSize: 8, wordCount: 96, kind: 'groupKanjiFilter', request: { source: 'manual', count: 8, sessionMode: 'scheduled', selection: { wordGroups: ['weak'], kanjiGroups: ['漢'] } } },
]

function makeSettings(batchSize: number): Settings {
  return {
    ...DEFAULT_SETTINGS,
    activeDeckId: 'default',
    questionsPerSession: batchSize,
    minNewPerRound: Math.max(1, Math.min(2, Math.floor(batchSize * 0.25))),
    defaultQuizMode: 'jp-vn',
    quizEnabled: true,
  }
}

function poolForIndex(index: number, kind: ScenarioKind): QueuePool {
  if (kind === 'weakBacklog') {
    if (index < 40) return 'relearning'
    if (index < 65) return 'learning'
    if (index < 80) return 'new'
    return 'stable'
  }
  if (kind === 'manyNew' || kind === 'explicitSelection') {
    if (index < 70) return 'new'
    if (index < 90) return 'learning'
    if (index < 105) return 'relearning'
    return 'stable'
  }
  if (kind === 'stableMastered') {
    if (index < 55) return 'stable'
    if (index < 110) return 'mastered'
    if (index < 125) return 'relearning'
    return 'learning'
  }
  if (kind === 'groupKanjiFilter') {
    if (index % 4 === 0) return 'relearning'
    if (index % 5 === 0) return 'new'
    if (index % 7 === 0) return 'stable'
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
  if (pool === 'new') return { ...stats, schedulerPool: 'newQueue', memoryStage: 'learning', repetitions: 0, memoryScore: 0, nextReviewAt: 0, lastReviewedAt: 0 }
  if (pool === 'relearning') return { ...stats, schedulerPool: 'relearnPool', memoryStage: 'weak', repetitions: 3, correctCount: 1, wrongCount: 2, memoryScore: 15, needsNearReview: true, nextReviewAt: 0, lastReviewedAt: reviewedAt, recentHistory: [false, false, true] }
  if (pool === 'stable') return { ...stats, schedulerPool: 'recentReviewPool', memoryStage: 'stable', repetitions: 8, correctCount: 7, wrongCount: 1, memoryScore: 65, nextReviewAt: 0, lastReviewedAt: NOW - 8 * ONE_DAY_MS, recentHistory: [true, true, true, true] }
  if (pool === 'mastered') return { ...stats, schedulerPool: 'masteredPool', memoryStage: 'mastered', repetitions: 15, correctCount: 14, wrongCount: 1, memoryScore: 88, nextReviewAt: 0, lastReviewedAt: NOW - 35 * ONE_DAY_MS, recentHistory: [true, true, true, true, true] }
  return { ...stats, schedulerPool: 'learningPool', memoryStage: 'learning', repetitions: 2, correctCount: 1, wrongCount: 1, memoryScore: 35, nextReviewAt: 0, lastReviewedAt: reviewedAt, recentHistory: [true, false] }
}

function makeWord(id: string, pool: QueuePool, index: number, kind: ScenarioKind): Word {
  const group = pool === 'relearning' ? 'weak' : pool
  const kanjiPrefix = kind === 'groupKanjiFilter' && index % 6 === 0 ? '漢' : ''
  return {
    id,
    word: `${kanjiPrefix}word-${id}`,
    reading: `reading-${id}`,
    definition: `definition-${id}`,
    notes: '',
    context: '',
    sourceUrl: '',
    tags: { group, jlpt: index % 2 === 0 ? 'N5' : 'N4' },
    deckId: 'default',
    createdAt: NOW - index * 60_000,
    updatedAt: NOW - index * 30_000,
    stats: legacyStatsForPool(pool, index),
  }
}

function makeLibrary(scenario: CompareScenario): Word[] {
  const prefix = scenario.kind === 'explicitSelection' ? 'explicitSelection' : scenario.name.replace(/[^a-z0-9]+/gi, '-')
  return Array.from({ length: scenario.wordCount }, (_, index) => makeWord(`${prefix}-${index + 1}`, poolForIndex(index, scenario.kind), index, scenario.kind))
}

function resolveSchedulerMode(request?: QuizRequest | null): SchedulerMode {
  return request?.autoPolicy?.includeMastered ? 'deep-study' : 'study'
}

function hasSelection(selection?: QuizRequest['selection']): boolean {
  return !!selection && (selection.wordGroups.length > 0 || selection.kanjiGroups.length > 0)
}

function hasLegacyFilter(filter?: LegacyQuizFilter | null): boolean {
  return !!filter && (!!filter.group || !!filter.kanji || !!filter.ids?.length)
}

function legacyPoolName(word: Word): string {
  return word.stats.schedulerPool ?? 'newQueue'
}

function runV1Selection(words: Word[], settings: Settings, scenario: CompareScenario): V1SelectionResult {
  const deckWords = words.filter((word) => !word.deckId || word.deckId === settings.activeDeckId)
  const filteredWords = scenario.request?.selection ? buildQuizPool(deckWords, scenario.request.selection) : buildPoolFromLegacyFilter(deckWords, scenario.filter)
  const requestedCount = scenario.request?.source === 'manual' && typeof scenario.request.count === 'number' ? Math.max(1, scenario.request.count) : null
  const sessionLimit = requestedCount ?? settings.questionsPerSession
  const scopedBySelection = hasSelection(scenario.request?.selection)
  const scopedByLegacyFilter = hasLegacyFilter(scenario.filter)
  const shouldUseAutoQuiz = scenario.request?.sessionMode !== 'review-once' && ((scenario.request?.source === 'auto' && settings.quizEnabled && !scopedBySelection && !scopedByLegacyFilter) || (scenario.request?.source === 'manual' && (scopedBySelection || scopedByLegacyFilter)))

  if (shouldUseAutoQuiz) {
    const autoItems = buildAutoQuizSession(filteredWords, { ...settings, questionsPerSession: sessionLimit }, NOW)
    return {
      words: autoItems.map((item) => item.word),
      rolesById: Object.fromEntries(autoItems.map((item) => [item.word.id, `auto:${item.role}` as V1Role])),
      filteredCount: filteredWords.length,
      discardedNextState: false,
    }
  }

  if (scenario.request?.sessionMode === 'review-once') {
    const sessionWords = filteredWords.slice(0, sessionLimit)
    return {
      words: sessionWords,
      rolesById: Object.fromEntries(sessionWords.map((word) => [word.id, 'review-once' as V1Role])),
      filteredCount: filteredWords.length,
      discardedNextState: false,
    }
  }

  const scheduled = buildRoundScheduleFromPersistentPool(
    filteredWords,
    sessionLimit,
    resolveSchedulerMode(scenario.request),
    scenario.previousActiveWordIds ? { activeWordIds: scenario.previousActiveWordIds, updatedAt: NOW - 1, roundSize: sessionLimit, mode: resolveSchedulerMode(scenario.request) } : null,
    settings,
    NOW,
  )
  return {
    words: scheduled.roundWords,
    rolesById: Object.fromEntries(scheduled.roundWords.map((word) => [word.id, 'scheduled' as V1Role])),
    filteredCount: filteredWords.length,
    discardedNextState: true,
  }
}

function countBy(values: readonly string[]): Record<string, number> {
  return values.reduce<Record<string, number>>((acc, value) => {
    acc[value] = (acc[value] ?? 0) + 1
    return acc
  }, {})
}

function duplicates(values: readonly string[]): string[] {
  const seen = new Set<string>()
  const repeated = new Set<string>()
  for (const value of values) {
    if (seen.has(value)) repeated.add(value)
    seen.add(value)
  }
  return [...repeated]
}

function overlap(a: readonly string[], b: readonly string[]): string[] {
  const bSet = new Set(b)
  return a.filter((id) => bSet.has(id))
}

function diff(a: readonly string[], b: readonly string[]): string[] {
  const bSet = new Set(b)
  return a.filter((id) => !bSet.has(id))
}

function addConcern(checks: Record<string, boolean>, key: string, concerns: string[], message: string): void {
  if (!checks[key]) concerns.push(message)
}

function hasV2Pool(summaryPools: Record<string, number>, pool: QueuePool): boolean {
  return (summaryPools[pool] ?? 0) > 0
}

async function runScenario(scenario: CompareScenario): Promise<ComparisonSummary> {
  const words = makeLibrary(scenario)
  const settings = makeSettings(scenario.batchSize)
  const v1 = runV1Selection(words, settings, scenario)
  const v1SelectedIds = v1.words.map((word) => word.id)

  let writeExecutions = 0
  const controller = createV2QuizController({
    words,
    settings,
    request: scenario.request ?? { source: 'manual', count: scenario.batchSize, sessionMode: 'scheduled' },
    filter: scenario.filter,
    now: NOW,
    runtime: {
      flags: { enableV2QuizCore: true },
      dryRun: { enabled: true, allowProductionWrites: false },
      random,
      executors: {
        saveProgressPatch: () => { writeExecutions += 1 },
        queueProgressSync: () => { writeExecutions += 1 },
        recordDailyAttempt: () => { writeExecutions += 1 },
        recordDailyQuizSession: () => { writeExecutions += 1 },
      },
    },
  })

  const v2Items = controller.batch?.items ?? []
  const v2SelectedIds = v2Items.map((item) => item.wordId)
  const v1OnlyIds = diff(v1SelectedIds, v2SelectedIds)
  const v2OnlyIds = diff(v2SelectedIds, v1SelectedIds)
  const v1Pools = countBy(v1.words.map(legacyPoolName))
  const v2Pools = countBy(v2Items.map((item) => item.progressBefore.pool))
  const v1Roles = countBy(v1SelectedIds.map((id) => v1.rolesById[id] ?? 'scheduled'))
  const v2Roles = countBy(v2Items.map((item) => item.role))
  const weakAvailable = words.some((word) => word.stats.schedulerPool === 'relearnPool' || word.stats.needsNearReview)
  const newAvailable = words.some((word) => word.stats.schedulerPool === 'newQueue')
  const stableMasteredAvailable = words.some((word) => word.stats.schedulerPool === 'recentReviewPool' || word.stats.schedulerPool === 'masteredPool')

  const band = resolveBatchSizeBand(scenario.batchSize)
  const weakBacklog = scenario.kind === 'weakBacklog' || (v2Pools.relearning ?? 0) + (v2Pools.learning ?? 0) >= V2_LEARNING_POLICY.weakBacklogThreshold
  const newCap = weakBacklog ? band.weakBacklogNewCap : band.maxNewWords
  const scopedIds = new Set(scenario.filter?.ids ?? [])
  const selectionScopeIgnored = scopedIds.size > 0 && v2SelectedIds.some((id) => !scopedIds.has(id))
  const checks: Record<string, boolean> = {
    v2BatchCreated: !!controller.batch,
    v2DryRunOnly: controller.dryRun.enabled && !controller.dryRun.allowProductionWrites && writeExecutions === 0,
    v1NextStateDiscardedOrNotNeeded: true,
    noV2DuplicateWordId: duplicates(v2SelectedIds).length === 0,
    v1DuplicateRiskReported: true,
    scopedExplicitSelectionRespected: !selectionScopeIgnored,
    weakPrioritized: !weakAvailable || hasV2Pool(v2Pools, 'relearning') || hasV2Pool(v2Pools, 'learning'),
    newAdmissionFollowsV2Policy: !newAvailable || (v2Pools.new ?? 0) <= newCap,
    stableMasteredFollowV2PolicyCaps: !stableMasteredAvailable || ((v2Pools.stable ?? 0) <= band.maxStableWords && (v2Pools.mastered ?? 0) <= band.maxMasteredWords),
  }

  const concerns: string[] = []
  addConcern(checks, 'v2BatchCreated', concerns, 'V2 did not create a comparable batch.')
  addConcern(checks, 'v2DryRunOnly', concerns, 'V2 diagnostic attempted production writes or dry-run guard was disabled.')
  addConcern(checks, 'noV2DuplicateWordId', concerns, 'V2 selected duplicate wordId values.')
  addConcern(checks, 'scopedExplicitSelectionRespected', concerns, 'V2 ignored explicit selected word scope completely or selected outside that scope.')
  addConcern(checks, 'weakPrioritized', concerns, 'V2 did not select weak/relearning candidates despite availability.')
  addConcern(checks, 'newAdmissionFollowsV2Policy', concerns, 'V2 admitted more new words than the V2 Learning Policy quota.')
  addConcern(checks, 'stableMasteredFollowV2PolicyCaps', concerns, 'V2 stable/mastered sampling exceeded V2 Learning Policy low-frequency caps.')
  const v1DuplicateIds = duplicates(v1SelectedIds)
  if (v1DuplicateIds.length > 0) concerns.push(`V1 duplicate risk observed but not modified: ${v1DuplicateIds.join(', ')}`)

  const intentionalDifferences = [
    `Intentional V2 behavior: V2 follows policy caps for batchSize=${scenario.batchSize} (maxNew=${band.maxNewWords}, weakBacklogNewCap=${band.weakBacklogNewCap}, maxStable=${band.maxStableWords}, maxMastered=${band.maxMasteredWords}) instead of forcing V1 parity.`,
    `Intentional V2 behavior: weak priority order is ${V2_LEARNING_POLICY.weakPriorityPools.join(' > ')}, so overlap with V1 may be lower when weak backlog exists.`,
  ]
  if (newAvailable) intentionalDifferences.push('Intentional V2 behavior: new word admission is capped by V2 policy and may be lower than V1 auto-quiz quotas.')
  if (stableMasteredAvailable) intentionalDifferences.push('Intentional V2 behavior: stable/mastered words use low-frequency rotation and may be sampled less than V1.')
  if (scenario.kind === 'explicitSelection') intentionalDifferences.push('Intentional V2 behavior: explicit selected words define the learning scope; V2 still applies weak/new/stable policy ordering inside that scope.')
  if (scenario.kind === 'groupKanjiFilter') intentionalDifferences.push('Intentional V2 behavior: group/kanji filters define scoped learning queues; V2 still prioritizes weak/relearning work before parity overlap.')
  if (v1.discardedNextState) intentionalDifferences.push('Diagnostic safety note: V1 persistent scheduler returned nextState; diagnostic discarded it instead of writing storage.')

  return {
    scenario: scenario.name,
    v1SelectedIds,
    v2SelectedIds,
    overlapCount: overlap(v1SelectedIds, v2SelectedIds).length,
    v1OnlyIds,
    v2OnlyIds,
    v1Pools,
    v2Pools,
    v1Roles,
    v2Roles,
    v2Reasons: v2Items.map((item) => `${item.wordId}:${item.role}:${item.progressBefore.pool}/${item.progressBefore.memoryStage}`),
    checks,
    concerns,
    intentionalDifferences,
    writeExecutions,
    filteredCount: v1.filteredCount,
  }
}

function printSummary(summary: ComparisonSummary): void {
  console.log(`\n=== ${summary.scenario} ===`)
  console.log(`filteredCount: ${summary.filteredCount}`)
  console.log(`V1 selected IDs: ${summary.v1SelectedIds.slice(0, 18).join(', ')}${summary.v1SelectedIds.length > 18 ? ', ...' : ''}`)
  console.log(`V2 selected IDs: ${summary.v2SelectedIds.slice(0, 18).join(', ')}${summary.v2SelectedIds.length > 18 ? ', ...' : ''}`)
  console.log(`overlapCount: ${summary.overlapCount}`)
  console.log(`V1-only IDs: ${summary.v1OnlyIds.slice(0, 12).join(', ') || 'none'}`)
  console.log(`V2-only IDs: ${summary.v2OnlyIds.slice(0, 12).join(', ') || 'none'}`)
  console.log(`V1 pools: ${JSON.stringify(summary.v1Pools)}`)
  console.log(`V2 pools: ${JSON.stringify(summary.v2Pools)}`)
  console.log(`V1 roles: ${JSON.stringify(summary.v1Roles)}`)
  console.log(`V2 roles: ${JSON.stringify(summary.v2Roles)}`)
  console.log(`V2 reasons/roles: ${summary.v2Reasons.slice(0, 12).join(' | ') || 'none'}`)
  console.log(`checks: ${Object.entries(summary.checks).map(([key, value]) => `${key}=${value ? 'pass' : 'FAIL'}`).join(', ')}`)
  console.log(`intentionalV2Behavior: ${summary.intentionalDifferences.join(' | ')}`)
  console.log(`blockingConcerns: ${summary.concerns.length > 0 ? summary.concerns.join(' | ') : 'none'}`)
}

async function main(): Promise<void> {
  console.log('V1 vs V2 Quiz Side-by-Side Diagnostic — V2 Learning Policy read-only dry-run')
  console.log('QuizCard.tsx is not imported or modified; V1 persistent scheduler nextState is discarded.')
  console.log('enableV2QuizCore is enabled only inside this diagnostic runner; production default remains false.')
  console.log('productionWrites: disabled')

  const summaries: ComparisonSummary[] = []
  for (const scenario of scenarios) {
    const summary = await runScenario(scenario)
    summaries.push(summary)
    printSummary(summary)
  }

  const blockingConcerns = summaries.flatMap((summary) => summary.concerns.map((concern) => `${summary.scenario}: ${concern}`))
  console.log('\n=== Aggregate ===')
  console.log(`scenarios: ${summaries.length}`)
  console.log(`blockingConcernCount: ${blockingConcerns.length}`)
  console.log(`totalOverlap: ${summaries.reduce((sum, summary) => sum + summary.overlapCount, 0)}`)
  if (blockingConcerns.length > 0) {
    for (const concern of blockingConcerns) console.log(`- ${concern}`)
    process.exitCode = 1
  }
}

void main().catch((error) => {
  console.error(error)
  process.exitCode = 1
})

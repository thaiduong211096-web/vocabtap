import type { LegacyQuizFilter, QuizRequest as LegacyQuizRequest } from '../../../shared/quizPool'
import type { Settings, Word } from '../../../shared/types'
import { adaptLegacyQuizRequestToBatchRequest, adaptLegacySettingsToPolicies, adaptLegacyStatsToWordProgress, adaptLegacyWordToQuizWord, adaptQuizEventsToCompatibilityCommands, type CompatibilityCommand } from '../adapters/legacyAdapters'
import { buildQuizBatch, type BatchBuildDiagnostics } from '../engines/batchBuilder'
import { createQuizSession, dispatchQuizAction, type QuizAction, type QuizEngineContext } from '../engines/quizEngine'
import type { QuizBatch, QuizCoreEvent, QuizSessionState, QuizWord, QueueState, WordId, WordProgress } from '../models/quizTypes'
import type { RandomPort } from '../ports/corePorts'

export interface V2QuizFeatureFlags {
  enableV2QuizCore: boolean
}

export const DEFAULT_V2_QUIZ_FEATURE_FLAGS: V2QuizFeatureFlags = {
  enableV2QuizCore: false,
}

export interface V2QuizDryRunOptions {
  enabled: boolean
  allowProductionWrites: boolean
}

export const DEFAULT_V2_QUIZ_DRY_RUN_OPTIONS: V2QuizDryRunOptions = {
  enabled: true,
  allowProductionWrites: false,
}

export interface V2QuizControllerRuntime {
  flags?: Partial<V2QuizFeatureFlags>
  dryRun?: Partial<V2QuizDryRunOptions>
  random: RandomPort
  diagnostics?: V2QuizDiagnosticsSink
  executors?: V2QuizCommandExecutors
}

export interface V2QuizControllerInput {
  words: Word[]
  settings: Settings
  request?: LegacyQuizRequest | null
  filter?: LegacyQuizFilter | null
  now: number
  fallbackDeckId?: string
  previousQueueState?: QueueState
  runtime: V2QuizControllerRuntime
}

export interface V2QuizDiagnosticsEntry {
  level: 'info' | 'warn'
  code: string
  message: string
  data?: Record<string, unknown>
}

export interface V2QuizDiagnosticsSink {
  log(entry: V2QuizDiagnosticsEntry): void
}

export interface V2QuizCommandExecutors {
  saveProgressPatch(command: Extract<CompatibilityCommand, { type: 'saveProgressPatch' }>): void | Promise<void>
  queueProgressSync(command: Extract<CompatibilityCommand, { type: 'queueProgressSync' }>): void | Promise<void>
  recordDailyAttempt(command: Extract<CompatibilityCommand, { type: 'recordDailyAttempt' }>): void | Promise<void>
  recordDailyQuizSession(command: Extract<CompatibilityCommand, { type: 'recordDailyQuizSession' }>): void | Promise<void>
}

export type V2QuizControllerStatus = 'v1-fallback' | 'v2-empty' | 'v2-ready'

export interface V2QuizController {
  status: V2QuizControllerStatus
  featureFlags: V2QuizFeatureFlags
  dryRun: V2QuizDryRunOptions
  wordsById: ReadonlyMap<WordId, QuizWord>
  progressByWordId: Record<WordId, WordProgress>
  queueState?: QueueState
  batch: QuizBatch | null
  session: QuizSessionState | null
  events: QuizCoreEvent[]
  commands: CompatibilityCommand[]
  diagnostics: V2QuizDiagnosticsEntry[]
  batchDiagnostics?: BatchBuildDiagnostics
}

export interface V2QuizControllerActionResult {
  controller: V2QuizController
  events: QuizCoreEvent[]
  commands: CompatibilityCommand[]
  executedCommandCount: number
}

function resolveFlags(flags?: Partial<V2QuizFeatureFlags>): V2QuizFeatureFlags {
  return { ...DEFAULT_V2_QUIZ_FEATURE_FLAGS, ...flags }
}

function resolveDryRun(options?: Partial<V2QuizDryRunOptions>): V2QuizDryRunOptions {
  return { ...DEFAULT_V2_QUIZ_DRY_RUN_OPTIONS, ...options }
}

function recordDiagnostic(controller: Pick<V2QuizController, 'diagnostics'>, sink: V2QuizDiagnosticsSink | undefined, entry: V2QuizDiagnosticsEntry): void {
  controller.diagnostics.push(entry)
  sink?.log(entry)
}

function buildWordsById(words: readonly QuizWord[]): ReadonlyMap<WordId, QuizWord> {
  return new Map(words.map((word) => [word.id, word]))
}

function appendEvents(controller: V2QuizController, events: readonly QuizCoreEvent[], diagnostics?: V2QuizDiagnosticsSink): V2QuizController {
  const commands = adaptQuizEventsToCompatibilityCommands(events, controller.wordsById)
  const next: V2QuizController = {
    ...controller,
    events: [...controller.events, ...events],
    commands: [...controller.commands, ...commands],
    diagnostics: [...controller.diagnostics],
  }
  if (events.length > 0 || commands.length > 0) {
    recordDiagnostic(next, diagnostics, {
      level: 'info',
      code: 'v2.quiz.eventsConverted',
      message: 'V2 quiz events converted to compatibility commands.',
      data: { eventCount: events.length, commandCount: commands.length },
    })
  }
  return next
}

async function executeCommands(commands: readonly CompatibilityCommand[], runtime: V2QuizControllerRuntime, dryRun: V2QuizDryRunOptions): Promise<number> {
  if (dryRun.enabled || !dryRun.allowProductionWrites) return 0
  if (!runtime.executors) return 0

  let executed = 0
  for (const command of commands) {
    if (command.type === 'saveProgressPatch') await runtime.executors.saveProgressPatch(command)
    if (command.type === 'queueProgressSync') await runtime.executors.queueProgressSync(command)
    if (command.type === 'recordDailyAttempt') await runtime.executors.recordDailyAttempt(command)
    if (command.type === 'recordDailyQuizSession') await runtime.executors.recordDailyQuizSession(command)
    executed += 1
  }
  return executed
}

export function createV2QuizController(input: V2QuizControllerInput): V2QuizController {
  const featureFlags = resolveFlags(input.runtime.flags)
  const dryRun = resolveDryRun(input.runtime.dryRun)
  const controllerBase: V2QuizController = {
    status: 'v1-fallback',
    featureFlags,
    dryRun,
    wordsById: new Map(),
    progressByWordId: {},
    batch: null,
    session: null,
    events: [],
    commands: [],
    diagnostics: [],
  }

  if (!featureFlags.enableV2QuizCore) {
    recordDiagnostic(controllerBase, input.runtime.diagnostics, {
      level: 'info',
      code: 'v2.quiz.disabled',
      message: 'V2 quiz core feature flag is disabled; preserving V1 behavior path.',
      data: { enableV2QuizCore: false },
    })
    return controllerBase
  }

  const fallbackDeckId = input.fallbackDeckId ?? input.settings.activeDeckId
  const quizWords = input.words.map((word) => adaptLegacyWordToQuizWord(word, fallbackDeckId))
  const progressByWordId = Object.fromEntries(input.words.map((word) => [word.id, adaptLegacyStatsToWordProgress(word, input.now)]))
  const request = adaptLegacyQuizRequestToBatchRequest({ request: input.request, filter: input.filter, settings: input.settings, now: input.now })
  const policies = adaptLegacySettingsToPolicies(input.settings)
  const batchResult = buildQuizBatch({ request, words: quizWords, progressByWordId, previousQueueState: input.previousQueueState, policy: policies.batch, queuePolicy: policies.queue, random: input.runtime.random })
  const withData: V2QuizController = {
    ...controllerBase,
    status: batchResult.batch ? 'v2-ready' : 'v2-empty',
    wordsById: buildWordsById(quizWords),
    progressByWordId,
    queueState: batchResult.nextQueueState,
    batch: batchResult.batch,
    batchDiagnostics: batchResult.diagnostics,
  }

  recordDiagnostic(withData, input.runtime.diagnostics, {
    level: 'info',
    code: 'v2.quiz.batchBuilt',
    message: 'V2 quiz controller built a dry integration batch from V1 data.',
    data: { selectedCount: batchResult.diagnostics.selectedCount, dryRun: dryRun.enabled, allowProductionWrites: dryRun.allowProductionWrites },
  })

  if (!batchResult.batch) return withData

  const sessionResult = createQuizSession({ batch: batchResult.batch, now: input.now })
  const withSession: V2QuizController = { ...withData, session: sessionResult.state }
  return appendEvents(withSession, sessionResult.events, input.runtime.diagnostics)
}

export async function dispatchV2QuizControllerAction(controller: V2QuizController, action: QuizAction, runtime: V2QuizControllerRuntime): Promise<V2QuizControllerActionResult> {
  if (controller.status !== 'v2-ready' || !controller.session) {
    return { controller, events: [], commands: [], executedCommandCount: 0 }
  }

  const policies = adaptLegacySettingsToPolicies({
    extensionEnabled: true,
    highlightEnabled: true,
    intervalMinutes: 3,
    quizEnabled: true,
    tabTriggerEnabled: true,
    tabTriggerCooldownMin: 1,
    popupCustomSoundEnabled: true,
    popupSoundType: 'notification',
    popupCustomSoundDataUrl: '',
    popupCustomSoundName: '',
    popupSoundVolume: 60,
    pronunciationVolume: 75,
    pronunciationLanguage: 'auto',
    minNewPerRound: 1,
    maxNewPerRound: 3,
    questionsPerSession: controller.batch?.request.batchSize ?? 1,
    freeWritingQuestionsPerSession: 1,
    sessionTimeLimitMin: 0,
    masteryStreakRequired: 3,
    masteryRateRequired: 80,
    masteryRecentCount: 10,
    defaultQuizMode: controller.batch?.request.mode === 'recall' ? 'vn-jp' : controller.batch?.request.mode === 'mixed' ? 'mixed' : controller.batch?.request.mode === 'freeWriting' ? 'free-writing' : 'jp-vn',
    answerInputType: 'multiple-choice',
    advanceSpeed: 'normal',
    dictEnabled: true,
    language: 'auto',
    theme: 'auto',
    zoom: 1,
    popupPosition: { x: -1, y: -1 },
    popupSize: { width: 400, height: 300 },
    autoQuizSelection: { wordGroups: [], kanjiGroups: [] },
    autoQuizLearningMode: 'review',
    autoQuizDeepEnabled: false,
    autoQuizDeepLimit: 0,
    autoQuizDeepCompletedNotified: false,
    activeDeckId: controller.batch?.request.deckId ?? 'default',
    updatedAt: 0,
  })
  const context: QuizEngineContext = { reviewPolicy: policies.review, memoryPolicy: policies.memory, queuePolicy: policies.queue }
  const result = dispatchQuizAction(controller.session, action, context)
  const withEvents = appendEvents({ ...controller, session: result.state }, result.events, runtime.diagnostics)
  const newCommands = withEvents.commands.slice(controller.commands.length)
  const executedCommandCount = await executeCommands(newCommands, runtime, withEvents.dryRun)

  if (newCommands.length > 0) {
    recordDiagnostic(withEvents, runtime.diagnostics, {
      level: 'info',
      code: withEvents.dryRun.enabled || !withEvents.dryRun.allowProductionWrites ? 'v2.quiz.dryRunCommandsSuppressed' : 'v2.quiz.commandsExecuted',
      message: withEvents.dryRun.enabled || !withEvents.dryRun.allowProductionWrites
        ? 'V2 compatibility commands were produced but production writes were suppressed.'
        : 'V2 compatibility commands were executed through guarded executors.',
      data: { commandCount: newCommands.length, executedCommandCount },
    })
  }

  return { controller: withEvents, events: result.events, commands: newCommands, executedCommandCount }
}

import type { LegacyQuizFilter, QuizRequest as LegacyQuizRequest } from '../../../shared/quizPool'
import type { Settings, Word } from '../../../shared/types'
import { createV2QuizController, type V2QuizController, type V2QuizDiagnosticsEntry } from './v2QuizController'
import type { RandomPort } from '../ports/corePorts'

export const INTERNAL_V2_QUIZ_CONFIG_KEY = '__vocabtapInternalV2Quiz'

export interface HiddenInternalV2QuizConfig {
  enabled: boolean
  dryRunOnly: true
  allowProductionWrites: false
  showDiagnosticsPanel: boolean
}

export interface HiddenInternalV2ConfigStatus {
  raw: unknown
  loaded: boolean
  source: 'local' | 'dev-build-auto-enable' | 'default'
  devBuildDetected: boolean
  manifestName?: string
}

export interface ResolveHiddenInternalV2QuizConfigInput {
  raw: unknown
  devBuildDetected?: boolean
  manifestName?: string
}

export interface ResolveHiddenInternalV2QuizConfigResult {
  config: HiddenInternalV2QuizConfig
  status: HiddenInternalV2ConfigStatus
}

export interface HiddenInternalV2ValidationInput {
  config: HiddenInternalV2QuizConfig
  configStatus?: HiddenInternalV2ConfigStatus
  words: Word[]
  settings: Settings
  request?: LegacyQuizRequest | null
  filter?: LegacyQuizFilter | null
  now: number
  random: RandomPort
  v1SessionWordIds?: string[]
}

export interface HiddenInternalV2Diagnostics {
  selectedWordIds: string[]
  itemRoles: Record<string, number>
  poolDistribution: Record<string, number>
  compatibilityCommands: Record<string, number>
  warnings: string[]
  fallbackReason: string | null
  overlapWithV1: number
  diagnostics: V2QuizDiagnosticsEntry[]
  config: HiddenInternalV2QuizConfig
  configLoaded: boolean
  storageSource: HiddenInternalV2ConfigStatus['source']
  rawConfig: unknown
  devBuildDetected: boolean
  manifestName?: string
}

export interface HiddenInternalV2ValidationResult {
  useV2: boolean
  controller: V2QuizController | null
  diagnostics: HiddenInternalV2Diagnostics
}

export const DEFAULT_HIDDEN_INTERNAL_V2_QUIZ_CONFIG: HiddenInternalV2QuizConfig = {
  enabled: false,
  dryRunOnly: true,
  allowProductionWrites: false,
  showDiagnosticsPanel: false,
}

function defaultStatus(raw: unknown = undefined): HiddenInternalV2ConfigStatus {
  return {
    raw,
    loaded: raw !== undefined,
    source: raw === undefined ? 'default' : 'local',
    devBuildDetected: false,
  }
}

function countBy(values: readonly string[]): Record<string, number> {
  return values.reduce<Record<string, number>>((acc, value) => {
    acc[value] = (acc[value] ?? 0) + 1
    return acc
  }, {})
}

function findDuplicates(values: readonly string[]): string[] {
  const seen = new Set<string>()
  const duplicates = new Set<string>()
  for (const value of values) {
    if (seen.has(value)) duplicates.add(value)
    seen.add(value)
  }
  return [...duplicates]
}

function emptyDiagnostics(fallbackReason: string | null, config = DEFAULT_HIDDEN_INTERNAL_V2_QUIZ_CONFIG, status = defaultStatus()): HiddenInternalV2Diagnostics {
  return {
    selectedWordIds: [],
    itemRoles: {},
    poolDistribution: {},
    compatibilityCommands: {},
    warnings: [],
    fallbackReason,
    overlapWithV1: 0,
    diagnostics: [],
    config,
    configLoaded: status.loaded,
    storageSource: status.source,
    rawConfig: status.raw,
    devBuildDetected: status.devBuildDetected,
    manifestName: status.manifestName,
  }
}

export function normalizeHiddenInternalV2QuizConfig(raw: unknown): HiddenInternalV2QuizConfig {
  if (!raw || typeof raw !== 'object') return DEFAULT_HIDDEN_INTERNAL_V2_QUIZ_CONFIG
  const candidate = raw as Partial<HiddenInternalV2QuizConfig>
  return {
    enabled: candidate.enabled === true,
    dryRunOnly: true,
    allowProductionWrites: false,
    showDiagnosticsPanel: candidate.showDiagnosticsPanel === true,
  }
}

export function resolveHiddenInternalV2QuizConfig(input: ResolveHiddenInternalV2QuizConfigInput): ResolveHiddenInternalV2QuizConfigResult {
  const loaded = input.raw !== undefined
  const normalized = normalizeHiddenInternalV2QuizConfig(input.raw)
  const devBuildDetected = input.devBuildDetected === true
  if (!loaded && devBuildDetected) {
    return {
      config: { ...normalized, enabled: true, showDiagnosticsPanel: true },
      status: {
        raw: input.raw,
        loaded: false,
        source: 'dev-build-auto-enable',
        devBuildDetected,
        manifestName: input.manifestName,
      },
    }
  }
  return {
    config: normalized,
    status: {
      raw: input.raw,
      loaded,
      source: loaded ? 'local' : 'default',
      devBuildDetected,
      manifestName: input.manifestName,
    },
  }
}

export function createFallbackHiddenInternalV2Result(fallbackReason: string, config = DEFAULT_HIDDEN_INTERNAL_V2_QUIZ_CONFIG, status = defaultStatus()): HiddenInternalV2ValidationResult {
  return { useV2: false, controller: null, diagnostics: emptyDiagnostics(fallbackReason, config, status) }
}

export function validateHiddenInternalV2Mode(input: HiddenInternalV2ValidationInput): HiddenInternalV2ValidationResult {
  const status = input.configStatus ?? defaultStatus()
  if (!input.config.enabled) return createFallbackHiddenInternalV2Result('hidden V2 flag is disabled', input.config, status)
  if (!input.config.dryRunOnly || input.config.allowProductionWrites) return createFallbackHiddenInternalV2Result('hidden V2 production writes are not allowed', input.config, status)

  const diagnostics: V2QuizDiagnosticsEntry[] = []
  try {
    const controller = createV2QuizController({
      words: input.words,
      settings: input.settings,
      request: input.request,
      filter: input.filter,
      now: input.now,
      runtime: {
        flags: { enableV2QuizCore: true },
        dryRun: { enabled: true, allowProductionWrites: false },
        random: input.random,
        diagnostics: { log: (entry) => diagnostics.push(entry) },
        executors: {
          saveProgressPatch: () => { throw new Error('hidden V2 attempted saveProgressPatch') },
          queueProgressSync: () => { throw new Error('hidden V2 attempted queueProgressSync') },
          recordDailyAttempt: () => { throw new Error('hidden V2 attempted recordDailyAttempt') },
          recordDailyQuizSession: () => { throw new Error('hidden V2 attempted recordDailyQuizSession') },
        },
      },
    })

    if (!controller.batch || controller.status !== 'v2-ready') return createFallbackHiddenInternalV2Result('V2 batch was not created', input.config, status)

    const selectedWordIds = controller.batch.items.map((item) => item.wordId)
    const duplicateIds = findDuplicates(selectedWordIds)
    if (duplicateIds.length > 0) return createFallbackHiddenInternalV2Result(`V2 duplicate wordId detected: ${duplicateIds.join(', ')}`, input.config, status)

    const v1Ids = new Set(input.v1SessionWordIds ?? [])
    const overlapWithV1 = selectedWordIds.filter((id) => v1Ids.has(id)).length
    const commandTypes = countBy(controller.commands.map((command) => command.type))
    const warnings: string[] = []
    if (controller.commands.length > 0) warnings.push('V2 produced compatibility commands; hidden mode suppressed all production writes.')
    if ((input.v1SessionWordIds?.length ?? 0) > 0 && overlapWithV1 === 0) warnings.push('V2 live-read-only batch has zero overlap with current V1 UI session.')

    return {
      useV2: true,
      controller,
      diagnostics: {
        selectedWordIds,
        itemRoles: countBy(controller.batch.items.map((item) => item.role)),
        poolDistribution: countBy(controller.batch.items.map((item) => item.progressBefore.pool)),
        compatibilityCommands: commandTypes,
        warnings,
        fallbackReason: null,
        overlapWithV1,
        diagnostics,
        config: input.config,
        configLoaded: status.loaded,
        storageSource: status.source,
        rawConfig: status.raw,
        devBuildDetected: status.devBuildDetected,
        manifestName: status.manifestName,
      },
    }
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error)
    return createFallbackHiddenInternalV2Result(`V2 validation failed: ${message}`, input.config, status)
  }
}

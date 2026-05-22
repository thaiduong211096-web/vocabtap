import { DEFAULT_SETTINGS, defaultStats, type Settings, type Word } from '../../../shared/types'
import { INTERNAL_V2_QUIZ_CONFIG_KEY, normalizeHiddenInternalV2QuizConfig, resolveHiddenInternalV2QuizConfig, validateHiddenInternalV2Mode } from '../controllers/hiddenInternalV2Mode'
import { deterministicRandom, NOW } from './fixtures'

function test(name: string, fn: () => void): void {
  try {
    fn()
    console.log(`✓ ${name}`)
  } catch (error) {
    console.error(`✗ ${name}`)
    throw error
  }
}

function assert(condition: unknown, message: string): asserts condition {
  if (!condition) throw new Error(message)
}

function makeSettings(overrides: Partial<Settings> = {}): Settings {
  return { ...DEFAULT_SETTINGS, questionsPerSession: 4, minNewPerRound: 2, activeDeckId: 'default', ...overrides }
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
    stats: { ...defaultStats(), schedulerPool: 'learningPool', memoryStage: 'learning', repetitions: 1, nextReviewAt: 0 },
    ...overrides,
  }
}

function makeWords(count: number): Word[] {
  return Array.from({ length: count }, (_, index) => makeLegacyWord(`w${index + 1}`))
}

test('hidden internal V2 config is default false and local-only key is explicit', () => {
  assert(INTERNAL_V2_QUIZ_CONFIG_KEY === '__vocabtapInternalV2Quiz', 'internal config key should remain explicit and hidden')
  const config = normalizeHiddenInternalV2QuizConfig(undefined)
  assert(config.enabled === false, 'hidden V2 should default disabled')
  assert(config.dryRunOnly === true, 'hidden V2 should default dry-run only')
  assert(config.allowProductionWrites === false, 'hidden V2 should default production writes disabled')
})

test('resolver reports local storage source when config is loaded', () => {
  const resolved = resolveHiddenInternalV2QuizConfig({ raw: { enabled: true, showDiagnosticsPanel: true }, manifestName: 'VocabTap' })
  assert(resolved.config.enabled === true, 'loaded config should enable hidden V2')
  assert(resolved.status.loaded === true, 'loaded config should be reported')
  assert(resolved.status.source === 'local', 'loaded config should report local storage source')
})

test('DEV build auto-enables diagnostics when no local config exists', () => {
  const resolved = resolveHiddenInternalV2QuizConfig({ raw: undefined, devBuildDetected: true, manifestName: 'VocabTap DEV — Internal V2' })
  assert(resolved.config.enabled === true, 'DEV build should auto-enable hidden V2 diagnostics')
  assert(resolved.config.showDiagnosticsPanel === true, 'DEV build should show diagnostics')
  assert(resolved.config.allowProductionWrites === false, 'DEV build must still block production writes')
  assert(resolved.status.source === 'dev-build-auto-enable', 'DEV fallback source should be explicit')
})

test('flag off preserves V1 path', () => {
  const result = validateHiddenInternalV2Mode({
    config: normalizeHiddenInternalV2QuizConfig({ enabled: false }),
    configStatus: resolveHiddenInternalV2QuizConfig({ raw: { enabled: false } }).status,
    words: makeWords(6),
    settings: makeSettings(),
    now: NOW,
    random: deterministicRandom,
    v1SessionWordIds: ['w1', 'w2'],
  })

  assert(result.useV2 === false, 'flag off should not use V2')
  assert(result.controller === null, 'flag off should not keep a V2 controller')
  assert(result.diagnostics.fallbackReason === 'hidden V2 flag is disabled', 'flag off should report V1 fallback reason')
  assert(result.diagnostics.configLoaded === true, 'diagnostics should expose loaded config status')
  assert(result.diagnostics.storageSource === 'local', 'diagnostics should expose config source')
})

test('flag on uses V2 dry-run path', () => {
  const result = validateHiddenInternalV2Mode({
    config: normalizeHiddenInternalV2QuizConfig({ enabled: true, showDiagnosticsPanel: true }),
    words: makeWords(6),
    settings: makeSettings(),
    now: NOW,
    random: deterministicRandom,
    v1SessionWordIds: ['w1', 'w2', 'w3'],
  })

  assert(result.useV2 === true, 'flag on should validate V2 path')
  assert(result.controller?.dryRun.enabled === true, 'hidden V2 should use dry-run controller')
  assert(result.controller?.dryRun.allowProductionWrites === false, 'hidden V2 should keep writes disabled')
  assert(result.diagnostics.selectedWordIds.length > 0, 'hidden V2 diagnostics should include selected IDs')
  assert(Object.keys(result.diagnostics.poolDistribution).length > 0, 'hidden V2 diagnostics should include pool distribution')
})

test('V2 failure falls back to V1', () => {
  const result = validateHiddenInternalV2Mode({
    config: normalizeHiddenInternalV2QuizConfig({ enabled: true }),
    words: [],
    settings: makeSettings(),
    now: NOW,
    random: deterministicRandom,
  })

  assert(result.useV2 === false, 'empty V2 batch should not use V2')
  assert(result.diagnostics.fallbackReason === 'V2 batch was not created', 'V2 failure should provide fallback reason')
})

test('no production writes in hidden mode', () => {
  const config = normalizeHiddenInternalV2QuizConfig({ enabled: true, allowProductionWrites: true })
  const result = validateHiddenInternalV2Mode({
    config,
    words: makeWords(6),
    settings: makeSettings(),
    now: NOW,
    random: deterministicRandom,
  })

  assert(config.allowProductionWrites === false, 'config normalization must force production writes off')
  assert(result.useV2 === true, 'normalized safe config should still allow dry-run V2 validation')
  assert(result.controller?.commands.length === 0, 'initial hidden validation should not execute or require production write commands')
})

test('duplicate detection triggers fallback when controller returns duplicate items', () => {
  const result = validateHiddenInternalV2Mode({
    config: normalizeHiddenInternalV2QuizConfig({ enabled: true }),
    words: [makeLegacyWord('dupe'), makeLegacyWord('dupe')],
    settings: makeSettings({ questionsPerSession: 2, minNewPerRound: 2 }),
    now: NOW,
    random: deterministicRandom,
  })

  if (result.useV2) {
    const ids = result.diagnostics.selectedWordIds
    assert(new Set(ids).size === ids.length, 'hidden V2 may only proceed when duplicate IDs are absent')
  } else {
    assert(result.diagnostics.fallbackReason !== null, 'duplicate failure should explain fallback')
  }
})

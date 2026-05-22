import { Word, Settings, DEFAULT_SETTINGS, DEFAULT_DECK_ID, defaultStats, type PronunciationLanguage, type Deck, type LanguageCode } from './types'
import type { QuizRequest } from './quizPool'
import { normalizeQuizSelection } from './quizPool'
import { migrateWordsForScheduler } from './rotatingScheduler'

export enum StorageKey {
  Words = 'words',
  Settings = 'settings',
  Decks = 'decks',
  AutoQuizCycleIndex = 'autoQuizCycleIndex',
  WordProgressPatches = 'wordProgressPatches',
}

export enum SessionKey {
  QuizWindowId = 'quizWindowId',
  QuizRequest = 'quizRequest',
}

const PRONUNCIATION_LANGUAGES: PronunciationLanguage[] = ['auto', 'ja-JP', 'en-US', 'vi-VN', 'ko-KR', 'zh-CN', 'fr-FR', 'de-DE', 'es-ES', 'it-IT']

function sanitizeSettings(settings?: Partial<Settings>): Settings {
  const merged = { ...DEFAULT_SETTINGS, ...(settings ?? {}) }
  return {
    ...merged,
    intervalMinutes: Math.max(1, Math.floor(merged.intervalMinutes || DEFAULT_SETTINGS.intervalMinutes)),
    tabTriggerCooldownMin: Math.max(1, Math.floor(merged.tabTriggerCooldownMin || DEFAULT_SETTINGS.tabTriggerCooldownMin)),
    popupCustomSoundEnabled: typeof merged.popupCustomSoundEnabled === 'boolean'
      ? merged.popupCustomSoundEnabled
      : DEFAULT_SETTINGS.popupCustomSoundEnabled,
    popupSoundType: merged.popupSoundType === 'default' || merged.popupSoundType === 'notification' || merged.popupSoundType === 'custom'
      ? merged.popupSoundType
      : DEFAULT_SETTINGS.popupSoundType,
    popupCustomSoundDataUrl: typeof merged.popupCustomSoundDataUrl === 'string'
      ? merged.popupCustomSoundDataUrl
      : DEFAULT_SETTINGS.popupCustomSoundDataUrl,
    popupCustomSoundName: typeof merged.popupCustomSoundName === 'string'
      ? merged.popupCustomSoundName
      : DEFAULT_SETTINGS.popupCustomSoundName,
    popupSoundVolume: Math.max(0, Math.min(100, Math.floor(
      typeof merged.popupSoundVolume === 'number'
        ? merged.popupSoundVolume
        : DEFAULT_SETTINGS.popupSoundVolume,
    ))),
    pronunciationVolume: Math.max(0, Math.min(100, Math.floor(
      typeof merged.pronunciationVolume === 'number'
        ? merged.pronunciationVolume
        : DEFAULT_SETTINGS.pronunciationVolume,
    ))),
    pronunciationLanguage: PRONUNCIATION_LANGUAGES.includes(merged.pronunciationLanguage)
      ? merged.pronunciationLanguage
      : DEFAULT_SETTINGS.pronunciationLanguage,
    minNewPerRound: Math.max(0, Math.min(3, Math.floor(
      typeof merged.minNewPerRound === 'number'
        ? merged.minNewPerRound
        : DEFAULT_SETTINGS.minNewPerRound,
    ))),
    // Phase 3: maxNewPerRound is the adaptive upper bound. Clamped to
    // [minNewPerRound, 5] so the scheduler can never exceed 5 fresh
    // admissions per round, and so a misconfigured value (max < min)
    // cannot make the round drop below the user's minimum.
    maxNewPerRound: (() => {
      const min = Math.max(0, Math.min(3, Math.floor(
        typeof merged.minNewPerRound === 'number'
          ? merged.minNewPerRound
          : DEFAULT_SETTINGS.minNewPerRound,
      )))
      const raw = typeof merged.maxNewPerRound === 'number'
        ? merged.maxNewPerRound
        : DEFAULT_SETTINGS.maxNewPerRound
      return Math.max(min, Math.min(5, Math.floor(raw)))
    })(),
    autoQuizSelection: normalizeQuizSelection(merged.autoQuizSelection),
    autoQuizLearningMode: merged.autoQuizLearningMode === 'learn' ? 'learn' : 'review',
    autoQuizDeepEnabled: typeof merged.autoQuizDeepEnabled === 'boolean'
      ? merged.autoQuizDeepEnabled
      : DEFAULT_SETTINGS.autoQuizDeepEnabled,
    autoQuizDeepLimit: Math.max(0, Math.min(10000, Math.floor(
      typeof merged.autoQuizDeepLimit === 'number'
        ? merged.autoQuizDeepLimit
        : DEFAULT_SETTINGS.autoQuizDeepLimit,
    ))),
    autoQuizDeepCompletedNotified: typeof merged.autoQuizDeepCompletedNotified === 'boolean'
      ? merged.autoQuizDeepCompletedNotified
      : DEFAULT_SETTINGS.autoQuizDeepCompletedNotified,
    activeDeckId: typeof merged.activeDeckId === 'string' && merged.activeDeckId.length > 0
      ? merged.activeDeckId
      : DEFAULT_DECK_ID,
    updatedAt: typeof merged.updatedAt === 'number' && Number.isFinite(merged.updatedAt) ? merged.updatedAt : 0,
  }
}

// ---------- Decks ----------

function buildDefaultDeck(settings: Settings): Deck {
  const targetLang: LanguageCode = settings.language === 'en' ? 'en' : 'vi'
  const now = Date.now()
  return {
    id: DEFAULT_DECK_ID,
    name: 'Japanese',
    sourceLang: 'ja',
    targetLang,
    dictionaryPackIds: [],
    createdAt: now,
    updatedAt: now,
  }
}

export async function getDecks(): Promise<Deck[]> {
  const result = await chrome.storage.local.get([StorageKey.Decks, StorageKey.Settings])
  const decks = (result[StorageKey.Decks] as Deck[] | undefined) ?? []
  if (decks.length === 0) {
    const settings = sanitizeSettings(result[StorageKey.Settings] as Partial<Settings> | undefined)
    const defaultDeck = buildDefaultDeck(settings)
    await chrome.storage.local.set({ [StorageKey.Decks]: [defaultDeck] })
    return [defaultDeck]
  }
  return decks
}

export async function setDecks(decks: Deck[]): Promise<void> {
  await chrome.storage.local.set({ [StorageKey.Decks]: decks })
}

export async function getActiveDeck(): Promise<Deck> {
  const [settings, decks] = await Promise.all([getSettings(), getDecks()])
  return decks.find(d => d.id === settings.activeDeckId) ?? decks[0]
}

// ---------- Words ----------

function migrateWordsDeckId(words: Word[], activeDeckId: string): { words: Word[]; changed: boolean } {
  let changed = false
  const migrated = words.map(w => {
    if (w.deckId) return w
    changed = true
    return { ...w, deckId: activeDeckId, sourceLang: 'ja' as LanguageCode }
  })
  return { words: migrated, changed }
}

function isWordValid(w: unknown): w is Word {
  if (!w || typeof w !== 'object') return false
  const word = w as Record<string, unknown>
  return typeof word.word === 'string' && word.word.trim() !== ''
    && typeof word.id === 'string' && word.id.trim() !== ''
    && word.tags != null && typeof word.tags === 'object'
    && word.stats != null && typeof word.stats === 'object'
    && typeof (word.stats as Record<string, unknown>).correctCount === 'number'
    && Array.isArray((word.stats as Record<string, unknown>).recentHistory)
}

function sanitizeWordStats(stats?: Partial<Word['stats']>): Word['stats'] {
  const merged = {
    ...defaultStats(),
    ...(stats ?? {}),
    recentHistory: Array.isArray(stats?.recentHistory) ? stats.recentHistory : [],
    rawAnswerHistory: Array.isArray(stats?.rawAnswerHistory) ? stats.rawAnswerHistory.slice(-50) : [],
    rawWrongCount: Math.max(0, Math.floor(stats?.rawWrongCount ?? 0)),
    overriddenWrongToCorrectCount: Math.max(0, Math.floor(stats?.overriddenWrongToCorrectCount ?? 0)),
    recentReviewRtHistory: Array.isArray(stats?.recentReviewRtHistory) ? stats.recentReviewRtHistory : [],
  }

  if (merged.autoLearnType === 'new') {
    merged.autoLearnProgress = Math.max(0, Math.min(5, Math.floor(merged.autoLearnProgress ?? 0)))
    merged.autoLearnTarget = 5
    merged.schedulerPool = 'learningPool'
  } else if (merged.autoLearnType === 'relearn') {
    merged.autoLearnProgress = Math.max(0, Math.min(3, Math.floor(merged.autoLearnProgress ?? 0)))
    merged.autoLearnTarget = 3
    merged.schedulerPool = 'relearnPool'
  } else {
    merged.autoLearnType = undefined
    merged.autoLearnProgress = 0
    merged.autoLearnTarget = undefined
  }

  merged.autoDeepQuotaCounted = merged.autoDeepQuotaCounted === true
  merged.autoLearnStartedAt = typeof merged.autoLearnStartedAt === 'number' && Number.isFinite(merged.autoLearnStartedAt)
    ? merged.autoLearnStartedAt
    : 0

  return merged
}

function repairWord(word: Partial<Word>, activeDeckId: string): Word {
  const now = Date.now()
  const text = typeof word.word === 'string' ? word.word.trim() : ''
  return {
    id: typeof word.id === 'string' && word.id.trim() ? word.id : `${text}-${now}`,
    word: text,
    reading: typeof word.reading === 'string' ? word.reading : '',
    definition: typeof word.definition === 'string' ? word.definition : '',
    notes: typeof word.notes === 'string' ? word.notes : '',
    context: typeof word.context === 'string' ? word.context : '',
    sourceUrl: typeof word.sourceUrl === 'string' ? word.sourceUrl : '',
    tags: { ...(word.tags ?? {}) },
    deckId: typeof word.deckId === 'string' && word.deckId ? word.deckId : activeDeckId,
    sourceLang: word.sourceLang,
    targetLang: word.targetLang,
    createdAt: typeof word.createdAt === 'number' && Number.isFinite(word.createdAt) ? word.createdAt : now,
    stats: sanitizeWordStats(word.stats),
  }
}

function sanitizeWords(words: unknown, activeDeckId: string): { words: Word[]; changed: boolean } {
  if (!Array.isArray(words)) return { words: [], changed: true }
  let changed = false
  const next: Word[] = []
  for (const raw of words) {
    if (isWordValid(raw)) {
      next.push(repairWord(raw, activeDeckId))
      if (JSON.stringify(raw.stats) !== JSON.stringify(next[next.length - 1].stats)) changed = true
    } else {
      const text = typeof (raw as Record<string, unknown>)?.word === 'string'
        ? ((raw as Record<string, unknown>).word as string).trim() : ''
      if (!text) { changed = true; continue }
      next.push(repairWord(raw as Partial<Word>, activeDeckId))
      changed = true
    }
  }
  if (next.length !== words.length) changed = true
  return { words: next, changed }
}

type StoredWordProgressPatch = {
  stats: Word['stats']
  updatedAt: number
}

type WordProgressPatchMap = Record<string, StoredWordProgressPatch>

let wordProgressPatchWriteQueue: Promise<void> = Promise.resolve()
let wordWriteQueue: Promise<void> = Promise.resolve()

function enqueueWordWrite<T>(operation: () => Promise<T>): Promise<T> {
  const run = wordWriteQueue.catch(() => undefined).then(operation)
  wordWriteQueue = run.then(() => undefined, () => undefined)
  return run
}

function sanitizeWordProgressPatches(raw: unknown): WordProgressPatchMap {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return {}
  const patches: WordProgressPatchMap = {}
  for (const [id, value] of Object.entries(raw as Record<string, unknown>)) {
    if (!id || !value || typeof value !== 'object' || Array.isArray(value)) continue
    const patch = value as Partial<StoredWordProgressPatch>
    if (!patch.stats || typeof patch.stats !== 'object' || Array.isArray(patch.stats)) continue
    const updatedAt = typeof patch.updatedAt === 'number' && Number.isFinite(patch.updatedAt)
      ? patch.updatedAt
      : Date.now()
    patches[id] = {
      stats: sanitizeWordStats(patch.stats),
      updatedAt,
    }
  }
  return patches
}

function applyWordProgressPatches(words: Word[], patches: WordProgressPatchMap): { words: Word[]; changed: boolean } {
  const entries = Object.entries(patches)
  if (entries.length === 0) return { words, changed: false }
  const indexById = new Map<string, number>()
  words.forEach((word, index) => indexById.set(word.id, index))
  let changed = false
  let next = words
  for (const [id, patch] of entries) {
    const index = indexById.get(id)
    if (index === undefined) continue
    const current = next[index]
    const patchAt = Math.max(patch.updatedAt, patch.stats.lastReviewedAt ?? 0, patch.stats.lastPoolTransitionAt ?? 0)
    const currentAt = Math.max(current.stats.lastReviewedAt ?? 0, current.stats.lastPoolTransitionAt ?? 0)
    if (patchAt < currentAt) continue
    if (!changed) next = words.slice()
    next[index] = {
      ...current,
      stats: {
        ...current.stats,
        ...patch.stats,
      },
    }
    changed = true
  }
  return { words: next, changed }
}

export async function getWords(): Promise<Word[]> {
  const result = await chrome.storage.local.get([StorageKey.Words, StorageKey.Settings, StorageKey.WordProgressPatches])
  let words = (result[StorageKey.Words] as Word[] | undefined) ?? []
  const storedSettings = result[StorageKey.Settings] as Partial<Settings> | undefined
  const settings = sanitizeSettings(storedSettings)
  const sanitized = sanitizeWords(words, settings.activeDeckId || DEFAULT_DECK_ID)
  words = sanitized.words

  const progressPatches = sanitizeWordProgressPatches(result[StorageKey.WordProgressPatches])
  const patched = applyWordProgressPatches(words, progressPatches)
  words = patched.words

  const deckMigrated = migrateWordsDeckId(words, settings.activeDeckId || DEFAULT_DECK_ID)
  if (deckMigrated.changed) {
    words = deckMigrated.words
  }

  const migrated = migrateWordsForScheduler(words, settings)
  if (sanitized.changed || deckMigrated.changed || migrated.changed) {
    await chrome.storage.local.set({ [StorageKey.Words]: migrated.changed ? migrated.words : words })
    if (Object.keys(progressPatches).length > 0) {
      await chrome.storage.local.remove(StorageKey.WordProgressPatches)
    }
  }
  return migrated.changed ? migrated.words : words
}

export async function getWordsForActiveDeck(): Promise<Word[]> {
  const [words, settings] = await Promise.all([getWords(), getSettings()])
  const deckId = settings.activeDeckId || DEFAULT_DECK_ID
  return words.filter(w => !w.deckId || w.deckId === deckId)
}

async function setWordsUnlocked(words: Word[]): Promise<void> {
  const settings = await getSettings()
  const sanitized = sanitizeWords(words, settings.activeDeckId || DEFAULT_DECK_ID)
  await chrome.storage.local.set({ [StorageKey.Words]: sanitized.words })
  await chrome.storage.local.remove(StorageKey.WordProgressPatches)
}

export async function setWords(words: Word[]): Promise<void> {
  await enqueueWordWrite(() => setWordsUnlocked(words))
}

export async function saveWordProgressPatches(words: Word[]): Promise<void> {
  const validWords = words.filter((word) => word.id && word.word?.trim())
  if (validWords.length === 0) return
  const now = Date.now()
  wordProgressPatchWriteQueue = wordProgressPatchWriteQueue.catch(() => undefined).then(async () => {
    const result = await chrome.storage.local.get(StorageKey.WordProgressPatches)
    const patches = sanitizeWordProgressPatches(result[StorageKey.WordProgressPatches])
    for (const word of validWords) {
      patches[word.id] = {
        stats: {
          ...defaultStats(),
          ...word.stats,
          recentHistory: Array.isArray(word.stats.recentHistory) ? word.stats.recentHistory : [],
          rawAnswerHistory: Array.isArray(word.stats.rawAnswerHistory) ? word.stats.rawAnswerHistory.slice(-50) : [],
          recentReviewRtHistory: Array.isArray(word.stats.recentReviewRtHistory) ? word.stats.recentReviewRtHistory : [],
        },
        updatedAt: now,
      }
    }
    await chrome.storage.local.set({ [StorageKey.WordProgressPatches]: patches })
  })
  return wordProgressPatchWriteQueue
}

export async function flushWordProgressPatchesToWords(): Promise<void> {
  await wordProgressPatchWriteQueue.catch(() => undefined)
  const result = await chrome.storage.local.get([StorageKey.Words, StorageKey.Settings, StorageKey.WordProgressPatches])
  const progressPatches = sanitizeWordProgressPatches(result[StorageKey.WordProgressPatches])
  if (Object.keys(progressPatches).length === 0) return
  const storedSettings = result[StorageKey.Settings] as Partial<Settings> | undefined
  const settings = sanitizeSettings(storedSettings)
  const sanitized = sanitizeWords(result[StorageKey.Words], settings.activeDeckId || DEFAULT_DECK_ID)
  const patched = applyWordProgressPatches(sanitized.words, progressPatches)
  // Phase 0 telemetry breadcrumb. Fires at most a few times per quiz
  // session (on 45s debounce, on session-done, on beforeunload). Routed
  // through console.debug so it stays out of the default DevTools view
  // unless the "Verbose" log level is enabled.
  const patchIds = Object.keys(progressPatches)
  console.debug('[VocabTap:storage] flushWordProgressPatchesToWords', {
    patchedCount: patchIds.length,
    wordIds: patchIds.slice(0, 10),
    truncated: patchIds.length > 10,
  })
  await chrome.storage.local.set({ [StorageKey.Words]: patched.words })
  await chrome.storage.local.remove(StorageKey.WordProgressPatches)
}

export async function addWord(word: Word): Promise<void> {
  if (!word.word?.trim()) return
  await enqueueWordWrite(async () => {
    const words = await getWords()
    if (!words.some((w) => w.id === word.id)) {
      const now = Date.now()
      words.push({
        ...word,
        updatedAt: Math.max(word.updatedAt ?? 0, word.createdAt ?? 0, now),
        syncSchemaVersion: word.syncSchemaVersion ?? 3,
      })
      await setWordsUnlocked(words)
    }
  })
}

export async function updateWord(updated: Word): Promise<void> {
  if (!updated.word?.trim()) return
  await enqueueWordWrite(async () => {
    const words = await getWords()
    const idx = words.findIndex((w) => w.id === updated.id)
    if (idx !== -1) {
      words[idx] = {
        ...updated,
        updatedAt: Math.max(updated.updatedAt ?? 0, Date.now()),
        syncSchemaVersion: updated.syncSchemaVersion ?? 3,
      }
      await setWordsUnlocked(words)
    }
  })
}

export async function deleteWord(id: string): Promise<void> {
  await enqueueWordWrite(async () => {
    const words = await getWords()
    await setWordsUnlocked(words.filter((w) => w.id !== id))
  })
}

// ---------- Settings ----------

export async function getSettings(): Promise<Settings> {
  const result = await chrome.storage.local.get(StorageKey.Settings)
  const stored = result[StorageKey.Settings] as Partial<Settings> | undefined
  return sanitizeSettings(stored)
}

export async function setSettings(settings: Settings): Promise<void> {
  await chrome.storage.local.set({ [StorageKey.Settings]: sanitizeSettings(settings) })
}

// Read the latest stored settings before applying a patch to avoid stale overwrites.
export async function updateSettings(patch: Partial<Settings>): Promise<Settings> {
  const current = await getSettings()
  const next = sanitizeSettings({
    ...current,
    ...patch,
    updatedAt: Date.now(),
  })
  await chrome.storage.local.set({ [StorageKey.Settings]: next })
  return next
}

export async function getAutoQuizCycleIndex(): Promise<number> {
  const result = await chrome.storage.local.get(StorageKey.AutoQuizCycleIndex)
  const value = result[StorageKey.AutoQuizCycleIndex] as number | undefined
  if (typeof value !== 'number' || Number.isNaN(value)) return 0
  return ((Math.floor(value) % 10) + 10) % 10
}

export async function setAutoQuizCycleIndex(index: number): Promise<void> {
  const normalized = ((Math.floor(index) % 10) + 10) % 10
  await chrome.storage.local.set({ [StorageKey.AutoQuizCycleIndex]: normalized })
}

// ---------- Quiz window (session — survives SW restart, clears on browser close) ----------

export async function getQuizWindowId(): Promise<number | null> {
  const result = await chrome.storage.session.get(SessionKey.QuizWindowId)
  const val = result[SessionKey.QuizWindowId] as number | undefined
  return val ?? null
}

export async function setQuizWindowId(id: number | null): Promise<void> {
  if (id === null) {
    await chrome.storage.session.remove(SessionKey.QuizWindowId)
  } else {
    await chrome.storage.session.set({ [SessionKey.QuizWindowId]: id })
  }
}

export async function getQuizRequest(): Promise<QuizRequest | null> {
  const result = await chrome.storage.session.get(SessionKey.QuizRequest)
  const value = result[SessionKey.QuizRequest] as QuizRequest | undefined
  return value ?? null
}

export async function setQuizRequest(request: QuizRequest | null): Promise<void> {
  if (request === null) {
    await chrome.storage.session.remove(SessionKey.QuizRequest)
  } else {
    await chrome.storage.session.set({ [SessionKey.QuizRequest]: request })
  }
}

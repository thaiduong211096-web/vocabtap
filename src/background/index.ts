import { lookup, type LookupResultData } from '../shared/dictionary'
import {
  getAutoQuizCycleIndex,
  getWords,
  getWordsForActiveDeck,
  getSettings,
  getDecks,
  setAutoQuizCycleIndex,
  setSettings,
  getQuizWindowId,
  setQuizRequest,
  setQuizWindowId,
  updateSettings,
} from '../shared/storage'
import { buildQuizPool, countReviewableWords, normalizeQuizSelection, type QuizRequest } from '../shared/quizPool'
import {
  checkRestoreSuggestion,
  downloadDictionary,
  flushPendingCounterBuffer,
  flushPendingWordProgressSync,
  initSync,
  onSyncStatusChanged,
  pushDecks,
  pushSettings,
  queueVocabularyDelta,
  signInWithGoogle,
  syncIfSignedIn,
  updateWordProgressInCloud,
} from '../shared/sync'
import { getDictCount } from '../shared/db'
import { DEFAULT_SETTINGS, type LanguageCode, type Word } from '../shared/types'
import { ensureFirstSeenAt } from '../shared/engagement'

// ---------- Install ----------

let initialDictionaryDownloadPromise: Promise<void> | null = null
let cloudSyncInProgress = false
const CAPTURE_CONTEXT_MENU_ID = 'add-to-quizzz'
const GUIDE_OPENED_STORAGE_KEY = 'guideOpenedOnFirstRun'

async function syncContextMenuState(enabled: boolean) {
  try {
    await chrome.contextMenus.update(CAPTURE_CONTEXT_MENU_ID, { enabled })
  } catch {
    // Context menu creation is managed on install; ignore if Chrome has not restored it yet.
  }
}

async function hasEligibleAutoQuizContext(): Promise<boolean> {
  try {
    const windows = await chrome.windows.getAll({ populate: true, windowTypes: ['normal'] })
    return windows.some((win) =>
      win.type === 'normal' && (
        (win.tabs ?? []).length === 0 ||
        (win.tabs ?? []).some((tab) => typeof tab.url !== 'string' || !tab.url.startsWith(chrome.runtime.getURL('')))
      ),
    )
  } catch {
    return true
  }
}

async function ensureDictionaryDownloaded(force = false) {
  if (initialDictionaryDownloadPromise) return initialDictionaryDownloadPromise

  initialDictionaryDownloadPromise = (async () => {
    const dictCount = await getDictCount()
    if (!force && dictCount > 0) return
    await downloadDictionary(() => {})
    console.log('[VocabTap] Dictionary download completed')
  })().catch((error) => {
    console.error('[VocabTap] Failed to auto-download dictionary', error)
    throw error
  }).finally(() => {
    initialDictionaryDownloadPromise = null
  })

  return initialDictionaryDownloadPromise
}

async function openGuidePageOnFirstRun() {
  try {
    await chrome.tabs.create({
      url: chrome.runtime.getURL('src/options/index.html') + '?tab=guide',
    })
    await chrome.storage.local.set({ [GUIDE_OPENED_STORAGE_KEY]: true })
  } catch (error) {
    console.error('[VocabTap] Failed to open guide page after install', error)
  }
}


chrome.runtime.onInstalled.addListener(async (details) => {
  chrome.contextMenus.create({
    id: CAPTURE_CONTEXT_MENU_ID,
    title: 'Thêm vào VocabTap',
    contexts: ['selection'],
  })
  console.log('[VocabTap] Extension installed')
  if (details.reason === 'install') {
    void openGuidePageOnFirstRun()
    await ensureFirstSeenAt()
    await setSettings({ ...DEFAULT_SETTINGS, updatedAt: Date.now() })

    try {
      await ensureDictionaryDownloaded(true)
    } catch (error) {
      console.error('[VocabTap] Failed to auto-download dictionary on install', error)
    }
  }

  await syncContextMenuState(true)
  await setupAlarm(true)
  await setupCloudSyncAlarm(false)
  await setupCounterFlushAlarm(false)
})

void ensureFirstSeenAt()

chrome.runtime.onStartup.addListener(() => {
  void getSettings().then((settings) => syncContextMenuState(settings.extensionEnabled))
  void ensureFirstSeenAt()
  // Restart the auto-quiz countdown from a full interval whenever the browser
  // (and therefore this service worker) wakes up — users expect a predictable
  // wait after opening Chrome instead of inheriting a stale alarm schedule.
  void setupAlarm(true)
  void setupCloudSyncAlarm(false)
  void setupCounterFlushAlarm(false)
  void ensureDictionaryDownloaded()
})

initSync()
let cloudSyncBootstrapped = false
onSyncStatusChanged((status) => {
  void setupCloudSyncAlarm(!!status.uid)
  void setupCounterFlushAlarm(!!status.uid)
  // First time we observe a signed-in user during this service worker's
  // lifetime, kick off an immediate sync so newly opened tabs show fresh
  // data without waiting for the 5-minute periodic alarm.
  if (status.uid && !cloudSyncBootstrapped) {
    cloudSyncBootstrapped = true
    void (async () => {
      if (cloudSyncInProgress) return
      cloudSyncInProgress = true
      try {
        await syncIfSignedIn()
      } catch (error) {
        console.error('[VocabTap] Initial sync after sign-in detection failed', error)
      } finally {
        cloudSyncInProgress = false
      }
      // After the initial push-only sync, probe whether the cloud already
      // has data. If yes and local is empty, the SyncPanel will surface an
      // inline "Restore from cloud?" banner so the user knows the next step.
      try {
        await checkRestoreSuggestion()
      } catch (error) {
        console.warn('[VocabTap] checkRestoreSuggestion failed', error)
      }
    })()
  } else if (!status.uid) {
    cloudSyncBootstrapped = false
  }
})

// ---------- Alarms ----------

async function setupAlarm(forceReset = false) {
  const settings = await getSettings()
  if (!settings.extensionEnabled || !settings.quizEnabled) {
    await chrome.alarms.clear('quiz-timer')
    return
  }
  const periodInMinutes = Math.max(1, settings.intervalMinutes)
  const existing = await chrome.alarms.get('quiz-timer')
  // Reuse the existing alarm only if the period still matches AND we are not
  // explicitly asked to restart the countdown (e.g. browser startup, install).
  if (!forceReset && existing && existing.periodInMinutes === periodInMinutes) return
  await chrome.alarms.clear('quiz-timer')
  chrome.alarms.create('quiz-timer', { delayInMinutes: periodInMinutes, periodInMinutes })
}

async function runAutoQuizTrigger(): Promise<boolean> {
  const settings = await getSettings()
  if (!settings.extensionEnabled || !settings.quizEnabled) return false
  if (!await hasEligibleAutoQuizContext()) return false
  const words = await getWordsForActiveDeck()
  if (words.length === 0) return false
  const selection = normalizeQuizSelection(settings.autoQuizSelection)
  const pool = buildQuizPool(words, selection)
  if (pool.length === 0 || countReviewableWords(pool) === 0) return false
  await openOrFocusQuiz(false, { source: 'auto', selection })
  return true
}

async function setupCloudSyncAlarm(enabled: boolean) {
  await chrome.alarms.clear('cloud-sync-timer')
  if (!enabled) return
  // 15-minute backup sweep (was 5). The primary sync path is the 5s
  // debounced flush triggered by edits; this alarm only catches the case
  // where the SW shut down before the debounce timer fired. Persistent
  // syncDirtyWordIds / syncDeletedWordIds keep the pending work safe.
  chrome.alarms.create('cloud-sync-timer', { periodInMinutes: 15 })
}

async function setupCounterFlushAlarm(enabled: boolean) {
  await chrome.alarms.clear('counter-flush-timer')
  if (!enabled) return
  // Drain the trivial counter-only patches accumulated by routeProgressPatch
  // at most once per hour. Heavy quiz users producing thousands of attempts
  // a day still pay only ~24 batched cloud writes for those updates instead
  // of one write per attempt — the core win behind the milestone-only sync
  // strategy.
  chrome.alarms.create('counter-flush-timer', { periodInMinutes: 60 })
}

void setupAlarm()

chrome.alarms.onAlarm.addListener(async (alarm) => {
  if (alarm.name === 'cloud-sync-timer') {
    if (cloudSyncInProgress) return
    cloudSyncInProgress = true
    try {
      await syncIfSignedIn()
    } catch (error) {
      console.error('[VocabTap] Auto sync failed', error)
    } finally {
      cloudSyncInProgress = false
    }
    return
  }

  if (alarm.name === 'counter-flush-timer') {
    try {
      await flushPendingCounterBuffer()
    } catch (error) {
      console.error('[VocabTap] Counter buffer flush failed', error)
    }
    return
  }

  if (alarm.name !== 'quiz-timer') return
  try {
    await runAutoQuizTrigger()
  } catch (error) {
    console.error('[VocabTap] Auto quiz trigger failed', error)
  }
})

// ---------- Context menu capture ----------

chrome.contextMenus.onClicked.addListener(async (info) => {
  if (info.menuItemId !== CAPTURE_CONTEXT_MENU_ID) return
  const settings = await getSettings()
  if (!settings.extensionEnabled) return
  const word = info.selectionText?.trim()
  if (!word) return
  await captureWord(word, info.pageUrl ?? '')
})

// ---------- Keyboard shortcut capture ----------

chrome.commands.onCommand.addListener(async (command) => {
  if (command !== 'capture-word') return
  const settings = await getSettings()
  if (!settings.extensionEnabled) return
  // Get selected text from the active tab via content script
  const [tab] = await chrome.tabs.query({ active: true, currentWindow: true })
  if (!tab?.id) return
  chrome.tabs.sendMessage(tab.id, { type: 'GET_SELECTION' }, async (response: { word?: string } | undefined) => {
    if (chrome.runtime.lastError || !response?.word) return
    await captureWord(response.word, tab.url ?? '')
  })
})

// ---------- Messages from content script / popup ----------

chrome.runtime.onMessage.addListener((msg: unknown, _sender, sendResponse) => {
  const message = msg as {
    type: string
    word?: string
    url?: string
    context?: string
    request?: QuizRequest
    forceNew?: boolean
    lookupResult?: LookupResultData
    lookupContext?: { sourceLang?: LanguageCode; targetLang?: LanguageCode }
    changedWord?: Word
    wordId?: string
    stats?: Word['stats']
    bounds?: { x: number; y: number; width: number; height: number }
  }

  if (message.type === 'LOOKUP_WORD' && message.word) {
    const word = message.word
    const lookupContext = message.lookupContext?.sourceLang && message.lookupContext?.targetLang
      ? { sourceLang: message.lookupContext.sourceLang, targetLang: message.lookupContext.targetLang }
      : undefined
    const emptyLookup: LookupResultData = {
      source: 'none',
      hasLocalEntry: false,
      canAutoSave: false,
      needsConfirmation: true,
    }
    Promise.all([
      lookup(word, lookupContext).catch((err) => {
        console.warn('VocabTap lookup failed', err)
        return emptyLookup
      }),
      getWords().catch((err) => {
        console.warn('VocabTap lookup storage read failed', err)
        return [] as Word[]
      }),
      getSettings().catch((err) => {
        console.warn('VocabTap lookup settings read failed', err)
        return DEFAULT_SETTINGS
      }),
    ]).then(([partial, words, settings]) => {
      const activeDeckId = settings.activeDeckId || DEFAULT_SETTINGS.activeDeckId
      const sameWord = words.filter(w => w.word === word)
      const stored = sameWord.find(w => w.deckId === activeDeckId && (!lookupContext || w.sourceLang === lookupContext.sourceLang))
        ?? sameWord.find(w => w.deckId === activeDeckId)
        ?? sameWord.find(w => lookupContext && w.sourceLang === lookupContext.sourceLang)
        ?? sameWord[0]
      if (stored) {
        const storedTags = stored.tags ?? {}
        // Ưu tiên dữ liệu đã lưu để tooltip dùng cùng nguồn
        sendResponse({
          reading: stored.reading || partial.reading,
          definition: stored.definition || partial.definition,
          tags: {
            jlpt: storedTags.jlpt || partial.tags?.jlpt,
            partOfSpeech: storedTags.partOfSpeech || partial.tags?.partOfSpeech,
          },
          source: 'stored-word',
          hasLocalEntry: true,
          canAutoSave: false,
          needsConfirmation: false,
          isInLibrary: true,
        })
      } else {
        sendResponse({ ...partial, isInLibrary: false })
      }
    }).catch((err) => {
      console.warn('VocabTap lookup response failed', err)
      sendResponse({ ...emptyLookup, isInLibrary: false })
    })
    return true
  }

  if (message.type === 'CAPTURE_WORD' && message.word) {
    captureWord(message.word, message.url ?? '', message.context ?? '', message.lookupResult).then(() => sendResponse({ ok: true }))
    return true
  }
  if (message.type === 'QUEUE_VOCABULARY_DELTA' && message.changedWord) {
    queueVocabularyDelta({ changed: [message.changedWord] })
      .then(() => sendResponse({ ok: true }))
      .catch((error) => sendResponse({ ok: false, error: error instanceof Error ? error.message : String(error) }))
    return true
  }
  if (message.type === 'OPEN_QUIZ') {
    getSettings().then(s => {
      if (!s.extensionEnabled) { sendResponse({ ok: false }); return }
      openOrFocusQuiz(message.forceNew, message.request ?? null).then(() => sendResponse({ ok: true }))
    })
    return true
  }
  if (message.type === 'SETTINGS_CHANGED') {
    Promise.all([
      setupAlarm(),
      getSettings().then(async (settings) => {
        await syncContextMenuState(settings.extensionEnabled)
        await pushSettings(settings)
      }),
    ]).then(() => sendResponse({ ok: true }))
    return true
  }
  if (message.type === 'DECKS_CHANGED') {
    getDecks()
      .then((decks) => pushDecks(decks))
      .then(() => sendResponse({ ok: true }))
      .catch((error) => sendResponse({ ok: false, error: error instanceof Error ? error.message : String(error) }))
    return true
  }
  if (message.type === 'ENSURE_DICTIONARY_DOWNLOAD') {
    ensureDictionaryDownloaded()
      .then(() => sendResponse({ ok: true }))
      .catch((error) => sendResponse({ ok: false, error: error instanceof Error ? error.message : String(error) }))
    return true
  }
  if (message.type === 'SIGN_IN_GOOGLE') {
    signInWithGoogle()
      .then(() => sendResponse({ ok: true }))
      .catch((error) => sendResponse({ ok: false, error: error instanceof Error ? error.message : String(error) }))
    return true
  }
  if (message.type === 'UPDATE_WORD_PROGRESS' && message.wordId && message.stats) {
    updateWordProgressInCloud(message.wordId, message.stats)
      .then(() => sendResponse({ ok: true }))
      .catch((error) => sendResponse({ ok: false, error: error instanceof Error ? error.message : String(error) }))
    return true
  }
  if (message.type === 'FLUSH_WORD_PROGRESS_SYNC') {
    flushPendingWordProgressSync()
      .then(() => sendResponse({ ok: true }))
      .catch((error) => sendResponse({ ok: false, error: error instanceof Error ? error.message : String(error) }))
    return true
  }
  if (message.type === 'QUIZ_POPUP_BOUNDS' && message.bounds) {
    // Belt-and-suspenders persistence for popup position/size sent by the
    // quiz window itself (see QuizCard reportPopupBounds). chrome.windows
    // .onBoundsChanged is unreliable for popup-type windows on some Chrome
    // builds, so we mirror the same write here from a known-good source.
    const { x, y, width, height } = message.bounds
    const clamped = clampQuizPopupSize(width, height)
    updateSettings({
      popupPosition: { x: Math.round(x), y: Math.round(y) },
      popupSize: clamped,
    })
      .then(() => sendResponse({ ok: true }))
      .catch((error) => sendResponse({ ok: false, error: error instanceof Error ? error.message : String(error) }))
    return true
  }
})

// ---------- Capture + lookup ----------

async function captureWord(word: string, sourceUrl: string, context = '', lookupResult?: LookupResultData) {
  const partial = lookupResult ?? await lookup(word)

  // Open options page with capture panel â€” pass data via storage.session
  await chrome.storage.session.set({
    pendingCapture: {
      word,
      reading: partial.reading ?? '',
      definition: partial.definition ?? '',
      tags: partial.tags ?? {},
      context,
      sourceUrl,
      lookupMeta: {
        source: partial.source,
        hasLocalEntry: partial.hasLocalEntry,
        canAutoSave: partial.canAutoSave,
        needsConfirmation: partial.needsConfirmation,
      },
    },
  })

  // Open capture popup window
  const captureUrl = chrome.runtime.getURL('src/options/index.html') + '?popup=capture'
  await chrome.windows.create({
    url: captureUrl,
    type: 'popup',
    width: 460,
    height: 680,
  })
}

// ---------- Quiz window ----------

const QUIZ_POPUP_MIN_WIDTH = 520
const QUIZ_POPUP_MIN_HEIGHT = 620
const QUIZ_POPUP_MAX_WIDTH = 900
const QUIZ_POPUP_MAX_HEIGHT = 760
const QUIZ_OPEN_DEDUPE_WINDOW_MS = 1200

let quizOpenInFlight: Promise<void> | null = null
let lastQuizOpenRequestKey: string | null = null
let lastQuizOpenRequestAt = 0

function clampQuizPopupSize(width: number, height: number) {
  return {
    width: Math.min(QUIZ_POPUP_MAX_WIDTH, Math.max(QUIZ_POPUP_MIN_WIDTH, width)),
    height: Math.min(QUIZ_POPUP_MAX_HEIGHT, Math.max(QUIZ_POPUP_MIN_HEIGHT, height)),
  }
}

function buildQuizOpenRequestKey(forceNew: boolean, request: QuizRequest | null): string {
  const safeSelection = request?.selection
    ? {
      wordGroups: (request.selection.wordGroups ?? []).toSorted(),
      kanjiGroups: (request.selection.kanjiGroups ?? []).toSorted(),
    }
    : undefined
  const safeRequest = request
    ? {
      source: request.source,
      count: request.count ?? null,
      autoPolicy: request.autoPolicy ?? null,
      selection: safeSelection ?? null,
    }
    : null
  return JSON.stringify({ forceNew, request: safeRequest })
}

async function findExistingQuizWindowId(): Promise<number | null> {
  const quizUrlPattern = chrome.runtime.getURL('src/quiz/index.html') + '*'
  const existingTabs = await chrome.tabs.query({ url: quizUrlPattern })
  const tab = existingTabs.find((entry) => typeof entry.windowId === 'number')
  return typeof tab?.windowId === 'number' ? tab.windowId : null
}

// Offscreen-document audio pipeline.
//
// Chrome MV3 autoplay policy silently blocks audio inside quiz popup windows
// opened programmatically via chrome.windows.create, because such windows do
// not carry a transient user activation. Offscreen documents with reason
// AUDIO_PLAYBACK are explicitly allowed to play audio without a gesture, so we
// delegate the popup appear-sound there.

const OFFSCREEN_DOCUMENT_PATH = 'src/offscreen/index.html'

async function pingOffscreen(): Promise<boolean> {
  // Use a unique probe message so other listeners (popup/options/content) ignore
  // it. The offscreen document responds synchronously with { ok: true }.
  try {
    const reply = (await chrome.runtime.sendMessage({ type: 'OFFSCREEN_PING' })) as
      | { ok?: boolean; ready?: boolean }
      | undefined
    return reply?.ok === true
  } catch {
    // sendMessage rejects with "Could not establish connection. Receiving end
    // does not exist." when the offscreen JS hasn't registered its listener
    // yet — treat that as "not ready" and let the caller retry.
    return false
  }
}

async function waitForOffscreenReady(timeoutMs = 1500, intervalMs = 50): Promise<boolean> {
  const deadline = Date.now() + timeoutMs
  while (Date.now() < deadline) {
    if (await pingOffscreen()) return true
    await new Promise((resolve) => setTimeout(resolve, intervalMs))
  }
  return false
}

async function ensureOffscreenDocument(): Promise<void> {
  const url = chrome.runtime.getURL(OFFSCREEN_DOCUMENT_PATH)

  // chrome.runtime.getContexts is available from Chrome 116+. Our manifest
  // targets MV3, which is supported only on 88+, but getContexts is the
  // recommended way to check for an existing offscreen document without
  // hitting the legacy chrome.offscreen.hasDocument fallback.
  const runtimeWithContexts = chrome.runtime as typeof chrome.runtime & {
    getContexts?: (filter: {
      contextTypes?: string[]
      documentUrls?: string[]
    }) => Promise<unknown[]>
  }

  if (typeof runtimeWithContexts.getContexts === 'function') {
    try {
      const existing = await runtimeWithContexts.getContexts({
        contextTypes: ['OFFSCREEN_DOCUMENT'],
        documentUrls: [url],
      })
      console.log('[VocabTap:sound] getContexts found', existing.length, 'offscreen docs')
      if (existing.length > 0) {
        // Doc is alive but its listener may still be cold if Chrome reloaded
        // it after a long idle period. A single ping is enough to confirm.
        if (await pingOffscreen()) {
          console.log('[VocabTap:sound] existing offscreen responded to PING')
          return
        }
        console.log('[VocabTap:sound] existing offscreen NOT responding — recreating')
        // Listener gone — fall through to recreate.
      }
    } catch (err) {
      console.warn('[VocabTap:sound] getContexts threw', err)
      // Fall through and try createDocument; the API will reject with
      // "Only a single offscreen document may be created" if one already exists.
    }
  } else {
    console.log('[VocabTap:sound] chrome.runtime.getContexts not available (old Chrome?)')
  }

  try {
    const offscreenApi = (chrome as unknown as {
      offscreen?: {
        createDocument: (options: {
          url: string
          reasons: string[]
          justification: string
        }) => Promise<void>
      }
    }).offscreen
    if (!offscreenApi) {
      console.warn('[VocabTap:sound] chrome.offscreen API not available — cannot play audio from SW')
      return
    }
    console.log('[VocabTap:sound] calling chrome.offscreen.createDocument')
    await offscreenApi.createDocument({
      url,
      reasons: ['AUDIO_PLAYBACK'],
      justification: 'Play quiz popup appear sound without requiring a user gesture',
    })
    console.log('[VocabTap:sound] createDocument resolved')
  } catch (err) {
    // Already created is the common case — swallow.
    const message = (err as Error)?.message ?? ''
    if (/already/i.test(message)) {
      console.log('[VocabTap:sound] createDocument: already exists — continuing')
    } else {
      console.warn('[VocabTap:sound] offscreen createDocument failed', err)
    }
  }

  // CRITICAL: chrome.offscreen.createDocument resolves the moment the document
  // starts loading, NOT when its scripts have run. If we send the audio
  // command immediately after, audio.ts has not yet registered its
  // chrome.runtime.onMessage listener and the message is silently dropped —
  // the user hears nothing. Poll a PING/PONG handshake until the listener is
  // up (typically <200 ms on a fresh boot, instant if cached).
  const ready = await waitForOffscreenReady()
  if (!ready) {
    console.warn('[VocabTap:sound] offscreen did not respond to PING within 1.5s')
  } else {
    console.log('[VocabTap:sound] offscreen handshake OK')
  }
}

async function playQuizPopupSound(): Promise<void> {
  const t0 = Date.now()
  console.log('[VocabTap:sound] playQuizPopupSound start')
  try {
    const settings = await getSettings()
    console.log('[VocabTap:sound] settings', {
      enabled: settings.popupCustomSoundEnabled,
      type: settings.popupSoundType,
      volumePercent: settings.popupSoundVolume,
      hasCustomUrl: !!settings.popupCustomSoundDataUrl,
    })
    if (!settings.popupCustomSoundEnabled) {
      console.log('[VocabTap:sound] ABORT — popupCustomSoundEnabled is false')
      return
    }
    const volume = Math.max(0, Math.min(100, settings.popupSoundVolume)) / 100
    if (volume <= 0) {
      console.log('[VocabTap:sound] ABORT — volume is 0')
      return
    }

    await ensureOffscreenDocument()
    console.log('[VocabTap:sound] offscreen ready after', Date.now() - t0, 'ms')

    try {
      const reply = await chrome.runtime.sendMessage({
        type: 'OFFSCREEN_PLAY_POPUP_SOUND',
        variant: settings.popupSoundType,
        volume,
        customDataUrl: settings.popupSoundType === 'custom'
          ? settings.popupCustomSoundDataUrl
          : undefined,
      })
      console.log('[VocabTap:sound] offscreen ack', reply, 'total', Date.now() - t0, 'ms')
    } catch (err) {
      console.warn('[VocabTap:sound] sendMessage rejected — likely no listener', err)
    }
  } catch (err) {
    console.warn('[VocabTap:sound] playQuizPopupSound failed', err)
  }
}

async function openOrFocusQuizInternal(forceNew = false, request: QuizRequest | null = null) {
  const existingId = await getQuizWindowId()
  if (existingId !== null) {
    if (forceNew) {
      try { await chrome.windows.remove(existingId) } catch { /* already closed */ }
      await setQuizWindowId(null)
    } else {
      try {
        await chrome.windows.update(existingId, { focused: true })
        void playQuizPopupSound()
        return
      } catch {
        await setQuizWindowId(null)
      }
    }
  }

  const discoveredId = await findExistingQuizWindowId()
  if (discoveredId !== null) {
    if (forceNew) {
      try { await chrome.windows.remove(discoveredId) } catch { /* already closed */ }
      await setQuizWindowId(null)
    } else {
      await setQuizWindowId(discoveredId)
      try {
        await chrome.windows.update(discoveredId, { focused: true })
        void playQuizPopupSound()
        return
      } catch {
        await setQuizWindowId(null)
      }
    }
  }

  let normalizedRequest: QuizRequest | null = request
  if (normalizedRequest?.source === 'auto') {
    const cycleIndex = await getAutoQuizCycleIndex()
    const includeMastered = cycleIndex === 4 || cycleIndex === 9
    normalizedRequest = {
      ...normalizedRequest,
      autoPolicy: {
        cycleIndex,
        includeMastered,
      },
    }
  }

  if (normalizedRequest === null) {
    await setQuizRequest(null)
  } else {
    await setQuizRequest({
      ...normalizedRequest,
      selection: normalizedRequest.selection ? normalizeQuizSelection(normalizedRequest.selection) : undefined,
    })
  }

  const settings = await getSettings()
  const { width, height } = clampQuizPopupSize(settings.popupSize.width, settings.popupSize.height)
  const { x, y } = settings.popupPosition

  let left: number | undefined
  let top: number | undefined

  if (x >= 0 && y >= 0) {
    // Validate saved position is still on-screen
    try {
      const displays = await chrome.system.display.getInfo()
      const primary = displays.find(d => d.isPrimary) ?? displays[0]
      if (primary) {
        const wa = primary.workArea
        const onScreenX = x + width > wa.left && x < wa.left + wa.width
        const onScreenY = y + height > wa.top && y < wa.top + wa.height
        if (onScreenX && onScreenY) {
          left = x
          top = y
        }
      }
    } catch {
      left = x
      top = y
    }
  }

  // If no valid position, center on primary display
  if (left == null || top == null) {
    try {
      const displays = await chrome.system.display.getInfo()
      const primary = displays.find(d => d.isPrimary) ?? displays[0]
      if (primary) {
        const wa = primary.workArea
        left = Math.round(wa.left + (wa.width - width) / 2)
        top = Math.round(wa.top + (wa.height - height) / 2)
      }
    } catch { /* let Chrome decide */ }
  }

  const win = await chrome.windows.create({
    url: chrome.runtime.getURL('src/quiz/index.html'),
    type: 'popup',
    width,
    height,
    ...(left != null && top != null ? { left, top } : {}),
  })

  if (win.id) {
    await setQuizWindowId(win.id)
    if (normalizedRequest?.source === 'auto') {
      await setAutoQuizCycleIndex(((normalizedRequest.autoPolicy?.cycleIndex ?? 0) + 1) % 10)
    }
  }

  // Fresh quiz windows are subject to Chrome's autoplay restrictions, so the
  // appear-sound has to come from the offscreen document — not the popup
  // itself. Fire-and-forget so window creation is not blocked.
  void playQuizPopupSound()
}

async function openOrFocusQuiz(forceNew = false, request: QuizRequest | null = null) {
  const requestKey = buildQuizOpenRequestKey(forceNew, request)
  const now = Date.now()
  if (requestKey === lastQuizOpenRequestKey && now - lastQuizOpenRequestAt <= QUIZ_OPEN_DEDUPE_WINDOW_MS) {
    return
  }
  lastQuizOpenRequestKey = requestKey
  lastQuizOpenRequestAt = now

  if (quizOpenInFlight) {
    await quizOpenInFlight
    return
  }

  quizOpenInFlight = (async () => {
    try {
      await openOrFocusQuizInternal(forceNew, request)
    } finally {
      quizOpenInFlight = null
    }
  })()

  await quizOpenInFlight
}

// Save window bounds when user moves/resizes the quiz popup
chrome.windows.onBoundsChanged.addListener(async (win) => {
  const stored = await getQuizWindowId()
  if (stored !== win.id) return
  if (win.left == null || win.top == null || win.width == null || win.height == null) return
  const { width, height } = clampQuizPopupSize(win.width, win.height)
  if (width !== win.width || height !== win.height) {
    await chrome.windows.update(win.id, { width, height })
  }
  await updateSettings({
    popupPosition: { x: win.left, y: win.top },
    popupSize: { width, height },
  })
})

// Clear stored window ID when quiz window is closed
chrome.windows.onRemoved.addListener(async (windowId) => {
  const stored = await getQuizWindowId()
  if (stored === windowId) await setQuizWindowId(null)
})

// Tab switch trigger
chrome.tabs.onActivated.addListener(async () => {
  const settings = await getSettings()
  if (!settings.extensionEnabled || !settings.tabTriggerEnabled || !settings.quizEnabled) return
  if (!await hasEligibleAutoQuizContext()) return

  const lastTrigger = (await chrome.storage.session.get('lastTabTrigger'))['lastTabTrigger'] as number | undefined
  const now = Date.now()
  const cooldownMs = settings.tabTriggerCooldownMin * 60 * 1000
  if (lastTrigger && now - lastTrigger < cooldownMs) return

  if (await runAutoQuizTrigger()) {
    await chrome.storage.session.set({ lastTabTrigger: now })
  }
})

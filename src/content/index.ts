import './content.css'
import { Tooltip, type LookupResult } from './tooltip'
import { SelectionToolbar } from './selectionToolbar'
import { DEFAULT_SETTINGS, DEFAULT_DECK_ID, type Word, type Settings, type Deck, type LanguageCode } from '../shared/types'
import { addWord } from '../shared/storage'
import { defaultStats } from '../shared/types'
import { resolveWordIdentity } from '../shared/wordIdentity'
import { resolveAppLanguage } from '../shared/i18n'
import { getT } from '../shared/locales'

let tooltip: Tooltip
let selectionToolbar: SelectionToolbar
let settings: Settings = DEFAULT_SETTINGS
let words: Word[] = []
let decks: Deck[] = []
let pendingContext = ''
let pendingSelectionRange: Range | null = null
let pendingSelectionWord = ''
let pendingSelectionCanLookup = false
let quickHighlights: { add: (range: Range) => void } | null = null
let currentLookup: (LookupResult & { word: string }) | null = null
let lookupRequestSeq = 0
let interactionListenersAttached = false

async function queueAddedWordForSync(word: Word): Promise<void> {
  try {
    const response = await chrome.runtime.sendMessage({ type: 'QUEUE_VOCABULARY_DELTA', changedWord: word })
    if ((response as { ok?: boolean } | undefined)?.ok) return
  } catch {
  }
  try {
    const key = 'syncDirtyWordIds'
    const result = await chrome.storage.local.get(key)
    const ids = Array.isArray(result[key])
      ? result[key].filter((id): id is string => typeof id === 'string')
      : []
    if (!ids.includes(word.id)) {
      await chrome.storage.local.set({ [key]: [...ids, word.id] })
    }
  } catch {
  }
}

const onEscKeyDown = (e: KeyboardEvent): void => {
  if (e.key === 'Escape') {
    tooltip.hide()
    selectionToolbar.hide()
  }
}

function setInteractionListeners(enabled: boolean): void {
  if (enabled && !interactionListenersAttached) {
    document.addEventListener('mouseup', onMouseUp, true)
    document.addEventListener('click', onDocClick)
    document.addEventListener('keydown', onEscKeyDown)
    document.addEventListener('scroll', onDocScroll, true)
    interactionListenersAttached = true
    return
  }

  if (!enabled && interactionListenersAttached) {
    document.removeEventListener('mouseup', onMouseUp, true)
    document.removeEventListener('click', onDocClick)
    document.removeEventListener('keydown', onEscKeyDown)
    document.removeEventListener('scroll', onDocScroll, true)
    interactionListenersAttached = false
  }
}

function applyExtensionEnabledState(): void {
  setInteractionListeners(settings.extensionEnabled)
  if (!settings.extensionEnabled) {
    currentLookup = null
    pendingSelectionRange = null
    pendingSelectionWord = ''
    pendingSelectionCanLookup = false
    tooltip.hide()
    selectionToolbar.hide()
  }
}

async function init(): Promise<void> {
  const [sr, wr, dr] = await Promise.all([
    chrome.storage.local.get('settings'),
    chrome.storage.local.get('words'),
    chrome.storage.local.get('decks'),
  ])
  settings = { ...DEFAULT_SETTINGS, ...(sr['settings'] as Partial<Settings> | undefined) }
  words = (wr['words'] as Word[] | undefined) ?? []
  decks = (dr['decks'] as Deck[] | undefined) ?? []

  tooltip = new Tooltip(handleAddWord, () => resolveAppLanguage(settings))
  selectionToolbar = new SelectionToolbar(checkPendingSelection, highlightPendingSelection, () => resolveAppLanguage(settings))
  applyExtensionEnabledState()

  chrome.storage.onChanged.addListener(onStorageChanged)
  chrome.runtime.onMessage.addListener(onMessage)
}

function onMouseUp(e: MouseEvent): void {
  if (!settings.extensionEnabled) return
  if ((e.target as Element).closest?.('#quizzz-tooltip-host')) return
  if (selectionToolbar.contains(e.target)) return

  setTimeout(() => {
    const selection = window.getSelection()
    const word = selection?.toString().trim() ?? ''
    if (!word || word.length > 1000) return

    const range = selection?.rangeCount ? selection.getRangeAt(0) : null
    const rect = range ? getRangeAnchorRect(range) : null
    if (!range || !rect) return

    const container = range.commonAncestorContainer
    const parentEl = container?.nodeType === Node.TEXT_NODE
      ? (container as Text).parentElement
      : (container as Element)
    pendingContext = parentEl?.textContent?.trim().slice(0, 200) ?? ''

    pendingSelectionRange = range.cloneRange()
    pendingSelectionWord = word
    pendingSelectionCanLookup = isLookupCandidate(word) && word.length <= 50

    if (!settings.highlightEnabled) return
    selectionToolbar.show(rect.left + rect.width / 2, rect.top)
  }, 10)
}

function onDocClick(e: MouseEvent): void {
  if (!settings.extensionEnabled) return
  const target = e.target as Element
  if (!target.closest?.('#quizzz-tooltip-host') && !selectionToolbar.contains(target)) {
    currentLookup = null
    tooltip.hide()
    selectionToolbar.hide()
  }
}

function onDocScroll(): void {
  selectionToolbar.hide()
}

function checkPendingSelection(): void {
  const range = pendingSelectionRange
  const word = pendingSelectionWord
  if (!range || !word) return

  selectionToolbar.hide()
  if (!pendingSelectionCanLookup) {
    pendingSelectionRange = null
    pendingSelectionWord = ''
    pendingSelectionCanLookup = false
    return
  }

  const rect = getRangeAnchorRect(range)
  if (!rect) return

  tooltip.show(word, rect.left + rect.width / 2, rect.bottom)
  requestLookup(word)
}

function highlightPendingSelection(): void {
  const range = pendingSelectionRange
  if (!range || range.collapsed) return

  selectionToolbar.hide()
  if (highlightWithCssApi(range)) {
    window.getSelection()?.removeAllRanges()
    pendingSelectionRange = null
    pendingSelectionWord = ''
    pendingSelectionCanLookup = false
    return
  }

  try {
    const mark = document.createElement('mark')
    mark.className = 'vocabtap-quick-highlight'
    mark.setAttribute('data-vocabtap-highlight', 'true')
    range.surroundContents(mark)
    window.getSelection()?.removeAllRanges()
  } catch {
    try {
      const fragment = range.extractContents()
      const mark = document.createElement('mark')
      mark.className = 'vocabtap-quick-highlight'
      mark.setAttribute('data-vocabtap-highlight', 'true')
      mark.appendChild(fragment)
      range.insertNode(mark)
      window.getSelection()?.removeAllRanges()
    } catch {
      tooltip.setError(getT(resolveAppLanguage(settings)).tooltip.cannotHighlight)
    }
  } finally {
    pendingSelectionRange = null
    pendingSelectionWord = ''
    pendingSelectionCanLookup = false
  }
}

function getRangeAnchorRect(range: Range): DOMRect | null {
  const rects = Array.from(range.getClientRects()).filter(rect => rect.width > 0 && rect.height > 0)
  if (rects.length > 0) return rects[0]

  const rect = range.getBoundingClientRect()
  if (rect.width > 0 && rect.height > 0) return rect
  return null
}

function highlightWithCssApi(range: Range): boolean {
  const cssHighlights = (CSS as unknown as { highlights?: Map<string, { add: (range: Range) => void }> }).highlights
  const HighlightCtor = (globalThis as unknown as { Highlight?: new (...ranges: Range[]) => { add: (range: Range) => void } }).Highlight
  if (!cssHighlights || !HighlightCtor) return false

  try {
    if (!quickHighlights) {
      quickHighlights = new HighlightCtor()
      cssHighlights.set('vocabtap-quick-highlight', quickHighlights)
    }
    quickHighlights.add(range.cloneRange())
    return true
  } catch {
    return false
  }
}

async function handleAddWord(lookupData: LookupResult & { word: string }): Promise<void> {
  if (!settings.extensionEnabled) return
  try {
    const word = lookupData.word
    const activeDeckId = settings.activeDeckId || DEFAULT_DECK_ID
    const deckWords = words.filter(w => !w.deckId || w.deckId === activeDeckId)
    const activeDeck = decks.find(d => d.id === activeDeckId) ?? decks[0]
    const identity = await resolveWordIdentity({
      word,
      reading: lookupData.reading,
      existingWords: deckWords,
      sourceLang: activeDeck?.sourceLang,
    })

    if (identity.exactDuplicate) {
      tooltip.setAdded()
      return
    }
    if (identity.potentialLemmaDuplicate && identity.confidence === 'high') {
      tooltip.setOpeningCapture()
      chrome.runtime.sendMessage({
        type: 'CAPTURE_WORD',
        word,
        url: location.href,
        context: pendingContext,
        lookupResult: {
          reading: lookupData.reading,
          definition: lookupData.definition,
          tags: lookupData.tags,
          source: lookupData.source ?? 'none',
          hasLocalEntry: !!lookupData.hasLocalEntry,
          canAutoSave: false,
          needsConfirmation: true,
        },
      })
      return
    }

    if (!lookupData.canAutoSave) {
      tooltip.setOpeningCapture()
      chrome.runtime.sendMessage({
        type: 'CAPTURE_WORD',
        word,
        url: location.href,
        context: pendingContext,
        lookupResult: {
          reading: lookupData.reading,
          definition: lookupData.definition,
          tags: lookupData.tags,
          source: lookupData.source ?? 'none',
          hasLocalEntry: !!lookupData.hasLocalEntry,
          canAutoSave: !!lookupData.canAutoSave,
          needsConfirmation: !!lookupData.needsConfirmation,
        },
      })
      return
    }

    tooltip.setSaving()

    const newWord: Word = {
      id: crypto.randomUUID(),
      word,
      reading: lookupData.reading ?? '',
      definition: lookupData.definition ?? '',
      notes: '',
      context: pendingContext,
      sourceUrl: location.href,
      tags: {
        jlpt: lookupData.tags?.jlpt,
        partOfSpeech: lookupData.tags?.partOfSpeech,
      },
      deckId: settings.activeDeckId || DEFAULT_DECK_ID,
      createdAt: Date.now(),
      stats: defaultStats(),
    }

    await addWord(newWord)
    await queueAddedWordForSync(newWord)
    words = [...words, newWord]

    currentLookup = { ...lookupData, isInLibrary: true }
    tooltip.setAdded()
  } catch {
    tooltip.setError()
  }
}

function onStorageChanged(changes: Record<string, chrome.storage.StorageChange>): void {
  if (changes['settings']) {
    settings = { ...DEFAULT_SETTINGS, ...(changes['settings'].newValue as Partial<Settings> | undefined) }
    applyExtensionEnabledState()
  }

  if (changes['words']) {
    words = (changes['words'].newValue as Word[] | undefined) ?? []
  }
  if (changes['decks']) {
    decks = (changes['decks'].newValue as Deck[] | undefined) ?? []
  }
}

function onMessage(
  msg: unknown,
  _sender: chrome.runtime.MessageSender,
  sendResponse: (r: unknown) => void,
): boolean | undefined {
  const message = msg as { type: string }

  if (message.type === 'GET_SELECTION') {
    sendResponse({ word: settings.extensionEnabled ? (window.getSelection()?.toString().trim() ?? '') : '' })
    return false
  }
}

function isJapanese(text: string): boolean {
  return /[\u3040-\u30ff\u3400-\u4dbf\u4e00-\u9fff]/.test(text)
}

function isChinese(text: string): boolean {
  return /[\u4e00-\u9fff\u3400-\u4dbf]/.test(text) && !/[\u3040-\u30ff]/.test(text)
}

function isLatinText(text: string): boolean {
  return /[A-Za-zÀ-ỹ]/.test(text) && !/[\u3040-\u30ff\u3400-\u4dbf\u4e00-\u9fff]/.test(text)
}

function inferLatinSourceLang(text: string): LanguageCode {
  if (/[ĂăÂâĐđÊêÔôƠơƯưẠ-ỹ]/.test(text)) return 'vi'
  return 'en'
}

function inferLatinLookupContext(text: string, preferredTargetLang: LanguageCode): { sourceLang: LanguageCode; targetLang: LanguageCode } {
  const sourceLang = inferLatinSourceLang(text)
  const appLang = resolveAppLanguage(settings)
  let targetLang = preferredTargetLang
  if (targetLang === sourceLang) targetLang = sourceLang === 'en' ? (appLang === 'vi' ? 'vi' : 'vi') : 'en'
  return { sourceLang, targetLang }
}

function isLookupCandidate(text: string): boolean {
  const activeDeckId = settings.activeDeckId || 'default'
  const activeDeck = decks.find(d => d.id === activeDeckId) ?? decks[0]
  const sourceLang = activeDeck?.sourceLang

  if (isLatinText(text)) return text.length >= 1 && text.length <= 50
  if (sourceLang === 'ja') return isJapanese(text)
  if (sourceLang === 'zh') return /[\u4e00-\u9fff\u3400-\u4dbf]/.test(text)
  if (isChinese(text)) return true
  // For other languages, accept any non-empty text with reasonable length
  return text.length >= 1 && text.length <= 50
}

function inferLookupContext(word: string): { sourceLang: LanguageCode; targetLang: LanguageCode } | undefined {
  const activeDeckId = settings.activeDeckId || DEFAULT_DECK_ID
  const activeDeck = decks.find(d => d.id === activeDeckId) ?? decks[0]
  const appLang = resolveAppLanguage(settings)
  const targetLang = activeDeck?.targetLang ?? (appLang === 'en' ? 'en' : 'vi')
  if (isLatinText(word)) return inferLatinLookupContext(word, targetLang)
  const hasKana = /[\u3040-\u30ff]/.test(word)
  const hasHan = /[\u3400-\u4dbf\u4e00-\u9fff]/.test(word)
  if (hasKana) return { sourceLang: 'ja', targetLang }
  if (hasHan && /[\u3040-\u30ff]/.test(pendingContext)) return { sourceLang: 'ja', targetLang }
  if ((activeDeck?.sourceLang === 'ja' || activeDeck?.sourceLang === 'zh') && hasHan) {
    return { sourceLang: activeDeck.sourceLang, targetLang: activeDeck.targetLang }
  }
  if (isChinese(word)) return { sourceLang: 'zh', targetLang }
  if (activeDeck) return { sourceLang: activeDeck.sourceLang, targetLang: activeDeck.targetLang }
  return undefined
}

function isContextInvalidatedError(message: string | undefined): boolean {
  if (!message) return false
  return /Extension context invalidated|Receiving end does not exist|message channel closed/i.test(message)
}

function requestLookup(word: string): void {
  if (!settings.extensionEnabled) return
  currentLookup = null
  const requestSeq = ++lookupRequestSeq
  const fallback: LookupResult & { word: string } = {
    word,
    source: 'none',
    hasLocalEntry: false,
    canAutoSave: false,
    needsConfirmation: true,
    isInLibrary: false,
  }
  let fallbackShown = false
  const showFallback = (contextLost = false): void => {
    if (requestSeq !== lookupRequestSeq || fallbackShown) return
    fallbackShown = true
    currentLookup = fallback
    tooltip.update(currentLookup)
    if (contextLost) {
      tooltip.setError(getT(resolveAppLanguage(settings)).tooltip.contextInvalid)
    }
  }

  // Bail early if extension context already invalidated (no chrome.runtime.id)
  if (!chrome.runtime?.id) {
    showFallback(true)
    return
  }

  const timeoutId = window.setTimeout(() => showFallback(false), 2500)
  try {
    chrome.runtime.sendMessage(
      { type: 'LOOKUP_WORD', word, url: location.href, lookupContext: inferLookupContext(word) },
      (response: LookupResult | undefined) => {
        if (requestSeq !== lookupRequestSeq) return
        window.clearTimeout(timeoutId)
        const errMsg = chrome.runtime.lastError?.message
        if (errMsg) {
          console.warn('VocabTap lookup message failed', errMsg)
          showFallback(isContextInvalidatedError(errMsg))
          return
        }
        if (!response) {
          showFallback(false)
          return
        }
        currentLookup = { word, ...response }
        tooltip.update(currentLookup)
      },
    )
  } catch (err) {
    window.clearTimeout(timeoutId)
    const message = err instanceof Error ? err.message : String(err)
    console.warn('VocabTap lookup sendMessage threw', message)
    showFallback(isContextInvalidatedError(message))
  }
}

init()

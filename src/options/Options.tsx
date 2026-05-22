import { useState, useEffect, useCallback, useMemo, useRef } from 'react'
import type { Word, Settings, Deck } from '../shared/types'
import { DEFAULT_SETTINGS, DEFAULT_DECK_ID } from '../shared/types'
import { getWords, setWords, getSettings, getDecks, addWord, updateWord, updateSettings } from '../shared/storage'
import { flushPendingVocabularyDelta, initSync, queueVocabularyDelta } from '../shared/sync'
import { resetWordsLearningProgress } from '../shared/learningProgress'
import type { LookupResultData } from '../shared/dictionary'
import { resolveAppLanguage, setDocumentLanguage, getLanguageName, type AppLang } from '../shared/i18n'
import { getT } from '../shared/locales'
import WordList from './WordList'
import CapturePanel from './CapturePanel'
import BulkImportPanel from './BulkImportPanel'
import SyncPanel from './SyncPanel'
import SettingsPanel from './SettingsPanel'
import GroupsPanel from './GroupsPanelV3_temp'
import StatsPanel from './StatsPanel'
import GuidePanel from './GuidePanel'

type MainTab = 'library' | 'groups' | 'stats' | 'sync' | 'settings' | 'guide'
type SidePanel = 'capture' | 'bulk-import'
const MAIN_TABS: MainTab[] = ['library', 'groups', 'stats', 'sync', 'settings', 'guide']

export interface PendingCapture {
  word: string
  reading: string
  definition: string
  tags: { jlpt?: string; partOfSpeech?: string }
  context: string
  sourceUrl: string
  lookupMeta?: Pick<LookupResultData, 'source' | 'hasLocalEntry' | 'canAutoSave' | 'needsConfirmation'>
}

export type PanelData = Word | PendingCapture

export function isWord(data: PanelData): data is Word {
  return 'id' in data
}

function resolveTheme(theme: Settings['theme']): 'light' | 'dark' {
  if (theme === 'light' || theme === 'dark') return theme
  return window.matchMedia('(prefers-color-scheme: dark)').matches ? 'dark' : 'light'
}

function CapturePopupWithPending({ lang, words, onSave, onClose }: {
  lang: AppLang
  words: Word[]
  onSave: (word: Word) => Promise<void>
  onClose: () => void
}) {
  const [pending, setPending] = useState<PendingCapture | null>(null)
  const [loaded, setLoaded] = useState(false)

  useEffect(() => {
    chrome.storage.session.get('pendingCapture').then((result) => {
      const data = result['pendingCapture'] as PendingCapture | undefined
      if (data?.word) {
        setPending(data)
        chrome.storage.session.remove('pendingCapture')
      }
      setLoaded(true)
    })
  }, [])

  if (!loaded) return <div style={{ padding: 20, color: 'var(--text-muted)' }}>{getT(lang).common.loading}</div>

  return (
    <CapturePanel
      lang={lang}
      data={pending}
      existingWords={words}
      onSave={onSave}
      onUseExisting={onSave}
      onClose={onClose}
    />
  )
}

export default function Options() {
  const query = new URLSearchParams(location.search)
  const popupMode = query.get('popup')
  const requestedTab = query.get('tab')
  const isImportPopup = popupMode === 'import'
  const isCapturePopup = popupMode === 'capture'

  const [mainTab, setMainTab] = useState<MainTab>(() =>
    MAIN_TABS.includes(requestedTab as MainTab) ? requestedTab as MainTab : 'library',
  )
  const [words, setWordsState] = useState<Word[]>([])
  const [settings, setSettingsState] = useState<Settings>(DEFAULT_SETTINGS)
  const [decks, setDecks] = useState<Deck[]>([])
  const [panelData, setPanelData] = useState<PanelData | null>(null)
  const [sidePanel, setSidePanel] = useState<SidePanel>('capture')
  const [captureOpen, setCaptureOpen] = useState(false)
  const [wordsLoaded, setWordsLoaded] = useState(false)
  const mainTabRef = useRef(mainTab)
  const pendingWordsStorageUpdateRef = useRef<Word[] | null>(null)
  const wordsStorageUpdateTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null)
  const lang: AppLang = resolveAppLanguage(settings)
  const _t = getT(lang)

  const safeWords = Array.isArray(words) ? words : []
  const deckWords = useMemo(() => {
    const deckId = settings.activeDeckId || DEFAULT_DECK_ID
    return safeWords.filter(w => w && (!w.deckId || w.deckId === deckId))
  }, [safeWords, settings.activeDeckId])

  useEffect(() => {
    mainTabRef.current = mainTab
  }, [mainTab])

  useEffect(() => {
    Promise.all([getWords(), getSettings(), getDecks()]).then(([w, s, d]) => {
      setWordsState(w)
      setSettingsState(s)
      setDecks(d)
      setWordsLoaded(true)
    })

    if (isImportPopup || isCapturePopup) return
    initSync()

    const flushPendingWordsStorageUpdate = () => {
      const nextWords = pendingWordsStorageUpdateRef.current
      pendingWordsStorageUpdateRef.current = null
      wordsStorageUpdateTimerRef.current = null
      if (nextWords) setWordsState(nextWords)
    }

    const scheduleWordsStorageUpdate = (raw: unknown) => {
      pendingWordsStorageUpdateRef.current = Array.isArray(raw) ? raw : []
      if (wordsStorageUpdateTimerRef.current) clearTimeout(wordsStorageUpdateTimerRef.current)
      const delayMs = mainTabRef.current === 'groups' || mainTabRef.current === 'stats' ? 2000 : 600
      wordsStorageUpdateTimerRef.current = setTimeout(flushPendingWordsStorageUpdate, delayMs)
    }

    const onStorageChange = (changes: Record<string, chrome.storage.StorageChange>, area: string) => {
      if (area === 'local') {
        if (changes.words) {
          scheduleWordsStorageUpdate(changes.words.newValue)
        }
        if (changes.settings) setSettingsState({ ...DEFAULT_SETTINGS, ...(changes.settings.newValue as Partial<Settings> | undefined) })
        if (changes.decks) setDecks((changes.decks.newValue as Deck[] | undefined) ?? [])
      }
    }
    chrome.storage.onChanged.addListener(onStorageChange)
    // Flush any pending debounced vocabulary delta so closing the tab while
    // edits are still buffered does not silently lose the cloud sync. The
    // dirty-IDs were already persisted in chrome.storage by
    // queueVocabularyDelta, so even a hard close will be picked up by the
    // next periodic sync — but we still try a best-effort immediate flush.
    const flushOnHide = () => { void flushPendingVocabularyDelta() }
    window.addEventListener('pagehide', flushOnHide)
    window.addEventListener('beforeunload', flushOnHide)
    return () => {
      chrome.storage.onChanged.removeListener(onStorageChange)
      window.removeEventListener('pagehide', flushOnHide)
      window.removeEventListener('beforeunload', flushOnHide)
      if (wordsStorageUpdateTimerRef.current) {
        clearTimeout(wordsStorageUpdateTimerRef.current)
        wordsStorageUpdateTimerRef.current = null
      }
      void flushPendingVocabularyDelta()
    }
  }, [isImportPopup, isCapturePopup])

  useEffect(() => {
    const media = window.matchMedia('(prefers-color-scheme: dark)')
    const applyTheme = () => {
      document.documentElement.setAttribute('data-theme', resolveTheme(settings.theme))
    }
    applyTheme()
    setDocumentLanguage(lang)
    if (settings.theme !== 'auto') return
    media.addEventListener('change', applyTheme)
    return () => media.removeEventListener('change', applyTheme)
  }, [lang, settings.theme])

  const openNewPanel = useCallback(() => {
    setPanelData(null)
    setSidePanel('capture')
    setCaptureOpen(true)
  }, [])

  const handleEdit = useCallback((word: Word) => {
    setPanelData(word)
    setSidePanel('capture')
    setCaptureOpen(true)
  }, [])

  const handleDeleteBulk = useCallback(async (ids: string[]) => {
    if (!window.confirm(_t.options.deleteConfirm(ids.length))) return
    const idSet = new Set(ids)
    const next = words.filter((w) => !idSet.has(w.id))
    await setWords(next)
    // Cost-aware delta sync: tombstone only the removed IDs instead of
    // rewriting every remaining word in the cloud.
    queueVocabularyDelta({ deletedIds: ids })
    setWordsState(next)
  }, [words])

  const handleSave = useCallback(async (word: Word) => {
    const exists = words.some((w) => w.id === word.id)
    if (exists) {
      await updateWord(word)
      setWordsState((prev) => prev.map((w) => (w.id === word.id ? word : w)))
    } else {
      await addWord(word)
      setWordsState((prev) => (prev.some((w) => w.id === word.id) ? prev : [...prev, word]))
    }
    // Push only the single edited/added word.
    queueVocabularyDelta({ changed: [word] })
    setPanelData(null)
    setSidePanel('capture')
    setCaptureOpen(false)
  }, [words])

  const handleClosePanel = useCallback(() => {
    setPanelData(null)
    setSidePanel('capture')
    setCaptureOpen(false)
  }, [])

  const openBulkImport = useCallback(() => {
    setSidePanel('bulk-import')
  }, [])

  const handleBulkImport = useCallback(async (newWords: Word[]) => {
    const next = [...words, ...newWords]
    await setWords(next)
    // Push only the freshly imported words; existing vocabulary stays put
    // in the cloud and incurs no extra writes.
    if (newWords.length > 0) queueVocabularyDelta({ changed: newWords })
    setWordsState(next)
  }, [words])

  const handleBulkResetProgress = useCallback(async (ids: string[]) => {
    if (ids.length === 0) return
    const idSet = new Set(ids)
    const next = resetWordsLearningProgress(words, idSet, true)
    await setWords(next)
    // Push only the words whose progress actually got reset; the rest of
    // the vocabulary is untouched and stays as-is in the cloud.
    const changedWords = next.filter((w) => idSet.has(w.id))
    if (changedWords.length > 0) queueVocabularyDelta({ changed: changedWords })
    setWordsState(next)
  }, [words])

  if (isImportPopup) {
    if (!wordsLoaded) return <div style={{ padding: 20, color: 'var(--text-muted)' }}>{_t.common.loading}</div>
    return (
      <BulkImportPanel
        lang={lang}
        existingWords={words}
        onImport={async (newWords) => { await handleBulkImport(newWords); window.close() }}
        onClose={() => window.close()}
      />
    )
  }

  if (isCapturePopup) {
    if (!wordsLoaded) return <div style={{ padding: 20, color: 'var(--text-muted)' }}>{_t.common.loading}</div>
    return (
      <CapturePopupWithPending
        lang={lang}
        words={words}
        onSave={async (word) => { await handleSave(word); window.close() }}
        onClose={() => window.close()}
      />
    )
  }

  const showSidePanel = mainTab === 'library' && sidePanel === 'bulk-import'

  return (
    <div className="flex min-h-screen options-shell">
      <div className="options-main" style={showSidePanel ? { marginRight: 380 } : undefined}>
        <div className="options-topbar">
          <div className="options-tabs">
            {MAIN_TABS.map((t) => (
              <button
                key={t}
                onClick={() => setMainTab(t)}
                className={`options-tab${mainTab === t ? ' active' : ''}`}
              >
                {t === 'library' ? `${_t.tabs.library} (${deckWords.length})`
                  : t === 'groups' ? _t.tabs.groups
                  : t === 'stats' ? _t.tabs.stats
                  : t === 'sync' ? _t.tabs.sync
                  : t === 'settings' ? _t.tabs.settings
                  : _t.tabs.guide}
              </button>
            ))}
          </div>

          {decks.length > 1 && (
            <select
              value={settings.activeDeckId || DEFAULT_DECK_ID}
              onChange={async (e) => {
                const next = await updateSettings({ activeDeckId: e.target.value })
                setSettingsState(next)
                chrome.runtime.sendMessage({ type: 'SETTINGS_CHANGED' }).catch(() => {})
              }}
              style={{ fontSize: '0.78rem', padding: '4px 8px', borderRadius: 6, border: '1px solid var(--border)', background: 'var(--surface)', color: 'var(--text)', cursor: 'pointer', maxWidth: 280, overflow: 'hidden', textOverflow: 'ellipsis' }}
            >
              {decks.map(d => (
                <option key={d.id} value={d.id}>
                  {d.name} ({getLanguageName(d.sourceLang, lang)} → {getLanguageName(d.targetLang, lang)})
                </option>
              ))}
            </select>
          )}

        </div>

        {mainTab === 'library' && (
          <div className="options-content">
            <WordList
              lang={lang}
              words={deckWords}
              settings={settings}
              sourceLang={(decks.find(d => d.id === (settings.activeDeckId || DEFAULT_DECK_ID)) ?? decks[0])?.sourceLang}
              onEdit={handleEdit}
              onUpdate={handleSave}
              onDeleteBulk={handleDeleteBulk}
              onBulkResetProgress={handleBulkResetProgress}
              onBulkImport={openBulkImport}
              onAddWord={openNewPanel}
            />
          </div>
        )}

        {mainTab === 'groups' && <div className="options-content"><GroupsPanel words={deckWords} lang={lang} /></div>}
        {mainTab === 'stats' && (
          <div className="options-content">
            <StatsPanel lang={lang} words={deckWords} settings={settings} onEdit={handleEdit} />
          </div>
        )}
        {mainTab === 'sync' && <div className="options-narrow-content"><SyncPanel lang={lang} /></div>}
        {mainTab === 'settings' && <div className="options-content"><SettingsPanel /></div>}
        {mainTab === 'guide' && <div className="options-content"><GuidePanel lang={lang} settings={settings} decks={decks} onSettingsChange={setSettingsState} /></div>}
      </div>

      {showSidePanel && (
        <div className="fixed top-0 right-0 h-screen overflow-y-auto flex flex-col z-40" style={{ width: 380, background: 'var(--surface)', borderLeft: '1px solid var(--border)', boxShadow: '-4px 0 20px rgba(0,0,0,0.3)' }}>
          <BulkImportPanel
            lang={lang}
            existingWords={deckWords}
            onImport={handleBulkImport}
            onClose={handleClosePanel}
          />
        </div>
      )}

      {captureOpen && sidePanel === 'capture' && (
        <div
          style={{ position: 'fixed', inset: 0, background: 'rgba(2,6,23,0.55)', display: 'flex', alignItems: 'center', justifyContent: 'center', zIndex: 60, padding: 16 }}
          onClick={(e) => { if (e.target === e.currentTarget) handleClosePanel() }}
          onKeyDown={(e) => { if (e.key === 'Escape') handleClosePanel() }}
          role="dialog"
          aria-modal="true"
          tabIndex={-1}
        >
          <div>
            <CapturePanel
              lang={lang}
              data={panelData}
              existingWords={deckWords}
              onSave={handleSave}
              onUseExisting={handleSave}
              onClose={handleClosePanel}
            />
          </div>
        </div>
      )}
    </div>
  )
}

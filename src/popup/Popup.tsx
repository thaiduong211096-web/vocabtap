import { useState, useEffect, useRef, useMemo } from 'react'
import { Word, Settings, DEFAULT_SETTINGS, DEFAULT_DECK_ID } from '../shared/types'
import { initSync, onSyncStatusChanged, signOutGoogle, pushSettings, flushPendingSettingsPush, syncNow, type SyncStatus } from '../shared/sync'
import { getSettings, updateSettings } from '../shared/storage'
import { resolveAppLanguage, setDocumentLanguage } from '../shared/i18n'
import { getT } from '../shared/locales'
import { buildQuizPool, countReviewableWords } from '../shared/quizPool'
import { getDailyStatsRecord, summarizeDailyRecord, todayKey, type DailyStatsMap } from '../shared/dailyStats'
import { isWordReviewableByScheduler } from '../shared/rotatingScheduler'



function resolveTheme(theme: Settings['theme']): 'light' | 'dark' {
  if (theme === 'light' || theme === 'dark') return theme
  return window.matchMedia('(prefers-color-scheme: dark)').matches ? 'dark' : 'light'
}

function shuffleIds(ids: string[]): string[] {
  const copy = [...ids]
  for (let i = copy.length - 1; i > 0; i--) {
    const j = Math.floor(Math.random() * (i + 1))
    ;[copy[i], copy[j]] = [copy[j], copy[i]]
  }
  return copy
}

function ThemeIcon({ theme }: { theme: 'light' | 'dark' }) {
  if (theme === 'dark') {
    return (
      <svg width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2">
        <path d="M21 12.8A9 9 0 1 1 11.2 3a7 7 0 0 0 9.8 9.8z" />
      </svg>
    )
  }
  return (
    <svg width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2">
      <circle cx="12" cy="12" r="4" />
      <path d="M12 2v2M12 20v2M4.93 4.93l1.41 1.41M17.66 17.66l1.41 1.41M2 12h2M20 12h2M4.93 19.07l1.41-1.41M17.66 6.34l1.41-1.41" />
    </svg>
  )
}

function PowerIcon({ enabled }: { enabled: boolean }) {
  return (
    <svg width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2">
      <path d="M12 2v10" />
      <path d="M18.36 5.64a9 9 0 1 1-12.72 0" opacity={enabled ? 1 : 0.65} />
    </svg>
  )
}

// ---- Helpers ----
function isNewUnlearnedWord(word: Word, settings: Settings): boolean {
  const required = Math.max(1, settings.masteryStreakRequired || 3)
  const learnedCycles = word.stats.learnedCycles ?? 0
  const correctStreak = word.stats.correctStreak ?? 0
  return learnedCycles <= 0 && correctStreak < required
}

function countNewUnlearned(words: Word[], settings: Settings) {
  return words.filter(w => isNewUnlearnedWord(w, settings)).length
}

function computeStreak(words: Word[]) {
  const start = new Date(); start.setHours(0, 0, 0, 0)
  const dates = new Set(words.filter(w => w.stats.lastReviewedAt > 0).map(w => { const d = new Date(w.stats.lastReviewedAt); d.setHours(0,0,0,0); return d.getTime() }))
  let cur = dates.has(start.getTime()) ? start.getTime() : start.getTime() - 86400000
  let n = 0; while (dates.has(cur)) { n++; cur -= 86400000 }
  return n
}

// ---- Sub-components ----
function Toggle({ value, onChange }: { value: boolean; onChange: (v: boolean) => void }) {
  const toggle = () => onChange(!value)
  return (
    <div
      className={`toggle-track${value ? ' on' : ''}`}
      onClick={toggle}
      onKeyDown={(e) => { if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); toggle() } }}
      role="switch"
      aria-checked={value}
      tabIndex={0}
      style={{ flexShrink: 0 }}
    >
      <div className="toggle-thumb" />
    </div>
  )
}

function SegBtn<T extends string>({ options, value, onChange, labels }: { options: readonly T[]; value: T; onChange: (v: T) => void; labels: Record<string, string> }) {
  return (
    <div className="segmented-control">
      {options.map(o => (
        <button key={o} onClick={() => onChange(o)} className={value === o ? 'active' : undefined}>{labels[o]}</button>
      ))}
    </div>
  )
}

function NumInput({ value, onChange, min, max }: { value: number; onChange: (v: number) => void; min: number; max: number }) {
  return (
    <div style={{ display: 'flex', alignItems: 'center', gap: 3 }}>
      <button className="btn-stepper" onClick={() => onChange(Math.max(min, value - 1))}>-</button>
      <input type="number" value={value} min={min} max={max}
        onChange={e => { const v = parseInt(e.target.value); if (!isNaN(v)) onChange(Math.min(max, Math.max(min, v))) }}
        style={{ width: 32, textAlign: 'center', fontSize: '0.78rem', fontWeight: 700, background: 'var(--surface)', border: '1px solid var(--border)', borderRadius: 4, color: 'var(--text)', padding: '1px 0' }}
      />
      <button className="btn-stepper" onClick={() => onChange(Math.min(max, value + 1))}>+</button>
    </div>
  )
}

// ---- Main ----
export default function Popup() {
  const rootRef = useRef<HTMLDivElement | null>(null)
  const [words, setWords] = useState<Word[]>([])
  const [settings, setSettings] = useState<Settings>(DEFAULT_SETTINGS)
  const [loaded, setLoaded] = useState(false)
  const [syncStatus, setSyncStatus] = useState<SyncStatus | null>(null)
  const [signingIn, setSigningIn] = useState(false)
  const [showQuizLimitPicker, setShowQuizLimitPicker] = useState(false)
  const [todayStats, setTodayStats] = useState({ newLearnedCount: 0, reviewedCount: 0 })
  const settingsRef = useRef<Settings>(DEFAULT_SETTINGS)
  const savingRef = useRef(false)
  const prevQuizRef = useRef<{ quizEnabled: boolean; tabTriggerEnabled: boolean } | null>(null)
  const appLang = resolveAppLanguage(settings)
  const _t = getT(appLang)
  const lang = _t.popup
  const extra = _t.popup
  const settingsText = _t.settings

  useEffect(() => {
    const loadSettingsAndFilter = async () => {
      const localResult = await chrome.storage.local.get(['words'])
      setWords((localResult['words'] as Word[] | undefined) ?? [])
      const todayRecord = await getDailyStatsRecord(todayKey())
      const todaySnapshot = summarizeDailyRecord(todayRecord)
      setTodayStats({
        newLearnedCount: todaySnapshot.newLearnedCount,
        reviewedCount: todaySnapshot.reviewedCount,
      })
      const merged = await getSettings()
      settingsRef.current = merged
      setSettings(merged)
      setLoaded(true)
    }

    void loadSettingsAndFilter()

    const onStorageChanged = (changes: Record<string, chrome.storage.StorageChange>, areaName: string) => {
      if (areaName !== 'local') return
      if (changes['words']) {
        setWords((changes['words'].newValue as Word[] | undefined) ?? [])
      }
      if (changes['settings']) {
        if (savingRef.current) return
        void getSettings().then((merged) => {
          if (merged.updatedAt < settingsRef.current.updatedAt) return
          if (JSON.stringify(settingsRef.current) === JSON.stringify(merged)) return
          settingsRef.current = merged
          setSettings(merged)
        })
      }
      if (changes['dailyStats']) {
        const map = (changes['dailyStats'].newValue as DailyStatsMap | undefined) ?? {}
        const key = todayKey()
        const snapshot = summarizeDailyRecord(map[key] ?? {
          date: key,
          correctCount: 0,
          wrongCount: 0,
          reviewedWordIds: [],
          newWordIds: [],
          quizSessions: 0,
          words: {},
        })
        setTodayStats({
          newLearnedCount: snapshot.newLearnedCount,
          reviewedCount: snapshot.reviewedCount,
        })
      }
    }
    chrome.storage.onChanged.addListener(onStorageChanged)
    initSync()
    const unsubscribeSync = onSyncStatusChanged(setSyncStatus)
    // Flush any pending debounced settings push when the popup is about to
    // close so the last toggle is never silently dropped.
    const flushOnHide = () => { void flushPendingSettingsPush() }
    window.addEventListener('pagehide', flushOnHide)
    window.addEventListener('beforeunload', flushOnHide)
    return () => {
      chrome.storage.onChanged.removeListener(onStorageChanged)
      unsubscribeSync()
      window.removeEventListener('pagehide', flushOnHide)
      window.removeEventListener('beforeunload', flushOnHide)
      void flushPendingSettingsPush()
    }
  }, [])


  useEffect(() => {
    settingsRef.current = settings
    const media = window.matchMedia('(prefers-color-scheme: dark)')
    const applyTheme = () => {
      document.documentElement.setAttribute('data-theme', resolveTheme(settings.theme))
    }
    applyTheme()
    setDocumentLanguage(appLang)
    if (settings.theme !== 'auto') return
    media.addEventListener('change', applyTheme)
    return () => media.removeEventListener('change', applyTheme)
  }, [appLang, settings])

  async function save(patch: Partial<Settings>) {
    settingsRef.current = { ...settingsRef.current, ...patch, updatedAt: Date.now() }
    setSettings(settingsRef.current)
    savingRef.current = true
    try {
      const updated = await updateSettings(patch)
      settingsRef.current = updated
      setSettings(updated)
      // Debounced push: rapid toggles inside the popup coalesce into a
      // single Firestore write instead of one write per change.
      pushSettings(updated).catch(() => {})
      chrome.runtime.sendMessage({ type: 'SETTINGS_CHANGED' }).catch(() => {})
    } finally {
      savingRef.current = false
    }
  }


  function getNewUnlearnedWords(candidateWords: Word[]) {
    return candidateWords.filter(w => isNewUnlearnedWord(w, settings))
  }

  async function openQuiz(limit?: number, modeOverride?: Settings['autoQuizLearningMode']) {
    const now = Date.now()
    const deckId = settings.activeDeckId || DEFAULT_DECK_ID
    const filteredWords = words.filter(w => !w.deckId || w.deckId === deckId)
    const scopedWords = buildQuizPool(filteredWords, settings.autoQuizSelection)
    const quizMode = modeOverride ?? settings.autoQuizLearningMode
    const candidateWords = quizMode === 'learn'
      ? getNewUnlearnedWords(scopedWords)
      : scopedWords.filter((word) => isWordReviewableByScheduler(word, now))
    const candidateIds = candidateWords.map((word) => word.id)
    const shuffledCandidateIds = shuffleIds(candidateIds)
    const selectedIds = typeof limit === 'number' ? shuffledCandidateIds.slice(0, limit) : shuffledCandidateIds
    await chrome.storage.session.set({ quizFilter: { ids: selectedIds } })
    chrome.runtime.sendMessage({
      type: 'OPEN_QUIZ',
      forceNew: true,
      request: {
        source: 'manual',
        sessionMode: 'scheduled',
        count: selectedIds.length,
      },
    })
    window.close()
  }

  function openImportPopup() {
    const width = 980
    const height = 820
    const left = Math.max(0, Math.round((window.screen.availWidth - width) / 2))
    const top = Math.max(0, Math.round((window.screen.availHeight - height) / 2))
    chrome.windows.create({
      url: chrome.runtime.getURL('src/options/index.html') + '?popup=import',
      type: 'popup', width, height, left, top,
    })
    window.close()
  }

  async function openSingleImportPanel() {
    const width = 460
    const height = 680
    const left = Math.max(0, Math.round((window.screen.availWidth - width) / 2))
    const top = Math.max(0, Math.round((window.screen.availHeight - height) / 2))
    chrome.windows.create({
      url: chrome.runtime.getURL('src/options/index.html') + '?popup=capture',
      type: 'popup',
      width,
      height,
      left,
      top,
    })
    window.close()
  }

  function openSettingsPage() {
    chrome.tabs.create({ url: chrome.runtime.getURL('src/options/index.html') + '?tab=settings' })
    window.close()
  }

  async function handlePopupSync() {
    try {
      await syncNow()
    } catch {
      chrome.tabs.create({ url: chrome.runtime.getURL('src/options/index.html') + '?tab=sync' })
      window.close()
    }
  }

  async function handleSignIn() {
    setSigningIn(true)
    try {
      await chrome.runtime.sendMessage({ type: 'SIGN_IN_GOOGLE' })
    } finally {
      setSigningIn(false)
    }
  }


  function toggleTheme() {
    const nextTheme = resolveTheme(settings.theme) === 'dark' ? 'light' : 'dark'
    save({ theme: nextTheme })
  }

  function toggleLanguage() {
    const currentLang = resolveAppLanguage(settings)
    const nextLang = currentLang === 'en' ? 'vi' : 'en'
    save({ language: nextLang })
  }

  const nextInterfaceLang = resolveAppLanguage(settings) === 'en' ? 'VI' : 'EN'

  const deckWords = useMemo(() => {
    const deckId = settings.activeDeckId || DEFAULT_DECK_ID
    return words.filter(w => !w.deckId || w.deckId === deckId)
  }, [words, settings.activeDeckId])

  if (!loaded) return <div style={{ padding: 16, textAlign: 'center', color: 'var(--text-muted)', fontSize: '0.85rem' }}>{_t.common.loading}</div>

  const scopedWords = buildQuizPool(deckWords, settings.autoQuizSelection)
  const due = countReviewableWords(scopedWords)
  const streak = computeStreak(deckWords)
  const newUnlearnedCount = countNewUnlearned(deckWords, settings)
  const scopedNewUnlearnedCount = getNewUnlearnedWords(scopedWords).length
  const isLearnMode = settings.autoQuizLearningMode === 'learn'
  const setQuizLearningMode = (mode: Settings['autoQuizLearningMode']) => {
    if (settings.autoQuizLearningMode === mode) return
    save({ autoQuizLearningMode: mode })
    setShowQuizLimitPicker(false)
  }
  const startReviewQuiz = () => {
    if (due > 50) {
      setShowQuizLimitPicker(value => !value)
      return
    }
    void openQuiz(undefined, 'review')
  }

  const isLoggedIn = !!syncStatus?.uid
  const activeTheme = resolveTheme(settings.theme)

  return (
    <div ref={rootRef} className="popup-root">
      <style>{`
        @keyframes popup-auto-quiz-status-blink {
          0%, 100% { opacity: 1; transform: scale(1); }
          50% { opacity: 0.35; transform: scale(0.72); }
        }
      `}</style>

      {/* Header */}
      <div className="popup-card popup-header">
        <div className="popup-brand">
          <span className="popup-title">VocabTap</span>
          {streak > 0 && <span className="popup-streak">🔥 {streak}d</span>}
        </div>
        <div className="popup-icon-row">
          <button
            className="btn-icon"
            onClick={() => {
              const next = !settings.extensionEnabled
              if (!next) {
                prevQuizRef.current = { quizEnabled: settings.quizEnabled, tabTriggerEnabled: settings.tabTriggerEnabled }
                save({ extensionEnabled: false, quizEnabled: false, tabTriggerEnabled: false })
              } else {
                save({ extensionEnabled: true, ...(prevQuizRef.current ?? {}) })
                prevQuizRef.current = null
              }
            }}
            title={settings.extensionEnabled ? lang.extensionOnTitle : lang.extensionOffTitle}
            style={settings.extensionEnabled ? undefined : { color: 'var(--wrong)' }}
          >
            <PowerIcon enabled={settings.extensionEnabled} />
          </button>
          <button
            className="btn-icon"
            onClick={() => save({ highlightEnabled: !settings.highlightEnabled })}
            title={settings.highlightEnabled ? lang.highlightOnTitle : lang.highlightOffTitle}
            style={settings.highlightEnabled ? undefined : { color: 'var(--wrong)' }}
          >
            <svg width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2">
              <path d="M12 20h9"/><path d="M16.5 3.5a2.121 2.121 0 0 1 3 3L7 19l-4 1 1-4L16.5 3.5z"/>
            </svg>
          </button>
          <button className="btn-icon" onClick={toggleTheme} title={activeTheme === 'dark' ? lang.themeToLightTitle : lang.themeToDarkTitle}>
            <ThemeIcon theme={activeTheme} />
          </button>
          <button className="btn-icon" onClick={toggleLanguage} title={lang.switchInterfaceTo(nextInterfaceLang)}>
            {nextInterfaceLang}
          </button>
          <button className="btn-icon" onClick={openSettingsPage} title={lang.settingsTitle}>
            <svg width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2">
              <circle cx="12" cy="12" r="3" />
              <path d="M19.4 15a1.65 1.65 0 0 0 .33 1.82l.06.06a2 2 0 1 1-2.83 2.83l-.06-.06A1.65 1.65 0 0 0 15 19.4a1.65 1.65 0 0 0-1 .6 1.65 1.65 0 0 1-2 0 1.65 1.65 0 0 0-1-.6 1.65 1.65 0 0 0-1.82.33l-.06.06a2 2 0 1 1-2.83-2.83l.06-.06A1.65 1.65 0 0 0 4.6 15a1.65 1.65 0 0 0-.6-1 1.65 1.65 0 0 1 0-2 1.65 1.65 0 0 0 .6-1 1.65 1.65 0 0 0-.33-1.82l-.06-.06a2 2 0 1 1 2.83-2.83l.06.06A1.65 1.65 0 0 0 9 4.6a1.65 1.65 0 0 0 1-.6 1.65 1.65 0 0 1 2 0 1.65 1.65 0 0 0 1 .6 1.65 1.65 0 0 0 1.82-.33l.06-.06a2 2 0 1 1 2.83 2.83l-.06.06A1.65 1.65 0 0 0 19.4 9c.24.32.44.67.6 1a1.65 1.65 0 0 1 0 2c-.16.33-.36.68-.6 1z" />
            </svg>
          </button>
        </div>
      </div>

      {/* Stats */}
      <div className="popup-card popup-stats">
        {[
          { v: deckWords.length, l: lang.total, c: 'var(--accent)' },
          { v: newUnlearnedCount, l: lang.newWordsStat, c: 'var(--text-muted)' },
          { v: todayStats.newLearnedCount, l: lang.learnedTodayStat, c: '#a78bfa' },
          { v: todayStats.reviewedCount, l: lang.reviewedTodayStat, c: 'var(--accent)' },
        ].map(({ v, l, c }) => (
          <div key={l} className="stat-item">
            <div className="stat-value" style={{ color: c, fontSize: '1rem' }}>{v}</div>
            <div className="stat-label" style={{ fontSize: '0.56rem' }}>{l}</div>
          </div>
        ))}
      </div>

      {/* Manual review: separate from auto quiz learning mode */}
      <div className="popup-card popup-card-padding">
        <button
          className="btn-quiz"
          onClick={startReviewQuiz}
          title={lang.reviewNowTitle}
          style={{
            width: '100%',
            padding: '8px 10px',
            fontSize: '0.82rem',
            fontWeight: 950,
            lineHeight: 1.15,
            background: 'var(--accent)',
            color: 'white',
            borderColor: 'var(--accent)',
          }}
        >
          🔁 {lang.reviewNow}{due > 0 ? ` (${due})` : ''}
        </button>
        {showQuizLimitPicker && due > 50 && (
          <div className="popup-review-picker">
            <div className="popup-review-picker-title">{extra.reviewChoice}</div>
            <div className="popup-review-picker-actions">
              <button onClick={() => { void openQuiz(20, 'review') }}>{extra.review20}</button>
              <button onClick={() => { void openQuiz(50, 'review') }}>{extra.review50}</button>
              <button onClick={() => { void openQuiz(undefined, 'review') }}>{extra.reviewAll} ({due})</button>
            </div>
          </div>
        )}
      </div>

      {/* Auto quiz settings */}
      <div className="popup-card popup-quiz-settings">
        {/* Auto quiz learning mode: synchronized with Settings > Quiz */}
        <div
          className="popup-muted-label"
          style={{
            marginTop: 8,
            marginBottom: 6,
            display: 'flex',
            alignItems: 'center',
            justifyContent: 'flex-start',
            gap: 6,
            width: '100%',
          }}
        >
          <span style={{ flex: '0 0 auto' }}>{lang.autoQuizMode}</span>
          <span
            aria-hidden="true"
            title={settings.quizEnabled ? lang.autoQuizOn : lang.autoQuizOff}
            style={{
              width: 8,
              height: 8,
              borderRadius: '999px',
              background: settings.quizEnabled ? 'var(--correct)' : 'var(--wrong)',
              boxShadow: settings.quizEnabled
                ? '0 0 0 3px color-mix(in srgb, var(--correct) 18%, transparent), 0 0 10px var(--correct)'
                : '0 0 0 3px color-mix(in srgb, var(--wrong) 18%, transparent), 0 0 10px var(--wrong)',
              flexShrink: 0,
              animation: settings.quizEnabled ? 'popup-auto-quiz-status-blink 1.1s ease-in-out infinite' : 'none',
            }}
          />
        </div>
        <div className="popup-row" style={{ gap: 6, alignItems: 'stretch', marginBottom: 7 }}>
          <button
            onClick={() => setQuizLearningMode('review')}
            title={lang.switchToReviewMode}
            className={isLearnMode ? 'popup-import-btn' : 'btn-quiz'}
            style={{
              flex: '1 1 0',
              width: 'auto',
              padding: '7px 6px',
              fontSize: '0.76rem',
              fontWeight: 900,
              lineHeight: 1.15,
              borderColor: isLearnMode ? 'var(--border)' : 'var(--accent)',
            }}
          >
            🔁 {lang.reviewMode} ({due})
          </button>
          <button
            onClick={() => setQuizLearningMode('learn')}
            title={lang.switchToLearnMode}
            className={isLearnMode ? 'btn-quiz' : 'popup-import-btn'}
            style={{
              flex: '1 1 0',
              width: 'auto',
              padding: '7px 6px',
              fontSize: '0.76rem',
              fontWeight: 900,
              lineHeight: 1.15,
              borderColor: isLearnMode ? 'var(--accent)' : 'var(--border)',
            }}
          >
            📘 {lang.learnNewMode} ({scopedNewUnlearnedCount})
          </button>
        </div>
        <div className="popup-row">
          <span className="popup-muted-label">{lang.mode}</span>
          <SegBtn options={['jp-vn', 'vn-jp', 'mixed'] as const} value={settings.defaultQuizMode === 'free-writing' ? 'mixed' : settings.defaultQuizMode} onChange={v => save({ defaultQuizMode: v })} labels={lang.modes} />
        </div>

        <div className="popup-row">
          <span className="popup-muted-label">{settingsText.answerType}</span>
          <SegBtn
            options={['multiple-choice', 'text-input'] as const}
            value={settings.answerInputType}
            onChange={v => save({ answerInputType: v })}
            labels={settingsText.answerOpts}
          />
        </div>

        <div className="popup-stepper-grid">
          <div className="popup-stepper-cell">
            <span className="popup-muted-label" style={{ whiteSpace: 'nowrap' }}>{lang.count}</span>
            <NumInput value={settings.questionsPerSession} min={1} max={50} onChange={v => save({ questionsPerSession: v })} />
          </div>
          <div className="popup-stepper-cell">
            <span className="popup-muted-label" style={{ whiteSpace: 'nowrap' }}>{lang.mins}</span>
            <NumInput value={settings.intervalMinutes} min={1} max={60} onChange={v => save({ intervalMinutes: v })} />
          </div>
        </div>

        <div className="popup-toggle-grid">
          <div className="popup-toggle-cell">
            <span style={{ color: 'var(--text-muted)', fontSize: '0.68rem' }}>{lang.auto}</span>
            <Toggle value={settings.quizEnabled} onChange={v => save({ quizEnabled: v, ...(!settings.extensionEnabled && v ? { extensionEnabled: true } : {}) })} />
          </div>
          <div className="popup-v-divider" />
          <div className="popup-toggle-cell">
            <span style={{ color: 'var(--text-muted)', fontSize: '0.68rem' }}>{lang.tabSwitch}</span>
            <Toggle value={settings.tabTriggerEnabled} onChange={v => save({ tabTriggerEnabled: v, ...(!settings.extensionEnabled && v ? { extensionEnabled: true } : {}) })} />
          </div>
        </div>

        {/* Import buttons */}
        <div className="popup-import-row">
          <button onClick={() => { void openSingleImportPanel() }} className="popup-import-btn">{lang.importSingle}</button>
          <button onClick={openImportPopup} className="popup-import-btn">{lang.importBulk}</button>
        </div>
      </div>

      {/* Auth - compact */}
      <div className="popup-card popup-card-padding">
        {isLoggedIn ? (
          <div className="popup-row" style={{ gap: 8 }}>
            <span className="popup-auth-text">
              <span style={{ color: 'var(--correct)' }}>●</span> {syncStatus?.email}
            </span>
            <button onClick={() => { void handlePopupSync() }} className="popup-auth-link">
              Sync
            </button>
            <button onClick={() => signOutGoogle()} className="popup-auth-link">
              {lang.logout}
            </button>
          </div>
        ) : (
          <button onClick={() => { void handleSignIn() }} disabled={signingIn} className="popup-signin-btn">
            <svg width="10" height="10" viewBox="0 0 48 48">
              <path fill="#EA4335" d="M24 9.5c3.54 0 6.71 1.22 9.21 3.6l6.85-6.85C35.9 2.38 30.47 0 24 0 14.62 0 6.51 5.38 2.56 13.22l7.98 6.19C12.43 13.72 17.74 9.5 24 9.5z"/>
              <path fill="#4285F4" d="M46.98 24.55c0-1.57-.15-3.09-.38-4.55H24v9.02h12.94c-.58 2.96-2.26 5.48-4.78 7.18l7.73 6c4.51-4.18 7.09-10.36 7.09-17.65z"/>
              <path fill="#FBBC05" d="M10.53 28.59c-.48-1.45-.76-2.99-.76-4.59s.27-3.14.76-4.59l-7.98-6.19C.92 16.46 0 20.12 0 24c0 3.88.92 7.54 2.56 10.78l7.97-6.19z"/>
              <path fill="#34A853" d="M24 48c6.48 0 11.93-2.13 15.89-5.81l-7.73-6c-2.15 1.45-4.92 2.3-8.16 2.3-6.26 0-11.57-4.22-13.47-9.91l-7.98 6.19C6.51 42.62 14.62 48 24 48z"/>
            </svg>
            {signingIn ? '...' : lang.login}
          </button>
        )}
      </div>

    </div>
  )
}

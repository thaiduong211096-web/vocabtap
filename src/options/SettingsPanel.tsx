import { useState, useEffect, useRef, useCallback } from 'react'
import { doc, increment, onSnapshot, setDoc, updateDoc } from 'firebase/firestore'
import type { Settings, Deck, LanguageCode } from '../shared/types'
import { DEFAULT_SETTINGS, DEFAULT_DECK_ID } from '../shared/types'
import { getSettings, getWords, setWords, getDecks, setDecks, updateSettings } from '../shared/storage'
import { resolveAppLanguage, getLanguageName, LANGUAGE_NAMES, APP_LANGS, type AppLang } from '../shared/i18n'
import { getT } from '../shared/locales'
import { resetWordsLearningProgress } from '../shared/learningProgress'
import { pushVocabularyDeltaNow } from '../shared/sync'
import { DONATE_URL, getReviewUrl, hasDonateUrl, hasReviewUrl, openExternalUrl } from '../shared/links'
import { resolveSpeechLanguage, speakText } from '../shared/tts'
import { downloadAndImportDictionaryPack, fetchDictionaryPackManifest, formatPackSize, type RemoteDictionaryPackMeta } from '../shared/dictionaryPacks'
import { getInstalledDictionaryPacks, removeDictionaryPack, type InstalledDictionaryPack } from '../shared/dictionaryPacksDb'
import { db } from '../shared/firebase'

// ---- Helpers ----

function Toggle({ value, onChange }: { value: boolean; onChange: (v: boolean) => void }) {
  const toggle = () => onChange(!value)
  return (
    <div
      role="switch"
      aria-checked={value}
      tabIndex={0}
      onClick={toggle}
      onKeyDown={(e) => { if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); toggle() } }}
      style={{
        position: 'relative',
        display: 'inline-flex',
        width: 36,
        height: 20,
        borderRadius: 10,
        background: value ? 'var(--accent)' : 'var(--border)',
        cursor: 'pointer',
        flexShrink: 0,
        transition: 'background 0.2s',
      }}
    >
      <div style={{
        position: 'absolute',
        top: 3,
        left: value ? 19 : 3,
        width: 14,
        height: 14,
        borderRadius: '50%',
        background: '#fff',
        transition: 'left 0.2s',
      }} />
    </div>
  )
}

function Row({
  label,
  hint,
  children,
}: {
  label: string
  hint?: string
  children: React.ReactNode
}) {
  return (
    <div style={{
      display: 'flex',
      alignItems: 'center',
      justifyContent: 'space-between',
      padding: '10px 0',
      borderBottom: '1px solid var(--border)',
      gap: '16px',
    }}>
      <div style={{ flex: 1, minWidth: 0 }}>
        <div style={{ fontSize: '0.88rem', fontWeight: 500 }}>{label}</div>
        {hint && <div style={{ fontSize: '0.75rem', color: 'var(--text-muted)', marginTop: 2 }}>{hint}</div>}
      </div>
      <div style={{ flexShrink: 0 }}>{children}</div>
    </div>
  )
}

function NumberControl({
  value,
  min,
  max,
  step = 1,
  unit,
  onChange,
}: {
  value: number
  min: number
  max: number
  step?: number
  unit?: string
  onChange: (value: number) => void
}) {
  const clamp = (next: number) => Math.max(min, Math.min(max, next))
  const apply = (next: number) => onChange(clamp(Number.isFinite(next) ? next : min))
  const buttonStyle: React.CSSProperties = {
    width: 30,
    height: 30,
    borderRadius: 10,
    border: '1px solid color-mix(in srgb, var(--accent) 28%, var(--border))',
    background: 'color-mix(in srgb, var(--accent) 12%, var(--surface))',
    color: 'var(--accent)',
    cursor: 'pointer',
    fontSize: '1rem',
    fontWeight: 900,
    lineHeight: 1,
  }

  return (
    <div style={{ display: 'inline-flex', alignItems: 'center', gap: 8 }}>
      <div style={{
        display: 'inline-flex',
        alignItems: 'center',
        gap: 6,
        padding: 4,
        borderRadius: 14,
        border: '1px solid color-mix(in srgb, var(--accent) 26%, var(--border))',
        background: 'linear-gradient(135deg, color-mix(in srgb, var(--surface-soft) 92%, var(--accent) 8%), var(--surface))',
        boxShadow: 'inset 0 1px 0 rgba(255,255,255,0.04)',
      }}>
        <button type="button" onClick={() => apply(value - step)} style={buttonStyle} aria-label="Decrease">-</button>
        <input
          type="number"
          min={min}
          max={max}
          step={step}
          value={value}
          onChange={(e) => apply(parseInt(e.target.value) || min)}
          style={{
            width: 48,
            height: 30,
            padding: 0,
            border: 'none',
            background: 'transparent',
            color: 'var(--text)',
            fontSize: '0.95rem',
            fontWeight: 900,
            textAlign: 'center',
            fontVariantNumeric: 'tabular-nums',
          }}
        />
        <button type="button" onClick={() => apply(value + step)} style={buttonStyle} aria-label="Increase">+</button>
      </div>
      {unit && <span style={{ minWidth: 28, color: 'var(--text-muted)', fontSize: '0.85rem', fontWeight: 700 }}>{unit}</span>}
    </div>
  )
}
function Section({ title, subtitle, children, noCard }: { title: string; subtitle?: string; children: React.ReactNode; noCard?: boolean }) {
  return (
    <div style={{ marginBottom: 32 }}>
      <div style={{ marginBottom: 10 }}>
        <div style={{ fontSize: '1rem', fontWeight: 700, color: 'var(--text)' }}>{title}</div>
        {subtitle && <div style={{ fontSize: '0.78rem', color: 'var(--text-muted)', marginTop: 2 }}>{subtitle}</div>}
      </div>
      {noCard ? children : (
        <div style={{
          borderRadius: 12,
          border: '1px solid var(--border)',
          background: 'var(--surface)',
          padding: '2px 16px',
        }}>
          {children}
        </div>
      )}
    </div>
  )
}

const selectStyle: React.CSSProperties = {
  padding: '5px 8px',
  background: 'var(--surface)',
  border: '1px solid var(--border)',
  borderRadius: 5,
  color: 'var(--text)',
  fontSize: '0.85rem',
  cursor: 'pointer',
  outline: 'none',
}

const volumeRangeStyle: React.CSSProperties = {
  width: 170,
  accentColor: 'var(--accent)',
  cursor: 'pointer',
  margin: 0,
  padding: 0,
  display: 'block',
  boxSizing: 'border-box',
}


const PRONUNCIATION_PREVIEW_WORDS: Record<Exclude<Settings['pronunciationLanguage'], 'auto'>, string[]> = {
  'ja-JP': ['ありがとう', '勉強', '日本語', 'こんにちは', '友達'],
  'en-US': ['hello', 'vocabulary', 'practice', 'learning', 'support'],
  'vi-VN': ['xin chào', 'từ vựng', 'học tập', 'cảm ơn', 'luyện tập'],
  'ko-KR': ['안녕하세요', '공부', '친구', '감사합니다', '단어'],
  'zh-CN': ['你好', '学习', '朋友', '谢谢', '词汇'],
  'fr-FR': ['bonjour', 'merci', 'vocabulaire', 'apprendre', 'ami'],
  'de-DE': ['hallo', 'danke', 'Wortschatz', 'lernen', 'Freund'],
  'es-ES': ['hola', 'gracias', 'vocabulario', 'aprender', 'amigo'],
  'it-IT': ['ciao', 'grazie', 'vocabolario', 'imparare', 'amico'],
}

const DONATE_SUPPORT_STORAGE_KEY = 'donateSupport'
const DONATE_SUPPORTER_BASE_COUNT = 14
const DONATE_SUPPORTER_COUNTER_COLLECTION = 'publicSupportCounters'
const DONATE_SUPPORTER_COUNTER_DOC_ID = 'donate'

interface DonateSupportState {
  donated: boolean
  thankedAt: number
}

const DEFAULT_DONATE_SUPPORT_STATE: DonateSupportState = {
  donated: false,
  thankedAt: 0,
}

function sanitizeDonateSupportState(value?: Partial<DonateSupportState>): DonateSupportState {
  return {
    donated: value?.donated === true,
    thankedAt: typeof value?.thankedAt === 'number' && Number.isFinite(value.thankedAt) ? value.thankedAt : 0,
  }
}

function diffSettings(base: Settings, next: Settings): Partial<Settings> {
  return Object.fromEntries(
    Object.keys(next)
      .filter((key) => JSON.stringify(base[key as keyof Settings]) !== JSON.stringify(next[key as keyof Settings]))
      .map((key) => [key, next[key as keyof Settings]]),
  ) as Partial<Settings>
}

// ---- Sidebar sections ----
const SECTION_IDS = ['support', 'decks', 'extension', 'ui', 'quiz', 'quiz-mode', 'mastery', 'dict'] as const
type SectionId = typeof SECTION_IDS[number]

const SECTION_LABELS_VI: Record<SectionId, string> = { support: 'Ủng hộ', decks: 'Bộ từ', extension: 'Extension', ui: 'Giao diện', quiz: 'Quiz', 'quiz-mode': 'Chế độ quiz', mastery: 'Ngưỡng thuộc', dict: 'Từ điển' }
const SECTION_LABELS_EN: Record<SectionId, string> = { support: 'Support', decks: 'Decks', extension: 'Extension', ui: 'Interface', quiz: 'Quiz', 'quiz-mode': 'Quiz mode', mastery: 'Mastery', dict: 'Dictionary' }
const SECTION_LABELS_ZH: Record<SectionId, string> = { support: '支持', decks: '词组', extension: '扩展', ui: '界面', quiz: '测验', 'quiz-mode': '测验模式', mastery: '掌握度', dict: '词典' }
const SECTION_LABELS_JA: Record<SectionId, string> = { support: 'サポート', decks: 'デッキ', extension: '拡張機能', ui: 'インターフェース', quiz: 'クイズ', 'quiz-mode': 'クイズモード', mastery: '習得度', dict: '辞書' }
const SECTION_LABELS_KO: Record<SectionId, string> = { support: '후원', decks: '단어 묶음', extension: '확장 기능', ui: '인터페이스', quiz: '퀴즈', 'quiz-mode': '퀴즈 모드', mastery: '숙달도', dict: '사전' }

const SECTION_LABELS: Record<AppLang, Record<SectionId, string>> = {
  vi: SECTION_LABELS_VI,
  en: SECTION_LABELS_EN,
  zh: SECTION_LABELS_ZH,
  ja: SECTION_LABELS_JA,
  ko: SECTION_LABELS_KO,
  fr: SECTION_LABELS_EN,
  de: SECTION_LABELS_EN,
  es: SECTION_LABELS_EN,
  it: SECTION_LABELS_EN,
  th: SECTION_LABELS_EN,
  pt: SECTION_LABELS_EN,
  ru: SECTION_LABELS_EN,
  ar: SECTION_LABELS_EN,
}

const SECTION_ICONS: Record<SectionId, string> = {
  support: '❤️', decks: '📚', extension: '🧩', ui: '🎨', quiz: '📝', 'quiz-mode': '⚙️', mastery: '📊', dict: '📖',
}

// ---- Component ----

export default function SettingsPanel() {
  const [s, setS] = useState<Settings>(DEFAULT_SETTINGS)
  const [draft, setDraft] = useState<Settings>(DEFAULT_SETTINGS)
  const [saved, setSaved] = useState(false)
  const [resettingProgress, setResettingProgress] = useState(false)
  const [showDonateQr, setShowDonateQr] = useState(false)
  const [decks, setDecksState] = useState<Deck[]>([])
  const [showNewDeck, setShowNewDeck] = useState(false)
  const [newDeckName, setNewDeckName] = useState('')
  const [newDeckSource, setNewDeckSource] = useState<LanguageCode>('en')
  const [newDeckTarget, setNewDeckTarget] = useState<LanguageCode>('vi')
  const [remotePacks, setRemotePacks] = useState<RemoteDictionaryPackMeta[]>([])
  const [installedPacks, setInstalledPacks] = useState<InstalledDictionaryPack[]>([])
  const [packLoadingId, setPackLoadingId] = useState<string | null>(null)
  const [packProgress, setPackProgress] = useState<Record<string, number>>({})
  const [packResult, setPackResult] = useState<string | null>(null)
  const [packIsError, setPackIsError] = useState(false)
  const [donateSupportState, setDonateSupportState] = useState<DonateSupportState>(DEFAULT_DONATE_SUPPORT_STATE)
  const [remoteSupporterCount, setRemoteSupporterCount] = useState(DONATE_SUPPORTER_BASE_COUNT)
  const settingsRef = useRef<Settings>(DEFAULT_SETTINGS)
  const draftRef = useRef<Settings>(DEFAULT_SETTINGS)
  const popupSoundFileInputRef = useRef<HTMLInputElement | null>(null)
  const donateQrUrl = chrome.runtime.getURL('icons/donate QR.png')
  const [activeSection, setActiveSection] = useState<SectionId>('support')
  const [highlightSection, setHighlightSection] = useState<SectionId | null>(null)
  const contentRef = useRef<HTMLDivElement | null>(null)
  const sectionRefs = useRef<Partial<Record<SectionId, HTMLDivElement | null>>>({})
  const scrollLockRef = useRef(false)
  const supporterCount = Math.max(DONATE_SUPPORTER_BASE_COUNT, remoteSupporterCount)

  const scrollToSection = useCallback((id: SectionId) => {
    scrollLockRef.current = true
    setActiveSection(id)
    setHighlightSection(id)
    sectionRefs.current[id]?.scrollIntoView({ behavior: 'smooth', block: 'start' })
    setTimeout(() => { scrollLockRef.current = false }, 800)
    setTimeout(() => setHighlightSection(null), 1600)
  }, [])

  useEffect(() => {
    const container = contentRef.current
    if (!container) return
    const handleScroll = () => {
      if (scrollLockRef.current) return
      const containerRect = container.getBoundingClientRect()
      const threshold = containerRect.top + containerRect.height * 0.28
      let active: SectionId = SECTION_IDS[0]
      for (const id of SECTION_IDS) {
        const el = sectionRefs.current[id]
        if (!el) continue
        if (el.getBoundingClientRect().top <= threshold) active = id
      }
      setActiveSection(active)
    }
    container.addEventListener('scroll', handleScroll, { passive: true })
    handleScroll()
    return () => container.removeEventListener('scroll', handleScroll)
  }, [])

  useEffect(() => {
    settingsRef.current = s
  }, [s])

  useEffect(() => {
    let mounted = true
    chrome.storage.local.get(DONATE_SUPPORT_STORAGE_KEY)
      .then((result) => {
        if (!mounted) return
        setDonateSupportState(sanitizeDonateSupportState(result[DONATE_SUPPORT_STORAGE_KEY] as Partial<DonateSupportState> | undefined))
      })
      .catch(() => {})
    return () => {
      mounted = false
    }
  }, [])

  useEffect(() => {
    const counterRef = doc(db, DONATE_SUPPORTER_COUNTER_COLLECTION, DONATE_SUPPORTER_COUNTER_DOC_ID)
    return onSnapshot(counterRef, (snapshot) => {
      const count = snapshot.data()?.count
      setRemoteSupporterCount(typeof count === 'number' && Number.isFinite(count) ? count : DONATE_SUPPORTER_BASE_COUNT)
    }, () => {
      setRemoteSupporterCount(DONATE_SUPPORTER_BASE_COUNT)
    })
  }, [])

  const markDonated = useCallback(async () => {
    if (donateSupportState.donated) return
    const next = sanitizeDonateSupportState({ donated: true, thankedAt: Date.now() })
    setDonateSupportState(next)
    await chrome.storage.local.set({ [DONATE_SUPPORT_STORAGE_KEY]: next })

    const counterRef = doc(db, DONATE_SUPPORTER_COUNTER_COLLECTION, DONATE_SUPPORTER_COUNTER_DOC_ID)
    try {
      await updateDoc(counterRef, {
        count: increment(1),
        updatedAt: Date.now(),
      })
    } catch (err) {
      await setDoc(counterRef, {
        count: DONATE_SUPPORTER_BASE_COUNT + 1,
        updatedAt: Date.now(),
      }, { merge: true })
    }
  }, [donateSupportState.donated])

  useEffect(() => {
    draftRef.current = draft
  }, [draft])

  useEffect(() => {
    getSettings().then(v => { setS(v); setDraft(v) })
    getDecks().then(setDecksState)
    getInstalledDictionaryPacks().then(setInstalledPacks).catch(() => setInstalledPacks([]))
    fetchDictionaryPackManifest().then(manifest => setRemotePacks(manifest.packs)).catch(() => setRemotePacks([]))

    const onStorageChanged = (changes: Record<string, chrome.storage.StorageChange>, areaName: string) => {
      if (areaName !== 'local') return
      if (changes['decks']) setDecksState((changes['decks'].newValue as Deck[] | undefined) ?? [])
      if (!changes['settings']) return
      const latest = { ...DEFAULT_SETTINGS, ...(changes['settings'].newValue as Partial<Settings> | undefined) }
      setS(latest)
      const isEditing = JSON.stringify(draftRef.current) !== JSON.stringify(settingsRef.current)
      if (!isEditing) {
        setDraft(latest)
      } else if (draftRef.current.extensionEnabled !== latest.extensionEnabled) {
        setDraft(prev => ({ ...prev, extensionEnabled: latest.extensionEnabled }))
      }
    }
    chrome.storage.onChanged.addListener(onStorageChanged)
    return () => chrome.storage.onChanged.removeListener(onStorageChanged)
  }, [])

  const appLang = resolveAppLanguage(draft)
  const locale = getT(appLang)
  const t = locale.settings
  const popupT = locale.popup
  const installedPackIds = new Set(installedPacks.map(pack => pack.id))
  const dictionaryPackGroups = (['vi', 'ja', 'zh', 'ko', 'en'] as LanguageCode[])
    .map(sourceLang => ({
      sourceLang,
      packs: remotePacks
        .filter(pack => pack.sourceLang === sourceLang)
        .sort((a, b) => a.targetLang.localeCompare(b.targetLang) || a.label.localeCompare(b.label)),
    }))
    .filter(group => group.packs.length > 0)

  function update(patch: Partial<Settings>) {
    setDraft(prev => ({ ...prev, ...patch }))
  }

  async function handleDownloadPack(pack: RemoteDictionaryPackMeta) {
    setPackLoadingId(pack.id)
    setPackResult(null)
    setPackIsError(false)
    setPackProgress(prev => ({ ...prev, [pack.id]: 0 }))
    try {
      await downloadAndImportDictionaryPack(pack, pct => setPackProgress(prev => ({ ...prev, [pack.id]: pct })))
      const installed = await getInstalledDictionaryPacks()
      setInstalledPacks(installed)
      setPackResult(t.packDownloaded(pack.label))
    } catch (err) {
      setPackIsError(true)
      setPackResult(`${t.errorPrefix}: ${err instanceof Error ? err.message : String(err)}`)
    } finally {
      setPackLoadingId(null)
      setPackProgress(prev => {
        const next = { ...prev }
        delete next[pack.id]
        return next
      })
    }
  }

  async function handleRemovePack(packId: string) {
    setPackLoadingId(packId)
    setPackResult(null)
    setPackIsError(false)
    try {
      await removeDictionaryPack(packId)
      const installed = await getInstalledDictionaryPacks()
      setInstalledPacks(installed)
      setPackResult(t.packRemoved(packId))
    } catch (err) {
      setPackIsError(true)
      setPackResult(`${t.errorPrefix}: ${err instanceof Error ? err.message : String(err)}`)
    } finally {
      setPackLoadingId(null)
    }
  }

  function playBuiltInPopupPreview(type: 'default' | 'notification', volumePercent: number) {
    const normalized = Math.max(0, Math.min(100, volumePercent)) / 100
    if (normalized <= 0) return
    try {
      const AudioCtx = window.AudioContext || (window as typeof window & { webkitAudioContext?: typeof AudioContext }).webkitAudioContext
      if (!AudioCtx) return
      const ctx = new AudioCtx()
      const now = ctx.currentTime
      const gain = ctx.createGain()
      gain.connect(ctx.destination)
      gain.gain.setValueAtTime(0.0001, now)
      gain.gain.exponentialRampToValueAtTime(Math.max(0.0001, normalized * 1.36), now + 0.02)
      gain.gain.exponentialRampToValueAtTime(0.0001, now + 0.35)

      const osc1 = ctx.createOscillator()
      osc1.type = 'sine'
      osc1.frequency.setValueAtTime(type === 'notification' ? 740 : 660, now)
      osc1.frequency.linearRampToValueAtTime(type === 'notification' ? 980 : 820, now + 0.12)
      osc1.connect(gain)
      osc1.start(now)
      osc1.stop(now + 0.2)

      if (type === 'notification') {
        const osc2 = ctx.createOscillator()
        osc2.type = 'triangle'
        osc2.frequency.setValueAtTime(1240, now + 0.16)
        osc2.connect(gain)
        osc2.start(now + 0.16)
        osc2.stop(now + 0.33)
      }

      window.setTimeout(() => { void ctx.close().catch(() => {}) }, 450)
    } catch {
      // Ignore playback errors in settings preview.
    }
  }

  function playPopupSoundPreview() {
    if (!draft.popupCustomSoundEnabled) return
    if (draft.popupSoundType === 'custom' && draft.popupCustomSoundDataUrl) {
      try {
        const audio = new Audio(draft.popupCustomSoundDataUrl)
        const normalized = Math.max(0, Math.min(100, draft.popupSoundVolume)) / 100
        audio.volume = normalized * normalized
        void audio.play().catch(() => {})
      } catch {
        // Ignore preview errors.
      }
      return
    }
    playBuiltInPopupPreview(
      draft.popupSoundType === 'default' ? 'default' : 'notification',
      draft.popupSoundVolume,
    )
  }

  function playPronunciationPreview() {
    const selectedLang = draft.pronunciationLanguage
    const sampleLang = selectedLang === 'auto'
      ? (['ja-JP', 'en-US', 'vi-VN'][Math.floor(Math.random() * 3)] as Exclude<Settings['pronunciationLanguage'], 'auto'>)
      : selectedLang
    const samples = PRONUNCIATION_PREVIEW_WORDS[sampleLang]
    const text = samples[Math.floor(Math.random() * samples.length)]
    void speakText(text, {
      volumePercent: draft.pronunciationVolume,
      lang: selectedLang === 'auto' ? resolveSpeechLanguage(text) : selectedLang,
      rate: 0.9,
    })
  }

  function handlePopupSoundFileChange(file?: File | null) {
    if (!file) return
    const maxBytes = 1024 * 1024
    if (file.size > maxBytes) {
      window.alert(t.popupSoundTooLarge)
      if (popupSoundFileInputRef.current) popupSoundFileInputRef.current.value = ''
      return
    }
    const reader = new FileReader()
    reader.onload = () => {
      const dataUrl = typeof reader.result === 'string' ? reader.result : ''
      update({
        popupSoundType: 'custom',
        popupCustomSoundDataUrl: dataUrl,
        popupCustomSoundName: file.name,
      })
    }
    reader.readAsDataURL(file)
  }

  async function save() {
    const patch = diffSettings(s, draft)
    const updated = Object.keys(patch).length === 0 ? s : await updateSettings(patch)
    setS(updated)
    setDraft(updated)
    chrome.runtime.sendMessage({ type: 'SETTINGS_CHANGED' }).catch(() => {})
    setSaved(true)
    setTimeout(() => setSaved(false), 1500)
  }

  const isDirty = JSON.stringify(draft) !== JSON.stringify(s)

  const sectionLabels = SECTION_LABELS[appLang]

  return (
    <div style={{ display: 'flex', gap: 0, maxWidth: 820, width: '100%', paddingBottom: isDirty || saved ? 64 : 0 }}>

      {/* ---- Sidebar nav ---- */}
      <nav style={{
        width: 160,
        flexShrink: 0,
        position: 'sticky',
        top: 0,
        alignSelf: 'flex-start',
        paddingRight: 12,
        borderRight: '1px solid var(--border)',
        display: 'flex',
        flexDirection: 'column',
        gap: 1,
      }}>
        {SECTION_IDS.map(id => (
          <button
            key={id}
            onClick={() => scrollToSection(id)}
            style={{
              display: 'flex',
              alignItems: 'center',
              gap: 8,
              width: '100%',
              padding: '7px 12px',
              background: activeSection === id ? 'color-mix(in srgb, var(--accent) 14%, var(--surface))' : 'transparent',
              border: 'none',
              borderRadius: 8,
              color: activeSection === id ? 'var(--accent)' : 'var(--text-muted)',
              fontWeight: activeSection === id ? 700 : 500,
              fontSize: '0.78rem',
              cursor: 'pointer',
              textAlign: 'left',
              transition: 'background-color 0.15s, color 0.15s, border-color 0.15s',
              whiteSpace: 'nowrap',
            }}
          >
            <span style={{ fontSize: '0.82rem', width: 18, textAlign: 'center', flexShrink: 0 }}>{SECTION_ICONS[id]}</span>
            {sectionLabels[id]}
          </button>
        ))}

        <div style={{ marginTop: 'auto', padding: '16px 12px 4px', fontSize: '0.68rem', color: 'var(--text-muted)', opacity: 0.7 }}>
          VocabTap v{chrome.runtime.getManifest().version}
          <div style={{ marginTop: 2 }}>{t.lastSyncJustNow}</div>
        </div>
      </nav>

      {/* ---- Content ---- */}
      <div ref={contentRef} style={{ flex: 1, minWidth: 0, paddingLeft: 24, maxHeight: 'calc(100vh - 120px)', overflowY: 'auto' }}>

      <div ref={el => { sectionRefs.current['support'] = el }} data-section-id="support" style={{ transition: 'background 0.6s', background: highlightSection === 'support' ? 'color-mix(in srgb, var(--accent) 18%, transparent)' : 'transparent', borderRadius: 14, padding: '2px 0' }}>
      <Section title="" noCard>
        <div
          style={{
            display: 'flex',
            gap: 14,
            alignItems: 'flex-start',
            padding: '16px 18px',
            borderRadius: 14,
            border: '1px solid color-mix(in srgb, var(--accent) 28%, var(--border))',
            background: 'linear-gradient(135deg, color-mix(in srgb, var(--accent) 10%, var(--surface-soft)) 0%, var(--surface) 100%)',
            boxShadow: 'var(--shadow-card)',
          }}
        >
          <div style={{ fontSize: '1.6rem', flexShrink: 0, marginTop: 2 }}>💙</div>
          <div style={{ flex: 1, minWidth: 0 }}>
            <div style={{ fontSize: '0.92rem', fontWeight: 700, color: 'var(--text)', lineHeight: 1.4 }}>{t.supportTitle}</div>
            <div style={{ marginTop: 4, fontSize: '0.78rem', lineHeight: 1.5, color: 'var(--text-muted)' }}>{t.supportBody}</div>
            <div style={{ display: 'flex', gap: 8, marginTop: 8, flexWrap: 'wrap', alignItems: 'center' }}>
              <span style={{ padding: '4px 9px', borderRadius: 999, background: 'color-mix(in srgb, var(--accent) 12%, var(--surface))', border: '1px solid color-mix(in srgb, var(--accent) 28%, var(--border))', color: 'var(--accent)', fontSize: '0.72rem', fontWeight: 900 }}>
                💙 {t.donateSupporterCount(supporterCount)}
              </span>
              {donateSupportState.donated && (
                <span style={{ color: 'var(--accent)', fontSize: '0.73rem', fontWeight: 800 }}>
                  {t.donateThankYou}
                </span>
              )}
            </div>
            <div style={{ display: 'flex', gap: 8, marginTop: 10, flexWrap: 'wrap', alignItems: 'center' }}>
              <button
                onClick={() => openExternalUrl(DONATE_URL)}
                disabled={!hasDonateUrl()}
                style={{
                  padding: '6px 16px',
                  borderRadius: 8,
                  border: 'none',
                  background: 'linear-gradient(135deg, var(--accent), var(--accent-strong))',
                  color: '#fff',
                  cursor: hasDonateUrl() ? 'pointer' : 'not-allowed',
                  fontSize: '0.78rem',
                  fontWeight: 700,
                  display: 'flex', alignItems: 'center', gap: 5,
                }}
              >
                🅿 {t.donateButton}
              </button>
              {hasReviewUrl() && (
                <button
                  onClick={() => openExternalUrl(getReviewUrl())}
                  title={t.rateHint}
                  style={{
                    padding: '6px 14px',
                    borderRadius: 8,
                    border: '1px solid color-mix(in srgb, #f59e0b 45%, var(--border))',
                    background: 'color-mix(in srgb, #f59e0b 12%, var(--surface))',
                    color: '#f59e0b',
                    cursor: 'pointer',
                    fontSize: '0.78rem',
                    fontWeight: 700,
                    display: 'flex', alignItems: 'center', gap: 5,
                  }}
                >
                  {t.rateButton}
                </button>
              )}
              <button
                onClick={() => setShowDonateQr(true)}
                style={{
                  padding: '6px 14px',
                  borderRadius: 8,
                  border: '1px solid var(--border)',
                  background: 'var(--surface)',
                  color: 'var(--text)',
                  cursor: 'pointer',
                  fontSize: '0.78rem',
                  fontWeight: 600,
                  display: 'flex', alignItems: 'center', gap: 5,
                }}
              >
                {t.donateShowQr}
              </button>
              {!donateSupportState.donated && (
                <button
                  onClick={() => void markDonated()}
                  style={{
                    padding: '6px 14px',
                    borderRadius: 8,
                    border: '1px solid color-mix(in srgb, var(--accent) 35%, var(--border))',
                    background: 'color-mix(in srgb, var(--accent) 10%, var(--surface))',
                    color: 'var(--accent)',
                    cursor: 'pointer',
                    fontSize: '0.78rem',
                    fontWeight: 700,
                    display: 'flex', alignItems: 'center', gap: 5,
                  }}
                >
                  {t.donateMarkSupported}
                </button>
              )}
              <span style={{ fontSize: '0.75rem', color: 'var(--text-muted)', cursor: 'pointer' }}>
                {t.donateOtherWays}
              </span>
            </div>
          </div>
        </div>
      </Section>

      </div>

      {showDonateQr && (
        <div
          onClick={(e) => { if (e.target === e.currentTarget) setShowDonateQr(false) }}
          onKeyDown={(e) => { if (e.key === 'Escape') setShowDonateQr(false) }}
          role="dialog"
          aria-modal="true"
          tabIndex={-1}
          style={{
            position: 'fixed',
            inset: 0,
            zIndex: 40,
            display: 'flex',
            alignItems: 'center',
            justifyContent: 'center',
            padding: 18,
            background: 'rgba(2, 6, 23, 0.72)',
            backdropFilter: 'blur(8px)',
          }}
        >
          <div
            style={{
              width: 'min(92vw, 430px)',
              borderRadius: 20,
              border: '1px solid var(--border)',
              background: 'var(--surface)',
              boxShadow: '0 24px 70px rgba(0,0,0,0.36)',
              padding: 16,
              textAlign: 'center',
            }}
          >
            <div style={{ fontSize: '0.95rem', fontWeight: 900, color: 'var(--text)', marginBottom: 10 }}>{t.bankDonate}</div>
            <img
              src={donateQrUrl}
              alt={t.bankDonate}
              style={{
                width: '100%',
                maxWidth: 360,
                maxHeight: '70vh',
                objectFit: 'contain',
                borderRadius: 16,
                background: '#fff',
              }}
            />
            <div style={{ marginTop: 10, fontSize: '0.8rem', fontWeight: 800, color: 'var(--text)' }}>{t.bankOwner}</div>
            <div style={{ marginTop: 3, fontSize: '0.78rem', color: 'var(--text-muted)' }}>{t.bankAccount}</div>
            <div style={{ marginTop: 3, fontSize: '0.75rem', color: 'var(--text-muted)' }}>{t.bankBranch}</div>
            {donateSupportState.donated ? (
              <div style={{ marginTop: 12, padding: '8px 10px', borderRadius: 12, background: 'color-mix(in srgb, var(--accent) 10%, var(--surface))', color: 'var(--accent)', fontSize: '0.78rem', fontWeight: 900 }}>
                {t.donateThankYou}
              </div>
            ) : (
              <button
                onClick={() => void markDonated()}
                style={{
                  marginTop: 12,
                  padding: '7px 16px',
                  borderRadius: 999,
                  border: '1px solid color-mix(in srgb, var(--accent) 35%, var(--border))',
                  background: 'linear-gradient(135deg, var(--accent), var(--accent-strong))',
                  color: '#fff',
                  cursor: 'pointer',
                  fontSize: '0.8rem',
                  fontWeight: 900,
                }}
              >
                {t.donateMarkSupported}
              </button>
            )}
            <button
              onClick={() => setShowDonateQr(false)}
              style={{
                marginTop: 14,
                padding: '7px 18px',
                borderRadius: 999,
                border: '1px solid var(--border)',
                background: 'transparent',
                color: 'var(--text-muted)',
                cursor: 'pointer',
                fontSize: '0.82rem',
                fontWeight: 800,
              }}
            >
              {t.closeQr}
            </button>
          </div>
        </div>
      )}

      <div ref={el => { sectionRefs.current['decks'] = el }} data-section-id="decks" style={{ transition: 'background 0.6s', background: highlightSection === 'decks' ? 'color-mix(in srgb, var(--accent) 18%, transparent)' : 'transparent', borderRadius: 14, padding: '2px 0' }}>
      <Section title={t.decksTitle} subtitle={t.decksSubtitle}>
        {decks.map(d => (
          <Row key={d.id} label={d.name} hint={`${getLanguageName(d.sourceLang, appLang)} → ${getLanguageName(d.targetLang, appLang)}`}>
            {d.id === (draft.activeDeckId || DEFAULT_DECK_ID)
              ? <span style={{ fontSize: '0.72rem', color: 'var(--accent)', fontWeight: 700 }}>{t.deckActive}</span>
              : (
                <button
                  onClick={async () => {
                    const next = await updateSettings({ activeDeckId: d.id })
                    setS(next); setDraft(next)
                    chrome.runtime.sendMessage({ type: 'SETTINGS_CHANGED' }).catch(() => {})
                  }}
                  style={{ fontSize: '0.72rem', padding: '3px 10px', borderRadius: 6, border: '1px solid var(--border)', background: 'var(--surface)', color: 'var(--text)', cursor: 'pointer' }}
                >
                  {t.deckSwitch}
                </button>
              )
            }
          </Row>
        ))}
        {!showNewDeck ? (
          <button
            onClick={() => setShowNewDeck(true)}
            style={{ fontSize: '0.78rem', padding: '6px 14px', borderRadius: 6, border: '1px dashed var(--border)', background: 'transparent', color: 'var(--accent)', cursor: 'pointer', width: '100%', marginTop: 6 }}
          >
            {t.deckNew}
          </button>
        ) : (
          <div style={{ marginTop: 8, padding: 12, borderRadius: 10, border: '1px solid var(--border)', background: 'var(--surface-soft)' }}>
            <div style={{ fontSize: '0.78rem', fontWeight: 700, marginBottom: 8, color: 'var(--text)' }}>
              {t.deckCreateTitle}
            </div>
            <div style={{ display: 'flex', gap: 8, flexWrap: 'wrap', marginBottom: 8 }}>
              <input
                value={newDeckName}
                onChange={e => setNewDeckName(e.target.value)}
                placeholder={t.deckNamePlaceholder}
                style={{ flex: 1, minWidth: 120, fontSize: '0.78rem', padding: '5px 8px', borderRadius: 6, border: '1px solid var(--border)', background: 'var(--surface)', color: 'var(--text)' }}
              />
            </div>
            <div style={{ display: 'flex', gap: 8, marginBottom: 8 }}>
              <label style={{ fontSize: '0.72rem', color: 'var(--text-muted)', display: 'flex', alignItems: 'center', gap: 4 }}>
                {t.deckLearning}
                <select value={newDeckSource} onChange={e => setNewDeckSource(e.target.value as LanguageCode)} style={{ fontSize: '0.75rem', padding: '3px 6px', borderRadius: 4, border: '1px solid var(--border)', background: 'var(--surface)', color: 'var(--text)' }}>
                  {(Object.keys(LANGUAGE_NAMES[appLang]) as LanguageCode[]).map(code => (
                    <option key={code} value={code}>{LANGUAGE_NAMES[appLang][code]}</option>
                  ))}
                </select>
              </label>
              <label style={{ fontSize: '0.72rem', color: 'var(--text-muted)', display: 'flex', alignItems: 'center', gap: 4 }}>
                {t.deckNative}
                <select value={newDeckTarget} onChange={e => setNewDeckTarget(e.target.value as LanguageCode)} style={{ fontSize: '0.75rem', padding: '3px 6px', borderRadius: 4, border: '1px solid var(--border)', background: 'var(--surface)', color: 'var(--text)' }}>
                  {(Object.keys(LANGUAGE_NAMES[appLang]) as LanguageCode[]).map(code => (
                    <option key={code} value={code}>{LANGUAGE_NAMES[appLang][code]}</option>
                  ))}
                </select>
              </label>
            </div>
            <div style={{ display: 'flex', gap: 8 }}>
              <button
                onClick={async () => {
                  const name = newDeckName.trim() || LANGUAGE_NAMES[appLang][newDeckSource]
                  const newDeck: Deck = {
                    id: `deck-${Date.now()}`,
                    name,
                    sourceLang: newDeckSource,
                    targetLang: newDeckTarget,
                    dictionaryPackIds: [],
                    createdAt: Date.now(),
                    updatedAt: Date.now(),
                  }
                  const next = [...decks, newDeck]
                  await setDecks(next)
                  chrome.runtime.sendMessage({ type: 'DECKS_CHANGED' }).catch(() => {})
                  setDecksState(next)
                  const updated = await updateSettings({ activeDeckId: newDeck.id })
                  setS(updated); setDraft(updated)
                  chrome.runtime.sendMessage({ type: 'SETTINGS_CHANGED' }).catch(() => {})
                  setShowNewDeck(false)
                  setNewDeckName('')
                }}
                style={{ fontSize: '0.75rem', padding: '5px 14px', borderRadius: 6, border: 'none', background: 'var(--accent)', color: '#fff', cursor: 'pointer', fontWeight: 600 }}
              >
                {t.deckCreate}
              </button>
              <button
                onClick={() => { setShowNewDeck(false); setNewDeckName('') }}
                style={{ fontSize: '0.75rem', padding: '5px 14px', borderRadius: 6, border: '1px solid var(--border)', background: 'var(--surface)', color: 'var(--text-muted)', cursor: 'pointer' }}
              >
                {t.cancel}
              </button>
            </div>
          </div>
        )}
      </Section>
      </div>

      <div ref={el => { sectionRefs.current['extension'] = el }} data-section-id="extension" style={{ transition: 'background 0.6s', background: highlightSection === 'extension' ? 'color-mix(in srgb, var(--accent) 18%, transparent)' : 'transparent', borderRadius: 14, padding: '2px 0' }}>
      <Section title={t.extTitle} subtitle={t.extSubtitle}>
        <Row label={t.extEnabled} hint={t.extEnabledHint}>
          <Toggle value={draft.extensionEnabled ?? true} onChange={(v) => update({ extensionEnabled: v })} />
        </Row>
        <Row label={t.highlightEnabled} hint={t.highlightEnabledHint}>
          <Toggle value={draft.highlightEnabled ?? true} onChange={(v) => update({ highlightEnabled: v })} />
        </Row>
        <Row label={t.quizShortcutLabel} hint={t.quizShortcutHint}>
          <Toggle value={draft.tabTriggerEnabled} onChange={(v) => update({ tabTriggerEnabled: v })} />
        </Row>
      </Section>
      </div>

      <div ref={el => { sectionRefs.current['ui'] = el }} data-section-id="ui" style={{ transition: 'background 0.6s', background: highlightSection === 'ui' ? 'color-mix(in srgb, var(--accent) 18%, transparent)' : 'transparent', borderRadius: 14, padding: '2px 0' }}>
      <Section title={t.ui} subtitle={t.uiSubtitle}>
        <Row label={t.theme} hint={t.themeHint}>
          <div style={{ display: 'flex', gap: 8 }}>
            {([['dark', t.themeOpts.dark, '#0f172a', '#334155'], ['light', t.themeOpts.light, '#f1f5f9', '#94a3b8'], ['auto', t.themeOpts.auto, 'linear-gradient(135deg, #0f172a 50%, #f1f5f9 50%)', '#64748b']] as const).map(([val, label, bg, border]) => (
              <div
                key={val}
                onClick={() => update({ theme: val as Settings['theme'] })}
                onKeyDown={(e) => { if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); update({ theme: val as Settings['theme'] }) } }}
                role="button"
                tabIndex={0}
                aria-label={label as string}
                style={{
                  cursor: 'pointer',
                  textAlign: 'center',
                  transition: 'opacity 0.15s, transform 0.15s',
                }}
              >
                <div style={{
                  width: 48,
                  height: 68,
                  borderRadius: 8,
                  border: `2px solid ${draft.theme === val ? 'var(--accent)' : border}`,
                  background: bg,
                  boxShadow: draft.theme === val ? '0 0 0 2px var(--accent)' : 'none',
                  transition: 'border-color 0.15s, box-shadow 0.15s, background-color 0.15s',
                  display: 'flex',
                  alignItems: 'flex-end',
                  justifyContent: 'center',
                  padding: 4,
                }}>
                  <div style={{ width: '80%', height: 4, borderRadius: 2, background: draft.theme === val ? 'var(--accent)' : border, opacity: 0.6 }} />
                </div>
                <div style={{
                  fontSize: '0.68rem',
                  fontWeight: draft.theme === val ? 700 : 500,
                  color: draft.theme === val ? 'var(--accent)' : 'var(--text-muted)',
                  marginTop: 4,
                }}>{label}</div>
              </div>
            ))}
          </div>
        </Row>
        <Row label={t.accentColorLabel} hint={t.accentColorHint}>
          <div style={{ display: 'flex', gap: 8, alignItems: 'center' }}>
            {['#3b82f6', '#22c55e', '#f59e0b', '#8b5cf6', '#ec4899'].map(color => (
              <div
                key={color}
                onClick={() => {/* accent color not yet in Settings — visual placeholder */}}
                onKeyDown={(e) => { if (e.key === 'Enter' || e.key === ' ') { e.preventDefault() } }}
                role="button"
                tabIndex={0}
                aria-label={`Accent color ${color}`}
                style={{
                  width: 22,
                  height: 22,
                  borderRadius: '50%',
                  background: color,
                  cursor: 'pointer',
                  border: '2px solid transparent',
                  transition: 'border-color 0.15s, opacity 0.15s, transform 0.15s',
                  opacity: 0.85,
                }}
              />
            ))}
          </div>
        </Row>
        <Row label={t.lang}>
          <select value={draft.language} onChange={(e) => update({ language: e.target.value as Settings['language'] })} style={selectStyle}>
            <option value="auto">{t.langOpts.auto}</option>
            {APP_LANGS.map((code: AppLang) => (
              <option key={code} value={code}>{LANGUAGE_NAMES[appLang][code]}</option>
            ))}
          </select>
        </Row>
      </Section>
      </div>

      <div ref={el => { sectionRefs.current['quiz'] = el }} data-section-id="quiz" style={{ transition: 'background 0.6s', background: highlightSection === 'quiz' ? 'color-mix(in srgb, var(--accent) 18%, transparent)' : 'transparent', borderRadius: 14, padding: '2px 0' }}>
      <Section title={t.quiz}>
        <Row label={t.autoQuiz}>
          <Toggle value={draft.quizEnabled} onChange={(v) => update({ quizEnabled: v })} />
        </Row>
        <Row label={t.interval} hint={t.intervalHint}>
          <NumberControl value={draft.intervalMinutes} min={1} max={240} unit={t.minuteUnit} onChange={(value) => update({ intervalMinutes: value })} />
        </Row>
        <Row label={popupT.autoQuizMode} hint={t.autoQuizLearningModeHint}>
          <select value={draft.autoQuizLearningMode} onChange={(e) => update({ autoQuizLearningMode: e.target.value as Settings['autoQuizLearningMode'] })} style={selectStyle}>
            <option value="review">{popupT.reviewMode}</option>
            <option value="learn">{popupT.learnNewMode}</option>
          </select>
        </Row>
        <Row label={t.deepCompletionQuota} hint={t.deepCompletionQuotaHint}>
          <div style={{ display: 'flex', alignItems: 'center', gap: 10, flexWrap: 'wrap' }}>
            <Toggle value={draft.autoQuizDeepEnabled} onChange={(v) => update({ autoQuizDeepEnabled: v })} />
            <NumberControl value={draft.autoQuizDeepLimit} min={0} max={10000} unit={t.wordsUnit} onChange={(value) => update({ autoQuizDeepLimit: value, autoQuizDeepCompletedNotified: false })} />
            {draft.autoQuizDeepCompletedNotified && (
              <button
                onClick={() => update({ autoQuizDeepCompletedNotified: false })}
                style={{
                  padding: '4px 8px',
                  borderRadius: 6,
                  border: '1px solid var(--border)',
                  background: 'transparent',
                  color: 'var(--text-muted)',
                  cursor: 'pointer',
                  fontSize: '0.78rem',
                }}
              >
                {t.resetNotice}
              </button>
            )}
          </div>
        </Row>
        <Row label={t.popupCustomSound} hint={t.popupCustomSoundHint}>
          <Toggle value={draft.popupCustomSoundEnabled} onChange={(v) => update({ popupCustomSoundEnabled: v })} />
        </Row>
        <Row label={t.popupSoundType} hint={t.popupSoundTypeHint}>
          <select
            value={draft.popupSoundType}
            onChange={(e) => update({ popupSoundType: e.target.value as Settings['popupSoundType'] })}
            style={selectStyle}
            disabled={!draft.popupCustomSoundEnabled}
          >
            <option value="default">{t.popupSoundTypeOpts.default}</option>
            <option value="notification">{t.popupSoundTypeOpts.notification}</option>
            <option value="custom">{t.popupSoundTypeOpts.custom}</option>
          </select>
        </Row>
        <Row label={t.popupSoundFile} hint={t.popupSoundFileHint}>
          <div style={{ display: 'flex', alignItems: 'center', gap: 8, opacity: draft.popupCustomSoundEnabled && draft.popupSoundType === 'custom' ? 1 : 0.55 }}>
            <input
              ref={popupSoundFileInputRef}
              type="file"
              accept="audio/*"
              onChange={(e) => handlePopupSoundFileChange(e.target.files?.[0])}
              disabled={!draft.popupCustomSoundEnabled || draft.popupSoundType !== 'custom'}
              style={{ display: 'none' }}
            />
            <button
              onClick={() => popupSoundFileInputRef.current?.click()}
              disabled={!draft.popupCustomSoundEnabled || draft.popupSoundType !== 'custom'}
              style={{
                padding: '5px 10px',
                borderRadius: 6,
                border: '1px solid var(--border)',
                background: 'var(--surface)',
                color: 'var(--text)',
                cursor: draft.popupCustomSoundEnabled && draft.popupSoundType === 'custom' ? 'pointer' : 'not-allowed',
                fontSize: '0.8rem',
              }}
            >
              {t.popupSoundUpload}
            </button>
            <span style={{ fontSize: '0.78rem', color: 'var(--text-muted)', maxWidth: 140, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>
              {draft.popupCustomSoundName || t.popupSoundNone}
            </span>
            <button
              onClick={() => update({ popupCustomSoundDataUrl: '', popupCustomSoundName: '' })}
              disabled={!draft.popupCustomSoundDataUrl}
              style={{
                padding: '4px 8px',
                borderRadius: 6,
                border: '1px solid var(--border)',
                background: 'transparent',
                color: 'var(--text-muted)',
                cursor: draft.popupCustomSoundDataUrl ? 'pointer' : 'not-allowed',
                fontSize: '0.78rem',
              }}
            >
              {t.popupSoundClear}
            </button>
          </div>
        </Row>
        <Row label={t.popupSoundVolume} hint={t.popupSoundVolumeHint}>
          <div style={{ display: 'flex', alignItems: 'center', gap: 10, minWidth: 210, opacity: draft.popupCustomSoundEnabled ? 1 : 0.55 }}>
            <input
              type="range"
              min={0}
              max={100}
              step={1}
              value={draft.popupSoundVolume}
              onChange={(e) => update({ popupSoundVolume: Math.max(0, Math.min(100, parseInt(e.target.value) || 0)) })}
              style={volumeRangeStyle}
              aria-label={t.popupSoundVolume}
              disabled={!draft.popupCustomSoundEnabled}
            />
            <span style={{ fontSize: '0.8rem', fontWeight: 600, color: 'var(--text-muted)', width: 44, textAlign: 'right', fontVariantNumeric: 'tabular-nums' }}>
              {draft.popupSoundVolume}%
            </span>
            <button
              onClick={playPopupSoundPreview}
              disabled={!draft.popupCustomSoundEnabled}
              style={{
                padding: '4px 8px',
                borderRadius: 6,
                border: '1px solid var(--border)',
                background: 'transparent',
                color: 'var(--text-muted)',
                cursor: draft.popupCustomSoundEnabled ? 'pointer' : 'not-allowed',
                fontSize: '0.78rem',
              }}
            >
              {t.popupSoundTest}
            </button>
          </div>
        </Row>
        <Row label={t.pronunciationVolume} hint={t.pronunciationVolumeHint}>
          <div style={{ display: 'flex', alignItems: 'center', gap: 10, minWidth: 210 }}>
            <input
              type="range"
              min={0}
              max={100}
              step={1}
              value={draft.pronunciationVolume}
              onChange={(e) => update({ pronunciationVolume: Math.max(0, Math.min(100, parseInt(e.target.value) || 0)) })}
              style={volumeRangeStyle}
              aria-label={t.pronunciationVolume}
            />
            <span style={{ fontSize: '0.8rem', fontWeight: 600, color: 'var(--text-muted)', width: 44, textAlign: 'right', fontVariantNumeric: 'tabular-nums' }}>
              {draft.pronunciationVolume}%
            </span>
            <button
              onClick={playPronunciationPreview}
              style={{
                padding: '5px 10px',
                borderRadius: 6,
                border: '1px solid var(--border)',
                background: 'var(--surface)',
                color: 'var(--text)',
                cursor: 'pointer',
                fontSize: '0.8rem',
                whiteSpace: 'nowrap',
              }}
            >
              {t.popupSoundTest}
            </button>
          </div>
        </Row>
        <Row label={t.pronunciationLanguage} hint={t.pronunciationLanguageHint}>
          <select value={draft.pronunciationLanguage} onChange={(e) => update({ pronunciationLanguage: e.target.value as Settings['pronunciationLanguage'] })} style={selectStyle}>
            {Object.entries(t.pronunciationLanguageOpts).map(([value, label]) => (
              <option key={value} value={value}>{label}</option>
            ))}
          </select>
        </Row>
        <Row label={t.questions}>
          <NumberControl value={draft.questionsPerSession} min={1} max={50} onChange={(value) => update({ questionsPerSession: value })} />
        </Row>
        <Row label={t.timeLimit} hint={t.timeLimitHint}>
          <NumberControl value={draft.sessionTimeLimitMin} min={0} max={60} unit={t.minuteUnit} onChange={(value) => update({ sessionTimeLimitMin: value })} />
        </Row>
        <Row label={t.tabTrigger}>
          <Toggle value={draft.tabTriggerEnabled} onChange={(v) => update({ tabTriggerEnabled: v })} />
        </Row>
        <Row label={t.tabCooldown} hint={t.tabCooldownHint}>
          <NumberControl value={draft.tabTriggerCooldownMin} min={1} max={60} unit={t.minuteUnit} onChange={(value) => update({ tabTriggerCooldownMin: value })} />
        </Row>
      </Section>
      </div>

      <div ref={el => { sectionRefs.current['quiz-mode'] = el }} data-section-id="quiz-mode" style={{ transition: 'background 0.6s', background: highlightSection === 'quiz-mode' ? 'color-mix(in srgb, var(--accent) 18%, transparent)' : 'transparent', borderRadius: 14, padding: '2px 0' }}>
      <Section title={t.quizMode}>
        <Row label={t.defaultMode}>
          <select value={draft.defaultQuizMode} onChange={(e) => update({ defaultQuizMode: e.target.value as Settings['defaultQuizMode'] })} style={selectStyle}>
            <option value="jp-vn">{t.modeOpts['jp-vn']}</option>
            <option value="vn-jp">{t.modeOpts['vn-jp']}</option>
            <option value="mixed">{t.modeOpts.mixed}</option>
            <option value="free-writing">{t.modeOpts['free-writing']}</option>
          </select>
        </Row>
        <Row label={t.answerType} hint={t.answerHint}>
          <select value={draft.answerInputType} onChange={(e) => update({ answerInputType: e.target.value as Settings['answerInputType'] })} style={selectStyle}>
            <option value="multiple-choice">{t.answerOpts['multiple-choice']}</option>
            <option value="text-input">{t.answerOpts['text-input']}</option>
          </select>
        </Row>
        <Row label={t.speed}>
          <select value={draft.advanceSpeed} onChange={(e) => update({ advanceSpeed: e.target.value as Settings['advanceSpeed'] })} style={selectStyle}>
            <option value="fast">{t.speedOpts.fast}</option>
            <option value="normal">{t.speedOpts.normal}</option>
            <option value="slow">{t.speedOpts.slow}</option>
          </select>
        </Row>
      </Section>
      </div>

      <div ref={el => { sectionRefs.current['mastery'] = el }} data-section-id="mastery" style={{ transition: 'background 0.6s', background: highlightSection === 'mastery' ? 'color-mix(in srgb, var(--accent) 18%, transparent)' : 'transparent', borderRadius: 14, padding: '2px 0' }}>
      <Section title={t.mastery}>
        <Row label={t.streak} hint={t.streakHint}>
          <NumberControl value={draft.masteryStreakRequired} min={1} max={20} onChange={(value) => update({ masteryStreakRequired: value })} />
        </Row>
        <Row label={t.rate}>
          <NumberControl value={draft.masteryRateRequired} min={50} max={100} step={5} unit="%" onChange={(value) => update({ masteryRateRequired: value })} />
        </Row>
        <Row label={t.history} hint={t.historyHint}>
          <NumberControl value={draft.masteryRecentCount} min={3} max={30} unit={t.timesUnit} onChange={(value) => update({ masteryRecentCount: value })} />
        </Row>
      </Section>
      </div>

      <div ref={el => { sectionRefs.current['dict'] = el }} data-section-id="dict" style={{ transition: 'background 0.6s', background: highlightSection === 'dict' ? 'color-mix(in srgb, var(--accent) 18%, transparent)' : 'transparent', borderRadius: 14, padding: '2px 0' }}>
      <Section title={t.dict}>
        <Row label={t.dictLocal} hint={t.dictLocalHint}>
          <Toggle value={draft.dictEnabled ?? true} onChange={(v) => update({ dictEnabled: v })} />
        </Row>
        <div style={{ padding: '14px 0 2px' }}>
          <div style={{ fontSize: '0.88rem', fontWeight: 700, color: 'var(--text)' }}>{t.dictPacks}</div>
          <div style={{ fontSize: '0.75rem', color: 'var(--text-muted)', marginTop: 2, marginBottom: 10 }}>{t.dictPacksHint}</div>
          {remotePacks.length === 0 ? (
            <div style={{ fontSize: '0.78rem', color: 'var(--text-muted)', padding: '10px 0' }}>{t.dictNoPacks}</div>
          ) : (
            <div style={{ display: 'flex', flexDirection: 'column', gap: 14, maxHeight: 380, overflowY: 'auto', paddingRight: 4 }}>
              {dictionaryPackGroups.map(group => (
                <div key={group.sourceLang} style={{ display: 'flex', flexDirection: 'column', gap: 8 }}>
                  <div style={{
                    display: 'flex',
                    alignItems: 'center',
                    justifyContent: 'space-between',
                    padding: '4px 2px',
                    color: 'var(--text-muted)',
                    fontSize: '0.72rem',
                    fontWeight: 800,
                    textTransform: 'uppercase',
                    letterSpacing: '0.04em',
                  }}>
                    <span>{getLanguageName(group.sourceLang, appLang)}</span>
                    <span>{group.packs.length}</span>
                  </div>
                  {group.packs.map(pack => {
                    const installed = installedPackIds.has(pack.id)
                    const progress = packProgress[pack.id]
                    const busy = packLoadingId === pack.id
                    return (
                  <div
                    key={pack.id}
                    style={{
                      display: 'flex',
                      alignItems: 'center',
                      justifyContent: 'space-between',
                      gap: 12,
                      padding: '10px 12px',
                      border: '1px solid var(--border)',
                      borderRadius: 10,
                      background: 'var(--surface-soft)',
                    }}
                  >
                    <div style={{ minWidth: 0, flex: 1 }}>
                      <div style={{ display: 'flex', alignItems: 'center', gap: 8, flexWrap: 'wrap' }}>
                        <span style={{ fontSize: '0.84rem', fontWeight: 700, color: 'var(--text)' }}>{pack.label}</span>
                        {installed && (
                          <span style={{ fontSize: '0.68rem', fontWeight: 700, color: 'var(--accent)' }}>{t.dictInstalled}</span>
                        )}
                      </div>
                      <div style={{ fontSize: '0.72rem', color: 'var(--text-muted)', marginTop: 2 }}>
                        {getLanguageName(pack.sourceLang, appLang)} → {getLanguageName(pack.targetLang, appLang)} · {pack.wordCount.toLocaleString()} {t.wordsUnit} · {formatPackSize(pack.sizeBytes)}
                      </div>
                      {typeof progress === 'number' && (
                        <div style={{ fontSize: '0.72rem', color: 'var(--accent)', marginTop: 4 }}>
                          {t.dictDownloading} {progress}%
                        </div>
                      )}
                    </div>
                    <button
                      onClick={() => installed ? handleRemovePack(pack.id) : handleDownloadPack(pack)}
                      disabled={packLoadingId !== null}
                      style={{
                        padding: '6px 12px',
                        borderRadius: 8,
                        border: `1px solid ${installed ? 'var(--wrong)' : 'var(--accent)'}`,
                        background: installed ? 'rgba(239,68,68,0.08)' : 'color-mix(in srgb, var(--accent) 12%, transparent)',
                        color: installed ? 'var(--wrong)' : 'var(--accent)',
                        cursor: packLoadingId !== null ? 'not-allowed' : 'pointer',
                        fontSize: '0.74rem',
                        fontWeight: 800,
                        opacity: packLoadingId !== null && !busy ? 0.55 : 1,
                      }}
                    >
                      {installed ? t.dictRemove : t.dictDownload}
                    </button>
                  </div>
                    )
                  })}
                </div>
              ))}
            </div>
          )}
          {packResult && (
            <div style={{ marginTop: 10, fontSize: '0.78rem', color: packIsError ? 'var(--wrong)' : 'var(--correct)' }}>
              {packResult}
            </div>
          )}
        </div>
      </Section>
      </div>

      {/* ---- Reset ---- */}
      <div style={{ paddingTop: 8, display: 'flex', gap: 10, flexWrap: 'wrap' }}>
        <button
          onClick={async () => {
            if (resettingProgress) return
            if (!window.confirm(t.resetProgressConfirm)) return
            setResettingProgress(true)
            try {
              const words = await getWords()
              const idSet = new Set(words.map((word) => word.id))
              const next = resetWordsLearningProgress(words, idSet, true)
              await setWords(next)
              // Reset-all genuinely needs to push every word, but go through
              // the delta API so the cost is N writes (one per word) rather
              // than N writes + N reads from the legacy full-vocab path.
              pushVocabularyDeltaNow({ changed: next }).catch(() => {})
            } finally {
              setResettingProgress(false)
            }
          }}
          disabled={resettingProgress}
          style={{
            padding: '7px 16px',
            background: resettingProgress ? 'var(--border)' : 'rgba(245,158,11,0.12)',
            border: '1px solid rgba(245,158,11,0.45)',
            borderRadius: 6,
            color: resettingProgress ? 'var(--text-muted)' : '#f59e0b',
            cursor: resettingProgress ? 'not-allowed' : 'pointer',
            fontSize: '0.82rem',
            fontWeight: 700,
          }}
        >
          {t.resetProgress}
        </button>
        <button
          onClick={() => {
            if (window.confirm(t.resetConfirm)) update(DEFAULT_SETTINGS)
          }}
          style={{
            padding: '7px 16px',
            background: 'none',
            border: '1px solid var(--border)',
            borderRadius: 6,
            color: 'var(--text-muted)',
            cursor: 'pointer',
            fontSize: '0.82rem',
          }}
        >
          {t.reset}
        </button>
      </div>

      {/* Bottom spacer so last sections can scroll to top */}
      <div style={{ height: '50vh' }} />

      </div>

      {/* ---- Sticky bottom save bar ---- */}
      {(isDirty || saved) && (
        <div style={{
          position: 'fixed',
          bottom: 0,
          left: 0,
          right: 0,
          zIndex: 30,
          display: 'flex',
          alignItems: 'center',
          justifyContent: 'flex-end',
          gap: 12,
          padding: '14px 28px',
          borderTop: '1px solid color-mix(in srgb, var(--accent) 35%, var(--border))',
          background: isDirty
            ? 'linear-gradient(180deg, color-mix(in srgb, var(--accent) 14%, var(--surface)) 0%, var(--surface) 100%)'
            : 'var(--surface)',
          boxShadow: '0 -10px 32px rgba(15, 23, 42, 0.32)',
        }}>
          <span style={{
            marginRight: 'auto',
            fontSize: '0.92rem',
            color: saved ? 'var(--correct)' : 'var(--accent)',
            fontWeight: 800,
            display: 'flex',
            alignItems: 'center',
            gap: 6,
          }}>
            {saved ? `✓ ${t.saved}` : isDirty ? `● ${t.unsavedChanges}` : ''}
          </span>
          <button
            onClick={() => { setDraft(s) }}
            style={{
              padding: '10px 20px',
              borderRadius: 10,
              border: '1px solid var(--border-strong)',
              background: 'var(--surface)',
              color: 'var(--text)',
              cursor: 'pointer',
              fontSize: '0.9rem',
              fontWeight: 700,
            }}
          >
            {t.cancel}
          </button>
          <button
            onClick={save}
            disabled={!isDirty}
            style={{
              padding: '11px 28px',
              borderRadius: 10,
              border: 'none',
              background: isDirty
                ? 'linear-gradient(135deg, var(--accent) 0%, var(--accent-strong) 100%)'
                : 'var(--border)',
              color: '#fff',
              cursor: isDirty ? 'pointer' : 'default',
              fontSize: '0.95rem',
              fontWeight: 900,
              letterSpacing: '0.02em',
              boxShadow: isDirty
                ? '0 10px 26px rgba(14, 165, 233, 0.45)'
                : 'none',
              transition: 'background 0.2s, box-shadow 0.2s',
            }}
          >
            {t.save}
          </button>
        </div>
      )}
    </div>
  )
}



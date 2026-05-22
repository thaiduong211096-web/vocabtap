import { useState, useEffect, useRef } from 'react'
import type { Word } from '../shared/types'
import { defaultStats, DEFAULT_DECK_ID } from '../shared/types'
import { getSettings, getActiveDeck } from '../shared/storage'
import type { PanelData } from './Options'
import { isWord } from './Options'
import { searchDict } from '../shared/db'
import { STANDARD_JLPT_LEVELS, normalizeJlptLabel } from '../shared/jlpt'
import { resolveWordIdentity, type WordIdentityMatch } from '../shared/wordIdentity'
import { getPosOptions, type AppLang } from '../shared/i18n'
import { getT } from '../shared/locales'
import type { LanguageCode } from '../shared/types'

const STANDARD_HSK_LEVELS = ['HSK1', 'HSK2', 'HSK3', 'HSK4', 'HSK5', 'HSK6', 'HSK7-9'] as const

function getLangLabels(sourceLang: LanguageCode, appLang: AppLang) {
  const c = getT(appLang).capture
  if (sourceLang === 'zh') return {
    ...c.langZh,
    levelOptions: [...STANDARD_HSK_LEVELS],
  }
  if (sourceLang === 'ja') return {
    ...c.langJa,
    levelOptions: [...STANDARD_JLPT_LEVELS],
  }
  if (sourceLang === 'ko') return {
    ...c.langKo,
    levelOptions: ['TOPIK I', 'TOPIK II'],
  }
  return {
    ...c.langDefault,
    levelOptions: ['A1', 'A2', 'B1', 'B2', 'C1', 'C2'],
  }
}


interface FormState {
  word: string
  reading: string
  definition: string
  notes: string
  group: string
  jlpt: string
  partOfSpeech: string
  context: string
  sourceUrl: string
}

function initForm(data: PanelData | null): FormState {
  if (!data) return { word: '', reading: '', definition: '', notes: '', group: '', jlpt: '', partOfSpeech: '', context: '', sourceUrl: '' }
  if (isWord(data)) {
    return {
      word: data.word,
      reading: data.reading,
      definition: data.definition,
      notes: data.notes,
      group: data.tags.group ?? '',
      jlpt: data.tags.jlpt ?? '',
      partOfSpeech: data.tags.partOfSpeech ?? '',
      context: data.context,
      sourceUrl: data.sourceUrl,
    }
  }
  return {
    word: data.word,
    reading: data.reading,
    definition: data.definition,
    notes: '',
    group: '',
    jlpt: data.tags.jlpt ?? '',
    partOfSpeech: data.tags.partOfSpeech ?? '',
    context: data.context,
    sourceUrl: data.sourceUrl,
  }
}

interface Props {
  lang: AppLang
  data: PanelData | null
  existingWords: Word[]
  onSave: (word: Word) => void
  onUseExisting?: (word: Word) => void
  onClose: () => void
}

export default function CapturePanel({ lang, data, existingWords, onSave, onUseExisting, onClose }: Props) {
  const [form, setForm] = useState<FormState>(() => initForm(data))
  const [error, setError] = useState('')
  const [lookingUp, setLookingUp] = useState(false)
  const [recentTags, setRecentTags] = useState<string[]>([])
  const [identityMatch, setIdentityMatch] = useState<WordIdentityMatch | null>(null)
  const [identityAcknowledged, setIdentityAcknowledged] = useState(false)
  const [sourceLang, setSourceLang] = useState<LanguageCode>('ja')
  const lookupTimer = useRef<ReturnType<typeof setTimeout> | null>(null)
  const identityTimer = useRef<ReturnType<typeof setTimeout> | null>(null)
  const lastAutoFillRef = useRef({ reading: '', definition: '', jlpt: '', partOfSpeech: '' })

  useEffect(() => {
    getActiveDeck().then(deck => setSourceLang(deck.sourceLang)).catch(() => {})
  }, [])

  useEffect(() => {
    setForm(initForm(data))
    setError('')
    setIdentityMatch(null)
    setIdentityAcknowledged(false)
  }, [data])

  useEffect(() => {
    chrome.storage.local.get('captureTagMeta').then((result) => {
      const meta = result['captureTagMeta'] as { latestTag?: string; recentTags?: string[] } | undefined
      const latestTag = meta?.latestTag?.trim() ?? ''
      setRecentTags((meta?.recentTags ?? []).filter(Boolean))
      if (!data || !isWord(data)) {
        setForm((prev) => prev.group.trim() ? prev : { ...prev, group: latestTag })
      }
    })
  }, [data])

  const editing = data && isWord(data) ? data : null
  const _c = getT(lang).capture
  const title = editing ? _c.editTitle : _c.addTitle
  const posOptions = getPosOptions(lang)
  const ll = getLangLabels(sourceLang, lang)

  useEffect(() => {
    if (identityTimer.current) clearTimeout(identityTimer.current)
    if (editing) {
      setIdentityMatch(null)
      setIdentityAcknowledged(false)
      return
    }

    const nextWord = form.word.trim()
    if (!nextWord) {
      setIdentityMatch(null)
      setIdentityAcknowledged(false)
      return
    }

    identityTimer.current = setTimeout(() => {
      void getActiveDeck().then(deck =>
        resolveWordIdentity({
          word: nextWord,
          reading: form.reading.trim(),
          existingWords,
          sourceLang: deck.sourceLang,
        })
      ).then((match) => {
        setIdentityMatch(match)
        setIdentityAcknowledged(false)
      }).catch(() => {
        setIdentityMatch(null)
      })
    }, 250)

    return () => {
      if (identityTimer.current) clearTimeout(identityTimer.current)
    }
  }, [editing, existingWords, form.reading, form.word])

  function set(field: keyof FormState, value: string) {
    setForm(prev => ({ ...prev, [field]: value }))
  }

  function handleWordChange(value: string) {
    set('word', value)
    if (editing) return // không auto-fill khi đang sửa

    if (lookupTimer.current) clearTimeout(lookupTimer.current)

    if (!value.trim()) {
      // Reset các field auto-fill nếu user chưa sửa tay (giữ nguyên nếu user đã sửa)
      const last = lastAutoFillRef.current
      setForm(prev => ({
        ...prev,
        reading: prev.reading === last.reading ? '' : prev.reading,
        definition: prev.definition === last.definition ? '' : prev.definition,
        jlpt: prev.jlpt === last.jlpt ? '' : prev.jlpt,
        partOfSpeech: prev.partOfSpeech === last.partOfSpeech ? '' : prev.partOfSpeech,
      }))
      lastAutoFillRef.current = { reading: '', definition: '', jlpt: '', partOfSpeech: '' }
      return
    }

    lookupTimer.current = setTimeout(async () => {
      setLookingUp(true)
      try {
        const entry = await searchDict(value.trim())
        if (entry) {
          const next = {
            reading: entry.reading || '',
            definition: entry.definitions[0] || '',
            jlpt: entry.jlpt || '',
            partOfSpeech: entry.partOfSpeech || '',
          }
          const last = lastAutoFillRef.current
          setForm(prev => ({
            ...prev,
            // Ghi đè nếu field hiện tại == auto-fill cũ (user chưa sửa tay), else giữ nguyên
            reading: prev.reading === last.reading ? next.reading : prev.reading,
            definition: prev.definition === last.definition ? next.definition : prev.definition,
            jlpt: prev.jlpt === last.jlpt ? next.jlpt : prev.jlpt,
            partOfSpeech: prev.partOfSpeech === last.partOfSpeech ? next.partOfSpeech : prev.partOfSpeech,
          }))
          lastAutoFillRef.current = next
        }
      } catch { /* bỏ qua lỗi */ } finally {
        setLookingUp(false)
      }
    }, 600) // debounce 600ms
  }

  async function handleSave() {
    const word = form.word.trim()
      if (!word) { setError(ll.emptyError); return }

    // Duplicate check (only for new words)
    if (!editing && identityMatch?.exactDuplicate) {
      setError(_c.alreadyInLibrary(word))
      return
    }
    if (!editing && identityMatch?.potentialLemmaDuplicate && identityMatch.confidence === 'high' && !identityAcknowledged) {
      setError(_c.lemmaDuplicateError)
      return
    }

    const currentSettings = await getSettings()
    const result: Word = {
      id: editing?.id ?? crypto.randomUUID(),
      word,
      reading: form.reading.trim(),
      definition: form.definition.trim(),
      notes: form.notes.trim(),
      context: form.context,
      sourceUrl: form.sourceUrl,
      tags: {
        group: form.group.trim() || undefined,
        jlpt: normalizeJlptLabel(form.jlpt),
        partOfSpeech: form.partOfSpeech.trim() || undefined,
      },
      deckId: editing?.deckId ?? (currentSettings.activeDeckId || DEFAULT_DECK_ID),
      createdAt: editing?.createdAt ?? Date.now(),
      stats: editing?.stats ?? defaultStats(),
    }

    const nextTag = form.group.trim()
    const nextRecentTags = nextTag
      ? [nextTag, ...recentTags.filter(tag => tag !== nextTag)].slice(0, 12)
      : recentTags
    setRecentTags(nextRecentTags)
    chrome.storage.local.set({
      captureTagMeta: {
        latestTag: nextTag,
        recentTags: nextRecentTags,
      },
    })

    onSave(result)

    if (!editing) {
      setForm({
        word: '',
        reading: '',
        definition: '',
        notes: '',
        group: nextTag,
        jlpt: '',
        partOfSpeech: '',
        context: '',
        sourceUrl: '',
      })
      setError('')
    }
  }

  const fieldStyle: React.CSSProperties = {
    width: '100%',
    marginTop: 4,
    padding: '9px 11px',
    background: 'var(--surface-soft)',
    border: '1px solid var(--border)',
    borderRadius: 9,
    color: 'var(--text)',
    fontSize: 13,
    fontFamily: 'inherit',
  }
  const labelStyle: React.CSSProperties = {
    display: 'flex',
    alignItems: 'center',
    gap: 8,
    fontSize: 10.5,
    fontWeight: 800,
    color: 'var(--text-muted)',
    textTransform: 'uppercase',
    letterSpacing: '0.06em',
    marginBottom: 6,
  }
  const statBoxStyle: React.CSSProperties = {
    display: 'flex',
    flexDirection: 'column',
    gap: 2,
    padding: '6px 8px',
    borderRadius: 8,
    background: 'color-mix(in srgb, var(--bg) 30%, transparent)',
  }
  const statLabelStyle: React.CSSProperties = {
    fontSize: 9.5,
    fontWeight: 800,
    color: 'var(--text-muted)',
    textTransform: 'uppercase',
    letterSpacing: '0.06em',
  }
  const statValStyle: React.CSSProperties = {
    fontSize: 18,
    fontWeight: 900,
    lineHeight: 1.05,
    fontVariantNumeric: 'tabular-nums',
  }
  const statHintStyle: React.CSSProperties = {
    fontSize: 9.5,
    color: 'var(--text-muted)',
    marginTop: 1,
  }
  const chipStyle = (active: boolean): React.CSSProperties => ({
    padding: '6px 12px',
    borderRadius: 999,
    border: active
      ? '1px solid color-mix(in srgb, var(--accent) 60%, var(--border))'
      : '1px solid var(--border)',
    background: active
      ? 'color-mix(in srgb, var(--accent) 14%, var(--surface))'
      : 'var(--surface-soft)',
    color: active ? 'var(--accent)' : 'var(--text-muted)',
    fontSize: 12,
    fontWeight: 700,
    cursor: 'pointer',
    fontFamily: 'inherit',
    whiteSpace: 'nowrap',
    transition: 'all 0.12s',
  })
  const duplicateWord = identityMatch?.potentialLemmaDuplicate

  // Stats helpers (chỉ dùng khi editing)
  const stats = editing?.stats
  const attempts = (stats?.correctCount ?? 0) + (stats?.wrongCount ?? 0)
  const accuracyPct = attempts > 0 ? Math.round(((stats?.correctCount ?? 0) / attempts) * 100) : null
  const wrongPct = attempts > 0 ? 100 - (accuracyPct ?? 0) : null
  const avgMs = stats?.avgResponseTimeMs ?? 0
  const speedLabel = avgMs <= 0
    ? '—'
    : avgMs <= 2500 ? _c.speedFast
    : avgMs <= 5500 ? _c.speedMedium
    : _c.speedSlow
  const speedColor = avgMs <= 0
    ? 'var(--text-muted)'
    : avgMs <= 2500 ? 'var(--correct)'
    : avgMs <= 5500 ? '#f59e0b'
    : 'var(--wrong)'

  return (
    <div className="flex flex-col" style={{
      width: 480,
      maxWidth: 'calc(100vw - 32px)',
      maxHeight: 'calc(100vh - 32px)',
      background: 'var(--surface)',
      border: '1px solid var(--border-strong)',
      borderRadius: 16,
      boxShadow: 'var(--shadow-soft)',
      overflow: 'hidden',
    }}>
      {/* Header với gradient */}
      <div
        className="flex items-start justify-between flex-shrink-0"
        style={{
          padding: '16px 20px 14px',
          borderBottom: '1px solid var(--border)',
          background: 'linear-gradient(180deg, color-mix(in srgb, var(--accent) 8%, var(--surface)), var(--surface))',
        }}
      >
        <div>
          <h2 style={{ margin: 0, fontSize: 16, fontWeight: 900, lineHeight: 1.2, color: 'var(--text)' }}>{title}</h2>
          <div style={{ marginTop: 3, fontSize: 11.5, color: 'var(--text-muted)' }}>
            {editing ? _c.editSubtitle : _c.addSubtitle}
          </div>
        </div>
        <button
          onClick={onClose}
          aria-label={getT(lang).common.cancel}
          style={{
            width: 32,
            height: 32,
            borderRadius: 8,
            border: '1px solid var(--border)',
            background: 'var(--surface-soft)',
            color: 'var(--text-muted)',
            cursor: 'pointer',
            fontSize: 18,
            lineHeight: 1,
            display: 'inline-flex',
            alignItems: 'center',
            justifyContent: 'center',
          }}
        >
          ×
        </button>
      </div>

      {/* Form body */}
      <div className="flex-1 overflow-y-auto" style={{ padding: '14px 20px 18px', display: 'flex', flexDirection: 'column', gap: 14 }}>

        {/* Stats card (chỉ khi editing) */}
        {editing && stats && (
          <>
            <div style={{
              display: 'grid',
              gridTemplateColumns: 'repeat(3, 1fr)',
              gap: 8,
              padding: 12,
              borderRadius: 12,
              background: 'linear-gradient(160deg, color-mix(in srgb, var(--surface-soft) 88%, var(--accent) 6%), color-mix(in srgb, var(--surface) 96%, var(--accent-strong) 4%))',
              border: '1px solid color-mix(in srgb, var(--accent) 22%, var(--border))',
            }}>
              <div style={statBoxStyle}>
                <span style={statLabelStyle}>{_c.statsCorrect}</span>
                <span style={{ ...statValStyle, color: 'var(--correct)' }}>{stats.correctCount}</span>
                <span style={statHintStyle}>{accuracyPct !== null ? _c.accuracyHint(accuracyPct) : '—'}</span>
              </div>
              <div style={statBoxStyle}>
                <span style={statLabelStyle}>{_c.statsWrong}</span>
                <span style={{ ...statValStyle, color: 'var(--wrong)' }}>{stats.wrongCount}</span>
                <span style={statHintStyle}>{wrongPct !== null ? _c.wrongPctHint(wrongPct) : '—'}</span>
              </div>
              <div style={statBoxStyle}>
                <span style={statLabelStyle}>{_c.statsSpeedAvg}</span>
                <span style={{ ...statValStyle, color: 'var(--accent-strong)' }}>
                  {avgMs > 0 ? (avgMs / 1000).toFixed(1) : '—'}
                  {avgMs > 0 && <span style={{ fontSize: 13, fontWeight: 700, color: 'var(--text-muted)' }}> s</span>}
                </span>
                <span style={{ ...statHintStyle, color: speedColor }}>{speedLabel}</span>
              </div>
            </div>
            <div style={{
              display: 'flex',
              flexWrap: 'wrap',
              gap: 12,
              padding: '0 4px',
              fontSize: 11,
              color: 'var(--text-muted)',
            }}>
              <span>{_c.statsReviews} <b style={{ color: 'var(--text)', fontWeight: 800 }}>{stats.repetitions}</b></span>
              <span>·</span>
              <span>{_c.statsAdded} <b style={{ color: 'var(--text)', fontWeight: 800 }}>{new Date(editing.createdAt).toLocaleDateString(lang)}</b></span>
              {stats.lastReviewedAt > 0 && (
                <>
                  <span>·</span>
                  <span>{_c.statsLastReview} <b style={{ color: 'var(--text)', fontWeight: 800 }}>{new Date(stats.lastReviewedAt).toLocaleDateString(lang)}</b></span>
                </>
              )}
            </div>
          </>
        )}

        {/* Word */}
        <div>
          <label style={labelStyle}>
            {ll.wordLabel} <span style={{ color: 'var(--wrong)' }}>*</span>
            {lookingUp && (
              <span style={{
                fontSize: 9.5,
                padding: '1px 6px',
                borderRadius: 4,
                background: 'color-mix(in srgb, var(--accent) 18%, transparent)',
                color: 'var(--accent-strong)',
                fontWeight: 700,
                letterSpacing: '0.04em',
                textTransform: 'none',
              }}>{_c.lookingUp}</span>
            )}
          </label>
          <input
            type="text"
            value={form.word}
            onChange={e => handleWordChange(e.target.value)}
            placeholder={ll.wordPlaceholder}
            style={{ ...fieldStyle, fontSize: 18, fontWeight: 700, fontFamily: '"Noto Sans JP", system-ui, sans-serif' }}
            autoFocus
          />
          {!editing && duplicateWord && identityMatch?.confidence === 'high' && (
            <div
              style={{
                marginTop: 10,
                padding: '10px 12px',
                borderRadius: 12,
                border: '1px solid rgba(251,191,36,0.35)',
                background: 'rgba(251,191,36,0.10)',
                color: 'var(--text)',
              }}
            >
              <div style={{ fontSize: 12, fontWeight: 800, color: '#fbbf24', textTransform: 'uppercase', letterSpacing: '0.06em' }}>
                {_c.lemmaDuplicateTitle}
              </div>
              <div style={{ marginTop: 6, fontSize: 13, lineHeight: 1.5 }}>
                {_c.lemmaDuplicateBody} <strong>{duplicateWord.word}</strong>
                {duplicateWord.reading ? ` (${duplicateWord.reading})` : ''}.
              </div>
              {duplicateWord.definition && (
                <div style={{ marginTop: 6, fontSize: 12, color: 'var(--text-muted)', lineHeight: 1.5 }}>
                  {duplicateWord.definition}
                </div>
              )}
              <div style={{ display: 'flex', gap: 8, flexWrap: 'wrap', marginTop: 10 }}>
                <button
                  onClick={() => onUseExisting?.(duplicateWord)}
                  className="text-sm"
                  style={{
                    padding: '8px 10px',
                    borderRadius: 10,
                    border: 'none',
                    background: '#fbbf24',
                    color: '#1f2937',
                    fontWeight: 700,
                    cursor: 'pointer',
                  }}
                >
                  {_c.useExisting}
                </button>
                <button
                  onClick={() => {
                    setIdentityAcknowledged(true)
                    setError('')
                  }}
                  className="text-sm"
                  style={{
                    padding: '8px 10px',
                    borderRadius: 10,
                    border: '1px solid var(--border)',
                    background: identityAcknowledged ? 'rgba(74, 222, 128, 0.12)' : 'transparent',
                    color: identityAcknowledged ? '#4ade80' : 'var(--text-muted)',
                    fontWeight: 700,
                    cursor: 'pointer',
                  }}
                >
                  {identityAcknowledged ? _c.willAddNew : _c.addAsNew}
                </button>
              </div>
            </div>
          )}
        </div>

        {/* Reading */}
        <div>
          <label style={labelStyle}>{ll.readingLabel}</label>
          <input
            type="text"
            value={form.reading}
            onChange={e => set('reading', e.target.value)}
            placeholder={ll.readingPlaceholder}
            style={{ ...fieldStyle, fontFamily: '"Noto Sans JP", system-ui, sans-serif' }}
          />
        </div>

        {/* Definition */}
        <div>
          <label style={labelStyle}>{_c.meaningLabel}</label>
          <textarea
            value={form.definition}
            onChange={e => set('definition', e.target.value)}
            placeholder={_c.meaningPlaceholder}
            rows={2}
            style={{ ...fieldStyle, resize: 'vertical', minHeight: 56, lineHeight: 1.5 }}
          />
        </div>

        {/* JLPT chips */}
        <div>
          <label style={labelStyle}>{ll.levelLabel}</label>
          <div style={{ display: 'flex', flexWrap: 'wrap', gap: 6 }}>
            {ll.levelOptions.map((level) => (
              <button
                key={level}
                type="button"
                onClick={() => set('jlpt', form.jlpt === level ? '' : level)}
                style={chipStyle(form.jlpt === level)}
              >
                {level}
              </button>
            ))}
          </div>
        </div>

        {/* POS chips */}
        <div>
          <label style={labelStyle}>{_c.posLabel}</label>
          <div style={{ display: 'flex', flexWrap: 'wrap', gap: 6 }}>
            {posOptions.map((option) => (
              <button
                key={option.value}
                type="button"
                onClick={() => set('partOfSpeech', form.partOfSpeech === option.value ? '' : option.value)}
                style={chipStyle(form.partOfSpeech === option.value)}
              >
                {option.label}
              </button>
            ))}
          </div>
        </div>

        {/* Group */}
        <div>
          <label style={labelStyle}>{_c.groupLabel}</label>
          <input
            type="text"
            list="capture-tag-list"
            value={form.group}
            onChange={e => set('group', e.target.value)}
            placeholder={_c.groupPlaceholder}
            style={fieldStyle}
          />
          <datalist id="capture-tag-list">
            {recentTags.map(tag => <option key={tag} value={tag} />)}
          </datalist>
        </div>

        {/* Notes */}
        <div>
          <label style={labelStyle}>{_c.notesLabel}</label>
          <textarea
            value={form.notes}
            onChange={e => set('notes', e.target.value)}
            placeholder={_c.notesPlaceholder}
            rows={2}
            style={{ ...fieldStyle, resize: 'vertical', minHeight: 56, lineHeight: 1.5 }}
          />
        </div>

        {error && (
          <div className="text-sm px-3 py-2 rounded" style={{ background: 'rgba(244,67,54,0.15)', color: 'var(--wrong)' }}>
            {error}
          </div>
        )}
      </div>

      {/* Footer */}
      <div
        className="flex gap-2 flex-shrink-0"
        style={{
          padding: '14px 20px',
          borderTop: '1px solid var(--border)',
          background: 'color-mix(in srgb, var(--bg) 20%, transparent)',
        }}
      >
        <button
          onClick={handleSave}
          style={{
            flex: 1,
            padding: '10px 16px',
            borderRadius: 10,
            border: 'none',
            background: 'linear-gradient(180deg, var(--accent), color-mix(in srgb, var(--accent) 80%, var(--accent-strong)))',
            color: '#000',
            fontWeight: 800,
            fontSize: 13,
            cursor: 'pointer',
            boxShadow: '0 4px 10px color-mix(in srgb, var(--accent) 30%, transparent)',
          }}
        >
          {editing ? _c.saveChanges : _c.saveAndContinue}
        </button>
        <button
          onClick={onClose}
          style={{
            flex: '0 0 90px',
            padding: '10px 16px',
            borderRadius: 10,
            border: '1px solid var(--border)',
            background: 'var(--surface-soft)',
            color: 'var(--text-muted)',
            fontWeight: 800,
            fontSize: 13,
            cursor: 'pointer',
          }}
        >
          {getT(lang).common.cancel}
        </button>
      </div>
    </div>
  )
}

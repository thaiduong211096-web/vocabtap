import { useRef, useState } from 'react'
import type { Word } from '../shared/types'
import { defaultStats, DEFAULT_DECK_ID } from '../shared/types'
import { getSettings } from '../shared/storage'
import { searchDict } from '../shared/db'
import { STANDARD_JLPT_LEVELS, normalizeJlptLabel } from '../shared/jlpt'
import { getPosOptions, type AppLang } from '../shared/i18n'
import { getT } from '../shared/locales'

interface Props {
  lang: AppLang
  existingWords: Word[]
  onImport: (words: Word[]) => void
  onClose: () => void
}

type ImportTab = 'text' | 'json'

interface ParseResult {
  words: Word[]
  skipped: number
  errors: string[]
}

function parseText(content: string, delimiter: string, existingSet: Set<string>, lang: AppLang): ParseResult {
  const sep = delimiter.trim() || ' '
  const lines = content.split('\n').flatMap(line => {
    const t = line.trim()
    return t ? [t] : []
  })
  const words: Word[] = []
  const errors: string[] = []
  let skipped = 0

  for (let i = 0; i < lines.length; i++) {
    const line = lines[i]
    const parts = line.split(sep).flatMap(part => {
      const t = part.trim()
      return t ? [t] : []
    })
    if (parts.length < 2) {
      errors.push(getT(lang).bulkImport.missingColumns(i + 1))
      continue
    }

    let word: string
    let reading: string | undefined
    let definition: string
    let notes: string | undefined

    if (parts.length >= 3) {
      word = parts[0]
      reading = parts[1]
      definition = parts[2]
      notes = parts.slice(3).join(' ') || undefined
    } else {
      word = parts[0]
      definition = parts[1]
    }

    const notesMatch = definition.match(/\(([^)]+)\)/)
    if (notesMatch && !notes) {
      notes = notesMatch[1]
      definition = definition.replace(/\s*\([^)]+\)/, '').trim()
    }

    if (existingSet.has(word)) {
      skipped++
      continue
    }

    words.push({
      id: crypto.randomUUID(),
      word,
      reading: reading ?? '',
      definition,
      notes: notes ?? '',
      context: '',
      sourceUrl: '',
      tags: {},
      createdAt: Date.now(),
      stats: defaultStats(),
    })
    existingSet.add(word)
  }

  return { words, skipped, errors }
}

function parseJSON(content: string, existingSet: Set<string>, lang: AppLang): ParseResult {
  const raw: unknown = JSON.parse(content)
  const arr = Array.isArray(raw) ? raw : null
  if (!arr) throw new Error(getT(lang).bulkImport.jsonMustBeArray)

  const words: Word[] = []
  let skipped = 0

  for (const item of arr as Record<string, unknown>[]) {
    const word = String(item['word'] ?? '').trim()
    if (!word) continue
    if (existingSet.has(word)) {
      skipped++
      continue
    }

    const definition = String(
      item['definition'] ?? item['meaning_vi'] ?? item['meaning'] ?? ''
    ).trim()

    words.push({
      id: String(item['id'] ?? crypto.randomUUID()),
      word,
      reading: String(item['reading'] ?? '').trim(),
      definition,
      notes: String(item['notes'] ?? '').trim(),
      context: String(item['context'] ?? ''),
      sourceUrl: String(item['sourceUrl'] ?? ''),
      tags: {
        jlpt: (item['tags'] as any)?.jlpt ?? item['jlpt'] ?? undefined,
        partOfSpeech: (item['tags'] as any)?.partOfSpeech ?? item['type'] ?? undefined,
      },
      createdAt: Number(item['createdAt'] ?? Date.now()),
      stats: (item['stats'] as Word['stats']) ?? defaultStats(),
    })
    existingSet.add(word)
  }

  return { words, skipped, errors: [] }
}

export default function BulkImportPanel({ lang, existingWords, onImport, onClose }: Props) {
  const _t = getT(lang).bulkImport
  const posOptions = getPosOptions(lang)
  const [tab, setTab] = useState<ImportTab>('text')
  const [text, setText] = useState('')
  const [delimiter, setDelimiter] = useState(',')
  const [file, setFile] = useState<File | null>(null)
  const [result, setResult] = useState<ParseResult | null>(null)
  const [error, setError] = useState('')
  const [importing, setImporting] = useState(false)
  const [groupLabel, setGroupLabel] = useState('')
  const [batchJlpt, setBatchJlpt] = useState<string>('')
  const [batchPos, setBatchPos] = useState<string>('')
  const fileRef = useRef<HTMLInputElement>(null)

  const lineCount = text.split('\n').filter(line => line.trim()).length

  async function handleImport() {
    setError('')
    setResult(null)
    setImporting(true)

    try {
      const existingSet = new Set(existingWords.map(word => word.word))
      let parsed: ParseResult

      if (tab === 'text') {
        if (!text.trim()) throw new Error(_t.noContent)
        parsed = parseText(text, delimiter, existingSet, lang)
      } else {
        if (!file) throw new Error(_t.noFile)
        const content = await file.text()
        parsed = parseJSON(content, existingSet, lang)
      }

      if (parsed.words.length === 0 && parsed.skipped === 0) {
        throw new Error(_t.noValidWords)
      }

      const currentSettings = await getSettings()
      const deckId = currentSettings.activeDeckId || DEFAULT_DECK_ID
      const group = groupLabel.trim() || undefined
      const jlpt = batchJlpt || undefined
      const pos = batchPos || undefined
      parsed.words.forEach(word => {
        word.deckId = word.deckId ?? deckId
        if (group) word.tags.group = group
        if (jlpt && !word.tags.jlpt) word.tags.jlpt = normalizeJlptLabel(jlpt)
        if (pos && !word.tags.partOfSpeech) word.tags.partOfSpeech = pos
      })

      await Promise.all(parsed.words.map(async word => {
        if (word.tags.jlpt && word.tags.partOfSpeech) return
        const entry = await searchDict(word.word).catch(() => undefined)
        if (!entry) return
        if (!word.tags.jlpt && entry.jlpt) word.tags.jlpt = normalizeJlptLabel(entry.jlpt)
        if (!word.tags.partOfSpeech && entry.partOfSpeech) word.tags.partOfSpeech = entry.partOfSpeech
        if (!word.reading && entry.reading) word.reading = entry.reading
      }))

      setResult(parsed)
      if (parsed.words.length > 0) onImport(parsed.words)
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err))
    } finally {
      setImporting(false)
    }
  }

  const inputStyle: React.CSSProperties = {
    background: 'var(--surface)',
    border: '1px solid var(--border)',
    borderRadius: 6,
    color: 'var(--text)',
    outline: 'none',
  }

  return (
    <div className="flex flex-col h-full">
      <div
        className="flex items-center justify-between px-5 py-4 flex-shrink-0"
        style={{ borderBottom: '1px solid var(--border)' }}
      >
        <h2 className="font-bold text-base" style={{ color: 'var(--text)' }}>
          {_t.title}
        </h2>
        <button onClick={onClose} className="text-xl leading-none" style={{ color: 'var(--text-muted)' }}>
          ×
        </button>
      </div>

      <div className="flex-1 overflow-y-auto px-5 py-4 flex flex-col gap-4">
        <div style={{ display: 'flex', borderBottom: '1px solid var(--border)', marginBottom: 4 }}>
          {(['text', 'json'] as const).map(currentTab => (
            <button
              key={currentTab}
              onClick={() => {
                setTab(currentTab)
                setResult(null)
                setError('')
              }}
              style={{
                padding: '6px 16px',
                background: 'none',
                border: 'none',
                borderBottom: tab === currentTab ? '2px solid var(--accent)' : '2px solid transparent',
                color: tab === currentTab ? 'var(--accent)' : 'var(--text-muted)',
                cursor: 'pointer',
                fontSize: '0.85rem',
                fontWeight: tab === currentTab ? 600 : 400,
                marginBottom: -1,
              }}
            >
              {currentTab === 'text' ? _t.tabText : _t.tabJson}
            </button>
          ))}
        </div>

        {tab === 'text' && (
          <>
            <div style={{ fontSize: '0.8rem', color: 'var(--text-muted)', lineHeight: 1.6 }}>
              {_t.eachLine} <code style={{ color: 'var(--accent)' }}>{_t.eachLineFormat}</code>
              <br />
              {_t.notesAutoPrefix}<code>()</code>{_t.notesAutoSuffix}
            </div>

            <div style={{ display: 'flex', alignItems: 'center', gap: 10 }}>
              <label style={{ fontSize: '0.85rem', color: 'var(--text-muted)', whiteSpace: 'nowrap' }}>
                {_t.delimiterLabel}
              </label>
              <input
                value={delimiter}
                onChange={e => setDelimiter(e.target.value)}
                placeholder={_t.delimiterPlaceholder}
                style={{ ...inputStyle, width: 120, padding: '5px 8px', fontSize: '0.85rem' }}
              />
              <span style={{ fontSize: '0.75rem', color: 'var(--text-muted)' }}>
                {_t.examples} <code>,</code> &nbsp;<code>/</code>
              </span>
            </div>

            <textarea
              value={text}
              onChange={e => setText(e.target.value)}
              placeholder={_t.textPlaceholder}
              rows={12}
              style={{
                ...inputStyle,
                width: '100%',
                padding: '10px 12px',
                fontSize: '0.85rem',
                resize: 'vertical',
                lineHeight: 1.6,
              }}
            />

            {lineCount > 0 && (
              <div style={{ fontSize: '0.75rem', color: 'var(--text-muted)', marginTop: -8 }}>
                {_t.linesUnit(lineCount)}
              </div>
            )}
          </>
        )}

        {tab === 'json' && (
          <>
            <div style={{ fontSize: '0.8rem', color: 'var(--text-muted)', lineHeight: 1.6 }}>
              {_t.jsonDescription}
            </div>
            <pre
              style={{
                ...inputStyle,
                padding: '10px 12px',
                fontSize: '0.73rem',
                color: 'var(--text-muted)',
                overflowX: 'auto',
                margin: 0,
              }}
            >
{_t.jsonExample}
            </pre>

            <input
              ref={fileRef}
              type="file"
              accept=".json"
              onChange={e => {
                setFile(e.target.files?.[0] ?? null)
                setResult(null)
              }}
              style={{ display: 'none' }}
            />
            <div style={{ display: 'flex', alignItems: 'center', gap: 10 }}>
              <button
                onClick={() => fileRef.current?.click()}
                style={{
                  ...inputStyle,
                  padding: '7px 16px',
                  cursor: 'pointer',
                  fontSize: '0.85rem',
                  whiteSpace: 'nowrap',
                }}
              >
                {_t.chooseJsonFile}
              </button>
              {file && <span style={{ fontSize: '0.82rem', color: 'var(--text-muted)' }}>{file.name}</span>}
            </div>
          </>
        )}

        {error && (
          <div
            style={{
              padding: '8px 12px',
              background: 'rgba(244,67,54,0.1)',
              border: '1px solid var(--wrong)',
              borderRadius: 6,
              fontSize: '0.82rem',
              color: 'var(--wrong)',
            }}
          >
            {error}
          </div>
        )}

        <div
          style={{
            display: 'flex',
            flexDirection: 'column',
            gap: 8,
            padding: '10px 12px',
            background: 'rgba(56,189,248,0.04)',
            border: '1px solid var(--border)',
            borderRadius: 8,
          }}
        >
          <div style={{ fontSize: '0.78rem', color: 'var(--text-muted)', fontWeight: 600 }}>
            {_t.batchLabelsTitle}
          </div>

          <div style={{ display: 'flex', alignItems: 'center', gap: 10 }}>
            <label
              style={{ fontSize: '0.85rem', color: 'var(--text-muted)', whiteSpace: 'nowrap', width: 80 }}
            >
              {_t.groupLabelLabel}
            </label>
            <input
              value={groupLabel}
              onChange={e => setGroupLabel(e.target.value)}
              placeholder={_t.groupLabelPlaceholder}
              style={{ ...inputStyle, flex: 1, padding: '5px 8px', fontSize: '0.85rem' }}
            />
          </div>

          <div style={{ display: 'flex', alignItems: 'center', gap: 10 }}>
            <label
              style={{ fontSize: '0.85rem', color: 'var(--text-muted)', whiteSpace: 'nowrap', width: 80 }}
            >
              {_t.jlptLevelLabel}
            </label>
            <input
              type="text"
              list="bulk-import-jlpt-list"
              value={batchJlpt}
              onChange={e => setBatchJlpt(e.target.value)}
              placeholder={_t.notSetPlaceholder}
              style={{ ...inputStyle, padding: '5px 8px', fontSize: '0.85rem', flex: 1 }}
            />
            <datalist id="bulk-import-jlpt-list">
              {STANDARD_JLPT_LEVELS.map(level => (
                <option key={level} value={level} />
              ))}
            </datalist>
          </div>

          <div style={{ display: 'flex', alignItems: 'center', gap: 10 }}>
            <label
              style={{ fontSize: '0.85rem', color: 'var(--text-muted)', whiteSpace: 'nowrap', width: 80 }}
            >
              {_t.posLabel}
            </label>
            <select
              value={batchPos}
              onChange={e => setBatchPos(e.target.value)}
              style={{ ...inputStyle, padding: '5px 8px', fontSize: '0.85rem', flex: 1 }}
            >
              <option value="">{_t.notSetOption}</option>
              {posOptions.map(option => (
                <option key={option.value} value={option.value}>
                  {option.label}
                </option>
              ))}
            </select>
          </div>
        </div>

        {result && (
          <div
            style={{
              padding: '10px 14px',
              background: 'rgba(76,175,80,0.1)',
              border: '1px solid var(--correct)',
              borderRadius: 6,
              fontSize: '0.85rem',
              color: 'var(--correct)',
              lineHeight: 1.7,
            }}
          >
            {result.words.length > 0 && (
              <div>
                {_t.addedWords(result.words.length)}
              </div>
            )}
            {result.skipped > 0 && (
              <div style={{ color: 'var(--text-muted)' }}>
                {_t.skippedExisting(result.skipped)}
              </div>
            )}
            {result.errors.length > 0 && (
              <div style={{ color: 'var(--wrong)' }}>
                {_t.linesWithErrors(result.errors.length)}
              </div>
            )}
          </div>
        )}
      </div>

      <div
        className="flex gap-2 px-5 py-4 flex-shrink-0"
        style={{ borderTop: '1px solid var(--border)' }}
      >
        <button
          onClick={handleImport}
          disabled={importing}
          style={{
            flex: 1,
            padding: '8px 0',
            borderRadius: 7,
            border: 'none',
            background: importing ? 'var(--border)' : 'var(--accent)',
            color: importing ? 'var(--text-muted)' : '#000',
            cursor: importing ? 'not-allowed' : 'pointer',
            fontSize: '0.9rem',
            fontWeight: 700,
          }}
        >
          {importing
            ? _t.importing
            : tab === 'text' && lineCount > 0
              ? _t.importLines(lineCount)
              : _t.importBtn}
        </button>
        <button
          onClick={onClose}
          style={{
            padding: '8px 16px',
            borderRadius: 7,
            border: 'none',
            background: 'var(--border)',
            color: 'var(--text)',
            cursor: 'pointer',
            fontSize: '0.85rem',
          }}
        >
          {getT(lang).common.close}
        </button>
      </div>
    </div>
  )
}

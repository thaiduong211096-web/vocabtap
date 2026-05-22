import { useState, useEffect, useRef } from 'react'
import type { DictEntry } from '../shared/types'
import { importEntries, clearDict, getDictCount } from '../shared/db'
import { getSettings } from '../shared/storage'
import { resolveAppLanguage, type AppLang } from '../shared/i18n'
import { getT } from '../shared/locales'

// ---- Parse helpers ----

function parseJSON(content: string, invalidJsonMessage: string): DictEntry[] {
  const parsed: unknown = JSON.parse(content)
  // Hỗ trợ cả array thẳng lẫn { meta, words: [...] }
  const raw = Array.isArray(parsed)
    ? parsed
    : Array.isArray((parsed as any)?.words)
      ? (parsed as any).words
      : null
  if (!raw) throw new Error(invalidJsonMessage)

  const entries: DictEntry[] = []
  for (const item of raw as Record<string, unknown>[]) {
    const word = String(item['word'] ?? '').trim()
    if (!word) continue

    // definitions: support array or single-field fallbacks
    let definitions: string[]
    if (Array.isArray(item['definitions'])) {
      definitions = (item['definitions'] as unknown[]).flatMap((v) => {
        const s = String(v)
        return s ? [s] : []
      })
    } else {
      const single = String(item['definition'] ?? item['meaning_en'] ?? item['meaning'] ?? item['meaning_vi'] ?? '').trim()
      definitions = single ? [single] : []
    }
    if (definitions.length === 0) continue

    entries.push({
      word,
      reading: item['reading'] ? String(item['reading']).trim() : undefined,
      definitions,
      jlpt: item['jlpt'] ? String(item['jlpt']).trim() : undefined,
      partOfSpeech: item['partOfSpeech']
        ? String(item['partOfSpeech']).trim()
        : item['type']
          ? String(item['type']).trim()
          : undefined,
    })
  }
  return entries
}

function parseBulk(content: string, delimiter: string): DictEntry[] {
  const sep = delimiter.trim() || ' '
  const lines = content.split('\n').flatMap((l) => {
    const t = l.trim()
    return t ? [t] : []
  })

  const entries: DictEntry[] = []
  for (const line of lines) {
    const parts = line.split(sep).flatMap((p) => {
      const t = p.trim()
      return t ? [t] : []
    })
    if (parts.length < 2) continue

    let word: string
    let reading: string | undefined
    let definition: string

    if (parts.length >= 3) {
      word = parts[0]
      reading = parts[1]
      definition = parts.slice(2).join(' ')
    } else {
      word = parts[0]
      reading = undefined
      definition = parts[1]
    }

    if (!word || !definition) continue
    entries.push({
      word,
      reading: reading || undefined,
      definitions: [definition],
    })
  }
  return entries
}

function formatSize(bytes: number): string {
  if (bytes < 1024) return `${bytes} B`
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`
  return `${(bytes / 1024 / 1024).toFixed(1)} MB`
}

// ---- Component ----

type ImportTab = 'json' | 'bulk'

interface ImportResult {
  count: number
  error?: string
}

export default function ImportDictionary() {
  const [tab, setTab] = useState<ImportTab>('json')
  const [file, setFile] = useState<File | null>(null)
  const [bulkText, setBulkText] = useState('')
  const [delimiter, setDelimiter] = useState(',')
  const [progress, setProgress] = useState<number | null>(null)
  const [result, setResult] = useState<ImportResult | null>(null)
  const [dictCount, setDictCount] = useState<number | null>(null)
  const [importing, setImporting] = useState(false)
  const [lang, setLang] = useState<AppLang>('en')
  const t = getT(lang).importDictionary
  const fileInputRef = useRef<HTMLInputElement>(null)

  useEffect(() => {
    getDictCount().then(setDictCount).catch(() => setDictCount(0))
    getSettings().then((settings) => setLang(resolveAppLanguage(settings))).catch(() => setLang('en'))
  }, [])

  function handleFileChange(e: React.ChangeEvent<HTMLInputElement>) {
    setFile(e.target.files?.[0] ?? null)
    setResult(null)
    setProgress(null)
  }

  async function handleImport() {
    setResult(null)
    setImporting(true)
    setProgress(0)

    try {
      let entries: DictEntry[]

      if (tab === 'json') {
        if (!file) throw new Error(t.noFile)
        const content = await file.text()
        entries = parseJSON(content, t.invalidJson)
      } else {
        if (!bulkText.trim()) throw new Error(t.noContent)
        entries = parseBulk(bulkText, delimiter)
      }

      if (entries.length === 0) throw new Error(t.noValidWords)

      await importEntries(entries, (pct) => setProgress(pct))
      const newCount = await getDictCount()
      setDictCount(newCount)
      setResult({ count: entries.length })
    } catch (err) {
      setResult({ count: 0, error: err instanceof Error ? err.message : String(err) })
    } finally {
      setImporting(false)
      setProgress(null)
    }
  }

  async function handleClear() {
    if (!window.confirm(t.clearConfirm)) return
    await clearDict()
    setDictCount(0)
    setResult(null)
  }

  const bulkLineCount = bulkText.split('\n').flatMap((l) => {
    const t = l.trim()
    return t ? [t] : []
  }).length

  const canImport =
    !importing && (tab === 'json' ? !!file : bulkText.trim().length > 0)

  return (
    <div style={{ maxWidth: 640 }}>

      {/* Dict status bar */}
      <div
        style={{
          display: 'flex',
          alignItems: 'center',
          justifyContent: 'space-between',
          padding: '10px 14px',
          background: 'var(--surface)',
          border: '1px solid var(--border)',
          borderRadius: '8px',
          marginBottom: '20px',
        }}
      >
        <div style={{ fontSize: '0.85rem' }}>
          <span style={{ color: 'var(--text-muted)' }}>{t.currentDictionary} </span>
          <span style={{ fontWeight: 700, color: 'var(--accent)' }}>
            {dictCount === null ? '...' : dictCount.toLocaleString()} {t.wordsUnit}
          </span>
        </div>
        {dictCount !== null && dictCount > 0 && (
          <button
            onClick={handleClear}
            style={{
              background: 'none',
              border: '1px solid var(--wrong)',
              color: 'var(--wrong)',
              padding: '3px 10px',
              borderRadius: '5px',
              cursor: 'pointer',
              fontSize: '0.78rem',
            }}
          >
            {t.clearAll}
          </button>
        )}
      </div>

      {/* Tab bar */}
      <div
        style={{
          display: 'flex',
          borderBottom: '1px solid var(--border)',
          marginBottom: '20px',
          gap: '2px',
        }}
      >
        {(['json', 'bulk'] as const).map((t) => (
          <button
            key={t}
            onClick={() => { setTab(t); setResult(null); setProgress(null) }}
            style={{
              padding: '7px 18px',
              background: 'none',
              border: 'none',
              borderBottom: tab === t ? '2px solid var(--accent)' : '2px solid transparent',
              color: tab === t ? 'var(--accent)' : 'var(--text-muted)',
              cursor: 'pointer',
              fontSize: '0.88rem',
              fontWeight: tab === t ? 600 : 400,
              marginBottom: '-1px',
            }}
          >
            {t === 'json' ? getT(lang).importDictionary.jsonFile : getT(lang).importDictionary.plainText}
          </button>
        ))}
      </div>

      {/* ---- JSON tab ---- */}
      {tab === 'json' && (
        <div style={{ display: 'flex', flexDirection: 'column', gap: '16px' }}>
          <div>
            <div style={{ fontSize: '0.82rem', color: 'var(--text-muted)', marginBottom: '10px' }}>
              {t.jsonFormatHint}
            </div>
            <pre
              style={{
                background: 'var(--surface)',
                border: '1px solid var(--border)',
                borderRadius: '6px',
                padding: '10px 12px',
                fontSize: '0.75rem',
                color: 'var(--text-muted)',
                overflowX: 'auto',
                margin: 0,
              }}
            >
{`[
  { "word": "食べる", "reading": "たべる",
    "definitions": ["ăn"], "jlpt": "N5" },
  { "word": "お兄さん", "meaning_vi": "anh trai",
    "jlpt": "N5", "type": "danh từ" }
]`}
            </pre>
          </div>

          {/* File picker */}
          <div>
            <input
              ref={fileInputRef}
              type="file"
              accept=".json,application/json"
              onChange={handleFileChange}
              style={{ display: 'none' }}
            />
            <div style={{ display: 'flex', alignItems: 'center', gap: '10px' }}>
              <button
                onClick={() => fileInputRef.current?.click()}
                style={{
                  padding: '7px 16px',
                  background: 'var(--surface)',
                  border: '1px solid var(--border)',
                  borderRadius: '6px',
                  color: 'var(--text)',
                  cursor: 'pointer',
                  fontSize: '0.85rem',
                  whiteSpace: 'nowrap',
                }}
              >
                {t.chooseJsonFile}
              </button>
              {file && (
                <span style={{ fontSize: '0.82rem', color: 'var(--text-muted)' }}>
                  {file.name}{' '}
                  <span style={{ color: 'var(--accent)' }}>({formatSize(file.size)})</span>
                </span>
              )}
            </div>
          </div>
        </div>
      )}

      {/* ---- Bulk text tab ---- */}
      {tab === 'bulk' && (
        <div style={{ display: 'flex', flexDirection: 'column', gap: '14px' }}>
          <div style={{ fontSize: '0.82rem', color: 'var(--text-muted)' }}>
            {t.bulkFormatHint} <code style={{ color: 'var(--accent)' }}>{t.bulkFormatCode}</code>
            &nbsp;{t.bulkFormatSuffix}
          </div>

          {/* Delimiter */}
          <div style={{ display: 'flex', alignItems: 'center', gap: '10px' }}>
            <label htmlFor="bulk-delimiter-input" style={{ fontSize: '0.85rem', color: 'var(--text-muted)', whiteSpace: 'nowrap' }}>
              {t.delimiter}
            </label>
            <input
              value={delimiter}
              onChange={(e) => setDelimiter(e.target.value)}
              placeholder={t.delimiterPlaceholder}
              style={{
                width: 120,
                padding: '5px 8px',
                background: 'var(--surface)',
                border: '1px solid var(--border)',
                borderRadius: '5px',
                color: 'var(--text)',
                fontSize: '0.85rem',
              }}
              id="bulk-delimiter-input"
            />
            <span style={{ fontSize: '0.75rem', color: 'var(--text-muted)' }}>
              {t.delimiterExample} <code>,</code> &nbsp;<code>/</code> &nbsp;<code>tab</code>
            </span>
          </div>

          {/* Textarea */}
          <textarea
            value={bulkText}
            onChange={(e) => setBulkText(e.target.value)}
            placeholder={'食べる,たべる,ăn\n飲む,のむ,uống\n...'}
            rows={10}
            style={{
              width: '100%',
              padding: '10px 12px',
              background: 'var(--surface)',
              border: '1px solid var(--border)',
              borderRadius: '6px',
              color: 'var(--text)',
              fontSize: '0.85rem',
              fontFamily: '"Noto Sans JP", monospace',
              resize: 'vertical',
              lineHeight: 1.6,
            }}
          />
          {bulkLineCount > 0 && (
            <div style={{ fontSize: '0.78rem', color: 'var(--text-muted)', marginTop: '-8px' }}>
              {t.importLines(bulkLineCount)}
            </div>
          )}
        </div>
      )}

      {/* ---- Progress bar ---- */}
      {progress !== null && (
        <div style={{ marginTop: '18px' }}>
          <div
            style={{
              height: 6,
              background: 'var(--border)',
              borderRadius: 3,
              overflow: 'hidden',
            }}
          >
            <div
              style={{
                height: '100%',
                width: `${progress}%`,
                background: 'var(--accent)',
                transition: 'width 0.2s',
                borderRadius: 3,
              }}
            />
          </div>
          <div style={{ fontSize: '0.75rem', color: 'var(--text-muted)', marginTop: 4 }}>
            {t.importingProgress(progress)}
          </div>
        </div>
      )}

      {/* ---- Result ---- */}
      {result && (
        <div
          style={{
            marginTop: '16px',
            padding: '10px 14px',
            borderRadius: '7px',
            background: result.error
              ? 'rgba(244,67,54,0.1)'
              : 'rgba(76,175,80,0.1)',
            border: `1px solid ${result.error ? 'var(--wrong)' : 'var(--correct)'}`,
            fontSize: '0.85rem',
            color: result.error ? 'var(--wrong)' : 'var(--correct)',
          }}
        >
          {result.error
            ? `${t.errorPrefix} ${result.error}`
            : t.importSuccess(result.count)}
        </div>
      )}

      {/* ---- Import button ---- */}
      <div style={{ marginTop: '20px' }}>
        <button
          onClick={handleImport}
          disabled={!canImport}
          style={{
            padding: '9px 28px',
            background: canImport ? 'var(--accent)' : 'var(--border)',
            color: canImport ? '#fff' : 'var(--text-muted)',
            border: 'none',
            borderRadius: '7px',
            cursor: canImport ? 'pointer' : 'not-allowed',
            fontSize: '0.9rem',
            fontWeight: 700,
            transition: 'opacity 0.15s',
          }}
        >
          {importing
            ? t.importing
            : tab === 'bulk' && bulkLineCount > 0
              ? t.importLines(bulkLineCount)
              : t.import}
        </button>
      </div>
    </div>
  )
}

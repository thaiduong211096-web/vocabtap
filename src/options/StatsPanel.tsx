import { useMemo, useState } from 'react'
import type { Settings, Word } from '../shared/types'
import type { AppLang } from '../shared/i18n'
import { getT } from '../shared/locales'
import { downloadDiagnosticBundle } from '../shared/diagnosticBundle'
import { downloadIntegrityLog, isSchedulerTelemetryDevBuild } from '../shared/integrityLog'
import DailyStatsPanel from './DailyStatsPanel'
import LibraryStatsPanel from './LibraryStatsPanel'

interface Props {
  lang: AppLang
  words: Word[]
  settings: Settings
  onEdit: (word: Word) => void
}

export type SubTab = 'today' | 'activity'
export type Period = 'month' | 'quarter' | 'year'

const DAY_MS = 86_400_000

function todayKey(): string {
  const d = new Date()
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`
}

function formatDateShort(date: string, lang: AppLang): string {
  const d = new Date(`${date}T00:00:00`)
  const locale = lang === 'vi' ? 'vi' : lang === 'ja' ? 'ja' : lang === 'ko' ? 'ko' : lang === 'zh' ? 'zh' : 'en'
  return d.toLocaleDateString(locale, { day: 'numeric', month: 'short', year: 'numeric' })
}

function startOfDay(d: Date): Date { const c = new Date(d); c.setHours(0, 0, 0, 0); return c }

// ---- Compact metric strip item ----

export interface CompactMetricProps {
  label: string
  value: string | number
  unit?: string
  hint: string
  color?: string
}

export function CompactMetric({ label, value, unit, hint, color = 'var(--text)' }: CompactMetricProps) {
  return (
    <div style={{
      padding: '10px 12px',
      borderRadius: 12,
      background: 'linear-gradient(160deg, color-mix(in srgb, var(--surface-soft, var(--surface)) 92%, var(--accent) 6%), color-mix(in srgb, var(--surface) 96%, #1e3a8a 4%))',
      border: '1px solid var(--border)',
      display: 'flex',
      flexDirection: 'column',
      gap: 2,
      minWidth: 0,
    }}>
      <span style={{
        fontSize: 10.5,
        color: 'var(--text-muted)',
        textTransform: 'uppercase',
        letterSpacing: '0.05em',
        fontWeight: 800,
        whiteSpace: 'nowrap',
        overflow: 'hidden',
        textOverflow: 'ellipsis',
      }}>{label}</span>
      <span style={{
        fontSize: 22,
        fontWeight: 900,
        lineHeight: 1.05,
        fontVariantNumeric: 'tabular-nums',
        color,
      }}>
        {value}
        {unit && <span style={{ fontSize: 12, color: 'var(--text-muted)', marginLeft: 2, fontWeight: 600 }}>{unit}</span>}
      </span>
      <span style={{
        fontSize: 11,
        color: 'var(--text-mute, var(--text-muted))',
        whiteSpace: 'nowrap',
        overflow: 'hidden',
        textOverflow: 'ellipsis',
      }}>{hint}</span>
    </div>
  )
}

// ---- Sticky bar styles ----

const stickyBarStyle: React.CSSProperties = {
  position: 'sticky',
  top: 0,
  zIndex: 30,
  display: 'flex',
  alignItems: 'center',
  gap: 14,
  height: 60,
  padding: '0 16px',
  background: 'color-mix(in srgb, var(--bg) 88%, transparent)',
  backdropFilter: 'blur(10px)',
  WebkitBackdropFilter: 'blur(10px)',
  border: '1px solid var(--border)',
  borderRadius: 14,
  boxShadow: '0 6px 14px rgba(2,6,23,0.30)',
}

const subtabsBoxStyle: React.CSSProperties = {
  display: 'flex',
  gap: 2,
  padding: 3,
  background: 'var(--surface)',
  border: '1px solid var(--border)',
  borderRadius: 11,
  flexShrink: 0,
}

function subtabBtnStyle(active: boolean): React.CSSProperties {
  return {
    padding: '7px 18px',
    border: 'none',
    background: active ? 'color-mix(in srgb, var(--accent) 18%, var(--surface))' : 'transparent',
    color: active ? 'var(--accent)' : 'var(--text-muted)',
    fontSize: 13,
    fontWeight: 700,
    cursor: 'pointer',
    borderRadius: 8,
    fontFamily: 'inherit',
  }
}

const barInputStyle: React.CSSProperties = {
  height: 36,
  padding: '0 12px',
  borderRadius: 9,
  border: '1px solid var(--border)',
  background: 'var(--surface)',
  color: 'var(--text)',
  fontSize: 12,
  fontWeight: 600,
  fontFamily: 'inherit',
}

const periodGroupStyle: React.CSSProperties = {
  display: 'flex',
  padding: 3,
  background: 'var(--surface)',
  border: '1px solid var(--border)',
  borderRadius: 10,
}

function periodBtnStyle(active: boolean): React.CSSProperties {
  return {
    padding: '6px 14px',
    border: 'none',
    background: active ? 'var(--accent)' : 'transparent',
    color: active ? '#fff' : 'var(--text-muted)',
    fontSize: 12,
    fontWeight: 700,
    cursor: 'pointer',
    borderRadius: 7,
    fontFamily: 'inherit',
  }
}

function navBtnStyle(disabled: boolean): React.CSSProperties {
  return {
    width: 32,
    height: 32,
    borderRadius: 8,
    border: '1px solid var(--border)',
    background: 'var(--surface)',
    color: 'var(--text-muted)',
    cursor: disabled ? 'not-allowed' : 'pointer',
    fontWeight: 800,
    opacity: disabled ? 0.35 : 1,
    fontFamily: 'inherit',
  }
}

// ---- Main StatsPanel ----

export default function StatsPanel({ lang, words, settings, onEdit }: Props) {
  const _t = getT(lang).stats
  const [tab, setTab] = useState<SubTab>('today')
  const today = todayKey()
  const [date, setDate] = useState<string>(today)
  const [period, setPeriod] = useState<Period>('year')
  const [periodOffset, setPeriodOffset] = useState<number>(0)
  // Phase 0 telemetry: dev builds only. Lets us export the rolling
  // QuizCard integrity log without leaving an action visible to normal
  // users. Computed once at mount; manifest name does not change at
  // runtime so memo deps are intentionally empty.
  const showIntegrityLogExport = useMemo(() => isSchedulerTelemetryDevBuild(), [])
  const [exportStatus, setExportStatus] = useState<string | null>(null)
  const [bundleExportStatus, setBundleExportStatus] = useState<string | null>(null)
  const handleExportIntegrityLog = async () => {
    setExportStatus('…')
    const result = await downloadIntegrityLog()
    if (result.ok) {
      setExportStatus(`exported ${result.entryCount}`)
    } else if (result.reason === 'empty') {
      setExportStatus('empty')
    } else {
      setExportStatus('error')
    }
    setTimeout(() => setExportStatus(null), 4000)
  }
  const handleExportDiagnosticBundle = async () => {
    setBundleExportStatus('…')
    const result = await downloadDiagnosticBundle(words, settings, date)
    if (result.ok) {
      setBundleExportStatus(`exported ${result.wordCount}`)
    } else {
      setBundleExportStatus('error')
    }
    setTimeout(() => setBundleExportStatus(null), 4000)
  }

  // Compute period nav data for activity bar
  const earliestTs = useMemo(() => {
    let min = Date.now()
    for (const w of words) {
      const ts = w.stats.lastReviewedAt
      if (ts && ts > 0 && ts < min) min = ts
    }
    return min
  }, [words])

  const heatmapWeeks = period === 'month' ? 5 : period === 'quarter' ? 13 : 52
  const offsetWeeks = -periodOffset * heatmapWeeks

  const maxBackOffset = useMemo(() => {
    const weeksSinceEarliest = Math.ceil((Date.now() - earliestTs) / (7 * DAY_MS))
    return Math.ceil(weeksSinceEarliest / heatmapWeeks)
  }, [earliestTs, heatmapWeeks])

  const periodNavLabel = useMemo(() => {
    const todayD = startOfDay(new Date())
    const ref = new Date(todayD.getTime() - offsetWeeks * 7 * DAY_MS)
    if (period === 'month') return `${_t.monthsFull[ref.getMonth()]} ${ref.getFullYear()}`
    if (period === 'quarter') return `Q${Math.floor(ref.getMonth() / 3) + 1} ${ref.getFullYear()}`
    return `${ref.getFullYear()}`
  }, [period, offsetWeeks, _t])

  // Sub text under title
  const subText = tab === 'today'
    ? `${formatDateShort(date, lang)}${date === today ? ' · ' + _t.dailyToday : ''}`
    : `${period === 'year' ? _t.subPeriod12Months : period === 'quarter' ? _t.subPeriod13Weeks : _t.subPeriod5Weeks} · ${_t.subOverview}`

  return (
    <div style={{ width: '100%', maxWidth: 1100, display: 'flex', flexDirection: 'column', gap: 14, marginBottom: 28 }}>
      {/* Sticky stats bar */}
      <div style={stickyBarStyle}>
        <div style={{ flexShrink: 0 }}>
          <h1 style={{ margin: 0, fontSize: 16, fontWeight: 900, letterSpacing: '-0.01em' }}>
            {_t.panelTitle}
          </h1>
          <span style={{ fontSize: 11, color: 'var(--text-muted)' }}>{subText}</span>
        </div>

        <div style={subtabsBoxStyle}>
          <button type="button" onClick={() => setTab('today')} style={subtabBtnStyle(tab === 'today')}>
            {_t.tabToday}
          </button>
          <button type="button" onClick={() => setTab('activity')} style={subtabBtnStyle(tab === 'activity')}>
            {_t.tabActivity}
          </button>
        </div>

        <div style={{ marginLeft: 'auto', display: 'flex', gap: 8, alignItems: 'center', flexShrink: 0 }}>
          {tab === 'today' && (
            <input
              type="date"
              value={date}
              max={today}
              onChange={(e) => setDate(e.target.value || today)}
              style={{ ...barInputStyle, minWidth: 140 }}
            />
          )}
          {tab === 'activity' && (
            <>
              <div style={periodGroupStyle}>
                {(['month', 'quarter', 'year'] as Period[]).map((p) => (
                  <button
                    key={p}
                    type="button"
                    onClick={() => { setPeriod(p); setPeriodOffset(0) }}
                    style={periodBtnStyle(period === p)}
                  >
                    {p === 'month' ? _t.periodMonth : p === 'quarter' ? _t.periodQuarter : _t.periodYear}
                  </button>
                ))}
              </div>
              <button
                type="button"
                onClick={() => setPeriodOffset((o) => Math.max(-(maxBackOffset), o - 1))}
                disabled={periodOffset <= -(maxBackOffset)}
                style={navBtnStyle(periodOffset <= -(maxBackOffset))}
              >◂</button>
              <span style={{ minWidth: 90, textAlign: 'center', fontWeight: 800, fontSize: 13 }}>{periodNavLabel}</span>
              <button
                type="button"
                onClick={() => setPeriodOffset((o) => Math.min(0, o + 1))}
                disabled={periodOffset >= 0}
                style={navBtnStyle(periodOffset >= 0)}
              >▸</button>
            </>
          )}
          {showIntegrityLogExport && (
            <>
              <button
                type="button"
                onClick={handleExportIntegrityLog}
                title="Phase 0 telemetry · DEV build only"
                style={{
                  ...barInputStyle,
                  padding: '0 10px',
                  cursor: 'pointer',
                  color: 'var(--text-muted)',
                  fontWeight: 700,
                }}
              >
                {exportStatus ? `log: ${exportStatus}` : 'Export V2 log'}
              </button>
              <button
                type="button"
                onClick={handleExportDiagnosticBundle}
                title="DEV build only · Exports scheduler diagnostics for real-world analysis"
                style={{
                  ...barInputStyle,
                  padding: '0 10px',
                  cursor: 'pointer',
                  color: 'var(--text-muted)',
                  fontWeight: 700,
                }}
              >
                {bundleExportStatus ? `bundle: ${bundleExportStatus}` : 'Export Diagnostic Bundle'}
              </button>
            </>
          )}
        </div>
      </div>

      {/* Active pane */}
      {tab === 'today' && <DailyStatsPanel lang={lang} date={date} words={words} settings={settings} onEdit={onEdit} />}
      {tab === 'activity' && (
        <LibraryStatsPanel
          lang={lang}
          words={words}
          settings={settings}
          period={period}
          periodOffset={periodOffset}
        />
      )}
    </div>
  )
}

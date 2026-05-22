import { useMemo } from 'react'
import type { Settings, Word } from '../shared/types'
import type { AppLang } from '../shared/i18n'
import { getT } from '../shared/locales'
import { CompactMetric } from './StatsPanel'

interface Props {
  lang: AppLang
  words: Word[]
  settings: Settings
  period: Period
  periodOffset: number
}

type Period = 'month' | 'quarter' | 'year'

const DAY_MS = 86_400_000

// ---- helpers ----

function startOfDay(d: Date): Date {
  const c = new Date(d); c.setHours(0, 0, 0, 0); return c
}

function dayKey(ts: number): string {
  const d = new Date(ts)
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`
}

function buildDayMap(words: Word[]): Map<string, number> {
  const map = new Map<string, number>()
  for (const w of words) {
    const ts = w.stats.lastReviewedAt
    if (!ts || ts <= 0) continue
    const k = dayKey(ts)
    map.set(k, (map.get(k) ?? 0) + 1)
  }
  return map
}

function getWordLearnCount(word: Word, streakRequired = 3): number {
  if (typeof word.stats.learnedCycles === 'number' && word.stats.learnedCycles > 0) {
    return Math.max(0, word.stats.learnedCycles)
  }
  const history = word.stats.recentHistory ?? []
  const required = Math.max(1, streakRequired)
  let streak = 0
  let learned = 0
  for (const ok of history) {
    if (ok) { streak += 1; if (streak === required) learned += 1 } else { streak = 0 }
  }
  if (learned > 0) return learned
  if ((word.stats.correctCount ?? 0) >= required) return 1
  if ((word.stats.repetitions ?? 0) >= required) return 1
  return learned
}

function computeStreaks(dayMap: Map<string, number>): { current: number; longest: number } {
  if (dayMap.size === 0) return { current: 0, longest: 0 }
  const today = startOfDay(new Date())
  let current = 0
  let longest = 0
  let streak = 0
  // go back up to 400 days
  for (let i = 0; i < 400; i++) {
    const d = new Date(today.getTime() - i * DAY_MS)
    const k = dayKey(d.getTime())
    if (dayMap.has(k)) {
      streak++
      if (streak > longest) longest = streak
    } else {
      if (i === 0) { /* today not active yet, continue */ streak = 0 }
      else break
    }
    if (i === 0 || (i === 1 && current === 0)) current = streak
  }
  // re-check: if today has no reviews but yesterday did, current streak is 0 but we should count from yesterday
  const todayKey = dayKey(today.getTime())
  if (!dayMap.has(todayKey)) {
    let s = 0
    for (let i = 1; i < 400; i++) {
      const k = dayKey(today.getTime() - i * DAY_MS)
      if (dayMap.has(k)) s++; else break
    }
    current = s
  }
  return { current, longest }
}

// ---- card styles ----

const cardBg = 'linear-gradient(160deg, color-mix(in srgb, var(--surface-soft) 88%, #38bdf8 8%), color-mix(in srgb, var(--surface) 94%, #1e3a8a 6%))'
const cardBorder = '1px solid color-mix(in srgb, #60a5fa 20%, var(--border))'
const cardShadow = '0 14px 28px rgba(2, 6, 23, 0.16), inset 0 1px 0 rgba(255,255,255,0.06)'

// ---- Heatmap ----

const HEATMAP_COLORS = ['rgba(148,163,184,0.08)', '#0e4429', '#006d32', '#26a641', '#39d353']

function heatmapLevel(count: number, max: number): number {
  if (count === 0) return 0
  if (max <= 0) return 1
  const ratio = count / max
  if (ratio <= 0.25) return 1
  if (ratio <= 0.5) return 2
  if (ratio <= 0.75) return 3
  return 4
}

function Heatmap({ dayMap, numWeeks, lang, offsetWeeks = 0 }: { dayMap: Map<string, number>; numWeeks: number; lang: AppLang; offsetWeeks?: number }) {
  const _t = getT(lang).stats
  const today = startOfDay(new Date())
  const todayDow = today.getDay() // 0=Sun
  // Start from (numWeeks) weeks ago, aligned to Sunday, shifted by offsetWeeks
  const endDate = new Date(today.getTime() + (6 - todayDow) * DAY_MS - offsetWeeks * 7 * DAY_MS)
  const refToday = new Date(today.getTime() - offsetWeeks * 7 * DAY_MS)
  const startDate = new Date(endDate.getTime() - (numWeeks * 7 - 1) * DAY_MS)

  const cells: { key: string; count: number; date: Date; col: number; row: number }[] = []
  let maxCount = 0
  const totalDays = numWeeks * 7
  for (let i = 0; i < totalDays; i++) {
    const date = new Date(startDate.getTime() + i * DAY_MS)
    if (date > refToday) break
    const k = dayKey(date.getTime())
    const count = dayMap.get(k) ?? 0
    if (count > maxCount) maxCount = count
    const col = Math.floor(i / 7)
    const row = i % 7
    cells.push({ key: k, count, date, col, row })
  }

  // Month labels
  const monthLabels: { label: string; col: number }[] = []
  const months = _t.monthsShort
  let lastMonth = -1
  for (const c of cells) {
    const m = c.date.getMonth()
    if (m !== lastMonth && c.row === 0) {
      monthLabels.push({ label: months[m], col: c.col })
      lastMonth = m
    }
  }

  const DOW_LABELS = _t.dowShort
  const cellSize = numWeeks >= 40 ? 10 : numWeeks >= 10 ? 18 : 28
  const gap = numWeeks >= 40 ? 2 : numWeeks >= 10 ? 4 : 5
  const leftPad = 28

  const activeDays = cells.filter(c => c.count > 0).length

  return (
    <div>
      <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginBottom: 10 }}>
        <div style={{ fontSize: '0.78rem', color: 'var(--text-muted)' }}>
          {_t.activeDays(activeDays)}
        </div>
      </div>
      <div style={{ overflowX: 'auto', paddingBottom: 4 }}>
        <svg
          width={leftPad + numWeeks * (cellSize + gap) + 10}
          height={18 + 7 * (cellSize + gap) + 20}
          style={{ display: 'block' }}
        >
          {/* Month labels */}
          {monthLabels.map((m) => (
            <text key={`m-${m.col}-${m.label}`} x={leftPad + m.col * (cellSize + gap)} y={12} fill="var(--text-muted)" fontSize={10} fontWeight={600}>{m.label}</text>
          ))}
          {/* Day-of-week labels */}
          {DOW_LABELS.map((label, i) => (
            label && <text key={`dow-${label}`} x={0} y={18 + i * (cellSize + gap) + cellSize - 2} fill="var(--text-muted)" fontSize={9} fontWeight={500}>{label}</text>
          ))}
          {/* Cells */}
          {cells.map(c => {
            const isToday = c.key === dayKey(refToday.getTime())
            return (
              <rect
                key={c.key}
                x={leftPad + c.col * (cellSize + gap)}
                y={18 + c.row * (cellSize + gap)}
                width={cellSize}
                height={cellSize}
                rx={3}
                fill={HEATMAP_COLORS[heatmapLevel(c.count, maxCount)]}
                stroke={isToday ? 'var(--accent)' : 'none'}
                strokeWidth={isToday ? 1.5 : 0}
              >
                <title>{`${c.date.toLocaleDateString()}: ${c.count}`}</title>
              </rect>
            )
          })}
        </svg>
      </div>
      {/* Legend */}
      <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'flex-end', gap: 4, marginTop: 4, fontSize: '0.7rem', color: 'var(--text-muted)' }}>
        <span>{_t.legendLess}</span>
        {HEATMAP_COLORS.map((c) => (
          <div key={`legend-${c}`} style={{ width: 12, height: 12, borderRadius: 3, background: c }} />
        ))}
        <span>{_t.legendMore}</span>
      </div>
    </div>
  )
}

// ---- Calendar ----

function MonthCalendar({ dayMap, lang, monthOffset = 0 }: { dayMap: Map<string, number>; lang: AppLang; monthOffset?: number }) {
  const _t = getT(lang).stats
  const now = new Date()
  const refDate = new Date(now.getFullYear(), now.getMonth() + monthOffset, 1)
  const year = refDate.getFullYear()
  const month = refDate.getMonth()
  const today = monthOffset === 0 ? now.getDate() : -1
  const firstDay = new Date(year, month, 1).getDay() // 0=Sun
  const daysInMonth = new Date(year, month + 1, 0).getDate()

  const months = _t.monthsFull
  const DOW = _t.dowCalendar

  let activeDaysCount = 0
  let wordsCount = 0
  for (let d = 1; d <= daysInMonth; d++) {
    const k = dayKey(new Date(year, month, d).getTime())
    const count = dayMap.get(k) ?? 0
    if (count > 0) { activeDaysCount++; wordsCount += count }
  }

  const cells: (number | null)[] = []
  for (let i = 0; i < firstDay; i++) cells.push(null)
  for (let d = 1; d <= daysInMonth; d++) cells.push(d)

  return (
    <div style={{ background: cardBg, border: cardBorder, borderRadius: 16, padding: '16px 18px', boxShadow: cardShadow }}>
      <div style={{ fontWeight: 900, fontSize: '0.95rem', marginBottom: 2 }}>{months[month]} {year}</div>
      <div style={{ fontSize: '0.72rem', color: 'var(--text-muted)', marginBottom: 12 }}>
        {_t.activeDays(activeDaysCount)} · {_t.words(wordsCount)}
      </div>
      <div style={{ display: 'grid', gridTemplateColumns: 'repeat(7, 1fr)', gap: 3, textAlign: 'center' }}>
        {DOW.map((d) => (
          <div key={`dow-${d}`} style={{ fontSize: '0.62rem', fontWeight: 700, color: 'var(--text-muted)', padding: '2px 0' }}>{d}</div>
        ))}
        {cells.map((day, i) => {
          // react-doctor-disable-next-line react-doctor/no-array-index-as-key
          if (day === null) return <div key={`empty-${year}-${month}-${i}`} />
          const k = dayKey(new Date(year, month, day).getTime())
          const count = dayMap.get(k) ?? 0
          const isToday = day === today
          const isFuture = day > today
          const hasActivity = count > 0
          return (
            <div
              key={day}
              title={hasActivity ? `${count}` : ''}
              style={{
                width: 28,
                height: 28,
                lineHeight: '28px',
                borderRadius: 6,
                fontSize: '0.72rem',
                fontWeight: hasActivity ? 700 : 400,
                background: isToday ? 'transparent' : hasActivity ? 'color-mix(in srgb, var(--accent) 22%, var(--surface))' : 'transparent',
                color: isFuture ? 'var(--border)' : hasActivity ? 'var(--accent)' : 'var(--text-muted)',
                border: isToday ? '1.5px solid var(--accent)' : 'none',
                cursor: 'default',
                margin: '0 auto',
              }}
            >
              {day}
            </div>
          )
        })}
      </div>
    </div>
  )
}

// ---- Bar chart ----

function WeeklyBarChart({ dayMap, numWeeks, lang, offsetWeeks = 0 }: { dayMap: Map<string, number>; numWeeks: number; lang: AppLang; offsetWeeks?: number }) {
  const _t = getT(lang).stats
  const statsExtraT = getT(lang).statsExtra
  const today = startOfDay(new Date())
  const refToday = new Date(today.getTime() - offsetWeeks * 7 * DAY_MS)
  const weeks: { start: Date; count: number }[] = []

  for (let w = numWeeks - 1; w >= 0; w--) {
    const weekStart = new Date(refToday.getTime() - (w * 7 + refToday.getDay()) * DAY_MS)
    let count = 0
    for (let d = 0; d < 7; d++) {
      const k = dayKey(weekStart.getTime() + d * DAY_MS)
      count += dayMap.get(k) ?? 0
    }
    weeks.push({ start: weekStart, count })
  }

  const max = Math.max(...weeks.map(w => w.count), 1)
  const total = weeks.reduce((s, w) => s + w.count, 0)
  const activeWeeks = weeks.filter(w => w.count > 0).length
  const weeklyAvg = activeWeeks > 0 ? Math.round(total / activeWeeks) : 0
  const peak = Math.max(...weeks.map(w => w.count))

  const MONTHS_SHORT = _t.monthsShort

  return (
    <div style={{ background: cardBg, border: cardBorder, borderRadius: 16, padding: '20px 22px 16px', boxShadow: cardShadow }}>
      <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'flex-start', marginBottom: 16 }}>
        <div>
          <div style={{ fontWeight: 900, fontSize: '1rem' }}>{_t.quizVolume}</div>
          <div style={{ fontSize: '0.75rem', color: 'var(--text-muted)', marginTop: 2 }}>
            {_t.lastWeeks(numWeeks)} · {_t.questionsAnswered(total)}
          </div>
        </div>
        <div style={{ display: 'flex', gap: 16, textAlign: 'right' }}>
          <div>
            <div style={{ fontSize: '0.68rem', color: 'var(--text-muted)', fontWeight: 600 }}>{_t.weeklyAvg}</div>
            <div style={{ fontSize: '1.3rem', fontWeight: 900, color: 'var(--accent)' }}>{weeklyAvg}</div>
          </div>
          <div>
            <div style={{ fontSize: '0.68rem', color: 'var(--text-muted)', fontWeight: 600 }}>{statsExtraT.peak}</div>
            <div style={{ fontSize: '1.3rem', fontWeight: 900, color: 'var(--text)' }}>{peak}</div>
          </div>
        </div>
      </div>

      {/* Y-axis labels + bars */}
      <div style={{ position: 'relative', height: 140, marginBottom: 4 }}>
        {/* Grid lines */}
        {[0, 0.25, 0.5, 0.75, 1].map(ratio => (
          <div key={ratio} style={{
            position: 'absolute',
            left: 30,
            right: 0,
            top: `${(1 - ratio) * 100}%`,
            borderTop: '1px solid rgba(148,163,184,0.1)',
          }}>
            <span style={{ position: 'absolute', left: -30, top: -7, fontSize: '0.62rem', color: 'var(--text-muted)', width: 26, textAlign: 'right' }}>
              {Math.round(max * ratio)}
            </span>
          </div>
        ))}
        {/* Bars */}
        <div style={{ position: 'absolute', left: 34, right: 0, top: 0, bottom: 0, display: 'flex', alignItems: 'flex-end', gap: 4 }}>
          {weeks.map((w, i) => (
            <div key={`bar-${w.start.getTime()}`} style={{ flex: 1, display: 'flex', flexDirection: 'column', alignItems: 'center', height: '100%', justifyContent: 'flex-end' }}>
              <div
                title={`${w.start.toLocaleDateString()}: ${w.count}`}
                style={{
                  width: '70%',
                  maxWidth: 40,
                  height: w.count === 0 ? 2 : Math.max(6, (w.count / max) * 132),
                  background: i === weeks.length - 1 ? 'var(--accent)' : w.count === 0 ? 'rgba(148,163,184,0.12)' : '#38bdf8',
                  borderRadius: 5,
                  transition: 'height 0.3s',
                  opacity: w.count === 0 ? 0.4 : 1,
                }}
              />
            </div>
          ))}
        </div>
      </div>
      {/* X-axis month labels */}
      <div style={{ display: 'flex', paddingLeft: 34, gap: 4 }}>
        {weeks.map((w, i) => {
          const showLabel = i === 0 || w.start.getMonth() !== weeks[i - 1].start.getMonth()
          return (
            <div key={`wlabel-${w.start.getTime()}`} style={{ flex: 1, textAlign: 'center', fontSize: '0.62rem', color: 'var(--text-muted)', minHeight: 14 }}>
              {showLabel ? MONTHS_SHORT[w.start.getMonth()] : ''}
            </div>
          )
        })}
      </div>
    </div>
  )
}

// ---- Main component ----

export default function LibraryStatsPanel({ lang, words, settings, period, periodOffset }: Props) {
  const _t = getT(lang).stats

  const dayMap = useMemo(() => buildDayMap(words), [words])

  const streaks = useMemo(() => computeStreaks(dayMap), [dayMap])

  const totalCorrect = useMemo(() => words.reduce((s, w) => s + (w.stats.correctCount ?? 0), 0), [words])
  const totalWrong = useMemo(() => words.reduce((s, w) => s + (w.stats.wrongCount ?? 0), 0), [words])
  const totalAnswers = totalCorrect + totalWrong
  const correctRate = totalAnswers > 0 ? ((totalCorrect / totalAnswers) * 100).toFixed(1) : '--'

  const wordsReviewed = useMemo(() => words.filter(w => (w.stats.repetitions ?? 0) > 0).length, [words])
  const newWordsLearned = useMemo(
    () => words.filter(w => getWordLearnCount(w, settings.masteryStreakRequired || 3) > 0).length,
    [words, settings.masteryStreakRequired],
  )
  const totalReviews = useMemo(() => words.reduce((s, w) => s + (w.stats.correctCount ?? 0) + (w.stats.wrongCount ?? 0), 0), [words])

  const heatmapWeeks = period === 'month' ? 5 : period === 'quarter' ? 13 : 52
  const barWeeks = period === 'month' ? 5 : period === 'quarter' ? 13 : 12
  const offsetWeeks = -periodOffset * heatmapWeeks

  // Compute the month offset for the calendar
  const monthOffset = period === 'month' ? periodOffset : period === 'quarter' ? periodOffset * 3 : periodOffset * 12

  if (words.length === 0) {
    return (
      <div style={{ width: '100%', maxWidth: 980 }}>
        <div style={{ background: cardBg, border: cardBorder, borderRadius: 20, padding: '32px 24px', textAlign: 'center', color: 'var(--text-muted)', boxShadow: cardShadow }}>
          {_t.noData}
        </div>
      </div>
    )
  }

  return (
    <div style={{ width: '100%', maxWidth: 1100, display: 'flex', flexDirection: 'column', gap: 14, paddingBottom: 14 }}>
      {/* Compact metric strip — 6 cols */}
      <div style={{ display: 'grid', gridTemplateColumns: 'repeat(6, 1fr)', gap: 8, marginBottom: 4 }}>
        <CompactMetric
          label={_t.currentStreak}
          value={streaks.current}
          unit={_t.daysUnit}
          hint={streaks.current > 0 ? _t.keepGoing : _t.startToday}
          color={streaks.current > 0 ? '#f97316' : 'var(--text-muted)'}
        />
        <CompactMetric
          label={_t.longestStreak}
          value={streaks.longest}
          unit={_t.daysUnit}
          hint={_t.personalBest}
          color="var(--accent)"
        />
        <CompactMetric
          label={_t.correctRate}
          value={correctRate}
          unit="%"
          hint={_t.acrossAllQuizzes}
          color="#22c55e"
        />
        <CompactMetric
          label={_t.wordsReviewed}
          value={wordsReviewed.toLocaleString()}
          hint={_t.atLeastOnce}
          color="var(--accent)"
        />
        <CompactMetric
          label={_t.newWordsLearned}
          value={newWordsLearned.toLocaleString()}
          hint={_t.masteryReached}
          color="#a78bfa"
        />
        <CompactMetric
          label={_t.totalReviews}
          value={totalReviews.toLocaleString()}
          hint={_t.allTime}
          color="#38bdf8"
        />
      </div>

      {/* Heatmap + Calendar row */}
      <div style={{ display: 'grid', gridTemplateColumns: '1fr auto', gap: 16, alignItems: 'start' }}>
        <div style={{ background: cardBg, border: cardBorder, borderRadius: 16, padding: '18px 20px 14px', boxShadow: cardShadow, minWidth: 0, overflow: 'hidden' }}>
          <div style={{ fontWeight: 900, fontSize: '1rem', marginBottom: 4 }}>{_t.dailyActivity}</div>
          <Heatmap dayMap={dayMap} numWeeks={heatmapWeeks} lang={lang} offsetWeeks={offsetWeeks} />
          <div style={{ marginTop: 8, display: 'flex', justifyContent: 'space-between', fontSize: '0.72rem', color: 'var(--text-muted)' }}>
            <span>{_t.currentStreak} <strong style={{ color: '#f97316' }}>{streaks.current}</strong> {_t.daysUnit}</span>
            <span>{_t.longest} <strong style={{ color: 'var(--accent)' }}>{streaks.longest}</strong></span>
          </div>
        </div>
        <MonthCalendar dayMap={dayMap} lang={lang} monthOffset={monthOffset} />
      </div>

      {/* Weekly bar chart */}
      <WeeklyBarChart dayMap={dayMap} numWeeks={barWeeks} lang={lang} offsetWeeks={offsetWeeks} />

      {/* Footer */}
      <div style={{ textAlign: 'center', fontSize: '0.72rem', color: 'var(--text-muted)', paddingTop: 4 }}>
        {_t.footerData(new Date().toLocaleDateString(lang, lang === 'en' ? { month: 'short', day: 'numeric', year: 'numeric' } : { day: 'numeric', month: 'long', year: 'numeric' }))}
      </div>
    </div>
  )
}

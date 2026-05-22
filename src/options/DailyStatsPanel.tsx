import { useEffect, useMemo, useState } from 'react'
import type { AppLang } from '../shared/i18n'
import { getT } from '../shared/locales'
import type { Settings, Word } from '../shared/types'
import {
  getDailyStats,
  summarizeDailyRecord,
  type DailySnapshot,
  type DailyStatsMap,
  type DailyWordEntry,
} from '../shared/dailyStats'
import { CompactMetric } from './StatsPanel'

interface Props {
  lang: AppLang
  date: string
  words: Word[]
  settings: Settings
  onEdit: (word: Word) => void
}

type AnswerFilter = 'all' | 'correct' | 'wrong'
type SpeedFilter = 'all' | 'fast' | 'medium' | 'slow'
type SortCol = 'word' | 'reading' | 'meaning' | 'correct' | 'wrong' | 'attempts' | 'speed' | null
type SortDir = 'asc' | 'desc'
type PageSize = 10 | 20 | 50 | 100
const PAGE_SIZE_OPTIONS: PageSize[] = [10, 20, 50, 100]

const FAST_RESPONSE_MS = 2500
const MEDIUM_RESPONSE_MS = 5500

const cardBg = 'linear-gradient(160deg, color-mix(in srgb, var(--surface-soft) 88%, #38bdf8 8%), color-mix(in srgb, var(--surface) 94%, #1e3a8a 6%))'
const cardBorder = '1px solid color-mix(in srgb, #60a5fa 20%, var(--border))'
const cardShadow = '0 14px 28px rgba(2, 6, 23, 0.16), inset 0 1px 0 rgba(255,255,255,0.06)'

function classifySpeed(avgMs: number): SpeedFilter {
  if (avgMs <= 0) return 'all'
  if (avgMs <= FAST_RESPONSE_MS) return 'fast'
  if (avgMs <= MEDIUM_RESPONSE_MS) return 'medium'
  return 'slow'
}

function isNewUnlearnedWord(word: Word, settings: Settings): boolean {
  const required = Math.max(1, settings.masteryStreakRequired || 3)
  const learnedCycles = word.stats.learnedCycles ?? 0
  const correctStreak = word.stats.correctStreak ?? 0
  return learnedCycles <= 0 && correctStreak < required
}

export default function DailyStatsPanel({ lang, date, words, settings, onEdit }: Props) {
  const t = getT(lang).stats
  const [map, setMap] = useState<DailyStatsMap>({})
  const [loaded, setLoaded] = useState(false)
  const [answerFilter, setAnswerFilter] = useState<AnswerFilter>('all')
  const [speedFilter, setSpeedFilter] = useState<SpeedFilter>('all')
  const [minAttempts, setMinAttempts] = useState<number>(0)
  const [search, setSearch] = useState<string>('')
  const [sortCol, setSortCol] = useState<SortCol>(null)
  const [sortDir, setSortDir] = useState<SortDir>('desc')
  const [page, setPage] = useState<number>(1)
  const [pageSize, setPageSize] = useState<PageSize>(20)
  const [advFilterOpen, setAdvFilterOpen] = useState<boolean>(false)

  useEffect(() => {
    let mounted = true
    getDailyStats()
      .then((value) => {
        if (mounted) {
          setMap(value)
          setLoaded(true)
        }
      })
      .catch(() => {
        if (mounted) setLoaded(true)
      })
    const onStorageChanged = (changes: Record<string, chrome.storage.StorageChange>, area: string) => {
      if (area !== 'local' || !changes['dailyStats']) return
      const next = (changes['dailyStats'].newValue as DailyStatsMap | undefined) ?? {}
      setMap(next)
    }
    chrome.storage.onChanged.addListener(onStorageChanged)
    return () => {
      mounted = false
      chrome.storage.onChanged.removeListener(onStorageChanged)
    }
  }, [])

  const wordsById = useMemo(() => {
    const m = new Map<string, Word>()
    for (const w of words) m.set(w.id, w)
    return m
  }, [words])

  const snapshot: DailySnapshot = useMemo(() => {
    const record = map[date]
    if (record) return summarizeDailyRecord(record)
    return {
      date,
      correctCount: 0,
      wrongCount: 0,
      totalAnswers: 0,
      correctRate: 0,
      wrongRate: 0,
      reviewedCount: 0,
      newLearnedCount: 0,
      quizSessions: 0,
      entries: [],
    }
  }, [map, date])

  // Phase 3c (BUG-T3): the summary metric must match the MỚI badge below.
  // The badge uses live word state (`isNewUnlearnedWord(currentWord)`) and
  // shows for any word still under the masteryStreakRequired threshold,
  // regardless of when it was first introduced. The previous counter
  // (`entry.newlyStudied`) only fired for the very first encounter ever, so
  // follow-up days where Phase 3b deliberately re-shows in-flight new words
  // produced summary=0 while the table was full of MỚI rows. Falls back to
  // the historical flag when the underlying Word has been deleted.
  const newlyTaggedCount = useMemo(() => {
    return snapshot.entries.filter((entry) => {
      const currentWord = wordsById.get(entry.wordId)
      return currentWord
        ? isNewUnlearnedWord(currentWord, settings)
        : !!(entry.newlyStudied && !entry.newlyLearned)
    }).length
  }, [snapshot.entries, wordsById, settings])

  const filtered = useMemo<DailyWordEntry[]>(() => {
    const q = search.trim().toLowerCase()
    return snapshot.entries.filter((entry) => {
      const attempts = entry.correctCount + entry.wrongCount
      if (attempts < Math.max(0, minAttempts)) return false
      if (answerFilter === 'correct' && entry.correctCount === 0) return false
      if (answerFilter === 'wrong' && entry.wrongCount === 0) return false
      if (speedFilter !== 'all') {
        const avg = attempts > 0 ? entry.totalResponseTimeMs / attempts : 0
        if (classifySpeed(avg) !== speedFilter) return false
      }
      if (q) {
        const w = (entry.word ?? '').toLowerCase()
        const r = (entry.reading ?? '').toLowerCase()
        const d = (entry.definition ?? '').toLowerCase()
        if (!w.includes(q) && !r.includes(q) && !d.includes(q)) return false
      }
      return true
    })
  }, [snapshot.entries, answerFilter, speedFilter, minAttempts, search])

  const getLifetimeCounts = (entry: DailyWordEntry) => {
    const word = wordsById.get(entry.wordId)
    const correct = word?.stats.correctCount ?? entry.correctCount
    const wrong = word?.stats.wrongCount ?? entry.wrongCount
    return { correct, wrong, attempts: correct + wrong }
  }

  const sorted = useMemo<DailyWordEntry[]>(() => {
    if (!sortCol) return filtered.toSorted((a, b) => b.lastSeenAt - a.lastSeenAt)
    return filtered.toSorted((a, b) => {
      let cmp = 0
      switch (sortCol) {
        case 'word': cmp = (a.word ?? '').localeCompare(b.word ?? ''); break
        case 'reading': cmp = (a.reading ?? '').localeCompare(b.reading ?? ''); break
        case 'meaning': cmp = (a.definition ?? '').localeCompare(b.definition ?? ''); break
        case 'correct': cmp = getLifetimeCounts(a).correct - getLifetimeCounts(b).correct; break
        case 'wrong': cmp = getLifetimeCounts(a).wrong - getLifetimeCounts(b).wrong; break
        case 'attempts': cmp = getLifetimeCounts(a).attempts - getLifetimeCounts(b).attempts; break
        case 'speed': {
          const aA = a.correctCount + a.wrongCount
          const bA = b.correctCount + b.wrongCount
          cmp = (aA > 0 ? a.totalResponseTimeMs / aA : 0) - (bA > 0 ? b.totalResponseTimeMs / bA : 0)
          break
        }
      }
      return sortDir === 'asc' ? cmp : -cmp
    })
  }, [filtered, sortCol, sortDir, wordsById])

  const totalAfterFilter = sorted.length
  const totalEntries = snapshot.entries.length
  const totalPages = Math.max(1, Math.ceil(totalAfterFilter / pageSize))
  const safePage = Math.min(page, totalPages)
  const paged = sorted.slice((safePage - 1) * pageSize, safePage * pageSize)

  const hasActiveFilters = answerFilter !== 'all' || speedFilter !== 'all' || minAttempts > 0 || search.trim() !== '' || sortCol !== null

  // Reset page khi filter/search thay đổi
  useEffect(() => {
    setPage(1)
  }, [answerFilter, speedFilter, minAttempts, search])

  const resetAllFilters = () => {
    setAnswerFilter('all')
    setSpeedFilter('all')
    setMinAttempts(0)
    setSearch('')
    setSortCol(null)
    setSortDir('desc')
    setPage(1)
  }

  const toggleSort = (col: Exclude<SortCol, null>) => {
    if (sortCol === col) {
      if (sortDir === 'desc') setSortDir('asc')
      else { setSortCol(null); setSortDir('desc') }
    } else {
      setSortCol(col)
      setSortDir('desc')
    }
  }

  if (!loaded) {
    return (
      <div style={{ width: '100%', maxWidth: 980 }}>
        <div style={{ background: cardBg, border: cardBorder, borderRadius: 20, padding: '24px', textAlign: 'center', color: 'var(--text-muted)' }}>
          {t.dailyLoading}
        </div>
      </div>
    )
  }

  const advCount = (answerFilter !== 'all' ? 1 : 0) + (speedFilter !== 'all' ? 1 : 0) + (minAttempts > 0 ? 1 : 0)

  return (
    <div style={{ width: '100%', maxWidth: 1100, display: 'flex', flexDirection: 'column', gap: 10, marginBottom: 28 }}>
      {/* Compact metric strip */}
      <div style={{ display: 'grid', gridTemplateColumns: 'repeat(6, 1fr)', gap: 8, marginBottom: 4 }}>
        <CompactMetric label={t.dailyReviewed} value={snapshot.reviewedCount.toLocaleString()} hint={t.dailyReviewedHint} color="var(--accent)" />
        <CompactMetric label={t.dailyNewLearned} value={newlyTaggedCount.toLocaleString()} hint={t.dailyNewLearnedHint} color="#a78bfa" />
        <CompactMetric label={t.dailyQuizzes} value={snapshot.quizSessions.toLocaleString()} hint={t.dailyQuizzesHint} color="#38bdf8" />
        <CompactMetric label={t.dailyCorrect} value={snapshot.correctCount.toLocaleString()} hint={t.dailyCorrectHint} color="#22c55e" />
        <CompactMetric label={t.dailyWrong} value={snapshot.wrongCount.toLocaleString()} hint={t.dailyWrongHint} color="#ef4444" />
        <CompactMetric
          label={t.dailyAccuracy}
          value={snapshot.totalAnswers > 0 ? snapshot.correctRate.toFixed(1) : '--'}
          unit="%"
          hint={snapshot.totalAnswers > 0 ? t.dailyAccuracyHint(snapshot.totalAnswers) : t.dailyAccuracyEmpty}
          color="#16a34a"
        />
      </div>

      {/* Toolbar: adv filter btn + search + total + reset */}
      <div style={{ display: 'flex', alignItems: 'center', gap: 8, height: 48, padding: '0 12px', background: 'var(--surface)', border: '1px solid var(--border)', borderRadius: 12, overflow: 'hidden' }}>
        <button
          type="button"
          onClick={() => setAdvFilterOpen(true)}
          style={{
            height: 32, padding: '0 12px', borderRadius: 8,
            border: '1px solid var(--border)', background: 'color-mix(in srgb, var(--surface) 80%, var(--bg))',
            color: 'var(--text)', fontSize: 12, fontWeight: 700, cursor: 'pointer',
            display: 'inline-flex', alignItems: 'center', gap: 6, flexShrink: 0,
            fontFamily: 'inherit',
          }}
        >
          <svg width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth={2.2} strokeLinecap="round" strokeLinejoin="round">
            <polygon points="22 3 2 3 10 12.5 10 19 14 21 14 12.5 22 3" />
          </svg>
          {t.advFilterTitle}
          {advCount > 0 && (
            <span style={{
              display: 'inline-flex', alignItems: 'center', justifyContent: 'center',
              minWidth: 18, height: 18, padding: '0 5px', borderRadius: 999,
              background: 'var(--accent)', color: '#fff', fontSize: 10, fontWeight: 900,
            }}>{advCount}</span>
          )}
        </button>
        <input
          type="search"
          value={search}
          onChange={(e) => setSearch(e.target.value)}
          placeholder={t.searchPlaceholder}
          style={{ flex: 1, minWidth: 0, maxWidth: 280, height: 32, padding: '0 12px', background: 'color-mix(in srgb, var(--surface) 80%, var(--bg))', border: '1px solid var(--border)', borderRadius: 8, color: 'var(--text)', fontSize: 12, fontFamily: 'inherit' }}
        />
        <div style={{ width: 1, height: 22, background: 'var(--border)', flexShrink: 0 }} />
        <span style={{ fontSize: 12, color: 'var(--text-muted)', fontWeight: 700, fontVariantNumeric: 'tabular-nums', flexShrink: 0 }}>
          {t.showing} <b style={{ color: 'var(--accent)', fontWeight: 900 }}>{totalAfterFilter}</b> / {totalEntries} {t.wordsUnit}
        </span>
        <div style={{ flex: 1 }} />
        <button
          type="button"
          onClick={resetAllFilters}
          disabled={!hasActiveFilters}
          style={{
            height: 32, padding: '0 12px', borderRadius: 8,
            border: hasActiveFilters ? '1px solid rgba(239,68,68,0.30)' : '1px solid var(--border)',
            background: hasActiveFilters ? 'rgba(239,68,68,0.08)' : 'transparent',
            color: hasActiveFilters ? '#fca5a5' : 'var(--text-muted)',
            fontSize: 12, fontWeight: 700, cursor: hasActiveFilters ? 'pointer' : 'not-allowed',
            opacity: hasActiveFilters ? 1 : 0.4, fontFamily: 'inherit', flexShrink: 0,
          }}
        >
          {t.clearFilters}
        </button>
      </div>

      {/* Active filter chip strip — always visible */}
      <div style={{ display: 'flex', flexWrap: 'nowrap', gap: 6, alignItems: 'center', height: 38, padding: '0 12px', background: 'color-mix(in srgb, var(--surface) 70%, transparent)', border: '1px dashed var(--border)', borderRadius: 10, fontSize: 11, overflowX: 'auto', overflowY: 'hidden' }}>
        <span style={{ color: 'var(--text-muted)', fontWeight: 700, flexShrink: 0 }}>{t.activeFilters}</span>
        {!hasActiveFilters && (
          <span style={{ color: 'var(--text-muted)', fontStyle: 'italic', flexShrink: 0 }}>{t.noneFilters}</span>
        )}
        {answerFilter !== 'all' && (
          <FilterChip
            label={`${t.dailyFilterAnswer}: ${answerFilter === 'correct' ? t.dailyFilterCorrect : t.dailyFilterWrong}`}
            onRemove={() => setAnswerFilter('all')}
            variant="adv"
          />
        )}
        {speedFilter !== 'all' && (
          <FilterChip
            label={`${t.dailyFilterSpeed}: ${speedFilter === 'fast' ? t.dailyFilterFast : speedFilter === 'medium' ? t.dailyFilterMedium : t.dailyFilterSlow}`}
            onRemove={() => setSpeedFilter('all')}
            variant="adv"
          />
        )}
        {minAttempts > 0 && (
          <FilterChip label={`${t.dailyFilterMinAttempts} ≥ ${minAttempts}`} onRemove={() => setMinAttempts(0)} variant="adv" />
        )}
        {search.trim() !== '' && (
          <FilterChip label={`"${search.trim()}"`} onRemove={() => setSearch('')} />
        )}
        {sortCol !== null && (
          <FilterChip
            label={`${sortCol} ${sortDir === 'asc' ? '↑' : '↓'}`}
            onRemove={() => { setSortCol(null); setSortDir('desc') }}
            variant="sort"
          />
        )}
      </div>

      {/* Table card */}
      <div style={{ background: cardBg, border: cardBorder, borderRadius: 16, padding: 0, boxShadow: cardShadow, overflow: 'hidden' }}>
        {paged.length === 0 ? (
          <div style={{ padding: '28px 18px', textAlign: 'center', color: 'var(--text-muted)', fontSize: '0.85rem' }}>
            {snapshot.entries.length === 0 ? t.dailyTableEmpty : t.dailyTableNoMatch}
          </div>
        ) : (
          <>
            <div style={{ overflowX: 'auto' }}>
              <table style={{ width: '100%', borderCollapse: 'collapse', fontSize: '0.85rem' }}>
                <thead>
                  <tr style={{ background: 'color-mix(in srgb, var(--bg) 50%, transparent)' }}>
                    <SortableTH col="word" label={t.dailyColWord} sortCol={sortCol} sortDir={sortDir} onClick={() => toggleSort('word')} />
                    <SortableTH col="reading" label={t.dailyColReading} sortCol={sortCol} sortDir={sortDir} onClick={() => toggleSort('reading')} />
                    <SortableTH col="meaning" label={t.dailyColMeaning} sortCol={sortCol} sortDir={sortDir} onClick={() => toggleSort('meaning')} />
                    <SortableTH col="correct" label={t.dailyColCorrect} sortCol={sortCol} sortDir={sortDir} onClick={() => toggleSort('correct')} align="right" />
                    <SortableTH col="wrong" label={t.dailyColWrong} sortCol={sortCol} sortDir={sortDir} onClick={() => toggleSort('wrong')} align="right" />
                    <SortableTH col="attempts" label={t.dailyColAttempts} sortCol={sortCol} sortDir={sortDir} onClick={() => toggleSort('attempts')} align="right" />
                    <SortableTH col="speed" label={t.dailyColSpeed} sortCol={sortCol} sortDir={sortDir} onClick={() => toggleSort('speed')} align="right" />
                  </tr>
                </thead>
                <tbody>
                  {paged.map((entry) => {
                    const dayAttempts = entry.correctCount + entry.wrongCount
                    const lifetime = getLifetimeCounts(entry)
                    const avgMs = dayAttempts > 0 ? entry.totalResponseTimeMs / dayAttempts : 0
                    const speed = classifySpeed(avgMs)
                    const speedColor = speed === 'fast' ? '#22c55e' : speed === 'medium' ? '#f59e0b' : speed === 'slow' ? '#ef4444' : 'var(--text-muted)'
                    const currentWord = wordsById.get(entry.wordId)
                    const showNewTag = currentWord ? isNewUnlearnedWord(currentWord, settings) : entry.newlyStudied && !entry.newlyLearned
                    return (
                      <tr key={entry.wordId} style={{ borderTop: '1px solid var(--border)' }}>
                        <td style={{ padding: '8px 14px', fontWeight: 700, color: 'var(--text)' }}>
                          {entry.word}
                          {showNewTag && (
                            <span style={{ marginLeft: 6, padding: '1px 6px', borderRadius: 999, fontSize: '0.62rem', fontWeight: 900, background: 'rgba(167,139,250,0.18)', color: '#a78bfa' }}>{t.dailyTagNew}</span>
                          )}
                        </td>
                        <td style={{ padding: '8px', color: 'var(--text-muted)', fontFamily: '"Noto Sans JP", sans-serif' }}>{entry.reading || '—'}</td>
                        <td
                          style={{
                            padding: '8px',
                            color: wordsById.has(entry.wordId) ? 'var(--text)' : 'var(--text-muted)',
                            cursor: wordsById.has(entry.wordId) ? 'pointer' : 'default',
                            textDecoration: wordsById.has(entry.wordId) ? 'underline dotted color-mix(in srgb, var(--accent) 50%, var(--text-muted))' : 'none',
                            textUnderlineOffset: 3,
                          }}
                          title={wordsById.has(entry.wordId) ? t.clickToOpenEditor : undefined}
                          onClick={() => {
                            const w = wordsById.get(entry.wordId)
                            if (w) onEdit(w)
                          }}
                        >
                          {entry.definition || '—'}
                        </td>
                        <td style={{ padding: '8px', textAlign: 'right', color: '#22c55e', fontWeight: 800 }} title={`Today: ${entry.correctCount}`}>{lifetime.correct}</td>
                        <td style={{ padding: '8px', textAlign: 'right', color: '#ef4444', fontWeight: 800 }} title={`Today: ${entry.wrongCount}`}>{lifetime.wrong}</td>
                        <td style={{ padding: '8px', textAlign: 'right', color: 'var(--text)', fontWeight: 700 }} title={`Today: ${dayAttempts}`}>{lifetime.attempts}</td>
                        <td style={{ padding: '8px 14px', textAlign: 'right', color: speedColor, fontWeight: 800 }}>
                          {avgMs > 0 ? `${(avgMs / 1000).toFixed(1)}s` : '—'}
                        </td>
                      </tr>
                    )
                  })}
                </tbody>
              </table>
            </div>
            {/* Pagination footer */}
            <div style={{ display: 'flex', alignItems: 'center', gap: 12, height: 48, padding: '0 14px', borderTop: '1px solid var(--border)', background: 'color-mix(in srgb, var(--bg) 30%, transparent)', fontSize: 12, overflowX: 'auto', overflowY: 'hidden', borderRadius: '0 0 14px 14px' }}>
              <span style={{ color: 'var(--text-muted)', fontWeight: 700, flexShrink: 0 }}>
                {t.perPage}
              </span>
              <div style={{ display: 'flex', gap: 2, padding: 2, background: 'var(--surface)', border: '1px solid var(--border)', borderRadius: 8, flexShrink: 0 }}>
                {PAGE_SIZE_OPTIONS.map((n) => (
                  <button
                    key={n}
                    type="button"
                    onClick={() => { setPageSize(n); setPage(1) }}
                    style={{
                      padding: '4px 10px',
                      borderRadius: 6,
                      border: 'none',
                      background: pageSize === n ? 'color-mix(in srgb, var(--accent) 18%, var(--surface))' : 'transparent',
                      color: pageSize === n ? 'var(--accent)' : 'var(--text-muted)',
                      fontSize: 11, fontWeight: 800, cursor: 'pointer', fontFamily: 'inherit',
                    }}
                  >{n}</button>
                ))}
              </div>
              <span style={{ marginLeft: 'auto', color: 'var(--text-muted)', fontVariantNumeric: 'tabular-nums', fontWeight: 700, flexShrink: 0 }}>
                {`${(safePage - 1) * pageSize + 1}-${Math.min(safePage * pageSize, totalAfterFilter)} / ${totalAfterFilter}`}
              </span>
              <div style={{ display: 'flex', gap: 3, alignItems: 'center', flexShrink: 0 }}>
                <PageBtn label="‹" disabled={safePage === 1} onClick={() => setPage((p) => Math.max(1, p - 1))} />
                {buildPageList(safePage, totalPages).map((item, i) => (
                  item === '...'
                    // react-doctor-disable-next-line react-doctor/no-array-index-as-key
                    ? <span key={`ellipsis-${safePage}-${i}`} style={{ color: 'var(--text-mute, var(--text-muted))', padding: '0 4px' }}>…</span>
                    : <PageBtn key={item} label={String(item)} active={item === safePage} disabled={false} onClick={() => setPage(item as number)} />
                ))}
                <PageBtn label="›" disabled={safePage === totalPages} onClick={() => setPage((p) => Math.min(totalPages, p + 1))} />
              </div>
            </div>
          </>
        )}
      </div>

      {/* Advanced filter modal */}
      {advFilterOpen && (
        <div
          onClick={(e) => { if (e.target === e.currentTarget) setAdvFilterOpen(false) }}
          onKeyDown={(e) => { if (e.key === 'Escape') setAdvFilterOpen(false) }}
          role="dialog"
          aria-modal="true"
          tabIndex={-1}
          style={{ position: 'fixed', inset: 0, zIndex: 80, background: 'rgba(2,6,23,0.55)', backdropFilter: 'blur(3px)', WebkitBackdropFilter: 'blur(3px)', display: 'flex', alignItems: 'center', justifyContent: 'center', padding: 20 }}
        >
          <div
            style={{ width: 540, maxWidth: '100%', maxHeight: '90vh', background: 'var(--surface)', border: '1px solid var(--border)', borderRadius: 14, boxShadow: '0 24px 60px rgba(2,6,23,0.65)', display: 'flex', flexDirection: 'column', overflow: 'hidden' }}
          >
            <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', padding: '14px 18px', borderBottom: '1px solid var(--border)' }}>
              <div>
                <div style={{ fontSize: 15, fontWeight: 900 }}>{t.advFilterTitle}</div>
                <div style={{ fontSize: 11, color: 'var(--text-muted)', marginTop: 2 }}>{t.advFilterDesc}</div>
              </div>
              <button
                type="button"
                onClick={() => setAdvFilterOpen(false)}
                style={{ width: 30, height: 30, borderRadius: 8, border: '1px solid var(--border)', background: 'color-mix(in srgb, var(--surface) 80%, var(--bg))', color: 'var(--text-muted)', cursor: 'pointer', fontSize: 16, fontWeight: 900, fontFamily: 'inherit' }}
              >×</button>
            </div>
            <div style={{ padding: '14px 18px', flex: 1, overflowY: 'auto', display: 'flex', flexDirection: 'column', gap: 16 }}>
              <div style={{ display: 'flex', alignItems: 'center', gap: 10, flexWrap: 'wrap' }}>
                <span style={{ flex: '0 0 100px', fontSize: 11, color: 'var(--text-muted)', fontWeight: 800, textTransform: 'uppercase', letterSpacing: '0.05em' }}>{t.dailyFilterAnswer}</span>
                <AdvChip active={answerFilter === 'all'} onClick={() => setAnswerFilter('all')}>{t.dailyFilterAll}</AdvChip>
                <AdvChip active={answerFilter === 'correct'} onClick={() => setAnswerFilter('correct')}>{t.dailyFilterCorrect}</AdvChip>
                <AdvChip active={answerFilter === 'wrong'} onClick={() => setAnswerFilter('wrong')}>{t.dailyFilterWrong}</AdvChip>
              </div>
              <div style={{ display: 'flex', alignItems: 'center', gap: 10, flexWrap: 'wrap' }}>
                <span style={{ flex: '0 0 100px', fontSize: 11, color: 'var(--text-muted)', fontWeight: 800, textTransform: 'uppercase', letterSpacing: '0.05em' }}>{t.dailyFilterSpeed}</span>
                <AdvChip active={speedFilter === 'all'} onClick={() => setSpeedFilter('all')}>{t.dailyFilterAll}</AdvChip>
                <AdvChip active={speedFilter === 'fast'} onClick={() => setSpeedFilter('fast')}>{t.dailyFilterFast}</AdvChip>
                <AdvChip active={speedFilter === 'medium'} onClick={() => setSpeedFilter('medium')}>{t.dailyFilterMedium}</AdvChip>
                <AdvChip active={speedFilter === 'slow'} onClick={() => setSpeedFilter('slow')}>{t.dailyFilterSlow}</AdvChip>
              </div>
              <div style={{ display: 'flex', alignItems: 'center', gap: 10, flexWrap: 'wrap' }}>
                <span style={{ flex: '0 0 100px', fontSize: 11, color: 'var(--text-muted)', fontWeight: 800, textTransform: 'uppercase', letterSpacing: '0.05em' }}>{t.dailyFilterMinAttempts}</span>
                <input
                  type="number"
                  min={0}
                  max={50}
                  value={minAttempts}
                  onChange={(e) => setMinAttempts(Math.max(0, Math.min(50, Number(e.target.value) || 0)))}
                  style={{ width: 80, padding: '6px 10px', borderRadius: 9, border: '1px solid var(--border)', background: 'color-mix(in srgb, var(--surface) 80%, var(--bg))', color: 'var(--text)', fontSize: 12, fontFamily: 'inherit' }}
                />
                <span style={{ fontSize: 11, color: 'var(--text-muted)' }}>
                  {t.minAttemptsHint(minAttempts)}
                </span>
              </div>
            </div>
            <div style={{ display: 'flex', gap: 8, padding: '12px 18px', borderTop: '1px solid var(--border)', background: 'color-mix(in srgb, var(--bg) 30%, transparent)' }}>
              <button
                type="button"
                onClick={() => { setAnswerFilter('all'); setSpeedFilter('all'); setMinAttempts(0) }}
                style={{ flex: 1, height: 36, borderRadius: 9, border: '1px solid var(--border)', background: 'color-mix(in srgb, var(--surface) 80%, var(--bg))', color: 'var(--text-muted)', fontSize: 13, fontWeight: 800, cursor: 'pointer', fontFamily: 'inherit' }}
              >
                {t.clear}
              </button>
              <button
                type="button"
                onClick={() => setAdvFilterOpen(false)}
                style={{ flex: 1, height: 36, borderRadius: 9, border: 'none', background: 'var(--accent)', color: '#fff', fontSize: 13, fontWeight: 800, cursor: 'pointer', fontFamily: 'inherit' }}
              >
                {t.apply}
              </button>
            </div>
          </div>
        </div>
      )}
    </div>
  )
}

function buildPageList(current: number, total: number): (number | '...')[] {
  if (total <= 7) return Array.from({ length: total }, (_, i) => i + 1)
  if (current <= 3) return [1, 2, 3, 4, '...', total]
  if (current >= total - 2) return [1, '...', total - 3, total - 2, total - 1, total]
  return [1, '...', current - 1, current, current + 1, '...', total]
}

function AdvChip({ active, onClick, children }: { active: boolean; onClick: () => void; children: React.ReactNode }) {
  return (
    <button
      type="button"
      onClick={onClick}
      style={{
        height: 30, padding: '0 13px', borderRadius: 999,
        border: active ? '1px solid color-mix(in srgb, var(--accent) 60%, var(--border))' : '1px solid var(--border)',
        background: active ? 'color-mix(in srgb, var(--accent) 14%, var(--surface))' : 'color-mix(in srgb, var(--surface) 80%, var(--bg))',
        color: active ? 'var(--accent)' : 'var(--text-muted)',
        fontSize: 12, fontWeight: 800, cursor: 'pointer', whiteSpace: 'nowrap', fontFamily: 'inherit',
      }}
    >{children}</button>
  )
}

// ---- Helper components ----

function SortableTH({ col, label, sortCol, sortDir, onClick, align = 'left' }: {
  col: Exclude<SortCol, null>
  label: string
  sortCol: SortCol
  sortDir: SortDir
  onClick: () => void
  align?: 'left' | 'right'
}) {
  const isSorted = sortCol === col
  return (
    <th
      onClick={onClick}
      style={{
        padding: '10px 14px',
        fontWeight: 800,
        fontSize: '0.72rem',
        textTransform: 'uppercase',
        letterSpacing: '0.06em',
        color: isSorted ? 'var(--accent)' : 'var(--text-muted)',
        textAlign: align,
        cursor: 'pointer',
        userSelect: 'none',
        whiteSpace: 'nowrap',
      }}
    >
      {label}
      {isSorted && (
        <span style={{ marginLeft: 4, color: 'var(--accent)', fontSize: '0.7rem' }}>
          {sortDir === 'asc' ? '▲' : '▼'}
        </span>
      )}
    </th>
  )
}

function FilterChip({ label, onRemove, variant = 'filter' }: {
  label: string
  onRemove: () => void
  variant?: 'filter' | 'sort' | 'adv'
}) {
  const accent = variant === 'sort' ? '#a78bfa' : variant === 'adv' ? '#f59e0b' : 'var(--accent)'
  return (
    <span style={{
      display: 'inline-flex',
      alignItems: 'center',
      gap: 4,
      padding: '3px 4px 3px 10px',
      borderRadius: 999,
      background: `color-mix(in srgb, ${accent} 14%, var(--surface))`,
      border: `1px solid color-mix(in srgb, ${accent} 40%, var(--border))`,
      color: accent,
      fontSize: 11,
      fontWeight: 700,
      whiteSpace: 'nowrap',
    }}>
      {label}
      <button
        type="button"
        onClick={onRemove}
        style={{
          width: 16, height: 16, borderRadius: 999, border: 'none',
          background: 'transparent', color: 'inherit', cursor: 'pointer',
          fontSize: 11, fontWeight: 900, padding: 0, lineHeight: 1,
          fontFamily: 'inherit',
        }}
      >×</button>
    </span>
  )
}

function PageBtn({ label, disabled, onClick, active = false }: { label: string; disabled: boolean; onClick: () => void; active?: boolean }) {
  return (
    <button
      type="button"
      onClick={onClick}
      disabled={disabled}
      style={{
        minWidth: 28, height: 28, padding: '0 8px',
        borderRadius: 7,
        border: active
          ? '1px solid color-mix(in srgb, var(--accent) 50%, var(--border))'
          : '1px solid var(--border)',
        background: active
          ? 'color-mix(in srgb, var(--accent) 18%, var(--surface))'
          : 'var(--surface)',
        color: active ? 'var(--accent)' : 'var(--text-muted)',
        fontSize: 11, fontWeight: 700, cursor: disabled ? 'not-allowed' : 'pointer',
        opacity: disabled ? 0.35 : 1, fontFamily: 'inherit',
      }}
    >{label}</button>
  )
}

import { useState, useMemo, useCallback, useRef, useEffect } from 'react'
import type { MouseEvent as ReactMouseEvent } from 'react'
import type { Word, Settings, LanguageCode } from '../shared/types'
import { resolveMemoryStage, isDue } from '../shared/wordStats'
import { STANDARD_JLPT_LEVELS, buildJlptFilterOptions, compareJlptLabels, getJlptStyle, normalizeJlptLabel } from '../shared/jlpt'
import { getJlptDisplayLabel, getPosLabel, type AppLang } from '../shared/i18n'
import { getT } from '../shared/locales'
import type { LegacyQuizFilter, QuizRequest } from '../shared/quizPool'
import { recalculateSchedulerPoolForWord } from '../shared/rotatingScheduler'
import { speakText } from '../shared/tts'

// ---------- Types ----------

type SortCol = 'word' | 'jlpt' | 'group' | 'createdAt' | 'lastReviewedAt' | 'nextReviewAt' | 'unlearned'
type SortDir = 'asc' | 'desc'
type StatusFilter = 'all' | 'new' | 'learning' | 'mastered' | 'due' | 'flagged'
type KanjiSizeFilter = 'all' | '2-5' | '6-10' | '11-20' | '21+'
type ViewMode = 'list' | 'icon'
type DragRect = { left: number; top: number; width: number; height: number }
type PendingQuizLaunch = {
  filter: LegacyQuizFilter
  poolSize: number
  title: string
}
type HeaderFilterPopover = { kind: 'jlpt' | 'group' | 'pos'; x: number; y: number } | null
type GroupFilterValue = string | null | '__ungrouped__'
const UNGROUPED_GROUP_FILTER: GroupFilterValue = '__ungrouped__'

interface Props {
  lang: AppLang
  words: Word[]
  settings: Settings
  sourceLang?: LanguageCode
  onEdit: (word: Word) => void
  onUpdate: (word: Word) => void
  onDeleteBulk: (ids: string[]) => void
  onBulkResetProgress: (ids: string[]) => Promise<void>
  onBulkImport?: () => void
  onAddWord?: () => void
}

// ---------- Helpers ----------

const JLPT_LEVELS = ['N5', 'N4', 'N3', 'N2', 'N1', 'Khác'] as const
const PAGE_SIZE_OPTIONS = [20, 50, 100] as const
const JLPT_STYLE: Record<string, { bg: string; color: string; border: string }> = {
  N5: { bg: '#0f5132', color: '#d1fae5', border: '#16a34a' },
  N4: { bg: '#1e3a8a', color: '#dbeafe', border: '#2563eb' },
  N3: { bg: '#854d0e', color: '#fef3c7', border: '#d97706' },
  N2: { bg: '#9a3412', color: '#ffedd5', border: '#ea580c' },
  N1: { bg: '#991b1b', color: '#fee2e2', border: '#dc2626' },
  Khác: { bg: '#334155', color: '#f1f5f9', border: '#64748b' },
}

const POS_LIST = ['danh từ', 'động từ', 'tính từ', 'tính từ-na', 'phó từ', 'trạng từ', 'trợ từ', 'liên từ', 'thán từ', 'tiếp đầu ngữ']
const POS_STYLE: Record<string, { bg: string; color: string }> = {
  'danh từ':      { bg: '#0d47a1', color: '#bbdefb' },
  'động từ':      { bg: '#1b5e20', color: '#c8e6c9' },
  'tính từ':      { bg: '#7e5600', color: '#fff9c4' },
  'tính từ-na':   { bg: '#6d4c00', color: '#ffe0b2' },
  'phó từ':       { bg: '#880e4f', color: '#fce4ec' },
  'trạng từ':     { bg: '#4a148c', color: '#e1bee7' },
  'trợ từ':       { bg: '#37474f', color: '#eceff1' },
  'liên từ':      { bg: '#1a237e', color: '#c5cae9' },
  'thán từ':      { bg: '#4e342e', color: '#efebe9' },
  'tiếp đầu ngữ': { bg: '#2e7d32', color: '#dcedc8' },
}
function getPosStyle(pos?: string): { bg: string; color: string } {
  return POS_STYLE[pos ?? ''] ?? { bg: '#37474f', color: '#eceff1' }
}

function getStatus(w: Word, s: Settings): 'new' | 'learning' | 'mastered' {
  const totalReviews = (w.stats?.correctCount ?? 0) + (w.stats?.wrongCount ?? 0)
  if (totalReviews === 0) return 'new'
  return resolveMemoryStage(w, s) === 'mastered' ? 'mastered' : 'learning'
}

const STAGE_DOT: Record<string, string> = {
  learning: '#f97316',
  weak: '#ef4444',
  stable: '#3b82f6',
  mastered: '#22c55e',
}

function fmtNextReviewRelative(ts: number, lang: AppLang): string {
  if (!ts || ts <= 0) return '—'
  const t = getT(lang).wordList
  const now = Date.now()
  const diff = ts - now
  if (diff <= 0) return t.reviewNow
  const days = Math.ceil(diff / 86400000)
  if (days === 1) return t.reviewTomorrow
  if (days <= 7) return t.reviewDays(days)
  const weeks = Math.round(days / 7)
  if (weeks <= 4) return t.reviewWeeks(weeks)
  const months = Math.round(days / 30)
  return t.reviewMonths(months)
}

function speak(text: string, settings: Settings, sourceLangHint?: LanguageCode) {
  void speakText(text, { volumePercent: settings.pronunciationVolume, lang: settings.pronunciationLanguage, sourceLangHint, rate: 0.9 })
}


function getKanjiGroupJlpt(words: Word[]) {
  const counts = new Map<string, number>()
  for (const word of words) {
    const jlpt = normalizeJlptLabel(word.tags.jlpt)
    if (!jlpt || jlpt === 'Khác') continue
    counts.set(jlpt, (counts.get(jlpt) ?? 0) + 1)
  }
  let best: [string, number] | undefined
  for (const entry of counts) {
    if (!best || entry[1] > best[1] || (entry[1] === best[1] && compareJlptLabels(entry[0], best[0]) < 0)) {
      best = entry
    }
  }
  return best?.[0]
}

function getKanjiGroupStyle(jlpt?: string) {
  if (!jlpt || jlpt === 'Khác') {
    return {
      accent: 'transparent',
      border: 'var(--border)',
      background: 'var(--surface)',
      glow: '0 0 0 1px color-mix(in srgb, #94a3b8 5%, transparent)',
      badgeBg: 'color-mix(in srgb, #94a3b8 8%, transparent)',
      badgeColor: 'var(--text-muted)',
    }
  }

  const style = getJlptStyle(jlpt)
  return {
    accent: style.border,
    border: `color-mix(in srgb, ${style.border} 22%, var(--border))`,
    background: 'var(--surface)',
    glow: `0 0 0 1px color-mix(in srgb, ${style.border} 8%, transparent)`,
    badgeBg: `color-mix(in srgb, ${style.border} 10%, transparent)`,
    badgeColor: `color-mix(in srgb, ${style.color} 52%, var(--text-muted))`,
  }
}

function matchesKanjiSizeFilter(wordCount: number, filter: KanjiSizeFilter) {
  switch (filter) {
    case '2-5': return wordCount >= 2 && wordCount <= 5
    case '6-10': return wordCount >= 6 && wordCount <= 10
    case '11-20': return wordCount >= 11 && wordCount <= 20
    case '21+': return wordCount >= 21
    default: return true
  }
}

// ---------- Sort header components (module-level) ----------

const LIBRARY_LIST_COLUMN_WIDTHS = {
  select: 36,
  word: 130,
  meaning: 176,
  pos: 98,
  level: 84,
  group: 122,
  nextReview: 88,
  flag: 34,
} as const

const fixedHeaderCellStyle: React.CSSProperties = {
  overflow: 'hidden',
  textOverflow: 'ellipsis',
  whiteSpace: 'nowrap',
}

function SortIcon({ col, sortCol, sortDir }: { col: SortCol; sortCol: SortCol; sortDir: SortDir }) {
  const iconStyle: React.CSSProperties = { flex: '0 0 auto', width: '1em', color: sortCol === col ? 'var(--accent)' : 'var(--text-muted)', textAlign: 'center', lineHeight: 1 }
  return <span style={iconStyle}>{sortCol === col ? (sortDir === 'asc' ? '↑' : '↓') : '↕'}</span>
}

function Th({ col, label, sortCol, sortDir, onToggle, onOpenFilter, filterActive, activeColor = 'var(--accent)', width }: { col: SortCol; label: string; sortCol: SortCol; sortDir: SortDir; onToggle: (col: SortCol) => void; onOpenFilter?: (event: ReactMouseEvent<HTMLTableCellElement>) => void; filterActive?: boolean; activeColor?: string; width?: number }) {
  const isActive = filterActive || sortCol === col
  const color = isActive ? activeColor : 'var(--text-muted)'

  return (
    <th
      onClick={(event) => {
        if (onOpenFilter) {
          onOpenFilter(event)
          return
        }
        onToggle(col)
      }}
      className="px-3 py-2 text-left cursor-pointer select-none whitespace-nowrap"
      style={{ ...fixedHeaderCellStyle, color, fontSize: 12, fontWeight: 600, position: 'relative', width, minWidth: width, maxWidth: width }}
      title={onOpenFilter ? 'Bấm để lọc theo tag' : undefined}
    >
      <span style={{ display: 'flex', alignItems: 'center', gap: 3, minWidth: 0, maxWidth: '100%' }}>
        <span style={{ flex: '1 1 auto', minWidth: 0, overflow: 'hidden', textOverflow: 'ellipsis' }}>{label}</span>
        {filterActive ? <span style={{ flex: '0 0 auto', width: '0.8em', color: activeColor, textAlign: 'center', lineHeight: 1 }}>●</span> : null}
        <SortIcon col={col} sortCol={sortCol} sortDir={sortDir} />
      </span>
    </th>
  )
}

// ---------- Component ----------

export default function WordList({ lang, words, settings, sourceLang, onEdit, onUpdate, onDeleteBulk, onBulkResetProgress, onBulkImport, onAddWord }: Props) {
  const _t = getT(lang).wordList
  const wordListExtraT = getT(lang).wordListExtra
  const commonT = getT(lang)
  const [sort, setSort] = useState<{ col: SortCol; dir: SortDir }>({ col: 'lastReviewedAt', dir: 'desc' })
  const [search, setSearch] = useState('')
  const [jlptFilter, setJlptFilter] = useState<Set<string>>(new Set())
  const [statusFilter, setStatusFilter] = useState<StatusFilter>('all')
  const [posFilter, setPosFilter] = useState<Set<string>>(new Set())
  const [groupFilter, setGroupFilter] = useState<GroupFilterValue>(null)
  const [kanjiSizeFilter, setKanjiSizeFilter] = useState<KanjiSizeFilter>('all')
  const [showKanjiGroups, setShowKanjiGroups] = useState(false)
  const [selected, setSelected] = useState<Set<string>>(new Set())
  const [viewMode, setViewMode] = useState<ViewMode>('list')
  const [page, setPage] = useState(1)
  const [pageSize, setPageSize] = useState<(typeof PAGE_SIZE_OPTIONS)[number]>(20)
  const [kanjiPage, setKanjiPage] = useState(1)
  const [editingDef, setEditingDef] = useState<{ id: string; value: string } | null>(null)
  const [editingJlpt, setEditingJlpt] = useState<{ id: string; x: number; y: number; value: string } | null>(null)
  const [editingPos, setEditingPos] = useState<{ id: string; x: number; y: number } | null>(null)
  const [bulkJlpt, setBulkJlpt] = useState('')
  const [bulkGroup, setBulkGroup] = useState('')
  const [dragRect, setDragRect] = useState<DragRect | null>(null)
  const [pendingQuizLaunch, setPendingQuizLaunch] = useState<PendingQuizLaunch | null>(null)
  const [headerFilterPopover, setHeaderFilterPopover] = useState<HeaderFilterPopover>(null)
  const [manualQuizCount, setManualQuizCount] = useState(10)
  const [selectedKanjiPools, setSelectedKanjiPools] = useState<Set<string>>(new Set())
  const lastSelectedId = useRef<string | null>(null)
  const selectedRef = useRef(selected)
  const itemRefs = useRef<Record<string, HTMLElement | null>>({})
  const suppressClickRef = useRef(false)
  selectedRef.current = selected

  // Derived filter data
  const groups = useMemo(() => {
    const gs = new Set<string>()
    for (const w of words) if (w.tags?.group) gs.add(w.tags.group)
    return Array.from(gs).toSorted()
  }, [words])

  const jlptOptions = useMemo(
    () => buildJlptFilterOptions(words.map((word) => word.tags?.jlpt)),
    [words],
  )

  const jlptCounts = useMemo(() => {
    const counts = new Map<string, number>()
    for (const w of words) {
      const jlptLabel = normalizeJlptLabel(w.tags?.jlpt) ?? 'Khác'
      counts.set(jlptLabel, (counts.get(jlptLabel) ?? 0) + 1)
    }
    return counts
  }, [words])

  const groupCounts = useMemo(() => {
    const counts = new Map<string, number>()
    for (const w of words) {
      const group = w.tags?.group?.trim()
      if (group) counts.set(group, (counts.get(group) ?? 0) + 1)
    }
    return counts
  }, [words])

  const ungroupedCount = useMemo(
    () => words.reduce((count, word) => count + (word.tags?.group?.trim() ? 0 : 1), 0),
    [words],
  )

  const statusCounts = useMemo(() => {
    let newC = 0, learningC = 0, masteredC = 0, dueC = 0, flaggedC = 0
    for (const w of words) {
      const st = getStatus(w, settings)
      if (st === 'new') newC++
      else if (st === 'mastered') masteredC++
      else learningC++
      if (isDue(w)) dueC++
      if (w.stats?.isFlagged) flaggedC++
    }
    return { all: words.length, new: newC, learning: learningC, mastered: masteredC, due: dueC, flagged: flaggedC }
  }, [words, settings])

  const posCounts = useMemo(() => {
    const counts = new Map<string, number>()
    for (const w of words) {
      const pos = w.tags?.partOfSpeech
      if (pos) counts.set(pos, (counts.get(pos) ?? 0) + 1)
    }
    return counts
  }, [words])

  // Groups of words sharing the same kanji (≥2 words per kanji)
  const togglePos = useCallback((pos: string) => {
    setPosFilter(prev => {
      const next = new Set(prev)
      next.has(pos) ? next.delete(pos) : next.add(pos)
      return next
    })
  }, [])

  const filteredBase = useMemo(() => {
    return words.filter(w => {
      if (search) {
        const q = search.toLowerCase()
        if (!(w.word ?? '').includes(q) && !(w.reading ?? '').includes(q) && !(w.definition ?? '').toLowerCase().includes(q)) return false
      }
      const jlptLabel = normalizeJlptLabel(w.tags?.jlpt) ?? 'Khác'
      if (jlptFilter.size && !jlptFilter.has(jlptLabel)) return false
      if (posFilter.size && !posFilter.has(w.tags?.partOfSpeech ?? '')) return false
      if (statusFilter === 'new' && getStatus(w, settings) !== 'new') return false
      if (statusFilter === 'learning' && getStatus(w, settings) !== 'learning') return false
      if (statusFilter === 'mastered' && getStatus(w, settings) !== 'mastered') return false
      if (statusFilter === 'due' && !isDue(w)) return false
      if (statusFilter === 'flagged' && !w.stats?.isFlagged) return false
      if (groupFilter === UNGROUPED_GROUP_FILTER && w.tags?.group?.trim()) return false
      if (groupFilter !== null && groupFilter !== UNGROUPED_GROUP_FILTER && (w.tags?.group?.trim() ?? null) !== groupFilter) return false
      return true
    })
  }, [words, search, jlptFilter, posFilter, statusFilter, settings, groupFilter])

  const kanjiGroups = useMemo(() => {
    const map = new Map<string, Word[]>()
    for (const w of filteredBase) {
      for (const ch of (w.word ?? '')) {
        if (/[\u4e00-\u9fff\u3400-\u4dbf]/.test(ch)) {
          if (!map.has(ch)) map.set(ch, [])
          map.get(ch)!.push(w)
        }
      }
    }
    return [...map.entries()]
      .filter(([, ws]) => ws.length >= 2)
      .sort((a, b) => b[1].length - a[1].length)
  }, [filteredBase])

  const filteredKanjiGroups = useMemo(
    () => kanjiGroups.filter(([, ws]) => matchesKanjiSizeFilter(ws.length, kanjiSizeFilter)),
    [kanjiGroups, kanjiSizeFilter],
  )

  function openJlptPicker(e: React.MouseEvent, w: Word) {
    e.stopPropagation()
    const suggested = STANDARD_JLPT_LEVELS.join(', ')
    const nextValue = window.prompt(
      _t.jlptPrompt(w.word, suggested),
      w.tags?.jlpt ?? '',
    )
    if (nextValue === null) return
    setJlpt(w, nextValue)
  }

  function openPosPicker(e: React.MouseEvent, w: Word) {
    e.stopPropagation()
    const rect = (e.currentTarget as HTMLElement).getBoundingClientRect()
    setEditingPos(editingPos?.id === w.id ? null : { id: w.id, x: rect.left, y: rect.bottom + 4 })
  }

  function setJlpt(w: Word, level: string) {
    setEditingJlpt(null)
    onUpdate({ ...w, tags: { ...w.tags, jlpt: normalizeJlptLabel(level) } })
  }

  function setPos(w: Word, pos: string) {
    setEditingPos(null)
    onUpdate({ ...w, tags: { ...w.tags, partOfSpeech: pos || undefined } })
  }

  function saveDef(w: Word, value: string) {
    setEditingDef(null)
    if (value.trim() !== w.definition) onUpdate({ ...w, definition: value.trim() })
  }

  function toggleFlagFromLibrary(w: Word) {
    const now = Date.now()
    const isFlagged = !!w.stats?.isFlagged
    const nextPool = isFlagged
      ? recalculateSchedulerPoolForWord({ ...w, stats: { ...w.stats, isFlagged: false } }, settings, now)
      : 'flaggedPool'

    onUpdate({
      ...w,
      stats: {
        ...w.stats,
        isFlagged: !isFlagged,
        schedulerPool: nextPool,
        schedulerVersion: 1,
        consecutiveCorrect: isFlagged ? (w.stats?.consecutiveCorrect ?? 0) : 0,
        recentReviewStreak: 0,
        needsNearReview: false,
        nearReviewChecksRemaining: 0,
        recentReviewRtHistory: isFlagged ? [...(w.stats?.recentReviewRtHistory ?? [])] : [],
        lastPoolTransitionAt: now,
        nextReviewAt: isFlagged ? (w.stats?.nextReviewAt ?? now) : now,
      },
    })
  }
  const toggleSort = useCallback((col: SortCol) => {
    setSort(prev => ({ col, dir: prev.col === col && prev.dir === 'asc' ? 'desc' : 'asc' }))
  }, [])

  const toggleWordSort = useCallback(() => {
    setSort(prev => {
      if (prev.col === 'lastReviewedAt') return { col: 'createdAt', dir: 'asc' }
      if (prev.col === 'createdAt' && prev.dir === 'asc') return { col: 'word', dir: 'asc' }
      return { col: 'lastReviewedAt', dir: 'desc' }
    })
  }, [])

  const toggleReviewSort = useCallback(() => {
    setSort(prev => {
      if (prev.col === 'unlearned') return { col: 'nextReviewAt', dir: 'desc' }
      if (prev.col === 'nextReviewAt' && prev.dir === 'desc') return { col: 'nextReviewAt', dir: 'asc' }
      return { col: 'unlearned', dir: 'asc' }
    })
  }, [])

  const toggleJlpt = useCallback((lvl: string) => {
    setJlptFilter(prev => {
      const next = new Set(prev)
      next.has(lvl) ? next.delete(lvl) : next.add(lvl)
      return next
    })
  }, [])

  const openHeaderFilter = useCallback((kind: 'jlpt' | 'group' | 'pos', event: ReactMouseEvent<HTMLTableCellElement>) => {
    const rect = event.currentTarget.getBoundingClientRect()
    setHeaderFilterPopover((current) => current?.kind === kind ? null : { kind, x: rect.left, y: rect.bottom + 4 })
  }, [])

  const filtered = useMemo(() => {
    let result = words.filter(w => {
      if (search) {
        const q = search.toLowerCase()
        if (!(w.word ?? '').includes(q) && !(w.reading ?? '').includes(q) && !(w.definition ?? '').toLowerCase().includes(q)) return false
      }
      const jlptLabel = normalizeJlptLabel(w.tags?.jlpt) ?? 'Khác'
      if (jlptFilter.size && !jlptFilter.has(jlptLabel)) return false
      if (posFilter.size && !posFilter.has(w.tags?.partOfSpeech ?? '')) return false
      if (statusFilter === 'new' && getStatus(w, settings) !== 'new') return false
      if (statusFilter === 'learning' && getStatus(w, settings) !== 'learning') return false
      if (statusFilter === 'mastered' && getStatus(w, settings) !== 'mastered') return false
      if (statusFilter === 'due' && !isDue(w)) return false
      if (statusFilter === 'flagged' && !w.stats?.isFlagged) return false
      if (groupFilter === UNGROUPED_GROUP_FILTER && w.tags?.group?.trim()) return false
      if (groupFilter !== null && groupFilter !== UNGROUPED_GROUP_FILTER && (w.tags?.group?.trim() ?? null) !== groupFilter) return false
      return true
    })

    return result.sort((a, b) => {
      let cmp = 0
      switch (sort.col) {
        case 'word': cmp = (a.word ?? '').localeCompare(b.word ?? ''); break
        case 'jlpt': cmp = compareJlptLabels(a.tags?.jlpt, b.tags?.jlpt); break
        case 'group': cmp = (a.tags?.group ?? '').localeCompare(b.tags?.group ?? ''); break
        case 'createdAt': cmp = (a.createdAt ?? 0) - (b.createdAt ?? 0); break
        case 'lastReviewedAt': cmp = (a.stats?.lastReviewedAt ?? 0) - (b.stats?.lastReviewedAt ?? 0); break
        case 'nextReviewAt': cmp = (a.stats?.nextReviewAt ?? Number.MAX_SAFE_INTEGER) - (b.stats?.nextReviewAt ?? Number.MAX_SAFE_INTEGER); break
        case 'unlearned': {
          const at = (a.stats?.correctCount ?? 0) + (a.stats?.wrongCount ?? 0)
          const bt = (b.stats?.correctCount ?? 0) + (b.stats?.wrongCount ?? 0)
          cmp = Number(at > 0) - Number(bt > 0)
          if (cmp === 0) cmp = (a.createdAt ?? 0) - (b.createdAt ?? 0)
          break
        }
      }
      return sort.dir === 'asc' ? cmp : -cmp
    })
  }, [words, search, jlptFilter, posFilter, statusFilter, sort, settings, groupFilter])

  // Reset page when filters change
  const filteredKey = `${search}|${[...jlptFilter].join(',')}|${[...posFilter].join(',')}|${statusFilter}|${groupFilter}`
  const prevFilteredKey = useRef(filteredKey)
  if (prevFilteredKey.current !== filteredKey) {
    prevFilteredKey.current = filteredKey
    if (page !== 1) setPage(1)
    if (kanjiPage !== 1) setKanjiPage(1)
  }

  const totalPages = Math.ceil(filtered.length / pageSize)
  const paged = filtered.slice((page - 1) * pageSize, page * pageSize)
  const pagedIds = paged.map((word) => word.id)
  const kanjiTotalPages = Math.ceil(filteredKanjiGroups.length / pageSize)
  const pagedKanjiGroups = filteredKanjiGroups.slice((kanjiPage - 1) * pageSize, kanjiPage * pageSize)

  const allSelected = paged.length > 0 && paged.every(w => selected.has(w.id))

  const toggleAll = () => {
    if (allSelected) {
      setSelected(prev => { const next = new Set(prev); paged.forEach(w => next.delete(w.id)); return next })
    } else {
      setSelected(prev => { const next = new Set(prev); paged.forEach(w => next.add(w.id)); return next })
    }
  }

  const handleMouseSelection = useCallback((id: string, event: React.MouseEvent) => {
    const isRangeSelect = event.shiftKey && lastSelectedId.current !== null

    setSelected((prev) => {
      const next = new Set(prev)

      if (isRangeSelect) {
        const startIndex = pagedIds.indexOf(lastSelectedId.current!)
        const endIndex = pagedIds.indexOf(id)
        if (startIndex !== -1 && endIndex !== -1) {
          const [from, to] = startIndex < endIndex ? [startIndex, endIndex] : [endIndex, startIndex]
          for (let index = from; index <= to; index += 1) next.add(pagedIds[index])
        } else {
          next.add(id)
        }
      } else {
        next.has(id) ? next.delete(id) : next.add(id)
      }

      return next
    })

    lastSelectedId.current = id
  }, [pagedIds])

  const handleCheckboxSelection = useCallback((id: string, checked: boolean, event: React.MouseEvent<HTMLInputElement>) => {
    event.stopPropagation()

    if (event.shiftKey && lastSelectedId.current) {
      handleMouseSelection(id, event)
      return
    }

    setSelected((prev) => {
      const next = new Set(prev)
      if (checked) next.delete(id)
      else next.add(id)
      return next
    })
    lastSelectedId.current = id
  }, [handleMouseSelection])

  const handleItemClick = useCallback((word: Word, event: React.MouseEvent) => {
    if (suppressClickRef.current) return
    if (event.metaKey || event.ctrlKey) {
      onEdit(word)
      return
    }
    handleMouseSelection(word.id, event)
  }, [handleMouseSelection, onEdit])

  const registerItemRef = useCallback((id: string, node: HTMLElement | null) => {
    itemRefs.current[id] = node
  }, [])

  const beginDragSelection = useCallback((event: React.MouseEvent, ids: string[]) => {
    const target = event.target as HTMLElement | null
    if (event.button !== 0) return
    if (target?.closest('input, button, a, textarea, select, label')) return

    const startX = event.clientX
    const startY = event.clientY
    const additive = event.metaKey || event.ctrlKey
    const baseSelection = new Set(selectedRef.current)
    let dragging = false

    const updateSelection = (clientX: number, clientY: number) => {
      const left = Math.min(startX, clientX)
      const top = Math.min(startY, clientY)
      const width = Math.abs(clientX - startX)
      const height = Math.abs(clientY - startY)

      if (!dragging && width < 4 && height < 4) return
      dragging = true
      setDragRect({ left, top, width, height })

      const hits = ids.filter((id) => {
        const node = itemRefs.current[id]
        if (!node) return false
        const rect = node.getBoundingClientRect()
        return !(
          rect.right < left ||
          rect.left > left + width ||
          rect.bottom < top ||
          rect.top > top + height
        )
      })

      setSelected(() => {
        const next = additive ? new Set(baseSelection) : new Set<string>()
        hits.forEach((id) => next.add(id))
        return next
      })
    }

    const handleMove = (moveEvent: MouseEvent) => {
      updateSelection(moveEvent.clientX, moveEvent.clientY)
    }

    const handleUp = () => {
      window.removeEventListener('mousemove', handleMove)
      window.removeEventListener('mouseup', handleUp)
      setDragRect(null)
      if (dragging) {
        suppressClickRef.current = true
        window.setTimeout(() => {
          suppressClickRef.current = false
        }, 0)
      }
    }

    window.addEventListener('mousemove', handleMove)
    window.addEventListener('mouseup', handleUp)
  }, [])


  const selectedInView = filtered.filter(w => selected.has(w.id)).map(w => w.id)
  const filteredIds = filtered.map((w) => w.id)
  const visibleKanjiWordIds = useMemo(
    () => [...new Set(pagedKanjiGroups.flatMap(([, groupWords]) => groupWords.map((word) => word.id)))],
    [pagedKanjiGroups],
  )
  const selectedKanjiPoolWordIds = useMemo(
    () => [...new Set(
      kanjiGroups
        .filter(([kanji]) => selectedKanjiPools.has(kanji))
        .flatMap(([, groupWords]) => groupWords.map((word) => word.id)),
    )],
    [kanjiGroups, selectedKanjiPools],
  )

  useEffect(() => {
    if (!pendingQuizLaunch) return
    setManualQuizCount(Math.min(10, pendingQuizLaunch.poolSize))
  }, [pendingQuizLaunch])

  useEffect(() => {
    setSelectedKanjiPools((prev) => {
      if (prev.size === 0) return prev
      const valid = new Set(filteredKanjiGroups.map(([kanji]) => kanji))
      const next = new Set([...prev].filter((kanji) => valid.has(kanji)))
      return next.size === prev.size ? prev : next
    })
  }, [filteredKanjiGroups])

  useEffect(() => {
    if (!showKanjiGroups && selectedKanjiPools.size > 0) {
      setSelectedKanjiPools(new Set())
    }
  }, [showKanjiGroups, selectedKanjiPools])


  const assignGroupToSelected = useCallback((group: string | undefined) => {
    if (selectedInView.length === 0) return
    const normalizedGroup = group?.trim() || undefined
    const idSet = new Set(selectedInView)
    words.filter(w => idSet.has(w.id)).forEach(w => onUpdate({ ...w, tags: { ...w.tags, group: normalizedGroup } }))
    setBulkGroup('')
  }, [onUpdate, selectedInView, words])

  function exportSelected() {
    const toExport = words.filter(w => selected.has(w.id))
    const lines = toExport.map(w => {
      const def = w.notes ? `${w.definition} (${w.notes.replace('\n', ') (')})` : w.definition
      return [w.word, w.reading, def, w.tags?.jlpt ?? '', w.tags?.partOfSpeech ?? ''].join(',')
    })
    const blob = new Blob([lines.join('\n')], { type: 'text/csv' })
    const url = URL.createObjectURL(blob)
    const a = document.createElement('a')
    a.href = url; a.download = 'quizzz-export.csv'; a.click()
    URL.revokeObjectURL(url)
  }

  function queueManualQuiz(filter: LegacyQuizFilter, poolSize: number, title: string) {
    if (poolSize <= 0) return
    setPendingQuizLaunch({ filter, poolSize, title })
  }

  async function startManualQuiz() {
    if (!pendingQuizLaunch) return
    await chrome.storage.session.set({ quizFilter: pendingQuizLaunch.filter })
    const request: QuizRequest = {
      source: 'manual',
      count: Math.max(1, Math.min(Number.isFinite(manualQuizCount) ? manualQuizCount : 1, pendingQuizLaunch.poolSize)),
    }
    chrome.runtime.sendMessage({ type: 'OPEN_QUIZ', forceNew: true, request })
    setPendingQuizLaunch(null)
  }

  return (
    <div style={{ display: 'flex', gap: 0, position: 'relative' }}>

      {/* ======== Left sidebar ======== */}
      <aside style={{ width: 190, flexShrink: 0, paddingRight: 16, borderRight: '1px solid var(--border)', display: 'flex', flexDirection: 'column', gap: 20, alignSelf: 'flex-start', position: 'sticky', top: 0, maxHeight: 'calc(100vh - 100px)', overflowY: 'auto' }}>

        {/* Level tags (JLPT/HSK) */}
        {jlptOptions.length > 0 && (
          <div>
            <div style={{ fontSize: '0.68rem', fontWeight: 700, letterSpacing: '0.08em', textTransform: 'uppercase', color: 'var(--text-muted)', marginBottom: 8 }}>
              {_t.level}
            </div>
            <div style={{ display: 'flex', flexWrap: 'wrap', gap: 5 }}>
              {jlptOptions.map(lvl => {
                const active = jlptFilter.has(lvl)
                const s = getJlptStyle(lvl)
                const count = jlptCounts.get(lvl) ?? 0
                return (
                  <button key={lvl} onClick={() => toggleJlpt(lvl)} style={{
                    padding: '3px 8px', borderRadius: 6, fontSize: '0.72rem', fontWeight: 700, cursor: 'pointer',
                    background: active ? s.bg : `color-mix(in srgb, ${s.border} 26%, var(--surface))`,
                    color: active ? s.color : s.bg,
                    border: `1px solid ${active ? s.border : `color-mix(in srgb, ${s.border} 72%, var(--border))`}`,
                    boxShadow: active ? `0 4px 10px color-mix(in srgb, ${s.border} 24%, transparent)` : 'none',
                  }}>
                    {getJlptDisplayLabel(lvl, lang)} <span style={{ opacity: 0.7 }}>{count}</span>
                  </button>
                )
              })}
            </div>
          </div>
        )}

        {/* POS tags */}
        <div>
          <div style={{ fontSize: '0.68rem', fontWeight: 700, letterSpacing: '0.08em', textTransform: 'uppercase', color: 'var(--text-muted)', marginBottom: 8 }}>
            {_t.partOfSpeech}
          </div>
          <div style={{ display: 'flex', flexDirection: 'column', gap: 3 }}>
            {POS_LIST.filter(pos => (posCounts.get(pos) ?? 0) > 0).map(pos => {
              const ps = getPosStyle(pos)
              const active = posFilter.has(pos)
              const count = posCounts.get(pos) ?? 0
              return (
                <button key={pos} onClick={() => togglePos(pos)} style={{
                  display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 6,
                  padding: '4px 8px', borderRadius: 6, border: 'none', cursor: 'pointer', fontSize: '0.75rem',
                  background: active ? ps.bg : 'transparent', color: active ? ps.color : 'var(--text-muted)',
                }}>
                  <span style={{ display: 'flex', alignItems: 'center', gap: 6 }}>
                    <span style={{ width: 8, height: 8, borderRadius: 2, background: ps.bg, flexShrink: 0 }} />
                    {getPosLabel(pos, lang)}
                  </span>
                  <span style={{ fontSize: '0.7rem', opacity: 0.7 }}>{count}</span>
                </button>
              )
            })}
          </div>
        </div>

        {/* Groups */}
        {(groups.length > 0 || ungroupedCount > 0) && (
          <div>
            <div style={{ fontSize: '0.68rem', fontWeight: 700, letterSpacing: '0.08em', textTransform: 'uppercase', color: 'var(--text-muted)', marginBottom: 8 }}>
              {_t.groups}
            </div>
            <div style={{ display: 'flex', flexDirection: 'column', gap: 2 }}>
              <button onClick={() => setGroupFilter(null)} style={{
                display: 'flex', alignItems: 'center', justifyContent: 'space-between',
                padding: '4px 8px', borderRadius: 6, border: 'none', cursor: 'pointer', fontSize: '0.75rem',
                background: groupFilter === null ? 'color-mix(in srgb, var(--accent) 14%, var(--surface))' : 'transparent',
                color: groupFilter === null ? 'var(--accent)' : 'var(--text-muted)', fontWeight: groupFilter === null ? 700 : 500,
              }}>
                <span>{_t.allGroups}</span>
                <span style={{ fontSize: '0.7rem', opacity: 0.7 }}>{words.length}</span>
              </button>
              {ungroupedCount > 0 && (
                <div style={{ display: 'flex', alignItems: 'center', gap: 2 }}>
                  <button onClick={() => setGroupFilter(groupFilter === UNGROUPED_GROUP_FILTER ? null : UNGROUPED_GROUP_FILTER)} style={{
                    flex: 1, display: 'flex', alignItems: 'center', justifyContent: 'space-between',
                    padding: '4px 8px', borderRadius: 6, border: 'none', cursor: 'pointer', fontSize: '0.75rem',
                    background: groupFilter === UNGROUPED_GROUP_FILTER ? 'color-mix(in srgb, #94a3b8 18%, var(--surface))' : 'transparent',
                    color: groupFilter === UNGROUPED_GROUP_FILTER ? '#cbd5e1' : 'var(--text-muted)', fontWeight: groupFilter === UNGROUPED_GROUP_FILTER ? 700 : 500,
                  }}>
                    <span>{_t.ungrouped}</span>
                    <span style={{ fontSize: '0.7rem', opacity: 0.7 }}>{ungroupedCount}</span>
                  </button>
                  <button onClick={() => queueManualQuiz({ ids: words.filter(w => !w.tags?.group?.trim()).map(w => w.id) }, ungroupedCount, _t.ungroupedQuizName)}
                    title={_t.ungroupedQuizTitle}
                    style={{ padding: '2px 5px', borderRadius: 4, border: 'none', background: 'rgba(148,163,184,0.15)', color: '#cbd5e1', cursor: 'pointer', fontSize: '0.68rem' }}>▶</button>
                </div>
              )}
              {groups.map(g => {
                const count = groupCounts.get(g) ?? 0
                return (
                  <div key={g} style={{ display: 'flex', alignItems: 'center', gap: 2 }}>
                    <button onClick={() => setGroupFilter(groupFilter === g ? null : g)} style={{
                      flex: 1, display: 'flex', alignItems: 'center', justifyContent: 'space-between',
                      padding: '4px 8px', borderRadius: 6, border: 'none', cursor: 'pointer', fontSize: '0.75rem',
                      background: groupFilter === g ? 'color-mix(in srgb, #7c3aed 14%, var(--surface))' : 'transparent',
                      color: groupFilter === g ? '#a78bfa' : 'var(--text-muted)', fontWeight: groupFilter === g ? 700 : 500,
                    }}>
                      <span>{g}</span>
                      <span style={{ fontSize: '0.7rem', opacity: 0.7 }}>{count}</span>
                    </button>
                    <button onClick={() => queueManualQuiz({ group: g }, count, _t.groupQuiz(g))}
                      title={_t.groupQuizTitle(g)}
                      style={{ padding: '2px 5px', borderRadius: 4, border: 'none', background: 'rgba(124,58,237,0.15)', color: '#a78bfa', cursor: 'pointer', fontSize: '0.68rem' }}>▶</button>
                  </div>
                )
              })}
            </div>
          </div>
        )}
      </aside>

      {/* ======== Main content ======== */}
      <div style={{ flex: 1, minWidth: 0, paddingLeft: 20 }}>

        {/* Search bar */}
        <div style={{ display: 'flex', gap: 8, alignItems: 'center', marginBottom: 12 }}>
          <div style={{ position: 'relative', flex: 1, maxWidth: 400 }}>
            <span style={{ position: 'absolute', left: 10, top: '50%', transform: 'translateY(-50%)', color: 'var(--text-muted)', fontSize: 14, pointerEvents: 'none' }}>🔍</span>
            <input
              type="search"
              placeholder={_t.searchPlaceholder}
              value={search}
              onChange={e => setSearch(e.target.value)}
              style={{ width: '100%', paddingLeft: 32, padding: '7px 12px 7px 32px', borderRadius: 8, border: '1px solid var(--border)', background: 'var(--surface)', color: 'var(--text)', fontSize: '0.82rem' }}
            />
          </div>

          {/* Page size */}
          <div style={{ display: 'flex', gap: 2, alignItems: 'center' }}>
            {PAGE_SIZE_OPTIONS.map(opt => (
              <button key={opt} onClick={() => { setPageSize(opt); setPage(1) }} style={{
                padding: '4px 8px', borderRadius: 5, fontSize: '0.72rem', fontWeight: 600, cursor: 'pointer',
                border: '1px solid var(--border)',
                background: pageSize === opt ? 'var(--accent)' : 'transparent', color: pageSize === opt ? '#000' : 'var(--text-muted)',
              }}>{opt}</button>
            ))}
          </div>

          {/* Sort + View toggle */}
          <div style={{ marginLeft: 'auto', display: 'flex', gap: 4, alignItems: 'center' }}>
            <select
              value={`${sort.col}-${sort.dir}`}
              onChange={e => { const [col, dir] = e.target.value.split('-') as [SortCol, SortDir]; setSort({ col, dir }) }}
              style={{ padding: '5px 8px', borderRadius: 6, border: '1px solid var(--border)', background: 'var(--surface)', color: 'var(--text)', fontSize: '0.78rem' }}
            >
              <option value="lastReviewedAt-desc">{_t.sortNewlyLearned}</option>
              <option value="createdAt-asc">{_t.sortCustomOrder}</option>
              <option value="createdAt-desc">{_t.sortNewest}</option>
              <option value="word-asc">{_t.sortAZ}</option>
              <option value="word-desc">{_t.sortZA}</option>
              <option value="group-asc">{_t.sortGroupAZ}</option>
              <option value="group-desc">{_t.sortGroupZA}</option>
              <option value="unlearned-asc">{_t.sortUnlearnedWords}</option>
              <option value="nextReviewAt-desc">{_t.sortLatestReviewDue}</option>
              <option value="nextReviewAt-asc">{_t.sortSoonestReviewDue}</option>
            </select>
            <button onClick={() => setViewMode('list')} style={{
              padding: '4px 8px', borderRadius: 5, border: '1px solid var(--border)', cursor: 'pointer', fontSize: 14,
              background: viewMode === 'list' ? 'var(--accent)' : 'transparent', color: viewMode === 'list' ? '#000' : 'var(--text-muted)',
            }}>☰</button>
            <button onClick={() => setViewMode('icon')} style={{
              padding: '4px 8px', borderRadius: 5, border: '1px solid var(--border)', cursor: 'pointer', fontSize: 14,
              background: viewMode === 'icon' ? 'var(--accent)' : 'transparent', color: viewMode === 'icon' ? '#000' : 'var(--text-muted)',
            }}>⊞</button>
          </div>
        </div>

        {/* Status tabs */}
        <div style={{ display: 'flex', gap: 4, marginBottom: 14, flexWrap: 'wrap', alignItems: 'center' }}>
          {([
            { key: 'all' as StatusFilter, label: _t.statusAll, color: 'var(--accent)' },
            { key: 'new' as StatusFilter, label: _t.statusNew, color: '#94a3b8' },
            { key: 'learning' as StatusFilter, label: _t.statusLearning, color: '#f97316' },
            { key: 'mastered' as StatusFilter, label: _t.statusMastered, color: '#22c55e' },
            { key: 'due' as StatusFilter, label: _t.statusDue, color: '#ef4444' },
            { key: 'flagged' as StatusFilter, label: _t.statusFlagged, color: '#f59e0b' },
          ]).map(tab => {
            const count = statusCounts[tab.key]
            const active = statusFilter === tab.key
            return (
              <button key={tab.key} onClick={() => setStatusFilter(tab.key)} style={{
                display: 'flex', alignItems: 'center', gap: 5, padding: '5px 12px', borderRadius: 8, border: 'none', cursor: 'pointer', fontSize: '0.78rem', fontWeight: active ? 700 : 500,
                background: active ? `color-mix(in srgb, ${tab.color} 16%, var(--surface))` : 'transparent',
                color: active ? tab.color : 'var(--text-muted)',
              }}>
                {tab.key === 'all'
                  ? <span style={{ padding: '1px 6px', borderRadius: 4, background: active ? tab.color : 'var(--border)', color: active ? '#fff' : 'var(--text-muted)', fontSize: '0.68rem', fontWeight: 700 }}>{count}</span>
                  : tab.key === 'flagged'
                    ? <span style={{ fontSize: '0.8rem' }}>🚩</span>
                    : <span style={{ width: 7, height: 7, borderRadius: '50%', background: tab.color, flexShrink: 0 }} />
                }
                {tab.label}
                {tab.key !== 'all' && <span style={{ fontSize: '0.72rem', opacity: 0.7 }}>{count}</span>}
              </button>
            )
          })}
        </div>

      {/* Kanji groups panel */}
      {(kanjiGroups.length > 0 || onBulkImport || onAddWord) && (
        <div style={{ marginBottom: 12 }}>
          <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 12, flexWrap: 'wrap' }}>
            {kanjiGroups.length > 0 ? (
              <button
                onClick={() => setShowKanjiGroups((v) => {
                  if (v) setSelectedKanjiPools(new Set())
                  return !v
                })}
                style={{
                  padding: '4px 12px', borderRadius: 6, border: '1px solid var(--border)',
                  background: showKanjiGroups ? 'var(--surface)' : 'transparent',
                  color: showKanjiGroups ? 'var(--accent)' : 'var(--text-muted)',
                  cursor: 'pointer', fontSize: '0.8rem', fontWeight: 600,
                }}
              >
                {_t.kanjiGroups(kanjiGroups.length)} {showKanjiGroups ? '▲' : '▼'}
              </button>
            ) : <span />}

            {(onBulkImport || onAddWord) && (
              <div className="options-actions" style={{ gridColumn: 'auto', justifySelf: 'auto' }}>
                {onBulkImport && (
                  <button onClick={onBulkImport} className="options-action-btn secondary">
                    {commonT.options.bulkImport}
                  </button>
                )}
                {onAddWord && (
                  <button onClick={onAddWord} className="options-action-btn primary">
                    {commonT.options.addWord}
                  </button>
                )}
              </div>
            )}
          </div>

          {showKanjiGroups && (
            <div style={{
              marginTop: 8, padding: '12px 16px', borderRadius: 8,
              background: 'var(--surface)', border: '1px solid var(--border)',
              display: 'flex', flexDirection: 'column', gap: 12,
            }}>
              <div style={{ display: 'flex', alignItems: 'center', gap: 8, flexWrap: 'wrap' }}>
                <span style={{ fontSize: '0.76rem', fontWeight: 700, color: 'var(--text-muted)' }}>
                  {_t.poolSize}
                </span>
                {([
                  ['all', _t.poolAll],
                  ['2-5', '2-5'],
                  ['6-10', '6-10'],
                  ['11-20', '11-20'],
                  ['21+', '21+'],
                ] as const).map(([value, label]) => (
                  <button
                    key={value}
                    onClick={() => {
                      setKanjiSizeFilter(value)
                      setKanjiPage(1)
                    }}
                    className="px-2 py-0.5 rounded text-xs font-semibold border"
                    style={{
                      background: kanjiSizeFilter === value ? 'var(--accent)' : 'transparent',
                      color: kanjiSizeFilter === value ? '#000' : 'var(--text-muted)',
                      borderColor: kanjiSizeFilter === value ? 'var(--accent)' : 'var(--border)',
                    }}
                  >
                    {label}
                  </button>
                ))}
              </div>
              <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 12, flexWrap: 'wrap' }}>
                <div style={{ fontSize: '0.82rem', color: 'var(--text-muted)' }}>
                  {_t.matchingPools(filteredKanjiGroups.length, visibleKanjiWordIds.length)}
                </div>
                <div style={{ display: 'flex', alignItems: 'center', gap: 10, flexWrap: 'wrap' }}>
                  {selectedKanjiPools.size > 0 && (
                    <button
                      onClick={() => setSelectedKanjiPools(new Set())}
                      style={{
                        padding: '6px 12px',
                        borderRadius: 999,
                        border: '1px solid var(--border)',
                        background: 'transparent',
                        color: 'var(--text-muted)',
                        cursor: 'pointer',
                        fontSize: '0.8rem',
                        fontWeight: 700,
                      }}
                    >
                      {_t.clearSelected}
                    </button>
                  )}
                  {selectedKanjiPools.size > 0 && (
                    <button
                      onClick={() => queueManualQuiz(
                        { ids: selectedKanjiPoolWordIds },
                        selectedKanjiPoolWordIds.length,
                        _t.selectedKanjiPools,
                      )}
                      style={{
                        padding: '6px 12px',
                        borderRadius: 999,
                        border: '1px solid color-mix(in srgb, var(--accent) 55%, var(--border))',
                        background: 'color-mix(in srgb, var(--accent) 14%, var(--surface-soft))',
                        color: 'var(--accent-strong)',
                        cursor: 'pointer',
                        fontSize: '0.8rem',
                        fontWeight: 700,
                      }}
                    >
                      {_t.practiceSelected(selectedKanjiPools.size)}
                    </button>
                  )}
                  <button
                    onClick={() => queueManualQuiz(
                      { ids: visibleKanjiWordIds },
                      visibleKanjiWordIds.length,
                      _t.visibleKanjiPools,
                    )}
                    style={{
                      padding: '6px 12px',
                      borderRadius: 999,
                      border: '1px solid color-mix(in srgb, var(--accent) 55%, var(--border))',
                      background: 'color-mix(in srgb, var(--accent) 14%, var(--surface-soft))',
                      color: 'var(--accent-strong)',
                      cursor: 'pointer',
                      fontSize: '0.8rem',
                      fontWeight: 700,
                    }}
                  >
                    {_t.practiceVisiblePools}
                  </button>
                </div>
              </div>
              <div style={{ fontSize: '0.78rem', color: 'var(--text-muted)' }}>
                {_t.kanjiHint}
              </div>
              <div style={{
                display: 'flex', flexWrap: 'wrap', gap: 10,
              }}>
              {pagedKanjiGroups.length === 0 && (
                <div style={{ padding: '8px 2px', color: 'var(--text-muted)', fontSize: '0.84rem' }}>
                  {_t.noKanjiMatch}
                </div>
              )}
              {pagedKanjiGroups.map(([kanji, ws]) => {
                const tone = getKanjiGroupStyle(getKanjiGroupJlpt(ws))
                const isSelected = selectedKanjiPools.has(kanji)
                return (
                <div
                  key={kanji}
                  onClick={(event) => {
                    if (event.metaKey || event.ctrlKey) {
                      if (isSelected && selectedKanjiPoolWordIds.length > 0) {
                        queueManualQuiz(
                          { ids: selectedKanjiPoolWordIds },
                          selectedKanjiPoolWordIds.length,
                          _t.selectedKanjiPools,
                        )
                        return
                      }
                    }
                    setSelectedKanjiPools((prev) => {
                      const next = new Set(prev)
                      if (next.has(kanji)) next.delete(kanji)
                      else next.add(kanji)
                      return next
                    })
                  }}
                  onKeyDown={(event) => {
                    if (event.key === 'Enter' || event.key === ' ') {
                      event.preventDefault()
                      setSelectedKanjiPools((prev) => {
                        const next = new Set(prev)
                        if (next.has(kanji)) next.delete(kanji)
                        else next.add(kanji)
                        return next
                      })
                    }
                  }}
                  role="button"
                  tabIndex={0}
                  aria-pressed={isSelected}
                  title={_t.clickToSelectPool}
                  style={{
                  position: 'relative', overflow: 'hidden',
                  border: `1px solid ${isSelected ? 'var(--accent)' : tone.border}`, borderRadius: 10, padding: '12px 12px 10px 16px',
                  minWidth: 120, display: 'flex', flexDirection: 'column', gap: 4,
                  cursor: 'pointer',
                  background: isSelected ? 'color-mix(in srgb, var(--accent) 14%, var(--surface))' : tone.background,
                  boxShadow: isSelected ? '0 0 0 1px color-mix(in srgb, var(--accent) 35%, transparent), 0 10px 28px rgba(15, 23, 42, 0.22)' : tone.glow,
                }}>
                  <div style={{ position: 'absolute', left: 0, top: 0, bottom: 0, width: 4, background: tone.accent, opacity: isSelected ? 1 : 0.92 }} />
                  <div style={{ position: 'absolute', left: 0, right: 0, top: 0, height: 3, background: tone.accent, opacity: isSelected ? 1 : 0.72 }} />
                  <div style={{ display: 'flex', alignItems: 'baseline', gap: 6 }}>
                    <span style={{ fontSize: '1.6rem', fontWeight: 700, fontFamily: '"Noto Sans JP", sans-serif', lineHeight: 1 }}>{kanji}</span>
                    <span style={{ fontSize: '0.7rem', color: isSelected ? 'var(--accent-strong)' : tone.badgeColor, background: isSelected ? 'color-mix(in srgb, var(--accent) 14%, transparent)' : tone.badgeBg, padding: '2px 6px', borderRadius: 999 }}>{_t.words(ws.length)}</span>
                  </div>
                  <div style={{ display: 'flex', flexWrap: 'wrap', gap: 3 }}>
                    {ws.slice(0, 6).map(w => (
                      <span key={w.id} style={{ fontSize: '0.78rem', color: 'var(--text-muted)', fontFamily: '"Noto Sans JP", sans-serif' }}>{w.word}</span>
                    ))}
                    {ws.length > 6 && <span style={{ fontSize: '0.72rem', color: 'var(--text-muted)' }}>+{ws.length - 6}</span>}
                  </div>
                </div>
              )})}
              </div>
            </div>
          )}
        </div>
      )}

      {/* Bulk action bar — luôn hiển thị */}
      <div
        className="flex flex-wrap items-center gap-3 px-4 py-3 mb-3 rounded"
        style={{ background: 'linear-gradient(180deg, var(--surface-soft) 0%, var(--surface) 100%)', border: `1px solid ${selectedInView.length > 0 ? 'var(--accent)' : 'var(--border)'}`, borderRadius: 16, boxShadow: 'var(--shadow-card)' }}
      >
        <span className="text-sm" style={{ color: selectedInView.length > 0 ? 'var(--accent)' : 'var(--text-muted)' }}>
          {selectedInView.length > 0 ? _t.wordsSelected(selectedInView.length) : _t.noWordsSelected}
        </span>
        <button
          onClick={() => { onDeleteBulk(selectedInView); setSelected(new Set()) }}
          disabled={selectedInView.length === 0}
          className="text-sm px-2 py-0.5 rounded"
          style={{ background: selectedInView.length > 0 ? 'var(--wrong)' : 'var(--border)', color: selectedInView.length > 0 ? '#fff' : 'var(--text-muted)', cursor: selectedInView.length > 0 ? 'pointer' : 'not-allowed' }}
        >
          {_t.deleteBulk}
        </button>
        <button
          onClick={async () => {
            if (selectedInView.length === 0) return
            const ok = window.confirm(
              _t.resetSelectedConfirm(selectedInView.length),
            )
            if (!ok) return
            await onBulkResetProgress(selectedInView)
            setSelected(new Set())
          }}
          disabled={selectedInView.length === 0}
          className="text-sm px-2 py-0.5 rounded"
          style={{ background: selectedInView.length > 0 ? 'rgba(245,158,11,0.15)' : 'var(--border)', border: '1px solid rgba(245,158,11,0.35)', color: selectedInView.length > 0 ? '#f59e0b' : 'var(--text-muted)', cursor: selectedInView.length > 0 ? 'pointer' : 'not-allowed' }}
        >
          {_t.resetSelectedProgress}
        </button>
        <button
          onClick={async () => {
            if (filteredIds.length === 0) return
            const ok = window.confirm(
              _t.resetFilteredConfirm(filteredIds.length),
            )
            if (!ok) return
            await onBulkResetProgress(filteredIds)
            setSelected(new Set())
          }}
          disabled={filteredIds.length === 0}
          className="text-sm px-2 py-0.5 rounded"
          style={{ background: filteredIds.length > 0 ? 'rgba(251,113,133,0.15)' : 'var(--border)', border: '1px solid rgba(251,113,133,0.35)', color: filteredIds.length > 0 ? '#fb7185' : 'var(--text-muted)', cursor: filteredIds.length > 0 ? 'pointer' : 'not-allowed' }}
        >
          {_t.resetFilteredProgress}
        </button>
        <button
          onClick={exportSelected}
          disabled={selectedInView.length === 0}
          className="text-sm px-2 py-0.5 rounded"
          style={{ background: 'var(--border)', color: selectedInView.length > 0 ? 'var(--text)' : 'var(--text-muted)', cursor: selectedInView.length > 0 ? 'pointer' : 'not-allowed' }}
        >
          Export CSV
        </button>
        <button
          onClick={() => {
            const newest = words.toSorted((a, b) => b.createdAt - a.createdAt).slice(0, 20)
            queueManualQuiz({ ids: newest.map(w => w.id) }, newest.length, _t.newestWords)
          }}
          className="text-sm px-2 py-0.5 rounded"
          style={{ background: 'var(--surface)', border: '1px solid var(--border)', color: 'var(--text)', cursor: 'pointer' }}
        >
          {_t.studyNewest}
        </button>
        {(() => {
          const groupAcc: Record<string, { c: number; t: number }> = {}
          for (const w of words) {
            const g = w.tags?.group; if (!g) continue
            if (!groupAcc[g]) groupAcc[g] = { c: 0, t: 0 }
            groupAcc[g].c += w.stats?.correctCount ?? 0
            groupAcc[g].t += (w.stats?.correctCount ?? 0) + (w.stats?.wrongCount ?? 0)
          }
          const weakIds = words.filter(w => {
            const g = w.tags?.group; if (!g) return false
            const s = groupAcc[g]; return s.t > 0 && s.c / s.t < 0.6
          }).map(w => w.id)
          if (weakIds.length === 0) return null
          return (
            <button
              onClick={() => queueManualQuiz({ ids: weakIds }, weakIds.length, _t.weakGroups)}
              className="text-sm px-2 py-0.5 rounded"
              style={{ background: 'rgba(248,113,113,0.12)', border: '1px solid rgba(248,113,113,0.3)', color: '#f87171', cursor: 'pointer', fontWeight: 600 }}
            >
              {_t.studyWeakGroups}
            </button>
          )
        })()}
        <>
            <button
              onClick={async () => {
                queueManualQuiz({ ids: selectedInView }, selectedInView.length, _t.selectedWords)
              }}
              disabled={selectedInView.length === 0}
              className="text-sm px-2 py-0.5 rounded"
              style={{ background: selectedInView.length > 0 ? 'var(--accent)' : 'var(--border)', color: selectedInView.length > 0 ? '#000' : 'var(--text-muted)', cursor: selectedInView.length > 0 ? 'pointer' : 'not-allowed', fontWeight: 600 }}
            >
              {_t.studySelected}
            </button>
            <button
              onClick={() => setSelected(new Set())}
              disabled={selectedInView.length === 0}
              className="ml-auto text-xs"
              style={{
                padding: '4px 10px',
                borderRadius: 999,
                border: selectedInView.length > 0
                  ? '1px solid color-mix(in srgb, var(--accent) 45%, var(--border))'
                  : '1px solid var(--border)',
                background: selectedInView.length > 0
                  ? 'color-mix(in srgb, var(--accent) 16%, var(--surface))'
                  : 'var(--surface-soft)',
                color: selectedInView.length > 0 ? 'var(--accent)' : 'var(--text-muted)',
                cursor: selectedInView.length > 0 ? 'pointer' : 'not-allowed',
                fontWeight: 700,
              }}
            >
              {_t.clearSelection}
            </button>
          </>
      </div>

      {/* Multi-select quick tag bar */}
      <div className="flex flex-wrap items-center gap-2 px-4 py-3 mb-4 rounded"
        style={{ background: 'color-mix(in srgb, var(--accent) 8%, var(--surface-soft))', border: '1px solid color-mix(in srgb, var(--accent) 24%, var(--border))', borderRadius: 16, boxShadow: 'var(--shadow-card)', fontSize: '0.82rem', opacity: selectedInView.length > 0 ? 1 : 0.72 }}>
          <span style={{ color: 'var(--accent)', fontWeight: 600, flexShrink: 0 }}>{_t.quickTagUpdate}</span>

          {/* JLPT quick set */}
          <div style={{ display: 'flex', gap: 6, alignItems: 'center', flexWrap: 'wrap' }}>
            <span style={{ color: 'var(--text-muted)', marginRight: 2 }}>JLPT:</span>
            <input
              type="text"
              list="word-list-jlpt-list"
              value={bulkJlpt}
              onChange={(event) => setBulkJlpt(event.target.value)}
              placeholder={_t.enterJlptTag}
              disabled={selectedInView.length === 0}
              style={{
                padding: '4px 8px',
                borderRadius: 6,
                fontSize: '0.78rem',
                minWidth: 130,
                border: '1px solid var(--border)',
                background: 'var(--surface)',
                color: 'var(--text)',
              }}
            />
            <button
              onClick={() => {
                const nextJlpt = normalizeJlptLabel(bulkJlpt)
                if (!nextJlpt) return
                const idSet = new Set(selectedInView)
                words.filter(w => idSet.has(w.id)).forEach(w => onUpdate({ ...w, tags: { ...w.tags, jlpt: nextJlpt } }))
                setBulkJlpt('')
              }}
              disabled={selectedInView.length === 0 || !bulkJlpt.trim()}
              style={{
                padding: '2px 8px',
                borderRadius: 6,
                fontSize: '0.78rem',
                fontWeight: 700,
                cursor: selectedInView.length === 0 || !bulkJlpt.trim() ? 'not-allowed' : 'pointer',
                background: selectedInView.length === 0 || !bulkJlpt.trim() ? 'var(--border)' : 'var(--accent)',
                color: selectedInView.length === 0 || !bulkJlpt.trim() ? 'var(--text-muted)' : '#000',
                border: 'none',
              }}
            >
              {_t.apply}
            </button>
            <button onClick={() => {
              const idSet = new Set(selectedInView)
              words.filter(w => idSet.has(w.id)).forEach(w => onUpdate({ ...w, tags: { ...w.tags, jlpt: undefined } }))
            }}
              disabled={selectedInView.length === 0}
              style={{ padding: '1px 6px', borderRadius: 4, fontSize: '0.78rem', cursor: 'pointer', color: 'var(--text-muted)', border: '1px dashed var(--border)', background: 'transparent' }}>
              —
            </button>
            <datalist id="word-list-jlpt-list">
              {STANDARD_JLPT_LEVELS.map(level => <option key={level} value={level} />)}
            </datalist>
          </div>

          {/* Group quick set */}
          <div style={{ display: 'flex', gap: 6, alignItems: 'center', flexWrap: 'wrap' }}>
            <span style={{ color: 'var(--text-muted)', marginRight: 2 }}>{wordListExtraT.groupLabel}</span>
            <input
              type="text"
              list="word-list-group-list"
              value={bulkGroup}
              onChange={(event) => setBulkGroup(event.target.value)}
              placeholder={wordListExtraT.groupPlaceholder}
              disabled={selectedInView.length === 0}
              style={{
                padding: '4px 8px',
                borderRadius: 6,
                fontSize: '0.78rem',
                minWidth: 150,
                border: '1px solid var(--border)',
                background: 'var(--surface)',
                color: 'var(--text)',
              }}
            />
            <button
              onClick={() => assignGroupToSelected(bulkGroup)}
              disabled={selectedInView.length === 0 || !bulkGroup.trim()}
              style={{
                padding: '2px 8px',
                borderRadius: 6,
                fontSize: '0.78rem',
                fontWeight: 700,
                cursor: selectedInView.length === 0 || !bulkGroup.trim() ? 'not-allowed' : 'pointer',
                background: selectedInView.length === 0 || !bulkGroup.trim() ? 'var(--border)' : 'color-mix(in srgb, #7c3aed 85%, var(--accent))',
                color: selectedInView.length === 0 || !bulkGroup.trim() ? 'var(--text-muted)' : '#fff',
                border: 'none',
              }}
            >
              Gắn nhóm
            </button>
            <button
              onClick={() => assignGroupToSelected(undefined)}
              disabled={selectedInView.length === 0}
              style={{ padding: '1px 6px', borderRadius: 4, fontSize: '0.78rem', cursor: selectedInView.length > 0 ? 'pointer' : 'not-allowed', color: 'var(--text-muted)', border: '1px dashed var(--border)', background: 'transparent' }}
            >
              Bỏ nhóm
            </button>
            <datalist id="word-list-group-list">
              {groups.map(group => <option key={group} value={group} />)}
            </datalist>
          </div>

          {/* PoS quick set */}
          <div style={{ display: 'flex', gap: 3, alignItems: 'center', flexWrap: 'wrap' }}>
            <span style={{ color: 'var(--text-muted)', marginRight: 2 }}>{_t.posLabel}</span>
            {POS_LIST.map(pos => {
              const ps = POS_STYLE[pos] ?? { bg: '#37474f', color: '#eceff1' }
              return (
                <button key={pos} onClick={() => {
                  const idSet = new Set(selectedInView)
                  words.filter(w => idSet.has(w.id)).forEach(w => onUpdate({ ...w, tags: { ...w.tags, partOfSpeech: pos } }))
                }}
                  disabled={selectedInView.length === 0}
                  style={{ padding: '1px 6px', borderRadius: 4, fontSize: '0.78rem', fontWeight: 600, cursor: 'pointer', background: ps.bg, color: ps.color, border: 'none' }}>
                  {getPosLabel(pos, lang)}
                </button>
              )
            })}
            <button onClick={() => {
              const idSet = new Set(selectedInView)
              words.filter(w => idSet.has(w.id)).forEach(w => onUpdate({ ...w, tags: { ...w.tags, partOfSpeech: undefined } }))
            }}
              disabled={selectedInView.length === 0}
              style={{ padding: '1px 6px', borderRadius: 4, fontSize: '0.78rem', cursor: 'pointer', color: 'var(--text-muted)', border: '1px dashed var(--border)', background: 'transparent' }}>
              —
            </button>
          </div>
        </div>

      {/* Hint banner: Ctrl+Click to open editor */}
      {!showKanjiGroups && filtered.length > 0 && (
        <div style={{
          display: 'flex',
          alignItems: 'center',
          gap: 8,
          padding: '6px 12px',
          margin: '4px 0',
          borderRadius: 8,
          background: 'color-mix(in srgb, var(--accent) 6%, transparent)',
          border: '1px dashed color-mix(in srgb, var(--accent) 30%, var(--border))',
          fontSize: 11.5,
          color: 'var(--text-muted)',
        }}>
          <svg width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth={2.2} strokeLinecap="round" strokeLinejoin="round" style={{ color: 'var(--accent)', flexShrink: 0 }}>
            <circle cx="12" cy="12" r="10" />
            <line x1="12" y1="16" x2="12" y2="12" />
            <line x1="12" y1="8" x2="12.01" y2="8" />
          </svg>
          <span>{_t.ctrlClickHint}</span>
        </div>
      )}

      {showKanjiGroups && kanjiGroups.length > 0 ? null : filtered.length === 0 ? (
        <div className="text-center py-16" style={{ color: 'var(--text-muted)' }}>
          {words.length === 0
            ? _t.emptyNoWords
            : _t.emptyNoMatch}
        </div>
      ) : viewMode === 'list' ? (

        /* ---- List view ---- */
        <div
          className="overflow-x-auto rounded"
          onMouseDown={(event) => beginDragSelection(event, pagedIds)}
          onKeyDown={() => {}}
          role="grid"
          tabIndex={-1}
          style={{ border: '1px solid var(--border)', borderRadius: 14, background: 'var(--surface)', boxShadow: 'var(--shadow-card)' }}
        >
          <table className="w-full text-sm border-collapse" style={{ minWidth: 768, tableLayout: 'fixed' }}>
            <colgroup>
              <col style={{ width: LIBRARY_LIST_COLUMN_WIDTHS.select }} />
              <col style={{ width: LIBRARY_LIST_COLUMN_WIDTHS.word }} />
              <col style={{ width: LIBRARY_LIST_COLUMN_WIDTHS.meaning }} />
              <col style={{ width: LIBRARY_LIST_COLUMN_WIDTHS.pos }} />
              <col style={{ width: LIBRARY_LIST_COLUMN_WIDTHS.level }} />
              <col style={{ width: LIBRARY_LIST_COLUMN_WIDTHS.group }} />
              <col style={{ width: LIBRARY_LIST_COLUMN_WIDTHS.nextReview }} />
              <col style={{ width: LIBRARY_LIST_COLUMN_WIDTHS.flag }} />
            </colgroup>
            <thead>
              <tr style={{ borderBottom: '1px solid var(--border)' }}>
                <th style={{ width: LIBRARY_LIST_COLUMN_WIDTHS.select, minWidth: LIBRARY_LIST_COLUMN_WIDTHS.select, maxWidth: LIBRARY_LIST_COLUMN_WIDTHS.select, padding: '10px 0 10px 12px' }}>
                  <input type="checkbox" checked={allSelected} onChange={toggleAll} />
                </th>
                <Th col="word" label={sort.col === 'createdAt' && sort.dir === 'asc' ? 'THỨ TỰ THÊM' : sort.col === 'word' ? _t.colWord : 'MỚI HỌC XONG'} sortCol={sort.col === 'lastReviewedAt' || sort.col === 'createdAt' || sort.col === 'word' ? 'word' : sort.col} sortDir={sort.dir} onToggle={toggleWordSort} width={LIBRARY_LIST_COLUMN_WIDTHS.word} />
                <th className="px-3 py-2 text-left text-xs font-semibold" style={{ ...fixedHeaderCellStyle, width: LIBRARY_LIST_COLUMN_WIDTHS.meaning, minWidth: LIBRARY_LIST_COLUMN_WIDTHS.meaning, maxWidth: LIBRARY_LIST_COLUMN_WIDTHS.meaning, color: 'var(--text-muted)' }}>{_t.colMeaning}</th>
                <Th col="word" label={_t.colPos} sortCol={sort.col} sortDir={sort.dir} onToggle={() => {}} onOpenFilter={(event) => openHeaderFilter('pos', event)} filterActive={posFilter.size > 0} activeColor="var(--correct)" width={LIBRARY_LIST_COLUMN_WIDTHS.pos} />
                <Th col="jlpt" label={_t.colLevel} sortCol={sort.col} sortDir={sort.dir} onToggle={toggleSort} onOpenFilter={(event) => openHeaderFilter('jlpt', event)} filterActive={jlptFilter.size > 0} activeColor="var(--accent)" width={LIBRARY_LIST_COLUMN_WIDTHS.level} />
                <Th col="group" label={_t.groups} sortCol={sort.col} sortDir={sort.dir} onToggle={toggleSort} onOpenFilter={(event) => openHeaderFilter('group', event)} filterActive={groupFilter !== null} activeColor="var(--accent-strong)" width={LIBRARY_LIST_COLUMN_WIDTHS.group} />
                <Th col="nextReviewAt" label={sort.col === 'unlearned' ? 'CHƯA HỌC' : sort.col === 'nextReviewAt' && sort.dir === 'desc' ? 'ÔN XA NHẤT' : _t.colNextReview} sortCol={sort.col === 'unlearned' ? 'nextReviewAt' : sort.col} sortDir={sort.dir} onToggle={toggleReviewSort} width={LIBRARY_LIST_COLUMN_WIDTHS.nextReview} />
                <th style={{ width: LIBRARY_LIST_COLUMN_WIDTHS.flag, minWidth: LIBRARY_LIST_COLUMN_WIDTHS.flag, maxWidth: LIBRARY_LIST_COLUMN_WIDTHS.flag }} />
              </tr>
            </thead>
            <tbody>
              {paged.map(w => {
                const js = getJlptStyle(w.tags?.jlpt)
                const isSelected = selected.has(w.id)
                const stage = resolveMemoryStage(w, settings)
                const stageDot = STAGE_DOT[stage] ?? '#94a3b8'
                return (
                  <tr
                    key={w.id}
                    ref={(node) => registerItemRef(w.id, node)}
                    onClick={(e) => handleItemClick(w, e)}
                    title={_t.clickToOpen}
                    style={{
                      borderBottom: '1px solid var(--border)',
                      background: isSelected ? 'color-mix(in srgb, var(--accent) 8%, var(--surface))' : undefined,
                      cursor: 'pointer',
                    }}
                    onMouseEnter={e => { if (!isSelected) (e.currentTarget as HTMLElement).style.background = 'var(--row-hover)' }}
                    onMouseLeave={e => { if (!isSelected) (e.currentTarget as HTMLElement).style.background = '' }}
                  >
                    {/* Checkbox */}
                    <td style={{ padding: '8px 0 8px 12px', verticalAlign: 'middle' }}>
                      <input type="checkbox" checked={isSelected} onChange={() => {}} onClick={(e) => handleCheckboxSelection(w.id, isSelected, e)} />
                    </td>

                    {/* Word + reading */}
                    <td style={{ padding: '8px 10px', verticalAlign: 'middle', width: LIBRARY_LIST_COLUMN_WIDTHS.word, maxWidth: LIBRARY_LIST_COLUMN_WIDTHS.word, overflow: 'hidden' }}>
                      <div style={{ display: 'flex', alignItems: 'center', gap: 8 }}>
                        <span style={{ width: 8, height: 8, borderRadius: '50%', background: stageDot, flexShrink: 0 }} title={stage} />
                        <div style={{ minWidth: 0 }}>
                          <div style={{ fontSize: '1.15rem', fontWeight: 700, lineHeight: 1.2, cursor: 'pointer', overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}
                            onClick={e => { e.stopPropagation(); speak(w.word, settings, sourceLang) }}
                            onKeyDown={e => { if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); e.stopPropagation(); speak(w.word, settings, sourceLang) } }}
                            role="button"
                            tabIndex={0}
                            aria-label={_t.clickToPlay}
                            title={_t.clickToPlay}>
                            {w.word}
                          </div>
                          {w.reading && (
                            <div style={{ fontSize: '0.72rem', color: '#6bb7c4', fontWeight: 500, letterSpacing: '0.02em', marginTop: 1, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>
                              {w.reading}
                            </div>
                          )}
                        </div>
                      </div>
                    </td>

                    {/* Definition */}
                    <td style={{ padding: '8px 10px', width: LIBRARY_LIST_COLUMN_WIDTHS.meaning, maxWidth: LIBRARY_LIST_COLUMN_WIDTHS.meaning, verticalAlign: 'middle', overflow: 'hidden' }}
                      onClick={e => { e.stopPropagation(); setEditingDef({ id: w.id, value: w.definition }) }}
                      onKeyDown={e => { if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); e.stopPropagation(); setEditingDef({ id: w.id, value: w.definition }) } }}
                      role="button"
                      tabIndex={0}>
                      {editingDef?.id === w.id ? (
                        <input autoFocus value={editingDef.value}
                          onChange={e => setEditingDef({ id: w.id, value: e.target.value })}
                          onBlur={() => saveDef(w, editingDef.value)}
                          onKeyDown={e => { if (e.key === 'Enter') saveDef(w, editingDef.value); if (e.key === 'Escape') setEditingDef(null) }}
                          onClick={e => e.stopPropagation()}
                          style={{ width: '100%', fontSize: 12 }} />
                      ) : (
                        <div style={{ fontSize: '0.82rem', color: 'var(--text)', fontStyle: 'italic', overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap', cursor: 'text' }} title={w.definition}>
                          {w.definition || '—'}
                        </div>
                      )}
                    </td>

                    {/* POS badge */}
                    <td style={{ padding: '8px 10px', width: LIBRARY_LIST_COLUMN_WIDTHS.pos, maxWidth: LIBRARY_LIST_COLUMN_WIDTHS.pos, verticalAlign: 'middle', overflow: 'hidden' }}>
                      {(() => {
                        const ps = getPosStyle(w.tags?.partOfSpeech)
                        const hasPos = !!w.tags?.partOfSpeech
                        return (
                          <span onClick={e => openPosPicker(e, w)}
                            onKeyDown={e => { if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); openPosPicker(e as unknown as ReactMouseEvent<HTMLSpanElement>, w) } }}
                            role="button" tabIndex={0}
                            style={{
                            display: 'inline-block', maxWidth: '100%', overflow: 'hidden', textOverflow: 'ellipsis', padding: '3px 10px', borderRadius: 999, fontSize: '0.72rem', fontWeight: 600, cursor: 'pointer', whiteSpace: 'nowrap',
                            background: hasPos ? ps.bg : 'transparent', color: hasPos ? ps.color : 'var(--text-muted)',
                            border: hasPos ? 'none' : '1px dashed var(--border)',
                          }}>
                            {w.tags?.partOfSpeech ? getPosLabel(w.tags.partOfSpeech, lang) : '+'}
                          </span>
                        )
                      })()}
                    </td>

                    {/* Level badge */}
                    <td style={{ padding: '8px 10px', width: LIBRARY_LIST_COLUMN_WIDTHS.level, maxWidth: LIBRARY_LIST_COLUMN_WIDTHS.level, verticalAlign: 'middle', overflow: 'hidden' }}>
                      <span onClick={e => openJlptPicker(e, w)}
                        onKeyDown={e => { if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); openJlptPicker(e as unknown as ReactMouseEvent<HTMLSpanElement>, w) } }}
                        role="button" tabIndex={0}
                        style={{
                        padding: '2px 8px', borderRadius: 4, fontSize: '0.72rem', fontWeight: 600, cursor: 'pointer',
                        background: `color-mix(in srgb, ${js.border} 18%, transparent)`,
                        color: js.border,
                        border: `1px solid color-mix(in srgb, ${js.border} 35%, transparent)`,
                      }}>
                        {w.tags?.jlpt ? getJlptDisplayLabel(w.tags.jlpt, lang) : '—'}
                      </span>
                    </td>

                    {/* Group */}
                    <td style={{ padding: '8px 10px', width: LIBRARY_LIST_COLUMN_WIDTHS.group, maxWidth: LIBRARY_LIST_COLUMN_WIDTHS.group, verticalAlign: 'middle', overflow: 'hidden' }}>
                      {w.tags?.group ? (
                        <span style={{ display: 'inline-block', maxWidth: '100%', overflow: 'hidden', textOverflow: 'ellipsis', padding: '3px 9px', borderRadius: 999, fontSize: '0.72rem', fontWeight: 700, background: 'color-mix(in srgb, #7c3aed 14%, var(--surface))', color: '#a78bfa', border: '1px solid color-mix(in srgb, #7c3aed 28%, var(--border))', whiteSpace: 'nowrap' }} title={w.tags.group}>
                          {w.tags.group}
                        </span>
                      ) : (
                        <span style={{ fontSize: '0.72rem', color: 'var(--text-muted)' }}>—</span>
                      )}
                    </td>

                    {/* Next review (relative) */}
                    <td style={{ padding: '8px 10px', width: LIBRARY_LIST_COLUMN_WIDTHS.nextReview, maxWidth: LIBRARY_LIST_COLUMN_WIDTHS.nextReview, verticalAlign: 'middle', overflow: 'hidden' }}>
                      <span style={{ display: 'inline-block', maxWidth: '100%', overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap', fontSize: '0.78rem', color: isDue(w) ? '#e8a735' : 'var(--text-muted)', fontWeight: isDue(w) ? 600 : 400 }}>
                        {fmtNextReviewRelative(w.stats?.nextReviewAt ?? 0, lang)}
                      </span>
                    </td>

                    {/* Flag */}
                    <td style={{ padding: '8px 8px 8px 0', width: LIBRARY_LIST_COLUMN_WIDTHS.flag, maxWidth: LIBRARY_LIST_COLUMN_WIDTHS.flag, verticalAlign: 'middle', textAlign: 'center' }}>
                      <button onClick={(e) => { e.stopPropagation(); toggleFlagFromLibrary(w) }} style={{
                        border: 'none', background: 'transparent', cursor: 'pointer', fontSize: 14, padding: 2,
                        opacity: w.stats?.isFlagged ? 1 : 0.3, filter: w.stats?.isFlagged ? 'none' : 'grayscale(1)',
                      }}>🚩</button>
                    </td>
                  </tr>
                )
              })}
            </tbody>
          </table>
        </div>

      ) : (

        /* ---- Icon view ---- */
        <div style={{ display: 'flex', flexWrap: 'wrap', gap: 12 }} onMouseDown={(event) => beginDragSelection(event, pagedIds)} onKeyDown={() => {}} role="grid" tabIndex={-1}>
          {paged.map(w => {
            const jlptKey = normalizeJlptLabel(w.tags?.jlpt) ?? ''
            const js = getJlptStyle(jlptKey)
            const isSelected = selected.has(w.id)
            return (
              <div
                key={w.id}
                ref={(node) => registerItemRef(w.id, node)}
                onClick={(e) => handleItemClick(w, e)}
                onKeyDown={(e) => { if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); handleItemClick(w, e as unknown as ReactMouseEvent<HTMLDivElement>) } }}
                role="button"
                tabIndex={0}
                title={_t.clickToEdit}
                style={{
                  width: 150,
                  minHeight: 110,
                  borderRadius: 10,
                  border: `2px solid ${isSelected ? 'var(--accent)' : (js ? js.border : 'var(--border)')}`,
                  background: isSelected ? 'rgba(79,195,247,0.08)' : 'var(--surface)',
                  padding: '10px 12px',
                  cursor: 'pointer',
                  display: 'flex',
                  flexDirection: 'column',
                  gap: 4,
                  position: 'relative',
                  transition: 'border-color 0.15s, transform 0.1s',
                  boxShadow: js ? `0 0 0 1px ${js.border}22` : undefined,
                }}
                onMouseEnter={e => { (e.currentTarget as HTMLElement).style.transform = 'translateY(-2px)' }}
                onMouseLeave={e => { (e.currentTarget as HTMLElement).style.transform = '' }}
              >
                {/* Checkbox top-left */}
                <input
                  type="checkbox"
                  checked={isSelected}
                  onChange={() => {}}
                  onClick={e => handleCheckboxSelection(w.id, isSelected, e)}
                  style={{ position: 'absolute', top: 7, left: 8, cursor: 'pointer', width: 13, height: 13 }}
                />

                {/* JLPT badge top-right */}
                <span
                  onClick={e => openJlptPicker(e, w)}
                  onKeyDown={e => { if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); e.stopPropagation(); openJlptPicker(e as unknown as ReactMouseEvent<HTMLSpanElement>, w) } }}
                  role="button"
                  tabIndex={0}
                  aria-label={_t.clickToChooseLevel}
                  title={_t.clickToChooseLevel}
                  style={{
                    position: 'absolute', top: 7, right: 8,
                    fontSize: 9, fontWeight: 700, padding: '1px 5px',
                    borderRadius: 3, cursor: 'pointer',
                    background: js ? js.bg : 'var(--border)',
                    color: js ? js.color : 'var(--text-muted)',
                  }}
                >
                  {w.tags?.jlpt ? getJlptDisplayLabel(w.tags.jlpt, lang) : '+'}
                </span>

                <button
                  onClick={(e) => { e.stopPropagation(); toggleFlagFromLibrary(w) }}
                  title={_t.flagForStudy}
                  style={{
                    position: 'absolute', top: 28, right: 8,
                    fontSize: 9, fontWeight: 700, padding: '1px 5px',
                    borderRadius: 3, cursor: 'pointer',
                    border: `1px solid ${w.stats?.isFlagged ? '#f59e0b' : 'var(--border)'}`,
                    background: w.stats?.isFlagged ? 'rgba(245,158,11,0.16)' : 'transparent',
                    color: w.stats?.isFlagged ? '#f59e0b' : 'var(--text-muted)',
                  }}
                >
                  {w.stats?.isFlagged ? 'UNFLAG' : 'FLAG'}
                </button>

                {/* Word */}
                <div style={{ fontSize: 20, fontWeight: 700, color: 'var(--text)', lineHeight: 1.2, paddingLeft: 18, paddingRight: 28 }}>
                  {w.word}
                </div>

                {/* Reading */}
                {w.reading && (
                  <div style={{ fontSize: 11, color: 'var(--text-muted)' }}>{w.reading}</div>
                )}

                {/* Definition */}
                {editingDef?.id === w.id ? (
                  <input
                    autoFocus
                    value={editingDef.value}
                    onChange={e => setEditingDef({ id: w.id, value: e.target.value })}
                    onBlur={() => saveDef(w, editingDef.value)}
                    onKeyDown={e => { if (e.key === 'Enter') saveDef(w, editingDef.value); if (e.key === 'Escape') setEditingDef(null) }}
                    onClick={e => e.stopPropagation()}
                    style={{ fontSize: 12, width: '100%', flex: 1, marginTop: 2 }}
                  />
                ) : (
                  <div
                    onClick={e => { e.stopPropagation(); setEditingDef({ id: w.id, value: w.definition }) }}
                    onKeyDown={e => { if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); e.stopPropagation(); setEditingDef({ id: w.id, value: w.definition }) } }}
                    role="button"
                    tabIndex={0}
                    style={{
                      fontSize: 12, color: 'var(--text)', marginTop: 2,
                      display: '-webkit-box', WebkitLineClamp: 2,
                      WebkitBoxOrient: 'vertical', overflow: 'hidden',
                      flex: 1, cursor: 'text',
                    }}
                  >
                    {w.definition || '—'}
                  </div>
                )}

                {/* Loại từ */}
                {(() => {
                  const ps = getPosStyle(w.tags?.partOfSpeech)
                  const hasPos = !!w.tags?.partOfSpeech
                  return (
                    <div onClick={e => openPosPicker(e, w)} onKeyDown={e => { if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); openPosPicker(e as unknown as ReactMouseEvent<HTMLDivElement>, w) } }} role="button" tabIndex={0} style={{ marginTop: 4, cursor: 'pointer' }}>
                      <span style={hasPos
                        ? { fontSize: 9, fontWeight: 600, padding: '1px 5px', borderRadius: 3, background: ps.bg, color: ps.color }
                        : { fontSize: 9, color: 'var(--text-muted)', border: '1px dashed var(--border)', padding: '1px 5px', borderRadius: 3 }
                      }>
                        {w.tags?.partOfSpeech ? getPosLabel(w.tags.partOfSpeech, lang) : '+'}
                      </span>
                    </div>
                  )
                })()}
              </div>
            )
          })}
        </div>
      )}

      {/* Pagination */}
      {(!showKanjiGroups || kanjiGroups.length === 0) && totalPages > 1 && (
        <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'center', gap: 8, marginTop: 16, paddingBottom: 8 }}>
          <button onClick={() => setPage(1)} disabled={page === 1}
            style={{ padding: '4px 10px', borderRadius: 5, border: '1px solid var(--border)', background: 'transparent', color: page === 1 ? 'var(--text-muted)' : 'var(--text)', cursor: page === 1 ? 'default' : 'pointer' }}>«</button>
          <button onClick={() => setPage(p => Math.max(1, p - 1))} disabled={page === 1}
            style={{ padding: '4px 10px', borderRadius: 5, border: '1px solid var(--border)', background: 'transparent', color: page === 1 ? 'var(--text-muted)' : 'var(--text)', cursor: page === 1 ? 'default' : 'pointer' }}>‹</button>
          {Array.from({ length: totalPages }, (_, i) => i + 1)
            .filter(p => p === 1 || p === totalPages || Math.abs(p - page) <= 2)
            .reduce<(number | '...')[]>((acc, p, i, arr) => {
              if (i > 0 && p - (arr[i - 1] as number) > 1) acc.push('...')
              acc.push(p); return acc
            }, [])
            .map((p, i) => p === '...'
              // react-doctor-disable-next-line react-doctor/no-array-index-as-key
              ? <span key={`ellipsis-${page}-${i}`} style={{ color: 'var(--text-muted)', fontSize: '0.85rem' }}>…</span>
              : <button key={p} onClick={() => setPage(p as number)}
                  style={{ padding: '4px 10px', borderRadius: 5, border: '1px solid var(--border)', cursor: 'pointer', fontWeight: page === p ? 700 : 400, background: page === p ? 'var(--accent)' : 'transparent', color: page === p ? '#000' : 'var(--text)' }}>{p}</button>
            )}
          <button onClick={() => setPage(p => Math.min(totalPages, p + 1))} disabled={page === totalPages}
            style={{ padding: '4px 10px', borderRadius: 5, border: '1px solid var(--border)', background: 'transparent', color: page === totalPages ? 'var(--text-muted)' : 'var(--text)', cursor: page === totalPages ? 'default' : 'pointer' }}>›</button>
          <button onClick={() => setPage(totalPages)} disabled={page === totalPages}
            style={{ padding: '4px 10px', borderRadius: 5, border: '1px solid var(--border)', background: 'transparent', color: page === totalPages ? 'var(--text-muted)' : 'var(--text)', cursor: page === totalPages ? 'default' : 'pointer' }}>»</button>
          <span style={{ fontSize: '0.78rem', color: 'var(--text-muted)', marginLeft: 4 }}>{page}/{totalPages} — {(page - 1) * pageSize + 1}–{Math.min(page * pageSize, filtered.length)}</span>
        </div>
      )}

      {showKanjiGroups && kanjiTotalPages > 1 && (
        <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'center', gap: 8, marginTop: 16, paddingBottom: 8 }}>
          <button onClick={() => setKanjiPage(1)} disabled={kanjiPage === 1}
            style={{ padding: '4px 10px', borderRadius: 5, border: '1px solid var(--border)', background: 'transparent', color: kanjiPage === 1 ? 'var(--text-muted)' : 'var(--text)', cursor: kanjiPage === 1 ? 'default' : 'pointer' }}>{'<<'}</button>
          <button onClick={() => setKanjiPage((p) => Math.max(1, p - 1))} disabled={kanjiPage === 1}
            style={{ padding: '4px 10px', borderRadius: 5, border: '1px solid var(--border)', background: 'transparent', color: kanjiPage === 1 ? 'var(--text-muted)' : 'var(--text)', cursor: kanjiPage === 1 ? 'default' : 'pointer' }}>{'<'}</button>
          {Array.from({ length: kanjiTotalPages }, (_, i) => i + 1)
            .filter((p) => p === 1 || p === kanjiTotalPages || Math.abs(p - kanjiPage) <= 2)
            .reduce<(number | '...')[]>((acc, p, i, arr) => {
              if (i > 0 && p - (arr[i - 1] as number) > 1) acc.push('...')
              acc.push(p)
              return acc
            }, [])
            .map((p, i) => p === '...'
              // react-doctor-disable-next-line react-doctor/no-array-index-as-key
              ? <span key={`kanji-ellipsis-${kanjiPage}-${i}`} style={{ color: 'var(--text-muted)', fontSize: '0.85rem' }}>...</span>
              : <button key={p} onClick={() => setKanjiPage(p as number)}
                  style={{ padding: '4px 10px', borderRadius: 5, border: '1px solid var(--border)', cursor: 'pointer', fontWeight: kanjiPage === p ? 700 : 400, background: kanjiPage === p ? 'var(--accent)' : 'transparent', color: kanjiPage === p ? '#000' : 'var(--text)' }}>{p}</button>
            )}
          <button onClick={() => setKanjiPage((p) => Math.min(kanjiTotalPages, p + 1))} disabled={kanjiPage === kanjiTotalPages}
            style={{ padding: '4px 10px', borderRadius: 5, border: '1px solid var(--border)', background: 'transparent', color: kanjiPage === kanjiTotalPages ? 'var(--text-muted)' : 'var(--text)', cursor: kanjiPage === kanjiTotalPages ? 'default' : 'pointer' }}>{'>'}</button>
          <button onClick={() => setKanjiPage(kanjiTotalPages)} disabled={kanjiPage === kanjiTotalPages}
            style={{ padding: '4px 10px', borderRadius: 5, border: '1px solid var(--border)', background: 'transparent', color: kanjiPage === kanjiTotalPages ? 'var(--text-muted)' : 'var(--text)', cursor: kanjiPage === kanjiTotalPages ? 'default' : 'pointer' }}>{'>>'}</button>
          <span style={{ fontSize: '0.78rem', color: 'var(--text-muted)', marginLeft: 4 }}>{kanjiPage}/{kanjiTotalPages} - {(kanjiPage - 1) * pageSize + 1}-{Math.min(kanjiPage * pageSize, filteredKanjiGroups.length)}</span>
        </div>
      )}

      </div>

      {dragRect && (
        <div
          style={{
            position: 'fixed',
            left: dragRect.left,
            top: dragRect.top,
            width: dragRect.width,
            height: dragRect.height,
            pointerEvents: 'none',
            background: 'color-mix(in srgb, var(--accent) 14%, transparent)',
            border: '1px solid color-mix(in srgb, var(--accent) 55%, var(--border))',
            borderRadius: 6,
            zIndex: 30,
          }}
        />
      )}

      {pendingQuizLaunch && (
        <>
          <div
            onClick={() => setPendingQuizLaunch(null)}
            onKeyDown={(e) => { if (e.key === 'Escape') setPendingQuizLaunch(null) }}
            role="button"
            tabIndex={-1}
            aria-label={wordListExtraT.closeOverlay}
            style={{ position: 'fixed', inset: 0, background: 'rgba(2, 6, 23, 0.55)', zIndex: 40 }}
          />
          <div
            style={{
              position: 'fixed',
              left: '50%',
              top: '50%',
              transform: 'translate(-50%, -50%)',
              width: 360,
              maxWidth: 'calc(100vw - 32px)',
              padding: 18,
              borderRadius: 18,
              border: '1px solid var(--border)',
              background: 'var(--surface)',
              boxShadow: '0 24px 60px rgba(0,0,0,0.45)',
              zIndex: 41,
              display: 'flex',
              flexDirection: 'column',
              gap: 14,
            }}
          >
            <div>
              <div style={{ fontSize: '1rem', fontWeight: 800, color: 'var(--text)' }}>
                {_t.startManualQuiz}
              </div>
              <div style={{ marginTop: 4, fontSize: '0.84rem', color: 'var(--text-muted)' }}>
                {pendingQuizLaunch.title} • {_t.availableWords(pendingQuizLaunch.poolSize)}
              </div>
            </div>

            <div style={{ fontSize: '0.82rem', fontWeight: 700, color: 'var(--text-muted)', textTransform: 'uppercase', letterSpacing: '0.05em' }}>
              {_t.howManyQuestions}
            </div>

            <div style={{ display: 'flex', alignItems: 'center', gap: 10 }}>
              <input
                type="number"
                min={1}
                max={pendingQuizLaunch.poolSize}
                value={manualQuizCount}
                onChange={(event) => setManualQuizCount(Number(event.target.value))}
                style={{
                  width: 120,
                  padding: '8px 10px',
                  borderRadius: 10,
                  border: '1px solid var(--border)',
                  background: 'var(--surface-soft)',
                  color: 'var(--text)',
                  fontWeight: 700,
                }}
              />
              <div style={{ fontSize: '0.82rem', color: 'var(--text-muted)' }}>
                {_t.maxQuestions(pendingQuizLaunch.poolSize)}
              </div>
            </div>

            <div style={{ display: 'flex', gap: 10, justifyContent: 'flex-end' }}>
              <button
                onClick={() => setPendingQuizLaunch(null)}
                style={{
                  padding: '8px 14px',
                  borderRadius: 10,
                  border: '1px solid var(--border)',
                  background: 'transparent',
                  color: 'var(--text-muted)',
                  fontWeight: 700,
                  cursor: 'pointer',
                }}
              >
                {getT(lang).common.cancel}
              </button>
              <button
                onClick={() => void startManualQuiz()}
                style={{
                  padding: '8px 14px',
                  borderRadius: 10,
                  border: 'none',
                  background: 'var(--accent)',
                  color: '#000',
                  fontWeight: 800,
                  cursor: 'pointer',
                }}
              >
                {_t.startQuiz}
              </button>
            </div>
          </div>
        </>
      )}

      {/* Header tag filter overlay */}
      {headerFilterPopover && (
        <>
          <div
            style={{ position: 'fixed', inset: 0, zIndex: 48 }}
            onClick={() => setHeaderFilterPopover(null)}
            onKeyDown={(e) => { if (e.key === 'Escape') setHeaderFilterPopover(null) }}
            role="button"
            tabIndex={-1}
            aria-label={wordListExtraT.closeOverlay}
          />
          <div
            style={{
              position: 'fixed', zIndex: 49,
              top: headerFilterPopover.y, left: headerFilterPopover.x,
              background: 'var(--surface)', border: '1px solid var(--border)',
              borderRadius: 10, padding: 10, display: 'flex', flexDirection: 'column', gap: 6,
              boxShadow: '0 10px 30px rgba(0,0,0,0.45)', minWidth: 170,
            }}
          >
            <div style={{ fontSize: '0.72rem', fontWeight: 800, color: 'var(--text-muted)', letterSpacing: '0.06em', textTransform: 'uppercase' }}>
              {headerFilterPopover.kind === 'jlpt' ? _t.colLevel : headerFilterPopover.kind === 'pos' ? _t.colPos : _t.groups}
            </div>
            {headerFilterPopover.kind === 'jlpt' ? (
              <>
                {jlptOptions.map((lvl) => {
                  const active = jlptFilter.has(lvl)
                  const s = getJlptStyle(lvl)
                  return (
                    <button
                      key={lvl}
                      onClick={() => toggleJlpt(lvl)}
                      style={{
                        display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 10,
                        padding: '6px 9px', borderRadius: 7, cursor: 'pointer', fontSize: '0.78rem', fontWeight: 700,
                        minHeight: 33, boxSizing: 'border-box',
                        background: active ? s.bg : `color-mix(in srgb, ${s.border} 14%, transparent)`,
                        color: active ? s.color : s.border,
                        border: `1px solid ${active ? s.border : `color-mix(in srgb, ${s.border} 42%, var(--border))`}`,
                      }}
                    >
                      <span style={{ display: 'inline-flex', alignItems: 'center', gap: 5, minWidth: 0 }}>
                        <span aria-hidden="true" style={{ width: 10, flexShrink: 0, visibility: active ? 'visible' : 'hidden' }}>✓</span>
                        <span>{getJlptDisplayLabel(lvl, lang)}</span>
                      </span>
                      <span style={{ opacity: 0.72, fontVariantNumeric: 'tabular-nums' }}>{jlptCounts.get(lvl) ?? 0}</span>
                    </button>
                  )
                })}
                {jlptFilter.size > 0 && (
                  <button
                    onClick={() => setJlptFilter(new Set())}
                    style={{ padding: '5px 9px', borderRadius: 7, cursor: 'pointer', fontSize: '0.76rem', color: 'var(--text-muted)', border: '1px dashed var(--border)', background: 'transparent', minHeight: 33, boxSizing: 'border-box' }}
                  >
                    {_t.clear}
                  </button>
                )}
              </>
            ) : headerFilterPopover.kind === 'pos' ? (
              <>
                {POS_LIST.map((pos) => {
                  const active = posFilter.has(pos)
                  const s = getPosStyle(pos)
                  return (
                    <button
                      key={pos}
                      onClick={() => togglePos(pos)}
                      style={{
                        display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 10,
                        padding: '6px 9px', borderRadius: 7, cursor: 'pointer', fontSize: '0.78rem', fontWeight: 700,
                        minHeight: 33, boxSizing: 'border-box',
                        background: active ? s.bg : `color-mix(in srgb, ${s.bg} 12%, transparent)`, color: active ? s.color : 'var(--text)',
                        border: `1px solid ${active ? s.bg : `color-mix(in srgb, ${s.bg} 32%, var(--border))`}`,
                      }}
                    >
                      <span style={{ display: 'inline-flex', alignItems: 'center', gap: 5, minWidth: 0 }}>
                        <span aria-hidden="true" style={{ width: 10, flexShrink: 0, visibility: active ? 'visible' : 'hidden' }}>✓</span>
                        <span>{getPosLabel(pos, lang)}</span>
                      </span>
                      <span style={{ opacity: 0.72, fontVariantNumeric: 'tabular-nums' }}>{posCounts.get(pos) ?? 0}</span>
                    </button>
                  )
                })}
                {posFilter.size > 0 && (
                  <button
                    onClick={() => setPosFilter(new Set())}
                    style={{ padding: '5px 9px', borderRadius: 7, cursor: 'pointer', fontSize: '0.76rem', color: 'var(--text-muted)', border: '1px dashed var(--border)', background: 'transparent', minHeight: 33, boxSizing: 'border-box' }}
                  >
                    {_t.clear}
                  </button>
                )}
              </>
            ) : (
              <>
                <button
                  onClick={() => setGroupFilter(null)}
                  style={{
                    display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 10,
                    padding: '6px 9px', borderRadius: 7, cursor: 'pointer', fontSize: '0.78rem', fontWeight: 700,
                    background: groupFilter === null ? 'color-mix(in srgb, var(--accent) 14%, var(--surface))' : 'transparent',
                    color: groupFilter === null ? 'var(--accent)' : 'var(--text)',
                    border: `1px solid ${groupFilter === null ? 'var(--accent)' : 'var(--border)'}`,
                  }}
                >
                  <span>{_t.allGroups}</span>
                  <span style={{ opacity: 0.72 }}>{words.length}</span>
                </button>
                {ungroupedCount > 0 && (
                  <button
                    onClick={() => setGroupFilter(groupFilter === UNGROUPED_GROUP_FILTER ? null : UNGROUPED_GROUP_FILTER)}
                    style={{
                      display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 10,
                      padding: '6px 9px', borderRadius: 7, cursor: 'pointer', fontSize: '0.78rem', fontWeight: 700,
                      background: groupFilter === UNGROUPED_GROUP_FILTER ? 'color-mix(in srgb, #94a3b8 18%, var(--surface))' : 'transparent',
                      color: groupFilter === UNGROUPED_GROUP_FILTER ? '#cbd5e1' : 'var(--text)',
                      border: `1px solid ${groupFilter === UNGROUPED_GROUP_FILTER ? 'color-mix(in srgb, #94a3b8 60%, var(--border))' : 'var(--border)'}`,
                    }}
                  >
                    <span>{groupFilter === UNGROUPED_GROUP_FILTER ? '✓ ' : ''}{_t.ungrouped}</span>
                    <span style={{ opacity: 0.72 }}>{ungroupedCount}</span>
                  </button>
                )}
                {groups.map((group) => {
                  const active = groupFilter === group
                  return (
                    <button
                      key={group}
                      onClick={() => setGroupFilter(active ? null : group)}
                      style={{
                        display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 10,
                        padding: '6px 9px', borderRadius: 7, cursor: 'pointer', fontSize: '0.78rem', fontWeight: 700,
                        background: active ? 'color-mix(in srgb, #7c3aed 16%, var(--surface))' : 'transparent',
                        color: active ? '#a78bfa' : 'var(--text)',
                        border: `1px solid ${active ? 'color-mix(in srgb, #7c3aed 60%, var(--border))' : 'var(--border)'}`,
                      }}
                    >
                      <span>{active ? '✓ ' : ''}{group}</span>
                      <span style={{ opacity: 0.72 }}>{groupCounts.get(group) ?? 0}</span>
                    </button>
                  )
                })}
              </>
            )}
          </div>
        </>
      )}

      {/* JLPT fixed picker overlay */}
      {editingJlpt && (
        <>
          <div
            style={{ position: 'fixed', inset: 0, zIndex: 49 }}
            onClick={() => setEditingJlpt(null)}
            onKeyDown={(e) => { if (e.key === 'Escape') setEditingJlpt(null) }}
            role="button"
            tabIndex={-1}
            aria-label={wordListExtraT.closeOverlay}
          />
          <div
            style={{
              position: 'fixed', zIndex: 50,
              top: editingJlpt.y, left: editingJlpt.x,
              background: 'var(--surface)', border: '1px solid var(--border)',
              borderRadius: 6, padding: 6, display: 'flex', flexDirection: 'column', gap: 3,
              boxShadow: '0 4px 16px rgba(0,0,0,0.5)', minWidth: 80,
            }}
          >
            {JLPT_LEVELS.map(lvl => {
              const ls = JLPT_STYLE[lvl]
              const w = words.find(x => x.id === editingJlpt.id)
              return (
                <button key={lvl}
                  onClick={() => w && setJlpt(w, lvl)}
                  style={{
                    background: w?.tags.jlpt === lvl ? ls.bg : 'transparent',
                    color: w?.tags.jlpt === lvl ? ls.color : 'var(--text)',
                    border: `1px solid ${ls.border}`, borderRadius: 4,
                    padding: '3px 10px', cursor: 'pointer', fontSize: 11, fontWeight: 700,
                  }}
                >{getJlptDisplayLabel(lvl, lang)}</button>
              )
            })}
            <button
              onClick={() => { const w = words.find(x => x.id === editingJlpt.id); if (w) setJlpt(w, '') }}
              style={{ background: 'transparent', color: 'var(--text-muted)', border: '1px dashed var(--border)', borderRadius: 4, padding: '3px 10px', cursor: 'pointer', fontSize: 11 }}
            >{_t.clear}</button>
          </div>
        </>
      )}

      {/* POS fixed picker overlay */}
      {editingPos && (
        <>
          <div
            style={{ position: 'fixed', inset: 0, zIndex: 49 }}
            onClick={() => setEditingPos(null)}
            onKeyDown={(e) => { if (e.key === 'Escape') setEditingPos(null) }}
            role="button"
            tabIndex={-1}
            aria-label={wordListExtraT.closeOverlay}
          />
          <div
            style={{
              position: 'fixed', zIndex: 50,
              top: editingPos.y, left: editingPos.x,
              background: 'var(--surface)', border: '1px solid var(--border)',
              borderRadius: 6, padding: 6, display: 'flex', flexDirection: 'column', gap: 3,
              boxShadow: '0 4px 16px rgba(0,0,0,0.5)', minWidth: 110,
            }}
          >
            {POS_LIST.map(pos => {
              const ps = getPosStyle(pos)
              const w = words.find(x => x.id === editingPos.id)
              return (
                <button key={pos} onClick={() => w && setPos(w, pos)}
                  style={{
                    background: w?.tags.partOfSpeech === pos ? ps.bg : 'transparent',
                    color: w?.tags.partOfSpeech === pos ? ps.color : 'var(--text)',
                    border: `1px solid ${ps.bg}`, borderRadius: 4,
                    padding: '3px 10px', cursor: 'pointer', fontSize: 11, fontWeight: 600,
                    textAlign: 'left',
                  }}
                >{getPosLabel(pos, lang)}</button>
              )
            })}
            <button
              onClick={() => { const w = words.find(x => x.id === editingPos.id); if (w) setPos(w, '') }}
              style={{ background: 'transparent', color: 'var(--text-muted)', border: '1px dashed var(--border)', borderRadius: 4, padding: '3px 10px', cursor: 'pointer', fontSize: 11 }}
            >{_t.clear}</button>
          </div>
        </>
      )}
    </div>
  )
}

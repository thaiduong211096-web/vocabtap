import { useState, useEffect, useCallback, useMemo, useRef } from 'react'
import { Word, Settings, DEFAULT_SETTINGS, type LanguageCode } from '../shared/types'
import type { AppLang } from '../shared/i18n'
import { buildPoolFromLegacyFilter, buildQuizPool, hasQuizSelection, type LegacyQuizFilter, type QuizRequest } from '../shared/quizPool'
import { hydrateWordStats } from '../shared/wordStats'
import { flushWordProgressPatchesToWords, getWords, saveWordProgressPatches, updateSettings } from '../shared/storage'
import { INTERNAL_V2_INTEGRITY_LOG_KEY } from '../shared/integrityLog'
import { recordDailyAttempt, recordDailyQuizSession } from '../shared/dailyStats'
import { getJlptDisplayLabel, getPosLabel, resolveAppLanguage, setDocumentLanguage } from '../shared/i18n'
import { getT } from '../shared/locales'
import { speakText } from '../shared/tts'
import { getReviewUrl, hasReviewUrl, openExternalUrl } from '../shared/links'
import { getEngagementState, markReviewPromptShown, shouldShowReviewPrompt, updateEngagementState } from '../shared/engagement'
import {
  INTERNAL_V2_QUIZ_CONFIG_KEY,
  resolveHiddenInternalV2QuizConfig,
  validateHiddenInternalV2Mode,
  type HiddenInternalV2Diagnostics,
} from '../core/quiz/controllers/hiddenInternalV2Mode'
import {
  buildIntegrityLogSummary,
  detectIntegrityWarnings,
  summarizeV1Stats,
  type IntegrityAnswerLogEntry,
  type IntegrityLogSummary,
} from '../core/quiz/diagnostics/integrity'
import {
  applyAutoQuizAnswer,
  buildAutoQuizSession,
  buildRoundScheduleFromPersistentPool,
  getAutoQuizLearningLabel,
  getNextSchedulerPoolAfterAnswer,
  migrateWordsForScheduler,
  recalculateSchedulerPoolForWord,
  type AutoQuizSessionItem,
  type ReviewQuizMode,
  type PersistentActivePoolState,
  type SchedulerMode,
} from '../shared/rotatingScheduler'

// ---- Types ----

type Phase = 'loading' | 'empty' | 'question' | 'revealed' | 'done'
type QuizMode = 'jp-vn' | 'vn-jp' | 'mixed' | 'free-writing'
type DirectionQuizMode = 'jp-vn' | 'vn-jp'
type Lang = AppLang
type WordProgressSyncMessage =
  | { type: 'UPDATE_WORD_PROGRESS'; wordId: string; stats: Word['stats'] }
  | { type: 'FLUSH_WORD_PROGRESS_SYNC' }

interface SessionItem {
  word: Word
  choices: string[]
  mode?: DirectionQuizMode
  autoQuizItem?: AutoQuizSessionItem
  learningLabel?: ReturnType<typeof getAutoQuizLearningLabel>
}

interface SessionReviewItem {
  key: string
  word: string
  reading?: string
  meaning: string
  correct: boolean
}

// ---- Helpers ----

function shuffle<T>(arr: T[]): T[] {
  const a = [...arr]
  for (let i = a.length - 1; i > 0; i--) {
    const j = Math.floor(Math.random() * (i + 1))
    ;[a[i], a[j]] = [a[j], a[i]]
  }
  return a
}

function pickMixedDirection(): DirectionQuizMode {
  return Math.random() < 0.5 ? 'jp-vn' : 'vn-jp'
}

function resolveItemMode(mode: QuizMode, itemMode?: DirectionQuizMode): QuizMode {
  return mode === 'mixed' ? (itemMode ?? 'jp-vn') : mode
}

function buildChoices(word: Word, allWords: Word[], mode: QuizMode): string[] {
  if (mode === 'free-writing') return []
  const directionMode = resolveItemMode(mode)
  const correct = directionMode === 'jp-vn' ? word.definition : word.word
  const pool = allWords.filter(w => w.id !== word.id).map(w => directionMode === 'jp-vn' ? w.definition : w.word).filter(v => v && v !== correct)
  return shuffle([correct, ...shuffle(pool).slice(0, 3)])
}

function buildWordIndexById(words: Word[]): Map<string, number> {
  const indexById = new Map<string, number>()
  words.forEach((word, index) => indexById.set(word.id, index))
  return indexById
}

function sendWordProgressSyncMessage(message: WordProgressSyncMessage): void {
  chrome.runtime.sendMessage(message).catch((error) => {
    console.error('[QuizCard] Failed to send word progress sync message', error)
  })
}

const FAST_RESPONSE_MS = 3000
const MEDIUM_RESPONSE_MS = 6000
type TimingBucket = 'fast' | 'medium' | 'slow'
type ReviewOutcomeValue = 'correct' | 'wrong' | 'skip'
type ReviewOverrideDirection = 'wrong-to-correct' | 'correct-to-wrong'

type PendingReview = {
  word: Word
  quality: number
  responseTimeMs: number
  correct: boolean
  rawCorrect: boolean
  rawOutcome: ReviewOutcomeValue
  finalOutcome: ReviewOutcomeValue
  wasOverridden: boolean
  overrideDirection?: ReviewOverrideDirection
  submittedAnswer: string
  overrideStatus: 'none' | ReviewOverrideDirection
  quizMode: QuizMode
  autoQuizItem?: AutoQuizSessionItem
  autoQuizResult?: ReviewOutcomeValue
}

function clamp(value: number, min: number, max: number): number {
  return Math.min(max, Math.max(min, value))
}

function getSpeedBucket(responseTimeMs: number, avgResponseTimeMs: number, historyCount: number): TimingBucket {
  if (historyCount >= 3 && avgResponseTimeMs > 0) {
    if (responseTimeMs <= avgResponseTimeMs * 0.8) return 'fast'
    if (responseTimeMs <= avgResponseTimeMs * 1.35) return 'medium'
    return 'slow'
  }

  if (responseTimeMs <= FAST_RESPONSE_MS) return 'fast'
  if (responseTimeMs <= MEDIUM_RESPONSE_MS) return 'medium'
  return 'slow'
}

function getSpeedThresholds(avgResponseTimeMs: number, historyCount: number) {
  if (historyCount >= 3 && avgResponseTimeMs > 0) {
    return {
      fastMaxMs: Math.round(avgResponseTimeMs * 0.8),
      mediumMaxMs: Math.round(avgResponseTimeMs * 1.35),
      adaptive: true,
    }
  }

  return {
    fastMaxMs: FAST_RESPONSE_MS,
    mediumMaxMs: MEDIUM_RESPONSE_MS,
    adaptive: false,
  }
}

function hexToRgb(hex: string) {
  const normalized = hex.replace('#', '')
  const safe = normalized.length === 3
    ? normalized.split('').map((char) => `${char}${char}`).join('')
    : normalized
  const value = parseInt(safe, 16)
  return {
    r: (value >> 16) & 255,
    g: (value >> 8) & 255,
    b: value & 255,
  }
}

function mixHexColor(from: string, to: string, ratio: number) {
  const start = hexToRgb(from)
  const end = hexToRgb(to)
  const t = clamp(ratio, 0, 1)
  const blend = (a: number, b: number) => Math.round(a + (b - a) * t)
  return `rgb(${blend(start.r, end.r)}, ${blend(start.g, end.g)}, ${blend(start.b, end.b)})`
}

function formatSecondsLabel(ms: number): string {
  const seconds = ms / 1000
  return seconds >= 10 || Number.isInteger(seconds)
    ? `${seconds.toFixed(0)}s`
    : `${seconds.toFixed(1)}s`
}

function getTimerVisualState(elapsedMs: number, fastMaxMs: number, mediumMaxMs: number) {
  const green = '#22c55e'
  const yellow = '#facc15'
  const orange = '#f97316'
  const red = '#ef4444'

  if (elapsedMs <= fastMaxMs) {
    const ratio = fastMaxMs > 0 ? elapsedMs / fastMaxMs : 0
    const accent = mixHexColor(green, yellow, ratio)
    return { accent, glow: accent, bucket: 'fast' as TimingBucket }
  }

  if (elapsedMs <= mediumMaxMs) {
    const ratio = mediumMaxMs > fastMaxMs ? (elapsedMs - fastMaxMs) / (mediumMaxMs - fastMaxMs) : 1
    const accent = mixHexColor(yellow, orange, ratio)
    return { accent, glow: accent, bucket: 'medium' as TimingBucket }
  }

  const slowdownWindowMs = Math.max(2500, Math.round(mediumMaxMs * 0.75))
  const ratio = (elapsedMs - mediumMaxMs) / slowdownWindowMs
  const accent = mixHexColor(orange, red, ratio)
  return { accent, glow: accent, bucket: 'slow' as TimingBucket }
}

function deriveReviewOutcome(rawCorrect: boolean, finalCorrect: boolean, autoQuizResult?: ReviewOutcomeValue): Pick<PendingReview, 'rawOutcome' | 'finalOutcome' | 'wasOverridden' | 'overrideDirection' | 'overrideStatus'> {
  const rawOutcome: ReviewOutcomeValue = rawCorrect ? 'correct' : 'wrong'
  const finalOutcome: ReviewOutcomeValue = autoQuizResult ?? (finalCorrect ? 'correct' : 'wrong')
  const overrideDirection: ReviewOverrideDirection | undefined = rawOutcome === 'wrong' && finalOutcome === 'correct'
    ? 'wrong-to-correct'
    : rawOutcome === 'correct' && finalOutcome === 'wrong'
      ? 'correct-to-wrong'
      : undefined
  return {
    rawOutcome,
    finalOutcome,
    wasOverridden: Boolean(overrideDirection),
    overrideDirection,
    overrideStatus: overrideDirection ?? 'none',
  }
}

function applyRawAnswerAudit(word: Word, pending: Pick<PendingReview, 'rawOutcome' | 'finalOutcome' | 'wasOverridden' | 'overrideDirection'>, recordedAt = Date.now()): Word {
  const stats = hydrateWordStats(word)
  const rawAnswerHistory = Array.isArray(stats.rawAnswerHistory) ? stats.rawAnswerHistory : []
  const nextStats: Word['stats'] = {
    ...stats,
    rawWrongCount: (stats.rawWrongCount ?? 0) + (pending.rawOutcome === 'wrong' ? 1 : 0),
    overriddenWrongToCorrectCount: (stats.overriddenWrongToCorrectCount ?? 0) + (pending.overrideDirection === 'wrong-to-correct' ? 1 : 0),
    rawAnswerHistory: [
      ...rawAnswerHistory,
      {
        at: recordedAt,
        rawOutcome: pending.rawOutcome,
        finalOutcome: pending.finalOutcome,
        wasOverridden: pending.wasOverridden,
        overrideDirection: pending.overrideDirection,
      },
    ].slice(-50),
  }
  return { ...word, stats: nextStats }
}

function applyReviewOutcome(
  word: Word,
  correct: boolean,
  responseTimeMs: number,
  quizMode: QuizMode,
  settings: Settings,
  forceRelearnOnWrong = false,
): Word {
  const now = Date.now()
  const stats = hydrateWordStats(word)
  const streakRequired = Math.max(1, settings.masteryStreakRequired || 3)
  const prevStreak = stats.correctStreak ?? 0
  if (correct) {
    stats.repetitions += 1
    stats.correctCount += 1
    const nextStreak = prevStreak + 1
    stats.correctStreak = nextStreak
    if (prevStreak < streakRequired && nextStreak >= streakRequired) {
      stats.learnedCycles = (stats.learnedCycles ?? 0) + 1
    }
  } else {
    stats.repetitions = 0
    stats.wrongCount += 1
    stats.correctStreak = 0
  }
  stats.lastResponseTimeMs = responseTimeMs
  stats.avgResponseTimeMs = stats.avgResponseTimeMs && stats.avgResponseTimeMs > 0
    ? Math.round((stats.avgResponseTimeMs * 0.7) + (responseTimeMs * 0.3))
    : responseTimeMs
  stats.lastReviewedAt = now
  stats.recentHistory = [...stats.recentHistory, correct].slice(-settings.masteryRecentCount)
  Object.assign(
    stats,
    getNextSchedulerPoolAfterAnswer(
      { ...word, stats },
      correct,
      settings,
      now,
      responseTimeMs,
      quizMode as ReviewQuizMode,
    ),
  )
  // Phase 4 (BUG-3 + BUG-7): autoLearn / MỚI badge parity.
  //
  // The auto-quiz path (applyAutoQuizAnswer in rotatingScheduler) advances
  // autoLearnType / autoLearnProgress on every answer. Before Phase 4 the
  // manual review path left these fields alone, so a word answered
  // correctly through manual review kept its MỚI badge forever even after
  // the SRS scheduler had moved it well past `learningPool`.
  //
  // We only mirror the BADGE fields here — schedulerPool, nextReviewAt,
  // recentReviewStreak etc. are deliberately NOT touched, because manual
  // review uses the standard SRS path (getNextSchedulerPoolAfterAnswer
  // above) and auto-quiz uses a tighter follow-up path; mixing the two
  // would regress either behaviour.
  if (!correct) {
    stats.autoLearnType = 'relearn'
    stats.autoLearnProgress = 0
    stats.autoLearnTarget = 3
    stats.autoLearnStartedAt = stats.autoLearnStartedAt || now
  } else if (stats.autoLearnType === 'new') {
    const nextProgress = (stats.autoLearnProgress ?? 0) + 1
    if (nextProgress >= 5) {
      stats.autoLearnType = undefined
      stats.autoLearnProgress = 0
      stats.autoLearnTarget = undefined
    } else {
      stats.autoLearnProgress = nextProgress
    }
  } else if (stats.autoLearnType === 'relearn') {
    const nextProgress = (stats.autoLearnProgress ?? 0) + 1
    if (nextProgress >= 3) {
      stats.autoLearnType = undefined
      stats.autoLearnProgress = 0
      stats.autoLearnTarget = undefined
    } else {
      stats.autoLearnProgress = nextProgress
    }
  }
  if (!correct && forceRelearnOnWrong) {
    Object.assign(stats, {
      schedulerPool: 'relearnPool',
      consecutiveCorrect: 0,
      recentReviewStreak: 0,
      needsNearReview: false,
      nearReviewChecksRemaining: 0,
      recentReviewRtHistory: [],
      lastPoolTransitionAt: now,
      nextReviewAt: now + 24 * 60 * 60 * 1000,
    })
  }

  return { ...word, stats }
}

function speak(text: string, settings: Settings, sourceLangHint?: LanguageCode) {
  void speakText(text, { volumePercent: settings.pronunciationVolume ?? DEFAULT_SETTINGS.pronunciationVolume, lang: settings.pronunciationLanguage, sourceLangHint, rate: 0.9 })
}

function speakAsync(text: string, settings: Settings, sourceLangHint?: LanguageCode): Promise<void> {
  return speakText(text, { volumePercent: settings.pronunciationVolume ?? DEFAULT_SETTINGS.pronunciationVolume, lang: settings.pronunciationLanguage, sourceLangHint, rate: 0.9, timeoutMs: 5000 })
}

function normalizeJP(s: string): string {
  // Trim, lowercase, fold half/full-width katakana → hiragana so 'タベル' and
  // 'たべる' compare equal. Also collapses internal whitespace.
  return s.trim().toLowerCase()
    .replace(/[\u30A1-\u30F6]/g, c => String.fromCharCode(c.charCodeAt(0) - 0x60))
    .replace(/\s+/g, ' ')
}

function normalizeLatin(s: string): string {
  // Trim, lowercase, strip diacritics (NFD + combining marks) and collapse
  // whitespace. Used for matching Latin/Vietnamese definitions where the
  // learner may type with or without diacritics.
  return s.trim().toLowerCase()
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .replace(/\s+/g, ' ')
}

function levenshtein(a: string, b: string): number {
  if (a === b) return 0
  if (!a) return b.length
  if (!b) return a.length
  // Keep the shorter string as the inner loop to save memory.
  if (a.length > b.length) { const t = a; a = b; b = t }
  const m = a.length
  let prev: number[] = new Array(m + 1)
  let curr: number[] = new Array(m + 1)
  for (let i = 0; i <= m; i++) prev[i] = i
  for (let j = 1; j <= b.length; j++) {
    curr[0] = j
    for (let i = 1; i <= m; i++) {
      const cost = a[i - 1] === b[j - 1] ? 0 : 1
      curr[i] = Math.min(curr[i - 1] + 1, prev[i] + 1, prev[i - 1] + cost)
    }
    const tmp = prev; prev = curr; curr = tmp
  }
  return prev[m]
}

// Quizlet-like typo tolerance. Very short answers (≤3) require exact match
// because a single typo would change the meaning entirely; longer answers
// accept up to ~25% character difference.
function maxTypoFor(len: number): number {
  if (len <= 3) return 0
  if (len <= 6) return 1
  if (len <= 12) return 2
  return 3
}

// Split a definition string on common alternative-answer separators so a
// vocabulary entry like "học, học tập / nghiên cứu" accepts any of the
// three terms.
function splitAlternatives(s: string): string[] {
  return s.split(/[,;/、；]/).flatMap(x => {
    const t = x.trim()
    return t ? [t] : []
  })
}

type TypedVerdict = {
  status: 'correct' | 'almost' | 'wrong'
  matched?: string
  expected: string[]
}

function checkTypedAnswer(input: string, word: Word, mode: QuizMode): TypedVerdict {
  const jpAccepted: string[] = []
  const latinAccepted: string[] = []
  if (mode === 'jp-vn') {
    if (word.definition) for (const alt of splitAlternatives(word.definition)) latinAccepted.push(alt)
  } else if (mode === 'vn-jp') {
    if (word.word) jpAccepted.push(word.word)
    if (word.reading && word.reading !== word.word) jpAccepted.push(word.reading)
  } else {
    // free-writing: accept any canonical form
    if (word.reading) jpAccepted.push(word.reading)
    if (word.word && word.word !== word.reading) jpAccepted.push(word.word)
    if (word.definition) for (const alt of splitAlternatives(word.definition)) latinAccepted.push(alt)
  }
  const expected = [...jpAccepted, ...latinAccepted]
  const trimmed = input.trim()
  if (!trimmed) return { status: 'wrong', expected }

  const jpInput = normalizeJP(trimmed)
  const latinInput = normalizeLatin(trimmed)

  let bestDist = Infinity
  let bestMatch: string | undefined
  let bestLen = 0
  for (const acc of jpAccepted) {
    const a = normalizeJP(acc)
    const d = levenshtein(a, jpInput)
    if (d < bestDist) { bestDist = d; bestMatch = acc; bestLen = a.length }
  }
  for (const acc of latinAccepted) {
    const a = normalizeLatin(acc)
    const d = levenshtein(a, latinInput)
    if (d < bestDist) { bestDist = d; bestMatch = acc; bestLen = a.length }
  }
  if (bestDist === 0) return { status: 'correct', matched: bestMatch, expected }
  const tolerance = maxTypoFor(bestLen)
  if (bestDist <= tolerance) return { status: 'almost', matched: bestMatch, expected }
  return { status: 'wrong', expected }
}

function getWordLearnCount(word: Word, streakRequired = 3): number {
  const required = Math.max(1, streakRequired)
  if (typeof word.stats.learnedCycles === 'number' && word.stats.learnedCycles > 0) {
    return Math.max(0, word.stats.learnedCycles)
  }

  const history = word.stats.recentHistory ?? []
  let streak = 0
  let learned = 0
  for (const ok of history) {
    if (ok) {
      streak += 1
      if (streak === required) learned += 1
    } else {
      streak = 0
    }
  }
  if (learned > 0) return learned
  if ((word.stats.correctCount ?? 0) >= required) return 1
  if ((word.stats.repetitions ?? 0) >= required) return 1
  return 0
}

function isWordStudied(word: Word, streakRequired = 3): boolean {
  return getWordLearnCount(word, streakRequired) > 0
}

const ADVANCE_DELAY: Record<string, { correct: number; wrong: number }> = {
  fast:   { correct: 300,  wrong: 300  },
  normal: { correct: 1200, wrong: 2800 },
  slow:   { correct: 4000, wrong: 5000 },
}

const JLPT_COLOR: Record<string, string> = {
  N5: '#2e7d32', N4: '#1565c0', N3: '#f57f17', N2: '#e65100', N1: '#b71c1c', 'Khac': '#546e7a',
}

const POS_COLOR: Record<string, { bg: string; color: string }> = {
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

function getSchedulerPoolDisplay(word: Word, lang: Lang): string {
  const pool = word.stats.schedulerPool ?? 'newQueue'
  const labels = getT(lang).quiz.pool
  return labels[pool] ?? pool
}

function getSchedulerProgressDisplay(word: Word): string | null {
  if (word.stats.autoLearnType === 'new') {
    const current = Math.max(0, Math.min(5, word.stats.autoLearnProgress ?? word.stats.consecutiveCorrect ?? 0))
    return `${current}/3`
  }
  if (word.stats.autoLearnType === 'relearn') {
    const current = Math.max(0, Math.min(3, word.stats.autoLearnProgress ?? word.stats.consecutiveCorrect ?? 0))
    return `${current}/3`
  }

  const pool = word.stats.schedulerPool ?? 'newQueue'
  if (pool !== 'learningPool' && pool !== 'relearnPool' && pool !== 'flaggedPool') return null
  const current = Math.max(0, Math.min(3, word.stats.consecutiveCorrect ?? 0))
  return `${current}/3`
}

function buildSessionStateCounts(
  words: Word[],
  settings: Settings,
): Record<'newQueue' | 'learningPool' | 'relearnPool' | 'recentReviewPool' | 'masteredPool' | 'flaggedPool', number> {
  const counts = {
    newQueue: 0,
    learningPool: 0,
    relearnPool: 0,
    recentReviewPool: 0,
    masteredPool: 0,
    flaggedPool: 0,
  }
  for (const word of words) {
    const isFlagged = !!word.stats.isFlagged
    let pool = word.stats.schedulerPool ?? 'newQueue'
    if (isFlagged) {
      pool = 'flaggedPool'
    } else if (pool === 'flaggedPool') {
      // Legacy safety: stale pool value without actual flag should be normalized.
      pool = recalculateSchedulerPoolForWord(
        { ...word, stats: { ...word.stats, isFlagged: false } },
        settings,
      )
    }
    if (pool in counts) counts[pool as keyof typeof counts] += 1
  }
  return counts
}

const MODE_CYCLE: Record<QuizMode, QuizMode> = {
  'jp-vn': 'vn-jp',
  'vn-jp': 'mixed',
  mixed: 'jp-vn',
  'free-writing': 'jp-vn',
}
function getLang(settings: Settings): Lang {
  return resolveAppLanguage(settings)
}

function resolveSchedulerMode(request?: QuizRequest): SchedulerMode {
  if (request?.source === 'auto' && request.autoPolicy?.includeMastered) return 'deep-study'
  return 'study'
}

function buildSchedulerScopeKey(request?: QuizRequest, filter?: LegacyQuizFilter): string {
  if (request?.selection) {
    const groups = (request.selection.wordGroups ?? []).toSorted().join(',')
    const kanji = (request.selection.kanjiGroups ?? []).toSorted().join(',')
    return `selection:g=${groups}|k=${kanji}`
  }
  if (filter?.ids?.length) {
    const ids = filter.ids.toSorted().join(',')
    return `ids:${ids}`
  }
  if (filter?.group) return `group:${filter.group}`
  if (filter?.kanji) return `kanji:${filter.kanji}`
  return 'global:all'
}

function resolveTheme(theme: Settings['theme']): 'light' | 'dark' {
  if (theme === 'light' || theme === 'dark') return theme
  return window.matchMedia('(prefers-color-scheme: dark)').matches ? 'dark' : 'light'
}

function formatElapsedTime(ms: number): string {
  const totalSeconds = Math.max(0, Math.floor(ms / 1000))
  const minutes = Math.floor(totalSeconds / 60)
  const seconds = totalSeconds % 60
  return `${minutes}:${String(seconds).padStart(2, '0')}`
}

// ---- Sub-components ----

function CircularTimer({ timeLeft, maxTime, isLightTheme }: { timeLeft: number; maxTime: number; isLightTheme: boolean }) {
  const r = 9
  const circ = 2 * Math.PI * r
  const frac = maxTime > 0 ? timeLeft / maxTime : 1
  const urgent = timeLeft <= 10
  const color = urgent ? '#f87171' : timeLeft <= maxTime * 0.4 ? '#fbbf24' : '#38bdf8'
  return (
    <div style={{ display: 'flex', alignItems: 'center', gap: '0.35rem' }}>
      <svg width="2.5em" height="2.5em" viewBox="0 0 24 24">
        <circle cx="12" cy="12" r={r} fill="none" stroke={isLightTheme ? '#94a3b8' : '#1e293b'} strokeWidth="2.2" />
        <circle cx="12" cy="12" r={r} fill="none" stroke={color} strokeWidth="2.2"
          strokeDasharray={circ} strokeDashoffset={circ * (1 - frac)}
          strokeLinecap="round" transform="rotate(-90 12 12)"
          style={{ transition: 'stroke-dashoffset 0.9s linear, stroke 0.3s' }} />
      </svg>
      <span style={{ fontSize: '1rem', fontWeight: 600, color: urgent ? '#f87171' : (isLightTheme ? '#334155' : '#64748b'), fontVariantNumeric: 'tabular-nums' }}>
        {Math.floor(timeLeft / 60)}:{String(timeLeft % 60).padStart(2, '0')}
      </span>
    </div>
  )
}

function AutoCloseBar({ delay, correct }: { delay: number; correct: boolean }) {
  const ref = useRef<HTMLDivElement>(null)
  useEffect(() => {
    const el = ref.current
    if (!el) return
    el.getBoundingClientRect() // force layout
    Object.assign(el.style, { transition: `width ${delay}ms linear`, width: '0%' })
  }, [delay])
  return (
    <div style={{ height: 2, background: '#1e2d45', borderRadius: 1, overflow: 'hidden', flexShrink: 0 }}>
      <div ref={ref} style={{ height: '100%', width: '100%', borderRadius: 1, background: correct ? '#22c55e' : '#ef4444' }} />
    </div>
  )
}

interface LiveTimerBarLabels {
  questionTimer: string
  ready: string
  fast: string
  medium: string
  slow: string
  waiting: string
}

function LiveTimerBar({
  startedAt,
  running,
  lockedElapsedMs,
  speedThresholds,
  isLightTheme,
  isWaiting,
  labels,
}: {
  startedAt: number | null
  running: boolean
  lockedElapsedMs: number | null
  speedThresholds: { fastMaxMs: number; mediumMaxMs: number }
  isLightTheme: boolean
  isWaiting: boolean
  labels: LiveTimerBarLabels
}) {
  const [elapsedMs, setElapsedMs] = useState(0)

  useEffect(() => {
    if (lockedElapsedMs !== null) {
      setElapsedMs(lockedElapsedMs)
      return
    }
    if (!running || startedAt === null) {
      setElapsedMs(0)
      return
    }
    setElapsedMs(Math.max(0, Date.now() - startedAt))
    const id = window.setInterval(() => {
      setElapsedMs(Math.max(0, Date.now() - startedAt))
    }, 250)
    return () => window.clearInterval(id)
  }, [startedAt, running, lockedElapsedMs])

  const visual = getTimerVisualState(elapsedMs, FAST_RESPONSE_MS, MEDIUM_RESPONSE_MS)
  const trackMaxMs = Math.max(MEDIUM_RESPONSE_MS * 1.35, MEDIUM_RESPONSE_MS + 2500)
  const progress = clamp(elapsedMs / trackMaxMs, 0, 1)
  const text = formatElapsedTime(elapsedMs)
  const status = isWaiting
    ? labels.ready
    : visual.bucket === 'fast' ? labels.fast
    : visual.bucket === 'medium' ? labels.medium
    : labels.slow

  return (
    <div title={labels.questionTimer} style={{ marginBottom: '0.5rem', padding: '0.35rem 0.1rem 0.15rem' }}>
      <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 10, marginBottom: '0.28rem' }}>
        <div style={{ display: 'flex', alignItems: 'center', gap: 8 }}>
          <span style={{ fontSize: '1rem', fontWeight: 800, color: isLightTheme ? '#0f172a' : '#f8fafc', fontVariantNumeric: 'tabular-nums', lineHeight: 1 }}>
            {text}
          </span>
          <span
            style={{
              fontSize: '0.62rem',
              fontWeight: 800,
              color: isWaiting ? (isLightTheme ? '#64748b' : '#94a3b8') : visual.accent,
              textTransform: 'uppercase',
              letterSpacing: '0.05em',
              whiteSpace: 'nowrap',
            }}
          >
            {status}
          </span>
        </div>
        <div style={{ display: 'flex', alignItems: 'center', gap: 6, color: isLightTheme ? '#475569' : '#64748b', fontSize: '0.58rem', whiteSpace: 'nowrap' }}>
          <span>{labels.fast} {`≤ ${formatSecondsLabel(speedThresholds.fastMaxMs)}`}</span>
          <span>{labels.medium} {`≤ ${formatSecondsLabel(speedThresholds.mediumMaxMs)}`}</span>
          <span>{labels.slow} {`> ${formatSecondsLabel(speedThresholds.mediumMaxMs)}`}</span>
        </div>
      </div>
      <div style={{ position: 'relative', height: 4, borderRadius: 999, background: isLightTheme ? 'rgba(100,116,139,0.2)' : 'rgba(148,163,184,0.14)', overflow: 'hidden' }}>
        <div
          style={{
            position: 'absolute',
            inset: 0,
            width: `${progress * 100}%`,
            borderRadius: 999,
            background: isWaiting
              ? (isLightTheme ? 'rgba(100,116,139,0.35)' : 'rgba(148,163,184,0.22)')
              : 'linear-gradient(90deg, #22c55e 0%, #facc15 42%, #f97316 72%, #ef4444 100%)',
            boxShadow: isWaiting ? 'none' : `0 0 12px ${visual.glow}88`,
            transition: 'width 160ms linear, box-shadow 180ms ease',
          }}
        />
      </div>
      {isWaiting && (
        <div style={{ fontSize: '0.66rem', color: isLightTheme ? '#475569' : '#64748b', marginTop: '0.2rem' }}>
          {labels.waiting}
        </div>
      )}
    </div>
  )
}

// ---- Component ----

export default function QuizCard() {
  const [phase, setPhase]               = useState<Phase>('loading')
  const [settings, setSettings]         = useState<Settings>(DEFAULT_SETTINGS)
  const [allWords, setAllWords]         = useState<Word[]>([])
  const [session, setSession]           = useState<SessionItem[]>([])
  const [index, setIndex]               = useState(0)
  const [mode, setMode]                 = useState<QuizMode>('jp-vn')
  const [selectedChoice, setSelectedChoice] = useState<string | null>(null)
  const [isCorrect, setIsCorrect]       = useState<boolean | null>(null)
  const [verdictStatus, setVerdictStatus] = useState<'correct' | 'almost' | 'wrong' | null>(null)
  const [verdictExpected, setVerdictExpected] = useState<string[]>([])
  const [textInput, setTextInput]       = useState('')
  const [timeLeft, setTimeLeft]         = useState<number | null>(null)
  const [sessionReviewItems, setSessionReviewItems] = useState<SessionReviewItem[]>([])
  const [isSingleCol, setIsSingleCol]   = useState(() => window.innerWidth < 260 || window.innerHeight > window.innerWidth * 1.9)
  const [poolWordIds, setPoolWordIds]   = useState<string[]>([])
  const [isPoolScopedSession, setIsPoolScopedSession] = useState(false)
  const [isReviewOnceSession, setIsReviewOnceSession] = useState(false)
  const [questionTimerStartedAt, setQuestionTimerStartedAt] = useState<number | null>(null)
  const [questionTimerRunning, setQuestionTimerRunning] = useState(false)
  const [lockedAnswerElapsedMs, setLockedAnswerElapsedMs] = useState<number | null>(null)
  const [autoPronounceAfterAnswer, setAutoPronounceAfterAnswer] = useState(false)
  const [showReviewPrompt, setShowReviewPrompt] = useState(false)
  const [deckSourceLang, setDeckSourceLang] = useState<LanguageCode>('ja')
  const [hiddenV2Diagnostics, setHiddenV2Diagnostics] = useState<HiddenInternalV2Diagnostics | null>(null)
  const [integritySummary, setIntegritySummary] = useState<IntegrityLogSummary | null>(null)
  const [showHiddenV2DiagnosticsDetails, setShowHiddenV2DiagnosticsDetails] = useState(false)

  const inputRef        = useRef<HTMLInputElement>(null)
  const advanceTimer    = useRef<ReturnType<typeof setTimeout> | null>(null)
  const advanceTaskTokenRef = useRef(0)
  const questionShownAtRef = useRef<number>(0)
  const questionTimerStartedAtRef = useRef<number | null>(null)
  const hasInteractedWithQuizRef = useRef(false)
  const answerCommittedRef = useRef(false)
  const advancingRef = useRef(false)
  const allWordsRef     = useRef<Word[]>([])
  const wordIndexByIdRef = useRef<Map<string, number>>(new Map())
  const allWordsWriteBufferDetachedRef = useRef(false)
  useEffect(() => {
    allWordsRef.current = allWords
    wordIndexByIdRef.current = buildWordIndexById(allWords)
    allWordsWriteBufferDetachedRef.current = false
  }, [allWords])
  const pendingUpdateRef = useRef<PendingReview | null>(null)
  const integrityLogRef = useRef<IntegrityAnswerLogEntry[]>([])
  const quizSessionIdRef = useRef(`quiz-${Date.now()}-${Math.random().toString(36).slice(2)}`)
  const attemptCounterRef = useRef(0)
  const pendingWordProgressByIdRef = useRef<Map<string, Word>>(new Map())
  const pendingProgressPatchFlushRef = useRef<ReturnType<typeof setTimeout> | null>(null)
  // Debounced-write state for `words`.
  // Previously QuizCard wrote the entire words array to chrome.storage.local
  // on every answer/flag, then the same component's storage.onChanged listener
  // echoed the change back and re-rendered. With ~2k words that is ~600KB of
  // JSON serialization + IPC broadcast + double re-render per question.
  //
  // We now:
  //   1. Persist the answered word's progress patch atomically per-answer
  //      via flushWordsWriteNow() in the advance() commit block (Phase 1
  //      fix for BUG-1). The 350 ms patch debounce + 45 s merge timers in
  //      scheduleWordsWrite are kept as a safety net for non-answer paths
  //      (e.g. toggleFlagForCurrentWord) and as a fallback if the per-answer
  //      await ever fails.
  //   2. Stamp selfWroteWordsAtRef right before writing so our own
  //      storage.onChanged handler can skip self-echoes.
  //   3. Flush on session-done transition and on beforeunload to avoid losing
  //      stat updates if the popup closes during the debounce window.
  const selfWroteWordsAtRef     = useRef<number>(0)
  const pendingWordsFlushRef    = useRef<ReturnType<typeof setTimeout> | null>(null)
  // Window during which an incoming storage.onChanged is treated as a
  // self-echo. Must cover Chrome's IPC latency (~<500ms typical) but be short
  // enough that genuine remote updates (cloud sync, other tabs) aren't lost.
  const SELF_ECHO_WINDOW_MS = 1500
  const persistProgressPatchesImmediate = useCallback(() => {
    const pending = Array.from(pendingWordProgressByIdRef.current.values())
    pendingWordProgressByIdRef.current.clear()
    if (pending.length === 0) return Promise.resolve()
    return saveWordProgressPatches(pending)
  }, [])
  const writeWordsImmediate = useCallback(async () => {
    selfWroteWordsAtRef.current = Date.now()
    await persistProgressPatchesImmediate()
    await flushWordProgressPatchesToWords()
  }, [persistProgressPatchesImmediate])
  const scheduleWordsWrite = useCallback((nextWords: Word[], delayMs = 350) => {
    allWordsRef.current = nextWords
    if (pendingProgressPatchFlushRef.current) clearTimeout(pendingProgressPatchFlushRef.current)
    pendingProgressPatchFlushRef.current = setTimeout(() => {
      pendingProgressPatchFlushRef.current = null
      void persistProgressPatchesImmediate()
    }, delayMs)
    if (pendingWordsFlushRef.current) clearTimeout(pendingWordsFlushRef.current)
    pendingWordsFlushRef.current = setTimeout(() => {
      pendingWordsFlushRef.current = null
      void writeWordsImmediate()
    }, 45_000)
  }, [persistProgressPatchesImmediate, writeWordsImmediate])
  const appendIntegrityLog = useCallback((entry: IntegrityAnswerLogEntry) => {
    integrityLogRef.current = [...integrityLogRef.current, entry].slice(-200)
    const summary = buildIntegrityLogSummary(integrityLogRef.current)
    setIntegritySummary(summary)
    void chrome.storage.local.set({
      [INTERNAL_V2_INTEGRITY_LOG_KEY]: {
        updatedAt: Date.now(),
        summary,
        entries: integrityLogRef.current,
      },
    }).catch(() => {})
  }, [])

  const flushWordsWriteNow = useCallback(() => {
    if (pendingProgressPatchFlushRef.current) {
      clearTimeout(pendingProgressPatchFlushRef.current)
      pendingProgressPatchFlushRef.current = null
    }
    if (pendingWordsFlushRef.current) {
      clearTimeout(pendingWordsFlushRef.current)
      pendingWordsFlushRef.current = null
    }
    return persistProgressPatchesImmediate()
  }, [persistProgressPatchesImmediate])
  const applySingleWordUpdate = useCallback((updatedWord: Word, publishState = true) => {
    const currentWords = allWordsRef.current
    const existingIndex = wordIndexByIdRef.current.get(updatedWord.id)
    if (existingIndex === undefined) return currentWords
    const nextWords = publishState || !allWordsWriteBufferDetachedRef.current
      ? currentWords.slice()
      : currentWords
    nextWords[existingIndex] = updatedWord
    allWordsRef.current = nextWords
    allWordsWriteBufferDetachedRef.current = !publishState
    pendingWordProgressByIdRef.current.set(updatedWord.id, updatedWord)
    if (publishState) {
      setAllWords(nextWords)
    }
    scheduleWordsWrite(nextWords)
    return nextWords
  }, [scheduleWordsWrite])
  const lang = getT(getLang(settings)).quiz

  // ---- Init ----
  useEffect(() => {
    async function init() {
      const [words, localResult, sessionResult] = await Promise.all([
        getWords(),
        chrome.storage.local.get(['settings', 'schedulerActivePools', INTERNAL_V2_QUIZ_CONFIG_KEY]),
        chrome.storage.session.get(['quizFilter', 'quizRequest', 'quizAutoPronounceAfterAnswer']),
      ])
      const stored = localResult['settings'] as Partial<Settings> | undefined
      const s: Settings = { ...DEFAULT_SETTINGS, ...stored }

      // Determine active deck's sourceLang for pronunciation
      const decksResult = await chrome.storage.local.get('decks')
      const decks = (decksResult['decks'] as { id: string; sourceLang?: LanguageCode }[] | undefined) ?? []
      const activeDeckId = s.activeDeckId || 'default'
      const activeDeck = decks.find(d => d.id === activeDeckId) ?? decks[0]
      const resolvedSourceLang: LanguageCode = activeDeck?.sourceLang ?? 'ja'
      setDeckSourceLang(resolvedSourceLang)
      const filter = sessionResult['quizFilter'] as LegacyQuizFilter | undefined
      const request = sessionResult['quizRequest'] as QuizRequest | undefined
      const storedAutoPronounce = sessionResult['quizAutoPronounceAfterAnswer'] as boolean | undefined
      const schedulerActivePools = (localResult['schedulerActivePools'] as Record<string, PersistentActivePoolState> | undefined) ?? {}

      const migratedWords = migrateWordsForScheduler(words, s)
      if (migratedWords.changed) {
        await chrome.storage.local.set({ words: migratedWords.words })
      }

      setSettings(s)
      // Appear sound is now played by the background offscreen document so it
      // bypasses Chrome's autoplay policy on programmatically opened popups.
      setAllWords(migratedWords.words)
      setMode(s.defaultQuizMode)
      setAutoPronounceAfterAnswer(!!storedAutoPronounce)

      // Filter words by active deck first
      const deckWords = migratedWords.words.filter(w => !w.deckId || w.deckId === activeDeckId)

      const scopedBySelection = hasQuizSelection(request?.selection)
      const scopedByLegacyFilter = !!(filter?.ids?.length || filter?.group || filter?.kanji)
      setIsPoolScopedSession(scopedBySelection || scopedByLegacyFilter)
      setIsReviewOnceSession(request?.sessionMode === 'review-once')

      const filteredWords = request?.selection
        ? buildQuizPool(deckWords, request.selection)
        : buildPoolFromLegacyFilter(deckWords, filter)

      setPoolWordIds(filteredWords.map((word) => word.id))

      if (filteredWords.length === 0) { setPhase('empty'); return }

      const requestedCount = request?.source === 'manual' && typeof request.count === 'number'
        ? Math.max(1, request.count)
        : null
      // Free-writing now uses the same per-session question count as the
      // other modes — the legacy `freeWritingQuestionsPerSession` override
      // was capping auto quizzes to a single question.
      const sessionLimit = requestedCount ?? s.questionsPerSession
      const schedulerMode = resolveSchedulerMode(request)
      const schedulerScopeKey = buildSchedulerScopeKey(request, filter)
      let sessionWords: Word[]
      let autoQuizItemsById = new Map<string, AutoQuizSessionItem>()
      if (
        request?.sessionMode !== 'review-once' &&
        (
          (request?.source === 'auto' && s.quizEnabled && !scopedBySelection && !scopedByLegacyFilter) ||
          (request?.source === 'manual' && (scopedBySelection || scopedByLegacyFilter))
        )
      ) {
        const autoQuizItems = buildAutoQuizSession(filteredWords, {
          ...s,
          questionsPerSession: sessionLimit,
        })
        autoQuizItemsById = new Map(autoQuizItems.map((item) => [item.word.id, item]))
        sessionWords = autoQuizItems.map((item) => item.word)
      } else if (request?.sessionMode !== 'review-once') {
        const scheduled = buildRoundScheduleFromPersistentPool(
          filteredWords,
          sessionLimit,
          schedulerMode,
          schedulerActivePools[schedulerScopeKey],
          s,
        )
        await chrome.storage.local.set({
          schedulerActivePools: {
            ...schedulerActivePools,
            [schedulerScopeKey]: scheduled.nextState,
          },
        })
        sessionWords = scheduled.roundWords
      } else {
        sessionWords = filteredWords.slice(0, sessionLimit)
      }

      if (sessionWords.length === 0) { setPhase('empty'); return }

      const manifestName = chrome.runtime.getManifest?.().name
      const { config: internalV2Config, status: internalV2ConfigStatus } = resolveHiddenInternalV2QuizConfig({
        raw: localResult[INTERNAL_V2_QUIZ_CONFIG_KEY],
        devBuildDetected: /\bDEV\b|Internal V2/i.test(manifestName ?? ''),
        manifestName,
      })
      const hiddenV2Result = validateHiddenInternalV2Mode({
        config: internalV2Config,
        configStatus: internalV2ConfigStatus,
        words: migratedWords.words,
        settings: s,
        request,
        filter,
        now: Date.now(),
        random: { next: () => Math.random() },
        v1SessionWordIds: sessionWords.map((word) => word.id),
      })
      if (internalV2Config.enabled || hiddenV2Result.diagnostics.fallbackReason) {
        setHiddenV2Diagnostics(hiddenV2Result.diagnostics)
        console.info('[VocabTap internal V2]', hiddenV2Result.useV2 ? 'dry-run validation passed; UI remains V1-rendered' : 'fallback to V1', {
          configStatus: internalV2ConfigStatus,
          diagnostics: hiddenV2Result.diagnostics,
        })
      } else {
        setHiddenV2Diagnostics(null)
      }
      if (!hiddenV2Result.useV2 && hiddenV2Result.diagnostics.fallbackReason && internalV2Config.enabled) {
        console.warn('[VocabTap internal V2] emergency fallback to V1:', hiddenV2Result.diagnostics.fallbackReason)
      }

      const useTextInput = s.answerInputType === 'text-input' || s.defaultQuizMode === 'free-writing'
      setSession(sessionWords.map(w => {
        const autoQuizItem = autoQuizItemsById.get(w.id)
        const itemMode = s.defaultQuizMode === 'mixed' ? pickMixedDirection() : undefined
        const effectiveMode = resolveItemMode(s.defaultQuizMode, itemMode)
        return {
          word: w,
          mode: itemMode,
          choices: useTextInput ? [] : buildChoices(w, deckWords, effectiveMode),
          autoQuizItem,
          learningLabel: autoQuizItem ? getAutoQuizLearningLabel(autoQuizItem.word) : null,
        }
      }))
      // Count this quiz session for the daily stats dashboard. Fire-and-forget
      // — a storage write failure should never block the quiz from rendering.
      void recordDailyQuizSession().catch(() => {})
      setPhase('question')
    }

    init()

    const checkLayout = () =>
      setIsSingleCol(window.innerWidth < 260 || window.innerHeight > window.innerWidth * 1.9)
    window.addEventListener('resize', checkLayout)
    return () => window.removeEventListener('resize', checkLayout)
  }, [])

  const toggleAutoPronounceAfterAnswer = useCallback(() => {
    setAutoPronounceAfterAnswer((prev) => {
      const next = !prev
      void chrome.storage.session.set({ quizAutoPronounceAfterAnswer: next })
      return next
    })
  }, [])

  const toggleFlagForCurrentWord = useCallback(() => {
    const current = session[index]
    if (!current) return

    const now = Date.now()
    const word = current.word
    const isFlagged = !!word.stats.isFlagged
    const nextPool = isFlagged
      ? recalculateSchedulerPoolForWord(word, settings, now)
      : 'flaggedPool'

    const updatedWord: Word = {
      ...word,
      stats: {
        ...hydrateWordStats(word),
        isFlagged: !isFlagged,
        schedulerPool: nextPool,
        schedulerVersion: 1,
        consecutiveCorrect: isFlagged ? (word.stats.consecutiveCorrect ?? 0) : 0,
        recentReviewStreak: 0,
        needsNearReview: false,
        nearReviewChecksRemaining: 0,
        recentReviewRtHistory: isFlagged ? [...(word.stats.recentReviewRtHistory ?? [])] : [],
        lastPoolTransitionAt: now,
        nextReviewAt: isFlagged ? word.stats.nextReviewAt : now,
      },
    }

    applySingleWordUpdate(updatedWord)
    sendWordProgressSyncMessage({ type: 'UPDATE_WORD_PROGRESS', wordId: updatedWord.id, stats: updatedWord.stats })
    setSession((prev) => prev.map((item) =>
      item.word.id === updatedWord.id
        ? { ...item, word: updatedWord }
        : item,
    ))
  }, [applySingleWordUpdate, index, session, settings])

  useEffect(() => {
    const onStorageChanged = (changes: Record<string, chrome.storage.StorageChange>, areaName: string) => {
      if (areaName !== 'local') return

      if (changes['words']) {
        // Suppress self-echo: skip setAllWords if this change came from our
        // own recent scheduleWordsWrite/flushWordsWriteNow call. Without this,
        // every answer triggered a second re-render with identical data.
        // NOTE: only skip the `words` branch — we must still process other
        // keys (settings, etc.) from the same event if chrome batches them.
        const sinceSelfWrite = Date.now() - selfWroteWordsAtRef.current
        if (sinceSelfWrite >= SELF_ECHO_WINDOW_MS) {
          const nextWords = (changes['words'].newValue as Word[] | undefined) ?? []
          allWordsRef.current = nextWords
          wordIndexByIdRef.current = buildWordIndexById(nextWords)
          allWordsWriteBufferDetachedRef.current = false
          setAllWords(nextWords)
        }
      }

      if (changes['settings']) {
        const nextSettings = { ...DEFAULT_SETTINGS, ...(changes['settings'].newValue as Partial<Settings> | undefined) }
        setSettings(nextSettings)
        // Keep the active quiz session immutable once it has been generated.
        // Rebuilding `mode`/`choices` here calls Math.random() through
        // pickMixedDirection()/buildChoices(), so any settings write from the
        // popup/options page could reshuffle the visible answers while the
        // learner is still answering the same session.
        //
        // Runtime-only settings such as theme, timer, pronunciation volume and
        // advance speed still update through `setSettings(nextSettings)`, but
        // default quiz mode and answer input type intentionally apply only to
        // the next quiz window/session.
      }
    }

    chrome.storage.onChanged.addListener(onStorageChanged)
    return () => chrome.storage.onChanged.removeListener(onStorageChanged)
  }, [index])

  useEffect(() => {
    if (phase !== 'done') return
    getWords().then((latestWords) => {
      setAllWords(latestWords)
    }).catch(() => {
      // Ignore storage read failures during shutdown.
    })
  }, [phase])

  useEffect(() => {
    if (phase !== 'done') return
    void getEngagementState().then(async (state) => {
      if (!shouldShowReviewPrompt(state)) return
      await markReviewPromptShown()
      setShowReviewPrompt(true)
    }).catch(() => {})
  }, [phase])

  useEffect(() => {
    if (phase === 'question' && session[index]?.choices.length === 0) {
      const focusTimer = setTimeout(() => inputRef.current?.focus(), 50)
      return () => clearTimeout(focusTimer)
    }
  }, [phase, index, session])

  useEffect(() => {
    if (phase !== 'question') {
      questionTimerStartedAtRef.current = null
      setQuestionTimerStartedAt(null)
      setQuestionTimerRunning(false)
      return
    }

    advancingRef.current = false
    answerCommittedRef.current = false
    setLockedAnswerElapsedMs(null)
    const shouldWaitForFirstInteraction = index === 0 && !hasInteractedWithQuizRef.current
    if (shouldWaitForFirstInteraction) {
      questionShownAtRef.current = 0
      questionTimerStartedAtRef.current = null
      setQuestionTimerStartedAt(null)
      setQuestionTimerRunning(false)
      return
    }

    const now = Date.now()
    questionShownAtRef.current = now
    questionTimerStartedAtRef.current = now
    setQuestionTimerStartedAt(now)
    setQuestionTimerRunning(true)
  }, [phase, index])

  useEffect(() => {
    if (phase !== 'question' || questionTimerRunning) return

    const activateTimer = () => {
      if (phase !== 'question' || questionTimerStartedAtRef.current !== null) return
      const now = Date.now()
      hasInteractedWithQuizRef.current = true
      questionShownAtRef.current = now
      questionTimerStartedAtRef.current = now
      setQuestionTimerStartedAt(now)
      setQuestionTimerRunning(true)
    }

    window.addEventListener('pointerdown', activateTimer)
    window.addEventListener('keydown', activateTimer)
    return () => {
      window.removeEventListener('pointerdown', activateTimer)
      window.removeEventListener('keydown', activateTimer)
    }
  }, [phase, questionTimerRunning])

  useEffect(() => {
    const media = window.matchMedia('(prefers-color-scheme: dark)')
    const applyTheme = () => {
      document.documentElement.setAttribute('data-theme', resolveTheme(settings.theme))
    }
    applyTheme()
    setDocumentLanguage(getLang(settings))
    if (settings.theme !== 'auto') return
    media.addEventListener('change', applyTheme)
    return () => media.removeEventListener('change', applyTheme)
  }, [settings.language, settings.theme])

  // Appear-sound is dispatched from the background offscreen document; the
  // QUIZ_PLAY_APPEAR_SOUND message handler is no longer needed.

  // Session time limit
  useEffect(() => {
    if (phase !== 'question' && phase !== 'revealed') return
    if (settings.sessionTimeLimitMin <= 0) return
    setTimeLeft(prev => prev !== null ? prev : settings.sessionTimeLimitMin * 60)
  }, [phase, settings.sessionTimeLimitMin])

  useEffect(() => {
    if (timeLeft === null || timeLeft <= 0) return
    if (phase === 'done' || phase === 'empty' || phase === 'loading') return
    const id = setInterval(() => {
      setTimeLeft(prev => {
        if (prev === null || prev <= 1) { clearInterval(id); setPhase('done'); return 0 }
        return prev - 1
      })
    }, 1000)
    return () => clearInterval(id)
  }, [timeLeft, phase])

  useEffect(() => {
    if (phase !== 'done') return
    if (showReviewPrompt) return
    const id = window.setTimeout(() => window.close(), 5000)
    return () => window.clearTimeout(id)
  }, [phase, showReviewPrompt])

  function handleReviewPromptRate() {
    const reviewUrl = getReviewUrl()
    if (!reviewUrl) return
    void updateEngagementState({ reviewPromptRated: true, reviewPromptDismissed: true })
    openExternalUrl(reviewUrl)
    window.close()
  }

  function handleReviewPromptLater() {
    setShowReviewPrompt(false)
  }

  function handleReviewPromptNever() {
    setShowReviewPrompt(false)
    void updateEngagementState({ reviewPromptDismissed: true })
  }

  // ---- Advance ----
  // Flush the debounced words write on unmount/unload so stats aren't lost if
  // the user closes the popup mid-session. Chrome popups can be dismissed at
  // any time without warning, so we keep this window short.
  useEffect(() => {
    const reportPopupBounds = () => {
      // Belt-and-suspenders persistence for the popup's position/size.
      // chrome.windows.onBoundsChanged in the background doesn't always fire
      // for popup-type windows on every Chrome/Edge build, so we ALSO push
      // the latest screen bounds from inside the popup whenever it loses
      // visibility or is about to unload. screenX/screenY/outerWidth/
      // outerHeight are synchronously available, and chrome.runtime.sendMessage
      // queues the IPC before the page goes away.
      try {
        const x = Math.round(window.screenX)
        const y = Math.round(window.screenY)
        const width = Math.round(window.outerWidth)
        const height = Math.round(window.outerHeight)
        if (Number.isFinite(x) && Number.isFinite(y) && width > 0 && height > 0) {
          chrome.runtime
            .sendMessage({ type: 'QUIZ_POPUP_BOUNDS', bounds: { x, y, width, height } })
            .catch(() => {})
        }
      } catch {
        // window.screenX is throwy in detached frames — ignore.
      }
    }

    const onBeforeUnload = () => {
      // Synchronous best-effort write; chrome.storage.local is async but the
      // browser queues the IPC before the page unloads.
      if (pendingWordsFlushRef.current || pendingProgressPatchFlushRef.current || pendingWordProgressByIdRef.current.size > 0) {
        void flushWordsWriteNow()
      }
      sendWordProgressSyncMessage({ type: 'FLUSH_WORD_PROGRESS_SYNC' })
      reportPopupBounds()
    }

    const onVisibilityChange = () => {
      if (document.visibilityState === 'hidden') reportPopupBounds()
    }

    window.addEventListener('beforeunload', onBeforeUnload)
    window.addEventListener('pagehide', reportPopupBounds)
    document.addEventListener('visibilitychange', onVisibilityChange)
    // Also send a snapshot every 30 seconds while the popup is open so even
    // a browser/OS hard-kill leaves the most recent position behind.
    const intervalId = window.setInterval(reportPopupBounds, 30_000)
    return () => {
      window.removeEventListener('beforeunload', onBeforeUnload)
      window.removeEventListener('pagehide', reportPopupBounds)
      document.removeEventListener('visibilitychange', onVisibilityChange)
      window.clearInterval(intervalId)
      onBeforeUnload()
    }
  }, [flushWordsWriteNow])

  const advance = useCallback(async () => {
    if (advancingRef.current) return
    advancingRef.current = true
    try {
      if (advanceTimer.current) clearTimeout(advanceTimer.current)
      const nextIndex = index + 1
      if (pendingUpdateRef.current) {
        try {
          const pending = pendingUpdateRef.current
          const { word, correct, rawCorrect, rawOutcome, finalOutcome, wasOverridden, overrideDirection, submittedAnswer, overrideStatus, responseTimeMs, quizMode, autoQuizItem } = pending
          const beforeV1Stats = summarizeV1Stats(hydrateWordStats(word))
          const autoQuizResultToApply = finalOutcome
          const autoQuizOutcome = autoQuizItem && settings.quizEnabled
            ? applyAutoQuizAnswer(
                { ...autoQuizItem, word },
                autoQuizResultToApply,
                settings,
                allWordsRef.current,
                Date.now(),
                responseTimeMs,
                quizMode as ReviewQuizMode,
              )
            : null
          const finalUpdated = autoQuizOutcome?.word ?? applyReviewOutcome(word, correct, responseTimeMs, quizMode, settings, isReviewOnceSession)
          const updated = applyRawAnswerAudit(finalUpdated, { rawOutcome, finalOutcome: autoQuizResultToApply, wasOverridden, overrideDirection })
          if (autoQuizOutcome?.deepCompleted && !settings.autoQuizDeepCompletedNotified) {
            const nextSettings = {
              ...settings,
              autoQuizDeepCompletedNotified: true,
              updatedAt: Date.now(),
            }
            setSettings(nextSettings)
            void updateSettings({ autoQuizDeepCompletedNotified: true }).catch(() => {})
          }
          const afterV1Stats = summarizeV1Stats(hydrateWordStats(updated))
          const integrityDraft = {
            wordId: updated.id,
            batchId: quizSessionIdRef.current,
            sessionId: quizSessionIdRef.current,
            attemptId: `${quizSessionIdRef.current}-${++attemptCounterRef.current}`,
            displayedWord: word.word,
            submittedAnswer,
            rawCorrect,
            finalOutcome: autoQuizResultToApply,
            overrideStatus,
            beforeV1Stats,
            generatedV2Events: [],
            generatedCompatibilityPatch: afterV1Stats,
            patchApplied: true,
            afterV1Stats,
            recordedAt: Date.now(),
          } satisfies Omit<IntegrityAnswerLogEntry, 'warnings'>
          appendIntegrityLog({ ...integrityDraft, warnings: detectIntegrityWarnings(integrityDraft) })
          // Phase 1 — atomic persistence (BUG-1 fix).
          //
          // applySingleWordUpdate stages the updated word into
          // pendingWordProgressByIdRef and schedules debounced writers
          // (350 ms patch + 45 s merge). Before Phase 1, closing the popup
          // inside the 350 ms window threw the answer away — the user
          // would see "0/0/0/X.Xs" rows in the Daily UI because the daily
          // attempt was recorded but the lifetime patch was never written
          // to chrome.storage.local.
          //
          // We now drain the pending map synchronously via
          // flushWordsWriteNow() and only then record the daily attempt.
          // Lifetime is written first so a crash between the two awaits
          // leaves stats slightly under-counted on the daily side rather
          // than producing the (much more confusing) BUG-1 phantom row.
          //
          // The 45 s safety-net merge timer is re-armed by the next
          // applySingleWordUpdate call (next answer) or by the
          // session-done flushWordsWriteNow() below.
          applySingleWordUpdate(updated, nextIndex >= session.length)
          sendWordProgressSyncMessage({ type: 'UPDATE_WORD_PROGRESS', wordId: updated.id, stats: updated.stats })
          try {
            await flushWordsWriteNow()
          } catch (error) {
            console.error('[QuizCard] Failed to persist progress patch atomically', error)
          }
          // Per-day analytics: store one row per attempt so the stats panel
          // can break activity down by calendar day. Awaited so the next
          // question is not shown until both the lifetime patch and the
          // daily entry are durably stored.
          const originalStats = hydrateWordStats(word)
          const wasUnseen = ((originalStats.correctCount ?? 0) + (originalStats.wrongCount ?? 0)) === 0
          const wasNewQueue = (originalStats.schedulerPool ?? 'newQueue') === 'newQueue'
          const wasLearned = getWordLearnCount(word, settings.masteryStreakRequired || 3) > 0
          const isLearnedNow = getWordLearnCount(updated, settings.masteryStreakRequired || 3) > 0
          try {
            await recordDailyAttempt({
              wordId: updated.id,
              word: updated.word,
              reading: updated.reading,
              definition: updated.definition,
              deckId: updated.deckId,
              group: updated.tags?.group,
              jlpt: updated.tags?.jlpt,
              correct,
              responseTimeMs,
              wasNewWord: wasUnseen || wasNewQueue,
              becameLearned: !wasLearned && isLearnedNow,
            })
          } catch (error) {
            console.error('[QuizCard] Failed to record daily attempt', error)
          }
        } catch (error) {
          console.error('[QuizCard] Failed to apply review outcome', error)
        } finally {
          pendingUpdateRef.current = null
        }
      }
      if (nextIndex >= session.length) {
        // Final question answered — the per-answer flushWordsWriteNow()
        // above has already drained the pending map for the last answer,
        // so this is a defensive no-op for the answered-question path.
        // Still required for the rare branch where no answer was pending
        // (e.g. session ended without a final commit). Awaited so the
        // 'done' phase reads fresh data from storage.
        await flushWordsWriteNow()
        setPhase('done')
        return
      }
      setIndex(nextIndex)
      setSelectedChoice(null)
      setIsCorrect(null)
      setVerdictStatus(null)
      setVerdictExpected([])
      setTextInput('')
      setPhase('question')
    } finally {
      // Always release re-entry lock to avoid deadlock if any runtime error occurs.
      advancingRef.current = false
    }
  }, [appendIntegrityLog, applySingleWordUpdate, flushWordsWriteNow, index, session.length, settings, isReviewOnceSession])

  const scheduleAdvance = useCallback((delayMs: number, wordToPronounce?: Word) => {
    const taskToken = ++advanceTaskTokenRef.current
    if (advanceTimer.current) clearTimeout(advanceTimer.current)

    if (!autoPronounceAfterAnswer || !wordToPronounce?.word) {
      advanceTimer.current = setTimeout(() => {
        if (advanceTaskTokenRef.current !== taskToken) return
        advance()
      }, delayMs)
      return
    }

    const pronunciationDelayMs = 200
    advanceTimer.current = setTimeout(() => {
      void (async () => {
        await speakAsync(wordToPronounce.word, settings, deckSourceLang)
        if (advanceTaskTokenRef.current !== taskToken) return
        advance()
      })()
    }, pronunciationDelayMs)
  }, [autoPronounceAfterAnswer, advance, settings])

  const getQuestionResponseTimeMs = useCallback(() => {
    if (!questionShownAtRef.current) return 0
    return Math.max(0, Date.now() - questionShownAtRef.current)
  }, [])

  // ---- Answer ----
  const handleAnswer = useCallback((answer: string) => {
    if (phase !== 'question' || answerCommittedRef.current) return
    const currentItem = session[index]
    if (!currentItem) return
    answerCommittedRef.current = true
    const word = currentItem.word
    const effectiveMode = resolveItemMode(mode, currentItem.mode)
    const responseTimeMs = getQuestionResponseTimeMs()
    let correct = false, quality: number
    let verdict: TypedVerdict | null = null
    const useTextInput = effectiveMode === 'free-writing' || settings.answerInputType === 'text-input'
    if (useTextInput) {
      // Quizlet-style verdict for any typed answer (free-writing OR jp-vn /
      // vn-jp with text-input). 'almost' pauses auto-advance so the learner
      // can override; 'wrong' still auto-advances but shows an override
      // affordance until the timer fires.
      verdict = checkTypedAnswer(answer, word, effectiveMode)
      correct = verdict.status === 'correct'
    } else {
      const expected = effectiveMode === 'jp-vn' ? word.definition : word.word
      correct = answer.trim() === expected.trim()
    }
    if (!correct) {
      quality = 1
    } else {
      const stats = hydrateWordStats(word)
      const historyCount = stats.correctCount + stats.wrongCount
      const bucket = getSpeedBucket(responseTimeMs, stats.avgResponseTimeMs ?? 0, historyCount)
      quality = bucket === 'fast' ? 5 : bucket === 'medium' ? 4 : 3
    }
    pendingUpdateRef.current = { word, quality, responseTimeMs, correct, rawCorrect: correct, ...deriveReviewOutcome(correct, correct), submittedAnswer: answer, quizMode: effectiveMode, autoQuizItem: currentItem.autoQuizItem }
    setSessionReviewItems((prev) => [
      ...prev,
      {
        key: `${word.id}-${prev.length}`,
        word: word.word,
        reading: word.reading,
        meaning: word.definition,
        correct,
      },
    ])
    setSelectedChoice(answer)
    setLockedAnswerElapsedMs(responseTimeMs)
    setQuestionTimerRunning(false)
    setIsCorrect(correct)
    setVerdictStatus(verdict ? verdict.status : (correct ? 'correct' : 'wrong'))
    setVerdictExpected(verdict ? verdict.expected : [])
    setPhase('revealed')
    if (verdict?.status === 'almost') {
      // Pause: do not auto-advance — user must click 'Tôi đúng' or 'Tôi sai'.
      return
    }
    const delays = ADVANCE_DELAY[settings.advanceSpeed] ?? ADVANCE_DELAY['normal']
    scheduleAdvance(correct ? delays.correct : delays.wrong, word)
  }, [phase, session, index, mode, settings, scheduleAdvance, getQuestionResponseTimeMs])

  // ---- Override verdict (Quizlet-style 'I was right' / 'I was wrong') ----
  // Mutates the pending word stats update so the scheduler sees the corrected
  // outcome, patches the in-session review row, and immediately advances.
  const overrideVerdict = useCallback((toCorrect: boolean) => {
    if (advancingRef.current) return
    if (phase !== 'revealed') return
    const pending = pendingUpdateRef.current
    if (!pending) return
    if (toCorrect && pending.correct) return
    if (!toCorrect && !pending.correct) return
    if (toCorrect) {
      const stats = hydrateWordStats(pending.word)
      const historyCount = stats.correctCount + stats.wrongCount
      const bucket = getSpeedBucket(pending.responseTimeMs, stats.avgResponseTimeMs ?? 0, historyCount)
      pending.quality = bucket === 'fast' ? 5 : bucket === 'medium' ? 4 : 3
    } else {
      pending.quality = 1
    }
    pending.correct = toCorrect
    Object.assign(pending, deriveReviewOutcome(pending.rawCorrect, toCorrect, pending.autoQuizResult))
    setIsCorrect(toCorrect)
    setVerdictStatus(toCorrect ? 'correct' : 'wrong')
    setSessionReviewItems((items) => items.map((it, i) => i === items.length - 1 ? { ...it, correct: toCorrect } : it))
    if (advanceTimer.current) {
      clearTimeout(advanceTimer.current)
      advanceTimer.current = null
    }
    advance()
  }, [phase, advance])

  // ---- Switch mode ----
  const switchMode = useCallback(() => {
    if (phase === 'revealed') return
    const next = MODE_CYCLE[mode]
    setMode(next)
    setSettings(prev => ({ ...prev, defaultQuizMode: next }))
    const useText = next === 'free-writing' || settings.answerInputType === 'text-input'
    setSession(prev => prev.map((item, i) => {
      if (i < index) return item
      const itemMode = next === 'mixed' ? pickMixedDirection() : undefined
      const effectiveMode = resolveItemMode(next, itemMode)
      return {
        ...item,
        mode: itemMode,
        choices: useText ? [] : buildChoices(item.word, allWordsRef.current, effectiveMode),
      }
    }))
    setSelectedChoice(null)
    setIsCorrect(null)
    setVerdictStatus(null)
    setVerdictExpected([])
    setTextInput('')
    void updateSettings({ defaultQuizMode: next })
  }, [mode, index, settings, phase])

  // ---- Skip ----
  const handleSkip = useCallback(() => {
    if (phase !== 'question' || answerCommittedRef.current) return
    const currentItem = session[index]
    if (!currentItem) return
    answerCommittedRef.current = true
    const responseTimeMs = getQuestionResponseTimeMs()
    pendingUpdateRef.current = {
      word: currentItem.word,
      autoQuizItem: currentItem.autoQuizItem,
      autoQuizResult: 'skip',
      quality: 0,
      responseTimeMs,
      correct: false,
      rawCorrect: false,
      ...deriveReviewOutcome(false, false, 'skip'),
      submittedAnswer: '[skip]',
      quizMode: resolveItemMode(mode, currentItem.mode),
    }
    const skippedWord = currentItem.word
    setSessionReviewItems((prev) => [
      ...prev,
      {
        key: `${skippedWord.id}-${prev.length}`,
        word: skippedWord.word,
        reading: skippedWord.reading,
        meaning: skippedWord.definition,
        correct: false,
      },
    ])
    setSelectedChoice(null)
    setLockedAnswerElapsedMs(responseTimeMs)
    setQuestionTimerRunning(false)
    setIsCorrect(false)
    setVerdictStatus('wrong')
    setVerdictExpected([])
    setPhase('revealed')
    const delays = ADVANCE_DELAY[settings.advanceSpeed] ?? ADVANCE_DELAY['normal']
    scheduleAdvance(delays.wrong || 2500, skippedWord)
  }, [phase, session, index, scheduleAdvance, settings, getQuestionResponseTimeMs])

  const continueAfterReveal = useCallback(() => {
    if (phase !== 'revealed') return
    // Block silent advance when the answer was 'almost': user must
    // explicitly choose 'I was right' / 'I was wrong' first. Otherwise
    // a stray Enter / click would default to wrong without giving the
    // learner the chance to override (Quizlet behaviour).
    if (verdictStatus === 'almost') return
    if (advanceTimer.current) clearTimeout(advanceTimer.current)
    // Invalidate any pending async auto-advance task before manual advance.
    advanceTaskTokenRef.current += 1
    advance()
  }, [phase, verdictStatus, advance])

  // ---- Keyboard ----
  useEffect(() => {
    if (phase !== 'question' && phase !== 'revealed' && phase !== 'done') return
    const onKey = (e: KeyboardEvent) => {
      if (e.target instanceof HTMLInputElement) return
      if (phase === 'question') {
        const item = session[index]
        if (!item) return
        if (item.choices.length > 0 && ['1','2','3','4'].includes(e.key)) {
          const i = parseInt(e.key) - 1
          if (i < item.choices.length) handleAnswer(item.choices[i])
        }
        if (e.key === 'Escape') handleSkip()
      }
      if (phase === 'revealed') {
        // 'almost' verdict requires explicit override. Quizlet-style
        // shortcuts: 1 / B / Y = I was right, 2 / V / N = I was wrong.
        if (verdictStatus === 'almost') {
          const k = e.key.toLowerCase()
          if (k === '1' || k === 'b' || k === 'y') { e.preventDefault(); overrideVerdict(true); return }
          if (k === '2' || k === 'v' || k === 'n') { e.preventDefault(); overrideVerdict(false); return }
          // Any other key is a no-op so a stray Enter cannot bypass override.
          return
        }
        // Strict 'wrong' answers can be rescued with Y/B for 'I was right'
        // but Enter / Space still advances normally (auto-advance window).
        if (verdictStatus === 'wrong' && !isCorrect) {
          const k = e.key.toLowerCase()
          if (k === 'y' || k === 'b') { e.preventDefault(); overrideVerdict(true); return }
        }
        continueAfterReveal()
      }
      if (phase === 'done' && e.key === 'Escape') {
        window.close()
      }
    }
    window.addEventListener('keydown', onKey)
    return () => window.removeEventListener('keydown', onKey)
  }, [phase, session, index, handleAnswer, handleSkip, continueAfterReveal, verdictStatus, overrideVerdict, isCorrect])

  // ---- Memoized derived values (must run unconditionally before any early return) ----
  const currentWordForStats = session[index]?.word
  const currentStats = useMemo(
    () => currentWordForStats ? hydrateWordStats(currentWordForStats) : null,
    [currentWordForStats],
  )
  const speedThresholds = useMemo(
    () => currentStats
      ? getSpeedThresholds(currentStats.avgResponseTimeMs ?? 0, currentStats.correctCount + currentStats.wrongCount)
      : { fastMaxMs: FAST_RESPONSE_MS, mediumMaxMs: MEDIUM_RESPONSE_MS, adaptive: false },
    [currentStats],
  )
  const timerLabels = useMemo<LiveTimerBarLabels>(() => ({
    questionTimer: lang.questionTimer,
    ready: lang.questionTimerReady,
    fast: lang.speedFast,
    medium: lang.speedMedium,
    slow: lang.speedSlow,
    waiting: lang.questionTimerWaiting,
  }), [lang])

  // Lookup maps used by the render body to find a word by its displayed text.
  // Before: each choice ran `allWords.find(w => w.definition === choice)` which
  // is O(N) per call. With 4 choices and ~2k words that is ~8k scans per render,
  // and QuizCard re-renders on every state change in this monolithic component.
  // After: O(1) Map.get per lookup, one rebuild only when allWords actually
  // changes (new session, flag, or synced update). Both maps are built in a
  // single pass to avoid iterating allWords twice.
  const { wordByWord, wordByDefinition } = useMemo(() => {
    const byWord = new Map<string, Word>()
    const byDef = new Map<string, Word>()
    for (const w of allWords) {
      byWord.set(w.word, w)
      byDef.set(w.definition, w)
    }
    return { wordByWord: byWord, wordByDefinition: byDef }
  }, [allWords])

  // ---- Render ----

  if (phase === 'loading') return (
    <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'center', height: '100vh' }}>
      <span style={{ color: '#475569', fontSize: '0.9rem' }}>{lang.loading}</span>
    </div>
  )

  if (phase === 'empty') return (
    <div style={{ display: 'flex', flexDirection: 'column', alignItems: 'center', justifyContent: 'center', height: '100vh', gap: 10, padding: 16, textAlign: 'center' }}>
      <div style={{ fontSize: '2rem' }}>🎉</div>
      <div style={{ fontWeight: 700, fontSize: '1rem' }}>{lang.emptyTitle}</div>
      <div style={{ color: '#475569', fontSize: '0.82rem' }}>{lang.emptyBody}</div>
      <button onClick={() => window.close()} style={{ marginTop: 6, padding: '7px 18px', background: '#38bdf8', color: '#000', border: 'none', borderRadius: 10, fontWeight: 700, cursor: 'pointer' }}>{lang.close}</button>
    </div>
  )

  if (phase === 'done') {
    const poolIdSet = new Set(poolWordIds)
    const scopedWords = isPoolScopedSession
      ? allWords.filter((word) => poolIdSet.has(word.id))
      : allWords
    const stateCounts = buildSessionStateCounts(scopedWords, settings)
    const sortedReviewItems = sessionReviewItems.toSorted((a, b) => {
      if (a.correct === b.correct) return a.word.localeCompare(b.word)
      return a.correct ? 1 : -1
    })
    const wrongCount = sortedReviewItems.filter((entry) => !entry.correct).length
    const correctCount = sortedReviewItems.length - wrongCount
    const showReviewedWords = sortedReviewItems.length > 0
    const streakRequired = Math.max(1, settings.masteryStreakRequired || 3)
    const touchedGroupNames = Array.from(new Set(
      session
        .map((item) => item.word.tags?.group?.trim())
        .filter((group): group is string => !!group),
    ))
    const completedGroups = touchedGroupNames.filter((groupName) => {
      const groupWords = allWords.filter((word) => (word.tags?.group?.trim() ?? '') === groupName)
      return groupWords.length > 0 && groupWords.every((word) => isWordStudied(word, streakRequired))
    })
    return (
      <div
        style={{ display: 'flex', flexDirection: 'column', alignItems: 'center', justifyContent: 'center', height: '100vh', gap: 8, padding: '10px 12px', boxSizing: 'border-box' }}
      >
        <div style={{ width: 38, height: 38, borderRadius: '50%', background: 'rgba(34,197,94,0.1)', border: '1px solid rgba(34,197,94,0.35)', display: 'flex', alignItems: 'center', justifyContent: 'center' }}>
          <svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="#22c55e" strokeWidth="2.5"><polyline points="20 6 9 17 4 12"/></svg>
        </div>
        <button
          onClick={() => window.close()}
          style={{
            marginTop: 2,
            padding: 0,
            border: 'none',
            background: 'transparent',
            color: resolveTheme(settings.theme) === 'light' ? '#0f172a' : '#f8fafc',
            fontWeight: 700,
            fontSize: '1.25rem',
            cursor: 'pointer',
          }}
        >
          {lang.done}
        </button>
        {showReviewedWords && (
          <div style={{ display: 'flex', gap: 10, alignItems: 'center', justifyContent: 'center', marginTop: 2 }}>
            <span style={{ fontSize: '0.78rem', color: '#16a34a', fontWeight: 700 }}>
              {`${lang.correctCount}: ${correctCount}`}
            </span>
            <span style={{ fontSize: '0.78rem', color: '#dc2626', fontWeight: 700 }}>
              {`${lang.wrongCount}: ${wrongCount}`}
            </span>
          </div>
        )}
        {completedGroups.length > 0 && (
          <div
            style={{
              width: '100%',
              maxWidth: 620,
              border: '1px solid rgba(34,197,94,0.42)',
              background: 'rgba(21,128,61,0.18)',
              borderRadius: 8,
              padding: '8px 10px',
              textAlign: 'center',
            }}
          >
            <div style={{ color: '#22c55e', fontWeight: 800, fontSize: '0.88rem' }}>{lang.groupDone}</div>
            <div
              style={{
                marginTop: 4,
                color: 'rgba(240,253,244,0.9)',
                fontSize: '0.8rem',
                overflow: 'hidden',
                textOverflow: 'ellipsis',
                whiteSpace: 'nowrap',
              }}
              title={completedGroups.join(', ')}
            >
              {completedGroups.join(' • ')}
            </div>
          </div>
        )}
        <div style={{ display: 'flex', gap: '0.6rem', marginTop: 2, flexWrap: 'wrap', justifyContent: 'center' }}>
          <div style={{ textAlign: 'center' }}>
            <div style={{ fontSize: '1.05rem', fontWeight: 800, color: '#a855f7' }}>{stateCounts.newQueue}</div>
            <div style={{ fontSize: '0.68rem', color: '#64748b' }}>{lang.pool.newQueue}</div>
          </div>
          <div style={{ textAlign: 'center' }}>
            <div style={{ fontSize: '1.05rem', fontWeight: 800, color: '#22c55e' }}>{stateCounts.learningPool}</div>
            <div style={{ fontSize: '0.68rem', color: '#64748b' }}>{lang.pool.learningPool}</div>
          </div>
          <div style={{ textAlign: 'center' }}>
            <div style={{ fontSize: '1.05rem', fontWeight: 800, color: '#f97316' }}>{stateCounts.relearnPool}</div>
            <div style={{ fontSize: '0.68rem', color: '#64748b' }}>{lang.pool.relearnPool}</div>
          </div>
          <div style={{ textAlign: 'center' }}>
            <div style={{ fontSize: '1.05rem', fontWeight: 800, color: '#38bdf8' }}>{stateCounts.recentReviewPool}</div>
            <div style={{ fontSize: '0.68rem', color: '#64748b' }}>{lang.pool.recentReviewPool}</div>
          </div>
          <div style={{ textAlign: 'center' }}>
            <div style={{ fontSize: '1.05rem', fontWeight: 800, color: '#06b6d4' }}>{stateCounts.masteredPool}</div>
            <div style={{ fontSize: '0.68rem', color: '#64748b' }}>{lang.pool.masteredPool}</div>
          </div>
          <div style={{ textAlign: 'center' }}>
            <div style={{ fontSize: '1.05rem', fontWeight: 800, color: '#f59e0b' }}>{stateCounts.flaggedPool}</div>
            <div style={{ fontSize: '0.68rem', color: '#64748b' }}>{lang.pool.flagged}</div>
          </div>
        </div>
        {showReviewPrompt && (
          <div
            style={{
              width: '100%',
              maxWidth: 620,
              borderRadius: 14,
              border: '1px solid rgba(56,189,248,0.5)',
              background: resolveTheme(settings.theme) === 'light' ? 'rgba(224,242,254,0.9)' : 'rgba(8,47,73,0.72)',
              boxShadow: '0 14px 30px rgba(14,165,233,0.16)',
              padding: '12px 14px',
              textAlign: 'center',
            }}
          >
            <div style={{ color: resolveTheme(settings.theme) === 'light' ? '#075985' : '#7dd3fc', fontWeight: 900, fontSize: '0.95rem' }}>
              {lang.reviewPromptTitle}
            </div>
            <div style={{ marginTop: 5, color: resolveTheme(settings.theme) === 'light' ? '#334155' : '#cbd5e1', fontSize: '0.78rem', lineHeight: 1.45 }}>
              {lang.reviewPromptBody}
            </div>
            <div style={{ display: 'flex', justifyContent: 'center', gap: 8, flexWrap: 'wrap', marginTop: 10 }}>
              <button
                onClick={handleReviewPromptRate}
                disabled={!hasReviewUrl()}
                style={{
                  padding: '6px 12px',
                  borderRadius: 999,
                  border: '1px solid rgba(56,189,248,0.7)',
                  background: hasReviewUrl() ? 'linear-gradient(135deg, #0ea5e9, #0284c7)' : 'rgba(148,163,184,0.18)',
                  color: hasReviewUrl() ? '#fff' : '#94a3b8',
                  cursor: hasReviewUrl() ? 'pointer' : 'not-allowed',
                  fontWeight: 900,
                  fontSize: '0.76rem',
                }}
              >
                {hasReviewUrl() ? lang.reviewPromptRate : lang.reviewPromptComingSoon}
              </button>
              <button
                onClick={handleReviewPromptLater}
                style={{ padding: '6px 10px', borderRadius: 999, border: '1px solid rgba(148,163,184,0.4)', background: 'transparent', color: '#64748b', cursor: 'pointer', fontWeight: 800, fontSize: '0.76rem' }}
              >
                {lang.reviewPromptLater}
              </button>
              <button
                onClick={handleReviewPromptNever}
                style={{ padding: '6px 10px', borderRadius: 999, border: '1px solid rgba(148,163,184,0.3)', background: 'transparent', color: '#64748b', cursor: 'pointer', fontWeight: 800, fontSize: '0.76rem' }}
              >
                {lang.reviewPromptNever}
              </button>
            </div>
          </div>
        )}
        {showReviewedWords && (
          <div style={{ width: '100%', maxWidth: 820, marginTop: 4 }}>
            <div style={{ fontSize: '0.95rem', fontWeight: 800, color: resolveTheme(settings.theme) === 'light' ? '#0f172a' : '#f8fafc', marginBottom: 8, textAlign: 'center' }}>
              {lang.studiedThisSession}
            </div>
            <div style={{ display: 'flex', flexDirection: 'column', gap: 4, alignItems: 'stretch', width: '100%', maxWidth: 620, margin: '0 auto', maxHeight: '34vh', overflowY: 'auto', paddingRight: 2 }}>
              {sortedReviewItems.map((entry) => {
                const rowBg = entry.correct ? 'rgba(21,128,61,0.37)' : 'rgba(185,28,28,0.46)'
                const rowBorder = entry.correct ? 'rgba(134,239,172,0.45)' : 'rgba(254,202,202,0.45)'
                const textColor = resolveTheme(settings.theme) === 'light' ? 'rgba(15,23,42,0.9)' : 'rgba(248,250,252,0.9)'
                return (
                  <div
                    key={entry.key}
                    style={{
                      padding: '6px 10px',
                      borderRadius: 4,
                      border: `1.5px solid ${rowBorder}`,
                      background: rowBg,
                      lineHeight: 1.3,
                      color: textColor,
                      fontSize: '0.95rem',
                      fontWeight: 500,
                      letterSpacing: '0.01em',
                      fontFamily: '"Arial Narrow", "Inter", "Segoe UI", "Noto Sans JP", sans-serif',
                      textAlign: 'left',
                      whiteSpace: 'nowrap',
                      overflow: 'hidden',
                      textOverflow: 'ellipsis',
                      display: 'flex',
                      alignItems: 'center',
                      justifyContent: 'center',
                      gap: 8,
                      minHeight: 36,
                    }}
                    title={`${entry.word} | ${entry.reading ?? '-'} | ${entry.meaning}`}
                  >
                    <span style={{ fontSize: '1.24rem', fontWeight: 650, lineHeight: 1 }}>{entry.word}</span>
                    <span style={{ overflow: 'hidden', textOverflow: 'ellipsis' }}>| {entry.reading || '-'} | {entry.meaning}</span>
                  </div>
                )
              })}
            </div>
          </div>
        )}
        <div style={{ fontSize: '0.78rem', color: '#475569' }}>{lang.closing}</div>
      </div>
    )
  }

  const item = session[index]
  if (!item) return null

  const word = item.word
  const effectiveMode = resolveItemMode(mode, item.mode)
  const isLightTheme = resolveTheme(settings.theme) === 'light'
  const isMultipleChoice = item.choices.length > 0
  const correctAnswer = effectiveMode === 'jp-vn' ? word.definition : effectiveMode === 'vn-jp' ? word.word : word.reading
  const questionText  = effectiveMode === 'vn-jp' ? word.definition : word.word
  const delays = ADVANCE_DELAY[settings.advanceSpeed] ?? ADVANCE_DELAY['normal']
  const autoCloseDelay = isCorrect ? delays.correct : delays.wrong
  const isWaitingForFirstInteraction = phase === 'question' && index === 0 && !questionTimerRunning && !hasInteractedWithQuizRef.current
  const sessionProgress = session.length > 0 ? (index + 1) / session.length : 0

  // Note của từ được chọn sai (để giải thích tại sao sai)
  const wrongChoiceNote = phase === 'revealed' && isCorrect === false && selectedChoice
    ? (() => {
        const wrongWord = effectiveMode === 'jp-vn'
          ? wordByDefinition.get(selectedChoice)
          : wordByWord.get(selectedChoice)
        return wrongWord?.notes || null
      })()
    : null

  return (
    <div
      onClick={phase === 'revealed'
        ? (event) => {
            const target = event.target as HTMLElement | null
            if (target?.closest('button, input, form')) return
            continueAfterReveal()
          }
        : undefined}
      onKeyDown={phase === 'revealed'
        ? (event) => {
            if (event.key === 'Enter' || event.key === ' ') {
              const target = event.target as HTMLElement | null
              if (target?.closest('button, input, form')) return
              event.preventDefault()
              continueAfterReveal()
            }
          }
        : undefined}
      role={phase === 'revealed' ? 'button' : undefined}
      tabIndex={phase === 'revealed' ? 0 : undefined}
      style={{
        display: 'flex',
        flexDirection: 'column',
        width: '100vw',
        minWidth: 300,
        minHeight: 340,
        height: '100vh',
        boxSizing: 'border-box',
        padding: '10px 12px 8px',
        gap: 6,
        overflow: 'hidden',
      }}
    >

      <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', flexShrink: 0, gap: '0.4rem' }}>
        <div style={{ display: 'flex', alignItems: 'center', gap: 8, minWidth: 0, flex: 1 }}>
          <div style={{ position: 'relative', height: 7, borderRadius: 999, background: isLightTheme ? 'rgba(100,116,139,0.18)' : 'rgba(148,163,184,0.16)', overflow: 'hidden', flex: 1, minWidth: 54 }}>
            <div
              style={{
                position: 'absolute',
                inset: 0,
                width: `${sessionProgress * 100}%`,
                borderRadius: 999,
                background: 'linear-gradient(90deg, #22c55e 0%, #38bdf8 100%)',
                transition: 'width 220ms ease',
              }}
            />
          </div>
          <span style={{ fontSize: '0.78rem', color: isLightTheme ? '#334155' : '#cbd5e1', fontWeight: 800, fontVariantNumeric: 'tabular-nums', flexShrink: 0 }}>
            {index + 1}/{session.length}
          </span>
        </div>
        <button className="mode-btn" onClick={switchMode} title={lang.modeTitle}>
          {lang.modes[mode]}
        </button>
        <button
          className="mode-btn"
          onClick={toggleAutoPronounceAfterAnswer}
          title={lang.autoPronounceTip}
          aria-label={lang.autoPronounceLabel}
        >
          {autoPronounceAfterAnswer ? '🔊' : '🔇'}
        </button>
        <button
          className="mode-btn"
          onClick={toggleFlagForCurrentWord}
          title={word.stats.isFlagged ? lang.unflagTip : lang.flagTip}
          aria-label={word.stats.isFlagged ? lang.unflagLabel : lang.flagLabel}
          style={{
            borderColor: word.stats.isFlagged ? '#f59e0b' : undefined,
            color: word.stats.isFlagged ? '#f59e0b' : undefined,
            fontWeight: 700,
          }}
        >
          {word.stats.isFlagged ? lang.unflagBtn : lang.flagBtn}
        </button>
        {timeLeft !== null && (
          <CircularTimer timeLeft={timeLeft} maxTime={settings.sessionTimeLimitMin * 60} isLightTheme={isLightTheme} />
        )}
      </div>

      {/* Question */}
      <div className="question-region">
        <div className="question-scroll-area">
          <div
            className="question-text"
            onClick={() => speak(questionText, settings, deckSourceLang)}
            onKeyDown={(e) => { if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); speak(questionText, settings, deckSourceLang) } }}
            role="button"
            tabIndex={0}
            aria-label={lang.modeTitle}
            title={questionText}
            style={{ cursor: 'pointer' }}
          >{questionText}</div>

          {/* Reading */}
          <div className={`reading${phase === 'revealed' && selectedChoice !== null && effectiveMode !== 'vn-jp' && word.reading ? ' show' : ''}`}>
            {word.reading || '\u00a0'}
          </div>

          {/* Reveal expected answers directly under the question for text-input/free-writing quizzes. */}
          {!isMultipleChoice && phase === 'revealed' && !isCorrect && (
            <div className={verdictStatus === 'almost' ? 'almost-answer' : 'correct-answer'}>
              {verdictStatus === 'almost' && <span className="almost-tag">{lang.almostTag}</span>}
              → {(verdictExpected.length > 0
                  ? verdictExpected.join(' / ')
                  : (effectiveMode === 'free-writing' ? `${word.reading}${word.definition ? ` / ${word.definition}` : ''}` : correctAnswer))}
            </div>
          )}
        </div>

        {/* Tags - hidden by CSS on very small quiz windows to preserve space for the question text */}
        {(word.tags?.jlpt || word.tags?.partOfSpeech || word.stats.schedulerPool || item.learningLabel) && (
          <div className="quiz-tags" style={{ display: 'flex', gap: '6px', flexWrap: 'wrap', justifyContent: 'center' }}>
            {item.learningLabel && (
              <span className="tag" style={{ background: 'rgba(34,197,94,0.14)', color: isLightTheme ? '#166534' : '#86efac', borderColor: 'rgba(34,197,94,0.45)' }}>
                {item.learningLabel}
              </span>
            )}
            {word.tags?.jlpt && (() => {
              const c = JLPT_COLOR[word.tags.jlpt] ?? '#38bdf8'
              return (
                <span className="tag" style={{ background: `${c}22`, color: c, borderColor: `${c}55` }}>
                  {getJlptDisplayLabel(word.tags.jlpt, getLang(settings))}
                </span>
              )
            })()}
            {word.tags?.partOfSpeech && (() => {
              const ps = POS_COLOR[word.tags.partOfSpeech] ?? { bg: '#37474f', color: '#eceff1' }
              return (
                <span className="tag" style={{ background: `${ps.bg}cc`, color: ps.color, borderColor: `${ps.bg}` }}>
                  {getPosLabel(word.tags.partOfSpeech, getLang(settings))}
                </span>
              )
            })()}
            <span className="tag" style={{ background: 'rgba(148,163,184,0.14)', color: isLightTheme ? '#334155' : '#cbd5e1', borderColor: 'rgba(148,163,184,0.35)' }}>
              {getSchedulerPoolDisplay(word, getLang(settings))}
            </span>
            {(() => {
              const progress = getSchedulerProgressDisplay(word)
              if (!progress) return null
              return (
                <span className="tag" style={{ background: 'rgba(59,130,246,0.12)', color: '#60a5fa', borderColor: 'rgba(96,165,250,0.45)' }}>
                  {progress}
                </span>
              )
            })()}
          </div>
        )}

      </div>

      {/* Answer area */}
      <div style={{ flex: '0 0 auto', minHeight: 0, width: '100%', maxWidth: 760, alignSelf: 'center', display: 'flex', flexDirection: 'column', gap: 6, overflow: 'hidden' }}>
        {hiddenV2Diagnostics && (
          <div
            style={{
              flex: '0 0 auto',
              padding: '4px 8px',
              borderRadius: 8,
              border: hiddenV2Diagnostics.fallbackReason ? '1px solid rgba(248,113,113,0.55)' : '1px solid rgba(56,189,248,0.45)',
              background: hiddenV2Diagnostics.fallbackReason ? 'rgba(127,29,29,0.22)' : 'rgba(8,47,73,0.28)',
              color: resolveTheme(settings.theme) === 'light' ? '#0f172a' : '#e0f2fe',
              fontSize: '0.66rem',
              lineHeight: 1.25,
              overflow: 'hidden',
            }}
          >
            <button
              type="button"
              onClick={(event) => {
                event.stopPropagation()
                setShowHiddenV2DiagnosticsDetails((prev) => !prev)
              }}
              style={{
                width: '100%',
                padding: 0,
                border: 0,
                background: 'transparent',
                color: 'inherit',
                cursor: 'pointer',
                display: 'flex',
                alignItems: 'center',
                justifyContent: 'space-between',
                gap: 8,
                font: 'inherit',
                fontWeight: 800,
                textAlign: 'left',
              }}
              aria-expanded={showHiddenV2DiagnosticsDetails}
            >
              <span>{hiddenV2Diagnostics.fallbackReason ? `Internal V2 fallback · ${hiddenV2Diagnostics.fallbackReason}` : 'Internal V2 dry-run · validated · writes disabled'}</span>
              <span aria-hidden="true">{showHiddenV2DiagnosticsDetails ? '▴' : '▾'}</span>
            </button>
            {showHiddenV2DiagnosticsDetails && (
              <div style={{ marginTop: 5, maxHeight: 128, overflowY: 'auto', overflowX: 'hidden', overscrollBehavior: 'contain', wordBreak: 'break-word' }}>
                <div>{`config: ${JSON.stringify(hiddenV2Diagnostics.config)} loaded: ${hiddenV2Diagnostics.configLoaded} source: ${hiddenV2Diagnostics.storageSource}`}</div>
                <div>{`rawConfig: ${JSON.stringify(hiddenV2Diagnostics.rawConfig)} devBuild: ${hiddenV2Diagnostics.devBuildDetected} manifest: ${hiddenV2Diagnostics.manifestName ?? 'unknown'}`}</div>
                <div>{`ids: ${hiddenV2Diagnostics.selectedWordIds.slice(0, 8).join(', ') || 'none'}`}</div>
                <div>{`roles: ${JSON.stringify(hiddenV2Diagnostics.itemRoles)} pools: ${JSON.stringify(hiddenV2Diagnostics.poolDistribution)}`}</div>
                <div>{`commands: ${JSON.stringify(hiddenV2Diagnostics.compatibilityCommands)} overlapWithV1: ${hiddenV2Diagnostics.overlapWithV1}`}</div>
                {hiddenV2Diagnostics.warnings.length > 0 && <div>{`warnings: ${hiddenV2Diagnostics.warnings.join(' | ')}`}</div>}
                {integritySummary && (
                  <div style={{ marginTop: 6, borderTop: '1px solid rgba(125,211,252,0.35)', paddingTop: 6 }}>
                    <div>{`Integrity warnings: ${integritySummary.integrityWarnings.slice(0, 4).join(' | ') || 'none'}`}</div>
                    <div>{`Ghost reviews: ${integritySummary.ghostReviews.slice(0, 4).join(' | ') || 'none'}`}</div>
                    <div>{`Wrong hidden as correct: ${integritySummary.wrongHiddenAsCorrect.slice(0, 4).join(' | ') || 'none'}`}</div>
                    <div>{`V1/V2 divergence: ${integritySummary.v1V2Divergence.slice(0, 4).join(' | ') || 'none'}`}</div>
                    <div>{`Dry-run: patch generated but not applied: ${integritySummary.dryRunPatchNotApplied.slice(0, 4).join(' | ') || 'none'}`}</div>
                    <div>{`Suspicious words: ${integritySummary.suspiciousWordIds.join(', ') || 'none'} logKey: ${INTERNAL_V2_INTEGRITY_LOG_KEY}`}</div>
                  </div>
                )}
              </div>
            )}
          </div>
        )}
        <LiveTimerBar
          startedAt={questionTimerStartedAt}
          running={questionTimerRunning}
          lockedElapsedMs={lockedAnswerElapsedMs}
          speedThresholds={speedThresholds}
          isLightTheme={isLightTheme}
          isWaiting={isWaitingForFirstInteraction}
          labels={timerLabels}
        />
        {isMultipleChoice ? (
          <div className={isSingleCol ? 'choices-single' : 'choices'} style={{ flex: '0 0 auto', minHeight: 0 }}>
            {item.choices.map((choice, i) => {
              const isC = choice === correctAnswer
              const isW = phase === 'revealed' && choice === selectedChoice && !isC
              const isDim = phase === 'revealed' && !isC && choice !== selectedChoice
              let cls = 'choice-btn'
              if (phase === 'revealed' && isC) cls += ' choice-correct'
              if (isW) cls += ' choice-wrong'
              if (isDim) cls += ' choice-dimmed'
              const numCls = phase === 'revealed' && isC ? ' choice-num-correct' : isW ? ' choice-num-wrong' : ''
              const subInfo = (() => {
                if (phase !== 'revealed' || isC) return null
                if (effectiveMode === 'jp-vn') {
                  const w = wordByDefinition.get(choice)
                  return w ? { kanji: w.word, reading: w.reading } : null
                }
                if (effectiveMode === 'vn-jp') {
                  const w = wordByWord.get(choice)
                  return w ? { kanji: choice, reading: w.reading } : null
                }
                return null
              })()
              return (
                <button key={`choice-${choice}`} className={cls}
                  style={isSingleCol ? { flexDirection: 'row', alignItems: 'center', minHeight: '2.8rem', padding: '0.5rem 0.75rem' } : undefined}
                  onClick={(event) => {
                    event.stopPropagation()
                    if (phase === 'question') handleAnswer(choice)
                    else advance()
                  }}
                  disabled={phase === 'revealed' && isW || (phase === 'revealed' && isDim)}>
                  <div className="choice-label-row">
                    <span className={`choice-num${numCls}`}>{i + 1}</span>
                    <span className="choice-text">{choice}</span>
                  </div>
                  {!isSingleCol && <div className={`choice-sub${phase === 'revealed' && subInfo ? ' choice-sub-visible' : ''}`}>{subInfo ? (() => { const hasKanji = /[\u4e00-\u9faf\u3400-\u4dbf]/.test(subInfo.kanji || ''); return hasKanji && subInfo.reading && subInfo.kanji !== subInfo.reading ? <>{subInfo.kanji} <span style={{ opacity: 0.75 }}>{subInfo.reading}</span></> : <span>{subInfo.kanji || subInfo.reading}</span>; })() : '\u00a0'}</div>}
                  {phase === 'revealed' && isC && <span className="choice-icon choice-icon-correct">✓</span>}
                  {isW && <span className="choice-icon choice-icon-wrong">✕</span>}
                </button>
              )
            })}
          </div>
        ) : (
          <form onSubmit={e => { e.preventDefault(); handleAnswer(textInput) }}>
            <div className="input-row">
              <input
                ref={inputRef}
                className={`text-input${
                  phase === 'revealed'
                    ? verdictStatus === 'almost'
                      ? ' input-almost'
                      : isCorrect
                        ? ' input-correct'
                        : ' input-wrong'
                    : ''
                }`}
                value={textInput}
                onChange={e => setTextInput(e.target.value)}
                disabled={phase === 'revealed'}
                placeholder={lang.placeholders[effectiveMode as keyof typeof lang.placeholders]}
                autoComplete="off" spellCheck={false}
              />
              {phase === 'question' && <button type="submit" className="btn-accent" aria-label={getT(getLang(settings)).quizExtra.submitAnswer}>OK</button>}
            </div>
            {/* Quizlet-style override controls. 'almost' is interactive (no auto-advance until user picks); 'wrong' shows a single "I was right" affordance during the auto-advance window. */}
            {phase === 'revealed' && verdictStatus === 'almost' && (
              <div className="verdict-actions">
                <button type="button" className="btn-verdict btn-verdict-correct" onClick={() => overrideVerdict(true)}>
                  ✓ {lang.iWasRight}
                </button>
                <button type="button" className="btn-verdict btn-verdict-wrong" onClick={() => overrideVerdict(false)}>
                  ✕ {lang.iWasWrong}
                </button>
              </div>
            )}
            {phase === 'revealed' && verdictStatus === 'wrong' && !isCorrect && (
              <div className="verdict-actions">
                <button type="button" className="btn-verdict btn-verdict-correct" onClick={() => overrideVerdict(true)}>
                  ✓ {lang.iWasRight}
                </button>
              </div>
            )}
          </form>
        )}
      </div>

      {/* Note của từ chọn sai - giải thích tại sao sai */}
      {wrongChoiceNote && (
        <div className="note-text" style={{ width: '100%', borderColor: 'rgba(239,68,68,0.3)', background: 'rgba(239,68,68,0.05)' }}>
          <span className="note-label" style={{ color: '#f87171' }}>{lang.wrongNotes}</span>
          {wrongChoiceNote}
        </div>
      )}

      {/* Auto-close bar — keep a reserved slot so reveal/advance feedback does
          not add/remove vertical height and shift the popup UI. */}
      <div style={{ height: 2, flexShrink: 0 }}>
        {phase === 'revealed' && verdictStatus !== 'almost' && (
          /* react-doctor-disable-next-line react-doctor/no-array-index-as-key */
          <AutoCloseBar key={`autoclose-${index}`} delay={autoCloseDelay} correct={!!isCorrect} />
        )}
      </div>

    </div>
  )
}

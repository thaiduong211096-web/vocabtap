// Per-day quiz statistics. Aggregates are stored as a flat map keyed by
// `YYYY-MM-DD` so we can show a daily breakdown without scanning every
// individual answer event. Each `DailyStatRecord` holds the running counters
// for the day plus a small per-word log so the dashboard can render a
// detailed table of what was studied.

// Aggregate counters (per-day rollup, no per-word entries) are mirrored
// to chrome.storage.sync via dailyStatsSync.ts so other devices on the
// same Chrome account can see the user's activity without a Firestore
// round-trip.
import { scheduleAggregateSync } from './dailyStatsSync'

const DAILY_STATS_KEY = 'dailyStats'
const DAILY_RETENTION_DAYS = 90

export interface DailyWordEntry {
  wordId: string
  word: string
  reading: string
  definition: string
  deckId?: string
  group?: string
  jlpt?: string
  // Counters scoped to a single calendar day.
  correctCount: number
  wrongCount: number
  lastResponseTimeMs: number
  totalResponseTimeMs: number
  firstSeenAt: number
  lastSeenAt: number
  // True if this word was newly introduced/studied during this day.
  // Used by the dashboard NEW tag.
  newlyStudied?: boolean
  // True if this word reached a learned/mastered state for the first time
  // during this day. Used by the dashboard "new words learned today" card.
  newlyLearned: boolean
}

export interface DailyStatRecord {
  date: string
  correctCount: number
  wrongCount: number
  reviewedWordIds: string[]
  newWordIds: string[]
  quizSessions: number
  words: Record<string, DailyWordEntry>
}

export type DailyStatsMap = Record<string, DailyStatRecord>

function emptyRecord(date: string): DailyStatRecord {
  return {
    date,
    correctCount: 0,
    wrongCount: 0,
    reviewedWordIds: [],
    newWordIds: [],
    quizSessions: 0,
    words: {},
  }
}

export function dayKeyFromTs(ts: number): string {
  const d = new Date(ts)
  const yyyy = d.getFullYear()
  const mm = String(d.getMonth() + 1).padStart(2, '0')
  const dd = String(d.getDate()).padStart(2, '0')
  return `${yyyy}-${mm}-${dd}`
}

export function todayKey(): string {
  return dayKeyFromTs(Date.now())
}

function pruneOldDays(map: DailyStatsMap, keepDays: number): DailyStatsMap {
  const cutoff = Date.now() - keepDays * 86_400_000
  const cutoffKey = dayKeyFromTs(cutoff)
  const next: DailyStatsMap = {}
  for (const [key, value] of Object.entries(map)) {
    if (key >= cutoffKey) next[key] = value
  }
  return next
}

export async function getDailyStats(): Promise<DailyStatsMap> {
  const result = await chrome.storage.local.get(DAILY_STATS_KEY)
  const raw = result[DAILY_STATS_KEY]
  if (!raw || typeof raw !== 'object') return {}
  return raw as DailyStatsMap
}

export async function getDailyStatsRecord(date: string): Promise<DailyStatRecord> {
  const map = await getDailyStats()
  return map[date] ?? emptyRecord(date)
}

export interface DailyAttemptInput {
  wordId: string
  word: string
  reading: string
  definition: string
  deckId?: string
  group?: string
  jlpt?: string
  correct: boolean
  responseTimeMs: number
  wasNewWord?: boolean
  becameLearned: boolean
  occurredAt?: number
}

// Append a single quiz attempt to the appropriate day bucket. Designed to be
// safe to call from any caller — concurrent calls only race on the read-then-
// write of `dailyStats`, which is acceptable because stats are append-only
// counters where the worst case is a tiny under-count if two writes truly
// collide. Chrome storage IPC is serialised inside a single SW so that's
// vanishingly rare in practice.
export async function recordDailyAttempt(input: DailyAttemptInput): Promise<void> {
  const ts = input.occurredAt ?? Date.now()
  const date = dayKeyFromTs(ts)
  const map = await getDailyStats()
  const record = map[date] ?? emptyRecord(date)
  if (input.correct) record.correctCount += 1
  else record.wrongCount += 1
  if (!record.reviewedWordIds.includes(input.wordId)) {
    record.reviewedWordIds = [...record.reviewedWordIds, input.wordId]
  }
  if (input.becameLearned && !record.newWordIds.includes(input.wordId)) {
    record.newWordIds = [...record.newWordIds, input.wordId]
  }
  const existingEntry = record.words[input.wordId]
  const entry: DailyWordEntry = existingEntry ?? {
    wordId: input.wordId,
    word: input.word,
    reading: input.reading,
    definition: input.definition,
    deckId: input.deckId,
    group: input.group,
    jlpt: input.jlpt,
    correctCount: 0,
    wrongCount: 0,
    lastResponseTimeMs: 0,
    totalResponseTimeMs: 0,
    firstSeenAt: ts,
    lastSeenAt: ts,
    newlyStudied: !!input.wasNewWord,
    newlyLearned: false,
  }
  if (input.correct) entry.correctCount += 1
  else entry.wrongCount += 1
  entry.lastResponseTimeMs = Math.max(0, Math.round(input.responseTimeMs))
  entry.totalResponseTimeMs = Math.max(0, entry.totalResponseTimeMs + Math.max(0, input.responseTimeMs))
  entry.lastSeenAt = ts
  if (input.wasNewWord) entry.newlyStudied = true
  if (input.becameLearned) entry.newlyLearned = true
  // Refresh display fields in case the user edited them recently.
  entry.word = input.word
  entry.reading = input.reading
  entry.definition = input.definition
  entry.deckId = input.deckId
  entry.group = input.group
  entry.jlpt = input.jlpt
  record.words = { ...record.words, [input.wordId]: entry }
  const nextMap = pruneOldDays({ ...map, [date]: record }, DAILY_RETENTION_DAYS)
  await chrome.storage.local.set({ [DAILY_STATS_KEY]: nextMap })
  // Mirror the rollup to chrome.storage.sync (free cross-device sync).
  // Debounced inside scheduleAggregateSync so a busy session only
  // triggers one network write.
  scheduleAggregateSync()
}

export async function recordDailyQuizSession(occurredAt = Date.now()): Promise<void> {
  const date = dayKeyFromTs(occurredAt)
  const map = await getDailyStats()
  const record = map[date] ?? emptyRecord(date)
  record.quizSessions += 1
  await chrome.storage.local.set({ [DAILY_STATS_KEY]: { ...map, [date]: record } })
  scheduleAggregateSync()
}

export interface DailySnapshot {
  date: string
  correctCount: number
  wrongCount: number
  totalAnswers: number
  correctRate: number
  wrongRate: number
  reviewedCount: number
  newLearnedCount: number
  quizSessions: number
  entries: DailyWordEntry[]
}

export function summarizeDailyRecord(record: DailyStatRecord): DailySnapshot {
  const totalAnswers = record.correctCount + record.wrongCount
  const correctRate = totalAnswers > 0 ? (record.correctCount / totalAnswers) * 100 : 0
  return {
    date: record.date,
    correctCount: record.correctCount,
    wrongCount: record.wrongCount,
    totalAnswers,
    correctRate,
    wrongRate: totalAnswers > 0 ? 100 - correctRate : 0,
    reviewedCount: record.reviewedWordIds.length,
    newLearnedCount: record.newWordIds.length,
    quizSessions: record.quizSessions,
    entries: Object.values(record.words),
  }
}

export async function getDailySnapshot(date: string): Promise<DailySnapshot> {
  const record = await getDailyStatsRecord(date)
  return summarizeDailyRecord(record)
}

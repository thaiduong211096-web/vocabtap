import { dayKeyFromTs, getDailyStats, summarizeDailyRecord, type DailySnapshot, type DailyStatsMap } from './dailyStats'
import { getIntegrityLog, isSchedulerTelemetryDevBuild, type IntegrityLogStored } from './integrityLog'
import type { Settings, Word } from './types'

export interface DiagnosticWordProgressSnapshot {
  id: string
  word: string
  reading: string
  meaning: string
  deckId?: string
  group?: string
  jlpt?: string
  correctCount: number
  wrongCount: number
  totalAttempts: number
  repetitions: number
  correctStreak?: number
  consecutiveCorrect?: number
  learnedCycles?: number
  schedulerPool?: Word['stats']['schedulerPool']
  autoLearnType?: Word['stats']['autoLearnType']
  autoLearnProgress?: number
  autoLearnTarget?: Word['stats']['autoLearnTarget']
  lastReviewedAt: number
  nextReviewAt: number
  isNewUnlearned: boolean
}

export interface DiagnosticAttemptInvariantFailure {
  attemptId: string
  wordId: string
  displayedWord: string
  snapshot: 'beforeV1Stats' | 'afterV1Stats' | 'generatedCompatibilityPatch'
  attempts: number
  correctPlusWrong: number
}

export interface DiagnosticRepeatedWord {
  wordId: string
  displayedWord: string
  count: number
  attemptIds: string[]
}

export interface DiagnosticBundle {
  schemaVersion: 1
  exportedAt: number
  exportedAtIso: string
  metadata: {
    manifestName: string
    manifestVersion: string
    manifestVersionName?: string
    buildLabel: string
    devBuildDetected: boolean
    userAgent: string
    timezone: string
    timezoneOffsetMinutes: number
  }
  settings: Omit<Settings, 'popupCustomSoundDataUrl'> & { popupCustomSoundDataUrl: '' | '[omitted]' }
  integrityLog: IntegrityLogStored | null
  dailyStats: {
    todayKey: string
    selectedDate: string
    all: DailyStatsMap
    today: DailySnapshot
    selected: DailySnapshot
  }
  words: DiagnosticWordProgressSnapshot[]
  computed: {
    integrityWarningCount: number
    ghostReviewCount: number
    schedulerDivergenceCount: number
    wrongHiddenAsCorrectCount: number
    schedulerPatchNotAppliedCount: number
    allNewUnlearnedWordCount: number
    moiBadgeCount: number
    dailyNewlyTaggedCount: number
    dailyLegacyNewlyStudiedCount: number
    poolCounts: Record<string, number>
    suspiciousRepeatedWords: DiagnosticRepeatedWord[]
    attemptInvariantFailures: DiagnosticAttemptInvariantFailure[]
  }
}

export interface DownloadDiagnosticBundleResult {
  ok: boolean
  reason?: 'error'
  filename?: string
  wordCount: number
  integrityEntryCount: number
}

function isNewUnlearnedWord(word: Word, settings: Settings): boolean {
  const required = Math.max(1, settings.masteryStreakRequired || 3)
  const learnedCycles = word.stats.learnedCycles ?? 0
  const correctStreak = word.stats.correctStreak ?? 0
  return learnedCycles <= 0 && correctStreak < required
}

function getManifestMetadata(): DiagnosticBundle['metadata'] {
  let manifestName = ''
  let manifestVersion = ''
  let manifestVersionName: string | undefined
  try {
    const manifest = chrome.runtime.getManifest?.()
    manifestName = manifest?.name ?? ''
    manifestVersion = manifest?.version ?? ''
    manifestVersionName = manifest?.version_name
  } catch {
    manifestName = ''
    manifestVersion = ''
  }
  return {
    manifestName,
    manifestVersion,
    manifestVersionName,
    buildLabel: isSchedulerTelemetryDevBuild() ? 'diagnostic' : 'production',
    devBuildDetected: isSchedulerTelemetryDevBuild(),
    userAgent: typeof navigator !== 'undefined' ? navigator.userAgent : '',
    timezone: Intl.DateTimeFormat().resolvedOptions().timeZone,
    timezoneOffsetMinutes: new Date().getTimezoneOffset(),
  }
}

function snapshotSettings(settings: Settings): DiagnosticBundle['settings'] {
  return {
    ...settings,
    popupCustomSoundDataUrl: settings.popupCustomSoundDataUrl ? '[omitted]' : '',
  }
}

function snapshotWord(word: Word, settings: Settings): DiagnosticWordProgressSnapshot {
  const stats = word.stats
  return {
    id: word.id,
    word: word.word,
    reading: word.reading,
    meaning: word.definition,
    deckId: word.deckId,
    group: word.tags?.group,
    jlpt: word.tags?.jlpt,
    correctCount: Math.max(0, stats.correctCount ?? 0),
    wrongCount: Math.max(0, stats.wrongCount ?? 0),
    totalAttempts: Math.max(0, (stats.correctCount ?? 0) + (stats.wrongCount ?? 0)),
    repetitions: Math.max(0, stats.repetitions ?? 0),
    correctStreak: stats.correctStreak,
    consecutiveCorrect: stats.consecutiveCorrect,
    learnedCycles: stats.learnedCycles,
    schedulerPool: stats.schedulerPool,
    autoLearnType: stats.autoLearnType,
    autoLearnProgress: stats.autoLearnProgress,
    autoLearnTarget: stats.autoLearnTarget,
    lastReviewedAt: Math.max(0, stats.lastReviewedAt ?? 0),
    nextReviewAt: Math.max(0, stats.nextReviewAt ?? 0),
    isNewUnlearned: isNewUnlearnedWord(word, settings),
  }
}

function emptyDailySnapshot(date: string): DailySnapshot {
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
}

function dailySnapshot(map: DailyStatsMap, date: string): DailySnapshot {
  const record = map[date]
  return record ? summarizeDailyRecord(record) : emptyDailySnapshot(date)
}

function buildPoolCounts(words: readonly Word[]): Record<string, number> {
  const counts: Record<string, number> = {}
  for (const word of words) {
    const key = word.stats.schedulerPool ?? 'unassigned'
    counts[key] = (counts[key] ?? 0) + 1
  }
  return counts
}

function buildRepeatedWords(log: IntegrityLogStored | null): DiagnosticRepeatedWord[] {
  const byWord = new Map<string, DiagnosticRepeatedWord>()
  for (const entry of log?.entries ?? []) {
    const key = entry.wordId
    const current = byWord.get(key) ?? {
      wordId: entry.wordId,
      displayedWord: entry.displayedWord,
      count: 0,
      attemptIds: [],
    }
    current.count += 1
    current.attemptIds.push(entry.attemptId)
    byWord.set(key, current)
  }
  return [...byWord.values()].filter((item) => item.count > 1).sort((a, b) => b.count - a.count || a.displayedWord.localeCompare(b.displayedWord))
}

function buildAttemptInvariantFailures(log: IntegrityLogStored | null): DiagnosticAttemptInvariantFailure[] {
  const failures: DiagnosticAttemptInvariantFailure[] = []
  for (const entry of log?.entries ?? []) {
    for (const key of ['beforeV1Stats', 'afterV1Stats', 'generatedCompatibilityPatch'] as const) {
      const snapshot = entry[key]
      if (!snapshot) continue
      const correctPlusWrong = snapshot.correctCount + snapshot.wrongCount
      if (snapshot.attempts !== correctPlusWrong) {
        failures.push({
          attemptId: entry.attemptId,
          wordId: entry.wordId,
          displayedWord: entry.displayedWord,
          snapshot: key,
          attempts: snapshot.attempts,
          correctPlusWrong,
        })
      }
    }
  }
  return failures
}

function buildExportFilename(now = Date.now()): string {
  const d = new Date(now)
  const pad = (n: number) => String(n).padStart(2, '0')
  return `vocabtap-diagnostic-bundle-${d.getFullYear()}${pad(d.getMonth() + 1)}${pad(d.getDate())}-${pad(d.getHours())}${pad(d.getMinutes())}${pad(d.getSeconds())}.json`
}

export function buildDiagnosticBundle(input: {
  words: Word[]
  settings: Settings
  dailyStats: DailyStatsMap
  integrityLog: IntegrityLogStored | null
  selectedDate?: string
  exportedAt?: number
}): DiagnosticBundle {
  const exportedAt = input.exportedAt ?? Date.now()
  const currentTodayKey = dayKeyFromTs(exportedAt)
  const selectedDate = input.selectedDate || currentTodayKey
  const today = dailySnapshot(input.dailyStats, currentTodayKey)
  const selected = dailySnapshot(input.dailyStats, selectedDate)
  const wordsById = new Map(input.words.map((word) => [word.id, word]))
  const dailyNewlyTaggedCount = selected.entries.filter((entry) => {
    const currentWord = wordsById.get(entry.wordId)
    return currentWord ? isNewUnlearnedWord(currentWord, input.settings) : !!(entry.newlyStudied && !entry.newlyLearned)
  }).length
  const dailyLegacyNewlyStudiedCount = selected.entries.filter((entry) => !!(entry.newlyStudied && !entry.newlyLearned)).length
  const allNewUnlearnedWordCount = input.words.filter((word) => isNewUnlearnedWord(word, input.settings)).length
  const attemptInvariantFailures = buildAttemptInvariantFailures(input.integrityLog)

  return {
    schemaVersion: 1,
    exportedAt,
    exportedAtIso: new Date(exportedAt).toISOString(),
    metadata: getManifestMetadata(),
    settings: snapshotSettings(input.settings),
    integrityLog: input.integrityLog,
    dailyStats: {
      todayKey: currentTodayKey,
      selectedDate,
      all: input.dailyStats,
      today,
      selected,
    },
    words: input.words.map((word) => snapshotWord(word, input.settings)),
    computed: {
      integrityWarningCount: input.integrityLog?.summary?.integrityWarnings?.length ?? 0,
      ghostReviewCount: input.integrityLog?.summary?.ghostReviews?.length ?? 0,
      schedulerDivergenceCount: input.integrityLog?.summary?.schedulerDivergence?.length ?? 0,
      wrongHiddenAsCorrectCount: input.integrityLog?.summary?.wrongHiddenAsCorrect?.length ?? 0,
      schedulerPatchNotAppliedCount: input.integrityLog?.summary?.schedulerPatchNotApplied?.length ?? 0,
      allNewUnlearnedWordCount,
      moiBadgeCount: dailyNewlyTaggedCount,
      dailyNewlyTaggedCount,
      dailyLegacyNewlyStudiedCount,
      poolCounts: buildPoolCounts(input.words),
      suspiciousRepeatedWords: buildRepeatedWords(input.integrityLog),
      attemptInvariantFailures,
    },
  }
}

export async function downloadDiagnosticBundle(words: Word[], settings: Settings, selectedDate?: string): Promise<DownloadDiagnosticBundleResult> {
  try {
    const [dailyStats, integrityLog] = await Promise.all([getDailyStats(), getIntegrityLog()])
    const bundle = buildDiagnosticBundle({ words, settings, dailyStats, integrityLog, selectedDate })
    const payload = JSON.stringify(bundle, null, 2)
    const blob = new Blob([payload], { type: 'application/json' })
    const url = URL.createObjectURL(blob)
    const filename = buildExportFilename(bundle.exportedAt)
    const a = document.createElement('a')
    a.href = url
    a.download = filename
    document.body.appendChild(a)
    a.click()
    document.body.removeChild(a)
    setTimeout(() => URL.revokeObjectURL(url), 1000)
    return { ok: true, filename, wordCount: words.length, integrityEntryCount: integrityLog?.entries.length ?? 0 }
  } catch (error) {
    console.error('[VocabTap:diagnosticBundle] export failed', error)
    return { ok: false, reason: 'error', wordCount: words.length, integrityEntryCount: 0 }
  }
}

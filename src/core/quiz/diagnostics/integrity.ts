import type { QuizCoreEvent, WordProgress } from '../models/quizTypes'

export interface IntegrityCounterSnapshot {
  attempts: number
  correctCount: number
  wrongCount: number
  rawWrongCount?: number
  overriddenWrongToCorrectCount?: number
  rawAnswerHistoryLength?: number
  lastReviewedAt?: number
}

export interface IntegrityAnswerLogEntry {
  wordId: string
  batchId: string
  sessionId: string
  attemptId: string
  displayedWord: string
  submittedAnswer: string
  rawCorrect: boolean
  finalOutcome: 'correct' | 'wrong' | 'skip'
  overrideStatus: 'none' | 'wrong-to-correct' | 'correct-to-wrong'
  beforeV1Stats: IntegrityCounterSnapshot
  beforeV2Progress?: WordProgress
  generatedV2Events: QuizCoreEvent[]
  generatedCompatibilityPatch?: IntegrityCounterSnapshot
  patchApplied: boolean
  afterV1Stats: IntegrityCounterSnapshot
  afterV2Progress?: WordProgress
  warnings: string[]
  recordedAt: number
}

export interface IntegrityLogSummary {
  totalAttempts: number
  suspiciousWordIds: string[]
  integrityWarnings: string[]
  ghostReviews: string[]
  wrongHiddenAsCorrect: string[]
  schedulerDivergence: string[]
  schedulerPatchNotApplied: string[]
}

export function summarizeV1Stats(stats: {
  repetitions?: number
  correctCount?: number
  wrongCount?: number
  rawWrongCount?: number
  overriddenWrongToCorrectCount?: number
  rawAnswerHistory?: unknown[]
  lastReviewedAt?: number
}): IntegrityCounterSnapshot {
  return {
    // Phase 3c (BUG-T1): `attempts` is the lifetime answer counter. Word
    // stats have no dedicated `attempts` field; the canonical total is
    // `correctCount + wrongCount` (mirrored by `rawAnswerHistory` for the
    // last 50). Previously this was sourced from `stats.repetitions`,
    // which is an SRS consecutive-correct streak that resets to 0 on any
    // wrong manual answer — producing false "correct + wrong > attempts"
    // warnings for every word that has ever been answered wrong.
    attempts: Math.max(0, (stats.correctCount ?? 0) + (stats.wrongCount ?? 0)),
    correctCount: Math.max(0, stats.correctCount ?? 0),
    wrongCount: Math.max(0, stats.wrongCount ?? 0),
    rawWrongCount: Math.max(0, stats.rawWrongCount ?? 0),
    overriddenWrongToCorrectCount: Math.max(0, stats.overriddenWrongToCorrectCount ?? 0),
    rawAnswerHistoryLength: Array.isArray(stats.rawAnswerHistory) ? stats.rawAnswerHistory.length : 0,
    lastReviewedAt: stats.lastReviewedAt,
  }
}

export function summarizeV2Progress(progress: WordProgress): IntegrityCounterSnapshot {
  return {
    attempts: progress.attempts,
    correctCount: progress.correctCount,
    wrongCount: progress.wrongCount,
    lastReviewedAt: progress.lastReviewedAt,
  }
}

export function detectIntegrityWarnings(entry: Omit<IntegrityAnswerLogEntry, 'warnings'>): string[] {
  const warnings: string[] = []
  const v1AttemptDelta = entry.afterV1Stats.correctCount + entry.afterV1Stats.wrongCount - (entry.beforeV1Stats.correctCount + entry.beforeV1Stats.wrongCount)
  const v1CorrectDelta = entry.afterV1Stats.correctCount - entry.beforeV1Stats.correctCount
  const v1WrongDelta = entry.afterV1Stats.wrongCount - entry.beforeV1Stats.wrongCount

  const rawWrongDelta = (entry.afterV1Stats.rawWrongCount ?? 0) - (entry.beforeV1Stats.rawWrongCount ?? 0)
  const overriddenWrongToCorrectDelta = (entry.afterV1Stats.overriddenWrongToCorrectCount ?? 0) - (entry.beforeV1Stats.overriddenWrongToCorrectCount ?? 0)
  const rawAnswerHistoryDelta = (entry.afterV1Stats.rawAnswerHistoryLength ?? 0) - (entry.beforeV1Stats.rawAnswerHistoryLength ?? 0)
  const rawWrongPreserved = rawWrongDelta > 0 || rawAnswerHistoryDelta > 0 || v1WrongDelta > 0

  if (v1AttemptDelta !== 1) warnings.push('servedCount does not match expected attempt delta')
  if (entry.afterV1Stats.correctCount + entry.afterV1Stats.wrongCount !== entry.afterV1Stats.attempts) warnings.push('correct + wrong must match total attempts')
  if (v1AttemptDelta === 0) warnings.push('ghost review: word was served but counters did not change')
  if (!entry.rawCorrect && entry.finalOutcome === 'correct' && v1CorrectDelta > 0 && v1WrongDelta === 0 && !rawWrongPreserved) warnings.push('wrong hidden as correct: raw wrong produced correct-only patch')
  if (entry.overrideStatus === 'wrong-to-correct' && overriddenWrongToCorrectDelta <= 0) warnings.push('wrong-to-correct override missing raw override audit counter')
  if (entry.generatedCompatibilityPatch && (entry.generatedCompatibilityPatch.correctCount + entry.generatedCompatibilityPatch.wrongCount) > entry.generatedCompatibilityPatch.attempts) warnings.push('compatibility patch has correct + wrong greater than attempts')
  if (entry.generatedCompatibilityPatch && (entry.generatedCompatibilityPatch.correctCount + entry.generatedCompatibilityPatch.wrongCount) > (entry.beforeV1Stats.correctCount + entry.beforeV1Stats.wrongCount) && !entry.patchApplied) warnings.push('scheduler patch generated but not applied')

  if (entry.beforeV2Progress && entry.afterV2Progress) {
    const before = summarizeV2Progress(entry.beforeV2Progress)
    const after = summarizeV2Progress(entry.afterV2Progress)
    const v2AttemptDelta = after.attempts - before.attempts
    if (v2AttemptDelta !== 1) warnings.push('V2 servedCount does not match expected attempt delta')
    if (after.correctCount !== entry.afterV1Stats.correctCount || after.wrongCount !== entry.afterV1Stats.wrongCount) warnings.push('scheduler divergence: persisted stats disagree with simulated progress')
  }

  return warnings
}

export function buildIntegrityLogSummary(entries: readonly IntegrityAnswerLogEntry[]): IntegrityLogSummary {
  const summary: IntegrityLogSummary = {
    totalAttempts: entries.length,
    suspiciousWordIds: [],
    integrityWarnings: [],
    ghostReviews: [],
    wrongHiddenAsCorrect: [],
    schedulerDivergence: [],
    schedulerPatchNotApplied: [],
  }
  const suspicious = new Set<string>()
  for (const entry of entries) {
    for (const warning of entry.warnings) {
      const line = `${entry.wordId}: ${warning}`
      summary.integrityWarnings.push(line)
      suspicious.add(entry.wordId)
      if (warning.includes('ghost review')) summary.ghostReviews.push(line)
      if (warning.includes('wrong hidden as correct')) summary.wrongHiddenAsCorrect.push(line)
      if (warning.includes('scheduler divergence')) summary.schedulerDivergence.push(line)
      if (warning.includes('patch generated but not applied')) summary.schedulerPatchNotApplied.push(line)
    }
  }
  summary.suspiciousWordIds = [...suspicious]
  return summary
}

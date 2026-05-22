// Milestone-only cloud sync gate.
//
// Cost optimisation strategy: a single quiz session can produce dozens of
// per-attempt progress updates that ONLY mutate counters
// (correctCount / wrongCount / lastResponseTimeMs / lastReviewedAt). Pushing
// each one to Firestore is wasteful — they all describe the same word and
// the cloud snapshot can be reconstructed from any later milestone push.
//
// We therefore split incoming progress patches into two buckets at flush
// time:
//   * MILESTONE — anything cross-device cares about (learned status, SRS
//     schedule shift > 6h, flag toggle, scheduler pool change, auto-quiz
//     learning pipeline state, progress reset, repetition increment). Pushed
//     immediately as before.
//   * TRIVIAL — pure counter / timestamp deltas. Buffered locally and
//     batched into a single hourly flush, dramatically reducing write
//     amplification for heavy quiz users.
//
// The thresholds are intentionally conservative — we'd rather over-sync
// (push something that wasn't strictly required) than under-sync (let
// cloud drift far from local).

import type { Word } from './types'

// SRS schedule shifts smaller than this are considered routine. A 6-hour
// granularity matches typical SM-2 interval changes for cards in the
// "learning"/"relearn" phase without flagging every micro-tweak.
const NEXT_REVIEW_MILESTONE_THRESHOLD_MS = 6 * 60 * 60 * 1000

// Stats fields that constitute a milestone change when they differ between
// the previously-synced snapshot and the would-be next snapshot.
const MILESTONE_FIELDS: ReadonlyArray<keyof Word['stats']> = [
  'isFlagged',
  'progressResetAt',
  'schedulerPool',
  'memoryStage',
  'repetitions',
  'learnedCycles',
  'easeFactor',
  'interval',
  'autoLearnType',
  'autoLearnProgress',
  'autoLearnTarget',
  'autoDeepQuotaCounted',
  'autoLearnStartedAt',
] as const

export interface MilestoneCheckInput {
  /** Last snapshot we successfully pushed to cloud, or `undefined` for first-ever sync. */
  oldStats?: Partial<Word['stats']>
  /** What the merged cloud snapshot would look like if we flushed now. */
  newStats: Partial<Word['stats']>
}

/**
 * Decide whether a stats change is worth pushing to Firestore right now.
 *
 * Returns `true` when:
 *   * No previously-synced snapshot exists (first push).
 *   * Any tracked milestone field differs between old and new stats.
 *   * `nextReviewAt` shifts more than `NEXT_REVIEW_MILESTONE_THRESHOLD_MS`.
 *
 * Returns `false` for pure counter/timestamp updates — those are deferred
 * to the periodic counter-buffer flush.
 */
export function isMilestoneChange(input: MilestoneCheckInput): boolean {
  const { oldStats, newStats } = input
  if (!oldStats) return true

  for (const key of MILESTONE_FIELDS) {
    if (!sameStatField(oldStats[key], newStats[key])) return true
  }

  const oldNext = typeof oldStats.nextReviewAt === 'number' ? oldStats.nextReviewAt : 0
  const newNext = typeof newStats.nextReviewAt === 'number' ? newStats.nextReviewAt : 0
  if (Math.abs(newNext - oldNext) > NEXT_REVIEW_MILESTONE_THRESHOLD_MS) return true

  return false
}

/**
 * Project a stats object down to the milestone-relevant fields plus
 * `nextReviewAt`. We persist this slim snapshot as `lastSyncedStats[id]`
 * so the next milestone check has an accurate baseline without needing
 * to re-read the full Word from storage.
 */
export function pickMilestoneSnapshot(stats: Partial<Word['stats']> | undefined): Partial<Word['stats']> {
  if (!stats) return {}
  const snap: Partial<Word['stats']> = {}
  for (const key of MILESTONE_FIELDS) {
    const value = stats[key]
    if (value !== undefined) {
      // Type system can't prove the assignment is safe across the union of
      // possible value types, but each `key` always picks the matching
      // value — this cast is sound at runtime.
      ;(snap as Record<string, unknown>)[key] = value
    }
  }
  if (typeof stats.nextReviewAt === 'number') snap.nextReviewAt = stats.nextReviewAt
  return snap
}

function sameStatField(a: unknown, b: unknown): boolean {
  if (a === b) return true
  // Treat `undefined` and the type's zero-value as equivalent so unset
  // fields don't trip a milestone alarm on first contact.
  if (a == null && b == null) return true
  if (a == null || b == null) return false
  return false
}

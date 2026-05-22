// Aggregate daily-stats sync over `chrome.storage.sync` (Chrome's built-in
// account-level sync). This is FREE — no Firestore reads or writes
// involved — and is bounded by Chrome's quota:
//
//   * 100 KB total per item-area
//   * 8 KB per individual key
//   * 120 writes/min, 1800 writes/hour
//
// We aggressively coalesce calls so a busy quiz session only triggers one
// network round-trip even if hundreds of attempts happen in a row. Detailed
// per-word entries stay in `chrome.storage.local` because they are
// unbounded; only a tiny per-day rollup ships through `.sync`.

import {
  dayKeyFromTs,
  getDailyStats,
  type DailyStatRecord,
  type DailyStatsMap,
} from './dailyStats'

const SYNC_KEY_PREFIX = 'd_'
const SYNC_RETENTION_DAYS = 30
// 30s debounce: a quiz session may answer one card every ~3-6s, so this
// ensures we batch an entire session into a single sync write.
const FLUSH_DEBOUNCE_MS = 30_000
// Hard ceiling: even if attempts keep streaming, push at least every
// 5 minutes so a long uninterrupted session still propagates progress
// to other devices in near-real-time.
const FLUSH_CEILING_MS = 5 * 60_000

let _scheduleTimer: ReturnType<typeof setTimeout> | null = null
let _ceilingTimer: ReturnType<typeof setTimeout> | null = null
let _firstScheduledAt: number | null = null

export interface DailyAggregateRecord {
  /** Total quiz attempts (correct + wrong). */
  a: number
  /** Correct answer count. */
  c: number
  /** Total response time in seconds across all attempts (for avg-speed UI). */
  s: number
  /** Number of words that newly reached a learned/mastered state. */
  w: number
  /** Number of quiz sessions started. */
  q: number
}

export type DailyAggregateMap = Record<string, DailyAggregateRecord>

function syncKey(date: string): string {
  // Chrome storage.sync keys are limited to a small character set in practice;
  // hyphens are fine but we use underscores to keep the prefix scan trivial.
  return `${SYNC_KEY_PREFIX}${date.replace(/-/g, '_')}`
}

function summariseRecord(record: DailyStatRecord): DailyAggregateRecord {
  let totalMs = 0
  for (const entry of Object.values(record.words)) {
    totalMs += entry.totalResponseTimeMs ?? 0
  }
  return {
    a: record.correctCount + record.wrongCount,
    c: record.correctCount,
    s: Math.max(0, Math.round(totalMs / 1000)),
    w: record.newWordIds.length,
    q: record.quizSessions,
  }
}

function isAggregateAvailable(): boolean {
  return typeof chrome !== 'undefined' && !!chrome.storage?.sync
}

/**
 * Schedule a debounced flush of the aggregate daily-stats payload to
 * `chrome.storage.sync`. Safe to call from any code that just mutated a
 * day record (e.g. `recordDailyAttempt`); concurrent calls all coalesce
 * into a single network write at most every `FLUSH_DEBOUNCE_MS`.
 */
export function scheduleAggregateSync(): void {
  if (!isAggregateAvailable()) return

  if (_scheduleTimer) clearTimeout(_scheduleTimer)
  _scheduleTimer = setTimeout(() => {
    _scheduleTimer = null
    void flushAggregateSync().catch((err) => {
      console.warn('[VocabTap:dailyStatsSync] scheduled flush failed', err)
    })
  }, FLUSH_DEBOUNCE_MS)

  if (_firstScheduledAt === null) {
    _firstScheduledAt = Date.now()
  }
  if (!_ceilingTimer) {
    _ceilingTimer = setTimeout(() => {
      _ceilingTimer = null
      _firstScheduledAt = null
      void flushAggregateSync().catch((err) => {
        console.warn('[VocabTap:dailyStatsSync] ceiling flush failed', err)
      })
    }, FLUSH_CEILING_MS)
  }
}

/**
 * Read the most recent local daily stats, summarise the last
 * `SYNC_RETENTION_DAYS` days into compact records, merge by max() against
 * whatever is already in cloud (so a slower device never clobbers a
 * faster one), and write the result back to `chrome.storage.sync`.
 *
 * The merge is monotonic: every counter only grows over time within a day
 * bucket, so taking max() across the local and cloud snapshots produces
 * a self-healing convergent state without needing per-device vector
 * clocks.
 */
export async function flushAggregateSync(): Promise<void> {
  if (_scheduleTimer) {
    clearTimeout(_scheduleTimer)
    _scheduleTimer = null
  }
  if (_ceilingTimer) {
    clearTimeout(_ceilingTimer)
    _ceilingTimer = null
  }
  _firstScheduledAt = null

  if (!isAggregateAvailable()) return

  const stats: DailyStatsMap = await getDailyStats()
  const cutoffMs = Date.now() - SYNC_RETENTION_DAYS * 86_400_000
  const cutoffKey = dayKeyFromTs(cutoffMs)

  const localPayload: DailyAggregateMap = {}
  for (const [date, record] of Object.entries(stats)) {
    if (date < cutoffKey) continue
    localPayload[syncKey(date)] = summariseRecord(record)
  }

  let cloudSnapshot: Record<string, unknown>
  try {
    cloudSnapshot = await chrome.storage.sync.get(null)
  } catch (err) {
    console.warn('[VocabTap:dailyStatsSync] cloud read failed', err)
    return
  }

  const merged: DailyAggregateMap = {}
  const allKeys = new Set([
    ...Object.keys(localPayload),
    ...Object.keys(cloudSnapshot).filter((k) => k.startsWith(SYNC_KEY_PREFIX)),
  ])

  for (const key of allKeys) {
    const local = localPayload[key]
    const remote = cloudSnapshot[key] as DailyAggregateRecord | undefined
    if (local && remote) {
      merged[key] = {
        a: Math.max(local.a, remote.a ?? 0),
        c: Math.max(local.c, remote.c ?? 0),
        s: Math.max(local.s, remote.s ?? 0),
        w: Math.max(local.w, remote.w ?? 0),
        q: Math.max(local.q, remote.q ?? 0),
      }
    } else if (local) {
      merged[key] = local
    } else if (remote && key >= syncKey(cutoffKey)) {
      // Keep recent cloud-only entries (e.g. days when this device was
      // offline) so the user sees their cross-device history.
      merged[key] = remote
    }
    // else: drop obsolete cloud key (older than retention)
  }

  // Find obsolete cloud keys that should be removed.
  const obsoleteKeys = Object.keys(cloudSnapshot).filter(
    (k) => k.startsWith(SYNC_KEY_PREFIX) && !merged[k],
  )

  try {
    if (Object.keys(merged).length > 0) {
      await chrome.storage.sync.set(merged)
    }
    if (obsoleteKeys.length > 0) {
      await chrome.storage.sync.remove(obsoleteKeys)
    }
  } catch (err) {
    console.warn('[VocabTap:dailyStatsSync] cloud write failed', err)
  }
}

/**
 * Read the cross-device aggregate map straight from `chrome.storage.sync`,
 * filtered to the last `SYNC_RETENTION_DAYS` of data and stripped of the
 * sync-key prefix. Useful for UI components that want to overlay
 * cross-device activity on top of the local-only detailed stats.
 */
export async function getCloudDailyAggregate(): Promise<Record<string, DailyAggregateRecord>> {
  if (!isAggregateAvailable()) return {}
  let snapshot: Record<string, unknown>
  try {
    snapshot = await chrome.storage.sync.get(null)
  } catch {
    return {}
  }
  const cutoffMs = Date.now() - SYNC_RETENTION_DAYS * 86_400_000
  const cutoffKey = dayKeyFromTs(cutoffMs)
  const result: Record<string, DailyAggregateRecord> = {}
  for (const [key, value] of Object.entries(snapshot)) {
    if (!key.startsWith(SYNC_KEY_PREFIX)) continue
    const date = key.slice(SYNC_KEY_PREFIX.length).replace(/_/g, '-')
    if (date < cutoffKey) continue
    if (value && typeof value === 'object') {
      result[date] = value as DailyAggregateRecord
    }
  }
  return result
}

// Cross-tab / cross-device live updates: when chrome.storage.sync receives
// a remote write we surface a custom event so DailyStatsPanel can refresh
// without polling.

export type DailyAggregateChangeListener = (next: Record<string, DailyAggregateRecord>) => void

const _changeListeners = new Set<DailyAggregateChangeListener>()

export function onCloudDailyAggregateChanged(fn: DailyAggregateChangeListener): () => void {
  _changeListeners.add(fn)
  return () => _changeListeners.delete(fn)
}

if (typeof chrome !== 'undefined' && chrome.storage?.onChanged) {
  chrome.storage.onChanged.addListener((changes, area) => {
    if (area !== 'sync') return
    const touchedAggregate = Object.keys(changes).some((k) => k.startsWith(SYNC_KEY_PREFIX))
    if (!touchedAggregate || _changeListeners.size === 0) return
    void getCloudDailyAggregate().then((next) => {
      for (const fn of _changeListeners) {
        try {
          fn(next)
        } catch (err) {
          console.warn('[VocabTap:dailyStatsSync] listener threw', err)
        }
      }
    })
  })
}

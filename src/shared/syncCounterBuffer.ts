// Persistent storage for two cost-optimisation structures:
//
//   1. `syncLastStatsByWordId` — the milestone-relevant stats slice that
//      we last pushed to Firestore for each word. Used by
//      `isMilestoneChange` to decide whether a new patch is trivial
//      (counter-only) or a real milestone worth a cloud write.
//
//   2. `syncCounterBuffer` — pending counter-only patches that have been
//      deferred from immediate cloud sync. They stay in chrome.storage
//      so a service-worker shutdown does not drop them; the periodic
//      counter-flush alarm drains the buffer at most once an hour.
//
// Both structures live in `chrome.storage.local` (not `.sync`) because
// they can grow proportional to the user's vocabulary size and `.sync`
// has hard quotas (8KB/item, 100KB total).

import type { Word } from './types'

const LAST_SYNCED_STATS_KEY = 'syncLastStatsByWordId'
const COUNTER_BUFFER_KEY = 'syncCounterBuffer'

export type LastSyncedStatsMap = Record<string, Partial<Word['stats']>>

export interface CounterBufferEntry {
  stats: Partial<Word['stats']>
  updatedAt: number
  revision: number
}

export type CounterBufferMap = Record<string, CounterBufferEntry>

// ---------- last synced stats ----------

let _lastSyncedCache: LastSyncedStatsMap | null = null

async function readLastSyncedFromStorage(): Promise<LastSyncedStatsMap> {
  const result = await chrome.storage.local.get(LAST_SYNCED_STATS_KEY)
  const raw = result[LAST_SYNCED_STATS_KEY]
  if (!raw || typeof raw !== 'object') return {}
  return raw as LastSyncedStatsMap
}

async function ensureLastSyncedCache(): Promise<LastSyncedStatsMap> {
  if (_lastSyncedCache) return _lastSyncedCache
  _lastSyncedCache = await readLastSyncedFromStorage()
  return _lastSyncedCache
}

export async function getLastSyncedStats(wordId: string): Promise<Partial<Word['stats']> | undefined> {
  const map = await ensureLastSyncedCache()
  return map[wordId]
}

export async function recordSyncedStats(
  entries: ReadonlyArray<readonly [string, Partial<Word['stats']>]>,
): Promise<void> {
  if (entries.length === 0) return
  const map = await ensureLastSyncedCache()
  for (const [id, snap] of entries) {
    map[id] = { ...map[id], ...snap }
  }
  _lastSyncedCache = map
  await chrome.storage.local.set({ [LAST_SYNCED_STATS_KEY]: map })
}

/**
 * Drop tracked snapshots for words that no longer exist locally (e.g. user
 * deleted them). Called during the regular sync sweep so the cache cannot
 * grow unbounded over years of use.
 */
export async function pruneLastSyncedStats(existingWordIds: ReadonlySet<string>): Promise<void> {
  const map = await ensureLastSyncedCache()
  let mutated = false
  for (const id of Object.keys(map)) {
    if (!existingWordIds.has(id)) {
      delete map[id]
      mutated = true
    }
  }
  if (mutated) {
    _lastSyncedCache = map
    await chrome.storage.local.set({ [LAST_SYNCED_STATS_KEY]: map })
  }
}

export function invalidateLastSyncedCache(): void {
  _lastSyncedCache = null
}

// ---------- counter buffer ----------

let _counterBufferCache: CounterBufferMap | null = null

function isRecord(value: unknown): value is Record<string, unknown> {
  return !!value && typeof value === 'object' && !Array.isArray(value)
}

function inferCounterUpdatedAt(stats: Partial<Word['stats']>): number {
  return Math.max(
    typeof stats.lastReviewedAt === 'number' ? stats.lastReviewedAt : 0,
    typeof stats.lastPoolTransitionAt === 'number' ? stats.lastPoolTransitionAt : 0,
  )
}

function normalizeCounterBufferEntry(raw: unknown): CounterBufferEntry | null {
  if (!isRecord(raw)) return null
  const rawStats = isRecord(raw.stats) ? raw.stats : raw
  const stats = rawStats as Partial<Word['stats']>
  const revision = typeof raw.revision === 'number' && Number.isFinite(raw.revision) ? raw.revision : 0
  const explicitUpdatedAt = typeof raw.updatedAt === 'number' && Number.isFinite(raw.updatedAt) ? raw.updatedAt : 0
  return {
    stats,
    updatedAt: Math.max(explicitUpdatedAt, inferCounterUpdatedAt(stats)),
    revision,
  }
}

async function readCounterBufferFromStorage(): Promise<CounterBufferMap> {
  const result = await chrome.storage.local.get(COUNTER_BUFFER_KEY)
  const raw = result[COUNTER_BUFFER_KEY]
  if (!isRecord(raw)) return {}
  const normalized: CounterBufferMap = {}
  for (const [id, entry] of Object.entries(raw)) {
    const normalizedEntry = normalizeCounterBufferEntry(entry)
    if (normalizedEntry) normalized[id] = normalizedEntry
  }
  return normalized
}

async function ensureCounterBufferCache(): Promise<CounterBufferMap> {
  if (_counterBufferCache) return _counterBufferCache
  _counterBufferCache = await readCounterBufferFromStorage()
  return _counterBufferCache
}

/**
 * Append a trivial (counter-only) patch for `wordId` into the durable
 * buffer. Subsequent calls for the same id merge on top of the previous
 * patch so only the latest counter snapshot survives — exactly what we
 * want when the periodic alarm finally flushes.
 */
export async function appendCounterPatch(
  wordId: string,
  patch: Partial<Word['stats']>,
): Promise<void> {
  if (!wordId) return
  const map = await ensureCounterBufferCache()
  const current = map[wordId]
  const stats = { ...(current?.stats ?? {}), ...patch }
  map[wordId] = {
    stats,
    updatedAt: Math.max(Date.now(), inferCounterUpdatedAt(stats), current?.updatedAt ?? 0),
    revision: (current?.revision ?? 0) + 1,
  }
  _counterBufferCache = map
  await chrome.storage.local.set({ [COUNTER_BUFFER_KEY]: map })
}

export async function readCounterBuffer(): Promise<CounterBufferMap> {
  const map = await ensureCounterBufferCache()
  // Return a shallow clone so callers cannot accidentally mutate the cache.
  const clone: CounterBufferMap = {}
  for (const [id, entry] of Object.entries(map)) {
    clone[id] = {
      stats: { ...entry.stats },
      updatedAt: entry.updatedAt,
      revision: entry.revision,
    }
  }
  return clone
}

export async function clearCounterBuffer(wordIds?: ReadonlyArray<string>): Promise<void> {
  if (!wordIds || wordIds.length === 0) {
    _counterBufferCache = {}
    await chrome.storage.local.set({ [COUNTER_BUFFER_KEY]: {} })
    return
  }
  const map = await ensureCounterBufferCache()
  for (const id of wordIds) {
    delete map[id]
  }
  _counterBufferCache = map
  await chrome.storage.local.set({ [COUNTER_BUFFER_KEY]: map })
}

export async function clearCounterBufferIfUnchanged(
  entries: ReadonlyArray<readonly [string, number]>,
): Promise<void> {
  if (entries.length === 0) return
  const map = await ensureCounterBufferCache()
  let changed = false
  for (const [id, revision] of entries) {
    if (map[id]?.revision === revision) {
      delete map[id]
      changed = true
    }
  }
  if (!changed) return
  _counterBufferCache = map
  await chrome.storage.local.set({ [COUNTER_BUFFER_KEY]: map })
}

export function invalidateCounterBufferCache(): void {
  _counterBufferCache = null
}

// ---------- chrome.storage change listener ----------
// Multiple Options/Quiz tabs may run in parallel; keep our in-memory
// caches consistent with whatever the latest writer persisted.

if (typeof chrome !== 'undefined' && chrome.storage?.onChanged) {
  chrome.storage.onChanged.addListener((changes, area) => {
    if (area !== 'local') return
    if (changes[LAST_SYNCED_STATS_KEY]) invalidateLastSyncedCache()
    if (changes[COUNTER_BUFFER_KEY]) invalidateCounterBufferCache()
  })
}

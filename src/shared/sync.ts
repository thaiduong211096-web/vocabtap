import {
  collection,
  doc,
  getDocs,
  setDoc,
  getDoc,
  writeBatch,
  query,
  limit,
} from 'firebase/firestore'
import {
  onAuthStateChanged,
  signInWithCredential,
  signOut,
  GoogleAuthProvider,
  type User,
  type Unsubscribe,
} from 'firebase/auth/web-extension'
import { db, auth, isConfigured, DICT_STORAGE_URL } from './firebase'
import { getWords, setWords, getSettings, setSettings, getDecks, setDecks } from './storage'
import { importEntries } from './db'
import { parseJsonDictFile } from './dictionary'
import type { Word, Settings, Deck } from './types'
import { DEFAULT_SETTINGS, DEFAULT_DECK_ID } from './types'
import { resolveAppLanguage } from './i18n'
import { isMilestoneChange, pickMilestoneSnapshot } from './syncMilestone'
import {
  chooseWordMergeCandidate,
  normalizeDeletedWordTombstones,
  type WordTombstone,
} from './syncMerge'
import {
  appendCounterPatch,
  clearCounterBufferIfUnchanged,
  getLastSyncedStats,
  readCounterBuffer,
  recordSyncedStats,
} from './syncCounterBuffer'

// ---- Types ----

export interface SyncStatus {
  uid: string | null
  email: string | null
  lastSyncAt: number | null   // timestamp
  syncedWordCount: number | null
  error: string | null
  dictDownloadProgress: number | null // 0-100 during download, null otherwise
}

export interface SyncDiagnosticEvent {
  at: number
  level: 'info' | 'warning' | 'error'
  code: string
}

export interface SyncDiagnostics {
  pendingWordCount: number
  pendingDeleteCount: number
  pendingSettings: boolean
  pendingDecks: boolean
  pendingCounterCount: number
  oldestQueueAgeMs: number | null
  restoreMeta: RestoreMeta | null
  lastError: string | null
  recentEvents: SyncDiagnosticEvent[]
}

type SyncListener = (status: SyncStatus) => void

// ---- State ----

let _status: SyncStatus = {
  uid: null,
  email: null,
  lastSyncAt: null,
  syncedWordCount: null,
  error: null,
  dictDownloadProgress: null,
}

const _listeners = new Set<SyncListener>()
let _authUnsubscribe: Unsubscribe | null = null
const DIRTY_WORD_IDS_KEY = 'syncDirtyWordIds'
const DELETED_WORD_IDS_KEY = 'syncDeletedWordIds'
const PENDING_SETTINGS_KEY = 'syncPendingSettings'
const PENDING_DECKS_KEY = 'syncPendingDecks'
const RESTORE_META_KEY = 'syncRestoreMeta'
const RESTORE_BACKUP_KEY = 'syncRestoreBackup'
const RESTORE_TEMP_KEY = 'syncRestoreTemp'
const RESTORE_COMMIT_MARKER_KEY = 'syncRestoreCommitMarker'
const SYNC_DEVICE_ID_KEY = 'syncDeviceId'
const SYNC_DIAGNOSTIC_EVENTS_KEY = 'syncDiagnosticEvents'
const SYNC_SCHEMA_VERSION = 3
let _dirtyMarkTimer: ReturnType<typeof setTimeout> | null = null
let _progressSyncTimer: ReturnType<typeof setTimeout> | null = null
const _pendingDirtyWordIds = new Set<string>()
const _pendingProgressById = new Map<string, Partial<Word['stats']>>()

// ---- Vocabulary delta queue (changed words / deleted ids) ----
// All Options-page edits and bulk imports flow through this debounced queue
// so we issue ONE Firestore write per word actually changed instead of
// re-pushing the entire vocabulary on every UI action. Pending deltas are
// also persisted in chrome.storage so a service-worker restart cannot lose
// them.
const _pendingChangedWordById = new Map<string, Word>()
const _pendingDeletedWordIds = new Set<string>()
let _vocabDeltaTimer: ReturnType<typeof setTimeout> | null = null
const VOCAB_DELTA_DEBOUNCE_MS = 1500

// ---- Settings push debounce ----
let _settingsTimer: ReturnType<typeof setTimeout> | null = null
let _pendingSettings: Settings | null = null
let _pendingDecks: Deck[] | null = null
const SETTINGS_DEBOUNCE_MS = 1500

type SyncLockOwner = 'manual' | 'alarm' | 'vocabDelta' | 'milestone' | 'counter' | 'restore' | 'settings' | 'decks'
let _syncLock: { owner: SyncLockOwner; startedAt: number; token: symbol } | null = null
const SYNC_LOCK_TIMEOUT_MS = 60_000
const RESTORE_LOCK_TIMEOUT_MS = 5 * 60_000

export type RestoreMode = 'merge' | 'authoritativeCloud'
export type RestorePhase =
  | 'preparing'
  | 'localBackupWritten'
  | 'cloudReadStarted'
  | 'cloudReadComplete'
  | 'localCommitStarted'
  | 'localCommitComplete'
  | 'queueCleanupStarted'
  | 'complete'

export interface RestoreMeta {
  restoreId: string
  mode: RestoreMode
  phase: RestorePhase
  ownerDeviceId: string
  startedAt: number
  updatedAt: number
  cloudReadCount?: number
  error?: string
}

interface RestoreBackup {
  restoreId: string
  createdAt: number
  words: Word[]
  settings: Settings
  decks: Deck[]
}

interface RestoreTempSnapshot {
  restoreId: string
  readAt: number
  words: Word[]
  settings: Partial<Settings>
  decks: Deck[]
}

interface RestoreCommitMarker {
  restoreId: string
  committedAt: number
  mode: RestoreMode
  wordCount: number
}

interface RestoreSession {
  restoreId: string
  mode: RestoreMode
}

function acquireSyncLock(owner: SyncLockOwner): symbol | null {
  const now = Date.now()
  if (_syncLock) {
    const timeout = _syncLock.owner === 'restore' ? RESTORE_LOCK_TIMEOUT_MS : SYNC_LOCK_TIMEOUT_MS
    if (now - _syncLock.startedAt < timeout) return null
  }
  const token = Symbol(owner)
  _syncLock = { owner, startedAt: now, token }
  return token
}

function releaseSyncLock(token: symbol): void {
  if (_syncLock?.token === token) _syncLock = null
}

function syncAlreadyRunningError(): Error {
  return new Error('Sync is already running.')
}

async function getSyncMessages() {
  const settings = await getSettings().catch(() => DEFAULT_SETTINGS)
  const lang = resolveAppLanguage(settings)
  return lang === 'en'
    ? {
        firebaseNotConfigured: 'Firebase is not configured.',
        cannotGetToken: 'Could not get token',
        signInFailed: 'Sign-in failed',
        cannotGetGoogleAccessToken: 'Could not get Google access token.',
        notSignedIn: 'Not signed in.',
        dictStorageUrlMissing: 'DICT_STORAGE_URL is not configured in firebase.ts.',
        cannotReadResponseStream: 'Could not read the response stream.',
        invalidDictionaryJson: 'Invalid dictionary file: could not parse JSON.',
        invalidDictionaryEmpty: 'Invalid or empty dictionary file.',
      }
    : {
        firebaseNotConfigured: 'Firebase chưa được cấu hình.',
        cannotGetToken: 'Không lấy được token',
        signInFailed: 'Đăng nhập thất bại',
        cannotGetGoogleAccessToken: 'Không lấy được access token từ Google.',
        notSignedIn: 'Chưa đăng nhập.',
        dictStorageUrlMissing: 'DICT_STORAGE_URL chưa được cấu hình trong firebase.ts.',
        cannotReadResponseStream: 'Không đọc được response stream.',
        invalidDictionaryJson: 'File từ điển không hợp lệ: không thể đọc JSON.',
        invalidDictionaryEmpty: 'File từ điển không hợp lệ hoặc rỗng.',
      }
}

function emit(patch: Partial<SyncStatus>) {
  _status = { ..._status, ...patch }
  for (const fn of _listeners) fn(_status)
}

export function getSyncStatus(): SyncStatus {
  return _status
}

export function onSyncStatusChanged(fn: SyncListener): () => void {
  _listeners.add(fn)
  fn(_status) // immediate call with current state
  return () => _listeners.delete(fn)
}

function normalizeDiagnosticEvents(raw: unknown): SyncDiagnosticEvent[] {
  if (!Array.isArray(raw)) return []
  return raw.flatMap((event): SyncDiagnosticEvent[] => {
    if (!event || typeof event !== 'object' || Array.isArray(event)) return []
    const item = event as Partial<SyncDiagnosticEvent>
    if (item.level !== 'info' && item.level !== 'warning' && item.level !== 'error') return []
    if (typeof item.code !== 'string' || !item.code) return []
    return [{
      at: typeof item.at === 'number' && Number.isFinite(item.at) ? item.at : Date.now(),
      level: item.level,
      code: item.code,
    }]
  })
}

async function recordDiagnosticEvent(level: SyncDiagnosticEvent['level'], code: string): Promise<void> {
  const result = await chrome.storage.local.get(SYNC_DIAGNOSTIC_EVENTS_KEY)
  const events = normalizeDiagnosticEvents(result[SYNC_DIAGNOSTIC_EVENTS_KEY])
  events.push({ at: Date.now(), level, code })
  await chrome.storage.local.set({ [SYNC_DIAGNOSTIC_EVENTS_KEY]: events.slice(-10) })
}

async function readPendingQueueSnapshot(): Promise<{
  dirtyIds: string[]
  tombstones: WordTombstone[]
  pendingSettings: Settings | null
  pendingDecks: Deck[] | null
  recentEvents: SyncDiagnosticEvent[]
}> {
  const result = await chrome.storage.local.get([
    DIRTY_WORD_IDS_KEY,
    DELETED_WORD_IDS_KEY,
    PENDING_SETTINGS_KEY,
    PENDING_DECKS_KEY,
    SYNC_DIAGNOSTIC_EVENTS_KEY,
  ])
  const dirtyIds = Array.isArray(result[DIRTY_WORD_IDS_KEY])
    ? result[DIRTY_WORD_IDS_KEY].filter((id): id is string => typeof id === 'string' && !!id)
    : []
  return {
    dirtyIds: Array.from(new Set(dirtyIds)),
    tombstones: normalizeDeletedWordTombstones(result[DELETED_WORD_IDS_KEY]),
    pendingSettings: normalizePendingSettings(result[PENDING_SETTINGS_KEY]),
    pendingDecks: normalizePendingDecks(result[PENDING_DECKS_KEY]),
    recentEvents: normalizeDiagnosticEvents(result[SYNC_DIAGNOSTIC_EVENTS_KEY]),
  }
}

export async function getSyncDiagnostics(): Promise<SyncDiagnostics> {
  const [snapshot, counterBuffer, restoreMeta] = await Promise.all([
    readPendingQueueSnapshot(),
    readCounterBuffer().catch(() => ({})),
    getRestoreMeta(),
  ])
  const now = Date.now()
  const queueAges = snapshot.tombstones
    .map((entry) => entry.deletedAt)
    .filter((deletedAt) => deletedAt > 0)
    .map((deletedAt) => now - deletedAt)
  return {
    pendingWordCount: snapshot.dirtyIds.length,
    pendingDeleteCount: snapshot.tombstones.length,
    pendingSettings: !!snapshot.pendingSettings,
    pendingDecks: !!snapshot.pendingDecks,
    pendingCounterCount: Object.keys(counterBuffer).length,
    oldestQueueAgeMs: queueAges.length > 0 ? Math.max(...queueAges) : null,
    restoreMeta,
    lastError: _status.error,
    recentEvents: snapshot.recentEvents,
  }
}

// ---- Auth ----

// Firefox can ignore Chromium-only manifest.oauth2; keep a safe runtime fallback.
const FALLBACK_OAUTH_CLIENT_ID = '556564025284-rafttcdmf5htm838s3ttm4674ehnl9qj.apps.googleusercontent.com'

function getManifestOAuthClientId(): string | null {
  const manifest = chrome.runtime.getManifest() as chrome.runtime.ManifestV3 & {
    oauth2?: { client_id?: string }
  }
  const clientId = manifest.oauth2?.client_id?.trim()
  return clientId || FALLBACK_OAUTH_CLIENT_ID
}

async function getGoogleTokenFromIdentityApi(cannotGetTokenMessage: string): Promise<string> {
  if (!chrome.identity?.getAuthToken) {
    throw new Error(cannotGetTokenMessage)
  }

  return await new Promise<string>((resolve, reject) => {
    chrome.identity.getAuthToken({ interactive: true }, (token) => {
      if (chrome.runtime.lastError || !token) {
        reject(new Error(chrome.runtime.lastError?.message ?? cannotGetTokenMessage))
      } else {
        resolve(token)
      }
    })
  })
}

function extractAccessTokenFromResponseUrl(responseUrl: string): string | null {
  const parsed = new URL(responseUrl)
  const hashParams = new URLSearchParams(parsed.hash.startsWith('#') ? parsed.hash.slice(1) : parsed.hash)
  return hashParams.get('access_token') ?? parsed.searchParams.get('access_token')
}

async function getGoogleTokenFromWebAuthFlow(
  clientId: string,
  signInFailedMessage: string,
): Promise<string> {
  if (!chrome.identity?.launchWebAuthFlow || !chrome.identity?.getRedirectURL) {
    throw new Error(signInFailedMessage)
  }

  const scopes = 'openid email profile'
  const redirectCandidates = [
    chrome.identity.getRedirectURL('oauth2'),
    chrome.identity.getRedirectURL(),
  ].filter((url, index, arr) => url && arr.indexOf(url) === index)

  const isRedirectMismatchError = (message: string) =>
    message.toLowerCase().includes('redirect_uri_mismatch')

  let lastErrorMessage: string | null = null

  for (let i = 0; i < redirectCandidates.length; i += 1) {
    const redirectUrl = redirectCandidates[i]
    const authUrl =
      'https://accounts.google.com/o/oauth2/v2/auth' +
      `?client_id=${encodeURIComponent(clientId)}` +
      `&response_type=token` +
      `&redirect_uri=${encodeURIComponent(redirectUrl)}` +
      `&scope=${encodeURIComponent(scopes)}`

    try {
      const responseUrl = await new Promise<string>((resolve, reject) => {
        chrome.identity.launchWebAuthFlow({ url: authUrl, interactive: true }, (callbackUrl) => {
          if (chrome.runtime.lastError || !callbackUrl) {
            reject(new Error(chrome.runtime.lastError?.message ?? signInFailedMessage))
          } else {
            resolve(callbackUrl)
          }
        })
      })

      const accessToken = extractAccessTokenFromResponseUrl(responseUrl)
      if (!accessToken) throw new Error('missing_access_token')
      return accessToken
    } catch (err) {
      const message = err instanceof Error ? err.message : String(err)
      lastErrorMessage = message

      const hasNextCandidate = i < redirectCandidates.length - 1
      if (hasNextCandidate && isRedirectMismatchError(message)) {
        continue
      }
      throw err
    }
  }

  throw new Error(lastErrorMessage ?? signInFailedMessage)
}

/** Sign in via Chrome identity API ? Firebase credential
 *  - Prefer identity.getAuthToken when available.
 *  - Fallback to launchWebAuthFlow for Chromium/Firefox browsers.
 */
export async function signInWithGoogle(): Promise<void> {
  const messages = await getSyncMessages()
  if (!isConfigured) throw new Error(messages.firebaseNotConfigured)

  if (!chrome.identity) throw new Error('Browser does not support extension identity APIs.')
  const clientId = getManifestOAuthClientId()
  if (!clientId) throw new Error('Missing oauth2.client_id in manifest.')

  let accessToken: string | null = null

  const getAuthTokenFn = (chrome.identity as { getAuthToken?: typeof chrome.identity.getAuthToken }).getAuthToken
  if (typeof getAuthTokenFn === 'function') {
    try {
      accessToken = await getGoogleTokenFromIdentityApi(messages.cannotGetToken)
    } catch {
      // Fallback below.
    }
  }

  if (!accessToken) {
    try {
      accessToken = await getGoogleTokenFromWebAuthFlow(clientId, messages.signInFailed)
    } catch (err) {
      if (err instanceof Error && err.message === 'missing_access_token') {
        throw new Error(messages.cannotGetGoogleAccessToken)
      }
      throw err
    }
  }

  if (!accessToken) throw new Error(messages.cannotGetGoogleAccessToken)
  const credential = GoogleAuthProvider.credential(null, accessToken)
  await signInWithCredential(auth, credential)
}

export async function signOutGoogle(): Promise<void> {
  if (!isConfigured) return
  await signOut(auth)
  emit({ uid: null, email: null, lastSyncAt: null, syncedWordCount: null, error: null })
}

/** Call once when Options page loads — sets up auth listener */
export function initSync(): void {
  if (!isConfigured) return
  if (_authUnsubscribe) return

  _authUnsubscribe = onAuthStateChanged(auth, async (user: User | null) => {
    if (!user) {
      emit({ uid: null, email: null, syncedWordCount: null })
      return
    }
    emit({ uid: user.uid, email: user.email, error: null })

    // Restore last sync info from local storage
    const stored = await chrome.storage.local.get('syncMeta')
    const meta = stored['syncMeta'] as { lastSyncAt?: number } | undefined
    if (meta?.lastSyncAt) emit({ lastSyncAt: meta.lastSyncAt })

  })
}

async function waitForAuthenticatedUser(): Promise<User | null> {
  if (!isConfigured) return null
  const authWithReady = auth as typeof auth & { authStateReady?: () => Promise<void> }
  if (typeof authWithReady.authStateReady === 'function') {
    await authWithReady.authStateReady()
    return auth.currentUser
  }

  if (auth.currentUser) return auth.currentUser

  return await new Promise<User | null>((resolve) => {
    const unsub = onAuthStateChanged(auth, (user) => {
      unsub()
      resolve(user)
    })
  })
}

function isRestorePhase(value: unknown): value is RestorePhase {
  return value === 'preparing'
    || value === 'localBackupWritten'
    || value === 'cloudReadStarted'
    || value === 'cloudReadComplete'
    || value === 'localCommitStarted'
    || value === 'localCommitComplete'
    || value === 'queueCleanupStarted'
    || value === 'complete'
}

function normalizeRestoreMeta(raw: unknown): RestoreMeta | null {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return null
  const meta = raw as Partial<RestoreMeta>
  if (typeof meta.restoreId !== 'string' || !meta.restoreId) return null
  if (meta.mode !== 'merge' && meta.mode !== 'authoritativeCloud') return null
  if (!isRestorePhase(meta.phase)) return null
  if (typeof meta.ownerDeviceId !== 'string' || !meta.ownerDeviceId) return null
  const startedAt = typeof meta.startedAt === 'number' && Number.isFinite(meta.startedAt) ? meta.startedAt : 0
  const updatedAt = typeof meta.updatedAt === 'number' && Number.isFinite(meta.updatedAt) ? meta.updatedAt : startedAt
  return {
    restoreId: meta.restoreId,
    mode: meta.mode,
    phase: meta.phase,
    ownerDeviceId: meta.ownerDeviceId,
    startedAt,
    updatedAt,
    cloudReadCount: typeof meta.cloudReadCount === 'number' && Number.isFinite(meta.cloudReadCount) ? meta.cloudReadCount : undefined,
    error: typeof meta.error === 'string' ? meta.error : undefined,
  }
}

export async function getRestoreMeta(): Promise<RestoreMeta | null> {
  const result = await chrome.storage.local.get(RESTORE_META_KEY)
  return normalizeRestoreMeta(result[RESTORE_META_KEY])
}

async function getOrCreateDeviceId(): Promise<string> {
  const result = await chrome.storage.local.get(SYNC_DEVICE_ID_KEY)
  const existing = result[SYNC_DEVICE_ID_KEY]
  if (typeof existing === 'string' && existing) return existing
  const next = crypto.randomUUID()
  await chrome.storage.local.set({ [SYNC_DEVICE_ID_KEY]: next })
  return next
}

async function writeRestoreMeta(meta: RestoreMeta): Promise<void> {
  await chrome.storage.local.set({ [RESTORE_META_KEY]: meta })
}

async function updateRestoreMeta(restoreId: string, patch: Partial<RestoreMeta>): Promise<void> {
  const current = await getRestoreMeta()
  if (!current || current.restoreId !== restoreId) return
  await writeRestoreMeta({ ...current, ...patch, restoreId, updatedAt: Date.now() })
}

async function writeRestoreBackup(restoreId: string): Promise<void> {
  const [words, settings, decks] = await Promise.all([getWords(), getSettings(), getDecks()])
  const backup: RestoreBackup = { restoreId, createdAt: Date.now(), words, settings, decks }
  await chrome.storage.local.set({ [RESTORE_BACKUP_KEY]: backup })
}

async function writeRestoreTemp(snapshot: RestoreTempSnapshot): Promise<void> {
  await chrome.storage.local.set({ [RESTORE_TEMP_KEY]: snapshot })
}

async function writeRestoreCommitMarker(marker: RestoreCommitMarker): Promise<void> {
  await chrome.storage.local.set({ [RESTORE_COMMIT_MARKER_KEY]: marker })
}

async function finishRestoreCleanup(restoreId: string): Promise<void> {
  await chrome.storage.local.remove([RESTORE_META_KEY, RESTORE_BACKUP_KEY, RESTORE_TEMP_KEY, RESTORE_COMMIT_MARKER_KEY])
  console.info('[VocabTap:sync] restore cleanup complete', { restoreId })
}

export async function clearRestoreRecovery(): Promise<void> {
  await chrome.storage.local.remove([RESTORE_META_KEY, RESTORE_BACKUP_KEY, RESTORE_TEMP_KEY, RESTORE_COMMIT_MARKER_KEY])
}

export async function restoreLocalBackup(): Promise<void> {
  const result = await chrome.storage.local.get(RESTORE_BACKUP_KEY)
  const backup = result[RESTORE_BACKUP_KEY] as RestoreBackup | undefined
  if (!backup || !Array.isArray(backup.words) || !backup.settings || !Array.isArray(backup.decks)) {
    throw new Error('No restore backup is available.')
  }
  await setWords(backup.words)
  await setSettings(backup.settings)
  await setDecks(backup.decks)
  await clearRestoreRecovery()
}

// ---- Merge vocabulary ----

export function mergeVocabulary(local: Word[], cloud: Word[], tombstones: WordTombstone[] = []): Word[] {
  const byId = new Map<string, Word>()
  const ids = new Set<string>()
  const localById = new Map(local.map((w) => [w.id, w]))
  const cloudById = new Map(cloud.map((w) => [w.id, w]))
  const tombstoneById = new Map(tombstones.map((t) => [t.id, t]))
  for (const w of local) ids.add(w.id)
  for (const w of cloud) ids.add(w.id)
  for (const tombstone of tombstones) ids.add(tombstone.id)

  for (const id of Array.from(ids).toSorted((a, b) => a.localeCompare(b))) {
    const localWord = localById.get(id)
    const cloudWord = cloudById.get(id)
    const tombstone = tombstoneById.get(id)
    const winner = chooseWordMergeCandidate([
      ...(localWord ? [{ kind: 'upsert' as const, word: localWord, source: 'local' as const }] : []),
      ...(cloudWord ? [{ kind: 'upsert' as const, word: cloudWord, source: 'cloud' as const }] : []),
      ...(tombstone ? [{ kind: 'delete' as const, tombstone, source: 'tombstone' as const }] : []),
    ])
    if (winner?.kind === 'upsert') byId.set(id, winner.word)
  }

  // Step 1.5: assign missing deckId to default deck (old backups/imports)
  for (const [id, w] of byId) {
    if (!w.deckId) byId.set(id, { ...w, deckId: DEFAULT_DECK_ID })
  }

  // Step 2: dedup semantically identical entries scoped by (deckId, word, reading, definition)
  const byWord = new Map<string, Word>()
  const buildDedupKey = (word: Word): string => {
    const normalize = (value: string | undefined) => (value ?? '').trim().toLowerCase()
    return [
      word.deckId || DEFAULT_DECK_ID,
      normalize(word.word),
      normalize(word.reading),
      normalize(word.definition),
    ].join('||')
  }
  for (const w of byId.values()) {
    const dedupKey = buildDedupKey(w)
    const existing = byWord.get(dedupKey)
    if (!existing) {
      byWord.set(dedupKey, w)
      continue
    }

    const wTotal = (w.stats?.correctCount ?? 0) + (w.stats?.wrongCount ?? 0)
    const eTotal = (existing.stats?.correctCount ?? 0) + (existing.stats?.wrongCount ?? 0)
    const wRep = w.stats?.repetitions ?? 0
    const eRep = existing.stats?.repetitions ?? 0
    const wAt = w.stats?.lastReviewedAt ?? 0
    const eAt = existing.stats?.lastReviewedAt ?? 0
    const wResetAt = w.stats?.progressResetAt ?? 0
    const eResetAt = existing.stats?.progressResetAt ?? 0

    const wHasProgress = wTotal > 0 || wRep > 0 || wAt > 0
    const eHasProgress = eTotal > 0 || eRep > 0 || eAt > 0

    let winner: Word
    let loser: Word
    if (wResetAt !== eResetAt) {
      winner = wResetAt > eResetAt ? w : existing
      loser = winner === w ? existing : w
    } else if (!eHasProgress && !wHasProgress) {
      // Both fresh — keep newer by createdAt
      winner = w.createdAt > existing.createdAt ? w : existing
      loser  = w.createdAt > existing.createdAt ? existing : w
    } else if (
      wTotal > eTotal ||
      (wTotal === eTotal && wRep > eRep) ||
      (wTotal === eTotal && wRep === eRep && wAt > eAt)
    ) {
      winner = w
      loser  = existing
    } else {
      winner = existing
      loser  = w
    }

    // Merge safe metadata from loser into winner (never overwrite progress fields)
    byWord.set(dedupKey, {
      ...loser,
      ...winner,
      id: winner.id,
    })
  }

  return Array.from(byWord.values())
}

function pickNewerSettings(local: Settings, cloud: Partial<Settings>): Settings {
  const localUpdatedAt = typeof local.updatedAt === 'number' ? local.updatedAt : 0
  const cloudUpdatedAt = typeof cloud.updatedAt === 'number' ? cloud.updatedAt : 0
  return cloudUpdatedAt > localUpdatedAt
    ? { ...DEFAULT_SETTINGS, ...cloud }
    : { ...DEFAULT_SETTINGS, ...local }
}

function mergeDecks(local: Deck[], cloud: Deck[]): Deck[] {
  const byId = new Map<string, Deck>()
  for (const d of local) byId.set(d.id, d)
  for (const d of cloud) {
    const existing = byId.get(d.id)
    if (!existing) {
      byId.set(d.id, d)
    } else {
      if ((d.updatedAt ?? 0) > (existing.updatedAt ?? 0)) {
        byId.set(d.id, d)
      }
    }
  }
  return Array.from(byId.values())
}

async function mergeAndSync(uid: string, restoreSession?: RestoreSession): Promise<void> {
  // Flush any pending per-edit deltas first so the cloud snapshot we read
  // already reflects in-flight client edits — otherwise we could overwrite
  // an unsynced local edit with its older cloud counterpart during merge.
  try { await flushPendingVocabularyDeltaUnlocked() } catch { /* ignore */ }
  try { await flushPendingSettingsPushUnlocked() } catch { /* ignore */ }
  try { await flushPendingDecksPushUnlocked() } catch { /* ignore */ }

  const [localWords, localSettings, localDecks] = await Promise.all([getWords(), getSettings(), getDecks()])

  if (restoreSession) await updateRestoreMeta(restoreSession.restoreId, { phase: 'cloudReadStarted' })

  // Pull cloud data — this is the EXPENSIVE path (one Firestore read per
  // word in the user's vocabulary). Only call when the user explicitly
  // requested a restore/full merge.
  const vocabRef = collection(db, 'users', uid, 'vocabulary')
  const snap = await getDocs(vocabRef)
  const cloudWords: Word[] = snap.docs.map((d) => d.data() as Word)
  console.info('[VocabTap:sync] mergeAndSync pulled vocabulary', {
    uid,
    cloudWordCount: cloudWords.length,
    localWordCount: localWords.length,
  })
  const cloudWordById = new Map<string, Word>()
  for (const w of cloudWords) cloudWordById.set(w.id, w)

  const settingsRef = doc(db, 'users', uid, 'settings', 'data')
  const settingsSnap = await getDoc(settingsRef)
  const cloudSettings = settingsSnap.exists()
    ? (settingsSnap.data() as Partial<Settings>)
    : {}

  const decksRef = doc(db, 'users', uid, 'settings', 'decks')
  const decksSnap = await getDoc(decksRef)
  const cloudDecks: Deck[] = decksSnap.exists()
    ? ((decksSnap.data() as { decks?: Deck[] }).decks ?? [])
    : []

  if (restoreSession) {
    await writeRestoreTemp({
      restoreId: restoreSession.restoreId,
      readAt: Date.now(),
      words: cloudWords,
      settings: cloudSettings,
      decks: cloudDecks,
    })
    await updateRestoreMeta(restoreSession.restoreId, {
      phase: 'cloudReadComplete',
      cloudReadCount: cloudWords.length,
    })
  }

  // Merge
  const pendingTombstones = await getDeletedWordTombstones()
  const mergedWords = restoreSession?.mode === 'authoritativeCloud'
    ? cloudWords
    : mergeVocabulary(localWords, cloudWords, pendingTombstones)
  const mergedSettings = restoreSession?.mode === 'authoritativeCloud'
    ? { ...DEFAULT_SETTINGS, ...cloudSettings }
    : pickNewerSettings(localSettings, cloudSettings)
  const mergedDecks = restoreSession?.mode === 'authoritativeCloud'
    ? cloudDecks
    : mergeDecks(localDecks, cloudDecks)

  // Save merged locally
  if (restoreSession) await updateRestoreMeta(restoreSession.restoreId, { phase: 'localCommitStarted' })
  await setWords(mergedWords)
  await setSettings(mergedSettings)
  await setDecks(mergedDecks)
  if (restoreSession) {
    await writeRestoreCommitMarker({
      restoreId: restoreSession.restoreId,
      committedAt: Date.now(),
      mode: restoreSession.mode,
      wordCount: mergedWords.length,
    })
    await updateRestoreMeta(restoreSession.restoreId, { phase: 'localCommitComplete' })
  }

  // Push only the diff back to cloud — words missing from cloud or whose
  // serialised payload differs. mergeVocabulary keeps every cloud word so
  // there is no delete branch here; explicit deletes flow through the
  // tombstone queue instead.
  const wordsToPush: Word[] = []
  for (const w of mergedWords) {
    const cloudVersion = cloudWordById.get(w.id)
    if (!cloudVersion) {
      wordsToPush.push(w)
      continue
    }
    if (!sameWordPayload(cloudVersion, w)) {
      wordsToPush.push(w)
    }
  }
  if (wordsToPush.length > 0) {
    await queueVocabularyDelta({ changed: wordsToPush })
    await flushPendingVocabularyDeltaUnlocked()
  }
  // Drain any tombstones the periodic sync might have missed.
  const pendingDeletes = pendingTombstones.map((entry) => entry.id)
  if (pendingDeletes.length > 0) {
    const CHUNK = 400
    for (let i = 0; i < pendingDeletes.length; i += CHUNK) {
      const batch = writeBatch(db)
      for (const id of pendingDeletes.slice(i, i + CHUNK)) {
        batch.delete(doc(db, 'users', uid, 'vocabulary', id))
      }
      await batch.commit()
    }
    await clearDeletedWordIds(pendingDeletes)
  }

  // Settings/decks: only push when the local copy is the winner. Otherwise
  // cloud already has the chosen values and a write would be wasted.
  const localSettingsWon = restoreSession?.mode === 'authoritativeCloud'
    ? false
    : (localSettings.updatedAt ?? 0) >= (typeof cloudSettings.updatedAt === 'number' ? cloudSettings.updatedAt : 0)
  if (localSettingsWon) {
    await setDoc(settingsRef, stripUndefined(mergedSettings), { merge: true })
  }
  if (decksDiffer(cloudDecks, mergedDecks)) {
    await setDoc(decksRef, stripUndefined({ decks: mergedDecks }))
  }

  // Seed the milestone snapshot from the merged dataset so the per-attempt
  // routeProgressPatch path knows what's already in cloud and can skip
  // counter-only patches from now on. Without this, every word would look
  // like a "first-ever" milestone and defeat the optimisation right after
  // a restore.
  await recordSyncedStats(
    mergedWords.map(word => [word.id, pickMilestoneSnapshot(word.stats)] as const),
  )

  if (restoreSession) await updateRestoreMeta(restoreSession.restoreId, { phase: 'queueCleanupStarted' })
  const now = Date.now()
  await chrome.storage.local.set({ syncMeta: { lastSyncAt: now } })
  emit({ lastSyncAt: now, syncedWordCount: mergedWords.length, error: null })
  if (restoreSession) {
    await updateRestoreMeta(restoreSession.restoreId, { phase: 'complete' })
    await recordDiagnosticEvent('info', 'restore_complete')
    await finishRestoreCleanup(restoreSession.restoreId)
  }
  console.info('[VocabTap:sync] mergeAndSync done', {
    uid,
    pushedWords: wordsToPush.length,
    deletedTombstones: pendingDeletes.length,
    settingsPushed: localSettingsWon,
    decksPushed: decksDiffer(cloudDecks, mergedDecks),
    finalLocalCount: mergedWords.length,
  })
}

// Cheap structural compare for two Words. We only need to know whether the
// cloud copy is byte-identical to the merged copy so the manual sync path
// can skip a redundant write. Using JSON.stringify is fine here because
// every payload comes through stripUndefined / sanitizeWords so key order
// is stable.
function sameWordPayload(a: Word, b: Word): boolean {
  if (a === b) return true
  try {
    return JSON.stringify(stripUndefined(a)) === JSON.stringify(stripUndefined(b))
  } catch {
    return false
  }
}

function decksDiffer(a: Deck[], b: Deck[]): boolean {
  if (a.length !== b.length) return true
  const aSorted = a.toSorted((x, y) => x.id.localeCompare(y.id))
  const bSorted = b.toSorted((x, y) => x.id.localeCompare(y.id))
  for (let i = 0; i < aSorted.length; i++) {
    if (JSON.stringify(stripUndefined(aSorted[i])) !== JSON.stringify(stripUndefined(bSorted[i]))) return true
  }
  return false
}

// ---- Push (debounced) ----

/** Push settings immediately to cloud (merge into existing doc, newest wins by updatedAt) */
async function persistPendingSettings(settings: Settings): Promise<void> {
  _pendingSettings = settings
  await chrome.storage.local.set({ [PENDING_SETTINGS_KEY]: stripUndefined(settings) })
}

function normalizePendingSettings(raw: unknown): Settings | null {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return null
  return { ...DEFAULT_SETTINGS, ...(raw as Partial<Settings>) }
}

async function readPendingSettings(): Promise<Settings | null> {
  if (_pendingSettings) return _pendingSettings
  const result = await chrome.storage.local.get(PENDING_SETTINGS_KEY)
  const pending = normalizePendingSettings(result[PENDING_SETTINGS_KEY])
  _pendingSettings = pending
  return pending
}

function sameSettingsPayload(a: Settings, b: Settings): boolean {
  try {
    return JSON.stringify(stripUndefined(a)) === JSON.stringify(stripUndefined(b))
  } catch {
    return false
  }
}

async function clearPendingSettingsIfUnchanged(settings: Settings): Promise<void> {
  const result = await chrome.storage.local.get(PENDING_SETTINGS_KEY)
  const pending = normalizePendingSettings(result[PENDING_SETTINGS_KEY])
  if (!pending) {
    if (_pendingSettings && sameSettingsPayload(_pendingSettings, settings)) _pendingSettings = null
    return
  }
  if (!sameSettingsPayload(pending, settings)) {
    _pendingSettings = pending
    return
  }
  _pendingSettings = null
  await chrome.storage.local.remove(PENDING_SETTINGS_KEY)
}

async function pushSettingsSnapshotUnlocked(settings: Settings): Promise<void> {
  if (!isConfigured || !auth.currentUser) return
  const uid = auth.currentUser.uid
  const settingsRef = doc(db, 'users', uid, 'settings', 'data')
  await setDoc(settingsRef, stripUndefined(settings), { merge: true })
}

async function pushSettingsNowUnlocked(settings: Settings): Promise<void> {
  await persistPendingSettings(settings)
  await pushSettingsSnapshotUnlocked(settings)
  await clearPendingSettingsIfUnchanged(settings)
}

export async function pushSettingsNow(settings: Settings): Promise<void> {
  const token = acquireSyncLock('settings')
  if (!token) {
    await pushSettings(settings)
    return
  }
  try {
    await pushSettingsNowUnlocked(settings)
  } finally {
    releaseSyncLock(token)
  }
}

/**
 * Debounced settings push — preferred for any per-toggle UI handler. Multiple
 * rapid `save(patch)` calls coalesce into a single Firestore write after
 * SETTINGS_DEBOUNCE_MS of inactivity, dramatically lowering write counts when
 * the user flips several toggles in succession.
 */
export async function pushSettings(settings: Settings): Promise<void> {
  await persistPendingSettings(settings)
  if (!isConfigured || !auth.currentUser) return
  if (_settingsTimer) clearTimeout(_settingsTimer)
  _settingsTimer = setTimeout(() => {
    _settingsTimer = null
    flushPendingSettingsPush().catch((err) =>
      emit({ error: err instanceof Error ? err.message : String(err) }),
    )
  }, SETTINGS_DEBOUNCE_MS)
}

async function flushPendingSettingsPushUnlocked(): Promise<void> {
  if (_settingsTimer) {
    clearTimeout(_settingsTimer)
    _settingsTimer = null
  }
  const next = await readPendingSettings()
  if (!next) return
  if (!isConfigured || !auth.currentUser) return
  await pushSettingsSnapshotUnlocked(next)
  await clearPendingSettingsIfUnchanged(next)
}

export async function flushPendingSettingsPush(): Promise<void> {
  const token = acquireSyncLock('settings')
  if (!token) {
    if ((await readPendingSettings()) && !_settingsTimer) {
      _settingsTimer = setTimeout(() => {
        _settingsTimer = null
        void flushPendingSettingsPush()
      }, SETTINGS_DEBOUNCE_MS)
    }
    return
  }
  try {
    await flushPendingSettingsPushUnlocked()
  } finally {
    releaseSyncLock(token)
  }
}

async function persistPendingDecks(decks: Deck[]): Promise<void> {
  _pendingDecks = decks
  await chrome.storage.local.set({ [PENDING_DECKS_KEY]: stripUndefined({ decks }) })
}

function normalizePendingDecks(raw: unknown): Deck[] | null {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return null
  const decks = (raw as { decks?: unknown }).decks
  return Array.isArray(decks) ? (decks as Deck[]) : null
}

async function readPendingDecks(): Promise<Deck[] | null> {
  if (_pendingDecks) return _pendingDecks
  const result = await chrome.storage.local.get(PENDING_DECKS_KEY)
  const pending = normalizePendingDecks(result[PENDING_DECKS_KEY])
  _pendingDecks = pending
  return pending
}

async function clearPendingDecksIfUnchanged(decks: Deck[]): Promise<void> {
  const result = await chrome.storage.local.get(PENDING_DECKS_KEY)
  const pending = normalizePendingDecks(result[PENDING_DECKS_KEY])
  if (!pending) {
    if (_pendingDecks && !decksDiffer(_pendingDecks, decks)) _pendingDecks = null
    return
  }
  if (decksDiffer(pending, decks)) {
    _pendingDecks = pending
    return
  }
  _pendingDecks = null
  await chrome.storage.local.remove(PENDING_DECKS_KEY)
}

async function pushDecksSnapshotUnlocked(decks: Deck[]): Promise<void> {
  if (!isConfigured || !auth.currentUser) return
  const uid = auth.currentUser.uid
  const decksRef = doc(db, 'users', uid, 'settings', 'decks')
  await setDoc(decksRef, stripUndefined({ decks }))
}

async function flushPendingDecksPushUnlocked(): Promise<void> {
  const next = await readPendingDecks()
  if (!next) return
  if (!isConfigured || !auth.currentUser) return
  await pushDecksSnapshotUnlocked(next)
  await clearPendingDecksIfUnchanged(next)
}

export async function pushDecks(decks: Deck[]): Promise<void> {
  await persistPendingDecks(decks)
  if (!isConfigured || !auth.currentUser) return
  const token = acquireSyncLock('decks')
  if (!token) return
  try {
    await flushPendingDecksPushUnlocked()
  } finally {
    releaseSyncLock(token)
  }
}

export async function flushPendingDecksPush(): Promise<void> {
  const token = acquireSyncLock('decks')
  if (!token) return
  try {
    await flushPendingDecksPushUnlocked()
  } finally {
    releaseSyncLock(token)
  }
}

async function getDirtyWordIds(): Promise<string[]> {
  const result = await chrome.storage.local.get(DIRTY_WORD_IDS_KEY)
  const ids = result[DIRTY_WORD_IDS_KEY]
  return Array.isArray(ids) ? ids.filter((id): id is string => typeof id === 'string') : []
}

async function setDirtyWordIds(ids: string[]): Promise<void> {
  await chrome.storage.local.set({ [DIRTY_WORD_IDS_KEY]: Array.from(new Set(ids)) })
}

async function markWordDirty(wordId: string): Promise<void> {
  const ids = await getDirtyWordIds()
  if (!ids.includes(wordId)) {
    await setDirtyWordIds([...ids, wordId])
  }
}

async function getDeletedWordTombstones(): Promise<WordTombstone[]> {
  const result = await chrome.storage.local.get(DELETED_WORD_IDS_KEY)
  return normalizeDeletedWordTombstones(result[DELETED_WORD_IDS_KEY])
}

async function getDeletedWordIds(): Promise<string[]> {
  return (await getDeletedWordTombstones()).map((entry) => entry.id)
}

async function setDeletedWordTombstones(tombstones: WordTombstone[]): Promise<void> {
  const compacted = normalizeDeletedWordTombstones(tombstones)
  await chrome.storage.local.set({ [DELETED_WORD_IDS_KEY]: Object.fromEntries(compacted.map((entry) => [entry.id, entry])) })
}

async function clearDeletedWordIds(wordIds: string[]): Promise<void> {
  if (wordIds.length === 0) return
  const remove = new Set(wordIds)
  const tombstones = await getDeletedWordTombstones()
  await setDeletedWordTombstones(tombstones.filter(entry => !remove.has(entry.id)))
}

function scheduleDirtyWordMark(wordId: string): void {
  if (!wordId) return
  _pendingDirtyWordIds.add(wordId)
  if (_dirtyMarkTimer) clearTimeout(_dirtyMarkTimer)
  _dirtyMarkTimer = setTimeout(() => {
    _dirtyMarkTimer = null
    void flushPendingDirtyWordMarks()
  }, 1000)
}

async function flushPendingDirtyWordMarks(): Promise<void> {
  if (_dirtyMarkTimer) {
    clearTimeout(_dirtyMarkTimer)
    _dirtyMarkTimer = null
  }
  if (_pendingDirtyWordIds.size === 0) return
  const pending = Array.from(_pendingDirtyWordIds)
  _pendingDirtyWordIds.clear()
  const ids = await getDirtyWordIds()
  await setDirtyWordIds([...ids, ...pending])
}

async function clearDirtyWordIds(wordIds: string[]): Promise<void> {
  if (wordIds.length === 0) return
  const remove = new Set(wordIds)
  const ids = await getDirtyWordIds()
  await setDirtyWordIds(ids.filter(id => !remove.has(id)))
}

export async function updateWordProgressInCloud(
  wordId: string,
  progressPatch: Partial<Word['stats']>,
): Promise<void> {
  if (!wordId) return
  if (!isConfigured || !auth.currentUser) {
    // Even when not signed in, we still buffer counter-only patches so a
    // later sign-in flushes them. But we skip the dirty-mark path entirely
    // because pushDirtyWordsForUser would push the FULL word (including
    // counters) and defeat the milestone gate. Buffer instead.
    await routeProgressPatch(wordId, progressPatch)
    return
  }
  await routeProgressPatch(wordId, progressPatch)
}

/**
 * Decide whether a per-attempt progress patch should be pushed to Firestore
 * immediately (milestone) or buffered for the periodic counter-flush
 * alarm (trivial counter update). The decision is made against the
 * snapshot that was last successfully synced for this word — pure
 * `correctCount`/`wrongCount`/`lastReviewedAt` increments fall on the
 * trivial side and never touch the dirty-id queue.
 */
async function routeProgressPatch(
  wordId: string,
  progressPatch: Partial<Word['stats']>,
): Promise<void> {
  const lastSynced = await getLastSyncedStats(wordId)
  const wouldBe: Partial<Word['stats']> = { ...lastSynced, ...progressPatch }
  const milestone = isMilestoneChange({ oldStats: lastSynced, newStats: wouldBe })

  if (milestone) {
    scheduleDirtyWordMark(wordId)
    if (!isConfigured || !auth.currentUser) return
    _pendingProgressById.set(wordId, { ..._pendingProgressById.get(wordId), ...progressPatch })
    if (_progressSyncTimer) clearTimeout(_progressSyncTimer)
    // 5s coalescing window. Most quiz sessions answer one card every
    // 3-6s, so a slightly longer debounce lets back-to-back answers batch
    // into a single Firestore write while still keeping sync near-real-time.
    // Pending IDs are persisted via markWordDirty so a SW shutdown is safe.
    _progressSyncTimer = setTimeout(() => {
      _progressSyncTimer = null
      void flushPendingWordProgressSync()
    }, 5000)
    return
  }

  // Trivial counter-only patch. Persist into the durable buffer; the
  // periodic counter-flush alarm in background/index.ts will batch all
  // pending counter patches into a single Firestore write at most once
  // per hour. We do NOT mark the word dirty — that would let the regular
  // pushDirtyWordsForUser path defeat the optimisation by pushing the
  // whole word (counters included) on the next sync sweep.
  await appendCounterPatch(wordId, progressPatch)
}

async function flushPendingWordProgressSyncUnlocked(): Promise<void> {
  if (_progressSyncTimer) {
    clearTimeout(_progressSyncTimer)
    _progressSyncTimer = null
  }
  await flushPendingDirtyWordMarks()
  if (!isConfigured || !auth.currentUser || _pendingProgressById.size === 0) return
  const uid = auth.currentUser.uid
  const pending = Array.from(_pendingProgressById.entries())
  _pendingProgressById.clear()
  const syncedWordIds: string[] = []
  const syncedSnapshots: Array<readonly [string, Partial<Word['stats']>]> = []
  try {
    const CHUNK = 400
    for (let i = 0; i < pending.length; i += CHUNK) {
      const batch = writeBatch(db)
      for (const [id, stats] of pending.slice(i, i + CHUNK)) {
        batch.set(doc(db, 'users', uid, 'vocabulary', id), stripUndefined({ id, stats }), { merge: true })
        syncedWordIds.push(id)
        syncedSnapshots.push([id, pickMilestoneSnapshot(stats)])
      }
      await batch.commit()
    }
    await clearDirtyWordIds(syncedWordIds)
    // Record what we just pushed so future updateWordProgressInCloud calls
    // can decide whether the next patch is a real milestone or just more
    // counter noise.
    await recordSyncedStats(syncedSnapshots)
  } catch (err) {
    for (const [id, stats] of pending) {
      _pendingProgressById.set(id, { ..._pendingProgressById.get(id), ...stats })
      await markWordDirty(id)
    }
    emit({ error: err instanceof Error ? err.message : String(err) })
  }
}

export async function flushPendingWordProgressSync(): Promise<void> {
  const token = acquireSyncLock('milestone')
  if (!token) {
    if (_pendingProgressById.size > 0 && !_progressSyncTimer) {
      _progressSyncTimer = setTimeout(() => {
        _progressSyncTimer = null
        void flushPendingWordProgressSync()
      }, 5000)
    }
    return
  }
  try {
    await flushPendingWordProgressSyncUnlocked()
  } finally {
    releaseSyncLock(token)
  }
}

/**
 * Drain the persistent counter buffer (`syncCounterBuffer`) into Firestore.
 *
 * The buffer accumulates trivial counter-only patches that
 * `routeProgressPatch` chose not to push immediately. Called by the
 * `counter-flush-timer` background alarm at most once per hour, so a
 * power user answering thousands of cards a day still produces only a
 * handful of cloud writes for those updates.
 *
 * Failure handling leaves the durable buffer intact so the next alarm can
 * retry without losing a counter snapshot to a transient network blip.
 */
async function flushPendingCounterBufferUnlocked(): Promise<void> {
  if (!isConfigured || !auth.currentUser) return
  const buffer = await readCounterBuffer()
  const entries = Object.entries(buffer)
  if (entries.length === 0) return

  const uid = auth.currentUser.uid
  const revisions = entries.map(([id, entry]) => [id, entry.revision] as const)
  const syncedSnapshots: Array<readonly [string, Partial<Word['stats']>]> = []
  try {
    const CHUNK = 400
    for (let i = 0; i < entries.length; i += CHUNK) {
      const batch = writeBatch(db)
      for (const [id, entry] of entries.slice(i, i + CHUNK)) {
        batch.set(doc(db, 'users', uid, 'vocabulary', id), stripUndefined({ id, stats: entry.stats }), { merge: true })
        syncedSnapshots.push([id, pickMilestoneSnapshot(entry.stats)])
      }
      await batch.commit()
    }
    await clearCounterBufferIfUnchanged(revisions)
    await recordSyncedStats(syncedSnapshots)
    console.info('[VocabTap:sync] flushPendingCounterBuffer', {
      uid,
      flushedWords: entries.length,
    })
  } catch (err) {
    emit({ error: err instanceof Error ? err.message : String(err) })
  }
}

export async function flushPendingCounterBuffer(): Promise<void> {
  const token = acquireSyncLock('counter')
  if (!token) return
  try {
    await flushPendingCounterBufferUnlocked()
  } finally {
    releaseSyncLock(token)
  }
}

async function pushDirtyWordsForUser(uid: string): Promise<number> {
  // Process tombstones first so a re-add can never be undone by a stale
  // delete still queued from a previous session.
  const tombstoned = await getDeletedWordIds()
  if (tombstoned.length > 0) {
    const CHUNK = 400
    for (let i = 0; i < tombstoned.length; i += CHUNK) {
      const batch = writeBatch(db)
      for (const id of tombstoned.slice(i, i + CHUNK)) {
        batch.delete(doc(db, 'users', uid, 'vocabulary', id))
      }
      await batch.commit()
    }
    await clearDeletedWordIds(tombstoned)
  }

  const dirtyIds = await getDirtyWordIds()
  if (dirtyIds.length === 0) return tombstoned.length === 0 ? 0 : 0
  const dirtySet = new Set(dirtyIds)
  const words = await getWords()
  const dirtyWords = words.filter(word => dirtySet.has(word.id))
  if (dirtyWords.length === 0) {
    await clearDirtyWordIds(dirtyIds)
    return 0
  }

  const CHUNK = 400
  for (let i = 0; i < dirtyWords.length; i += CHUNK) {
    const batch = writeBatch(db)
    for (const word of dirtyWords.slice(i, i + CHUNK)) {
      batch.set(doc(db, 'users', uid, 'vocabulary', word.id), stripUndefined(word), { merge: true })
    }
    await batch.commit()
  }
  await clearDirtyWordIds(dirtyWords.map(word => word.id))
  // Stamp the milestone snapshot so the per-attempt routeProgressPatch
  // path can keep treating later counter-only edits as trivial. Without
  // this, a periodic dirty-sync would push the entire word once and then
  // every subsequent answer would look like a "first sync" milestone.
  await recordSyncedStats(
    dirtyWords.map(word => [word.id, pickMilestoneSnapshot(word.stats)] as const),
  )
  if (dirtyWords.length > 0 || tombstoned.length > 0) {
    console.info('[VocabTap:sync] pushDirtyWordsForUser', {
      uid,
      pushedDirty: dirtyWords.length,
      deletedTombstones: tombstoned.length,
    })
  }
  return dirtyWords.length
}

// ---- Vocabulary delta API (preferred for all client edits) ----
//
// Use these instead of pushing the whole vocabulary. Each call adds the
// supplied changes to a persistent queue and schedules a debounced flush so
// rapid edits coalesce into a single batched write. A `changed` word that
// was previously queued for deletion overrides the deletion (and vice
// versa) — last write wins inside the same flush window.
export async function queueVocabularyDelta(args: { changed?: Word[]; deletedIds?: string[] }): Promise<void> {
  const { changed, deletedIds } = args
  const changedIds: string[] = []
  const deletedIdsCollected: string[] = []
  if (changed && changed.length > 0) {
    for (const w of changed) {
      if (!w?.id) continue
      _pendingChangedWordById.set(w.id, w)
      _pendingDeletedWordIds.delete(w.id)
      changedIds.push(w.id)
    }
  }
  if (deletedIds && deletedIds.length > 0) {
    for (const id of deletedIds) {
      if (!id) continue
      _pendingDeletedWordIds.add(id)
      _pendingChangedWordById.delete(id)
      deletedIdsCollected.push(id)
    }
  }
  if (changedIds.length === 0 && deletedIdsCollected.length === 0) return
  await persistPendingVocabularyDelta(changedIds, deletedIdsCollected)
  if (!isConfigured || !auth.currentUser) return
  if (_vocabDeltaTimer) clearTimeout(_vocabDeltaTimer)
  _vocabDeltaTimer = setTimeout(() => {
    _vocabDeltaTimer = null
    void flushPendingVocabularyDelta()
  }, VOCAB_DELTA_DEBOUNCE_MS)
}

async function persistPendingVocabularyDelta(changedIds: string[], deletedIdsCollected: string[]): Promise<void> {
  // Mirror the in-memory queue into chrome.storage so a service-worker
  // restart still flushes pending edits via the periodic dirty-id sync.
  // A word that has been re-added (id appears in changedIds AND was
  // previously tombstoned) must clear the tombstone, otherwise the next
  // periodic sync would delete it from cloud.
  if (changedIds.length > 0) {
    const dirty = await getDirtyWordIds()
    await setDirtyWordIds([...dirty, ...changedIds])
    const tombstoned = await getDeletedWordTombstones()
    if (tombstoned.length > 0) {
      const idSet = new Set(changedIds)
      const filtered = tombstoned.filter(entry => !idSet.has(entry.id))
      if (filtered.length !== tombstoned.length) {
        await setDeletedWordTombstones(filtered)
      }
    }
  }
  if (deletedIdsCollected.length > 0) {
    const tombstoned = await getDeletedWordTombstones()
    const deletedAt = Date.now()
    await setDeletedWordTombstones([
      ...tombstoned,
      ...deletedIdsCollected.map((id) => ({ id, deletedAt, syncSchemaVersion: SYNC_SCHEMA_VERSION })),
    ])
    const dirty = await getDirtyWordIds()
    if (dirty.length > 0) {
      const idSet = new Set(deletedIdsCollected)
      const filtered = dirty.filter(id => !idSet.has(id))
      if (filtered.length !== dirty.length) {
        await setDirtyWordIds(filtered)
      }
    }
  }
}

async function flushPendingVocabularyDeltaUnlocked(): Promise<void> {
  if (_vocabDeltaTimer) {
    clearTimeout(_vocabDeltaTimer)
    _vocabDeltaTimer = null
  }
  if (!isConfigured || !auth.currentUser) return
  if (_pendingChangedWordById.size === 0 && _pendingDeletedWordIds.size === 0) return
  const uid = auth.currentUser.uid
  const changed = Array.from(_pendingChangedWordById.values())
  const deletedIds = Array.from(_pendingDeletedWordIds)
  _pendingChangedWordById.clear()
  _pendingDeletedWordIds.clear()
  try {
    const CHUNK = 400
    if (deletedIds.length > 0) {
      for (let i = 0; i < deletedIds.length; i += CHUNK) {
        const batch = writeBatch(db)
        for (const id of deletedIds.slice(i, i + CHUNK)) {
          batch.delete(doc(db, 'users', uid, 'vocabulary', id))
        }
        await batch.commit()
      }
      await clearDeletedWordIds(deletedIds)
    }
    if (changed.length > 0) {
      const CHUNK_W = 400
      for (let i = 0; i < changed.length; i += CHUNK_W) {
        const batch = writeBatch(db)
        for (const w of changed.slice(i, i + CHUNK_W)) {
          batch.set(doc(db, 'users', uid, 'vocabulary', w.id), stripUndefined(w), { merge: true })
        }
        await batch.commit()
      }
      await clearDirtyWordIds(changed.map(w => w.id))
    }
    if (changed.length > 0 || deletedIds.length > 0) {
      console.info('[VocabTap:sync] flushPendingVocabularyDelta', {
        uid,
        changed: changed.length,
        deleted: deletedIds.length,
      })
    }
  } catch (err) {
    // Re-queue everything so the next sync attempt picks it up.
    for (const w of changed) _pendingChangedWordById.set(w.id, w)
    for (const id of deletedIds) _pendingDeletedWordIds.add(id)
    // The IDs are already persisted in chrome.storage from the original
    // queueVocabularyDelta call, so we don't need to persist again here.
    emit({ error: err instanceof Error ? err.message : String(err) })
  }
}

export async function flushPendingVocabularyDelta(): Promise<void> {
  const token = acquireSyncLock('vocabDelta')
  if (!token) {
    if ((_pendingChangedWordById.size > 0 || _pendingDeletedWordIds.size > 0) && !_vocabDeltaTimer) {
      _vocabDeltaTimer = setTimeout(() => {
        _vocabDeltaTimer = null
        void flushPendingVocabularyDelta()
      }, VOCAB_DELTA_DEBOUNCE_MS)
    }
    return
  }
  try {
    await flushPendingVocabularyDeltaUnlocked()
  } finally {
    releaseSyncLock(token)
  }
}

export async function pushVocabularyDeltaNow(args: { changed?: Word[]; deletedIds?: string[] }): Promise<void> {
  await queueVocabularyDelta(args)
  await flushPendingVocabularyDelta()
}

// ---- Legacy wrappers (kept so any straggler caller still works) ----
// They previously rewrote the entire vocabulary on every call; that was the
// main source of cloud-write amplification. The new behaviour treats all
// supplied words as a (possibly large) delta — callers that already pass
// only the changed subset get the benefit automatically.
/** @deprecated Use queueVocabularyDelta or pushVocabularyDeltaNow instead. */
export async function pushWordsNow(words: Word[]): Promise<void> {
  if (!isConfigured || !auth.currentUser || words.length === 0) return
  await pushVocabularyDeltaNow({ changed: words })
}

/** @deprecated Use queueVocabularyDelta instead. */
export function pushWords(words: Word[]): void {
  if (!isConfigured || !auth.currentUser || words.length === 0) return
  queueVocabularyDelta({ changed: words })
}

/** Recursively strip `undefined` values — Firestore rejects them. */
function stripUndefined<T>(obj: T): T {
  if (obj === null || obj === undefined || typeof obj !== 'object') return obj
  if (Array.isArray(obj)) return obj.map(stripUndefined) as unknown as T
  const out: Record<string, unknown> = {}
  for (const [k, v] of Object.entries(obj as Record<string, unknown>)) {
    if (v !== undefined) out[k] = stripUndefined(v)
  }
  return out as T
}

// Legacy full-vocabulary push removed (was _pushWordsToCloud). It was the
// root cause of Firestore cost amplification: a single client-side edit
// triggered N reads + N writes because the helper rewrote the entire
// vocabulary on every call. Callers must now use the delta API
// (queueVocabularyDelta / pushVocabularyDeltaNow) and mergeAndSync only
// pushes the diff between local and cloud.

// ---- Manual sync trigger ----

/**
 * Push-only manual sync — preferred for the everyday "Sync now" button.
 *
 * Cost-aware: this NEVER reads the full cloud vocabulary, it only flushes
 * pending settings + the dirty/tombstone queues. A typical idle user pays
 * 0 reads and 0 writes; an active user pays 1 write per word actually
 * edited on this device since the last sync.
 *
 * Use `restoreFromCloud` when the user explicitly wants to pull cloud data
 * back to this device (e.g. fresh install / lost local data).
 */
async function syncNowUnlocked(): Promise<void> {
  const messages = await getSyncMessages()
  if (!isConfigured) throw new Error(messages.firebaseNotConfigured)
  const user = auth.currentUser
  if (!user) throw new Error(messages.notSignedIn)
  emit({ error: null })
  const startedAt = Date.now()
  try {
    try { await flushPendingSettingsPushUnlocked() } catch { /* ignore */ }
    try { await flushPendingDecksPushUnlocked() } catch { /* ignore */ }
    try { await flushPendingVocabularyDeltaUnlocked() } catch { /* ignore */ }
    const pushedCount = await pushDirtyWordsForUser(user.uid)
    const now = Date.now()
    await chrome.storage.local.set({ syncMeta: { lastSyncAt: now } })
    emit({ lastSyncAt: now, syncedWordCount: pushedCount, error: null })
    await recordDiagnosticEvent('info', 'sync_now_complete')
    console.info('[VocabTap:sync] syncNow push-only complete', {
      uid: user.uid,
      pushedDirtyWords: pushedCount,
      durationMs: now - startedAt,
    })
  } catch (err) {
    await recordDiagnosticEvent('error', 'sync_now_failed')
    console.error('[VocabTap:sync] syncNow failed', {
      uid: user.uid,
      error: err instanceof Error ? err.message : String(err),
    })
    throw err
  }
}

export async function syncNow(): Promise<void> {
  const token = acquireSyncLock('manual')
  if (!token) {
    const err = syncAlreadyRunningError()
    emit({ error: err.message })
    throw err
  }
  try {
    await syncNowUnlocked()
  } finally {
    releaseSyncLock(token)
  }
}

/**
 * Full-merge sync — pulls every cloud document and merges with local. This
 * is the EXPENSIVE path (one Firestore read per word in the user's cloud
 * vocabulary) so it must only be invoked when the user explicitly asks to
 * restore from cloud, e.g. after reinstalling on a new device.
 */
async function restoreFromCloudUnlocked(mode: RestoreMode = 'merge'): Promise<void> {
  const messages = await getSyncMessages()
  if (!isConfigured) throw new Error(messages.firebaseNotConfigured)
  const user = auth.currentUser
  if (!user) throw new Error(messages.notSignedIn)
  emit({ error: null })
  const startedAt = Date.now()
  const restoreId = crypto.randomUUID()
  try {
    const ownerDeviceId = await getOrCreateDeviceId()
    await writeRestoreMeta({
      restoreId,
      mode,
      phase: 'preparing',
      ownerDeviceId,
      startedAt,
      updatedAt: startedAt,
    })
    await writeRestoreBackup(restoreId)
    await updateRestoreMeta(restoreId, { phase: 'localBackupWritten' })
    await recordDiagnosticEvent('info', 'restore_started')
    console.info('[VocabTap:sync] restoreFromCloud start', { uid: user.uid, restoreId, mode })
    await mergeAndSync(user.uid, { restoreId, mode })
    console.info('[VocabTap:sync] restoreFromCloud complete', {
      uid: user.uid,
      restoreId,
      durationMs: Date.now() - startedAt,
    })
  } catch (err) {
    await updateRestoreMeta(restoreId, { error: err instanceof Error ? err.message : String(err) })
    await recordDiagnosticEvent('error', 'restore_failed')
    console.error('[VocabTap:sync] restoreFromCloud failed', {
      uid: user.uid,
      restoreId,
      error: err instanceof Error ? err.message : String(err),
    })
    throw err
  }
}

export async function restoreFromCloud(mode: RestoreMode = 'merge'): Promise<void> {
  const token = acquireSyncLock('restore')
  if (!token) {
    const err = syncAlreadyRunningError()
    emit({ error: err.message })
    throw err
  }
  try {
    await restoreFromCloudUnlocked(mode)
  } finally {
    releaseSyncLock(token)
  }
}

async function syncIfSignedInUnlocked(): Promise<boolean> {
  if (!isConfigured) return false
  const user = await waitForAuthenticatedUser()
  if (!user) return false
  emit({ error: null, uid: user.uid, email: user.email })
  try { await flushPendingSettingsPushUnlocked() } catch { /* ignore */ }
  try { await flushPendingDecksPushUnlocked() } catch { /* ignore */ }
  const pushedCount = await pushDirtyWordsForUser(user.uid)
  const now = Date.now()
  await chrome.storage.local.set({ syncMeta: { lastSyncAt: now } })
  emit({ lastSyncAt: now, syncedWordCount: pushedCount, error: null })
  if (pushedCount > 0) await recordDiagnosticEvent('info', 'background_sync_flushed')
  if (pushedCount > 0) {
    console.info('[VocabTap:sync] syncIfSignedIn pushed dirty words', {
      uid: user.uid,
      pushedDirtyWords: pushedCount,
    })
  }
  return true
}

export async function syncIfSignedIn(): Promise<boolean> {
  const token = acquireSyncLock('alarm')
  if (!token) return false
  try {
    return await syncIfSignedInUnlocked()
  } finally {
    releaseSyncLock(token)
  }
}

// ---- Dictionary download ----

export async function downloadDictionary(
  onProgress: (pct: number) => void,
): Promise<void> {
  const messages = await getSyncMessages()
  if (!isConfigured) throw new Error(messages.firebaseNotConfigured)
  if (!DICT_STORAGE_URL || DICT_STORAGE_URL.includes('YOUR_BUCKET')) {
    throw new Error(messages.dictStorageUrlMissing)
  }

  onProgress(0)

  const response = await fetch(DICT_STORAGE_URL)
  if (!response.ok) throw new Error(`HTTP ${response.status}`)

  const contentLength = Number(response.headers.get('Content-Length') ?? 0)
  const reader = response.body?.getReader()
  if (!reader) throw new Error(messages.cannotReadResponseStream)

  const chunks: Uint8Array[] = []
  let received = 0

  while (true) {
    const { done, value } = await reader.read()
    if (done) break
    if (value) {
      chunks.push(value)
      received += value.byteLength
      if (contentLength > 0) onProgress(Math.round((received / contentLength) * 50))
    }
  }

  onProgress(50)
  const text = new TextDecoder().decode(
    chunks.reduce((acc, c) => {
      const merged = new Uint8Array(acc.length + c.length)
      merged.set(acc)
      merged.set(c, acc.length)
      return merged
    }, new Uint8Array()),
  )

  let parsed: unknown
  try {
    parsed = JSON.parse(text)
  } catch {
    throw new Error(messages.invalidDictionaryJson)
  }
  const entries = parseJsonDictFile(parsed)
  if (entries.length === 0) throw new Error(messages.invalidDictionaryEmpty)

  await importEntries(entries, (pct) => onProgress(50 + Math.round(pct / 2)))
  onProgress(100)
}

// ---- Auto-prompt restore suggestion ----
//
// When a user signs in on a fresh device (local library < threshold) but
// already has cloud data, we proactively suggest "Restore from cloud" so
// they don't think sign-in alone is enough. We check by reading at most
// 1 cloud doc (cheap) and persist a flag in chrome.storage.local; the
// SyncPanel watches this key and renders an inline banner.
const RESTORE_SUGGESTION_KEY = 'syncRestoreSuggestion'
const LOCAL_LIBRARY_THRESHOLD_FOR_SUGGESTION = 5

export interface RestoreSuggestion {
  uid: string
  hasCloudData: boolean
  suggestedAt: number
  dismissed: boolean
}

export async function getRestoreSuggestion(): Promise<RestoreSuggestion | null> {
  const result = await chrome.storage.local.get(RESTORE_SUGGESTION_KEY)
  const raw = result[RESTORE_SUGGESTION_KEY]
  if (!raw || typeof raw !== 'object') return null
  const value = raw as Partial<RestoreSuggestion>
  if (typeof value.uid !== 'string' || typeof value.hasCloudData !== 'boolean') return null
  return {
    uid: value.uid,
    hasCloudData: value.hasCloudData,
    suggestedAt: typeof value.suggestedAt === 'number' ? value.suggestedAt : 0,
    dismissed: !!value.dismissed,
  }
}

async function setRestoreSuggestion(value: RestoreSuggestion | null): Promise<void> {
  if (value === null) {
    await chrome.storage.local.remove(RESTORE_SUGGESTION_KEY)
    return
  }
  await chrome.storage.local.set({ [RESTORE_SUGGESTION_KEY]: value })
}

export async function dismissRestoreSuggestion(): Promise<void> {
  const current = await getRestoreSuggestion()
  if (!current) return
  await setRestoreSuggestion({ ...current, dismissed: true })
}

/**
 * Check whether to suggest a cloud restore for the currently signed-in user.
 * Costs at most 1 Firestore read (limit(1) query). Should be called only
 * once per sign-in session to keep cost bounded.
 */
export async function checkRestoreSuggestion(): Promise<RestoreSuggestion | null> {
  if (!isConfigured) return null
  const user = auth.currentUser
  if (!user) return null

  // Skip if user already has substantial local data — they're already
  // synced or working actively on this device.
  const localWords = await getWords()
  if (localWords.length > LOCAL_LIBRARY_THRESHOLD_FOR_SUGGESTION) {
    // Clear any stale suggestion from a previous fresh-install session.
    const existing = await getRestoreSuggestion()
    if (existing && existing.uid === user.uid) await setRestoreSuggestion(null)
    return null
  }

  // Skip if user has already dismissed the suggestion for this uid.
  const existing = await getRestoreSuggestion()
  if (existing && existing.uid === user.uid && existing.dismissed) return existing

  // Cheap probe: does cloud have any vocabulary doc?
  let hasCloudData = false
  try {
    const vocabRef = collection(db, 'users', user.uid, 'vocabulary')
    const probe = await getDocs(query(vocabRef, limit(1)))
    hasCloudData = !probe.empty
  } catch (err) {
    console.warn('[VocabTap:sync] checkRestoreSuggestion probe failed', err)
    return null
  }

  const suggestion: RestoreSuggestion = {
    uid: user.uid,
    hasCloudData,
    suggestedAt: Date.now(),
    dismissed: false,
  }
  await setRestoreSuggestion(suggestion)
  return suggestion
}

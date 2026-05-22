import { useState, useEffect } from 'react'
import { isConfigured } from '../shared/firebase'
import { getSettings } from '../shared/storage'
import {
  clearRestoreRecovery,
  dismissRestoreSuggestion,
  getRestoreSuggestion,
  getSyncDiagnostics,
  onSyncStatusChanged,
  restoreFromCloud,
  restoreLocalBackup,
  signInWithGoogle,
  signOutGoogle,
  syncNow,
  type RestoreSuggestion,
  type SyncDiagnostics,
  type SyncStatus,
} from '../shared/sync'
import { getLanguageName, type AppLang } from '../shared/i18n'
import { getT } from '../shared/locales'
import { downloadAndImportDictionaryPack, fetchDictionaryPackManifest, formatPackSize, type RemoteDictionaryPackMeta } from '../shared/dictionaryPacks'
import { getInstalledDictionaryPacks, removeDictionaryPack, type InstalledDictionaryPack } from '../shared/dictionaryPacksDb'
import type { LanguageCode } from '../shared/types'

function clamp(value: number, min: number, max: number): number {
  return Math.min(max, Math.max(min, value))
}

function playSyncSuccessSound(volumePercent: number): void {
  const normalized = clamp(volumePercent, 0, 100) / 100
  if (normalized <= 0) return
  try {
    const AudioCtx = window.AudioContext || (window as typeof window & { webkitAudioContext?: typeof AudioContext }).webkitAudioContext
    if (!AudioCtx) return
    const ctx = new AudioCtx()
    const now = ctx.currentTime
    const gain = ctx.createGain()
    gain.connect(ctx.destination)
    gain.gain.setValueAtTime(0.0001, now)
    gain.gain.exponentialRampToValueAtTime(Math.max(0.0001, normalized * 1.18), now + 0.02)
    gain.gain.exponentialRampToValueAtTime(0.0001, now + 0.26)

    const osc = ctx.createOscillator()
    osc.type = 'triangle'
    osc.frequency.setValueAtTime(680, now)
    osc.frequency.linearRampToValueAtTime(880, now + 0.1)
    osc.connect(gain)
    osc.start(now)
    osc.stop(now + 0.17)

    const osc2 = ctx.createOscillator()
    osc2.type = 'sine'
    osc2.frequency.setValueAtTime(1080, now + 0.12)
    osc2.connect(gain)
    osc2.start(now + 0.12)
    osc2.stop(now + 0.25)

    window.setTimeout(() => { void ctx.close().catch(() => {}) }, 350)
  } catch {
    // Ignore audio playback errors (autoplay policy / unavailable audio device).
  }
}

const dateTimeFormatCache = new Map<string, Intl.DateTimeFormat>()
function getDateTimeFormat(lang: AppLang): Intl.DateTimeFormat {
  let fmt = dateTimeFormatCache.get(lang)
  if (!fmt) {
    // react-doctor-disable-next-line react-doctor/js-hoist-intl
    fmt = new Intl.DateTimeFormat(lang, { dateStyle: 'medium', timeStyle: 'short' })
    dateTimeFormatCache.set(lang, fmt)
  }
  return fmt
}
function formatTime(ts: number, lang: AppLang): string {
  return getDateTimeFormat(lang).format(new Date(ts))
}

function formatDuration(ms: number | null): string {
  if (ms === null) return 'n/a'
  const minutes = Math.floor(ms / 60_000)
  const seconds = Math.floor((ms % 60_000) / 1000)
  return minutes > 0 ? `${minutes}m ${seconds}s` : `${seconds}s`
}

const DEFAULT_PACK_GROUP_COLOR = { accent: '#0ea5e9' }

const PACK_GROUP_COLORS: Partial<Record<LanguageCode, { accent: string }>> = {
  vi: { accent: '#f97316' },
  ja: { accent: '#f43f5e' },
  zh: { accent: '#ef4444' },
  ko: { accent: '#8b5cf6' },
  en: { accent: '#22c55e' },
}

export default function SyncPanel({ lang }: { lang: AppLang }) {
  const _t = getT(lang).sync
  const [status, setStatus] = useState<SyncStatus>({
    uid: null,
    email: null,
    lastSyncAt: null,
    syncedWordCount: null,
    error: null,
    dictDownloadProgress: null,
  })
  const [syncing, setSyncing] = useState(false)
  const [restoring, setRestoring] = useState(false)
  const [signingIn, setSigningIn] = useState(false)
  const [remotePacks, setRemotePacks] = useState<RemoteDictionaryPackMeta[]>([])
  const [installedPacks, setInstalledPacks] = useState<InstalledDictionaryPack[]>([])
  const [packLoading, setPackLoading] = useState(false)
  const [packProgress, setPackProgress] = useState<Record<string, number>>({})
  const [packResult, setPackResult] = useState<string | null>(null)
  const [packIsError, setPackIsError] = useState(false)
  const [diagnostics, setDiagnostics] = useState<SyncDiagnostics | null>(null)
  const [diagnosticsBusy, setDiagnosticsBusy] = useState(false)
  const [restoreSuggestion, setRestoreSuggestion] = useState<RestoreSuggestion | null>(null)

  useEffect(() => {
    const unsub = onSyncStatusChanged(setStatus)
    refreshDiagnostics()
    const timer = window.setInterval(() => { void refreshDiagnostics() }, 5000)
    getInstalledDictionaryPacks().then(setInstalledPacks).catch(() => setInstalledPacks([]))
    fetchDictionaryPackManifest().then(manifest => setRemotePacks(manifest.packs)).catch(() => setRemotePacks([]))

    // Restore suggestion: load + subscribe storage changes
    void getRestoreSuggestion().then(setRestoreSuggestion).catch(() => setRestoreSuggestion(null))
    const onStorageChanged = (changes: Record<string, chrome.storage.StorageChange>): void => {
      if (!changes['syncRestoreSuggestion']) return
      const newValue = changes['syncRestoreSuggestion'].newValue as RestoreSuggestion | undefined
      setRestoreSuggestion(newValue ?? null)
    }
    chrome.storage.onChanged.addListener(onStorageChanged)

    return () => {
      window.clearInterval(timer)
      unsub()
      chrome.storage.onChanged.removeListener(onStorageChanged)
    }
  }, [])

  async function handleDismissRestoreSuggestion() {
    await dismissRestoreSuggestion()
    setRestoreSuggestion(prev => prev ? { ...prev, dismissed: true } : null)
  }

  async function refreshDiagnostics() {
    const next = await getSyncDiagnostics().catch(() => null)
    setDiagnostics(next)
  }

  async function handleSignIn() {
    setSigningIn(true)
    try {
      await signInWithGoogle()
    } catch (err) {
      console.error(err)
    } finally {
      setSigningIn(false)
    }
  }

  async function handleSyncNow() {
    setSyncing(true)
    try {
      await syncNow()
      const settings = await getSettings().catch(() => null)
      if (settings?.popupCustomSoundEnabled) {
        playSyncSuccessSound(settings.popupSoundVolume)
      }
    } catch {
      // error shown via status listener
    } finally {
      setSyncing(false)
      void refreshDiagnostics()
    }
  }

  async function handleRestoreFromCloud() {
    if (!window.confirm(_t.restoreFromCloudConfirm)) return
    setRestoring(true)
    try {
      await restoreFromCloud()
      // Hide the auto-prompt banner since the user already restored.
      await dismissRestoreSuggestion().catch(() => undefined)
      const settings = await getSettings().catch(() => null)
      if (settings?.popupCustomSoundEnabled) {
        playSyncSuccessSound(settings.popupSoundVolume)
      }
    } catch {
      // error shown via status listener
    } finally {
      setRestoring(false)
      void refreshDiagnostics()
    }
  }

  async function handleRestoreLocalBackup() {
    if (!window.confirm(_t.confirmRestoreLocal)) return
    setDiagnosticsBusy(true)
    try {
      await restoreLocalBackup()
      await refreshDiagnostics()
    } finally {
      setDiagnosticsBusy(false)
    }
  }

  async function handleClearRestoreRecovery() {
    if (!window.confirm(_t.confirmClearRecovery)) return
    setDiagnosticsBusy(true)
    try {
      await clearRestoreRecovery()
      await refreshDiagnostics()
    } finally {
      setDiagnosticsBusy(false)
    }
  }

  async function handleDownloadPack(pack: RemoteDictionaryPackMeta) {
    setPackLoading(true)
    setPackResult(null)
    setPackIsError(false)
    setPackProgress(prev => ({ ...prev, [pack.id]: 0 }))
    try {
      await downloadAndImportDictionaryPack(pack, pct => setPackProgress(prev => ({ ...prev, [pack.id]: pct })))
      const installed = await getInstalledDictionaryPacks()
      setInstalledPacks(installed)
      setPackResult(_t.downloaded(pack.label))
    } catch (err) {
      setPackIsError(true)
      setPackResult(`${_t.errorPrefix}: ${err instanceof Error ? err.message : String(err)}`)
    } finally {
      setPackLoading(false)
      setPackProgress(prev => {
        const next = { ...prev }
        delete next[pack.id]
        return next
      })
    }
  }

  async function handleRemovePack(packId: string) {
    await removeDictionaryPack(packId)
    const installed = await getInstalledDictionaryPacks()
    setInstalledPacks(installed)
    setPackResult(_t.removed(packId))
    setPackIsError(false)
  }

  const isLoggedIn = !!status.uid
  const installedPackIds = new Set(installedPacks.map(pack => pack.id))
  const restoreMeta = diagnostics?.restoreMeta ?? null
  const recoveryActive = !!restoreMeta && restoreMeta.phase !== 'complete'
  const dictionaryPackGroups = (['vi', 'ja', 'zh', 'ko', 'en'] as LanguageCode[])
    .map(sourceLang => ({
      sourceLang,
      packs: remotePacks
        .filter(pack => pack.sourceLang === sourceLang)
        .sort((a, b) => a.targetLang.localeCompare(b.targetLang) || a.label.localeCompare(b.label)),
    }))
    .filter(group => group.packs.length > 0)

  return (
    <div style={{ maxWidth: 560, display: 'flex', flexDirection: 'column', gap: '20px' }}>
      {!isConfigured && (
        <div style={{
          padding: '12px 16px',
          background: 'rgba(255,152,0,0.12)',
          border: '1px solid #ff9800',
          borderRadius: '8px',
          fontSize: '0.85rem',
          lineHeight: 1.6,
          color: 'var(--text)',
        }}>
          <div style={{ fontWeight: 700, color: '#ff9800', marginBottom: '6px' }}>
            {_t.firebaseNotConfigured}
          </div>
          <div style={{ color: 'var(--text-muted)' }}>
            {_t.firebaseConfigInstructionPrefix}<code style={{ color: 'var(--accent)' }}>src/shared/firebase.ts</code>{_t.firebaseConfigInstructionSuffix}
          </div>
          <div style={{ marginTop: '8px', color: 'var(--text-muted)', fontSize: '0.78rem' }}>
            {_t.createProjectAt}
            <span style={{ color: 'var(--accent)' }}>console.firebase.google.com</span>
            {_t.enableServices}
          </div>
        </div>
      )}

      <div style={{
        background: 'var(--surface)',
        border: '1px solid var(--border)',
        borderRadius: '14px',
        padding: '18px',
        boxShadow: 'var(--shadow-card)',
        color: 'var(--text)',
      }}>
        <div style={{ fontWeight: 700, fontSize: '0.9rem', marginBottom: '12px' }}>
          {_t.googleAccount}
        </div>

        {!isLoggedIn ? (
          <div style={{ display: 'flex', flexDirection: 'column', gap: '8px' }}>
            <div style={{ fontSize: '0.82rem', color: 'var(--text-muted)' }}>
              {_t.signInDescription}
            </div>
            <button
              onClick={handleSignIn}
              disabled={signingIn || !isConfigured}
              style={{
                display: 'flex',
                alignItems: 'center',
                gap: '10px',
                padding: '9px 18px',
                background: isConfigured ? '#fff' : 'var(--border)',
                border: '1px solid var(--border)',
                borderRadius: '7px',
                cursor: isConfigured && !signingIn ? 'pointer' : 'not-allowed',
                fontSize: '0.88rem',
                fontWeight: 600,
                color: isConfigured ? '#333' : 'var(--text-muted)',
                width: 'fit-content',
                transition: 'opacity 0.15s',
                opacity: signingIn ? 0.7 : 1,
              }}
            >
              <svg width="18" height="18" viewBox="0 0 48 48">
                <path fill="#EA4335" d="M24 9.5c3.54 0 6.71 1.22 9.21 3.6l6.85-6.85C35.9 2.38 30.47 0 24 0 14.62 0 6.51 5.38 2.56 13.22l7.98 6.19C12.43 13.72 17.74 9.5 24 9.5z"/>
                <path fill="#4285F4" d="M46.98 24.55c0-1.57-.15-3.09-.38-4.55H24v9.02h12.94c-.58 2.96-2.26 5.48-4.78 7.18l7.73 6c4.51-4.18 7.09-10.36 7.09-17.65z"/>
                <path fill="#FBBC05" d="M10.53 28.59c-.48-1.45-.76-2.99-.76-4.59s.27-3.14.76-4.59l-7.98-6.19C.92 16.46 0 20.12 0 24c0 3.88.92 7.54 2.56 10.78l7.97-6.19z"/>
                <path fill="#34A853" d="M24 48c6.48 0 11.93-2.13 15.89-5.81l-7.73-6c-2.15 1.45-4.92 2.3-8.16 2.3-6.26 0-11.57-4.22-13.47-9.91l-7.98 6.19C6.51 42.62 14.62 48 24 48z"/>
              </svg>
              {signingIn ? _t.signingIn : _t.signInWithGoogle}
            </button>
          </div>
        ) : (
          <div style={{ display: 'flex', flexDirection: 'column', gap: '10px' }}>
            <div style={{ display: 'flex', alignItems: 'center', gap: '10px' }}>
              <div style={{
                width: 36,
                height: 36,
                borderRadius: '50%',
                background: 'var(--accent)',
                display: 'flex',
                alignItems: 'center',
                justifyContent: 'center',
                fontWeight: 700,
                fontSize: '1rem',
                color: '#fff',
                flexShrink: 0,
              }}>
                {(status.email?.[0] ?? '?').toUpperCase()}
              </div>
              <div>
                <div style={{ fontWeight: 600, fontSize: '0.88rem' }}>{status.email}</div>
                {status.lastSyncAt && (
                  <div style={{ fontSize: '0.73rem', color: 'var(--text-muted)' }}>
                    {_t.lastSyncedAt} {formatTime(status.lastSyncAt, lang)}
                    {status.syncedWordCount !== null && ` - ${_t.wordsFromCloud(status.syncedWordCount)}`}
                  </div>
                )}
              </div>
            </div>

            {restoreSuggestion
              && !restoreSuggestion.dismissed
              && restoreSuggestion.hasCloudData
              && restoreSuggestion.uid === status.uid && (
              <div style={{
                padding: '12px 14px',
                background: 'rgba(34,197,94,0.10)',
                border: '1px solid #22c55e',
                borderRadius: '10px',
                fontSize: '0.85rem',
                lineHeight: 1.55,
                color: 'var(--text)',
                display: 'flex',
                flexDirection: 'column',
                gap: 8,
              }}>
                <div style={{ fontWeight: 700, color: '#22c55e' }}>
                  {_t.restoreSuggestionTitle}
                </div>
                <div style={{ color: 'var(--text-muted)', fontSize: '0.8rem' }}>
                  {_t.restoreSuggestionBody}
                </div>
                <div style={{ display: 'flex', gap: 8, flexWrap: 'wrap' }}>
                  <button
                    onClick={handleRestoreFromCloud}
                    disabled={restoring || syncing}
                    style={{
                      padding: '6px 14px',
                      background: '#22c55e',
                      color: '#fff',
                      border: 'none',
                      borderRadius: 6,
                      cursor: (restoring || syncing) ? 'not-allowed' : 'pointer',
                      fontSize: '0.82rem',
                      fontWeight: 700,
                      opacity: (restoring || syncing) ? 0.7 : 1,
                    }}
                  >
                    {restoring ? _t.restoring : _t.restoreFromCloud}
                  </button>
                  <button
                    onClick={handleDismissRestoreSuggestion}
                    style={{
                      padding: '6px 14px',
                      background: 'transparent',
                      color: 'var(--text-muted)',
                      border: '1px solid var(--border)',
                      borderRadius: 6,
                      cursor: 'pointer',
                      fontSize: '0.82rem',
                    }}
                  >
                    {_t.dismissSuggestion}
                  </button>
                </div>
              </div>
            )}

            <div style={{ display: 'flex', gap: '8px', flexWrap: 'wrap' }}>
              <button
                onClick={handleSyncNow}
                disabled={syncing}
                style={{
                  padding: '6px 16px',
                  background: 'var(--accent)',
                  color: '#fff',
                  border: 'none',
                  borderRadius: '6px',
                  cursor: syncing ? 'not-allowed' : 'pointer',
                  fontSize: '0.82rem',
                  fontWeight: 600,
                  opacity: syncing ? 0.7 : 1,
                }}
              >
                {syncing ? _t.syncing : _t.syncNow}
              </button>
              <button
                onClick={handleRestoreFromCloud}
                disabled={restoring || syncing}
                title={_t.restoreFromCloudHint}
                style={{
                  padding: '6px 16px',
                  background: 'transparent',
                  color: 'var(--text)',
                  border: '1px solid var(--border-strong)',
                  borderRadius: '6px',
                  cursor: (restoring || syncing) ? 'not-allowed' : 'pointer',
                  fontSize: '0.82rem',
                  opacity: (restoring || syncing) ? 0.7 : 1,
                }}
              >
                {restoring ? _t.restoring : _t.restoreFromCloud}
              </button>
              <button
                onClick={() => signOutGoogle()}
                style={{
                  padding: '6px 16px',
                  background: 'transparent',
                  color: 'var(--text)',
                  border: '1px solid var(--border-strong)',
                  borderRadius: '6px',
                  cursor: 'pointer',
                  fontSize: '0.82rem',
                }}
              >
                {_t.signOut}
              </button>
            </div>
          </div>
        )}

        {status.error && (
          <div style={{
            marginTop: '10px',
            padding: '8px 12px',
            background: 'rgba(244,67,54,0.1)',
            border: '1px solid var(--wrong)',
            borderRadius: '6px',
            fontSize: '0.8rem',
            color: 'var(--wrong)',
          }}>
            {status.error}
          </div>
        )}
      </div>

      <div style={{
        padding: '14px 16px',
        background: recoveryActive ? 'rgba(255,152,0,0.1)' : 'var(--surface-soft)',
        border: recoveryActive ? '1px solid #ff9800' : '1px solid var(--border)',
        borderRadius: '12px',
        fontSize: '0.78rem',
        color: 'var(--text-muted)',
        lineHeight: 1.7,
        boxShadow: 'var(--shadow-card)',
      }}>
        <div style={{ display: 'flex', justifyContent: 'space-between', gap: 12, alignItems: 'center', marginBottom: 8 }}>
          <div style={{ fontWeight: 800, color: 'var(--text)' }}>
            {_t.syncDiagnostics}
          </div>
          <button
            onClick={() => { void refreshDiagnostics() }}
            disabled={diagnosticsBusy}
            style={{
              padding: '4px 10px',
              background: 'transparent',
              color: 'var(--accent)',
              border: '1px solid var(--accent)',
              borderRadius: 999,
              cursor: diagnosticsBusy ? 'not-allowed' : 'pointer',
              fontSize: '0.72rem',
              fontWeight: 700,
              opacity: diagnosticsBusy ? 0.7 : 1,
            }}
          >
            {_t.refresh}
          </button>
        </div>
        <div style={{ display: 'grid', gridTemplateColumns: 'repeat(2, minmax(0, 1fr))', gap: 8 }}>
          <div>{_t.pendingWords}: {diagnostics?.pendingWordCount ?? 'n/a'}</div>
          <div>{_t.pendingDeletes}: {diagnostics?.pendingDeleteCount ?? 'n/a'}</div>
          <div>{_t.settingsQueued}: {diagnostics?.pendingSettings ? _t.yes : _t.no}</div>
          <div>{_t.decksQueued}: {diagnostics?.pendingDecks ? _t.yes : _t.no}</div>
          <div>{_t.counterBuffer}: {diagnostics?.pendingCounterCount ?? 'n/a'}</div>
          <div>{_t.oldestDelete}: {formatDuration(diagnostics?.oldestQueueAgeMs ?? null)}</div>
        </div>
        {restoreMeta && (
          <div style={{
            marginTop: 10,
            padding: '8px 10px',
            borderRadius: 8,
            border: recoveryActive ? '1px solid #ff9800' : '1px solid var(--border)',
            background: 'var(--surface)',
          }}>
            <div style={{ color: 'var(--text)', fontWeight: 700 }}>
              {_t.restorePhase}: {restoreMeta.phase}
            </div>
            <div>{_t.restoreMode}: {restoreMeta.mode}</div>
            <div>{_t.restoreStarted}: {formatTime(restoreMeta.startedAt, lang)}</div>
            {typeof restoreMeta.cloudReadCount === 'number' && (
              <div>{_t.cloudWordsRead}: {restoreMeta.cloudReadCount}</div>
            )}
            {restoreMeta.error && (
              <div style={{ color: 'var(--wrong)' }}>{restoreMeta.error}</div>
            )}
            {recoveryActive && (
              <div style={{ display: 'flex', gap: 8, flexWrap: 'wrap', marginTop: 8 }}>
                <button
                  onClick={handleRestoreLocalBackup}
                  disabled={diagnosticsBusy}
                  style={{
                    padding: '5px 12px',
                    borderRadius: 6,
                    border: '1px solid #ff9800',
                    background: '#ff9800',
                    color: '#fff',
                    cursor: diagnosticsBusy ? 'not-allowed' : 'pointer',
                    fontSize: '0.74rem',
                    fontWeight: 700,
                  }}
                >
                  {_t.rollbackBackup}
                </button>
                <button
                  onClick={handleClearRestoreRecovery}
                  disabled={diagnosticsBusy}
                  style={{
                    padding: '5px 12px',
                    borderRadius: 6,
                    border: '1px solid var(--border-strong)',
                    background: 'transparent',
                    color: 'var(--text)',
                    cursor: diagnosticsBusy ? 'not-allowed' : 'pointer',
                    fontSize: '0.74rem',
                  }}
                >
                  {_t.dismissRecovery}
                </button>
              </div>
            )}
          </div>
        )}
        {diagnostics?.recentEvents && diagnostics.recentEvents.length > 0 && (
          <div style={{ marginTop: 8 }}>
            {diagnostics.recentEvents.slice(-3).map(event => (
              <div key={`${event.at}-${event.code}`}>
                {formatTime(event.at, lang)} · {event.level} · {event.code}
              </div>
            ))}
          </div>
        )}
      </div>

      <div style={{
        padding: '14px 16px',
        background: 'var(--surface-soft)',
        border: '1px solid var(--border)',
        borderRadius: '12px',
        fontSize: '0.78rem',
        color: 'var(--text-muted)',
        lineHeight: 1.7,
        boxShadow: 'var(--shadow-card)',
      }}>
        <div style={{ fontWeight: 800, marginBottom: '6px', color: 'var(--text)' }}>
          {_t.howSyncWorks}
        </div>
        <ul style={{ margin: 0, paddingLeft: '16px' }}>
          <li>{_t.syncBullet1}</li>
          <li>{_t.syncBullet2}</li>
          <li>{_t.syncBullet3}</li>
          <li>{_t.syncBullet4}</li>
        </ul>
      </div>

      <div style={{
        background: 'var(--surface)',
        border: '1px solid var(--border)',
        borderRadius: '16px',
        padding: '18px',
        boxShadow: 'var(--shadow-soft)',
        color: 'var(--text)',
      }}>
        <div style={{ display: 'flex', alignItems: 'flex-start', justifyContent: 'space-between', gap: 12, marginBottom: 14 }}>
          <div>
            <div style={{ fontWeight: 800, fontSize: '1rem', marginBottom: '4px' }}>
              {_t.offlineDictPacks}
            </div>
            <div style={{ fontSize: '0.8rem', color: 'var(--text-muted)', lineHeight: 1.6 }}>
              {_t.offlineDictDescription}
            </div>
          </div>
          <div style={{
            padding: '6px 10px',
            borderRadius: 999,
            background: 'rgba(14, 165, 233, 0.12)',
            border: '1px solid var(--accent)',
            color: 'var(--accent)',
            fontSize: '0.74rem',
            fontWeight: 800,
            whiteSpace: 'nowrap',
          }}>
            {installedPacks.length}/{remotePacks.length || 0}
          </div>
        </div>

        {remotePacks.length === 0 ? (
          <div style={{ fontSize: '0.8rem', color: 'var(--text-muted)', padding: 14, border: '1px dashed var(--border-strong)', borderRadius: 12, background: 'var(--surface-soft)' }}>
            {_t.noPacksFound}
          </div>
        ) : (
          <div style={{ display: 'flex', flexDirection: 'column', gap: 16, maxHeight: 520, overflowY: 'auto', paddingRight: 4 }}>
            {dictionaryPackGroups.map(group => (
              <div key={group.sourceLang} style={{ display: 'flex', flexDirection: 'column', gap: 8 }}>
                {(() => {
                  const groupColor = PACK_GROUP_COLORS[group.sourceLang] ?? DEFAULT_PACK_GROUP_COLOR
                  return (
                <div style={{
                  display: 'flex',
                  justifyContent: 'space-between',
                  alignItems: 'center',
                  color: groupColor.accent,
                  fontSize: '0.72rem',
                  fontWeight: 800,
                  textTransform: 'uppercase',
                  letterSpacing: '0.04em',
                  padding: '6px 8px',
                  borderRadius: 8,
                  background: 'var(--surface-soft)',
                  border: `1px solid ${groupColor.accent}33`,
                }}>
                  <span style={{ display: 'flex', alignItems: 'center', gap: 8 }}>
                    <span style={{ width: 8, height: 8, borderRadius: 999, background: groupColor.accent, boxShadow: `0 0 12px ${groupColor.accent}` }} />
                    {getLanguageName(group.sourceLang, lang)}
                  </span>
                  <span style={{ color: groupColor.accent }}>{group.packs.length}</span>
                </div>
                  )
                })()}
                {group.packs.map(pack => {
                  const installed = installedPackIds.has(pack.id)
                  const progress = packProgress[pack.id]
                  const groupColor = PACK_GROUP_COLORS[group.sourceLang] ?? DEFAULT_PACK_GROUP_COLOR
                  return (
                    <div key={pack.id} style={{
                      display: 'flex',
                      justifyContent: 'space-between',
                      gap: 10,
                      padding: '12px',
                      border: `1px solid ${installed ? groupColor.accent : 'var(--border)'}`,
                      borderRadius: 12,
                      alignItems: 'center',
                      background: installed ? `${groupColor.accent}14` : 'var(--surface-soft)',
                      boxShadow: 'var(--shadow-card)',
                    }}>
                      <div style={{ minWidth: 0 }}>
                        <div style={{ fontWeight: 800, fontSize: '0.82rem', color: 'var(--text)' }}>{pack.label}</div>
                        <div style={{ fontSize: '0.72rem', color: 'var(--text-muted)' }}>
                          {getLanguageName(pack.sourceLang, lang)} → {getLanguageName(pack.targetLang, lang)} · {_t.wordsUnit(pack.wordCount)} · {formatPackSize(pack.sizeBytes)}
                        </div>
                        {typeof progress === 'number' && (
                          <div style={{ fontSize: '0.72rem', color: 'var(--accent)', marginTop: 4 }}>
                            {_t.downloading(progress)}
                          </div>
                        )}
                      </div>
                      {installed ? (
                        <button
                          onClick={() => handleRemovePack(pack.id)}
                          disabled={packLoading}
                          style={{
                            padding: '7px 12px',
                            background: 'transparent',
                            color: 'var(--wrong)',
                            border: '1px solid var(--wrong)',
                            borderRadius: 9,
                            cursor: packLoading ? 'not-allowed' : 'pointer',
                            fontSize: '0.75rem',
                          }}
                        >
                          {_t.remove}
                        </button>
                      ) : (
                        <button
                          onClick={() => handleDownloadPack(pack)}
                          disabled={packLoading}
                          style={{
                            padding: '7px 14px',
                            background: packLoading ? 'var(--border)' : 'var(--accent)',
                            color: packLoading ? 'var(--text-muted)' : '#fff',
                            border: '1px solid var(--accent)',
                            borderRadius: 9,
                            cursor: packLoading ? 'not-allowed' : 'pointer',
                            fontSize: '0.75rem',
                            fontWeight: 700,
                          }}
                        >
                          {_t.download}
                        </button>
                      )}
                    </div>
                  )
                })}
              </div>
            ))}
          </div>
        )}

        {packResult && (
          <div style={{
            marginTop: '10px',
            padding: '8px 12px',
            background: packIsError ? 'rgba(244,67,54,0.1)' : 'rgba(76,175,80,0.12)',
            border: `1px solid ${packIsError ? 'var(--wrong)' : 'var(--correct)'}`,
            borderRadius: '6px',
            fontSize: '0.82rem',
            color: packIsError ? 'var(--wrong)' : 'var(--correct)',
          }}>
            {packResult}
          </div>
        )}
      </div>

    </div>
  )
}

// Phase 0 telemetry helper.
//
// QuizCard already writes a rolling answer-by-answer audit trail into
// chrome.storage.local under INTERNAL_V2_INTEGRITY_LOG_KEY (see
// QuizCard.tsx → appendIntegrityLog). This module exposes a typed reader
// plus a small "download as JSON" helper so a dev build can surface the
// log through the Options UI without changing the writer.
//
// Pure observability. No scheduler / persistence / sync behaviour is
// affected by anything in this file.

import type { IntegrityAnswerLogEntry, IntegrityLogSummary } from '../core/quiz/diagnostics/integrity'

export const INTERNAL_V2_INTEGRITY_LOG_KEY = '__vocabtapInternalV2IntegrityLog'

export interface IntegrityLogStored {
  updatedAt: number
  summary: IntegrityLogSummary
  entries: IntegrityAnswerLogEntry[]
}

export async function getIntegrityLog(): Promise<IntegrityLogStored | null> {
  const result = await chrome.storage.local.get(INTERNAL_V2_INTEGRITY_LOG_KEY)
  const raw = result[INTERNAL_V2_INTEGRITY_LOG_KEY]
  if (!raw || typeof raw !== 'object') return null
  const candidate = raw as Partial<IntegrityLogStored>
  if (!Array.isArray(candidate.entries)) return null
  return {
    updatedAt: typeof candidate.updatedAt === 'number' ? candidate.updatedAt : 0,
    summary: (candidate.summary ?? {}) as IntegrityLogSummary,
    entries: candidate.entries as IntegrityAnswerLogEntry[],
  }
}

// Match the same dev-build heuristic QuizCard already uses when deciding
// whether to auto-enable the hidden V2 diagnostics. The DEV vite build
// renames the extension to "VocabTap DEV — Internal V2".
export function isSchedulerTelemetryDevBuild(): boolean {
  try {
    const manifestName = chrome.runtime.getManifest?.().name ?? ''
    return /\bDEV\b|Internal V2/i.test(manifestName)
  } catch {
    return false
  }
}

// Build a stable filename so successive exports don't overwrite each other
// in the user's Downloads folder.
function buildExportFilename(now = Date.now()): string {
  const d = new Date(now)
  const pad = (n: number) => String(n).padStart(2, '0')
  return `vocabtap-integrity-log-${d.getFullYear()}${pad(d.getMonth() + 1)}${pad(d.getDate())}-${pad(d.getHours())}${pad(d.getMinutes())}${pad(d.getSeconds())}.json`
}

export interface DownloadIntegrityLogResult {
  ok: boolean
  reason?: 'empty' | 'error'
  entryCount: number
  filename?: string
}

export async function downloadIntegrityLog(): Promise<DownloadIntegrityLogResult> {
  let log: IntegrityLogStored | null = null
  try {
    log = await getIntegrityLog()
  } catch (error) {
    console.error('[VocabTap:integrityLog] read failed', error)
    return { ok: false, reason: 'error', entryCount: 0 }
  }
  if (!log || log.entries.length === 0) {
    return { ok: false, reason: 'empty', entryCount: 0 }
  }
  try {
    const payload = JSON.stringify(log, null, 2)
    const blob = new Blob([payload], { type: 'application/json' })
    const url = URL.createObjectURL(blob)
    const filename = buildExportFilename()
    const a = document.createElement('a')
    a.href = url
    a.download = filename
    document.body.appendChild(a)
    a.click()
    document.body.removeChild(a)
    // Defer revoke so the browser has time to start the download.
    setTimeout(() => URL.revokeObjectURL(url), 1000)
    return { ok: true, entryCount: log.entries.length, filename }
  } catch (error) {
    console.error('[VocabTap:integrityLog] download failed', error)
    return { ok: false, reason: 'error', entryCount: log.entries.length }
  }
}

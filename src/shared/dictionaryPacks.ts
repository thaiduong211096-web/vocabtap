import type { LanguageCode } from './types'
import { importDictionaryPack, type DictionaryPackInput, type InstalledDictionaryPack } from './dictionaryPacksDb'

export const DICTIONARY_PACKS_BASE_URL = 'https://firebasestorage.googleapis.com/v0/b/quizztap-465f0.firebasestorage.app/o/'
export const DICTIONARY_PACKS_MANIFEST_URL = `${DICTIONARY_PACKS_BASE_URL}manifest-public.json?alt=media`

export interface RemoteDictionaryPackMeta {
  id: string
  label: string
  sourceLang: LanguageCode
  targetLang: LanguageCode
  version?: string
  wordCount: number
  sizeBytes: number
  file: string
  sha256?: string
  format?: string
  public?: boolean
}

export interface DictionaryPackManifest {
  version: number
  generatedAt: string
  packs: RemoteDictionaryPackMeta[]
}

export async function fetchDictionaryPackManifest(): Promise<DictionaryPackManifest> {
  const response = await fetch(DICTIONARY_PACKS_MANIFEST_URL)
  if (!response.ok) throw new Error(`HTTP ${response.status}`)
  const parsed = await response.json() as DictionaryPackManifest
  if (!Array.isArray(parsed.packs)) throw new Error('Invalid dictionary manifest')
  return parsed
}

export function buildDictionaryPackUrl(file: string): string {
  return `${DICTIONARY_PACKS_BASE_URL}${encodeURIComponent(file)}?alt=media`
}

export async function downloadAndImportDictionaryPack(
  remote: RemoteDictionaryPackMeta,
  onProgress?: (pct: number) => void,
): Promise<InstalledDictionaryPack> {
  onProgress?.(0)
  const response = await fetch(buildDictionaryPackUrl(remote.file))
  if (!response.ok) throw new Error(`HTTP ${response.status}`)
  const contentLength = Number(response.headers.get('Content-Length') ?? remote.sizeBytes ?? 0)
  const reader = response.body?.getReader()
  if (!reader) throw new Error('Could not read dictionary pack stream')

  const chunks: Uint8Array[] = []
  let received = 0
  while (true) {
    const { done, value } = await reader.read()
    if (done) break
    if (value) {
      chunks.push(value)
      received += value.byteLength
      if (contentLength > 0) onProgress?.(Math.round((received / contentLength) * 50))
    }
  }

  onProgress?.(50)
  const merged = new Uint8Array(received)
  let offset = 0
  for (const chunk of chunks) {
    merged.set(chunk, offset)
    offset += chunk.length
  }

  const parsed = JSON.parse(new TextDecoder().decode(merged)) as DictionaryPackInput
  if (parsed.meta) {
    parsed.meta.sizeBytes = remote.sizeBytes
  }
  const installed = await importDictionaryPack(parsed, pct => onProgress?.(50 + Math.round(pct / 2)))
  onProgress?.(100)
  return installed
}

export function formatPackSize(bytes: number): string {
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(0)} KB`
  return `${(bytes / 1024 / 1024).toFixed(1)} MB`
}

import type { LanguageCode } from './types'

const DB_NAME = 'quizzz-dictionary-packs'
const DB_VERSION = 1
const ENTRY_STORE = 'entries'
const PACK_STORE = 'packs'
const BATCH_SIZE = 2000

let dbPromise: Promise<IDBDatabase> | null = null

export interface DictionaryPackEntry {
  id: string
  packId: string
  sourceLang: LanguageCode
  targetLang: LanguageCode
  word: string
  reading?: string
  definitions: string[]
  traditional?: string
  jlpt?: string
  hsk?: string
  partOfSpeech?: string
}

export interface InstalledDictionaryPack {
  id: string
  label: string
  sourceLang: LanguageCode
  targetLang: LanguageCode
  wordCount: number
  sizeBytes?: number
  installedAt: number
}

export interface DictionaryPackInput {
  meta?: {
    id?: string
    label?: string
    sourceLang?: LanguageCode
    targetLang?: LanguageCode
    wordCount?: number
    sizeBytes?: number
  }
  words?: Array<{
    word?: string
    reading?: string
    definitions?: string[]
    traditional?: string
    jlpt?: string
    hsk?: string
    partOfSpeech?: string
  }>
}

function openPacksDB(): Promise<IDBDatabase> {
  if (dbPromise) return dbPromise
  dbPromise = new Promise<IDBDatabase>((resolve, reject) => {
    const req = indexedDB.open(DB_NAME, DB_VERSION)
    req.onupgradeneeded = (event) => {
      const db = (event.target as IDBOpenDBRequest).result
      if (!db.objectStoreNames.contains(ENTRY_STORE)) {
        const entries = db.createObjectStore(ENTRY_STORE, { keyPath: 'id' })
        entries.createIndex('packWord', ['packId', 'word'], { unique: true })
        entries.createIndex('languageWord', ['sourceLang', 'targetLang', 'word'], { unique: false })
      }
      if (!db.objectStoreNames.contains(PACK_STORE)) {
        db.createObjectStore(PACK_STORE, { keyPath: 'id' })
      }
    }
    req.onsuccess = (event) => resolve((event.target as IDBOpenDBRequest).result)
    req.onerror = () => reject(req.error)
  })
  return dbPromise
}

export async function importDictionaryPack(
  pack: DictionaryPackInput,
  onProgress?: (pct: number) => void,
): Promise<InstalledDictionaryPack> {
  const packId = String(pack.meta?.id || '').trim()
  const sourceLang = pack.meta?.sourceLang
  const targetLang = pack.meta?.targetLang
  if (!packId || !sourceLang || !targetLang || !Array.isArray(pack.words)) {
    throw new Error('Invalid dictionary pack')
  }

  await removeDictionaryPack(packId)

  const entries: DictionaryPackEntry[] = pack.words.flatMap((item) => {
    const word = String(item.word || '').trim()
    const definitions = Array.isArray(item.definitions)
      ? item.definitions.flatMap(v => {
          const t = String(v).trim()
          return t ? [t] : []
        })
      : []
    if (!word || definitions.length === 0) return []
    return [{
      id: `${packId}:${word}`,
      packId,
      sourceLang,
      targetLang,
      word,
      reading: item.reading ? String(item.reading).trim() : undefined,
      definitions,
      traditional: item.traditional ? String(item.traditional).trim() : undefined,
      jlpt: item.jlpt ? String(item.jlpt).trim() : undefined,
      hsk: item.hsk ? String(item.hsk).trim() : undefined,
      partOfSpeech: item.partOfSpeech ? String(item.partOfSpeech).trim() : undefined,
    }]
  })

  const db = await openPacksDB()
  const installed: InstalledDictionaryPack = {
    id: packId,
    label: String(pack.meta?.label || packId),
    sourceLang,
    targetLang,
    wordCount: entries.length,
    sizeBytes: pack.meta?.sizeBytes,
    installedAt: Date.now(),
  }

  for (let start = 0; start < entries.length; start += BATCH_SIZE) {
    const batch = entries.slice(start, start + BATCH_SIZE)
    await new Promise<void>((resolve, reject) => {
      const tx = db.transaction([ENTRY_STORE, PACK_STORE], 'readwrite')
      const entryStore = tx.objectStore(ENTRY_STORE)
      for (const entry of batch) entryStore.put(entry)
      if (start === 0) tx.objectStore(PACK_STORE).put(installed)
      tx.oncomplete = () => {
        onProgress?.(Math.round(((start + batch.length) / entries.length) * 100))
        resolve()
      }
      tx.onerror = () => reject(tx.error)
      tx.onabort = () => reject(tx.error)
    })
  }

  if (entries.length === 0) {
    await new Promise<void>((resolve, reject) => {
      const tx = db.transaction(PACK_STORE, 'readwrite')
      tx.objectStore(PACK_STORE).put(installed)
      tx.oncomplete = () => resolve()
      tx.onerror = () => reject(tx.error)
    })
  }

  return installed
}

export async function searchDictionaryPack(
  sourceLang: LanguageCode,
  targetLang: LanguageCode,
  word: string,
): Promise<DictionaryPackEntry | undefined> {
  const db = await openPacksDB()
  return new Promise<DictionaryPackEntry | undefined>((resolve, reject) => {
    const tx = db.transaction(ENTRY_STORE, 'readonly')
    const idx = tx.objectStore(ENTRY_STORE).index('languageWord')
    const req = idx.get([sourceLang, targetLang, word])
    req.onsuccess = () => resolve(req.result as DictionaryPackEntry | undefined)
    req.onerror = () => reject(req.error)
  })
}

export async function getInstalledDictionaryPacks(): Promise<InstalledDictionaryPack[]> {
  const db = await openPacksDB()
  return new Promise<InstalledDictionaryPack[]>((resolve, reject) => {
    const tx = db.transaction(PACK_STORE, 'readonly')
    const req = tx.objectStore(PACK_STORE).getAll()
    req.onsuccess = () => resolve((req.result as InstalledDictionaryPack[]).sort((a, b) => a.id.localeCompare(b.id)))
    req.onerror = () => reject(req.error)
  })
}

export async function removeDictionaryPack(packId: string): Promise<void> {
  const db = await openPacksDB()
  await new Promise<void>((resolve, reject) => {
    const tx = db.transaction(ENTRY_STORE, 'readwrite')
    const store = tx.objectStore(ENTRY_STORE)
    const idx = store.index('packWord')
    const range = IDBKeyRange.bound([packId, ''], [packId, '\uffff'])
    const req = idx.openCursor(range)
    req.onsuccess = () => {
      const cursor = req.result
      if (cursor) {
        cursor.delete()
        cursor.continue()
      }
    }
    tx.oncomplete = () => resolve()
    tx.onerror = () => reject(tx.error)
    tx.onabort = () => reject(tx.error)
  })
  await new Promise<void>((resolve, reject) => {
    const tx = db.transaction(PACK_STORE, 'readwrite')
    tx.objectStore(PACK_STORE).delete(packId)
    tx.oncomplete = () => resolve()
    tx.onerror = () => reject(tx.error)
  })
}

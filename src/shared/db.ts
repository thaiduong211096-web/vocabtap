import { DictEntry } from './types'

const DB_NAME = 'quizzz-dict'
const DB_VERSION = 1
const STORE_NAME = 'entries'
const BATCH_SIZE = 1000

// Cached promise — openDB() only runs once per SW/page lifecycle
let dbPromise: Promise<IDBDatabase> | null = null

export function openDB(): Promise<IDBDatabase> {
  if (dbPromise) return dbPromise

  dbPromise = new Promise<IDBDatabase>((resolve, reject) => {
    const req = indexedDB.open(DB_NAME, DB_VERSION)

    req.onupgradeneeded = (event) => {
      const db = (event.target as IDBOpenDBRequest).result
      if (!db.objectStoreNames.contains(STORE_NAME)) {
        const store = db.createObjectStore(STORE_NAME, { keyPath: 'word' })
        store.createIndex('word', 'word', { unique: true })
      }
    }

    req.onsuccess = (event) => resolve((event.target as IDBOpenDBRequest).result)
    req.onerror = (event) => reject((event.target as IDBOpenDBRequest).error)
  })

  return dbPromise
}

export async function searchDict(word: string): Promise<DictEntry | undefined> {
  const db = await openDB()
  return new Promise<DictEntry | undefined>((resolve, reject) => {
    const tx = db.transaction(STORE_NAME, 'readonly')
    const req = tx.objectStore(STORE_NAME).get(word)
    req.onsuccess = () => resolve(req.result as DictEntry | undefined)
    req.onerror = () => reject(req.error)
  })
}

export async function importEntries(
  entries: DictEntry[],
  onProgress?: (pct: number) => void,
): Promise<void> {
  const db = await openDB()
  const total = entries.length
  if (total === 0) { onProgress?.(100); return }

  let processed = 0

  for (let start = 0; start < total; start += BATCH_SIZE) {
    const batch = entries.slice(start, start + BATCH_SIZE)
    await new Promise<void>((resolve, reject) => {
      const tx = db.transaction(STORE_NAME, 'readwrite')
      const store = tx.objectStore(STORE_NAME)
      for (const entry of batch) store.put(entry)
      tx.oncomplete = () => {
        processed += batch.length
        onProgress?.(Math.round((processed / total) * 100))
        resolve()
      }
      tx.onerror = () => reject(tx.error)
      tx.onabort = () => reject(tx.error)
    })
  }
}

export async function clearDict(): Promise<void> {
  const db = await openDB()
  return new Promise<void>((resolve, reject) => {
    const tx = db.transaction(STORE_NAME, 'readwrite')
    const req = tx.objectStore(STORE_NAME).clear()
    req.onsuccess = () => resolve()
    req.onerror = () => reject(req.error)
  })
}

export async function getDictCount(): Promise<number> {
  const db = await openDB()
  return new Promise<number>((resolve, reject) => {
    const tx = db.transaction(STORE_NAME, 'readonly')
    const req = tx.objectStore(STORE_NAME).count()
    req.onsuccess = () => resolve(req.result)
    req.onerror = () => reject(req.error)
  })
}

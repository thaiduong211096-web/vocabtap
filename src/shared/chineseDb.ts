import type { LanguageCode } from './types'

// ---------- Chinese dictionary entry ----------

export interface ChineseDictEntry {
  /** Simplified form (keyPath) */
  simplified: string
  /** Traditional form */
  traditional: string
  /** Pinyin with tone numbers, e.g. "ni3 hao3" */
  pinyin: string
  /** Pinyin with tone marks, e.g. "nǐ hǎo" */
  pinyinDisplay: string
  /** Definitions grouped by language */
  definitions: string[]
  /** Optional HSK level */
  hsk?: string
  /** Optional part of speech */
  partOfSpeech?: string
}

// ---------- IndexedDB ----------

const DB_NAME = 'quizzz-chinese-dict'
const DB_VERSION = 1
const STORE_NAME = 'entries'
const BATCH_SIZE = 2000

let dbPromise: Promise<IDBDatabase> | null = null

function openChineseDB(): Promise<IDBDatabase> {
  if (dbPromise) return dbPromise

  dbPromise = new Promise<IDBDatabase>((resolve, reject) => {
    const req = indexedDB.open(DB_NAME, DB_VERSION)

    req.onupgradeneeded = (event) => {
      const db = (event.target as IDBOpenDBRequest).result
      if (!db.objectStoreNames.contains(STORE_NAME)) {
        const store = db.createObjectStore(STORE_NAME, { keyPath: 'simplified' })
        store.createIndex('traditional', 'traditional', { unique: false })
      }
    }

    req.onsuccess = (event) => resolve((event.target as IDBOpenDBRequest).result)
    req.onerror = (event) => reject((event.target as IDBOpenDBRequest).error)
  })

  return dbPromise
}

export async function searchChineseDict(word: string): Promise<ChineseDictEntry | undefined> {
  const db = await openChineseDB()

  // Try simplified lookup first
  const simplified = await new Promise<ChineseDictEntry | undefined>((resolve, reject) => {
    const tx = db.transaction(STORE_NAME, 'readonly')
    const req = tx.objectStore(STORE_NAME).get(word)
    req.onsuccess = () => resolve(req.result as ChineseDictEntry | undefined)
    req.onerror = () => reject(req.error)
  })
  if (simplified) return simplified

  // Try traditional → simplified lookup via index
  return new Promise<ChineseDictEntry | undefined>((resolve, reject) => {
    const tx = db.transaction(STORE_NAME, 'readonly')
    const idx = tx.objectStore(STORE_NAME).index('traditional')
    const req = idx.get(word)
    req.onsuccess = () => resolve(req.result as ChineseDictEntry | undefined)
    req.onerror = () => reject(req.error)
  })
}

/**
 * Prefix search: find entries whose simplified form starts with the given prefix.
 * Used for longest-match segmentation.
 */
export async function searchChineseDictPrefix(prefix: string, maxResults = 20): Promise<ChineseDictEntry[]> {
  const db = await openChineseDB()
  return new Promise<ChineseDictEntry[]>((resolve, reject) => {
    const tx = db.transaction(STORE_NAME, 'readonly')
    const store = tx.objectStore(STORE_NAME)
    const upper = prefix.slice(0, -1) + String.fromCharCode(prefix.charCodeAt(prefix.length - 1) + 1)
    const range = IDBKeyRange.bound(prefix, upper, false, true)
    const req = store.openCursor(range)
    const results: ChineseDictEntry[] = []
    req.onsuccess = () => {
      const cursor = req.result
      if (cursor && results.length < maxResults) {
        results.push(cursor.value as ChineseDictEntry)
        cursor.continue()
      } else {
        resolve(results)
      }
    }
    req.onerror = () => reject(req.error)
  })
}

export async function importChineseEntries(
  entries: ChineseDictEntry[],
  onProgress?: (pct: number) => void,
): Promise<void> {
  const db = await openChineseDB()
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

export async function clearChineseDict(): Promise<void> {
  const db = await openChineseDB()
  return new Promise<void>((resolve, reject) => {
    const tx = db.transaction(STORE_NAME, 'readwrite')
    const req = tx.objectStore(STORE_NAME).clear()
    req.onsuccess = () => resolve()
    req.onerror = () => reject(req.error)
  })
}

export async function getChineseDictCount(): Promise<number> {
  const db = await openChineseDB()
  return new Promise<number>((resolve, reject) => {
    const tx = db.transaction(STORE_NAME, 'readonly')
    const req = tx.objectStore(STORE_NAME).count()
    req.onsuccess = () => resolve(req.result)
    req.onerror = () => reject(req.error)
  })
}

// ---------- CC-CEDICT parser ----------

// CC-CEDICT line format:
// Traditional Simplified [pinyin] /definition1/definition2/.../
// Lines starting with # are comments.

const VOWEL_SET = new Set(['a', 'e', 'i', 'o', 'u', 'ü'])

const TONE_MAP: Record<string, Record<string, string>> = {
  a: { '1': 'ā', '2': 'á', '3': 'ǎ', '4': 'à' },
  e: { '1': 'ē', '2': 'é', '3': 'ě', '4': 'è' },
  i: { '1': 'ī', '2': 'í', '3': 'ǐ', '4': 'ì' },
  o: { '1': 'ō', '2': 'ó', '3': 'ǒ', '4': 'ò' },
  u: { '1': 'ū', '2': 'ú', '3': 'ǔ', '4': 'ù' },
  ü: { '1': 'ǖ', '2': 'ǘ', '3': 'ǚ', '4': 'ǜ' },
}

function numericPinyinToDisplay(pinyin: string): string {
  return pinyin.split(' ').map(syllable => {
    const tone = syllable.match(/[1-4]$/)?.[0]
    if (!tone) return syllable.replace(/5$/, '')

    let base = syllable.slice(0, -1).toLowerCase()
    // Convert v → ü (CC-CEDICT convention)
    base = base.replace(/v/g, 'ü')

    // Apply tone mark: priority order a/e > ou > last vowel
    const vowelSet = VOWEL_SET
    let toneIdx = -1

    if (base.includes('a')) toneIdx = base.indexOf('a')
    else if (base.includes('e')) toneIdx = base.indexOf('e')
    else if (base.includes('ou')) toneIdx = base.indexOf('o')
    else {
      // Find last vowel
      for (let i = base.length - 1; i >= 0; i--) {
        if (vowelSet.has(base[i])) { toneIdx = i; break }
      }
    }

    if (toneIdx === -1) return base
    const vowel = base[toneIdx]
    const replacement = TONE_MAP[vowel]?.[tone] ?? vowel
    return base.slice(0, toneIdx) + replacement + base.slice(toneIdx + 1)
  }).join(' ')
}

const CEDICT_LINE = /^(\S+)\s+(\S+)\s+\[([^\]]+)]\s+\/(.+)\/\s*$/

export function parseCedictLine(line: string): ChineseDictEntry | null {
  const m = line.match(CEDICT_LINE)
  if (!m) return null

  const traditional = m[1]
  const simplified = m[2]
  const pinyinRaw = m[3]
  const defsRaw = m[4]

  const pinyin = pinyinRaw.trim()
  const pinyinDisplay = numericPinyinToDisplay(pinyin)
  const definitions = defsRaw.split('/').flatMap(d => {
    const t = d.trim()
    return t ? [t] : []
  })

  if (!simplified || definitions.length === 0) return null

  // Guess HSK from definitions
  const hskMatch = definitions.join(' ').match(/\bHSK\s*([\d])\b/i)
  const hsk = hskMatch ? `HSK${hskMatch[1]}` : undefined

  return {
    simplified,
    traditional,
    pinyin,
    pinyinDisplay,
    definitions,
    hsk,
  }
}

export function parseCedictFile(content: string): ChineseDictEntry[] {
  const entries: ChineseDictEntry[] = []
  const lines = content.split('\n')

  // CC-CEDICT may have multiple entries for the same simplified form.
  // We merge definitions for the same simplified+pinyin pair.
  const mergeMap = new Map<string, ChineseDictEntry>()
  const defSetCache = new WeakMap<ChineseDictEntry, Set<string>>()
  const getDefSet = (entry: ChineseDictEntry): Set<string> => {
    let s = defSetCache.get(entry)
    if (!s) {
      s = new Set(entry.definitions)
      defSetCache.set(entry, s)
    }
    return s
  }

  for (const line of lines) {
    if (line.startsWith('#') || !line.trim()) continue
    const entry = parseCedictLine(line)
    if (!entry) continue

    const key = `${entry.simplified}|${entry.pinyin}`
    const existing = mergeMap.get(key)
    if (existing) {
      // Merge definitions (Set lookup avoids O(n^2))
      const existingDefs = getDefSet(existing)
      for (const def of entry.definitions) {
        if (!existingDefs.has(def)) {
          existing.definitions.push(def)
          existingDefs.add(def)
        }
      }
    } else {
      mergeMap.set(key, entry)
    }
  }

  // For entries with same simplified but different pinyin, keep the first as primary
  // and merge definitions
  const bySimplified = new Map<string, ChineseDictEntry>()
  for (const entry of mergeMap.values()) {
    const existing = bySimplified.get(entry.simplified)
    if (existing) {
      // Merge definitions from other pinyin readings (Set lookup)
      const existingDefs = getDefSet(existing)
      for (const def of entry.definitions) {
        if (!existingDefs.has(def)) {
          existing.definitions.push(def)
          existingDefs.add(def)
        }
      }
      // If this has a different pinyin, append as alternate
      if (existing.pinyin !== entry.pinyin) {
        existing.pinyinDisplay = `${existing.pinyinDisplay} / ${entry.pinyinDisplay}`
      }
    } else {
      bySimplified.set(entry.simplified, { ...entry })
    }
  }

  for (const entry of bySimplified.values()) {
    entries.push(entry)
  }

  return entries
}

// ---------- Helpers ----------

const CJK_REGEX = /[\u4e00-\u9fff\u3400-\u4dbf]/

export function isChinese(text: string): boolean {
  return CJK_REGEX.test(text)
}

/**
 * Detect if text is more likely Chinese than Japanese.
 * Japanese text typically contains hiragana/katakana alongside kanji.
 */
export function isLikelyChinese(text: string): boolean {
  const hasKana = /[\u3040-\u30ff]/.test(text)
  const hasCJK = CJK_REGEX.test(text)
  // If text has CJK but no kana, it's more likely Chinese
  return hasCJK && !hasKana
}

/**
 * Convert traditional Chinese characters to simplified (basic mapping).
 * For production use, a full mapping table would be needed.
 * This uses a lightweight approach: if the word is in the dictionary,
 * the traditional→simplified mapping is already handled by the DB index.
 */
export function toSimplified(text: string): string {
  // The IndexedDB lookup handles traditional → simplified via the index.
  // This is a pass-through for now.
  return text
}

/**
 * Detect the target language for a given source language.
 * Used when no explicit context is available.
 */
export function getDefaultTargetLang(sourceLang: LanguageCode): LanguageCode {
  if (sourceLang === 'zh') return 'en'
  if (sourceLang === 'ja') return 'vi'
  return 'en'
}

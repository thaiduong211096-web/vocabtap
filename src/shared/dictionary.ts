import { DictEntry, Word, type LanguageCode } from './types'
import { searchDict } from './db'
import { searchChineseDict } from './chineseDb'
import { searchDictionaryPack } from './dictionaryPacksDb'
import { getSettings, getActiveDeck } from './storage'
import { normalizeJlptLabel } from './jlpt'
import { resolveAppLanguage } from './i18n'
import { translateWithFallbackProxy } from './translation'

// ---------- Dictionary provider abstraction ----------

export interface DeckLookupContext {
  sourceLang: LanguageCode
  targetLang: LanguageCode
}

export interface DictionaryProvider {
  supports(ctx: DeckLookupContext): boolean
  lookup(word: string, ctx: DeckLookupContext): Promise<LookupResultData | null>
}

// ---------- Lookup flow ----------

export type LookupSource = 'local-dict' | 'dictionary-pack' | 'online' | 'translation-api' | 'none'

export interface LookupResultData {
  reading?: string
  definition?: string
  tags?: { jlpt?: string; partOfSpeech?: string }
  source: LookupSource
  hasLocalEntry: boolean
  canAutoSave: boolean
  needsConfirmation: boolean
}

function buildLookupResult(
  word: string,
  partial?: Partial<Word>,
  source: LookupSource = 'none',
  hasLocalEntry = false,
): LookupResultData {
  const reading = partial?.reading?.trim() ?? ''
  const definition = partial?.definition?.trim() ?? ''
  const jlpt = partial?.tags?.jlpt
  const partOfSpeech = partial?.tags?.partOfSpeech?.trim() ?? ''
  const hasReading = !!reading && reading !== word
  const canAutoSave = !!definition && (hasLocalEntry ? hasReading : source !== 'none')

  return {
    reading: reading || undefined,
    definition: definition || undefined,
    tags: jlpt || partOfSpeech ? { jlpt: normalizeJlptLabel(jlpt), partOfSpeech: partOfSpeech || undefined } : undefined,
    source,
    hasLocalEntry,
    canAutoSave,
    needsConfirmation: !canAutoSave,
  }
}

async function fetchOnlineLookup(word: string): Promise<Partial<Word> | undefined> {
  const apiUrl = `https://jisho.org/api/v1/search/words?keyword=${encodeURIComponent(word)}`
  try {
    const response = await fetch(apiUrl)
    if (!response.ok) return undefined
    const data = await response.json() as { data?: Array<{ japanese?: Array<{ word?: string; reading?: string }>; senses?: Array<{ english_definitions?: string[]; parts_of_speech?: string[] }> }> }
    const first = Array.isArray(data.data) && data.data[0]
    if (!first) return undefined

    const reading = first.japanese?.[0]?.reading ?? ''
    const definitions = first.senses?.[0]?.english_definitions ?? []
    const partOfSpeech = first.senses?.[0]?.parts_of_speech?.[0] ?? undefined
    if (definitions.length === 0) return undefined

    return {
      reading: reading || undefined,
      definition: definitions.join('; '),
      tags: {
        partOfSpeech: partOfSpeech ? String(partOfSpeech).trim() : undefined,
      },
    }
  } catch {
    return undefined
  }
}

// ---------- Japanese provider ----------

async function japaneseLookup(word: string, ctx: DeckLookupContext): Promise<LookupResultData> {
  if (ctx.targetLang === 'en') {
    const online = await fetchOnlineLookup(word)
    if (online) return buildLookupResult(word, online, 'online', false)
    return buildLookupResult(word)
  }

  const settings = await getSettings()
  if (settings.dictEnabled !== false) {
    const local = await searchDict(word)
    if (local) {
      return buildLookupResult(word, {
        reading: local.reading ?? '',
        definition: local.definitions[0] ?? '',
        tags: {
          jlpt: normalizeJlptLabel(local.jlpt),
          partOfSpeech: local.partOfSpeech,
        },
      }, 'local-dict', true)
    }
  }

  return buildLookupResult(word)
}

const japaneseDictionaryProvider: DictionaryProvider = {
  supports: (ctx) => ctx.sourceLang === 'ja',
  lookup: japaneseLookup,
}

// ---------- Chinese provider ----------

async function lookupTranslationFallback(word: string, ctx: DeckLookupContext): Promise<LookupResultData | null> {
  const translated = await translateWithFallbackProxy({
    text: word,
    sourceLang: ctx.sourceLang,
    targetLang: ctx.targetLang,
  })
  if (!translated) return null
  return buildLookupResult(word, {
    reading: translated.romanization ?? '',
    definition: translated.translatedText,
  }, 'translation-api', false)
}

async function chineseLookup(word: string, ctx: DeckLookupContext): Promise<LookupResultData> {
  const settings = await getSettings()

  if (settings.dictEnabled !== false) {
    const local = await searchChineseDict(word)
    if (local) {
      return buildLookupResult(word, {
        reading: local.pinyinDisplay ?? '',
        definition: local.definitions[0] ?? '',
        tags: {
          jlpt: local.hsk,
          partOfSpeech: local.partOfSpeech,
        },
      }, 'local-dict', true)
    }
  }

  const fallback = await lookupTranslationFallback(word, ctx)
  if (fallback) return fallback

  return buildLookupResult(word)
}

const chineseDictionaryProvider: DictionaryProvider = {
  supports: (ctx) => ctx.sourceLang === 'zh',
  lookup: chineseLookup,
}

// ---------- Generic translation fallback provider ----------

const translationFallbackProvider: DictionaryProvider = {
  supports: (ctx) => ctx.sourceLang !== ctx.targetLang,
  lookup: lookupTranslationFallback,
}

const dictionaryPackProvider: DictionaryProvider = {
  supports: (ctx) => ctx.sourceLang !== ctx.targetLang,
  lookup: async (word, ctx) => {
    const settings = await getSettings()
    if (settings.dictEnabled === false) return null
    const local = await searchDictionaryPack(ctx.sourceLang, ctx.targetLang, word)
    if (!local) return null
    return buildLookupResult(word, {
      reading: local.reading ?? '',
      definition: local.definitions[0] ?? '',
      tags: {
        jlpt: normalizeJlptLabel(local.jlpt || local.hsk),
        partOfSpeech: local.partOfSpeech,
      },
    }, 'dictionary-pack', true)
  },
}

// ---------- Provider registry ----------

const providers: DictionaryProvider[] = [
  dictionaryPackProvider,
  japaneseDictionaryProvider,
  chineseDictionaryProvider,
  translationFallbackProvider,
]

export async function lookup(word: string, ctx?: DeckLookupContext): Promise<LookupResultData> {
  let deckCtx = ctx
  if (!deckCtx) {
    try {
      const deck = await getActiveDeck()
      deckCtx = { sourceLang: deck.sourceLang, targetLang: deck.targetLang }
    } catch {
      const settings = await getSettings()
      const appLang = resolveAppLanguage(settings)
      deckCtx = { sourceLang: 'ja', targetLang: appLang === 'en' ? 'en' : 'vi' }
    }
  }

  for (const provider of providers) {
    if (provider.supports(deckCtx)) {
      const result = await provider.lookup(word, deckCtx)
      if (result) return result
    }
  }

  return buildLookupResult(word)
}

// ---------- JSON dictionary import ----------

// Supports multiple formats:
//  1. App format:     { words: [{ word, reading, meaning_vi, meaning_en, jlpt, type }] }
//  2. DictEntry:      [{ word, reading, definitions[], jlpt, partOfSpeech }]
//  3. Yomichan/Yomitan term bank: [[word, reading, def_tags, rules, score, [defs], seq, term_tags], ...]
export function parseJsonDictFile(raw: unknown): DictEntry[] {
  if (!raw || typeof raw !== 'object') return []

  // Yomichan: top-level array where first element is also an array
  if (Array.isArray(raw)) {
    if (raw.length > 0 && Array.isArray(raw[0])) {
      return (raw as unknown[][]).flatMap(parseYomichanEntry).filter((e): e is DictEntry => e !== null)
    }
    // Plain DictEntry array or app-format word array
    return (raw as unknown[])
      .map((item) => mapJsonEntry(item as Record<string, unknown>))
      .filter((e): e is DictEntry => e !== null)
  }

  const obj = raw as Record<string, unknown>
  const arr: unknown[] = Array.isArray(obj['words'])
    ? (obj['words'] as unknown[])
    : []

  return arr
    .map((item) => mapJsonEntry(item as Record<string, unknown>))
    .filter((e): e is DictEntry => e !== null)
}

// Yomichan entry: [word, reading, def_tags, rules, score, definitions, sequence, term_tags]
// definitions can be string[] or StructuredContent[]
function parseYomichanEntry(row: unknown[]): DictEntry | null {
  const word = typeof row[0] === 'string' ? row[0].trim() : ''
  if (!word) return null
  const reading = typeof row[1] === 'string' ? row[1].trim() : ''
  const defTags = typeof row[2] === 'string' ? row[2] : ''

  // Parse definitions: may be strings or structured objects
  const rawDefs = Array.isArray(row[5]) ? row[5] : []
  const definitions: string[] = rawDefs.flatMap((d: unknown) => {
    if (typeof d === 'string') return d ? [d] : []
    if (d && typeof d === 'object') {
      // StructuredContent: try to extract text recursively
      const text = extractYomichanText(d as Record<string, unknown>)
      return text ? [text] : []
    }
    return []
  })

  // Guess JLPT from def tags or term tags
  const allTags = `${defTags} ${typeof row[7] === 'string' ? row[7] : ''}`
  const jlptMatch = allTags.match(/\b(N[1-5])\b/i)
  const jlpt = jlptMatch ? jlptMatch[1].toUpperCase() : undefined

  // Guess partOfSpeech from def tags
  const pos = guessPos(defTags)

  return {
    word,
    reading: reading && reading !== word ? reading : undefined,
    definitions,
    jlpt,
    partOfSpeech: pos,
  }
}

function extractYomichanText(obj: Record<string, unknown>): string {
  if (typeof obj['content'] === 'string') return obj['content']
  if (Array.isArray(obj['content'])) {
    return (obj['content'] as unknown[]).map(c =>
      typeof c === 'string' ? c : (c && typeof c === 'object' ? extractYomichanText(c as Record<string, unknown>) : '')
    ).join('')
  }
  return ''
}

const YOMICHAN_POS: [RegExp, string][] = [
  [/\bv[1-5k-z]\b|\bvs\b|\bvi\b|\bvt\b/, 'động từ'],
  [/\bn\b/, 'danh từ'],
  [/\badj-i\b/, 'tính từ'],
  [/\badj-na\b/, 'tính từ-na'],
  [/\badv\b/, 'phó từ'],
  [/\bconj\b/, 'liên từ'],
  [/\bprt\b/, 'trợ từ'],
  [/\bint\b/, 'thán từ'],
  [/\bpref\b/, 'tiếp đầu ngữ'],
]

function guessPos(tags: string): string | undefined {
  for (const [re, pos] of YOMICHAN_POS) {
    if (re.test(tags)) return pos
  }
  return undefined
}

function mapJsonEntry(raw: Record<string, unknown>): DictEntry | null {
  const word = (raw['word'] as string | undefined)?.trim()
  if (!word) return null
  const reading = (raw['reading'] as string | undefined)?.trim()
  // Support both meaning_vi (app format) and definitions[] (DictEntry format)
  let defs: string[]
  if (Array.isArray(raw['definitions'])) {
    defs = (raw['definitions'] as unknown[]).flatMap((v) => {
      const s = String(v)
      return s ? [s] : []
    })
  } else {
    const single = String(raw['definition'] ?? raw['meaning_en'] ?? raw['meaning'] ?? raw['meaning_vi'] ?? '').trim()
    defs = single ? [single] : []
  }
  const jlptRaw = (raw['jlpt'] as string | undefined)?.trim()
  const jlpt = jlptRaw && /^N[1-5]$/i.test(jlptRaw) ? jlptRaw.toUpperCase() : (jlptRaw || undefined)
  return {
    word,
    reading: reading || undefined,
    definitions: defs,
    jlpt,
    partOfSpeech: (raw['type'] as string | undefined)?.trim() || (raw['partOfSpeech'] as string | undefined)?.trim() || undefined,
  }
}

// ---------- Bulk text import ----------

// One entry per line, fields separated by delimiter (default: space)
// Column order: word / reading / definition
// () in definition → extracted into notes immediately (bulk text has no separate notes field)
export function parseBulkText(raw: string, delimiter: string): Array<DictEntry & { notes: string }> {
  const sep = delimiter.length > 0 ? delimiter : ' '
  return raw
    .split('\n')
    .map((line) => line.trim())
    .filter((line) => line.length > 0)
    .flatMap((line) => {
      const parts = line.split(sep)
      const word = parts[0]?.trim() ?? ''
      if (!word) return []
      const reading = parts[1]?.trim() ?? ''
      const rawDef = parts[2]?.trim() ?? ''
      const { definition, notes } = extractNotes(rawDef)
      return [{ word, reading: reading || undefined, definitions: definition ? [definition] : [], notes }]
    })
}

// ---------- Helpers ----------

// Extract content inside () into notes, strip from definition.
// Called when creating a Word from a DictEntry (JSON dict) or inline for bulk text.
// e.g. "ăn (ăn cơm buổi tối) (dùng cho bữa chính)"
// → definition: "ăn", notes: "ăn cơm buổi tối\ndùng cho bữa chính"
export function extractNotes(definition: string): { definition: string; notes: string } {
  const noteLines: string[] = []
  const cleaned = definition
    .replace(/\(([^)]+)\)/g, (_, inner: string) => {
      noteLines.push(inner.trim())
      return ''
    })
    .replace(/\s+/g, ' ')
    .trim()
  return { definition: cleaned, notes: noteLines.join('\n') }
}

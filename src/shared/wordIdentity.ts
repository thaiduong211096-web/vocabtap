import { searchDict } from './db'
import type { DictEntry, Word, LanguageCode } from './types'

export type WordIdentityConfidence = 'high' | 'medium' | 'low'

export interface WordIdentityMatch {
  exactDuplicate: Word | null
  potentialLemmaDuplicate: Word | null
  confidence: WordIdentityConfidence
  reason: string | null
  canonicalForms: string[]
}

const KANJI_VARIANTS: Record<string, string> = {
  溯: '遡',
}

const DEINFLECT_RULES: Array<{ suffix: string; replacements: string[] }> = [
  { suffix: 'ませんでした', replacements: ['る', 'う', 'く', 'ぐ', 'す', 'つ', 'ぬ', 'ぶ', 'む'] },
  { suffix: 'ました', replacements: ['る', 'う', 'く', 'ぐ', 'す', 'つ', 'ぬ', 'ぶ', 'む'] },
  { suffix: 'ません', replacements: ['る', 'う', 'く', 'ぐ', 'す', 'つ', 'ぬ', 'ぶ', 'む'] },
  { suffix: 'ます', replacements: ['る', 'う', 'く', 'ぐ', 'す', 'つ', 'ぬ', 'ぶ', 'む'] },
  { suffix: 'させられた', replacements: ['す', 'る'] },
  { suffix: 'させられる', replacements: ['す', 'る'] },
  { suffix: 'させた', replacements: ['す', 'る'] },
  { suffix: 'させる', replacements: ['す', 'る'] },
  { suffix: 'られた', replacements: ['る', 'う', 'く', 'ぐ', 'す', 'つ', 'ぬ', 'ぶ', 'む'] },
  { suffix: 'られる', replacements: ['る', 'う', 'く', 'ぐ', 'す', 'つ', 'ぬ', 'ぶ', 'む'] },
  { suffix: 'れた', replacements: ['る', 'う', 'く', 'ぐ', 'す', 'つ', 'ぬ', 'ぶ', 'む'] },
  { suffix: 'れる', replacements: ['る', 'う', 'く', 'ぐ', 'す', 'つ', 'ぬ', 'ぶ', 'む'] },
  { suffix: 'よう', replacements: ['る', 'う', 'く', 'ぐ', 'す', 'つ', 'ぬ', 'ぶ', 'む'] },
  { suffix: 'たい', replacements: ['る', 'う', 'く', 'ぐ', 'す', 'つ', 'ぬ', 'ぶ', 'む'] },
  { suffix: 'れば', replacements: ['る'] },
  { suffix: 'えば', replacements: ['う', 'つ', 'る'] },
  { suffix: 'けば', replacements: ['く'] },
  { suffix: 'げば', replacements: ['ぐ'] },
  { suffix: 'せば', replacements: ['す'] },
  { suffix: 'ねば', replacements: ['ぬ'] },
  { suffix: 'べば', replacements: ['ぶ'] },
  { suffix: 'めば', replacements: ['む'] },
  { suffix: 'ない', replacements: ['る'] },
  { suffix: 'わない', replacements: ['う'] },
  { suffix: 'かない', replacements: ['く'] },
  { suffix: 'がない', replacements: ['ぐ'] },
  { suffix: 'さない', replacements: ['す'] },
  { suffix: 'たない', replacements: ['つ'] },
  { suffix: 'なない', replacements: ['ぬ'] },
  { suffix: 'ばない', replacements: ['ぶ'] },
  { suffix: 'まない', replacements: ['む'] },
  { suffix: 'かった', replacements: ['い'] },
  { suffix: 'くて', replacements: ['い'] },
  { suffix: 'って', replacements: ['る', 'う', 'つ'] },
  { suffix: 'んで', replacements: ['む', 'ぶ', 'ぬ'] },
  { suffix: 'いて', replacements: ['く'] },
  { suffix: 'いで', replacements: ['ぐ'] },
  { suffix: 'して', replacements: ['す'] },
  { suffix: 'て', replacements: ['る'] },
  { suffix: 'った', replacements: ['る', 'う', 'つ'] },
  { suffix: 'んだ', replacements: ['む', 'ぶ', 'ぬ'] },
  { suffix: 'いた', replacements: ['く'] },
  { suffix: 'いだ', replacements: ['ぐ'] },
  { suffix: 'した', replacements: ['す'] },
  { suffix: 'た', replacements: ['る'] },
]

export function normalizeWordSurface(value: string): string {
  return applyKanjiVariants(value.normalize('NFKC').trim())
}

export function normalizeReading(value?: string): string {
  if (!value) return ''
  return toHiragana(value.normalize('NFKC').trim())
}

// ---------- Normalization strategy ----------

interface NormalizationStrategy {
  normalizeSurface(value: string): string
  normalizeReading(value?: string): string
  resolveCanonicalForms(surface: string): Promise<string[]>
}

const japaneseStrategy: NormalizationStrategy = {
  normalizeSurface: normalizeWordSurface,
  normalizeReading: normalizeReading,
  resolveCanonicalForms: resolveCanonicalFormsJa,
}

const chineseStrategy: NormalizationStrategy = {
  normalizeSurface: (value: string) => value.normalize('NFKC').trim(),
  normalizeReading: (value?: string) => {
    if (!value) return ''
    // Normalize pinyin: lowercase, NFKC, strip tone numbers for comparison
    return value.normalize('NFKC').trim().toLowerCase().replace(/[1-5]/g, '')
  },
  resolveCanonicalForms: async (surface: string) => [surface],
}

const genericStrategy: NormalizationStrategy = {
  normalizeSurface: (value: string) => value.normalize('NFKC').trim().toLowerCase(),
  normalizeReading: (value?: string) => value?.normalize('NFKC').trim().toLowerCase() ?? '',
  resolveCanonicalForms: async (surface: string) => [surface],
}

function getStrategy(sourceLang?: LanguageCode): NormalizationStrategy {
  if (!sourceLang || sourceLang === 'ja') return japaneseStrategy
  if (sourceLang === 'zh') return chineseStrategy
  return genericStrategy
}

export async function resolveWordIdentity(input: {
  word: string
  reading?: string
  existingWords: Word[]
  sourceLang?: LanguageCode
}): Promise<WordIdentityMatch> {
  const strategy = getStrategy(input.sourceLang)
  const surface = strategy.normalizeSurface(input.word)
  const reading = strategy.normalizeReading(input.reading)
  if (!surface) {
    return {
      exactDuplicate: null,
      potentialLemmaDuplicate: null,
      confidence: 'low',
      reason: null,
      canonicalForms: [],
    }
  }

  const existingBySurface = new Map<string, Word[]>()
  for (const existing of input.existingWords) {
    const key = strategy.normalizeSurface(existing.word)
    const current = existingBySurface.get(key) ?? []
    current.push(existing)
    existingBySurface.set(key, current)
  }

  const exactMatches = existingBySurface.get(surface) ?? []
  const exactDuplicate = exactMatches.find((word) => word.word === input.word) ?? exactMatches[0] ?? null
  if (exactDuplicate) {
    return {
      exactDuplicate,
      potentialLemmaDuplicate: null,
      confidence: 'high',
      reason: 'exact-surface-match',
      canonicalForms: [surface],
    }
  }

  const canonicalForms = await strategy.resolveCanonicalForms(surface)
  for (const candidate of canonicalForms) {
    const matches = existingBySurface.get(candidate) ?? []
    if (matches.length === 0) continue

    const prioritized = prioritizeMatches(matches, reading, strategy)
    const best = prioritized[0]
    const bestReading = strategy.normalizeReading(best.reading)
    const confidence: WordIdentityConfidence = !reading || !bestReading || bestReading === reading ? 'high' : 'medium'
    const reason = candidate === surface ? 'normalized-surface-match' : `lemma-match:${candidate}`

    if (confidence === 'high') {
      return {
        exactDuplicate: null,
        potentialLemmaDuplicate: best,
        confidence,
        reason,
        canonicalForms,
      }
    }
  }

  return {
    exactDuplicate: null,
    potentialLemmaDuplicate: null,
    confidence: 'low',
    reason: null,
    canonicalForms,
  }
}

async function resolveCanonicalFormsJa(surface: string): Promise<string[]> {
  const ordered = new Set<string>([surface])
  const queue = [surface]
  let index = 0

  while (index < queue.length && ordered.size < 24) {
    const current = queue[index++]
    for (const candidate of deinflectSurface(current)) {
      if (ordered.has(candidate)) continue
      if (await isKnownCanonicalForm(candidate)) {
        ordered.add(candidate)
        queue.push(candidate)
      }
    }
  }

  return [...ordered]
}

async function isKnownCanonicalForm(candidate: string): Promise<boolean> {
  const dictEntry = await lookupCandidate(candidate)
  return !!dictEntry
}

async function lookupCandidate(candidate: string): Promise<DictEntry | undefined> {
  const direct = await searchDict(candidate).catch(() => undefined)
  if (direct) return direct

  const denormalized = revertKanjiVariants(candidate)
  if (denormalized !== candidate) {
    return searchDict(denormalized).catch(() => undefined)
  }
  return undefined
}

function prioritizeMatches(matches: Word[], reading: string, strategy: NormalizationStrategy): Word[] {
  return matches.toSorted((a, b) => {
    const aScore = readingScore(a.reading, reading, strategy)
    const bScore = readingScore(b.reading, reading, strategy)
    if (aScore !== bScore) return bScore - aScore
    return b.createdAt - a.createdAt
  })
}

function readingScore(candidate: string, reading: string, strategy: NormalizationStrategy): number {
  const normalized = strategy.normalizeReading(candidate)
  if (!reading || !normalized) return 1
  return normalized === reading ? 3 : 0
}

function deinflectSurface(surface: string): string[] {
  const candidates = new Set<string>()
  for (const rule of DEINFLECT_RULES) {
    if (!surface.endsWith(rule.suffix) || surface.length <= rule.suffix.length) continue
    const stem = surface.slice(0, -rule.suffix.length)
    for (const replacement of rule.replacements) {
      const next = normalizeWordSurface(`${stem}${replacement}`)
      if (next && next !== surface) candidates.add(next)
    }
  }
  return [...candidates]
}

function applyKanjiVariants(value: string): string {
  return [...value].map((char) => KANJI_VARIANTS[char] ?? char).join('')
}

function revertKanjiVariants(value: string): string {
  const reversed = Object.entries(KANJI_VARIANTS).reduce<Record<string, string>>((map, [from, to]) => {
    map[to] = from
    return map
  }, {})
  return [...value].map((char) => reversed[char] ?? char).join('')
}

function toHiragana(value: string): string {
  return [...value].map((char) => {
    const code = char.charCodeAt(0)
    if (code >= 0x30a1 && code <= 0x30f6) {
      return String.fromCharCode(code - 0x60)
    }
    return char
  }).join('')
}

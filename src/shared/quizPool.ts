import type { QuizSelection, Word } from './types'
import { isWordReviewableByScheduler } from './rotatingScheduler'

export interface QuizRequest {
  source: 'manual' | 'auto'
  count?: number
  sessionMode?: 'scheduled' | 'review-once'
  selection?: QuizSelection
  autoPolicy?: {
    cycleIndex: number
    includeMastered: boolean
  }
}

export interface LegacyQuizFilter {
  group?: string
  kanji?: string
  ids?: string[]
}

export const EMPTY_QUIZ_SELECTION: QuizSelection = {
  wordGroups: [],
  kanjiGroups: [],
}

function uniq(values: string[]): string[] {
  return [...new Set(values.filter(Boolean))]
}

export function normalizeQuizSelection(selection?: Partial<QuizSelection> | null): QuizSelection {
  return {
    wordGroups: uniq(selection?.wordGroups ?? []),
    kanjiGroups: uniq(selection?.kanjiGroups ?? []),
  }
}

export function hasQuizSelection(selection?: Partial<QuizSelection> | null): boolean {
  const normalized = normalizeQuizSelection(selection)
  return normalized.wordGroups.length > 0 || normalized.kanjiGroups.length > 0
}

export function buildQuizPool(words: Word[], selection?: Partial<QuizSelection> | null): Word[] {
  const normalized = normalizeQuizSelection(selection)
  if (!hasQuizSelection(normalized)) return words

  const byId = new Map<string, Word>()
  const wordGroupSet = new Set(normalized.wordGroups)
  const kanjiSet = new Set(normalized.kanjiGroups)

  for (const word of words) {
    if (wordGroupSet.has(word.tags?.group ?? '')) {
      byId.set(word.id, word)
      continue
    }

    for (const ch of word.word) {
      if (kanjiSet.has(ch)) {
        byId.set(word.id, word)
        break
      }
    }
  }

  return words.filter((word) => byId.has(word.id))
}

export function buildPoolFromLegacyFilter(words: Word[], filter?: LegacyQuizFilter | null): Word[] {
  if (!filter) return words
  if (filter.ids) {
    const idSet = new Set(filter.ids)
    return words.filter((word) => idSet.has(word.id))
  }
  if (filter.group) return words.filter((word) => word.tags?.group === filter.group)
  if (filter.kanji) {
    const kanji = filter.kanji
    return words.filter((word) => word.word.includes(kanji))
  }
  return words
}

export function isWordReviewable(word: Word, now = Date.now()): boolean {
  return isWordReviewableByScheduler(word, now)
}

export function countReviewableWords(words: Word[], now = Date.now()): number {
  return words.filter((word) => isWordReviewable(word, now)).length
}

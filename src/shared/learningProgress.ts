import { defaultStats, type Word } from './types'

export function resetWordLearningProgress(word: Word, preserveFlag = true): Word {
  const nextStats = defaultStats()
  nextStats.progressResetAt = Date.now()
  if (preserveFlag && word.stats?.isFlagged) {
    nextStats.isFlagged = true
  }
  return {
    ...word,
    stats: nextStats,
  }
}

export function resetWordsLearningProgress(words: Word[], ids: Set<string>, preserveFlag = true): Word[] {
  if (ids.size === 0) return words
  return words.map((word) => (ids.has(word.id) ? resetWordLearningProgress(word, preserveFlag) : word))
}

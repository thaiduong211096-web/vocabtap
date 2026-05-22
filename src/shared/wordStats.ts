import { defaultStats, type Settings, type Word } from './types'

export type MemoryStage = 'learning' | 'weak' | 'stable' | 'mastered'
export type PoolType = 'word-group' | 'kanji-group'
export type PoolSortKey = 'wordCount' | 'dueCount' | 'weakCount' | 'masteredRatio' | 'accuracyPct'

export interface PoolStat {
  poolName: string
  poolType: PoolType
  words: Word[]
  wordCount: number
  dueCount: number
  learningCount: number
  weakCount: number
  stableCount: number
  masteredCount: number
  accuracyPct: number
  masteredRatio: number
}

export interface LibraryOverview {
  totalWords: number
  dueWords: number
  wordGroupCount: number
  kanjiGroupCount: number
  learningCount: number
  weakCount: number
  stableCount: number
  masteredCount: number
}

export function hydrateWordStats(word: Word): Word['stats'] {
  return {
    ...defaultStats(),
    ...word.stats,
    recentHistory: [...(word.stats.recentHistory ?? [])],
    memoryStage: word.stats.memoryStage,
  }
}

function hasKanji(char: string): boolean {
  return /[\u4e00-\u9fff\u3400-\u4dbf]/.test(char)
}

function resolveLegacyMemoryStage(word: Word, settings: Settings): MemoryStage {
  const stats = hydrateWordStats(word)
  if (stats.repetitions === 0) return 'learning'

  const total = stats.correctCount + stats.wrongCount
  const recent = stats.recentHistory.slice(-settings.masteryRecentCount)
  const rate = recent.length
    ? (recent.filter(Boolean).length / recent.length) * 100
    : total > 0
      ? (stats.correctCount / total) * 100
      : 0

  if (
    stats.repetitions >= settings.masteryStreakRequired &&
    rate >= settings.masteryRateRequired
  ) {
    return 'mastered'
  }

  if (stats.wrongCount === 0 && stats.repetitions >= 3 && rate >= 75) {
    return 'stable'
  }

  return rate >= 50 ? 'weak' : 'learning'
}

export function resolveMemoryStage(word: Word, settings: Settings): MemoryStage {
  const stats = hydrateWordStats(word)

  if (stats.memoryStage) return stats.memoryStage

  const hasMemorySignals =
    (stats.memoryScore ?? 0) > 0 ||
    (stats.correctStreak ?? 0) > 0 ||
    (stats.avgResponseTimeMs ?? 0) > 0 ||
    (stats.lastResponseTimeMs ?? 0) > 0

  if (!hasMemorySignals) return resolveLegacyMemoryStage(word, settings)

  const total = stats.correctCount + stats.wrongCount
  const accuracy = total > 0 ? (stats.correctCount / total) * 100 : 0
  const score = stats.memoryScore ?? 0
  const streak = stats.correctStreak ?? 0

  if (stats.repetitions === 0 || score < 25) return 'learning'
  if (
    score >= 80 &&
    streak >= Math.min(3, Math.max(1, settings.masteryStreakRequired)) &&
    accuracy >= settings.masteryRateRequired
  ) {
    return 'mastered'
  }
  if (score >= 55 && streak >= 2 && accuracy >= 65) return 'stable'
  if (score >= 25 || accuracy >= 45) return 'weak'
  return 'learning'
}

export function getAccuracyPct(word: Word): number {
  const stats = hydrateWordStats(word)
  const total = stats.correctCount + stats.wrongCount
  if (!total) return 0
  return Math.round((stats.correctCount / total) * 100)
}

export function isDue(word: Word, now = Date.now()): boolean {
  const stats = hydrateWordStats(word)
  return stats.repetitions === 0 || (stats.nextReviewAt > 0 && stats.nextReviewAt <= now)
}

function buildPoolStat(poolName: string, poolType: PoolType, words: Word[], settings: Settings, now: number): PoolStat {
  const counts: Record<MemoryStage, number> = {
    learning: 0,
    weak: 0,
    stable: 0,
    mastered: 0,
  }

  let dueCount = 0
  let accuracyTotal = 0

  for (const word of words) {
    counts[resolveMemoryStage(word, settings)] += 1
    if (isDue(word, now)) dueCount += 1
    accuracyTotal += getAccuracyPct(word)
  }

  return {
    poolName,
    poolType,
    words,
    wordCount: words.length,
    dueCount,
    learningCount: counts.learning,
    weakCount: counts.weak,
    stableCount: counts.stable,
    masteredCount: counts.mastered,
    accuracyPct: words.length ? Math.round(accuracyTotal / words.length) : 0,
    masteredRatio: words.length ? Math.round((counts.mastered / words.length) * 100) : 0,
  }
}

export function buildPoolStats(words: Word[], settings: Settings, now = Date.now()): PoolStat[] {
  const poolStats: PoolStat[] = []

  const wordGroupMap = new Map<string, Word[]>()
  for (const word of words) {
    const group = word.tags?.group?.trim()
    if (!group) continue
    if (!wordGroupMap.has(group)) wordGroupMap.set(group, [])
    wordGroupMap.get(group)!.push(word)
  }

  for (const [poolName, poolWords] of Array.from(wordGroupMap.entries()).toSorted((a, b) => a[0].localeCompare(b[0]))) {
    poolStats.push(buildPoolStat(poolName, 'word-group', poolWords, settings, now))
  }

  const kanjiMap = new Map<string, Word[]>()
  for (const word of words) {
    const uniqueKanji = new Set([...word.word].filter(hasKanji))
    for (const kanji of uniqueKanji) {
      if (!kanjiMap.has(kanji)) kanjiMap.set(kanji, [])
      kanjiMap.get(kanji)!.push(word)
    }
  }

  const kanjiEntries = [...kanjiMap.entries()]
    .filter(([, poolWords]) => poolWords.length >= 2)
    .sort((a, b) => b[1].length - a[1].length || a[0].localeCompare(b[0]))

  for (const [poolName, poolWords] of kanjiEntries) {
    poolStats.push(buildPoolStat(poolName, 'kanji-group', poolWords, settings, now))
  }

  return poolStats
}

export function buildLibraryOverview(words: Word[], settings: Settings, now = Date.now()): LibraryOverview {
  const poolStats = buildPoolStats(words, settings, now)
  const counts: Record<MemoryStage, number> = {
    learning: 0,
    weak: 0,
    stable: 0,
    mastered: 0,
  }

  let dueWords = 0
  for (const word of words) {
    counts[resolveMemoryStage(word, settings)] += 1
    if (isDue(word, now)) dueWords += 1
  }

  return {
    totalWords: words.length,
    dueWords,
    wordGroupCount: poolStats.filter((pool) => pool.poolType === 'word-group').length,
    kanjiGroupCount: poolStats.filter((pool) => pool.poolType === 'kanji-group').length,
    learningCount: counts.learning,
    weakCount: counts.weak,
    stableCount: counts.stable,
    masteredCount: counts.mastered,
  }
}

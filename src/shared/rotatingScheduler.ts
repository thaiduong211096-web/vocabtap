import type { Settings, Word } from './types'
import { defaultStats } from './types'

export type SchedulerPool = 'newQueue' | 'learningPool' | 'relearnPool' | 'recentReviewPool' | 'masteredPool' | 'flaggedPool'
export type SchedulerMode = 'study' | 'deep-study'
export interface PersistentActivePoolState {
  activeWordIds: string[]
  repeatSoonWordIds?: string[]
  lastRoundWordIds?: string[]
  updatedAt: number
  roundSize: number
  mode: SchedulerMode
}

export const SCHEDULER_VERSION = 1
export const LEARNING_GRADUATION_STREAK = 3
export type ReviewQuizMode = 'jp-vn' | 'vn-jp' | 'free-writing'
export type AutoQuizAnswerResult = 'correct' | 'wrong' | 'skip'

export interface AutoQuizSessionItem {
  word: Word
  role: 'review' | 'newAdmission' | 'learning' | 'relearn'
}

const DAY_MS = 24 * 60 * 60 * 1000
const SHORT_RECENT_REVIEW_DELAY_MS = 6 * 60 * 60 * 1000
const RECENT_REVIEW_INTERVAL_DAYS = 2
const MASTERED_REVIEW_INTERVAL_DAYS = 14
const MASTERED_RANDOM_REVIEW_MIN_AGE_DAYS = 10
const RECENT_REVIEW_BASE_SCORE = 45
const FAST_RESPONSE_MS = 3000
const MEDIUM_RESPONSE_MS = 6000
const NORMALIZED_RT_BASELINE_MS = 3000
const REVIEW_RT_HISTORY_LIMIT = 8
const NEAR_REVIEW_CHECKS_REQUIRED = 2

type PoolBuckets = {
  newQueue: Word[]
  learningPool: Word[]
  relearnPool: Word[]
  recentReviewPool: Word[]
  masteredPool: Word[]
  flaggedPool: Word[]
}

function shuffle<T>(arr: T[]): T[] {
  const copy = [...arr]
  for (let i = copy.length - 1; i > 0; i--) {
    const j = Math.floor(Math.random() * (i + 1))
    ;[copy[i], copy[j]] = [copy[j], copy[i]]
  }
  return copy
}

function sortNewQueueByCreatedAt(words: Word[]): Word[] {
  const byCreatedAt = new Map<number, Word[]>()
  for (const word of words) {
    const createdAt = Number.isFinite(word.createdAt) ? word.createdAt : 0
    const bucket = byCreatedAt.get(createdAt)
    if (bucket) {
      bucket.push(word)
    } else {
      byCreatedAt.set(createdAt, [word])
    }
  }

  const sortedTimes = Array.from(byCreatedAt.keys()).toSorted((a, b) => a - b)
  const ordered: Word[] = []
  for (const ts of sortedTimes) {
    const bucket = byCreatedAt.get(ts)
    if (!bucket) continue
    ordered.push(...shuffle(bucket))
  }
  return ordered
}

function clamp(value: number, min: number, max: number): number {
  return Math.min(max, Math.max(min, value))
}

function getMinNewPerRound(settings?: Settings): number {
  const raw = settings?.minNewPerRound
  if (typeof raw !== 'number' || Number.isNaN(raw)) return 1
  return clamp(Math.floor(raw), 0, 3)
}

// Phase 3 (BUG-6): adaptive upper bound for new-word admission. The
// scheduler reads `maxNewPerRound` lazily so old user data without the
// field still works (falls back to 3, matching DEFAULT_SETTINGS).
function getMaxNewPerRound(settings?: Settings): number {
  const min = getMinNewPerRound(settings)
  const raw = (settings as Settings | undefined)?.maxNewPerRound
  if (typeof raw !== 'number' || Number.isNaN(raw)) return Math.max(min, 3)
  return Math.max(min, clamp(Math.floor(raw), 0, 5))
}

// Phase 3 follow-up window. Newly admitted words are eligible for the
// "guaranteed follow-up" boost until either they graduate
// (`consecutiveCorrect >= LEARNING_GRADUATION_STREAK`) or this many ms
// have passed since `autoLearnStartedAt`. 7 days matches the report's
// "follow up at least 2 times in 10-30 questions" target for a typical
// user pace (a few sessions per day).
const NEW_FOLLOWUP_WINDOW_MS = 7 * 24 * 60 * 60 * 1000

function isNewFollowUpWord(word: Word, now: number): boolean {
  if ((word.stats.schedulerPool ?? 'newQueue') !== 'learningPool') return false
  if (word.stats.autoLearnType !== 'new') return false
  if ((word.stats.consecutiveCorrect ?? 0) >= LEARNING_GRADUATION_STREAK) return false
  const startedAt = word.stats.autoLearnStartedAt ?? 0
  if (startedAt <= 0) return true // legacy: be inclusive when timestamp missing
  return (now - startedAt) <= NEW_FOLLOWUP_WINDOW_MS
}

function isRecentlyWrong(word: Word): boolean {
  const history = word.stats.recentHistory ?? []
  if (history.length === 0) return false
  return history[history.length - 1] === false
}

function getSeenAgeMs(word: Word, now: number): number {
  const lastSeen = word.stats.lastReviewedAt ?? 0
  if (lastSeen <= 0) return Number.MAX_SAFE_INTEGER
  return Math.max(0, now - lastSeen)
}

function compareInternalWeakPriority(a: Word, b: Word, now: number): number {
  const aConsecutive = a.stats.consecutiveCorrect ?? 0
  const bConsecutive = b.stats.consecutiveCorrect ?? 0
  if (aConsecutive !== bConsecutive) return aConsecutive - bConsecutive

  const aRecentlyWrong = isRecentlyWrong(a)
  const bRecentlyWrong = isRecentlyWrong(b)
  if (aRecentlyWrong !== bRecentlyWrong) return aRecentlyWrong ? -1 : 1

  const aMemory = a.stats.memoryScore ?? 0
  const bMemory = b.stats.memoryScore ?? 0
  if (aMemory !== bMemory) return aMemory - bMemory

  const aAge = getSeenAgeMs(a, now)
  const bAge = getSeenAgeMs(b, now)
  if (aAge !== bAge) return bAge - aAge

  return (a.word || '').localeCompare(b.word || '')
}

function sortByInternalWeakPriority(words: Word[], now: number): Word[] {
  return words.toSorted((a, b) => compareInternalWeakPriority(a, b, now))
}

function getAccuracyPct(word: Word): number {
  const stats = { ...defaultStats(), ...word.stats }
  const total = stats.correctCount + stats.wrongCount
  if (!total) return 0
  return (stats.correctCount / total) * 100
}

function clampScore(score: number): number {
  return clamp(Math.round(score), 0, 100)
}

function resolveReviewMemoryStage(memoryScore: number): NonNullable<Word['stats']['memoryStage']> {
  if (memoryScore >= 80) return 'mastered'
  if (memoryScore >= 60) return 'stable'
  if (memoryScore >= 35) return 'weak'
  return 'learning'
}

function isLearningSchedulerPool(pool: SchedulerPool): boolean {
  return pool === 'newQueue' || pool === 'learningPool' || pool === 'relearnPool' || pool === 'flaggedPool'
}

function getMasteredIntervalDaysFromScore(score: number): number {
  if (score >= 90) return 30
  if (score >= 80) return 21
  if (score >= 70) return 14
  return 10
}

function getRecentIntervalDaysFromScore(score: number): number {
  if (score >= 80) return 6
  if (score >= 65) return 4
  return RECENT_REVIEW_INTERVAL_DAYS
}

function getQuizModeRtBaselineMs(quizMode: ReviewQuizMode): number {
  if (quizMode === 'free-writing') return 5200
  if (quizMode === 'vn-jp') return 3600
  return 3000
}

function normalizeResponseTimeByMode(responseTimeMs: number, quizMode: ReviewQuizMode): number {
  const safeResponse = Math.max(300, responseTimeMs)
  const baseline = getQuizModeRtBaselineMs(quizMode)
  return Math.round((safeResponse / baseline) * NORMALIZED_RT_BASELINE_MS)
}

function getMedian(values: number[]): number {
  if (values.length === 0) return NORMALIZED_RT_BASELINE_MS
  const sorted = values.toSorted((a, b) => a - b)
  const mid = Math.floor(sorted.length / 2)
  if (sorted.length % 2 === 1) return sorted[mid]
  return Math.round((sorted[mid - 1] + sorted[mid]) / 2)
}

function getTrimmedMean(values: number[]): number {
  if (values.length === 0) return NORMALIZED_RT_BASELINE_MS
  const sorted = values.toSorted((a, b) => a - b)
  if (sorted.length < 5) return getMedian(sorted)
  const trimEachSide = Math.floor(sorted.length * 0.2)
  const trimmed = sorted.slice(trimEachSide, sorted.length - trimEachSide)
  if (trimmed.length === 0) return getMedian(sorted)
  const sum = trimmed.reduce((acc, value) => acc + value, 0)
  return Math.round(sum / trimmed.length)
}

function getRtSpacingModifierFromHistory(normalizedRtHistory: number[]): number {
  const robustRt = getTrimmedMean(normalizedRtHistory)
  if (robustRt <= 2200) return 1.35
  if (robustRt <= 3000) return 1.15
  if (robustRt <= 3800) return 1
  if (robustRt <= 4600) return 0.85
  return 0.7
}

function inferLegacyPool(word: Word, _settings: Settings, now: number): SchedulerPool {
  const stats = { ...defaultStats(), ...word.stats }
  if (stats.isFlagged) return 'flaggedPool'
  if (stats.repetitions === 0) return 'newQueue'
  const total = stats.correctCount + stats.wrongCount
  const accuracy = getAccuracyPct(word)
  const schedulerStreak = stats.consecutiveCorrect ?? stats.correctStreak ?? 0
  const weakOrIncomplete = total < 3 || schedulerStreak < LEARNING_GRADUATION_STREAK || accuracy < 70
  if (weakOrIncomplete) return accuracy < 50 ? 'relearnPool' : 'learningPool'

  const memoryScore = stats.memoryScore ?? (accuracy >= 90 ? 82 : accuracy >= 80 ? 68 : 50)
  const memoryStage = stats.memoryStage ?? resolveReviewMemoryStage(memoryScore)
  if (memoryStage === 'mastered') return 'masteredPool'
  if (stats.nextReviewAt > 0 && stats.nextReviewAt <= now && memoryScore >= 75) return 'masteredPool'
  return 'recentReviewPool'
}

export function recalculateSchedulerPoolForWord(word: Word, settings: Settings, now = Date.now()): SchedulerPool {
  const nextStats = {
    ...word.stats,
    isFlagged: false,
  }
  const shouldReinferFromLegacy =
    !nextStats.isFlagged &&
    nextStats.schedulerPool === 'flaggedPool'

  const migrated = migrateWordForScheduler({
    ...word,
    stats: shouldReinferFromLegacy
      ? {
          ...nextStats,
          schedulerPool: undefined,
          schedulerVersion: undefined,
        }
      : nextStats,
  }, settings, now).word
  return (migrated.stats.schedulerPool ?? 'newQueue') as SchedulerPool
}

export function migrateWordForScheduler(word: Word, settings: Settings, now = Date.now()): { word: Word; changed: boolean } {
  const mergedStats = { ...defaultStats(), ...word.stats }
  const hasSchedulerFields =
    typeof word.stats.schedulerVersion === 'number' &&
    !!word.stats.schedulerPool

  const nextPool = hasSchedulerFields
    ? (word.stats.schedulerPool as SchedulerPool)
    : inferLegacyPool(word, settings, now)

  const resolvedPool: SchedulerPool = mergedStats.isFlagged ? 'flaggedPool' : nextPool

  // Phase 2 (BUG-4 companion): self-heal `recentReviewPool` / `masteredPool`
  // words that have lost their schedule (`nextReviewAt <= 0`). Before the
  // BUG-4 fix, `isDueByTime` treated zero as "due now", which masked the
  // missing schedule. Post-fix, zero means "not yet scheduled" and these
  // words would never re-enter a round. Seeding `nextReviewAt = now`
  // re-eligibilises them on the next round without overcounting against
  // SRS — at most one extra review per affected word, then the normal
  // `getNextSchedulerPoolAfterAnswer` flow takes over.
  const needsScheduleHeal =
    (resolvedPool === 'recentReviewPool' || resolvedPool === 'masteredPool') &&
    (typeof mergedStats.nextReviewAt !== 'number' || mergedStats.nextReviewAt <= 0)
  const healedNextReviewAt = needsScheduleHeal ? now : mergedStats.nextReviewAt

  const nextStats: Word['stats'] = {
    ...mergedStats,
    schedulerVersion: SCHEDULER_VERSION,
    schedulerPool: resolvedPool,
    consecutiveCorrect: typeof mergedStats.consecutiveCorrect === 'number' ? mergedStats.consecutiveCorrect : (mergedStats.correctStreak ?? 0),
    recentReviewStreak: typeof mergedStats.recentReviewStreak === 'number' ? mergedStats.recentReviewStreak : 0,
    lastPoolTransitionAt: typeof mergedStats.lastPoolTransitionAt === 'number' ? mergedStats.lastPoolTransitionAt : mergedStats.lastReviewedAt,
    nextReviewAt: healedNextReviewAt,
  }

  const changed = JSON.stringify(word.stats) !== JSON.stringify(nextStats)
  if (!changed) return { word, changed: false }
  return { word: { ...word, stats: nextStats }, changed: true }
}

export function migrateWordsForScheduler(words: Word[], settings: Settings, now = Date.now()): { words: Word[]; changed: boolean } {
  let changed = false
  const migrated = words.map((word) => {
    const result = migrateWordForScheduler(word, settings, now)
    if (result.changed) changed = true
    return result.word
  })
  return { words: migrated, changed }
}

export function getActivePoolSize(roundSize: number): number {
  return clamp(Math.ceil(roundSize * 1.5), 5, 15)
}

function createBuckets(): PoolBuckets {
  return {
    newQueue: [],
    learningPool: [],
    relearnPool: [],
    recentReviewPool: [],
    masteredPool: [],
    flaggedPool: [],
  }
}

function bucketWords(words: Word[]): PoolBuckets {
  const buckets = createBuckets()
  for (const word of words) {
    const pool = (word.stats.schedulerPool ?? 'newQueue') as SchedulerPool
    if (pool in buckets) buckets[pool as keyof PoolBuckets].push(word)
  }
  return buckets
}

// Phase 2 (BUG-4): `nextReviewAt <= 0` must NOT auto-classify a word as due.
// A zero value means "not yet scheduled" (e.g. legacy data, freshly admitted
// word that has not gone through `getNextSchedulerPoolAfterAnswer` yet). The
// migration in `migrateWordForScheduler` heals stale `recentReview`/`mastered`
// entries that lost their schedule.
function isDueByTime(word: Word, now: number): boolean {
  const nextReviewAt = word.stats.nextReviewAt ?? 0
  return nextReviewAt > 0 && nextReviewAt <= now
}

// Mastered cards qualify for a round either when they are due (above) or
// when they have been resting long enough to warrant a probing review.
// This is the same "stale mastered" rule that `buildPriorityCandidates`
// and `isWordReviewableByScheduler` already use; centralising it here lets
// `isEligibleForPersistentActive` honour the same rule.
function isStaleMastered(word: Word, now: number): boolean {
  if ((word.stats.schedulerPool ?? 'newQueue') !== 'masteredPool') return false
  const reviewedAt = word.stats.lastReviewedAt ?? 0
  return reviewedAt > 0 && (now - reviewedAt) >= MASTERED_RANDOM_REVIEW_MIN_AGE_DAYS * DAY_MS
}

function pickFromPool(source: Word[], need: number, exclude: Set<string>, selected: Word[]): void {
  if (need <= 0 || source.length === 0) return
  for (const word of source) {
    if (selected.length >= need) return
    if (exclude.has(word.id)) continue
    selected.push(word)
    exclude.add(word.id)
  }
}

function isWeakLearningWord(word: Word): boolean {
  const pool = (word.stats.schedulerPool ?? 'newQueue') as SchedulerPool
  if (pool !== 'relearnPool' && pool !== 'learningPool') return false
  return (word.stats.consecutiveCorrect ?? 0) < LEARNING_GRADUATION_STREAK
}

function isNearReviewWord(word: Word): boolean {
  const pool = (word.stats.schedulerPool ?? 'newQueue') as SchedulerPool
  return pool === 'recentReviewPool' && !!word.stats.needsNearReview && (word.stats.nearReviewChecksRemaining ?? 0) > 0
}

function isRepeatSoonWord(word: Word): boolean {
  const pool = (word.stats.schedulerPool ?? 'newQueue') as SchedulerPool
  if (pool === 'flaggedPool') return true
  return isWeakLearningWord(word)
}

function isEligibleForPersistentActive(word: Word, now: number): boolean {
  const pool = (word.stats.schedulerPool ?? 'newQueue') as SchedulerPool
  if (pool === 'learningPool' || pool === 'relearnPool' || pool === 'flaggedPool' || pool === 'newQueue') return true
  if (pool === 'recentReviewPool') return word.stats.needsNearReview || isDueByTime(word, now)
  // Phase 2 (BUG-2): mastered cards are NOT always eligible. Before this
  // change, every mastered word stayed in the persistent active pool
  // forever — which let `buildPriorityCandidates` flood each round with
  // 8–9 mastered cards. Now mastered words rotate out of the active pool
  // unless they are actually due or have aged enough to deserve a probe.
  if (pool === 'masteredPool') return isDueByTime(word, now) || isStaleMastered(word, now)
  return false
}

function getNearReviewRoundCap(roundSize: number): number {
  if (roundSize <= 5) return 1
  return Math.max(1, Math.floor(roundSize * 0.25))
}

function buildPriorityCandidates(words: Word[], mode: SchedulerMode, now: number): Word[] {
  const buckets = bucketWords(words)
  const selected: Word[] = []
  const used = new Set<string>()

  const relearn = sortByInternalWeakPriority(buckets.relearnPool, now)
  const learning = sortByInternalWeakPriority(buckets.learningPool, now)
  const flagged = sortByInternalWeakPriority(buckets.flaggedPool, now)
  const nearReview = sortByInternalWeakPriority(
    buckets.recentReviewPool.filter((word) => !!word.stats.needsNearReview),
    now,
  )
  const dueRecent = shuffle(buckets.recentReviewPool.filter((word) => isDueByTime(word, now)))
  const dueMastered = shuffle(buckets.masteredPool.filter((word) => isDueByTime(word, now)))

  const masteredRandomCandidates = shuffle(
    buckets.masteredPool.filter((word) => isStaleMastered(word, now) && !isDueByTime(word, now)),
  )

  const weakCount = relearn.length + learning.length
  const totalCount = words.length
  const weakDominant = weakCount > 0

  const recentQuotaBase = mode === 'deep-study' ? 3 : 2
  const masteredDueQuotaBase = mode === 'deep-study' ? 2 : 1
  const masteredRandomQuotaBase = mode === 'deep-study' ? 1 : 0
  const nearReviewQuotaBase = mode === 'deep-study' ? 2 : 1

  const recentQuota = weakDominant ? Math.min(2, recentQuotaBase) : recentQuotaBase
  const masteredDueQuota = weakDominant ? Math.min(1, masteredDueQuotaBase) : masteredDueQuotaBase
  const masteredRandomQuota = weakDominant ? 0 : masteredRandomQuotaBase
  const nearReviewQuota = weakDominant ? 1 : nearReviewQuotaBase

  // Relearn + learning dominate; flagged follows right after weak-learning words.
  pickFromPool(relearn, totalCount, used, selected)
  pickFromPool(learning, totalCount, used, selected)
  pickFromPool(flagged, totalCount, used, selected)
  pickFromPool(nearReview, Math.min(totalCount, selected.length + nearReviewQuota), used, selected)
  pickFromPool(dueRecent, Math.min(totalCount, selected.length + recentQuota), used, selected)
  pickFromPool(dueMastered, Math.min(totalCount, selected.length + masteredDueQuota), used, selected)
  pickFromPool(masteredRandomCandidates, Math.min(totalCount, selected.length + masteredRandomQuota), used, selected)
  // Phase 2 (BUG-2): the previous "pickFromPool(allMastered, totalCount, ...)"
  // dump used to flood the priority list with every mastered word and was the
  // single biggest reason 8–9 of every 10 quiz slots became old/mastered. The
  // quota-controlled `dueMastered` + `masteredRandomCandidates` above are the
  // only legitimate paths for mastered admission now. If a deck happens to be
  // 100% mastered with nothing due, the round will simply be smaller — that
  // is the spaced-repetition contract.

  // New words are admitted last; older imports first, random only within same createdAt timestamp.
  pickFromPool(sortNewQueueByCreatedAt(buckets.newQueue), totalCount, used, selected)

  return selected
}

function getRoundWeakTarget(roundSize: number, mode: SchedulerMode, hasNonWeak: boolean): { minWeak: number; maxWeak: number } {
  const desiredRatio = mode === 'deep-study' ? 0.65 : 0.58
  const minWeak = Math.max(1, Math.ceil(roundSize * Math.max(0.45, desiredRatio - 0.12)))
  const maxWeakRaw = Math.max(1, Math.ceil(roundSize * desiredRatio))
  const maxWeak = hasNonWeak ? Math.max(1, Math.min(roundSize - 1, maxWeakRaw)) : roundSize
  return { minWeak, maxWeak }
}

function rotateActivePool(
  activeWords: Word[],
  allCandidates: Word[],
  previousState?: PersistentActivePoolState | null,
): Word[] {
  if (activeWords.length === 0) return activeWords
  const activeSet = new Set(activeWords.map((word) => word.id))
  const lastRoundSet = new Set(previousState?.lastRoundWordIds ?? [])
  const replacementCandidates = allCandidates.filter((word) => !activeSet.has(word.id))
  if (replacementCandidates.length === 0) return activeWords

  const replaceCount = Math.max(1, Math.floor(activeWords.length * 0.35))
  const replaceableIds = activeWords
    .filter((word) => lastRoundSet.has(word.id) && !isRepeatSoonWord(word) && !isNearReviewWord(word))
    .map((word) => word.id)
  if (replaceableIds.length === 0) return activeWords

  const replaceSet = new Set(replaceableIds.slice(0, replaceCount))
  const rotated = activeWords.filter((word) => !replaceSet.has(word.id))
  for (const candidate of replacementCandidates) {
    if (rotated.length >= activeWords.length) break
    rotated.push(candidate)
  }
  return rotated
}

function buildActivePool(words: Word[], roundSize: number, mode: SchedulerMode, now: number): Word[] {
  const targetSize = getActivePoolSize(roundSize)
  return buildPriorityCandidates(words, mode, now).slice(0, targetSize)
}

export function buildRoundSchedule(words: Word[], roundSize: number, mode: SchedulerMode, now = Date.now()): Word[] {
  const maxCount = Math.max(0, Math.min(roundSize, words.length))
  if (maxCount === 0) return []

  const remaining = new Map<string, Word>(words.map((word) => [word.id, word]))
  const scheduled: Word[] = []

  while (scheduled.length < maxCount && remaining.size > 0) {
    const activePool = buildActivePool(Array.from(remaining.values()), roundSize, mode, now)
    if (activePool.length === 0) break
    const picked = activePool[Math.floor(Math.random() * activePool.length)]
    if (!picked) break
    scheduled.push(picked)
    remaining.delete(picked.id)
  }

  return scheduled
}

export function buildRoundScheduleFromPersistentPool(
  words: Word[],
  roundSize: number,
  mode: SchedulerMode,
  previousState?: PersistentActivePoolState | null,
  settings?: Settings,
  now = Date.now(),
): { roundWords: Word[]; nextState: PersistentActivePoolState } {
  const maxCount = Math.max(0, Math.min(roundSize, words.length))
  const targetSize = getActivePoolSize(roundSize)
  const byId = new Map(words.map((word) => [word.id, word]))

  const activeWords: Word[] = (previousState?.activeWordIds ?? []).flatMap((id) => {
    const word = byId.get(id)
    return word && isEligibleForPersistentActive(word, now) ? [word] : []
  })
  const activeIdSet = new Set(activeWords.map((word) => word.id))

  if (activeWords.length < targetSize) {
    const candidates = buildPriorityCandidates(words, mode, now)
    for (const candidate of candidates) {
      if (activeWords.length >= targetSize) break
      if (activeIdSet.has(candidate.id)) continue
      activeWords.push(candidate)
      activeIdSet.add(candidate.id)
    }
  }
  const allCandidates = buildPriorityCandidates(words, mode, now)
  const rotatedActiveWords = rotateActivePool(activeWords, allCandidates, previousState)
    .filter((word) => isEligibleForPersistentActive(word, now))

  // Refill again after pruning stale review/mastered words that are no longer due.
  const rotatedSet = new Set(rotatedActiveWords.map((word) => word.id))
  for (const candidate of allCandidates) {
    if (rotatedActiveWords.length >= targetSize) break
    if (rotatedSet.has(candidate.id)) continue
    if (!isEligibleForPersistentActive(candidate, now)) continue
    rotatedActiveWords.push(candidate)
    rotatedSet.add(candidate.id)
  }

  const repeatSoonIds = (previousState?.repeatSoonWordIds ?? []).filter((id) => rotatedSet.has(id))
  const lastRoundIds = new Set(previousState?.lastRoundWordIds ?? [])

  const repeatSoonPriority = (word: Word): number => {
    const pool = (word.stats.schedulerPool ?? 'newQueue') as SchedulerPool
    if (pool === 'relearnPool' || pool === 'learningPool') return 0
    if (pool === 'flaggedPool') return 1
    return 2
  }

  const prioritizeRepeatSoon = (items: Word[]) =>
    items
      .filter(isRepeatSoonWord)
      .sort((a, b) =>
        repeatSoonPriority(a) - repeatSoonPriority(b) ||
        compareInternalWeakPriority(a, b, now) ||
        Number(lastRoundIds.has(a.id)) - Number(lastRoundIds.has(b.id)),
      )

  const weakRepeatSoonWords = prioritizeRepeatSoon(repeatSoonIds.flatMap((id) => {
    const word = byId.get(id)
    return word ? [word] : []
  }))
  const weakActiveWords = prioritizeRepeatSoon(rotatedActiveWords.filter((word) => !repeatSoonIds.includes(word.id)))
  const nearReviewFromPrevious = sortByInternalWeakPriority(
    (previousState?.repeatSoonWordIds ?? []).flatMap((id) => {
      const word = byId.get(id)
      return word && rotatedSet.has(word.id) && isNearReviewWord(word) ? [word] : []
    }),
    now,
  )
  const nearReviewActiveWords = sortByInternalWeakPriority(
    rotatedActiveWords.filter((word) =>
      isNearReviewWord(word) &&
      !repeatSoonIds.includes(word.id),
    ),
    now,
  )
  // Phase 3 (BUG-5) cooldown: non-weak stable/review/mastered cards that
  // appeared in the previous round are excluded from the priority pool
  // for this round. They can still re-enter via the `allCandidates`
  // fallback if the round is otherwise unfillable. Near-review words and
  // weak/relearn cards bypass cooldown — their graduation streak depends
  // on consecutive sampling and they would not be in `nonWeakPool`
  // anyway, but the explicit `isNearReviewWord` exemption documents the
  // intent.
  const nonWeakCandidates = rotatedActiveWords.filter((word) =>
    !isRepeatSoonWord(word) && !repeatSoonIds.includes(word.id),
  )
  const nonWeakPool = shuffle(
    nonWeakCandidates.filter((word) => !lastRoundIds.has(word.id) || isNearReviewWord(word)),
  )
    .sort((a, b) => Number(lastRoundIds.has(a.id)) - Number(lastRoundIds.has(b.id)))

  const sampled: Word[] = []
  const used = new Set<string>()
  const add = (pool: Word[], limit = Infinity) => {
    for (const word of pool) {
      if (sampled.length >= maxCount) return
      if (limit <= 0) return
      if (used.has(word.id)) continue
      sampled.push(word)
      used.add(word.id)
      limit -= 1
    }
  }

  const { minWeak, maxWeak } = getRoundWeakTarget(maxCount, mode, nonWeakPool.length > 0)
  const preferredRepeatSoon = Math.min(Math.ceil(maxCount * 0.25), maxWeak)
  const followUpQuota = Math.min(2, Math.max(1, Math.floor(maxCount * 0.2)))
  const followUpCandidates = sortByInternalWeakPriority(
    words.filter((word) => isNewFollowUpWord(word, now)),
    now,
  ).sort((a, b) =>
    (a.stats.autoLearnProgress ?? a.stats.consecutiveCorrect ?? 0) - (b.stats.autoLearnProgress ?? b.stats.consecutiveCorrect ?? 0) ||
    (a.stats.autoLearnStartedAt ?? 0) - (b.stats.autoLearnStartedAt ?? 0) ||
    (a.stats.lastReviewedAt ?? 0) - (b.stats.lastReviewedAt ?? 0),
  )

  add(weakRepeatSoonWords, preferredRepeatSoon)

  if (sampled.length < Math.min(maxCount, minWeak)) {
    add(weakActiveWords, minWeak - sampled.length)
  }

  // Phase 3b: protect early recalls for newly introduced words as a
  // dedicated bucket, not merely as a weak-card priority boost. Weak/relearn
  // cards still get the first minimum quota above, but due review/mastered and
  // general non-weak candidates cannot consume these slots while eligible
  // newFollowUp cards exist. For a 10-question round this reserves up to 2
  // slots, enough for two early recalls without allowing all-new runaway
  // sessions.
  if (sampled.length < maxCount && followUpCandidates.length > 0) {
    add(followUpCandidates, Math.min(followUpQuota, maxCount - sampled.length))
  }

  if (sampled.length < maxCount) {
    const nearReviewCap = getNearReviewRoundCap(maxCount)
    add(nearReviewFromPrevious, Math.min(nearReviewCap, maxCount - sampled.length))
    if (sampled.length < maxCount) {
      const usedNearReview = sampled.filter((word) => isNearReviewWord(word)).length
      add(nearReviewActiveWords, Math.min(Math.max(0, nearReviewCap - usedNearReview), maxCount - sampled.length))
    }
  }

  if (sampled.length < maxCount) {
    add(nonWeakPool, maxCount - sampled.length)
  }

  const weakCountNow = sampled.filter((word) => isRepeatSoonWord(word)).length
  if (sampled.length < maxCount && weakCountNow < maxWeak) {
    add(weakActiveWords, Math.min(maxWeak - weakCountNow, maxCount - sampled.length))
  }

  if (sampled.length < maxCount) {
    add([...weakRepeatSoonWords, ...weakActiveWords, ...nonWeakPool], maxCount - sampled.length)
  }

  if (sampled.length < maxCount) {
    add(allCandidates, maxCount - sampled.length)
  }

  // Phase 2 (BUG-2): hard cap on mastered-pool words per round. The earlier
  // fixes to `isEligibleForPersistentActive` and `buildPriorityCandidates`
  // already remove the main "all-mastered dump" path, but the `nonWeakPool`
  // and `allCandidates` fallbacks can still draw mastered cards when there
  // are not enough weak/relearn/review words to fill the round. The cap
  // below evicts excess mastered cards and refills from non-mastered
  // priority candidates. For a 10-question round the cap is 1; for 15+ it
  // is 2. If no non-mastered replacement exists the cap violation is left
  // alone (rare: deck with mostly mastered + few alternatives).
  if (sampled.length > 0) {
    const isMasteredWord = (word: Word) =>
      (word.stats.schedulerPool ?? 'newQueue') === 'masteredPool'
    const masteredCap = Math.max(1, Math.floor(maxCount * 0.15))
    let masteredInSample = sampled.filter(isMasteredWord).length
    if (masteredInSample > masteredCap) {
      const sampledIds = new Set(sampled.map((w) => w.id))
      const replacements = allCandidates.filter((c) => !isMasteredWord(c) && !sampledIds.has(c.id))
      let replacementIdx = 0
      // Evict from the tail so the most-recent (lowest-priority) mastered
      // entries leave first, keeping any mastered that earned its slot via
      // the dueMastered / masteredRandom quotas at the head.
      for (let i = sampled.length - 1; i >= 0 && masteredInSample > masteredCap; i--) {
        if (!isMasteredWord(sampled[i])) continue
        if (replacementIdx >= replacements.length) break
        sampled[i] = replacements[replacementIdx++]
        masteredInSample -= 1
      }
    }
  }

  // Phase 3 (BUG-6) adaptive new admission: when the weak backlog
  // (relearn + learning words still under graduation streak) is thin,
  // raise the required new-word quota from `minNewPerRound` toward
  // `maxNewPerRound`. This unblocks new-word starvation when the user
  // has finished most learning cards. Backlog threshold of 3 matches the
  // report's recommendation; conservative enough to avoid all-new
  // runaway batches.
  const weakBacklog = words.filter((w) => {
    const pool = (w.stats.schedulerPool ?? 'newQueue') as SchedulerPool
    if (pool === 'relearnPool') return true
    if (pool === 'learningPool' && (w.stats.consecutiveCorrect ?? 0) < LEARNING_GRADUATION_STREAK) return true
    return false
  }).length
  const minNewBase = getMinNewPerRound(settings)
  const maxNewBound = getMaxNewPerRound(settings)
  const minNewPerRound = weakBacklog < 3 ? Math.max(minNewBase, maxNewBound) : minNewBase
  if (minNewPerRound > 0 && maxCount > 0) {
    const isNewWord = (word: Word) => (word.stats.schedulerPool ?? 'newQueue') === 'newQueue'
    const totalNewAvailable = words.filter(isNewWord).length
    const requiredNew = Math.min(minNewPerRound, maxCount, totalNewAvailable)
    if (requiredNew > 0) {
      const sampledNewCount = sampled.filter(isNewWord).length
      let needed = requiredNew - sampledNewCount
      if (needed > 0) {
        const sampledSet = new Set(sampled.map((word) => word.id))
        const newCandidates = sortNewQueueByCreatedAt(words.filter((word) => isNewWord(word) && !sampledSet.has(word.id)))

        const findReplaceIndex = (): number => {
          let fallback = -1
          for (let i = sampled.length - 1; i >= 0; i--) {
            const candidate = sampled[i]
            if (isNewWord(candidate) || isNewFollowUpWord(candidate, now)) continue
            if (fallback === -1) fallback = i
            if (!isRepeatSoonWord(candidate) && !isNearReviewWord(candidate)) return i
          }
          return fallback
        }

        for (const newWord of newCandidates) {
          if (needed <= 0) break
          if (sampled.length < maxCount) {
            sampled.push(newWord)
            needed -= 1
            continue
          }
          const replaceIndex = findReplaceIndex()
          if (replaceIndex === -1) break
          sampled[replaceIndex] = newWord
          needed -= 1
        }
      }
    }
  }

  const nextRepeatSoonWordIds = sampled
    .filter((word) => isRepeatSoonWord(word) || isNearReviewWord(word))
    .map((word) => word.id)

  return {
    roundWords: sampled,
    nextState: {
      activeWordIds: rotatedActiveWords.slice(0, targetSize).map((word) => word.id),
      repeatSoonWordIds: nextRepeatSoonWordIds,
      lastRoundWordIds: Array.from(new Set(sampled.map((word) => word.id))),
      updatedAt: now,
      roundSize,
      mode,
    },
  }
}

export function getNextSchedulerPoolAfterAnswer(
  word: Word,
  correct: boolean,
  settings: Settings,
  now = Date.now(),
  responseTimeMs?: number,
  quizMode: ReviewQuizMode = 'jp-vn',
): Partial<Word['stats']> {
  const stats = { ...defaultStats(), ...word.stats }
  let pool = (stats.schedulerPool ?? 'newQueue') as SchedulerPool
  let consecutiveCorrect = stats.consecutiveCorrect ?? 0
  let recentReviewStreak = stats.recentReviewStreak ?? 0
  let needsNearReview = !!stats.needsNearReview
  let nearReviewChecksRemaining = Math.max(0, stats.nearReviewChecksRemaining ?? 0)
  let memoryScore = clampScore(stats.memoryScore ?? 0)
  let recentReviewRtHistory = [...(stats.recentReviewRtHistory ?? [])]

  if (stats.isFlagged) {
    if (!correct) {
      return {
        isFlagged: true,
        schedulerPool: 'flaggedPool',
        consecutiveCorrect: 0,
        recentReviewStreak: 0,
        needsNearReview,
        nearReviewChecksRemaining,
        recentReviewRtHistory,
        memoryScore: clampScore(memoryScore - 8),
        memoryStage: resolveReviewMemoryStage(clampScore(memoryScore - 8)),
        lastPoolTransitionAt: now,
        nextReviewAt: now + DAY_MS,
      }
    }

    const flaggedStreak = consecutiveCorrect + 1
    if (flaggedStreak < LEARNING_GRADUATION_STREAK) {
      return {
        isFlagged: true,
        schedulerPool: 'flaggedPool',
        consecutiveCorrect: flaggedStreak,
        recentReviewStreak: 0,
        needsNearReview,
        nearReviewChecksRemaining,
        recentReviewRtHistory,
        memoryScore,
        memoryStage: resolveReviewMemoryStage(memoryScore),
        lastPoolTransitionAt: now,
        nextReviewAt: now + DAY_MS,
      }
    }

    const unflaggedWord: Word = {
      ...word,
      stats: {
        ...stats,
        isFlagged: false,
      },
    }
    const normalPool = recalculateSchedulerPoolForWord(unflaggedWord, settings, now)

    return {
      isFlagged: false,
      schedulerPool: normalPool,
      consecutiveCorrect: 0,
      recentReviewStreak: 0,
      needsNearReview: false,
      nearReviewChecksRemaining: 0,
      recentReviewRtHistory,
      memoryScore,
      memoryStage: resolveReviewMemoryStage(memoryScore),
      lastPoolTransitionAt: now,
      nextReviewAt: normalPool === 'masteredPool'
        ? now + MASTERED_REVIEW_INTERVAL_DAYS * DAY_MS
        : normalPool === 'recentReviewPool'
          ? now + RECENT_REVIEW_INTERVAL_DAYS * DAY_MS
          : now + DAY_MS,
    }
  }

  if (!correct) {
    consecutiveCorrect = 0
    recentReviewStreak = 0

    if (pool === 'recentReviewPool' || pool === 'masteredPool') {
      pool = 'relearnPool'
      memoryScore = clampScore(memoryScore - 20)
      needsNearReview = false
      nearReviewChecksRemaining = 0
      recentReviewRtHistory = []
    } else if (pool === 'newQueue') {
      pool = 'learningPool'
    }

    return {
      schedulerPool: pool,
      consecutiveCorrect,
      recentReviewStreak,
      needsNearReview,
      nearReviewChecksRemaining,
      recentReviewRtHistory,
      memoryScore,
      memoryStage: resolveReviewMemoryStage(memoryScore),
      lastPoolTransitionAt: now,
      nextReviewAt: now + DAY_MS,
    }
  }

  consecutiveCorrect += 1

  if (pool === 'newQueue') {
    pool = 'learningPool'
  }

  if (pool === 'learningPool' || pool === 'relearnPool') {
    if (consecutiveCorrect >= LEARNING_GRADUATION_STREAK) {
      pool = 'recentReviewPool'
      consecutiveCorrect = 0
      recentReviewStreak = 0
      needsNearReview = true
      nearReviewChecksRemaining = NEAR_REVIEW_CHECKS_REQUIRED
      recentReviewRtHistory = []
      memoryScore = Math.max(memoryScore, RECENT_REVIEW_BASE_SCORE)
      return {
        schedulerPool: pool,
        consecutiveCorrect,
        recentReviewStreak,
        needsNearReview,
        nearReviewChecksRemaining,
        recentReviewRtHistory,
        memoryScore,
        memoryStage: resolveReviewMemoryStage(memoryScore),
        lastPoolTransitionAt: now,
        nextReviewAt: now,
      }
    }

    return {
      schedulerPool: pool,
      consecutiveCorrect,
      recentReviewStreak,
      needsNearReview,
      nearReviewChecksRemaining,
      recentReviewRtHistory,
      memoryScore,
      memoryStage: resolveReviewMemoryStage(memoryScore),
      lastPoolTransitionAt: now,
      nextReviewAt: now + DAY_MS,
    }
  }

  if (pool === 'recentReviewPool') {
    if (needsNearReview) {
      nearReviewChecksRemaining = Math.max(0, nearReviewChecksRemaining - 1)
      if (nearReviewChecksRemaining === 0) {
        needsNearReview = false
        memoryScore = clampScore(memoryScore + 6)
        return {
          schedulerPool: pool,
          consecutiveCorrect,
          recentReviewStreak: 0,
          needsNearReview,
          nearReviewChecksRemaining,
          recentReviewRtHistory,
          memoryScore,
          memoryStage: resolveReviewMemoryStage(memoryScore),
          lastPoolTransitionAt: now,
          nextReviewAt: now + SHORT_RECENT_REVIEW_DELAY_MS,
        }
      }

      return {
        schedulerPool: pool,
        consecutiveCorrect,
        recentReviewStreak: 0,
        needsNearReview,
        nearReviewChecksRemaining,
        recentReviewRtHistory,
        memoryScore,
        memoryStage: resolveReviewMemoryStage(memoryScore),
        lastPoolTransitionAt: now,
        nextReviewAt: now,
      }
    }

    recentReviewStreak += 1
    const responseMs = responseTimeMs ?? stats.lastResponseTimeMs ?? stats.avgResponseTimeMs ?? MEDIUM_RESPONSE_MS
    const reviewGain = responseMs <= FAST_RESPONSE_MS ? 10 : responseMs <= MEDIUM_RESPONSE_MS ? 8 : 6
    memoryScore = clampScore(memoryScore + reviewGain)
    const normalizedRt = normalizeResponseTimeByMode(responseMs, quizMode)
    recentReviewRtHistory = [...recentReviewRtHistory, normalizedRt].slice(-REVIEW_RT_HISTORY_LIMIT)
    const memoryStage = resolveReviewMemoryStage(memoryScore)
    if (memoryScore >= 78 || memoryStage === 'mastered') {
      pool = 'masteredPool'
      recentReviewStreak = 0
      const masteredIntervalDays = getMasteredIntervalDaysFromScore(memoryScore)
      return {
        schedulerPool: pool,
        consecutiveCorrect,
        recentReviewStreak,
        needsNearReview: false,
        nearReviewChecksRemaining: 0,
        recentReviewRtHistory,
        memoryScore,
        memoryStage,
        lastPoolTransitionAt: now,
        nextReviewAt: now + masteredIntervalDays * DAY_MS,
      }
    }

    const baseIntervalDays = getRecentIntervalDaysFromScore(memoryScore)
    const spacingModifier = getRtSpacingModifierFromHistory(recentReviewRtHistory)
    const recentIntervalDays = clamp(Math.round(baseIntervalDays * spacingModifier), 1, 8)
    return {
      schedulerPool: pool,
      consecutiveCorrect,
      recentReviewStreak,
      needsNearReview: false,
      nearReviewChecksRemaining: 0,
      recentReviewRtHistory,
      memoryScore,
      memoryStage,
      lastPoolTransitionAt: now,
      nextReviewAt: now + recentIntervalDays * DAY_MS,
    }
  }

  if (pool === 'masteredPool') {
    const responseMs = stats.lastResponseTimeMs ?? stats.avgResponseTimeMs ?? MEDIUM_RESPONSE_MS
    const reviewGain = responseMs <= FAST_RESPONSE_MS ? 7 : responseMs <= MEDIUM_RESPONSE_MS ? 5 : 3
    memoryScore = clampScore(memoryScore + reviewGain)
    const memoryStage = resolveReviewMemoryStage(memoryScore)
    const masteredIntervalDays = getMasteredIntervalDaysFromScore(memoryScore)
    return {
      schedulerPool: pool,
      consecutiveCorrect,
      recentReviewStreak,
      needsNearReview: false,
      nearReviewChecksRemaining: 0,
      recentReviewRtHistory,
      memoryScore,
      memoryStage,
      lastPoolTransitionAt: now,
      nextReviewAt: now + masteredIntervalDays * DAY_MS,
    }
  }

  // flaggedPool remains flagged by default.
  return {
    schedulerPool: pool,
    consecutiveCorrect,
    recentReviewStreak,
    needsNearReview,
    nearReviewChecksRemaining,
    recentReviewRtHistory,
    memoryScore,
    memoryStage: resolveReviewMemoryStage(memoryScore),
    lastPoolTransitionAt: now,
    nextReviewAt: now + RECENT_REVIEW_INTERVAL_DAYS * DAY_MS,
  }
}

export function isWordReviewableByScheduler(word: Word, now = Date.now()): boolean {
  const pool = (word.stats.schedulerPool ?? 'newQueue') as SchedulerPool
  if (isLearningSchedulerPool(pool)) return true
  if (pool === 'recentReviewPool') return !!word.stats.needsNearReview || isDueByTime(word, now)
  if (pool === 'masteredPool') {
    if (isDueByTime(word, now)) return true
    const reviewedAt = word.stats.lastReviewedAt ?? 0
    return reviewedAt > 0 && (now - reviewedAt) >= MASTERED_RANDOM_REVIEW_MIN_AGE_DAYS * DAY_MS
  }
  return false
}

export function getAutoQuizQuota(settings: Settings): { learningSlots: number; newAdmissions: number } {
  const questions = Math.max(1, Math.floor(settings.questionsPerSession || 1))
  const learnMode = settings.autoQuizLearningMode === 'learn'

  if (learnMode) {
    if (questions <= 4) return { learningSlots: 1, newAdmissions: 1 }
    if (questions === 5) return { learningSlots: 2, newAdmissions: 2 }
    if (questions <= 9) return { learningSlots: 4, newAdmissions: 4 }
    return { learningSlots: 6, newAdmissions: 6 }
  }

  if (questions <= 4) return { learningSlots: 1, newAdmissions: 1 }
  if (questions === 5) return { learningSlots: 2, newAdmissions: 1 }
  if (questions <= 9) return { learningSlots: 2, newAdmissions: 2 }
  return { learningSlots: 3, newAdmissions: 3 }
}

export function countDeepCompleted(words: Word[], activeDeckId: string): number {
  return words.filter((word) =>
    (!word.deckId || word.deckId === activeDeckId) &&
    word.stats.autoDeepQuotaCounted === true &&
    word.stats.autoLearnType !== 'relearn'
  ).length
}

export function getAutoQuizLearningLabel(word: Word): 'mới' | 'đã học' | 'vừa học' | 'học lại' | null {
  const stats = word.stats
  if (stats.autoLearnType === 'relearn') return 'học lại'
  if (stats.autoLearnType === 'new') {
    const progress = stats.autoLearnProgress ?? 0
    if (progress >= 4) return 'vừa học'
    if (progress >= 3) return 'đã học'
    return 'mới'
  }
  return null
}

function isAutoLearningWord(word: Word): boolean {
  return word.stats.autoLearnType === 'new' || word.stats.autoLearnType === 'relearn'
}

function getAutoLearnStartedAt(word: Word): number {
  return word.stats.autoLearnStartedAt ?? word.stats.lastReviewedAt ?? word.createdAt ?? 0
}

export function buildAutoQuizSession(words: Word[], settings: Settings, now = Date.now()): AutoQuizSessionItem[] {
  const sessionLimit = Math.max(1, Math.floor(settings.questionsPerSession || 1))
  const quota = getAutoQuizQuota(settings)
  const activeDeckId = settings.activeDeckId || 'default'
  const deckWords = words.filter((word) => !word.deckId || word.deckId === activeDeckId)

  const deepCompleted = countDeepCompleted(deckWords, activeDeckId)
  const deepLimitReached = !!settings.autoQuizDeepEnabled &&
    (settings.autoQuizDeepLimit ?? 0) > 0 &&
    deepCompleted >= (settings.autoQuizDeepLimit ?? 0)
  const newAdmissionsLimit = deepLimitReached ? 0 : quota.newAdmissions

  const selected: AutoQuizSessionItem[] = []
  const used = new Set<string>()
  const add = (word: Word, role: AutoQuizSessionItem['role']) => {
    if (selected.length >= sessionLimit || used.has(word.id)) return false
    selected.push({ word, role })
    used.add(word.id)
    return true
  }
  const addRepeat = (item: AutoQuizSessionItem) => {
    if (selected.length >= sessionLimit) return false
    selected.push(item)
    return true
  }

  const relearnWords = deckWords
    .filter((word) => word.stats.autoLearnType === 'relearn')
    .toSorted((a, b) => getAutoLearnStartedAt(a) - getAutoLearnStartedAt(b))
  const learningWords = deckWords
    .filter((word) => word.stats.autoLearnType === 'new')
    .toSorted((a, b) => getAutoLearnStartedAt(a) - getAutoLearnStartedAt(b))

  let learningSelected = 0
  for (const word of relearnWords) {
    if (learningSelected >= quota.learningSlots) break
    if (add(word, 'relearn')) learningSelected += 1
  }

  for (const word of learningWords) {
    if (learningSelected >= quota.learningSlots) break
    if (add(word, 'learning')) learningSelected += 1
  }

  const gatedByUnfinishedNew = settings.autoQuizLearningMode !== 'learn' &&
    sessionLimit <= 4 &&
    learningWords.length > 0
  const openedNew = selected.filter((item) => item.role === 'newAdmission').length
  const admissionCapacity = Math.max(0, Math.min(
    newAdmissionsLimit - openedNew,
    quota.learningSlots - learningSelected,
  ))

  if (!gatedByUnfinishedNew && admissionCapacity > 0) {
    const newCandidates = sortNewQueueByCreatedAt(deckWords.filter((word) =>
      !used.has(word.id) &&
      !isAutoLearningWord(word) &&
      (word.stats.schedulerPool ?? 'newQueue') === 'newQueue'
    ))
    for (const word of newCandidates.slice(0, admissionCapacity)) {
      if (add(word, 'newAdmission')) learningSelected += 1
    }
  }

  const reviewCandidates = [
    ...sortByInternalWeakPriority(deckWords.filter((word) =>
      !used.has(word.id) &&
      !isAutoLearningWord(word) &&
      (word.stats.schedulerPool === 'relearnPool' || word.stats.schedulerPool === 'learningPool' || word.stats.needsNearReview)
    ), now),
    ...shuffle(deckWords.filter((word) =>
      !used.has(word.id) &&
      !isAutoLearningWord(word) &&
      (word.stats.schedulerPool === 'recentReviewPool' || word.stats.schedulerPool === 'masteredPool') &&
      isDueByTime(word, now)
    )),
    ...shuffle(deckWords.filter((word) =>
      !used.has(word.id) &&
      !isAutoLearningWord(word) &&
      (word.stats.schedulerPool === 'recentReviewPool' || word.stats.schedulerPool === 'masteredPool')
    )),
  ]

  for (const word of reviewCandidates) {
    if (selected.length >= sessionLimit) break
    add(word, 'review')
  }

  if (selected.length < sessionLimit) {
    for (const word of deckWords) {
      if (selected.length >= sessionLimit) break
      if (!used.has(word.id)) add(word, 'review')
    }
  }

  if (selected.length < sessionLimit) {
    const repeatCandidates = selected.filter((item) =>
      item.role === 'newAdmission' || item.role === 'learning' || item.role === 'relearn'
    )
    for (let index = 0; selected.length < sessionLimit && repeatCandidates.length > 0; index += 1) {
      addRepeat(repeatCandidates[index % repeatCandidates.length])
    }
  }

  return selected
}

export function applyAutoQuizAnswer(
  item: AutoQuizSessionItem,
  result: AutoQuizAnswerResult,
  settings: Settings,
  allWords: Word[],
  now = Date.now(),
  responseTimeMs = MEDIUM_RESPONSE_MS,
  quizMode: ReviewQuizMode = 'jp-vn',
): { word: Word; deepCompleted: boolean } {
  const correct = result === 'correct'
  const skipped = result === 'skip'
  const word = item.word
  const stats = { ...defaultStats(), ...word.stats }
  const wasDeepCompleted = countDeepCompleted(allWords, settings.activeDeckId || 'default') >= (settings.autoQuizDeepLimit || 0)

  stats.lastResponseTimeMs = responseTimeMs
  stats.avgResponseTimeMs = stats.avgResponseTimeMs && stats.avgResponseTimeMs > 0
    ? Math.round((stats.avgResponseTimeMs * 0.7) + (responseTimeMs * 0.3))
    : responseTimeMs
  stats.lastReviewedAt = now
  stats.recentHistory = [...(stats.recentHistory ?? []), correct].slice(settings.masteryRecentCount)

  if (!correct) {
    if (!skipped) stats.wrongCount += 1
    // Phase 3c (BUG-T2): align with `applyReviewOutcome` in QuizCard.tsx,
    // which resets `repetitions` to 0 on a wrong answer. Previously the auto
    // path used `Math.max(0, stats.repetitions)` (a no-op clamp), which
    // preserved the old streak and made downstream readers — `isDue` in
    // wordStats and `wordsReviewed` in LibraryStatsPanel — drift between
    // manual-wronged and auto-wronged words. Scheduler decisions are
    // unaffected (the scheduler reads `schedulerPool` / `nextReviewAt` /
    // `consecutiveCorrect`, not `repetitions`).
    stats.repetitions = 0
    stats.correctStreak = 0
    stats.consecutiveCorrect = 0
    stats.autoLearnType = 'relearn'
    stats.autoLearnProgress = 0
    stats.autoLearnTarget = 3
    stats.autoLearnStartedAt = stats.autoLearnStartedAt || now
    stats.schedulerPool = 'relearnPool'
    stats.recentReviewStreak = 0
    stats.needsNearReview = false
    stats.nearReviewChecksRemaining = 0
    stats.lastPoolTransitionAt = now
    stats.nextReviewAt = now + DAY_MS
    return { word: { ...word, stats }, deepCompleted: false }
  }

  stats.correctCount += 1
  stats.correctStreak = (stats.correctStreak ?? 0) + 1

  const activeLearnType = stats.autoLearnType ?? (item.role === 'newAdmission' ? 'new' : undefined)
  if (activeLearnType === 'new' || item.role === 'newAdmission') {
    const nextProgress = (stats.autoLearnProgress ?? 0) + 1
    stats.autoLearnType = 'new'
    stats.autoLearnProgress = nextProgress
    stats.autoLearnTarget = 5
    stats.autoLearnStartedAt = stats.autoLearnStartedAt || now
    stats.schedulerPool = 'learningPool'
    stats.consecutiveCorrect = nextProgress
    stats.nextReviewAt = now

    if (nextProgress >= 5) {
      stats.autoLearnType = undefined
      stats.autoLearnProgress = 0
      stats.autoLearnTarget = undefined
      stats.repetitions = Math.max(stats.repetitions, 1)
      stats.schedulerPool = 'recentReviewPool'
      stats.consecutiveCorrect = 0
      stats.recentReviewStreak = 0
      stats.needsNearReview = true
      stats.nearReviewChecksRemaining = NEAR_REVIEW_CHECKS_REQUIRED
      stats.memoryScore = Math.max(stats.memoryScore ?? 0, RECENT_REVIEW_BASE_SCORE)
      stats.memoryStage = resolveReviewMemoryStage(stats.memoryScore)
      stats.lastPoolTransitionAt = now
      stats.nextReviewAt = now + SHORT_RECENT_REVIEW_DELAY_MS
      if (settings.autoQuizDeepEnabled && stats.autoDeepQuotaCounted !== true) {
        stats.autoDeepQuotaCounted = true
      }
    }

    const updatedWord = { ...word, stats }
    const wordsAfterUpdate = allWords.map((candidate) => candidate.id === updatedWord.id ? updatedWord : candidate)
    const deepCountNow = countDeepCompleted(wordsAfterUpdate, settings.activeDeckId || 'default')
    return {
      word: updatedWord,
      deepCompleted: !!settings.autoQuizDeepEnabled &&
        (settings.autoQuizDeepLimit || 0) > 0 &&
        !wasDeepCompleted &&
        deepCountNow >= (settings.autoQuizDeepLimit || 0),
    }
  }

  if (activeLearnType === 'relearn' || item.role === 'relearn') {
    const nextProgress = (stats.autoLearnProgress ?? 0) + 1
    stats.autoLearnType = 'relearn'
    stats.autoLearnProgress = nextProgress
    stats.autoLearnTarget = 3
    stats.autoLearnStartedAt = stats.autoLearnStartedAt || now
    stats.schedulerPool = 'relearnPool'
    stats.consecutiveCorrect = nextProgress
    stats.nextReviewAt = now

    if (nextProgress >= 3) {
      stats.autoLearnType = undefined
      stats.autoLearnProgress = 0
      stats.autoLearnTarget = undefined
      stats.repetitions = Math.max(stats.repetitions, 1)
      stats.schedulerPool = 'recentReviewPool'
      stats.consecutiveCorrect = 0
      stats.recentReviewStreak = 0
      stats.needsNearReview = true
      stats.nearReviewChecksRemaining = NEAR_REVIEW_CHECKS_REQUIRED
      stats.memoryScore = Math.max(stats.memoryScore ?? 0, RECENT_REVIEW_BASE_SCORE)
      stats.memoryStage = resolveReviewMemoryStage(stats.memoryScore)
      stats.lastPoolTransitionAt = now
      stats.nextReviewAt = now + SHORT_RECENT_REVIEW_DELAY_MS
    }

    return { word: { ...word, stats }, deepCompleted: false }
  }

  stats.repetitions += 1
  Object.assign(
    stats,
    getNextSchedulerPoolAfterAnswer({ ...word, stats }, true, settings, now, responseTimeMs, quizMode),
  )
  return { word: { ...word, stats }, deepCompleted: false }
}

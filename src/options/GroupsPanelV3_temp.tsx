import { useEffect, useMemo, useState } from 'react'
import type { ReactNode } from 'react'
import type { QuizSelection, Word } from '../shared/types'
import { getSettings, getWords, setSettings, setWords } from '../shared/storage'
import { queueVocabularyDelta } from '../shared/sync'
import { buildQuizPool, countReviewableWords, normalizeQuizSelection } from '../shared/quizPool'
import type { AppLang } from '../shared/i18n'
import { resetWordsLearningProgress } from '../shared/learningProgress'
import { getGroupsTempT } from './groupsPanelTempI18n'

interface Props {
  words: Word[]
  lang: AppLang
}

interface GroupSummary {
  key: string
  label: string
  words: Word[]
  accuracy: number | null
}

interface GroupBucket {
  key: string
  title: string
  subtitle: string
  items: GroupSummary[]
}

interface WordTrendPoint {
  index: number
  timestamp: number
  accuracy: number
  responseMs: number
  isCorrect: boolean
  correctSoFar: number
  wrongSoFar: number
}

const EMPTY_SELECTION: QuizSelection = { wordGroups: [], kanjiGroups: [] }


function getDateLocale(lang: AppLang): string {
  switch (lang) {
    case 'vi': return 'vi-VN'
    case 'zh': return 'zh-CN'
    case 'ja': return 'ja-JP'
    case 'ko': return 'ko-KR'
    case 'fr': return 'fr-FR'
    case 'de': return 'de-DE'
    case 'es': return 'es-ES'
    case 'it': return 'it-IT'
    case 'th': return 'th-TH'
    case 'pt': return 'pt-PT'
    case 'ru': return 'ru-RU'
    case 'ar': return 'ar-SA'
    default: return 'en-US'
  }
}

function buildAccuracy(words: Word[]): number | null {
  const total = words.reduce((sum, word) => sum + word.stats.correctCount + word.stats.wrongCount, 0)
  if (total === 0) return null
  const correct = words.reduce((sum, word) => sum + word.stats.correctCount, 0)
  return Math.round((correct / total) * 100)
}

function toggleValue(values: string[], value: string): string[] {
  return values.includes(value) ? values.filter((item) => item !== value) : [...values, value]
}

function getWordAttemptCount(word: Word): number {
  return (word.stats.correctCount ?? 0) + (word.stats.wrongCount ?? 0)
}

function getWordLearnCount(word: Word, streakRequired = 3): number {
  const normalizedRequired = Math.max(1, streakRequired)
  if (typeof word.stats.learnedCycles === 'number') return Math.max(0, word.stats.learnedCycles)

  const history = word.stats.recentHistory ?? []
  let streak = 0
  let learned = 0
  for (const ok of history) {
    if (ok) {
      streak += 1
      if (streak === normalizedRequired) learned += 1
    } else {
      streak = 0
    }
  }
  return learned
}

function isWordStudied(word: Word, streakRequired = 3): boolean {
  return getWordLearnCount(word, streakRequired) > 0
}

function buildWordTrendPoints(word: Word, maxPoints = 16): WordTrendPoint[] {
  const recent = (word.stats.recentHistory ?? []).slice(-maxPoints)
  if (recent.length === 0) {
    const correct = word.stats.correctCount ?? 0
    const wrong = word.stats.wrongCount ?? 0
    const fallbackAccuracy = getWordAttemptCount(word) > 0
      ? Math.round(((word.stats.correctCount ?? 0) / Math.max(1, getWordAttemptCount(word))) * 100)
      : 0
    return [{
      index: 1,
      timestamp: word.stats.lastReviewedAt || Date.now(),
      accuracy: fallbackAccuracy,
      responseMs: word.stats.lastResponseTimeMs ?? word.stats.avgResponseTimeMs ?? 0,
      isCorrect: correct >= wrong,
      correctSoFar: correct,
      wrongSoFar: wrong,
    }]
  }

  const baseTime = word.stats.lastReviewedAt || Date.now()
  const stepMs = 24 * 60 * 60 * 1000
  let correctSoFar = 0
  return recent.map((ok, idx) => {
    if (ok) correctSoFar += 1
    const attemptsSoFar = idx + 1
    const accuracy = Math.round((correctSoFar / attemptsSoFar) * 100)
    const avg = word.stats.avgResponseTimeMs ?? word.stats.lastResponseTimeMs ?? 0
    const last = word.stats.lastResponseTimeMs ?? avg
    const ratio = recent.length <= 1 ? 1 : idx / (recent.length - 1)
    const responseMs = Math.round(avg + (last - avg) * ratio)
    return {
      index: attemptsSoFar,
      timestamp: baseTime - (recent.length - 1 - idx) * stepMs,
      accuracy,
      responseMs,
      isCorrect: ok,
      correctSoFar,
      wrongSoFar: attemptsSoFar - correctSoFar,
    }
  })
}

function Sparkline({
  points,
  color = '#38bdf8',
  width = 88,
  height = 24,
}: {
  points: WordTrendPoint[]
  color?: string
  width?: number
  height?: number
}) {
  const safePoints = points.length > 1 ? points : [...points, { ...points[0], index: points[0].index + 1 }]
  const maxX = Math.max(1, safePoints.length - 1)
  const path = safePoints
    .map((point, idx) => {
      const x = (idx / maxX) * (width - 2) + 1
      const y = height - 2 - (Math.max(0, Math.min(100, point.accuracy)) / 100) * (height - 4)
      return `${idx === 0 ? 'M' : 'L'}${x},${y}`
    })
    .join(' ')
  return (
    <svg width={width} height={height} viewBox={`0 0 ${width} ${height}`} style={{ display: 'block' }}>
      <rect x={0.5} y={0.5} width={width - 1} height={height - 1} rx={6} fill="rgba(56,189,248,0.06)" stroke="rgba(56,189,248,0.25)" />
      <path d={path} fill="none" stroke={color} strokeWidth={2} strokeLinecap="round" strokeLinejoin="round" />
    </svg>
  )
}

type Translations = import('./groupsPanelTempI18n').GroupsTempStrings

function bucketByWordCount(items: GroupSummary[], t: Translations): GroupBucket[] {
  const definitions = [
    { key: 'heavy', title: t.bucketNamedHeavy, subtitle: t.bucketNamedHeavySub, test: (count: number) => count >= 20 },
    { key: 'medium', title: t.bucketNamedMedium, subtitle: t.bucketNamedMediumSub, test: (count: number) => count >= 8 && count <= 19 },
    { key: 'small', title: t.bucketNamedSmall, subtitle: t.bucketNamedSmallSub, test: (count: number) => count <= 7 },
  ]

  return definitions
    .map((definition) => ({
      key: `named-${definition.key}`,
      title: definition.title,
      subtitle: definition.subtitle,
      items: items.filter((item) => definition.test(item.words.length)),
    }))
    .filter((bucket) => bucket.items.length > 0)
}

function SummaryCard({
  title,
  subtitle,
  selection,
  poolSize,
  dueCount,
  action,
  muted = false,
  t,
}: {
  title: string
  subtitle: string
  selection: QuizSelection
  poolSize: number
  dueCount: number
  action?: ReactNode
  muted?: boolean
  t: Translations
}) {
  const selectedCount = selection.wordGroups.length
  return (
    <div style={{
      flex: 1,
      minWidth: 250,
      padding: '14px 16px',
      borderRadius: 12,
      border: muted ? '1px solid var(--border)' : '1px solid rgba(56,189,248,0.28)',
      background: muted ? 'var(--surface)' : 'linear-gradient(135deg, rgba(56,189,248,0.08), rgba(34,197,94,0.05))',
      display: 'flex',
      flexDirection: 'column',
      gap: 8,
    }}>
      <div>
        <div style={{ fontSize: '0.75rem', fontWeight: 700, color: 'var(--text-muted)', textTransform: 'uppercase', letterSpacing: '0.06em' }}>
          {title}
        </div>
        <div style={{ marginTop: 4, fontSize: '0.84rem', color: 'var(--text-muted)' }}>{subtitle}</div>
      </div>
      <div style={{ display: 'flex', gap: 14, flexWrap: 'wrap' }}>
        <div>
          <div style={{ fontSize: '1.3rem', fontWeight: 800 }}>{selectedCount}</div>
          <div style={{ fontSize: '0.72rem', color: 'var(--text-muted)' }}>{t.selectedLabel}</div>
        </div>
        <div>
          <div style={{ fontSize: '1.3rem', fontWeight: 800 }}>{poolSize}</div>
          <div style={{ fontSize: '0.72rem', color: 'var(--text-muted)' }}>{t.poolLabel}</div>
        </div>
        <div>
          <div style={{ fontSize: '1.3rem', fontWeight: 800, color: dueCount > 0 ? '#f59e0b' : 'var(--text)' }}>{dueCount}</div>
          <div style={{ fontSize: '0.72rem', color: 'var(--text-muted)' }}>{t.dueLabel}</div>
        </div>
      </div>
      {action}
    </div>
  )
}

function SelectedSection({
  title,
  accent,
  items,
  emptyText,
  onToggle,
}: {
  title: string
  accent: string
  items: Array<{ key: string; label: string; meta: string }>
  emptyText: string
  onToggle: (key: string) => void
}) {
  return (
    <div style={{
      padding: '12px 14px',
      borderRadius: 12,
      border: '1px solid var(--border)',
      background: 'var(--surface)',
      display: 'flex',
      flexDirection: 'column',
      gap: 10,
    }}>
      <div style={{ fontSize: '0.76rem', fontWeight: 800, color: 'var(--text-muted)', textTransform: 'uppercase', letterSpacing: '0.05em' }}>
        {title}
      </div>
      {items.length === 0 ? (
        <div style={{ fontSize: '0.84rem', color: 'var(--text-muted)' }}>{emptyText}</div>
      ) : (
        <div style={{ display: 'flex', gap: 8, flexWrap: 'wrap' }}>
          {items.map((item) => (
            <button
              key={item.key}
              onClick={() => onToggle(item.key)}
              style={{
                padding: '6px 10px',
                borderRadius: 999,
                border: `1px solid ${accent}55`,
                background: `${accent}1A`,
                color: accent,
                fontSize: '0.78rem',
                fontWeight: 700,
                cursor: 'pointer',
              }}
            >
              {item.label} {'•'} {item.meta}
            </button>
          ))}
        </div>
      )}
    </div>
  )
}

export default function GroupsPanelV3({ words, lang }: Props) {
  const t = getGroupsTempT(lang)
  const [manualSelection, setManualSelection] = useState<QuizSelection>(EMPTY_SELECTION)
  const [autoSelection, setAutoSelectionState] = useState<QuizSelection>(EMPTY_SELECTION)
  const [savingAuto, setSavingAuto] = useState(false)
  const [selectedGroupKeys, setSelectedGroupKeys] = useState<string[]>([])
  const [selectedLargeBucketKeys, setSelectedLargeBucketKeys] = useState<string[]>([])
  const [activeBucketKey, setActiveBucketKey] = useState<string | null>(null)
  const [detailGroupKey, setDetailGroupKey] = useState<string | null>(null)
  const [chartWordId, setChartWordId] = useState<string | null>(null)
  const [detailPage, setDetailPage] = useState(1)
  const [detailPageSize, setDetailPageSize] = useState<20 | 50 | 100>(20)
  const [manualQuestionCount, setManualQuestionCount] = useState(10)
  const [autoQuizRunning, setAutoQuizRunning] = useState(false)
  const [masteryStreakRequired, setMasteryStreakRequired] = useState(3)

  useEffect(() => {
    getSettings().then((settings) => {
      setAutoSelectionState(normalizeQuizSelection(settings.autoQuizSelection))
      setMasteryStreakRequired(Math.max(1, settings.masteryStreakRequired || 3))
    })
  }, [])

  useEffect(() => {
    setAutoQuizRunning(autoSelection.wordGroups.length > 0)
  }, [autoSelection.wordGroups.length])

  const namedGroups = useMemo<GroupSummary[]>(() => {
    const map = new Map<string, Word[]>()
    for (const word of words) {
      const group = word.tags.group
      if (!group) continue
      if (!map.has(group)) map.set(group, [])
      map.get(group)!.push(word)
    }
    return [...map.entries()]
      .map(([groupName, groupWords]) => ({
        key: groupName,
        label: groupName,
        words: groupWords,
        accuracy: buildAccuracy(groupWords),
      }))
      .sort((a, b) => b.words.length - a.words.length || a.label.localeCompare(b.label))
  }, [words])

  const manualPool = useMemo(() => buildQuizPool(words, manualSelection), [words, manualSelection])
  const autoPool = useMemo(() => buildQuizPool(words, autoSelection), [words, autoSelection])
  const manualDueCount = useMemo(() => countReviewableWords(manualPool), [manualPool])
  const autoDueCount = useMemo(() => countReviewableWords(autoPool), [autoPool])

  const namedBuckets = useMemo(
    () => bucketByWordCount(namedGroups, t),
    [namedGroups, t],
  )
  const selectedFromLargeBucketGroupKeys = useMemo(() => {
    const selectedSet = new Set(selectedLargeBucketKeys)
    const keys: string[] = []
    for (const bucket of namedBuckets) {
      if (!selectedSet.has(bucket.key)) continue
      for (const item of bucket.items) keys.push(item.key)
    }
    return Array.from(new Set(keys))
  }, [namedBuckets, selectedLargeBucketKeys])
  const effectiveSelectedGroupKeys = useMemo(
    () => Array.from(new Set([...selectedGroupKeys, ...selectedFromLargeBucketGroupKeys])),
    [selectedGroupKeys, selectedFromLargeBucketGroupKeys],
  )

  const manualSelectedNamed = useMemo(
    () => namedGroups.filter((group) => manualSelection.wordGroups.includes(group.key)).map((group) => ({
      key: group.key,
      label: group.label,
      meta: t.words(group.words.length),
    })),
    [namedGroups, manualSelection.wordGroups, t],
  )
  const autoSelectedNamed = useMemo(
    () => namedGroups.filter((group) => autoSelection.wordGroups.includes(group.key)).map((group) => ({
      key: group.key,
      label: group.label,
      meta: t.words(group.words.length),
    })),
    [namedGroups, autoSelection.wordGroups, t],
  )

  function updateManualSelection(kind: keyof QuizSelection, value: string) {
    setManualSelection((prev) => normalizeQuizSelection({
      ...prev,
      [kind]: toggleValue(prev[kind], value),
    }))
  }

  async function saveAutoSelection(nextSelection: QuizSelection): Promise<void> {
    setAutoSelectionState(nextSelection)
    setSavingAuto(true)
    try {
      const settings = await getSettings()
      await setSettings({
        ...settings,
        autoQuizSelection: nextSelection,
      })
      chrome.runtime.sendMessage({ type: 'SETTINGS_CHANGED' }).catch(() => {})
    } finally {
      setSavingAuto(false)
    }
  }

  async function updateAutoSelection(kind: keyof QuizSelection, value: string) {
    const nextSelection = normalizeQuizSelection({
      ...autoSelection,
      [kind]: toggleValue(autoSelection[kind], value),
    })
    await saveAutoSelection(nextSelection)
  }

  useEffect(() => {
    if (!activeBucketKey) return
    if (!namedBuckets.some((bucket) => bucket.key === activeBucketKey)) {
      setActiveBucketKey(null)
      setSelectedGroupKeys([])
    }
  }, [activeBucketKey, namedBuckets])

  useEffect(() => {
    setDetailPage(1)
  }, [detailGroupKey, detailPageSize])

  function toggleSelectedGroup(key: string): void {
    setSelectedGroupKeys((prev) => (prev.includes(key) ? prev.filter((item) => item !== key) : [...prev, key]))
  }

  function toggleSelectedLargeBucket(key: string): void {
    setSelectedLargeBucketKeys((prev) => (prev.includes(key) ? prev.filter((item) => item !== key) : [...prev, key]))
  }

  function openLargeBucket(key: string): void {
    setActiveBucketKey(key)
    setSelectedLargeBucketKeys((prev) => prev.filter((item) => item !== key))
  }

  async function setAutoQuizFromSelectedGroups(): Promise<void> {
    if (effectiveSelectedGroupKeys.length === 0) return
    const nextSelection = normalizeQuizSelection({
      ...autoSelection,
      wordGroups: Array.from(new Set(effectiveSelectedGroupKeys)),
    })
    await saveAutoSelection(nextSelection)
  }

  async function toggleAutoQuiz(): Promise<void> {
    if (autoQuizRunning) {
      await saveAutoSelection(normalizeQuizSelection({ ...autoSelection, wordGroups: [] }))
      return
    }
    await setAutoQuizFromSelectedGroups()
  }

  function clearSelectedGroups(): void {
    setSelectedGroupKeys([])
    setSelectedLargeBucketKeys([])
  }

  async function deleteSelectedGroupsPermanently(): Promise<void> {
    if (effectiveSelectedGroupKeys.length === 0) return
    const selectedSet = new Set(effectiveSelectedGroupKeys)
    const selectedWords = words.filter((word) => word.tags.group && selectedSet.has(word.tags.group))
    if (selectedWords.length === 0) return

    const confirmText = t.deleteGroupsConfirm(selectedWords.length, effectiveSelectedGroupKeys.length)
    if (!window.confirm(confirmText)) return

    const currentWords = await getWords()
    const deleteIdsArr = selectedWords.map((word) => word.id)
    const deleteIds = new Set(deleteIdsArr)
    const nextWords = currentWords.filter((word) => !deleteIds.has(word.id))
    await setWords(nextWords)
    // Cost-aware delta sync: tombstone only the K removed IDs instead of
    // rewriting every remaining word in the cloud.
    queueVocabularyDelta({ deletedIds: deleteIdsArr })

    setManualSelection((prev) => normalizeQuizSelection({
      ...prev,
      wordGroups: prev.wordGroups.filter((key) => !selectedSet.has(key)),
    }))
    await saveAutoSelection(normalizeQuizSelection({
      ...autoSelection,
      wordGroups: autoSelection.wordGroups.filter((key) => !selectedSet.has(key)),
    }))
    clearSelectedGroups()
  }

  async function resetSelectedGroupsLearningProgress(): Promise<void> {
    if (effectiveSelectedGroupKeys.length === 0) return
    const selectedSet = new Set(effectiveSelectedGroupKeys)
    const selectedWords = words.filter((word) => word.tags.group && selectedSet.has(word.tags.group))
    if (selectedWords.length === 0) return
    const confirmText = t.resetProgressConfirm(selectedWords.length, effectiveSelectedGroupKeys.length)
    if (!window.confirm(confirmText)) return

    const currentWords = await getWords()
    const idSet = new Set(selectedWords.map((word) => word.id))
    const nextWords = resetWordsLearningProgress(currentWords, idSet, true)
    await setWords(nextWords)
    // Push only the K reset words, not the whole vocabulary.
    const changedWords = nextWords.filter((w) => idSet.has(w.id))
    if (changedWords.length > 0) queueVocabularyDelta({ changed: changedWords })
  }

  async function openManualQuiz() {
    if (effectiveSelectedGroupKeys.length === 0) return
    await chrome.storage.session.remove('quizFilter')
    chrome.runtime.sendMessage({
      type: 'OPEN_QUIZ',
      forceNew: true,
      request: {
        source: 'manual',
        count: Math.max(1, manualQuestionCount),
        selection: normalizeQuizSelection({
          ...manualSelection,
          wordGroups: Array.from(new Set(effectiveSelectedGroupKeys)),
        }),
      },
    })
  }

  const activeBucket = activeBucketKey ? namedBuckets.find((bucket) => bucket.key === activeBucketKey) ?? null : null
  const detailGroup = detailGroupKey ? namedGroups.find((group) => group.key === detailGroupKey) ?? null : null
  const detailWords = useMemo(() => {
    const list = [...(detailGroup?.words ?? [])]
    return list.sort((a, b) => {
      const aLearn = getWordLearnCount(a, masteryStreakRequired)
      const bLearn = getWordLearnCount(b, masteryStreakRequired)
      if (bLearn !== aLearn) return bLearn - aLearn
      const aAttempts = getWordAttemptCount(a)
      const bAttempts = getWordAttemptCount(b)
      if (bAttempts !== aAttempts) return bAttempts - aAttempts
      return a.word.localeCompare(b.word)
    })
  }, [detailGroup?.words, masteryStreakRequired])
  const detailTotalPages = Math.max(1, Math.ceil(detailWords.length / detailPageSize))
  const safeDetailPage = Math.min(detailPage, detailTotalPages)
  const detailPageWords = detailWords.slice((safeDetailPage - 1) * detailPageSize, safeDetailPage * detailPageSize)
  const chartWord = useMemo(() => {
    if (!chartWordId) return null
    return words.find((word) => word.id === chartWordId) ?? null
  }, [chartWordId, words])
  const chartPoints = useMemo(() => (chartWord ? buildWordTrendPoints(chartWord, 18) : []), [chartWord])

  return (
    <div style={{ width: '100%', maxWidth: 1080, display: 'flex', flexDirection: 'column', gap: 18 }}>
      <main style={{ display: 'flex', flexDirection: 'column', gap: 18 }}>
        <div style={{ display: 'grid', gap: 14 }}>
          <SummaryCard
            title={t.manualTitle}
            subtitle={t.manualSubtitle}
            selection={manualSelection}
            poolSize={manualPool.length}
            dueCount={manualDueCount}
            t={t}
            action={(
              <div style={{ display: 'flex', gap: 8, flexWrap: 'wrap' }}>
                <label style={{ display: 'flex', alignItems: 'center', gap: 6, fontSize: '0.78rem', color: 'var(--text-muted)' }}>
                  {t.questions}
                  <input
                    type="number"
                    min={1}
                    max={200}
                    value={manualQuestionCount}
                    onChange={(event) => setManualQuestionCount(Math.max(1, parseInt(event.target.value || '1', 10)))}
                    style={{ width: 74, padding: '6px 8px', borderRadius: 8, border: '1px solid var(--border)', background: 'var(--surface)', color: 'var(--text)' }}
                  />
                </label>
                <button
                  onClick={openManualQuiz}
                  disabled={effectiveSelectedGroupKeys.length === 0}
                  style={{
                    padding: '8px 14px',
                    borderRadius: 8,
                    border: 'none',
                    background: effectiveSelectedGroupKeys.length === 0 ? 'var(--border)' : 'var(--accent)',
                    color: effectiveSelectedGroupKeys.length === 0 ? 'var(--text-muted)' : '#000',
                    fontWeight: 800,
                    cursor: effectiveSelectedGroupKeys.length === 0 ? 'default' : 'pointer',
                  }}
                >
                  {t.quizBtn}
                </button>
              </div>
            )}
          />

          <SummaryCard
            title={t.autoTitle}
            subtitle={t.autoSubtitle}
            selection={autoSelection}
            poolSize={autoPool.length}
            dueCount={autoDueCount}
            muted
            t={t}
            action={(
              <div style={{ display: 'flex', gap: 8, flexWrap: 'wrap', alignItems: 'center' }}>
                <button
                  onClick={() => void toggleAutoQuiz()}
                  disabled={!autoQuizRunning && effectiveSelectedGroupKeys.length === 0}
                  style={{
                    padding: '8px 12px',
                    borderRadius: 8,
                    border: '1px solid var(--border)',
                    background: autoQuizRunning ? 'rgba(239,68,68,0.08)' : 'transparent',
                    color: autoQuizRunning ? '#dc2626' : 'var(--text)',
                    fontWeight: 700,
                    cursor: (!autoQuizRunning && effectiveSelectedGroupKeys.length === 0) ? 'default' : 'pointer',
                  }}
                >
                  {autoQuizRunning ? t.cancelAutoQuiz : t.startAutoQuiz}
                </button>
                <div style={{ fontSize: '0.76rem', color: 'var(--text-muted)' }}>
                  {savingAuto ? t.saving : t.autoHint}
                </div>
                {autoQuizRunning && (
                  <div style={{ marginLeft: 'auto', display: 'flex', justifyContent: 'flex-end', flexWrap: 'wrap', gap: 8 }}>
                    {autoSelectedNamed.slice(0, 6).map((item) => (
                      <span key={item.key} style={{ padding: '5px 9px', borderRadius: 999, border: '1px solid var(--border)', background: 'var(--surface)', fontSize: '0.74rem', color: 'var(--text-muted)' }}>
                         {item.label}
                      </span>
                    ))}
                    {autoSelectedNamed.length > 6 && (
                      <button
                        onClick={() => window.alert(
                          `${t.totalPinnedGroups(autoSelectedNamed.length)}\n\n` +
                          autoSelectedNamed.map((item) => `- ${item.label}`).join('\n'),
                        )}
                        style={{ padding: '5px 9px', borderRadius: 999, border: '1px solid var(--border)', background: 'var(--surface)', fontSize: '0.74rem', color: 'var(--text-muted)', cursor: 'pointer' }}
                      >
                        +{autoSelectedNamed.length - 6}
                      </button>
                    )}
                  </div>
                )}
              </div>
            )}
          />
        </div>
        <div style={{ padding: '16px', borderRadius: 18, border: '1px solid var(--border)', background: 'var(--surface)', display: 'grid', gap: 12 }}>
          <div style={{ display: 'flex', justifyContent: 'flex-end', gap: 8, flexWrap: 'wrap' }}>
            <button
              onClick={clearSelectedGroups}
              disabled={effectiveSelectedGroupKeys.length === 0}
              style={{
                marginRight: 'auto',
                padding: '8px 12px',
                borderRadius: 10,
                border: '1px solid var(--border)',
                background: 'transparent',
                color: effectiveSelectedGroupKeys.length === 0 ? 'var(--text-muted)' : 'var(--text)',
                fontWeight: 700,
                cursor: effectiveSelectedGroupKeys.length === 0 ? 'default' : 'pointer',
              }}
            >
              {t.clearSelectedGroups}
            </button>
            <button
              onClick={() => void resetSelectedGroupsLearningProgress()}
              disabled={effectiveSelectedGroupKeys.length === 0}
              style={{
                padding: '8px 12px',
                borderRadius: 10,
                border: '1px solid rgba(245,158,11,0.5)',
                background: effectiveSelectedGroupKeys.length === 0 ? 'var(--border)' : 'rgba(245,158,11,0.08)',
                color: effectiveSelectedGroupKeys.length === 0 ? 'var(--text-muted)' : '#f59e0b',
                fontWeight: 700,
                cursor: effectiveSelectedGroupKeys.length === 0 ? 'default' : 'pointer',
              }}
            >
              {t.resetProgress}
            </button>
            <button
              onClick={() => void deleteSelectedGroupsPermanently()}
              disabled={effectiveSelectedGroupKeys.length === 0}
              style={{
                padding: '8px 12px',
                borderRadius: 10,
                border: '1px solid #ef4444',
                background: effectiveSelectedGroupKeys.length === 0 ? 'var(--border)' : 'rgba(239,68,68,0.08)',
                color: effectiveSelectedGroupKeys.length === 0 ? 'var(--text-muted)' : '#dc2626',
                fontWeight: 700,
                cursor: effectiveSelectedGroupKeys.length === 0 ? 'default' : 'pointer',
              }}
            >
              {t.deleteGroupsPermanently}
            </button>
          </div>
          {activeBucket ? (
            <>
              <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', gap: 10, flexWrap: 'wrap' }}>
              <div style={{ display: 'flex', gap: 8, flexWrap: 'wrap', alignItems: 'center' }}>
              <button
                onClick={() => {
                  setActiveBucketKey(null)
                }}
                  style={{
                    padding: '8px 12px',
                    borderRadius: 10,
                    border: '1px solid var(--border)',
                    background: 'transparent',
                    color: 'var(--text)',
                    fontWeight: 700,
                    cursor: 'pointer',
                  }}
                >
                  ← {t.back}
                </button>
              </div>
                <div style={{ display: 'flex', flexDirection: 'row-reverse', alignItems: 'center', gap: 8, flexWrap: 'wrap' }}>
                  {activeBucket.title} {'•'} {t.bucketItems(activeBucket.items.length)}
                </div>
              </div>

              <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(220px, 1fr))', gap: 12 }}>
                {activeBucket.items.map((group) => {
                  const selected = selectedGroupKeys.includes(group.key)
                  const totalCount = group.words.length
                  const unseenCount = group.words.filter((word) => !isWordStudied(word, masteryStreakRequired)).length
                  const studiedCount = totalCount - unseenCount
                  return (
                    <button
                      key={group.key}
                      onClick={() => toggleSelectedGroup(group.key)}
                      onDoubleClick={() => setDetailGroupKey(group.key)}
                      style={{
                        textAlign: 'left',
                        padding: '14px',
                        borderRadius: 14,
                        border: `1px solid ${selected ? '#38bdf8' : 'var(--border)'}`,
                        background: selected ? 'rgba(56,189,248,0.1)' : 'var(--surface)',
                        display: 'grid',
                        gap: 10,
                        cursor: 'pointer',
                      }}
                    >
                      <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', gap: 10 }}>
                        <div style={{ display: 'flex', alignItems: 'center', gap: 10, minWidth: 0 }}>
                          <div style={{ width: 34, height: 34, borderRadius: 10, background: 'rgba(56,189,248,0.15)', display: 'grid', placeItems: 'center', fontSize: '1rem' }}>{'📁'}</div>
                          <div style={{ minWidth: 0 }}>
                            <div style={{ fontWeight: 800, fontSize: '0.92rem', overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>{group.label}</div>
                            <div style={{ marginTop: 2, fontSize: '0.76rem', color: 'var(--text-muted)' }}>{t.words(group.words.length)}</div>
                          </div>
                        </div>
                        <div style={{ display: 'grid', justifyItems: 'end', gap: 2, fontSize: '0.7rem', color: 'var(--text-muted)', textAlign: 'right' }}>
                          <div style={{ color: '#22c55e', fontWeight: 700 }}>{t.studied} {studiedCount}/{totalCount}</div>
                          <div style={{ color: '#94a3b8', fontWeight: 700 }}>{t.unstudied} {unseenCount}/{totalCount}</div>
                        </div>
                      </div>
                      <div style={{ display: 'flex', justifyContent: 'flex-end' }}>
                        <span
                          onClick={(event) => {
                            event.stopPropagation()
                            setDetailGroupKey(group.key)
                          }}
                          onKeyDown={(event) => {
                            if (event.key === 'Enter' || event.key === ' ') {
                              event.preventDefault()
                              event.stopPropagation()
                              setDetailGroupKey(group.key)
                            }
                          }}
                          role="button"
                          tabIndex={0}
                          style={{
                            padding: '5px 9px',
                            borderRadius: 8,
                            border: '1px solid rgba(56,189,248,0.35)',
                            background: 'rgba(56,189,248,0.08)',
                            color: '#38bdf8',
                            fontSize: '0.72rem',
                            fontWeight: 700,
                          }}
                        >
                          {t.detail}
                        </span>
                      </div>
                    </button>
                  )
                })}
              </div>

            </>
          ) : (
            <>
              <div style={{ fontSize: '0.82rem', color: 'var(--text-muted)' }}>
                {t.openLargeHint}
              </div>
              {namedBuckets.length === 0 ? (
                <div style={{ padding: '14px', borderRadius: 14, border: '1px solid var(--border)', background: 'var(--surface)', color: 'var(--text-muted)', fontSize: '0.9rem' }}>
                  {t.noGroup}
                </div>
              ) : (
                <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(240px, 1fr))', gap: 12 }}>
                  {namedBuckets.map((bucket) => {
                    const icon = bucket.key.includes('heavy') ? '🔥' : bucket.key.includes('medium') ? '📚' : '🌱'
                    const bucketSelected = selectedLargeBucketKeys.includes(bucket.key)
                    return (
                      <button
                        key={bucket.key}
                        onClick={() => toggleSelectedLargeBucket(bucket.key)}
                        onDoubleClick={() => openLargeBucket(bucket.key)}
                        style={{
                          textAlign: 'left',
                          padding: '16px',
                          borderRadius: 16,
                          border: `1px solid ${bucketSelected ? '#38bdf8' : 'var(--border)'}`,
                          background: bucketSelected
                            ? 'rgba(56,189,248,0.14)'
                            : 'linear-gradient(145deg, rgba(56,189,248,0.12), rgba(34,197,94,0.06))',
                          display: 'grid',
                          gap: 8,
                          cursor: 'pointer',
                        }}
                      >
                        <div style={{ width: 40, height: 40, borderRadius: 12, background: 'rgba(15,23,42,0.16)', display: 'grid', placeItems: 'center', fontSize: '1.2rem' }}>{icon}</div>
                        <div style={{ fontSize: '1rem', fontWeight: 800 }}>{bucket.title}</div>
                        <div style={{ fontSize: '0.8rem', color: 'var(--text-muted)' }}>{bucket.subtitle}</div>
                        <div style={{ fontSize: '0.8rem', color: 'var(--text-muted)' }}>{t.bucketItems(bucket.items.length)}</div>
                      </button>
                    )
                  })}
                </div>
              )}
            </>
          )}
        </div>
        <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(260px, 1fr))', gap: 12 }}>
          <SelectedSection
            title={t.selectedManualTitle}
            accent="#38bdf8"
            items={manualSelectedNamed}
            emptyText={t.emptyManual}
            onToggle={(key) => updateManualSelection('wordGroups', key)}
          />
          <SelectedSection
            title={t.selectedAutoTitle}
            accent="#22c55e"
            items={autoSelectedNamed}
            emptyText={t.emptyAuto}
            onToggle={(key) => void updateAutoSelection('wordGroups', key)}
          />
        </div>

        <div style={{ padding: '14px 16px', borderRadius: 14, border: '1px solid var(--border)', background: 'var(--surface)', color: 'var(--text-muted)', fontSize: '0.84rem' }}>
          {t.hint}
        </div>
      </main>
      {detailGroup && (
        <div
          onClick={(e) => { if (e.target === e.currentTarget) setDetailGroupKey(null) }}
          onKeyDown={(e) => { if (e.key === 'Escape') setDetailGroupKey(null) }}
          role="dialog"
          aria-modal="true"
          tabIndex={-1}
          style={{ position: 'fixed', inset: 0, background: 'rgba(2,6,23,0.62)', display: 'grid', placeItems: 'center', zIndex: 42, padding: 16 }}
        >
          <div
            style={{ width: 'min(1160px, 96vw)', maxHeight: '90vh', overflow: 'auto', padding: 14, borderRadius: 14, border: '1px solid var(--border)', background: 'var(--surface)' }}
          >
            <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginBottom: 10, gap: 10, flexWrap: 'wrap' }}>
              <div style={{ fontWeight: 800, fontSize: '0.95rem' }}>
                {t.groupDetail} {detailGroup.label} {'•'} {t.words(detailGroup.words.length)}
              </div>
              <div style={{ display: 'flex', alignItems: 'center', gap: 8 }}>
                <span style={{ fontSize: '0.78rem', color: 'var(--text-muted)' }}>{t.rowsPerPage}</span>
                <select
                  value={detailPageSize}
                  onChange={(event) => setDetailPageSize(Number(event.target.value) as 20 | 50 | 100)}
                  style={{ padding: '5px 8px', borderRadius: 8, border: '1px solid var(--border)', background: 'var(--surface)', color: 'var(--text)' }}
                >
                  <option value={20}>20</option>
                  <option value={50}>50</option>
                  <option value={100}>100</option>
                </select>
                <button
                  onClick={() => setDetailGroupKey(null)}
                  style={{ padding: '6px 10px', borderRadius: 8, border: '1px solid var(--border)', background: 'transparent', color: 'var(--text-muted)', cursor: 'pointer', fontSize: '0.78rem' }}
                >
                  {t.closeDetail}
                </button>
              </div>
            </div>
            <div style={{ overflowX: 'auto' }}>
              <table style={{ width: '100%', minWidth: 920, borderCollapse: 'collapse', fontSize: '0.8rem' }}>
                <thead>
                  <tr style={{ borderBottom: '1px solid var(--border)', color: 'var(--text-muted)', textAlign: 'left' }}>
                    <th style={{ padding: '6px 8px' }}>{t.word}</th>
                    <th style={{ padding: '6px 8px' }}>{t.reading}</th>
                    <th style={{ padding: '6px 8px', textAlign: 'right' }}>{t.learnedCycles}</th>
                    <th style={{ padding: '6px 8px', textAlign: 'right' }}>{t.correctWrong}</th>
                    <th style={{ padding: '6px 8px', textAlign: 'right' }}>{t.status}</th>
                    <th style={{ padding: '6px 8px', textAlign: 'right' }}>{t.avgRt}</th>
                    <th style={{ padding: '6px 8px', textAlign: 'right' }}>{t.studyTime}</th>
                    <th style={{ padding: '6px 8px' }}>{t.progressTrend}</th>
                  </tr>
                </thead>
                <tbody>
                  {detailPageWords.map((word) => {
                    const reviewAttempts = getWordAttemptCount(word)
                    const attempts = getWordLearnCount(word, masteryStreakRequired)
                    const correct = word.stats.correctCount ?? 0
                    const wrong = word.stats.wrongCount ?? 0
                    const studied = attempts > 0
                    const avgRt = word.stats.avgResponseTimeMs ?? word.stats.lastResponseTimeMs ?? 0
                    const studyTimeMs = reviewAttempts * avgRt
                    const trendPoints = buildWordTrendPoints(word, 12)
                    return (
                      <tr key={word.id} style={{ borderBottom: '1px solid rgba(148,163,184,0.14)' }}>
                        <td style={{ padding: '7px 8px', fontWeight: 700 }}>{word.word}</td>
                        <td style={{ padding: '7px 8px', color: 'var(--text-muted)' }}>{word.reading || '-'}</td>
                        <td style={{ padding: '7px 8px', textAlign: 'right' }}>{attempts}</td>
                        <td style={{ padding: '7px 8px', textAlign: 'right' }}>{correct}/{wrong}</td>
                        <td style={{ padding: '7px 8px', textAlign: 'right', color: studied ? '#22c55e' : '#94a3b8', fontWeight: 700 }}>
                          {studied ? t.studied : t.unstudied}
                        </td>
                        <td style={{ padding: '7px 8px', textAlign: 'right' }}>{avgRt > 0 ? `${Math.round(avgRt)}ms` : '\u2014'}</td>
                        <td style={{ padding: '7px 8px', textAlign: 'right' }}>{studyTimeMs > 0 ? `${Math.round(studyTimeMs / 1000)}s` : '\u2014'}</td>
                        <td style={{ padding: '7px 8px' }}>
                          <button
                            onClick={() => setChartWordId(word.id)}
                            style={{ border: 'none', background: 'transparent', padding: 0, cursor: 'pointer' }}
                            title={t.openLargeChart}
                          >
                            <Sparkline points={trendPoints} />
                          </button>
                        </td>
                      </tr>
                    )
                  })}
                </tbody>
              </table>
            </div>
            <div style={{ marginTop: 10, display: 'flex', justifyContent: 'space-between', alignItems: 'center', gap: 10, flexWrap: 'wrap' }}>
              <div style={{ fontSize: '0.78rem', color: 'var(--text-muted)' }}>
                {t.pageInfo(safeDetailPage, detailTotalPages, detailWords.length)}
              </div>
              <div style={{ display: 'flex', gap: 8 }}>
                <button
                  onClick={() => setDetailPage((prev) => Math.max(1, prev - 1))}
                  disabled={safeDetailPage <= 1}
                  style={{ padding: '6px 10px', borderRadius: 8, border: '1px solid var(--border)', background: 'transparent', color: 'var(--text)', cursor: safeDetailPage <= 1 ? 'default' : 'pointer', opacity: safeDetailPage <= 1 ? 0.5 : 1 }}
                >
                  {t.prev}
                </button>
                <button
                  onClick={() => setDetailPage((prev) => Math.min(detailTotalPages, prev + 1))}
                  disabled={safeDetailPage >= detailTotalPages}
                  style={{ padding: '6px 10px', borderRadius: 8, border: '1px solid var(--border)', background: 'transparent', color: 'var(--text)', cursor: safeDetailPage >= detailTotalPages ? 'default' : 'pointer', opacity: safeDetailPage >= detailTotalPages ? 0.5 : 1 }}
                >
                  {t.next}
                </button>
              </div>
            </div>
          </div>
        </div>
      )}
      {chartWord && (
        <div
          onClick={(e) => { if (e.target === e.currentTarget) setChartWordId(null) }}
          onKeyDown={(e) => { if (e.key === 'Escape') setChartWordId(null) }}
          role="dialog"
          aria-modal="true"
          tabIndex={-1}
          style={{ position: 'fixed', inset: 0, background: 'rgba(2,6,23,0.64)', display: 'grid', placeItems: 'center', zIndex: 44, padding: 16 }}
        >
          <div
            style={{ width: 'min(980px, 96vw)', maxHeight: '90vh', overflow: 'auto', padding: 16, borderRadius: 14, border: '1px solid var(--border)', background: 'var(--surface)' }}
          >
            <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', gap: 12, marginBottom: 10 }}>
              <div style={{ fontSize: '1rem', fontWeight: 800 }}>
                {t.wordAnalytics}: {chartWord.word} {chartWord.reading ? `| ${chartWord.reading}` : ''}
              </div>
              <button
                onClick={() => setChartWordId(null)}
                style={{ padding: '6px 10px', borderRadius: 8, border: '1px solid var(--border)', background: 'transparent', color: 'var(--text-muted)', cursor: 'pointer' }}
              >
                {t.close}
              </button>
            </div>
            <div style={{ fontSize: '0.78rem', color: 'var(--text-muted)', marginBottom: 12 }}>
              {t.trendDescription}
            </div>
            {(() => {
              const points = chartPoints.length > 1 ? chartPoints : [...chartPoints, { ...chartPoints[0], index: chartPoints[0].index + 1, timestamp: Date.now() }]
              const width = 920
              const height = 220
              const padLeft = 52
              const padRight = 20
              const padTop = 18
              const padBottom = 34
              const minTs = Math.min(...points.map((point) => point.timestamp))
              const maxTs = Math.max(...points.map((point) => point.timestamp))
              const tsSpan = Math.max(1, maxTs - minTs)
              const maxRt = Math.max(1, ...points.map((point) => point.responseMs))
              const xFromTs = (ts: number) => padLeft + ((ts - minTs) / tsSpan) * (width - padLeft - padRight)
              const accPath = points.map((point, idx) => {
                const x = xFromTs(point.timestamp)
                const y = height - padBottom - (point.accuracy / 100) * (height - padTop - padBottom)
                return `${idx === 0 ? 'M' : 'L'}${x},${y}`
              }).join(' ')
              const rtPath = points.map((point, idx) => {
                const x = xFromTs(point.timestamp)
                const y = height - padBottom - (point.responseMs / maxRt) * (height - padTop - padBottom)
                return `${idx === 0 ? 'M' : 'L'}${x},${y}`
              }).join(' ')
              const attempts = getWordLearnCount(chartWord, masteryStreakRequired)
              const reviewAttempts = getWordAttemptCount(chartWord)
              const avgRt = chartWord.stats.avgResponseTimeMs ?? chartWord.stats.lastResponseTimeMs ?? 0
              const totalStudyMs = reviewAttempts * avgRt
              const correct = chartWord.stats.correctCount ?? 0
              const wrong = chartWord.stats.wrongCount ?? 0
              const timelineTicks = [0, 0.5, 1].map((ratio) => {
                const tickTs = minTs + ratio * tsSpan
                return {
                  ts: tickTs,
                  x: xFromTs(tickTs),
                  label: new Date(tickTs).toLocaleString(getDateLocale(lang), {
                    month: '2-digit',
                    day: '2-digit',
                    hour: '2-digit',
                    minute: '2-digit',
                  }),
                }
              })
              const gaps = points.slice(1).map((point, idx) => Math.max(0, point.timestamp - points[idx].timestamp))
              const avgGap = gaps.length ? gaps.reduce((sum, gap) => sum + gap, 0) / gaps.length : 0
              const maxGap = gaps.length ? Math.max(...gaps) : 0
              const minGap = gaps.length ? Math.min(...gaps) : 0
              const formatGap = (ms: number) => {
                if (!ms || ms < 1000) return t.lessThanOneSecond
                const sec = Math.round(ms / 1000)
                if (sec < 60) return `${sec}s`
                const min = Math.round(sec / 60)
                if (min < 60) return `${min}m`
                const hr = Math.round(min / 60)
                if (hr < 24) return `${hr}h`
                const day = Math.round(hr / 24)
                return `${day}d`
              }
              return (
                <>
                  <div style={{ display: 'grid', gap: 12 }}>
                    <div style={{ border: '1px solid var(--border)', borderRadius: 12, background: 'rgba(34,197,94,0.04)', overflowX: 'auto' }}>
                      <div style={{ padding: '8px 10px', fontSize: '0.8rem', fontWeight: 700, color: '#22c55e' }}>
                        {t.accuracyOverTime}
                      </div>
                      <svg viewBox={`0 0 ${width} ${height}`} width="100%" height={240} style={{ display: 'block' }}>
                        {[0, 25, 50, 75, 100].map((tick) => {
                          const y = height - padBottom - (tick / 100) * (height - padTop - padBottom)
                          return (
                            <g key={tick}>
                              <line x1={padLeft} x2={width - padRight} y1={y} y2={y} stroke="rgba(148,163,184,0.2)" />
                              <text x={4} y={y + 4} fontSize="11" fill="#94a3b8">{tick}%</text>
                            </g>
                          )
                        })}
                        <path d={accPath} fill="none" stroke="#22c55e" strokeWidth={3} />
                        {points.map((point) => {
                          const x = xFromTs(point.timestamp)
                          const y = height - padBottom - (point.accuracy / 100) * (height - padTop - padBottom)
                          return (
                            <circle key={`acc-${point.index}-${point.timestamp}`} cx={x} cy={y} r={3.5} fill={point.isCorrect ? '#22c55e' : '#ef4444'} />
                          )
                        })}
                        {timelineTicks.map((tick) => (
                          <g key={`acc-tick-${tick.x}`}>
                            <line x1={tick.x} x2={tick.x} y1={height - padBottom} y2={height - padBottom + 5} stroke="rgba(148,163,184,0.5)" />
                            <text x={tick.x} y={height - 6} fontSize="11" fill="#94a3b8" textAnchor="middle">{tick.label}</text>
                          </g>
                        ))}
                      </svg>
                    </div>
                    <div style={{ border: '1px solid var(--border)', borderRadius: 12, background: 'rgba(56,189,248,0.04)', overflowX: 'auto' }}>
                      <div style={{ padding: '8px 10px', fontSize: '0.8rem', fontWeight: 700, color: '#38bdf8' }}>
                        {t.responseTimeOverTime}
                      </div>
                      <svg viewBox={`0 0 ${width} ${height}`} width="100%" height={240} style={{ display: 'block' }}>
                        {[0, 25, 50, 75, 100].map((tick) => {
                          const y = height - padBottom - (tick / 100) * (height - padTop - padBottom)
                          return (
                            <g key={tick}>
                              <line x1={padLeft} x2={width - padRight} y1={y} y2={y} stroke="rgba(148,163,184,0.2)" />
                              <text x={2} y={y + 4} fontSize="11" fill="#94a3b8">{Math.round((tick / 100) * maxRt)}ms</text>
                            </g>
                          )
                        })}
                        <path d={rtPath} fill="none" stroke="#38bdf8" strokeWidth={3} />
                        {points.map((point) => {
                          const x = xFromTs(point.timestamp)
                          const y = height - padBottom - (point.responseMs / maxRt) * (height - padTop - padBottom)
                          return (
                            <circle key={`rt-${point.index}-${point.timestamp}`} cx={x} cy={y} r={3.5} fill={point.isCorrect ? '#22c55e' : '#ef4444'} />
                          )
                        })}
                        {timelineTicks.map((tick) => (
                          <g key={`rt-tick-${tick.x}`}>
                            <line x1={tick.x} x2={tick.x} y1={height - padBottom} y2={height - padBottom + 5} stroke="rgba(148,163,184,0.5)" />
                            <text x={tick.x} y={height - 6} fontSize="11" fill="#94a3b8" textAnchor="middle">{tick.label}</text>
                          </g>
                        ))}
                      </svg>
                    </div>
                  </div>
                  <div style={{ marginTop: 12, display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(180px, 1fr))', gap: 10 }}>
                    <div style={{ padding: '10px 12px', borderRadius: 10, border: '1px solid var(--border)', background: 'var(--surface)' }}>
                      <div style={{ fontSize: '0.72rem', color: 'var(--text-muted)' }}>{t.status}</div>
                      <div style={{ marginTop: 4, fontWeight: 800, fontSize: '1.05rem', color: attempts > 0 ? '#22c55e' : '#94a3b8' }}>
                        {attempts > 0 ? t.studied : t.unstudied}
                      </div>
                    </div>
                    <div style={{ padding: '10px 12px', borderRadius: 10, border: '1px solid var(--border)', background: 'var(--surface)' }}>
                      <div style={{ fontSize: '0.72rem', color: 'var(--text-muted)' }}>{t.totalLearnedCycles}</div>
                      <div style={{ marginTop: 4, fontWeight: 800, fontSize: '1.05rem' }}>{attempts}</div>
                    </div>
                    <div style={{ padding: '10px 12px', borderRadius: 10, border: '1px solid var(--border)', background: 'var(--surface)' }}>
                      <div style={{ fontSize: '0.72rem', color: 'var(--text-muted)' }}>{t.totalAnswerAttempts}</div>
                      <div style={{ marginTop: 4, fontWeight: 800, fontSize: '1.05rem' }}>{reviewAttempts}</div>
                    </div>
                    <div style={{ padding: '10px 12px', borderRadius: 10, border: '1px solid var(--border)', background: 'var(--surface)' }}>
                      <div style={{ fontSize: '0.72rem', color: 'var(--text-muted)' }}>{t.correctWrong}</div>
                      <div style={{ marginTop: 4, fontWeight: 800, fontSize: '1.05rem', color: '#22c55e' }}>{correct} <span style={{ color: '#94a3b8', fontWeight: 600 }}>/</span> <span style={{ color: '#ef4444' }}>{wrong}</span></div>
                    </div>
                    <div style={{ padding: '10px 12px', borderRadius: 10, border: '1px solid var(--border)', background: 'var(--surface)' }}>
                      <div style={{ fontSize: '0.72rem', color: 'var(--text-muted)' }}>{t.avgResponseTime}</div>
                      <div style={{ marginTop: 4, fontWeight: 800, fontSize: '1.05rem' }}>{avgRt > 0 ? `${Math.round(avgRt)} ms` : '\u2014'}</div>
                    </div>
                    <div style={{ padding: '10px 12px', borderRadius: 10, border: '1px solid var(--border)', background: 'var(--surface)' }}>
                      <div style={{ fontSize: '0.72rem', color: 'var(--text-muted)' }}>{t.estimatedStudyTime}</div>
                      <div style={{ marginTop: 4, fontWeight: 800, fontSize: '1.05rem' }}>{totalStudyMs > 0 ? `${Math.round(totalStudyMs / 1000)} s` : '\u2014'}</div>
                    </div>
                    <div style={{ padding: '10px 12px', borderRadius: 10, border: '1px solid var(--border)', background: 'var(--surface)' }}>
                      <div style={{ fontSize: '0.72rem', color: 'var(--text-muted)' }}>{t.lastReviewed}</div>
                      <div style={{ marginTop: 4, fontWeight: 800, fontSize: '1.05rem' }}>{chartWord.stats.lastReviewedAt ? new Date(chartWord.stats.lastReviewedAt).toLocaleString() : '\u2014'}</div>
                    </div>
                    <div style={{ padding: '10px 12px', borderRadius: 10, border: '1px solid var(--border)', background: 'var(--surface)' }}>
                      <div style={{ fontSize: '0.72rem', color: 'var(--text-muted)' }}>{t.avgGapBetweenAttempts}</div>
                      <div style={{ marginTop: 4, fontWeight: 800, fontSize: '1.05rem' }}>{gaps.length ? formatGap(avgGap) : '\u2014'}</div>
                      <div style={{ marginTop: 3, fontSize: '0.72rem', color: 'var(--text-muted)' }}>
                        {gaps.length
                          ? `${t.minLabel} ${formatGap(minGap)} • ${t.maxLabel} ${formatGap(maxGap)}`
                          : t.needAtLeastTwoAttempts}
                      </div>
                    </div>
                  </div>
                </>
              )
            })()}
          </div>
        </div>
      )}
    </div>
  )
}



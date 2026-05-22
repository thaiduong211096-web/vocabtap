import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { createRequire } from 'node:module'
import ts from 'typescript'

const require = createRequire(import.meta.url)
const root = process.cwd()
const tempRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'vocabtap-auto-quiz-test-'))
const tempShared = path.join(tempRoot, 'src', 'shared')
fs.mkdirSync(tempShared, { recursive: true })

function compileSharedModule(fileName) {
  const sourcePath = path.join(root, 'src', 'shared', fileName)
  const source = fs.readFileSync(sourcePath, 'utf8')
  const transpiled = ts.transpileModule(source, {
    compilerOptions: {
      module: ts.ModuleKind.CommonJS,
      target: ts.ScriptTarget.ES2020,
      esModuleInterop: true,
      importsNotUsedAsValues: ts.ImportsNotUsedAsValues.Remove,
    },
    fileName: sourcePath,
  }).outputText
  fs.writeFileSync(path.join(tempShared, fileName.replace(/\.ts$/, '.js')), transpiled)
}

compileSharedModule('types.ts')
compileSharedModule('rotatingScheduler.ts')
compileSharedModule('syncMilestone.ts')

const {
  DEFAULT_SETTINGS,
  defaultStats,
} = require(path.join(tempShared, 'types.js'))
const {
  applyAutoQuizAnswer,
  buildAutoQuizSession,
  countDeepCompleted,
  getAutoQuizLearningLabel,
} = require(path.join(tempShared, 'rotatingScheduler.js'))
const {
  isMilestoneChange,
  pickMilestoneSnapshot,
} = require(path.join(tempShared, 'syncMilestone.js'))

function settings(extra = {}) {
  return {
    ...DEFAULT_SETTINGS,
    questionsPerSession: 4,
    masteryRecentCount: 10,
    activeDeckId: 'default',
    autoQuizLearningMode: 'review',
    ...extra,
  }
}

function word(id, statsPatch = {}, extra = {}) {
  return {
    id,
    word: id,
    reading: '',
    definition: `${id} definition`,
    notes: '',
    context: '',
    sourceUrl: '',
    tags: {},
    deckId: 'default',
    createdAt: 1000,
    updatedAt: 1000,
    stats: {
      ...defaultStats(),
      ...statsPatch,
    },
    ...extra,
  }
}

const baseSettings = settings()
const now = 1_000_000

{
  const newWord = word('new-1')
  const first = applyAutoQuizAnswer(
    { word: newWord, role: 'newAdmission' },
    'correct',
    baseSettings,
    [newWord],
    now,
  ).word

  assert.equal(first.stats.autoLearnType, 'new')
  assert.equal(first.stats.autoLearnProgress, 1)
  assert.equal(first.stats.autoLearnTarget, 5)
  assert.equal(first.stats.schedulerPool, 'learningPool')
  assert.equal(first.stats.correctCount, 1)
  assert.equal(getAutoQuizLearningLabel(first), 'mới')
}

{
  let current = word('new-flow')
  for (let index = 0; index < 4; index += 1) {
    current = applyAutoQuizAnswer(
      { word: current, role: index === 0 ? 'newAdmission' : 'learning' },
      'correct',
      baseSettings,
      [current],
      now + index,
    ).word
  }
  assert.equal(current.stats.autoLearnType, 'new')
  assert.equal(current.stats.autoLearnProgress, 4)
  assert.equal(getAutoQuizLearningLabel(current), 'vừa học')

  const outcome = applyAutoQuizAnswer(
    { word: current, role: 'learning' },
    'correct',
    settings({ autoQuizDeepEnabled: true, autoQuizDeepLimit: 1 }),
    [current],
    now + 5,
  )
  assert.equal(outcome.word.stats.autoLearnType, undefined)
  assert.equal(outcome.word.stats.autoLearnProgress, 0)
  assert.equal(outcome.word.stats.autoLearnTarget, undefined)
  assert.equal(outcome.word.stats.schedulerPool, 'recentReviewPool')
  assert.equal(outcome.word.stats.autoDeepQuotaCounted, true)
  assert.equal(outcome.deepCompleted, true)
  assert.equal(countDeepCompleted([outcome.word], 'default'), 1)
}

{
  const learning = word('skip-word', {
    autoLearnType: 'new',
    autoLearnProgress: 2,
    autoLearnTarget: 5,
    schedulerPool: 'learningPool',
    wrongCount: 7,
  })
  const skipped = applyAutoQuizAnswer(
    { word: learning, role: 'learning' },
    'skip',
    baseSettings,
    [learning],
    now,
  ).word

  assert.equal(skipped.stats.autoLearnType, 'relearn')
  assert.equal(skipped.stats.autoLearnProgress, 0)
  assert.equal(skipped.stats.autoLearnTarget, 3)
  assert.equal(skipped.stats.schedulerPool, 'relearnPool')
  assert.equal(skipped.stats.wrongCount, 7)
  assert.equal(getAutoQuizLearningLabel(skipped), 'học lại')
}

{
  let current = word('wrong-word')
  current = applyAutoQuizAnswer(
    { word: current, role: 'newAdmission' },
    'wrong',
    baseSettings,
    [current],
    now,
  ).word
  assert.equal(current.stats.autoLearnType, 'relearn')
  assert.equal(current.stats.autoLearnProgress, 0)
  assert.equal(current.stats.autoLearnTarget, 3)
  assert.equal(current.stats.wrongCount, 1)

  for (let index = 0; index < 3; index += 1) {
    current = applyAutoQuizAnswer(
      { word: current, role: 'relearn' },
      'correct',
      baseSettings,
      [current],
      now + index + 1,
    ).word
  }

  assert.equal(current.stats.autoLearnType, undefined)
  assert.equal(current.stats.autoLearnProgress, 0)
  assert.equal(current.stats.autoLearnTarget, undefined)
  assert.equal(current.stats.schedulerPool, 'recentReviewPool')
}

{
  const onlyLearning = word('repeat-me', {
    autoLearnType: 'new',
    autoLearnProgress: 1,
    autoLearnTarget: 5,
    schedulerPool: 'learningPool',
  })
  const session = buildAutoQuizSession([onlyLearning], settings({ questionsPerSession: 4 }), now)

  assert.equal(session.length, 4)
  assert.deepEqual(session.map((item) => item.word.id), ['repeat-me', 'repeat-me', 'repeat-me', 'repeat-me'])
  assert.deepEqual(session.map((item) => item.role), ['learning', 'learning', 'learning', 'learning'])
}

{
  const oldStats = pickMilestoneSnapshot(defaultStats())
  assert.equal(isMilestoneChange({ oldStats, newStats: { ...oldStats, correctCount: 1, lastReviewedAt: now } }), false)
  assert.equal(isMilestoneChange({ oldStats, newStats: { ...oldStats, autoLearnType: 'new' } }), true)
  assert.equal(isMilestoneChange({ oldStats, newStats: { ...oldStats, autoLearnProgress: 1 } }), true)
  assert.equal(isMilestoneChange({ oldStats, newStats: { ...oldStats, autoLearnTarget: 5 } }), true)
  assert.equal(isMilestoneChange({ oldStats, newStats: { ...oldStats, autoDeepQuotaCounted: true } }), true)
  assert.equal(isMilestoneChange({ oldStats, newStats: { ...oldStats, autoLearnStartedAt: now } }), true)
}

// Phase 3c (BUG-T2): auto-quiz wrong must reset `repetitions` to 0 just
// like the manual `applyReviewOutcome` does. Before the fix, the wrong
// branch used `Math.max(0, stats.repetitions)` (a no-op clamp) which
// preserved the prior streak and made `wordsReviewed` / `isDue` drift
// between paths.
{
  const started = word('rep-reset', {
    repetitions: 5,
    correctCount: 7,
    wrongCount: 2,
    correctStreak: 5,
    consecutiveCorrect: 5,
    schedulerPool: 'recentReviewPool',
    memoryScore: 60,
    nextReviewAt: now + 86_400_000,
  })
  const after = applyAutoQuizAnswer(
    { word: started, role: 'learning' },
    'wrong',
    baseSettings,
    [started],
    now,
  ).word
  assert.equal(after.stats.repetitions, 0, 'auto-wrong must reset repetitions to 0')
  assert.equal(after.stats.correctStreak, 0, 'auto-wrong must reset correctStreak (sister field)')
  assert.equal(after.stats.consecutiveCorrect, 0, 'auto-wrong must reset consecutiveCorrect (sister field)')
  assert.equal(after.stats.wrongCount, 3, 'auto-wrong must increment wrongCount')
  assert.equal(after.stats.correctCount, 7, 'auto-wrong must not touch correctCount')
  assert.equal(after.stats.schedulerPool, 'relearnPool', 'auto-wrong on a non-new pool routes to relearnPool')
}

fs.rmSync(tempRoot, { recursive: true, force: true })
console.log('autoQuiz tests passed')

// ---------- Language & Deck ----------

export type LanguageCode = 'ja' | 'zh' | 'en' | 'vi' | 'ko' | 'fr' | 'de' | 'es' | 'it' | 'th' | 'pt' | 'ru' | 'ar';

export type PronunciationLanguage = 'auto' | 'ja-JP' | 'en-US' | 'vi-VN' | 'ko-KR' | 'zh-CN' | 'fr-FR' | 'de-DE' | 'es-ES' | 'it-IT';

export interface Deck {
  id: string;
  name: string;
  sourceLang: LanguageCode;
  targetLang: LanguageCode;
  pronunciationLang?: PronunciationLanguage;
  dictionaryPackIds: string[];
  createdAt: number;
  updatedAt: number;
}

export const DEFAULT_DECK_ID = 'default';

// ---------- Word ----------

export interface Word {
  id: string;
  word: string;
  reading: string;
  definition: string;
  notes: string;
  context: string;
  sourceUrl: string;
  tags: {
    jlpt?: string;
    partOfSpeech?: string;
    group?: string;  // nhãn nhóm import / bài học
  };
  deckId?: string;
  sourceLang?: LanguageCode;
  targetLang?: LanguageCode;
  createdAt: number;
  updatedAt?: number;
  deletedAt?: number;
  updatedByDeviceId?: string;
  syncSchemaVersion?: number;
  stats: {
    easeFactor: number;
    interval: number;
    repetitions: number;
    nextReviewAt: number;
    lastReviewedAt: number;
    correctCount: number;
    wrongCount: number;
    rawWrongCount?: number;
    overriddenWrongToCorrectCount?: number;
    rawAnswerHistory?: Array<{
      at: number;
      rawOutcome: 'correct' | 'wrong' | 'skip';
      finalOutcome: 'correct' | 'wrong' | 'skip';
      wasOverridden: boolean;
      overrideDirection?: 'wrong-to-correct' | 'correct-to-wrong';
    }>;
    recentHistory: boolean[];
    lastResponseTimeMs?: number;
    avgResponseTimeMs?: number;
    correctStreak?: number;
    memoryScore?: number;
    memoryStage?: 'learning' | 'weak' | 'stable' | 'mastered';
    schedulerPool?: 'newQueue' | 'learningPool' | 'relearnPool' | 'recentReviewPool' | 'masteredPool' | 'flaggedPool';
    schedulerVersion?: number;
    consecutiveCorrect?: number;
    learnedCycles?: number;
    progressResetAt?: number;
    recentReviewStreak?: number;
    needsNearReview?: boolean;
    nearReviewChecksRemaining?: number;
    recentReviewRtHistory?: number[];
    lastPoolTransitionAt?: number;
    isFlagged?: boolean;
    autoLearnType?: 'new' | 'relearn';
    autoLearnProgress?: number;
    autoLearnTarget?: 3 | 5;
    autoDeepQuotaCounted?: boolean;
    autoLearnStartedAt?: number;
  };
}

export interface DictEntry {
  word: string;
  reading?: string;
  definitions: string[];
  jlpt?: string;
  partOfSpeech?: string;
}

export interface QuizSelection {
  wordGroups: string[];
  kanjiGroups: string[];
}

export interface Settings {
  extensionEnabled: boolean;
  highlightEnabled: boolean;
  intervalMinutes: number;
  quizEnabled: boolean;
  tabTriggerEnabled: boolean;
  tabTriggerCooldownMin: number;
  popupCustomSoundEnabled: boolean;
  popupSoundType: 'default' | 'notification' | 'custom';
  popupCustomSoundDataUrl: string;
  popupCustomSoundName: string;
  popupSoundVolume: number;
  pronunciationVolume: number;
  pronunciationLanguage: PronunciationLanguage;
  minNewPerRound: number;
  // Phase 3: upper bound for adaptive new-word admission. When the weak
  // backlog (relearn + learning words still under graduation streak) is
  // low, the scheduler may admit up to `maxNewPerRound` new words per
  // round instead of the strict `minNewPerRound`. Defaults to 3 so the
  // change is backward-compatible with the previous "min == max == 1"
  // behaviour for users who never touched the setting.
  maxNewPerRound: number;
  questionsPerSession: number;
  freeWritingQuestionsPerSession: number;
  sessionTimeLimitMin: number;
  masteryStreakRequired: number;
  masteryRateRequired: number;
  masteryRecentCount: number;
  defaultQuizMode: 'jp-vn' | 'vn-jp' | 'mixed' | 'free-writing';
  answerInputType: 'multiple-choice' | 'text-input';
  advanceSpeed: 'fast' | 'normal' | 'slow';
  // Dictionary
  dictEnabled: boolean;           // dùng IndexedDB local dict
  language: 'vi' | 'en' | 'zh' | 'ja' | 'ko' | 'fr' | 'de' | 'es' | 'it' | 'th' | 'pt' | 'ru' | 'ar' | 'auto';
  theme: 'dark' | 'light' | 'auto';
  zoom: number;
  popupPosition: { x: number; y: number };
  popupSize: { width: number; height: number };
  autoQuizSelection: QuizSelection;
  autoQuizLearningMode: 'review' | 'learn';
  autoQuizDeepEnabled: boolean;
  autoQuizDeepLimit: number;
  autoQuizDeepCompletedNotified: boolean;
  activeDeckId: string;
  updatedAt: number;
}

export const DEFAULT_SETTINGS: Settings = {
  extensionEnabled: true,
  highlightEnabled: true,
  intervalMinutes: 3,
  quizEnabled: true,
  tabTriggerEnabled: true,
  tabTriggerCooldownMin: 1,
  popupCustomSoundEnabled: true,
  popupSoundType: 'notification',
  popupCustomSoundDataUrl: '',
  popupCustomSoundName: '',
  popupSoundVolume: 60,
  pronunciationVolume: 75,
  pronunciationLanguage: 'auto',
  minNewPerRound: 1,
  maxNewPerRound: 3,
  questionsPerSession: 4,
  freeWritingQuestionsPerSession: 1,
  sessionTimeLimitMin: 0,
  masteryStreakRequired: 3,
  masteryRateRequired: 80,
  masteryRecentCount: 10,
  defaultQuizMode: 'jp-vn',
  answerInputType: 'multiple-choice',
  advanceSpeed: 'normal',
  dictEnabled: true,
  language: 'auto',
  theme: 'auto',
  zoom: 1.0,
  popupPosition: { x: -1, y: -1 },
  popupSize: { width: 640, height: 720 },
  autoQuizSelection: { wordGroups: [], kanjiGroups: [] },
  autoQuizLearningMode: 'review',
  autoQuizDeepEnabled: false,
  autoQuizDeepLimit: 0,
  autoQuizDeepCompletedNotified: false,
  activeDeckId: DEFAULT_DECK_ID,
  updatedAt: 0,
};

export function defaultStats(): Word['stats'] {
  return {
    easeFactor: 2.5,
    interval: 0,
    repetitions: 0,
    nextReviewAt: 0,
    lastReviewedAt: 0,
    correctCount: 0,
    wrongCount: 0,
    rawWrongCount: 0,
    overriddenWrongToCorrectCount: 0,
    rawAnswerHistory: [],
    recentHistory: [],
    lastResponseTimeMs: 0,
    avgResponseTimeMs: 0,
    correctStreak: 0,
    memoryScore: 0,
    memoryStage: 'learning',
    schedulerPool: 'newQueue',
    schedulerVersion: 1,
    consecutiveCorrect: 0,
    learnedCycles: 0,
    progressResetAt: 0,
    recentReviewStreak: 0,
    needsNearReview: false,
    nearReviewChecksRemaining: 0,
    recentReviewRtHistory: [],
    lastPoolTransitionAt: 0,
    isFlagged: false,
    autoLearnType: undefined,
    autoLearnProgress: 0,
    autoLearnTarget: undefined,
    autoDeepQuotaCounted: false,
    autoLearnStartedAt: 0,
  };
}

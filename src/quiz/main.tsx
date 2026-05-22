import React from 'react'
import ReactDOM from 'react-dom/client'
import './index.css'
import { initStagewiseToolbar } from '../shared/stagewise'
import { DEFAULT_SETTINGS, defaultStats, type Word } from '../shared/types'

const previewWords: Word[] = [
  {
    id: 'preview-1',
    word: '勉強',
    reading: 'べんきょう',
    definition: 'học tập',
    notes: '',
    context: '日本語を勉強します。',
    sourceUrl: '',
    tags: { jlpt: 'N5', group: 'Preview' },
    deckId: 'default',
    sourceLang: 'ja',
    targetLang: 'vi',
    createdAt: Date.now() - 86_400_000,
    stats: { ...defaultStats(), nextReviewAt: 0 },
  },
  {
    id: 'preview-2',
    word: '時間',
    reading: 'じかん',
    definition: 'thời gian',
    notes: '',
    context: '時間があります。',
    sourceUrl: '',
    tags: { jlpt: 'N5', group: 'Preview' },
    deckId: 'default',
    sourceLang: 'ja',
    targetLang: 'vi',
    createdAt: Date.now() - 86_400_000,
    stats: { ...defaultStats(), nextReviewAt: 0 },
  },
  {
    id: 'preview-3',
    word: '友達',
    reading: 'ともだち',
    definition: 'bạn bè',
    notes: '',
    context: '友達と話します。',
    sourceUrl: '',
    tags: { jlpt: 'N5', group: 'Preview' },
    deckId: 'default',
    sourceLang: 'ja',
    targetLang: 'vi',
    createdAt: Date.now() - 86_400_000,
    stats: { ...defaultStats(), nextReviewAt: 0 },
  },
  {
    id: 'preview-4',
    word: '電車',
    reading: 'でんしゃ',
    definition: 'tàu điện',
    notes: '',
    context: '電車で行きます。',
    sourceUrl: '',
    tags: { jlpt: 'N5', group: 'Preview' },
    deckId: 'default',
    sourceLang: 'ja',
    targetLang: 'vi',
    createdAt: Date.now() - 86_400_000,
    stats: { ...defaultStats(), nextReviewAt: 0 },
  },
]

function installChromePreviewMock() {
  if (typeof window === 'undefined') return
  const previewWindow = window as Window & { chrome?: typeof chrome }
  if (previewWindow.chrome?.storage?.local && previewWindow.chrome?.storage?.session) return

  const localStore: Record<string, unknown> = {
    settings: {
      ...DEFAULT_SETTINGS,
      language: 'vi',
      theme: 'light',
      questionsPerSession: 4,
      answerInputType: 'text-input',
      defaultQuizMode: 'free-writing',
    },
    words: previewWords,
    decks: [
      {
        id: 'default',
        name: 'Japanese',
        sourceLang: 'ja',
        targetLang: 'vi',
        dictionaryPackIds: [],
        createdAt: Date.now(),
        updatedAt: Date.now(),
      },
    ],
  }
  const sessionStore: Record<string, unknown> = {
    quizRequest: {
      source: 'manual',
      sessionMode: 'review-once',
      count: 4,
    },
  }
  const listeners = new Set<(changes: Record<string, chrome.storage.StorageChange>, areaName: string) => void>()

  const makeArea = (store: Record<string, unknown>, areaName: 'local' | 'session') => ({
    async get(keys?: string | string[] | Record<string, unknown> | null) {
      if (keys == null) return { ...store }
      if (typeof keys === 'string') return { [keys]: store[keys] }
      if (Array.isArray(keys)) {
        return Object.fromEntries(keys.map((key) => [key, store[key]]))
      }
      return Object.fromEntries(Object.keys(keys).map((key) => [key, store[key] ?? keys[key]]))
    },
    async set(items: Record<string, unknown>) {
      const changes: Record<string, chrome.storage.StorageChange> = {}
      for (const [key, newValue] of Object.entries(items)) {
        changes[key] = { oldValue: store[key], newValue }
        store[key] = newValue
      }
      listeners.forEach((listener) => listener(changes, areaName))
    },
    async remove(keys: string | string[]) {
      for (const key of Array.isArray(keys) ? keys : [keys]) {
        delete store[key]
      }
    },
  })

  previewWindow.chrome = {
    ...(previewWindow.chrome ?? {}),
    storage: {
      local: makeArea(localStore, 'local'),
      session: makeArea(sessionStore, 'session'),
      onChanged: {
        addListener(listener: (changes: Record<string, chrome.storage.StorageChange>, areaName: string) => void) {
          listeners.add(listener)
        },
        removeListener(listener: (changes: Record<string, chrome.storage.StorageChange>, areaName: string) => void) {
          listeners.delete(listener)
        },
        hasListener(listener: (changes: Record<string, chrome.storage.StorageChange>, areaName: string) => void) {
          return listeners.has(listener)
        },
      },
    },
    runtime: {
      ...(previewWindow.chrome?.runtime ?? {}),
      sendMessage: async () => undefined,
      getURL: (path: string) => `/${path.replace(/^\/+/, '')}`,
    },
    windows: {
      ...(previewWindow.chrome?.windows ?? {}),
      getCurrent: async () => ({ id: 1 }),
      update: async () => undefined,
    },
  } as unknown as typeof chrome
}

installChromePreviewMock()
initStagewiseToolbar()

void import('./QuizCard').then(({ default: QuizCard }) => {
  ReactDOM.createRoot(document.getElementById('root')!).render(
    <React.StrictMode>
      <QuizCard />
    </React.StrictMode>,
  )
})
import React from 'react'
import ReactDOM from 'react-dom/client'
import './index.css'
import { initStagewiseToolbar } from '../shared/stagewise'
import { DEFAULT_SETTINGS, defaultStats, type Word } from '../shared/types'

const previewWords: Word[] = Array.from({ length: 3589 }, (_, index) => {
  const due = index < 3294
  const fresh = index >= 3294 && index < 3294 + 895
  return {
    id: `preview-${index + 1}`,
    word: ['勉強', '時間', '友達', '電車'][index % 4],
    reading: ['べんきょう', 'じかん', 'ともだち', 'でんしゃ'][index % 4],
    definition: ['học tập', 'thời gian', 'bạn bè', 'tàu điện'][index % 4],
    notes: '',
    context: '',
    sourceUrl: '',
    tags: { jlpt: 'N5' },
    deckId: 'default',
    sourceLang: 'ja',
    targetLang: 'vi',
    createdAt: Date.now() - 86_400_000,
    stats: {
      ...defaultStats(),
      repetitions: fresh ? 0 : 1,
      nextReviewAt: due ? Date.now() - 60_000 : Date.now() + 86_400_000,
    },
  }
})

function installChromePreviewMock() {
  if (typeof window === 'undefined') return
  const previewWindow = window as Window & { chrome?: typeof chrome }
  if (previewWindow.chrome?.storage?.local && previewWindow.chrome?.storage?.session) return

  const localStore: Record<string, unknown> = {
    settings: {
      ...DEFAULT_SETTINGS,
      language: 'vi',
      theme: 'light',
      extensionEnabled: true,
      highlightEnabled: true,
      quizEnabled: false,
      tabTriggerEnabled: false,
      questionsPerSession: 10,
      intervalMinutes: 5,
      answerInputType: 'multiple-choice',
      defaultQuizMode: 'jp-vn',
      updatedAt: Date.now(),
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
  const sessionStore: Record<string, unknown> = {}
  const listeners = new Set<(changes: Record<string, chrome.storage.StorageChange>, areaName: string) => void>()

  const makeArea = (store: Record<string, unknown>, areaName: 'local' | 'session') => ({
    async get(keys?: string | string[] | Record<string, unknown> | null) {
      if (keys == null) return { ...store }
      if (typeof keys === 'string') return { [keys]: store[keys] }
      if (Array.isArray(keys)) return Object.fromEntries(keys.map((key) => [key, store[key]]))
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
      for (const key of Array.isArray(keys) ? keys : [keys]) delete store[key]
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
      getManifest: () => ({ version: '1.8.2-preview' }),
    },
    windows: {
      ...(previewWindow.chrome?.windows ?? {}),
      create: async () => undefined,
      getCurrent: async () => ({ id: 1 }),
      update: async () => undefined,
    },
    tabs: {
      ...(previewWindow.chrome?.tabs ?? {}),
      create: async () => undefined,
    },
  } as unknown as typeof chrome
}

installChromePreviewMock()
initStagewiseToolbar()

void import('./Popup').then(({ default: Popup }) => {
  ReactDOM.createRoot(document.getElementById('root')!).render(
    <React.StrictMode>
      <Popup />
    </React.StrictMode>,
  )
})
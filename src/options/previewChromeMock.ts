import { DEFAULT_SETTINGS, defaultStats, type Word } from '../shared/types'

const previewRows = [
  ['花壇', 'かだん', 'vườn hoa', 'danh từ', 'N1'],
  ['芽', 'め', 'búp, mầm', 'danh từ', 'N3'],
  ['従来', 'じゅうらい', 'cho đến giờ, cho tới nay', 'phó từ', 'N1'],
  ['込めて', 'こめて', 'Dồn vào, đặt vào', 'động từ', 'N2'],
  ['試み', 'こころみ', 'việc thử', 'danh từ', 'N1'],
  ['将来', 'しょうらい', 'tương lai; mai sau', 'phó từ', 'N4'],
  ['交通', 'こうつう', 'giao thông; đi lại', 'động từ', 'N4'],
  ['経て', 'へて', 'trải qua; thông qua; qua...', 'khác', ''],
  ['発展', 'はってん', 'phát triển; mở rộng; tiế...', 'động từ', 'N3'],
  ['否定的', 'ひていてき', 'mang tính phủ định; tiê...', 'tính từ-na', ''],
  ['効き目', 'ききめ', 'hiệu quả, ảnh hưởng', 'danh từ', 'N1'],
  ['煽てる', 'おだてる', 'tâng bốc, nịnh nọt', 'động từ', 'N1'],
] as const

const previewWords: Word[] = Array.from({ length: 3589 }, (_, index) => {
  const row = previewRows[index % previewRows.length]
  const due = index < 3257
  const learned = index < 2652
  return {
    id: `options-preview-${index + 1}`,
    word: row[0],
    reading: row[1],
    definition: row[2],
    notes: '',
    context: '',
    sourceUrl: '',
    tags: { jlpt: row[4] || undefined, partOfSpeech: row[3] },
    deckId: 'default',
    sourceLang: 'ja',
    targetLang: 'vi',
    createdAt: Date.now() - (index + 1) * 60_000,
    stats: {
      ...defaultStats(),
      repetitions: learned ? (index % 14) + 1 : 0,
      correctCount: learned ? (index % 7) + 1 : 0,
      wrongCount: learned && index % 5 === 0 ? 1 : 0,
      nextReviewAt: due ? Date.now() - 60_000 : Date.now() + 86_400_000,
      lastReviewedAt: learned ? Date.now() - (index % 3) * 86_400_000 : 0,
    },
  }
})

export function installOptionsPreviewChromeMock() {
  if (typeof window === 'undefined') return
  const previewWindow = window as Window & { chrome?: typeof chrome }
  if (previewWindow.chrome?.storage?.local && previewWindow.chrome?.storage?.session && previewWindow.chrome?.storage?.onChanged) return

  const localStore: Record<string, unknown> = {
    settings: {
      ...DEFAULT_SETTINGS,
      language: 'vi',
      theme: 'light',
      extensionEnabled: true,
      highlightEnabled: true,
      quizEnabled: true,
      tabTriggerEnabled: false,
      activeDeckId: 'default',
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
      const removedKeys = Array.isArray(keys) ? keys : [keys]
      const changes: Record<string, chrome.storage.StorageChange> = {}
      for (const key of removedKeys) {
        if (key in store) {
          changes[key] = { oldValue: store[key], newValue: undefined }
          delete store[key]
        }
      }
      if (Object.keys(changes).length) listeners.forEach((listener) => listener(changes, areaName))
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
      getManifest: () => ({ version: '1.8.9-preview' }),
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

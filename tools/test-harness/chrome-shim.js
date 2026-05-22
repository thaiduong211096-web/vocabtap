// Chrome extension API shim for Playwright-driven UI tests of the built
// `dist/` bundle. Designed to be injected via `addInitScript` before any
// page script runs, so React components that read `chrome.storage.*` see a
// usable API and don't crash. Storage is in-memory and resets per page load,
// which is fine because each test seeds it via window.__seed__ helpers.

(function installChromeShim() {
  if (typeof globalThis.chrome === 'object' && globalThis.chrome.storage?.local?.get) return

  const localData = {}
  const sessionData = {}
  const listeners = []

  // Pick up any seed data injected via Playwright addInitScript so React
  // sees a populated storage on first read.
  if (globalThis.__quizzzInitialSeed__ && typeof globalThis.__quizzzInitialSeed__ === 'object') {
    try {
      const seed = globalThis.__quizzzInitialSeed__
      for (const k of Object.keys(seed)) localData[k] = JSON.parse(JSON.stringify(seed[k]))
    } catch {}
  }
  if (globalThis.__quizzzInitialSessionSeed__ && typeof globalThis.__quizzzInitialSessionSeed__ === 'object') {
    try {
      const seed = globalThis.__quizzzInitialSessionSeed__
      for (const k of Object.keys(seed)) sessionData[k] = JSON.parse(JSON.stringify(seed[k]))
    } catch {}
  }

  function deepClone(value) {
    if (value === null || typeof value !== 'object') return value
    return JSON.parse(JSON.stringify(value))
  }

  function makeArea(store, areaName) {
    return {
      get(keys, cb) {
        const promise = new Promise((resolve) => {
          if (keys === null || keys === undefined) return resolve(deepClone(store))
          if (typeof keys === 'string') return resolve({ [keys]: deepClone(store[keys]) })
          if (Array.isArray(keys)) {
            const out = {}
            for (const k of keys) out[k] = deepClone(store[k])
            return resolve(out)
          }
          if (typeof keys === 'object') {
            const out = {}
            for (const k of Object.keys(keys)) {
              out[k] = store[k] === undefined ? deepClone(keys[k]) : deepClone(store[k])
            }
            return resolve(out)
          }
          resolve({})
        })
        if (typeof cb === 'function') promise.then(cb)
        return promise
      },
      set(items, cb) {
        const changes = {}
        for (const k of Object.keys(items)) {
          const oldValue = deepClone(store[k])
          store[k] = deepClone(items[k])
          changes[k] = { oldValue, newValue: deepClone(items[k]) }
        }
        const promise = Promise.resolve()
        for (const fn of listeners) {
          try { fn(changes, areaName) } catch {}
        }
        if (typeof cb === 'function') promise.then(cb)
        return promise
      },
      remove(keys, cb) {
        const arr = Array.isArray(keys) ? keys : [keys]
        const changes = {}
        for (const k of arr) {
          changes[k] = { oldValue: deepClone(store[k]), newValue: undefined }
          delete store[k]
        }
        for (const fn of listeners) {
          try { fn(changes, areaName) } catch {}
        }
        const promise = Promise.resolve()
        if (typeof cb === 'function') promise.then(cb)
        return promise
      },
      clear(cb) {
        const changes = {}
        for (const k of Object.keys(store)) {
          changes[k] = { oldValue: deepClone(store[k]), newValue: undefined }
          delete store[k]
        }
        for (const fn of listeners) {
          try { fn(changes, areaName) } catch {}
        }
        const promise = Promise.resolve()
        if (typeof cb === 'function') promise.then(cb)
        return promise
      },
    }
  }

  const noopEvent = () => ({
    addListener() {},
    removeListener() {},
    hasListener() { return false },
  })

  const runtimeListeners = []

  globalThis.chrome = {
    storage: {
      local: makeArea(localData, 'local'),
      session: makeArea(sessionData, 'session'),
      sync: makeArea({}, 'sync'),
      onChanged: {
        addListener(fn) { listeners.push(fn) },
        removeListener(fn) {
          const idx = listeners.indexOf(fn)
          if (idx >= 0) listeners.splice(idx, 1)
        },
        hasListener(fn) { return listeners.includes(fn) },
      },
    },
    runtime: {
      id: 'shim-extension-id-aaaaaaaaaaaaaaaaaaaaa',
      lastError: null,
      getURL(p) { return '/' + (p || '').replace(/^\/+/, '') },
      sendMessage(message, cb) {
        const promise = new Promise((resolve) => {
          // Most listeners in QuizCard/Options don't actually call sendResponse,
          // so we resolve with undefined and let the test inspect side-effects.
          resolve(undefined)
        })
        if (typeof cb === 'function') promise.then(cb)
        return promise
      },
      onMessage: {
        addListener(fn) { runtimeListeners.push(fn) },
        removeListener(fn) {
          const idx = runtimeListeners.indexOf(fn)
          if (idx >= 0) runtimeListeners.splice(idx, 1)
        },
        hasListener(fn) { return runtimeListeners.includes(fn) },
      },
      onInstalled: noopEvent(),
      onStartup: noopEvent(),
      getManifest() { return { name: 'VocabTap', version: '1.3.7-test' } },
      connect() {
        return {
          name: '',
          postMessage() {},
          disconnect() {},
          onMessage: { addListener() {}, removeListener() {} },
          onDisconnect: { addListener() {}, removeListener() {} },
        }
      },
    },
    windows: {
      getCurrent() { return Promise.resolve({ id: 1, left: 0, top: 0, width: 1280, height: 800, focused: true }) },
      get() { return Promise.resolve({ id: 1, left: 0, top: 0, width: 1280, height: 800 }) },
      create() { return Promise.resolve({ id: 99 }) },
      update() { return Promise.resolve({ id: 1 }) },
      remove() { return Promise.resolve() },
      onBoundsChanged: noopEvent(),
      onRemoved: noopEvent(),
      WINDOW_ID_NONE: -1,
    },
    tabs: {
      query() { return Promise.resolve([]) },
      get() { return Promise.resolve({}) },
      create() { return Promise.resolve({}) },
      update() { return Promise.resolve({}) },
      sendMessage() { return Promise.resolve() },
    },
    alarms: {
      create() {},
      clear(_n, cb) { if (cb) cb(true); return Promise.resolve(true) },
      clearAll(cb) { if (cb) cb(true); return Promise.resolve(true) },
      get(_n, cb) { if (cb) cb(undefined); return Promise.resolve(undefined) },
      onAlarm: noopEvent(),
    },
    contextMenus: {
      create() {},
      remove() {},
      removeAll(cb) { if (cb) cb() },
      onClicked: noopEvent(),
    },
    notifications: {
      create(_id, _opts, cb) { if (cb) cb('id') },
      onClicked: noopEvent(),
      onClosed: noopEvent(),
    },
    offscreen: {
      hasDocument() { return Promise.resolve(false) },
      createDocument() { return Promise.resolve() },
      closeDocument() { return Promise.resolve() },
    },
    i18n: {
      getMessage(k) { return k },
      getUILanguage() { return 'vi-VN' },
    },
    action: {
      setIcon() {},
      setBadgeText() {},
      setBadgeBackgroundColor() {},
      setTitle() {},
      onClicked: noopEvent(),
    },
  }

  // Helper exposed for tests to seed data and dispatch messages.
  globalThis.__shim__ = {
    seed(area, obj) {
      const store = area === 'session' ? sessionData : localData
      for (const k of Object.keys(obj)) store[k] = JSON.parse(JSON.stringify(obj[k]))
    },
    snapshot(area) {
      const store = area === 'session' ? sessionData : localData
      return JSON.parse(JSON.stringify(store))
    },
    reset() {
      for (const k of Object.keys(localData)) delete localData[k]
      for (const k of Object.keys(sessionData)) delete sessionData[k]
    },
  }
})();

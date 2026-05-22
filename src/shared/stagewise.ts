let stagewiseToolbarStarted = false

export async function initStagewiseToolbar() {
  const isDev = Boolean(
    (import.meta as ImportMeta & { env?: { DEV?: boolean } }).env?.DEV,
  )

  if (!isDev || stagewiseToolbarStarted) return
  if (typeof window === 'undefined') return

  stagewiseToolbarStarted = true

  try {
    const { initToolbar } = await import('@stagewise/toolbar')
    initToolbar()
  } catch (error) {
    stagewiseToolbarStarted = false
    console.warn('[stagewise] Failed to initialize toolbar:', error)
  }
}
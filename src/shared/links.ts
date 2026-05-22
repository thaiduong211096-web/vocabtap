export const DONATE_URL = 'https://paypal.me/vocabtap'
export const CHROME_REVIEW_URL = 'https://chromewebstore.google.com/detail/vocabtap/gbpdabnnkkhleeikmjkiegemgckgbefa/reviews'
export const FIREFOX_REVIEW_URL = ''

export function hasDonateUrl(): boolean {
  return DONATE_URL.trim().length > 0
}

export function getReviewUrl(): string {
  const runtimeUrl = chrome.runtime.getURL('')
  const isFirefox = runtimeUrl.startsWith('moz-extension://')
  return isFirefox ? FIREFOX_REVIEW_URL : CHROME_REVIEW_URL
}

export function hasReviewUrl(): boolean {
  return getReviewUrl().trim().length > 0
}

export function openExternalUrl(url: string): void {
  const target = url.trim()
  if (!target) return
  void chrome.tabs.create({ url: target })
}

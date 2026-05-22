import { auth, isConfigured } from './firebase'
import type { LanguageCode } from './types'

export const TRANSLATION_PROXY_URL = 'https://translatefallback-uabu4365ja-uc.a.run.app'

export type TranslationSource = 'google' | 'cache'

export interface TranslationFallbackResult {
  translatedText: string
  romanization?: string
  source: TranslationSource
}

interface TranslationProxyResponse {
  translatedText?: unknown
  romanization?: unknown
  source?: unknown
  error?: unknown
}

function normalizeLookupText(text: string): string {
  return text.normalize('NFKC').trim()
}

export function canUseTranslationFallback(text: string): boolean {
  const normalized = normalizeLookupText(text)
  return normalized.length > 0 && normalized.length <= 50
}

export async function translateWithFallbackProxy(input: {
  text: string
  sourceLang: LanguageCode
  targetLang: LanguageCode
}): Promise<TranslationFallbackResult | null> {
  const endpoint = TRANSLATION_PROXY_URL.trim()
  const text = normalizeLookupText(input.text)
  if (!endpoint) {
    console.warn('Translation fallback disabled: missing proxy URL')
    return null
  }
  if (!canUseTranslationFallback(text)) {
    console.warn('Translation fallback skipped: invalid text length', text.length)
    return null
  }
  if (!isConfigured) {
    console.warn('Translation fallback disabled: Firebase is not configured')
    return null
  }
  if (!auth.currentUser) {
    console.warn('Translation fallback skipped: user is not signed in')
    return null
  }

  const token = await auth.currentUser.getIdToken().catch(() => null)
  if (!token) return null

  try {
    const response = await fetch(endpoint, {
      method: 'POST',
      headers: {
        'Authorization': `Bearer ${token}`,
        'Content-Type': 'application/json',
      },
      body: JSON.stringify({
        text,
        sourceLang: input.sourceLang,
        targetLang: input.targetLang,
      }),
    })
    if (!response.ok) {
      const errorText = await response.text().catch(() => '')
      console.warn('Translation fallback request failed', response.status, errorText)
      return null
    }

    const data = await response.json() as TranslationProxyResponse
    const translatedText = typeof data.translatedText === 'string' ? data.translatedText.trim() : ''
    if (!translatedText) return null

    return {
      translatedText,
      romanization: typeof data.romanization === 'string' ? data.romanization.trim() : undefined,
      source: data.source === 'cache' ? 'cache' : 'google',
    }
  } catch (err) {
    console.warn('Translation fallback unavailable', err)
    return null
  }
}

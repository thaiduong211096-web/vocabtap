import type { LanguageCode, PronunciationLanguage } from './types'

export type SpeechTargetLang = Exclude<PronunciationLanguage, 'auto'>

const SOURCE_TO_PRONUNCIATION: Partial<Record<LanguageCode, SpeechTargetLang>> = {
  ja: 'ja-JP', zh: 'zh-CN', en: 'en-US', vi: 'vi-VN', ko: 'ko-KR',
  fr: 'fr-FR', de: 'de-DE', es: 'es-ES', it: 'it-IT',
}

export function sourceLangToPronunciation(sourceLang: LanguageCode): SpeechTargetLang {
  return SOURCE_TO_PRONUNCIATION[sourceLang] ?? 'ja-JP'
}

export interface SpeakTextOptions {
  volumePercent?: number
  rate?: number
  lang?: PronunciationLanguage
  sourceLangHint?: LanguageCode
  cancelPrevious?: boolean
  timeoutMs?: number
}

function clamp(value: number, min: number, max: number): number {
  return Math.min(max, Math.max(min, value))
}

function normalizeLocale(value: string | undefined | null): string {
  return (value ?? '').trim().toLowerCase()
}

export function resolveSpeechLanguage(text: string, sourceLangHint?: LanguageCode): SpeechTargetLang {
  const source = text.trim()
  if (!source) return sourceLangHint ? sourceLangToPronunciation(sourceLangHint) : 'ja-JP'

  // Korean Hangul
  if (/[\uac00-\ud7af\u1100-\u11ff]/.test(source)) return 'ko-KR'

  // Has hiragana/katakana → definitely Japanese
  if (/[\u3040-\u30ff]/.test(source)) return 'ja-JP'

  // CJK characters without kana → use sourceLangHint to decide
  if (/[\u4e00-\u9fff\u3400-\u4dbf]/.test(source)) {
    if (sourceLangHint === 'zh') return 'zh-CN'
    if (sourceLangHint === 'ja') return 'ja-JP'
    return sourceLangHint ? sourceLangToPronunciation(sourceLangHint) : 'ja-JP'
  }

  if (/[ăâđêôơưàáảãạằắẳẵặầấẩẫậèéẻẽẹềếểễệìíỉĩịòóỏõọồốổỗộờớởỡợùúủũụừứửữựỳýỷỹỵ]/i.test(source)) {
    return 'vi-VN'
  }

  if (/[a-z]/i.test(source)) {
    return 'en-US'
  }

  return sourceLangHint ? sourceLangToPronunciation(sourceLangHint) : 'ja-JP'
}

export function selectBestVoice(
  targetLang: SpeechTargetLang,
  voices: SpeechSynthesisVoice[],
): SpeechSynthesisVoice | null {
  if (voices.length === 0) return null

  const normalizedTarget = normalizeLocale(targetLang)
  const targetBase = normalizedTarget.split('-')[0]

  const exact = voices.find((voice) => normalizeLocale(voice.lang) === normalizedTarget)
  if (exact) return exact

  const sameBase = voices.find((voice) => normalizeLocale(voice.lang).startsWith(`${targetBase}-`))
  if (sameBase) return sameBase

  const defaultVoice = voices.find((voice) => voice.default)
  if (defaultVoice) return defaultVoice

  return voices[0] ?? null
}

async function waitForVoices(timeoutMs: number): Promise<SpeechSynthesisVoice[]> {
  const synth = window.speechSynthesis
  const voices = synth.getVoices()
  if (voices.length > 0) return voices

  return await new Promise<SpeechSynthesisVoice[]>((resolve) => {
    let finished = false
    let timeoutId: number | null = null

    const finish = () => {
      if (finished) return
      finished = true
      if (timeoutId !== null) window.clearTimeout(timeoutId)
      synth.removeEventListener('voiceschanged', onVoicesChanged)
      resolve(synth.getVoices())
    }

    const onVoicesChanged = () => finish()
    synth.addEventListener('voiceschanged', onVoicesChanged)
    timeoutId = window.setTimeout(finish, timeoutMs)
  })
}

export async function speakText(text: string, options: SpeakTextOptions = {}): Promise<void> {
  if (typeof window === 'undefined' || !('speechSynthesis' in window) || !text.trim()) return

  const volumePercent = options.volumePercent ?? 100
  const normalized = clamp(volumePercent, 0, 100) / 100
  if (normalized <= 0) return

  const targetLang = options.lang && options.lang !== 'auto' ? options.lang : resolveSpeechLanguage(text, options.sourceLangHint)
  const voices = await waitForVoices(1000)
  const voice = selectBestVoice(targetLang, voices)

  await new Promise<void>((resolve) => {
    const utterance = new SpeechSynthesisUtterance(text)
    utterance.lang = targetLang
    utterance.rate = options.rate ?? 0.9
    utterance.volume = normalized
    if (voice) utterance.voice = voice

    let finished = false
    let timeoutId: number | null = null

    const finish = () => {
      if (finished) return
      finished = true
      if (timeoutId !== null) window.clearTimeout(timeoutId)
      resolve()
    }

    utterance.onend = finish
    utterance.onerror = finish

    if (options.cancelPrevious !== false) {
      window.speechSynthesis.cancel()
    }
    window.speechSynthesis.speak(utterance)
    timeoutId = window.setTimeout(finish, options.timeoutMs ?? 5000)
  })
}

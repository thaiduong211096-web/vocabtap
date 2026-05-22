import type { Settings, LanguageCode } from './types'

export type AppLang = 'vi' | 'en' | 'zh' | 'ja' | 'ko' | 'fr' | 'de' | 'es' | 'it' | 'th' | 'pt' | 'ru' | 'ar'

export const APP_LANGS: AppLang[] = ['vi', 'en', 'zh', 'ja', 'ko', 'fr', 'de', 'es', 'it', 'th', 'pt', 'ru', 'ar']

const VI_LANG_NAMES: Record<LanguageCode, string> = {
  ja: 'Tiếng Nhật', zh: 'Tiếng Trung', en: 'Tiếng Anh', vi: 'Tiếng Việt',
  ko: 'Tiếng Hàn', fr: 'Tiếng Pháp', de: 'Tiếng Đức', es: 'Tiếng TBN',
  it: 'Tiếng Ý', th: 'Tiếng Thái', pt: 'Tiếng BĐN', ru: 'Tiếng Nga', ar: 'Tiếng Ả Rập',
}

const EN_LANG_NAMES: Record<LanguageCode, string> = {
  ja: 'Japanese', zh: 'Chinese', en: 'English', vi: 'Vietnamese',
  ko: 'Korean', fr: 'French', de: 'German', es: 'Spanish',
  it: 'Italian', th: 'Thai', pt: 'Portuguese', ru: 'Russian', ar: 'Arabic',
}

const ZH_LANG_NAMES: Record<LanguageCode, string> = {
  ja: '日语', zh: '中文', en: '英语', vi: '越南语',
  ko: '韩语', fr: '法语', de: '德语', es: '西班牙语',
  it: '意大利语', th: '泰语', pt: '葡萄牙语', ru: '俄语', ar: '阿拉伯语',
}

const JA_LANG_NAMES: Record<LanguageCode, string> = {
  ja: '日本語', zh: '中国語', en: '英語', vi: 'ベトナム語',
  ko: '韓国語', fr: 'フランス語', de: 'ドイツ語', es: 'スペイン語',
  it: 'イタリア語', th: 'タイ語', pt: 'ポルトガル語', ru: 'ロシア語', ar: 'アラビア語',
}

const KO_LANG_NAMES: Record<LanguageCode, string> = {
  ja: '일본어', zh: '중국어', en: '영어', vi: '베트남어',
  ko: '한국어', fr: '프랑스어', de: '독일어', es: '스페인어',
  it: '이탈리아어', th: '태국어', pt: '포르투갈어', ru: '러시아어', ar: '아랍어',
}

export const LANGUAGE_NAMES: Record<AppLang, Record<LanguageCode, string>> = {
  vi: VI_LANG_NAMES,
  en: EN_LANG_NAMES,
  zh: ZH_LANG_NAMES,
  ja: JA_LANG_NAMES,
  ko: KO_LANG_NAMES,
  fr: EN_LANG_NAMES,
  de: EN_LANG_NAMES,
  es: EN_LANG_NAMES,
  it: EN_LANG_NAMES,
  th: EN_LANG_NAMES,
  pt: EN_LANG_NAMES,
  ru: EN_LANG_NAMES,
  ar: EN_LANG_NAMES,
}

export function getLanguageName(code: LanguageCode, lang: AppLang): string {
  return LANGUAGE_NAMES[lang][code] ?? code
}

export const POS_VALUES = [
  'danh từ',
  'động từ',
  'tính từ',
  'tính từ-na',
  'phó từ',
  'trạng từ',
  'trợ từ',
  'liên từ',
  'thán từ',
  'tiếp đầu ngữ',
] as const

const POS_STYLES: Record<string, { bg: string; color: string }> = {
  'danh từ': { bg: '#0d47a1', color: '#bbdefb' },
  'động từ': { bg: '#1b5e20', color: '#c8e6c9' },
  'tính từ': { bg: '#7e5600', color: '#fff9c4' },
  'tính từ-na': { bg: '#6d4c00', color: '#ffe0b2' },
  'phó từ': { bg: '#880e4f', color: '#fce4ec' },
  'trạng từ': { bg: '#4a148c', color: '#e1bee7' },
  'trợ từ': { bg: '#37474f', color: '#eceff1' },
  'liên từ': { bg: '#1a237e', color: '#c5cae9' },
  'thán từ': { bg: '#4e342e', color: '#efebe9' },
  'tiếp đầu ngữ': { bg: '#2e7d32', color: '#dcedc8' },
}

const VI_POS: Record<(typeof POS_VALUES)[number], string> = {
  'danh từ': 'danh từ',
  'động từ': 'động từ',
  'tính từ': 'tính từ',
  'tính từ-na': 'tính từ-na',
  'phó từ': 'phó từ',
  'trạng từ': 'trạng từ',
  'trợ từ': 'trợ từ',
  'liên từ': 'liên từ',
  'thán từ': 'thán từ',
  'tiếp đầu ngữ': 'tiếp đầu ngữ',
}

const EN_POS: Record<(typeof POS_VALUES)[number], string> = {
  'danh từ': 'noun',
  'động từ': 'verb',
  'tính từ': 'i-adjective',
  'tính từ-na': 'na-adjective',
  'phó từ': 'adverb',
  'trạng từ': 'adverbial',
  'trợ từ': 'particle',
  'liên từ': 'conjunction',
  'thán từ': 'interjection',
  'tiếp đầu ngữ': 'prefix',
}

const ZH_POS: Record<(typeof POS_VALUES)[number], string> = {
  'danh từ': '名词',
  'động từ': '动词',
  'tính từ': 'い形容词',
  'tính từ-na': 'な形容词',
  'phó từ': '副词',
  'trạng từ': '副词性',
  'trợ từ': '助词',
  'liên từ': '连词',
  'thán từ': '感叹词',
  'tiếp đầu ngữ': '前缀',
}

const JA_POS: Record<(typeof POS_VALUES)[number], string> = {
  'danh từ': '名詞',
  'động từ': '動詞',
  'tính từ': 'い形容詞',
  'tính từ-na': 'な形容詞',
  'phó từ': '副詞',
  'trạng từ': '副詞的',
  'trợ từ': '助詞',
  'liên từ': '接続詞',
  'thán từ': '感動詞',
  'tiếp đầu ngữ': '接頭辞',
}

const KO_POS: Record<(typeof POS_VALUES)[number], string> = {
  'danh từ': '명사',
  'động từ': '동사',
  'tính từ': 'い형용사',
  'tính từ-na': 'な형용사',
  'phó từ': '부사',
  'trạng từ': '부사적',
  'trợ từ': '조사',
  'liên từ': '접속사',
  'thán từ': '감탄사',
  'tiếp đầu ngữ': '접두사',
}

const POS_LABELS: Record<AppLang, Record<(typeof POS_VALUES)[number], string>> = {
  vi: VI_POS,
  en: EN_POS,
  zh: ZH_POS,
  ja: JA_POS,
  ko: KO_POS,
  fr: EN_POS,
  de: EN_POS,
  es: EN_POS,
  it: EN_POS,
  th: EN_POS,
  pt: EN_POS,
  ru: EN_POS,
  ar: EN_POS,
}

export function resolveAppLanguage(
  settingsOrLanguage?: Pick<Settings, 'language'> | Settings['language'] | null,
): AppLang {
  const language = typeof settingsOrLanguage === 'string'
    ? settingsOrLanguage
    : settingsOrLanguage?.language
  if (language && language !== 'auto' && (APP_LANGS as string[]).includes(language)) {
    return language as AppLang
  }
  const navLang = navigator.language.toLowerCase().split('-')[0]
  if ((APP_LANGS as string[]).includes(navLang)) return navLang as AppLang
  return navLang === 'en' ? 'en' : 'vi'
}

export function setDocumentLanguage(lang: AppLang): void {
  document.documentElement.lang = lang
}

const OTHER_LABELS: Record<AppLang, string> = {
  vi: 'Khác', en: 'Other', ja: 'その他', ko: '기타', zh: '其他',
  fr: 'Autre', de: 'Sonstige', es: 'Otro', it: 'Altro',
  th: 'อื่นๆ', pt: 'Outro', ru: 'Другое', ar: 'أخرى',
}

export function getJlptDisplayLabel(level: string | undefined | null, lang: AppLang): string {
  const safe = level?.trim() || 'Khác'
  if (safe === 'Khác') return OTHER_LABELS[lang] ?? OTHER_LABELS.en
  return safe
}

export function getPosLabel(value: string | undefined | null, lang: AppLang): string {
  if (!value) return ''
  const normalized = value.trim()
  if (normalized === 'tính từ-i') return lang === 'en' ? 'i-adjective' : 'tính từ-i'
  return POS_LABELS[lang][normalized as (typeof POS_VALUES)[number]] ?? normalized
}

export function getPosStyle(value?: string | null): { bg: string; color: string } {
  return POS_STYLES[value ?? ''] ?? { bg: '#37474f', color: '#eceff1' }
}

export function getPosOptions(lang: AppLang) {
  return POS_VALUES.map((value) => ({
    value,
    label: getPosLabel(value, lang),
  }))
}

export function formatFullDate(ts: number, lang: AppLang): string {
  if (!ts) return '—'
  const d = new Date(ts)
  return lang === 'en'
    ? `${d.getMonth() + 1}/${d.getDate()}/${d.getFullYear()}`
    : `${d.getDate()}/${d.getMonth() + 1}/${d.getFullYear()}`
}

const TODAY_LABELS: Record<AppLang, string> = {
  vi: 'Hôm nay', en: 'Today', ja: '今日', ko: '오늘', zh: '今天',
  fr: "Aujourd'hui", de: 'Heute', es: 'Hoy', it: 'Oggi',
  th: 'วันนี้', pt: 'Hoje', ru: 'Сегодня', ar: 'اليوم',
}

export function formatShortDate(ts: number, lang: AppLang): string {
  if (!ts) return '—'
  if (ts <= Date.now()) return TODAY_LABELS[lang] ?? TODAY_LABELS.en
  const d = new Date(ts)
  return lang === 'en' ? `${d.getMonth() + 1}/${d.getDate()}` : `${d.getDate()}/${d.getMonth() + 1}`
}

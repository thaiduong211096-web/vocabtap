import type { AppLang } from '../i18n'
import vi from './vi'
import en from './en'
import zh from './zh'
import ja from './ja'
import ko from './ko'
import fr from './fr'
import de from './de'
import es from './es'
import it from './it'
import th from './th'
import pt from './pt'
import ru from './ru'
import ar from './ar'

export type { Translations } from './vi'

const locales: Record<AppLang, typeof vi> = {
  vi, en, zh, ja, ko, fr, de, es, it, th, pt, ru, ar,
}

export function getT(lang: AppLang) {
  return locales[lang] ?? locales.en
}

import i18n from "i18next"
import creditHistory from "./credit-history.json"
import goal from "./goal.json"
import schedule from "./schedule.json"
import steer from "./steer.json"
import { initReactI18next } from "react-i18next"

import { ar } from "@/i18n/locales/ar"
import { deDE } from "@/i18n/locales/de-DE"
import { enUS } from "@/i18n/locales/en-US"
import { es419 } from "@/i18n/locales/es-419"
import { frFR } from "@/i18n/locales/fr-FR"
import { jaJP } from "@/i18n/locales/ja-JP"
import { koKR } from "@/i18n/locales/ko-KR"
import { ruRU } from "@/i18n/locales/ru-RU"
import { zhCN } from "@/i18n/locales/zh-CN"
import { zhTW } from "@/i18n/locales/zh-TW"
import {
  DEFAULT_LANGUAGE,
  detectBrowserLanguage,
  getLanguageDirection,
  isSupportedLanguage,
  LANGUAGE_STORAGE_KEY,
  matchSupportedLanguage,
  SUPPORTED_LANGUAGES,
  type SupportedLanguage,
} from "@/i18n/language"

export {
  DEFAULT_LANGUAGE,
  detectBrowserLanguage,
  getLanguageDirection,
  isSupportedLanguage,
  LANGUAGE_OPTIONS,
  LANGUAGE_STORAGE_KEY,
  matchSupportedLanguage,
  type SupportedLanguage,
} from "@/i18n/language"

function readStoredLanguage(): SupportedLanguage | null {
  try {
    const storedLanguage = localStorage.getItem(LANGUAGE_STORAGE_KEY)
    return isSupportedLanguage(storedLanguage) ? storedLanguage : null
  } catch {
    return null
  }
}

function storeLanguage(language: SupportedLanguage) {
  try {
    localStorage.setItem(LANGUAGE_STORAGE_KEY, language)
  } catch {
    // The language can still change when storage is unavailable.
  }
}

function consumeEntryLanguage(): SupportedLanguage | null {
  const url = new URL(window.location.href)
  const languages = url.searchParams.getAll("lang")
  const language = languages[0] ?? null
  if (languages.length !== 1 || !isSupportedLanguage(language)) return null

  // Persist before the router starts; consume the override so reloads honor manual choices.
  storeLanguage(language)
  url.searchParams.delete("lang")
  window.history.replaceState(window.history.state, "", url)
  return language
}

const browserLanguages =
  navigator.languages.length > 0 ? navigator.languages : [navigator.language]
const initialLanguage =
  consumeEntryLanguage() ??
  readStoredLanguage() ??
  detectBrowserLanguage(browserLanguages)

void i18n.use(initReactI18next).init({
  resources: {
    "en-US": { translation: enUS, creditHistory: creditHistory["en-US"], goal: goal["en-US"], steer: steer["en-US"], schedule: schedule["en-US"] },
    "zh-CN": { translation: zhCN, creditHistory: creditHistory["zh-CN"], goal: goal["zh-CN"], steer: steer["zh-CN"], schedule: schedule["zh-CN"] },
    "ja-JP": { translation: jaJP, creditHistory: creditHistory["ja-JP"], goal: goal["ja-JP"], steer: steer["ja-JP"], schedule: schedule["ja-JP"] },
    "zh-TW": { translation: zhTW, creditHistory: creditHistory["zh-TW"], goal: goal["zh-TW"], steer: steer["zh-TW"], schedule: schedule["zh-TW"] },
    "ko-KR": { translation: koKR, creditHistory: creditHistory["ko-KR"], goal: goal["ko-KR"], steer: steer["ko-KR"], schedule: schedule["ko-KR"] },
    "es-419": { translation: es419, creditHistory: creditHistory["es-419"], goal: goal["es-419"], steer: steer["es-419"], schedule: schedule["es-419"] },
    "fr-FR": { translation: frFR, creditHistory: creditHistory["fr-FR"], goal: goal["fr-FR"], steer: steer["fr-FR"], schedule: schedule["fr-FR"] },
    "de-DE": { translation: deDE, creditHistory: creditHistory["de-DE"], goal: goal["de-DE"], steer: steer["de-DE"], schedule: schedule["de-DE"] },
    "ru-RU": { translation: ruRU, creditHistory: creditHistory["ru-RU"], goal: goal["ru-RU"], steer: steer["ru-RU"], schedule: schedule["ru-RU"] },
    ar: { translation: ar, creditHistory: creditHistory["ar"], goal: goal["ar"], steer: steer["ar"], schedule: schedule["ar"] },
  },
  lng: initialLanguage,
  fallbackLng: DEFAULT_LANGUAGE,
  supportedLngs: SUPPORTED_LANGUAGES,
  load: "currentOnly",
  interpolation: {
    escapeValue: false,
  },
})

function applyDocumentLanguage(language: string) {
  const resolvedLanguage = matchSupportedLanguage(language) ?? DEFAULT_LANGUAGE

  document.documentElement.lang = resolvedLanguage
  document.documentElement.dir = getLanguageDirection(resolvedLanguage)
}

applyDocumentLanguage(initialLanguage)
i18n.on("languageChanged", applyDocumentLanguage)

export async function changeLanguage(language: SupportedLanguage) {
  storeLanguage(language)
  await i18n.changeLanguage(language)
}

export default i18n

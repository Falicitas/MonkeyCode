import type { SupportedLanguage } from "../i18n/language.ts"
import type { DeviceSchedules, SchedulePlan } from "./device-schedules.ts"

export type SchedulePreset = Pick<SchedulePlan, "name" | "prompt" | "rule" | "clock" | "attachments">

const recommendations = [
  { key: "brief", rule: "daily", clock: "08:00" },
  { key: "onboarding", rule: "weekdays", clock: "07:00" },
  { key: "weeklyReport", rule: "5", clock: "17:00" },
] as const

const samples = ["checklist", "accounts", "training"] as const
const legacyNames = {
  zh: { checklist: "入职首日清单.md", accounts: "账号开通指南.md", training: "首周培训安排.csv" },
  en: { checklist: "First-day checklist.md", accounts: "Account setup guide.md", training: "First-week training.csv" },
}

// 草稿可能跨语言或重连保留，按引用本身核对当前执行端的名称，不能按新界面语言重建附件。
export function onboardingSampleName(uri: string, files: ReadonlyMap<string, string>) {
  const match = /^schedule-sample:([a-zA-Z0-9-]+)\/([a-z]+)$/.exec(uri)
  if (!match) return
  const [, folder, id] = match
  const key = samples.find(item => item === id)
  if (!key) return
  return files.get(folder + "/" + key) ?? (folder === "zh" || folder === "en" ? legacyNames[folder][key] : undefined)
}

function onboardingAttachments(language: SupportedLanguage, files: ReadonlyMap<string, string>) {
  // 设备校验文件名和引用必须配套。未提供完整本地化清单时整组回退，不能混用语言。
  const fallback = language.startsWith("zh") ? "zh" : "en"
  const requested = language === "zh-CN" || language === "en-US" ? fallback : language
  const folder = samples.every(key => files.has(requested + "/" + key)) ? requested : fallback
  return samples.map(key => {
    const path = folder + "/" + key
    return { name: files.get(path) ?? legacyNames[fallback][key], uri: "schedule-sample:" + path }
  })
}

export function scheduleStarters(
  options: DeviceSchedules["options"], language: SupportedLanguage, t: (key: string, options?: { day: string }) => string,
) {
  const files = options.onboardingSampleFiles
  const time = new Intl.DateTimeFormat(language, { timeStyle: "short", timeZone: "UTC" })
  const weekday = new Intl.DateTimeFormat(language, { weekday: language.startsWith("zh") ? "narrow" : "long", timeZone: "UTC" })
  return recommendations.map(({ key, rule, clock }) => {
    const title = "starters." + key
    const preset: SchedulePreset = { name: t(title + ".name"), prompt: t(title + ".prompt"), rule, clock }
    if (key === "onboarding" && files) preset.attachments = onboardingAttachments(language, files)
    // 这是排期中的当地时刻，展示时不换算到浏览器时区。2024-01-07 是星期日。
    const repeat = rule === "daily" || rule === "weekdays" ? t(rule)
      : t("weekly", { day: weekday.format(Date.UTC(2024, 0, 7 + Number(rule))) })
    const timing = repeat + " · " + time.format(Date.parse("2000-01-01T" + clock + ":00Z"))
    return { key, preset, timing, unavailable: key === "onboarding" && !files }
  })
}

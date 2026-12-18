import { getLanguageDirection, matchSupportedLanguage } from "../i18n/language.ts"

export function decimalDigits(value: string) {
  return value.replace(/[\u061c\u200e\u200f]/g, "")
    .replace(/[０-９٠-٩۰-۹]/g, digit => String(digit.charCodeAt(0) & 15))
}

function clockDigits(value: string) {
  return decimalDigits(value.normalize("NFKC"))
}

export function intervalAmount(rule: string) {
  const match = /^interval:([1-9]\d{0,3})[mh]$/.exec(rule)
  return match ? Number(match[1]) : undefined
}

// 无效输入保留在草稿中，不能截成另一个有效间隔。只有显示值使用本地数字。
export function intervalField(rule: string, language: string) {
  if (!rule.startsWith("interval:")) return
  const unit = rule.endsWith("h") ? "h" : "m"
  const amount = rule.slice(9, rule.endsWith(unit) ? -1 : undefined)
  const value = intervalAmount(rule)
  return {
    value, unit, text: value?.toLocaleString(language, { useGrouping: false }) ?? amount,
    edit: (text: string) => "interval:" + decimalDigits(text) + unit,
    changeUnit: (next: "m" | "h") => "interval:" + amount + next,
    step(key: string) {
      if (key !== "ArrowUp" && key !== "ArrowDown") return
      const next = value === undefined ? 1 : value + (key === "ArrowUp" ? 1 : -1)
      return "interval:" + Math.max(1, Math.min(9999, next)) + unit
    },
  }
}

export function twoDigits(value: number) {
  return String(value).padStart(2, "0")
}

// 旧设备可能只给出半个钟面。保留能识别的分段，缺失值不能显示成午夜或传给数字滚轮。
export function clockParts(clock: string) {
  const parts = clock.split(":")
  const hour = parts.length === 2 && /^([01]\d|2[0-3])$/.test(parts[0]) ? parts[0] : ""
  const minute = parts.length === 2 && /^[0-5]\d$/.test(parts[1]) ? parts[1] : ""
  return { hour, minute, valid: !!hour && !!minute }
}

export function clockFormat(language: string) {
  const numbers = new Intl.NumberFormat(language)
  const unit = (name: string) => new Intl.NumberFormat(language, { style: "unit", unit: name, unitDisplay: "long" })
  return {
    digits: Array.from({ length: 10 }, (_, n) => numbers.format(n)),
    hours: unit("hour"), minutes: unit("minute"),
  }
}

export function pastedClock(text: string) {
  const match = /^(\d{1,2}):?(\d{2})$/.exec(clockDigits(text).trim())
  if (!match || Number(match[1]) > 23 || Number(match[2]) > 59) return
  return twoDigits(Number(match[1])) + ":" + match[2]
}

export function clockEntry(raw: string, max: number) {
  const digits = clockDigits(raw)
  const value = Number(digits)
  if (!/^\d{0,2}$/.test(digits) || value > max) return
  return { value, complete: digits.length === 2 || value * 10 > max }
}

export type Validity = { start: string; end: string; editing: "start" | "end" }

// 调整过期安排时只移动焦点。单日任务仍从起点整体平移，不会误扩为每天执行。
export function validityFocus(start: string, end: string, singleDay: boolean, adjustFrom?: string) {
  const range: Validity = { start, end, editing: adjustFrom && !singleDay && start !== end ? "end" : "start" }
  const target = range[range.editing] || start
  return { range, cursor: adjustFrom && target < adjustFrom ? adjustFrom : target }
}

// 计划日期是设备日历上的日期，不是浏览器当地零点；运算全程使用同一 UTC 日历。
export function shiftMonth(day: string, offset: number) {
  const month = new Date(day.slice(0, 7) + "-01T00:00:00Z")
  month.setUTCMonth(month.getUTCMonth() + offset)
  if (month.getUTCFullYear() < 1 || month.getUTCFullYear() > 9999) return
  return month.toISOString().slice(0, 10)
}

export function shiftDay(day: string, offset: number) {
  const date = new Date(day + "T00:00:00Z")
  date.setUTCDate(date.getUTCDate() + offset)
  if (date.getUTCFullYear() < 1 || date.getUTCFullYear() > 9999) return ""
  return date.toISOString().slice(0, 10)
}

// 只改变月历的列顺序，周视图查询仍以周一为起点。
function weekOffset(day: string, language: string) {
  const lang = matchSupportedLanguage(language) ?? language
  const firstDay = lang === "ar" ? 6 : ["en-US", "zh-TW", "ja-JP", "ko-KR"].includes(lang) ? 0 : 1
  return (new Date(day + "T00:00:00Z").getUTCDay() - firstDay + 7) % 7
}

export function monthGrid(first: string, language = "zh-CN") {
  const offset = weekOffset(first, language)
  return Array.from({ length: 42 }, (_, i) => shiftDay(first, i - offset))
}

export function validityFormat(language: string) {
  const date = (options: Intl.DateTimeFormatOptions) => {
    const format = new Intl.DateTimeFormat(language, { ...options, timeZone: "UTC" })
    return (day: string) => format.format(Date.parse(day + "T00:00:00Z"))
  }
  const numbers = new Intl.NumberFormat(language)
  return {
    date: date({ year: "numeric", month: "2-digit", day: "2-digit" }),
    month: date({ year: "numeric", month: "long" }),
    weekday: date({ weekday: language.startsWith("zh") ? "narrow" : "short" }),
    full: date({ dateStyle: "full" }),
    day: (key: string) => numbers.format(Number(key.slice(-2))),
  }
}

// 移动键盘焦点不选择日期；翻月时 31 日落在目标月末，而不是溢出到下个月。
export function calendarTarget(day: string, key: string, language: string, shift = false) {
  switch (key) {
    case "ArrowLeft": return shiftDay(day, getLanguageDirection(language) === "rtl" ? 1 : -1)
    case "ArrowRight": return shiftDay(day, getLanguageDirection(language) === "rtl" ? -1 : 1)
    case "ArrowUp": return shiftDay(day, -7)
    case "ArrowDown": return shiftDay(day, 7)
    case "Home": return shiftDay(day, -weekOffset(day, language))
    case "End": return shiftDay(day, 6 - weekOffset(day, language))
    case "PageUp": case "PageDown": {
      const first = shiftMonth(day, (key === "PageUp" ? -1 : 1) * (shift ? 12 : 1))
      if (!first) return ""
      const last = new Date(first + "T00:00:00Z")
      last.setUTCMonth(last.getUTCMonth() + 1, 0)
      return shiftDay(first, Math.min(Number(day.slice(-2)), last.getUTCDate()) - 1)
    }
  }
}

export function selectableDay(range: Validity, day: string, earliest: string) {
  if (day < earliest || !/^\d{4}-\d\d-\d\d$/.test(day)) return false
  if (range.editing === "end") return day >= range.start
  return !range.end || range.start === range.end || day <= range.end
}

export function pickDay(range: Validity, day: string, earliest: string): Validity {
  if (!selectableDay(range, day, earliest)) return range
  if (range.editing === "end") return { ...range, end: day }
  // 同一天开始与结束表示单日任务，移动时不能意外延长为多日。
  return { start: day, end: range.start === range.end ? day : range.end, editing: "end" }
}
